import type { WorkspacePendingOperation, WorkspaceTerminalFacts } from '../persistence/adapters/workspace-operation-authority.ts';
import type { WorkspaceLifecycleRefusal } from './docker-workspace-host.ts';
import type { LifecycleScopeState, WorkspaceEffectScope, WorkspaceLease, CreateLifecycleOptions } from './docker-workspace-types.ts';
/** Metadata-only observation: never installs an effect scope in the observing async context. */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { TaskWorkspace } from '../contracts/foundation/uc03.ts';
import { ambientWorkspaceOperation, type BorrowedExclusiveLease } from './docker-workspace-types.ts';

/** Private per-manager registry. Structural tokens never establish writer custody. */
export class BorrowedLeaseRegistry {
  readonly #entries = new WeakMap<BorrowedExclusiveLease, { lease: WorkspaceLease; digest: string; scope: WorkspaceEffectScope | undefined; attemptId?: string; open: boolean }>();
  readonly #current: (lease: WorkspaceLease, scope: WorkspaceEffectScope | undefined) => boolean;
  constructor(
    writers: ReadonlyMap<string, WorkspaceLease>,
    revisions: ReadonlyMap<string, string>,
    generations: ReadonlyMap<string, number>,
    assertScope: (workspace: string, scope: WorkspaceEffectScope | undefined) => void,
  ) {
    this.#current = (lease, scope) => {
      assertScope(lease.workspaceId, scope);
      return writers.get(lease.workspaceId) === lease && revisions.get(lease.workspaceId) === lease.canonicalRevision && (generations.get(lease.workspaceId) ?? 1) === lease.fencingGeneration;
    };
  }
  issue(lease: WorkspaceLease, digest: string, scope: WorkspaceEffectScope | undefined): BorrowedExclusiveLease {
    scope ??= ambientWorkspaceOperation();
    if (lease.kind !== 'write' || !digest || !this.#current(lease, scope)) throw new Error('BORROWED_LEASE_INVALID');
    const token = Object.freeze({ kind: 'borrowed-exclusive-lease' as const });
    this.#entries.set(token, { lease, digest, scope, open: true });
    return token;
  }
  bind(token: BorrowedExclusiveLease, attemptId: string): void {
    const entry = this.#entries.get(token);
    if (!entry?.open || entry.attemptId !== undefined || !attemptId || !this.#current(entry.lease, entry.scope)) throw new Error('BORROWED_LEASE_INVALID');
    entry.attemptId = attemptId;
  }
  validate(token: BorrowedExclusiveLease, workspaceId: string, revision: string, digest: string, scope: WorkspaceEffectScope | undefined, attemptId?: string): WorkspaceLease {
    const entry = this.#entries.get(token);
    if (
      !entry?.open ||
      entry.scope !== (scope ?? ambientWorkspaceOperation()) ||
      entry.digest !== digest ||
      entry.lease.workspaceId !== workspaceId ||
      entry.lease.canonicalRevision !== revision ||
      (attemptId !== undefined && entry.attemptId !== attemptId) ||
      !this.#current(entry.lease, entry.scope)
    )
      throw new Error('BORROWED_LEASE_INVALID');
    return entry.lease;
  }
  close(token: BorrowedExclusiveLease): void {
    const entry = this.#entries.get(token);
    if (entry) entry.open = false;
  }
}

export interface WorkspaceActivityObservation {
  readonly workspace: TaskWorkspace;
  readonly reader: boolean;
  readonly writer: boolean;
}

/** Acquisition failures are unknown; errors in the consumer are never retried. */
export async function observeWorkspaceActivity<T>(source: {
  readonly status: () => 'open' | 'idle' | 'unavailable';
  readonly read: () => T;
  readonly interval: (read: () => T) => Promise<T>;
}): Promise<T | null> {
  try {
    const status = source.status();
    if (status === 'unavailable') return null;
    return status === 'open' ? source.read() : await source.interval(source.read);
  } catch {
    // An unavailable interval must still reach the caller's cancellation callback.
    return null;
  }
}

/** Fresh synchronous slots expire on return, including in async descendants created by a hook. */
export function createActivityObservationContext<T>(): {
  readonly current: () => T | null;
  readonly within: <R>(facts: T | null, use: () => R) => R;
} {
  const local = new AsyncLocalStorage<{ open: boolean; facts: T | null }>();
  return {
    current: () => {
      const slot = local.getStore();
      return slot?.open ? slot.facts : null;
    },
    within: (facts, use) => {
      const slot = { open: true, facts };
      return local.run(slot, () => {
        try {
          return use();
        } finally {
          slot.open = false;
        }
      });
    },
  };
}

/** Serial local acquisition without waiting behind the live operation being observed. */
export class WorkspaceActivityCustody {
  #busy = false;
  readonly #live: () => boolean | null;
  constructor(live: () => boolean | null) {
    this.#live = live;
  }
  async run<T>(use: () => Promise<T>): Promise<T> {
    if (this.#busy) throw new Error('WORKSPACE_OPERATION_PENDING');
    this.#busy = true;
    try {
      return await use();
    } finally {
      this.#busy = false;
    }
  }
  observe<T>(read: () => T, interval: (read: () => T) => Promise<T>): Promise<T | null> {
    return observeWorkspaceActivity({
      status: () => {
        const live = this.#live();
        return live === true ? 'open' : live === false || this.#busy ? 'unavailable' : 'idle';
      },
      read,
      interval,
    });
  }
}

/** Manager-owned maps are read synchronously; only detached metadata reaches the consumer. */
export async function observeManagerActivity<T>(
  workspaceId: string,
  maps: { readonly workspaces: ReadonlyMap<string, TaskWorkspace>; readonly readers: ReadonlyMap<string, ReadonlySet<unknown>>; readonly writers: ReadonlyMap<string, unknown> },
  controller: { observeApprovalActivity<R>(workspaceId: string, read: () => R): Promise<R | null> } | null,
  use: (facts: WorkspaceActivityObservation | null) => T,
): Promise<T> {
  const read = (): WorkspaceActivityObservation | null => {
    const workspace = maps.workspaces.get(workspaceId);
    return workspace ? { workspace: structuredClone(workspace), reader: (maps.readers.get(workspaceId)?.size ?? 0) > 0, writer: maps.writers.has(workspaceId) } : null;
  };
  let result: { value: T } | { error: unknown } | undefined;
  const invoke = () => {
    try {
      result = { value: use(read()) };
    } catch (error) {
      result = { error };
    }
    return true;
  };
  if (!controller) invoke();
  else {
    const observed = await controller.observeApprovalActivity(workspaceId, invoke);
    if (observed === null && result) throw new Error('WORKSPACE_ACTIVITY_UNAVAILABLE: observation closure failed');
  }
  if (!result) return use(null);
  if ('error' in result) throw result.error;
  return result.value;
}

/** The original lease alone owns release; stale callbacks cannot remove successor metadata. */
export function createActivityLease(
  metadata: Omit<WorkspaceLease, 'leaseId' | 'release'>,
  validate: () => void,
  retain: () => (() => Promise<void> | void) | undefined,
  onRelease: (lease: WorkspaceLease) => void,
): WorkspaceLease {
  const releaseOperation = retain();
  let released = false;
  let releasing: Promise<void> | undefined;
  const lease: WorkspaceLease = {
    ...metadata,
    leaseId: `lease-${metadata.kind[0]}-${metadata.workspaceId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    release: () => {
      if (released) return;
      if (releasing) return releasing;
      validate();
      releasing = Promise.resolve(releaseOperation?.())
        .then(() => {
          released = true;
          onRelease(lease);
        })
        .finally(() => {
          releasing = undefined;
        });
      return releasing;
    },
  };
  return lease;
}

/** Preserve the callback failure while closing with the original operation, never a replacement. */
export async function finishWorkspaceActivity<T>(use: () => Promise<T>, close: (failed: boolean) => Promise<boolean>): Promise<T> {
  let result: { value: T } | { error: unknown };
  try {
    result = { value: await use() };
  } catch (error) {
    result = { error };
  }
  let closed: boolean;
  try {
    closed = await close('error' in result);
  } catch (error) {
    if ('error' in result) throw result.error;
    throw error;
  }
  if ('error' in result) throw result.error;
  if (!closed) throw new Error('WORKSPACE_EFFECT_UNRESOLVED: the workspace operation remains pending');
  if ('error' in result) throw result.error;
  return result.value;
}

/** Only the original, open scope in its own lifecycle generation can lend metadata. */
export function liveActivityScope(
  authentic: boolean,
  held: string | null,
  active: WorkspaceEffectScope | null,
  state: LifecycleScopeState | undefined,
  owner: LifecycleScopeState['lifecycle'],
  generation: number,
): boolean | null {
  if (!authentic || held) return false;
  if (!active) return null;
  return !!state?.open && state.lifecycle === owner && state.operation.generation === generation && owner.transportScopeOpen(active);
}

/** Only lease release can wake waiters, and a retained writer keeps them asleep. */
export function wakeWorkspaceLeaseWaiters(workspaceId: string, writers: ReadonlyMap<string, unknown>, waitersByWorkspace: Map<string, (() => void)[]>): void {
  if (writers.has(workspaceId)) return;
  const waiters = waitersByWorkspace.get(workspaceId);
  if (!waiters) return;
  waitersByWorkspace.delete(workspaceId);
  for (const wake of waiters) wake();
}

export function assertWorkspaceActivity(authentic: boolean, held: string | null, active: WorkspaceEffectScope | null): void {
  if (!authentic) throw new Error('UNAUTHENTIC_LIFECYCLE');
  if (held) throw new Error(`WORKSPACE_LIFECYCLE_HELD: ${held}`);
  if (active) throw new Error('WORKSPACE_OPERATION_PENDING: one workspace operation at a time');
}

/** Original retention only: no ordinary scope is reopened during outcome reconciliation. */
export function retainOriginalActivityLease(
  state: LifecycleScopeState,
  validate: () => void,
  read: () => Promise<{ status: string; view?: { generation: number; pending: { operationId: string } | null } }>,
  close: () => Promise<void> | undefined,
): () => Promise<void> {
  state.retained++;
  let counted = true;
  let released = false;
  let releasing: Promise<void> | undefined;
  return () => {
    if (released) return Promise.resolve();
    if (releasing) return releasing;
    releasing = (async () => {
      validate();
      if (counted) {
        const observed = await read();
        if (observed.status !== 'observed' || observed.view?.pending?.operationId !== state.operation.operationId || observed.view.generation !== state.operation.generation)
          throw new Error('STALE_WORKSPACE_LEASE');
        counted = false;
        state.retained--;
      }
      if (!state.open && state.retained === 0) await close();
      released = true;
    })().finally(() => {
      releasing = undefined;
    });
    return releasing;
  };
}

/** Tracks admitted work until callback completion closes admission. */
export class WorkspaceEffectAdmission {
  #open = true;
  readonly #effects: Promise<void>[] = [];
  #failure: { error: unknown } | undefined;
  run<T>(use: () => Promise<T>): Promise<T> {
    if (!this.#open) return Promise.reject(new Error('STALE_WORKSPACE_OPERATION'));
    const effect = Promise.resolve().then(use);
    this.#effects.push(
      effect.then(
        () => undefined,
        error => {
          this.#failure ??= { error };
        },
      ),
    );
    return effect;
  }
  async close(): Promise<void> {
    this.#open = false;
    await Promise.all(this.#effects);
    if (this.#failure) throw this.#failure.error;
  }
}

/** Close admission before awaiting detached effects, preserving the callback's original failure. */
export async function finishAdmittedWorkspaceActivity<T>(admission: WorkspaceEffectAdmission, use: () => Promise<T>, close: (failed: boolean) => Promise<boolean>): Promise<T> {
  let effectFailed = false;
  return finishWorkspaceActivity(
    async () => {
      let outcome: { value: T } | { error: unknown };
      try {
        outcome = { value: await use() };
      } catch (error) {
        outcome = { error };
      }
      try {
        await admission.close();
      } catch {
        effectFailed = true; /* The caller owns its effect result; A still records failure. */
      }
      if ('error' in outcome) throw outcome.error;
      return outcome.value;
    },
    failed => close(failed || effectFailed),
  );
}

/** Terminal A settlement and exact original lease retries share the same closure. */
export async function closeWorkspaceActivity(
  state: LifecycleScopeState,
  control: {
    deactivate(): void;
    held(): boolean;
    hold(reason: string | null): void;
    close(): Promise<string | null>;
    end(evidence: string): Promise<{ status: string }>;
    prune(): Promise<void>;
    retain(close: () => Promise<void>): void;
    release(): void;
  },
): Promise<boolean> {
  const prune = async () => {
    try {
      await control.prune();
    } catch (error) {
      control.hold('lifecycle-prune-unknown');
      throw error;
    }
  };
  state.open = false;
  control.deactivate();
  if (!control.held() && state.retained > 0) {
    control.hold('retained-lease');
    control.retain(async () => {
      const evidence = await control.close();
      const ended = evidence && (await control.end(evidence).catch(() => ({ status: 'uncertain' })));
      if (!ended || !['committed', 'replayed'].includes(ended.status)) {
        control.hold('original-operation-closure-unknown');
        throw new Error('WORKSPACE_EFFECT_UNRESOLVED: original-operation-closure-unknown');
      }
      await prune();
      control.hold(null);
      control.release();
    });
    return false;
  }
  const evidence = control.held() ? null : await control.close().catch(() => null);
  const ended = evidence && (await control.end(evidence).catch(() => ({ status: 'uncertain' })));
  if (!ended || !['committed', 'replayed'].includes(ended.status)) {
    control.hold(evidence ? 'end-not-recorded' : 'unresolved-effects');
    return false;
  }
  await prune();
  return true;
}

/** Reject a stale writer lease at the patch invocation boundary. */
export function assertCurrentPatchFence(lease: WorkspaceLease, workspaceId: string, currentGeneration: number, receiverGeneration: number): void {
  if (
    lease.kind !== 'write' ||
    lease.workspaceId !== workspaceId ||
    !Number.isSafeInteger(currentGeneration) ||
    currentGeneration <= 0 ||
    lease.fencingGeneration !== currentGeneration ||
    receiverGeneration !== currentGeneration
  ) {
    throw new Error('FENCED_EXECUTOR: Patch receiver is stale at the invocation boundary');
  }
}

/** Durable acknowledgement only: no scope, recipient, transport, activation or snapshot is issued.
 * Exact terminal identity and retained evidence must match before A acknowledgement and B pruning.
 */
export async function replayDockerLifecycleTerminal(
  options: Pick<CreateLifecycleOptions, 'store' | 'binding' | 'host'> & {
    readonly operation: Pick<WorkspacePendingOperation, 'operationId' | 'kind' | 'generation'>;
  },
): Promise<
  | Readonly<{
      status: 'replayed';
      pruned: boolean;
      operation: WorkspacePendingOperation;
      terminal: WorkspaceTerminalFacts;
    }>
  | WorkspaceLifecycleRefusal
> {
  const { pinnedHostOf } = await import('./docker-workspace-host.ts');
  const { realpath } = await import('node:fs/promises');
  const { computeCanonicalSha256: hash } = await import('../contracts/foundation/uc03.ts');
  const { StatePortStore } = await import('../persistence/adapters/state-port-v02-storage.ts');
  const { replayWorkspaceOperationTerminal, readWorkspaceOperationTerminal, readWorkspaceAuthority } = await import('../persistence/adapters/workspace-operation-authority.ts');
  const { LIFECYCLE_PROTOCOL, openLifecycleJournal, prepareLifecycleClosure, commitLifecycleClosure } = await import('./docker-lifecycle-records.ts');
  const refused = (reason: string) => ({ status: 'refused' as const, reason });
  const host = pinnedHostOf(options?.host);
  if (!host) return refused('unauthentic-host');
  const { store } = options;
  const binding = structuredClone(options.binding);
  const expected = structuredClone(options.operation);
  const selected = await realpath(store.baseDir);
  if ((host.store !== null && host.store !== selected) || binding.daemon.endpoint !== host.endpoint || binding.daemon.identity !== host.daemonIdentity) return refused('foreign-binding');
  const { endpoint, daemonIdentity: daemon, namespace, tier, lifetime } = host;
  const bound = hash({ protocol: LIFECYCLE_PROTOCOL, store: selected, binding, host: { endpoint, daemon, namespace, tier, lifetime } });
  const storage = new StatePortStore(store, binding.taskId);
  const read = async () => {
    const raw = await storage.readText(storage.statePath(binding.taskId, 'docker-lifecycle.json'));
    return raw === null ? null : openLifecycleJournal(raw, bound, tier);
  };
  const journal = await read();
  if (!journal) return refused('lifecycle-journal-unavailable');
  const prepared = prepareLifecycleClosure(journal, bound, expected.operationId);
  if (!prepared) return refused('lifecycle-effects-unresolved');
  const replay = await readWorkspaceOperationTerminal(store, binding, expected.operationId);
  if (replay.status !== 'observed') return refused(`terminal-${replay.reason}`);
  const { operation, terminal } = replay;
  if (
    operation.operationId !== expected.operationId ||
    operation.kind !== expected.kind ||
    operation.generation !== expected.generation ||
    hash([...operation.resources].sort()) !== hash(Object.values(binding.resources).sort())
  )
    return refused('terminal-operation-mismatch');
  // Original volumes and the lifetime anchor retain provenance after operation history is pruned.
  const retained =
    Object.values(journal.containers).some(c => c.operationId === operation.operationId && c.kind !== 'anchor') ||
    Object.values(journal.volumes).some(v => v.operationId === operation.operationId && v.state === 'removed');
  const current = await readWorkspaceAuthority(store, binding);
  if (current.status !== 'observed') return refused(`terminal-authority-${current.reason}`);
  // A pending metadata terminal still binds B's closure even when it created no B entries.
  if ((retained || current.view.pending?.operationId === operation.operationId) && terminal.evidenceDigest !== prepared.evidenceDigest) return refused('terminal-evidence-mismatch');
  const acknowledged = await replayWorkspaceOperationTerminal(store, binding, expected.operationId);
  if (acknowledged.status !== 'replayed') return refused(`terminal-${acknowledged.reason}`);
  if (retained) {
    await commitLifecycleClosure(
      storage,
      binding.taskId,
      async () => {
        const current = await read();
        if (!current) throw new Error('LIFECYCLE_JOURNAL_UNAVAILABLE');
        return current;
      },
      prepared,
      bound,
      tier,
    );
  }
  return { status: 'replayed', pruned: retained, operation, terminal };
}
