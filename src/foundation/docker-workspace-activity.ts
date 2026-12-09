import type { LifecycleScopeState, WorkspaceEffectScope, WorkspaceLease } from './docker-workspace-types.ts';
/** Metadata-only observation: never installs an effect scope in the observing async context. */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { TaskWorkspace } from '../contracts/foundation/uc03.ts';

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
  retain: () => (() => void) | undefined,
  onRelease: (lease: WorkspaceLease) => void,
): WorkspaceLease {
  const releaseOperation = retain();
  let released = false;
  const lease: WorkspaceLease = {
    ...metadata,
    leaseId: `lease-${metadata.kind[0]}-${metadata.workspaceId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    release: () => {
      if (released) return;
      validate();
      releaseOperation?.();
      released = true;
      onRelease(lease);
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
  if (!(await close('error' in result))) throw new Error('WORKSPACE_EFFECT_UNRESOLVED: the workspace operation remains pending', 'error' in result ? { cause: result.error } : undefined);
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
