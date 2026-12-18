import { timeDocker } from './docker-operation-timing.ts';
import { createOwnedLifecycleContainer, applyLifecycleVolumeEffect } from './docker-lifecycle-records.ts';
import { type DockerLifecycleJournal, LifecycleJournalWriteError } from './docker-lifecycle-journal.ts';
import { prepareDockerLifecycle, verifyDockerLifecycleAnchor } from './docker-workspace-recovery.ts';
import {
  assertWorkspaceActivity,
  finishAdmittedWorkspaceActivity,
  closeWorkspaceActivity,
  liveActivityScope,
  WorkspaceActivityCustody,
  WorkspaceEffectAdmission,
  retainOriginalActivityLease,
} from './docker-workspace-activity.ts';
/**
 * Journalled retained-volume effects and leases; unknown work keeps the selected-store A operation pending.
 */
import { randomUUID } from 'node:crypto';
import { computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import {
  beginWorkspaceOperation,
  endWorkspaceOperation,
  readWorkspaceAuthority,
  withWorkspaceOperationObservation,
  type WorkspaceAuthorityBinding,
  type WorkspaceRecipientHandle,
} from '../persistence/adapters/workspace-operation-authority.ts';
import type { DurableStore } from '../persistence/store.ts';
import { anchorRunSpec, snapshotDockerProfile, assertVolumeName, inspectMatchesIntent, type RunArgumentSpec } from './docker-controller-argv.ts';
import type { StructuredSpawn, StructuredSpawnOptions, StructuredSpawnResult } from './docker-controller.ts';
import { callPinnedHost, inspectPinnedVolume, removeAndConfirmPinned, spawnSucceeded as ok, startAndWaitPinned } from './docker-spawn.ts';
import { type PinnedDockerHost, type WorkspaceLifecycleRefusal } from './docker-workspace-host.ts';
import {
  type CreateLifecycleOptions,
  type LifecycleScopeState,
  inspectOnlyVolume,
  lifecycleSettled,
  type DockerProfile,
  type LifecycleContainerEntry,
  type LifecycleContainerKind,
  type LifecycleJournal,
  type LifecycleVolumeRole,
  type WorkspaceEffectScope,
} from './docker-workspace-types.ts';

const OP: StructuredSpawnOptions = Object.freeze({ timeoutMs: 30_000, maxOutputBytes: 64 * 1024 });
export type LifecycleRunSpec = Omit<RunArgumentSpec, 'name'>;

const lifecycles = new WeakSet<object>();
const scopes = new WeakMap<object, LifecycleScopeState>();

const fail = (code: string): never => {
  throw new Error(code);
};
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export type { CreateLifecycleOptions } from './docker-workspace-types.ts';

/** Binds an authentic lifecycle to the selected store, recipient and trusted host. */
export async function createDockerOwnedLifecycle(options: CreateLifecycleOptions): Promise<DockerOwnedLifecycle | WorkspaceLifecycleRefusal> {
  const prepared = await prepareDockerLifecycle(options);
  if ('status' in prepared) return prepared;
  const { host, store, binding, recipient, journal, profile } = prepared;
  const lifecycle = new DockerOwnedLifecycle(host, store, structuredClone(binding), recipient, journal, profile, prepared.origin === 'initial');
  const unverified = await lifecycle.verifyDaemon();
  if (unverified) return { status: 'refused', reason: unverified };
  lifecycles.add(lifecycle);
  return lifecycle;
}

export function isDockerOwnedLifecycle(value: unknown): value is DockerOwnedLifecycle {
  return isRecord(value) && lifecycles.has(value);
}

/** Authenticate a live scope. */
export function openScopeLifecycle(scope: unknown): DockerOwnedLifecycle {
  const state = isRecord(scope) ? scopes.get(scope) : undefined;
  if (!state) return fail('WORKSPACE_AUTHORITY_REQUIRED: an authentic workspace operation is required');
  return state.open ? state.lifecycle : fail('STALE_WORKSPACE_OPERATION: the workspace operation has ended');
}

/** Only authentic open scopes grant transport effects. */
export function scopeOwnsPinnedHost(scope: unknown, host: PinnedDockerHost): boolean {
  const state = isRecord(scope) ? scopes.get(scope) : undefined;
  return state !== undefined && state.open && state.host === host && isDockerOwnedLifecycle(state.lifecycle) && state.lifecycle.transportScopeOpen(scope);
}

export class DockerOwnedLifecycle {
  readonly workspaceId: string;
  readonly taskId: string;
  readonly volumes: Readonly<{ repo: string; scratch: string }>;
  readonly #host: PinnedDockerHost;
  readonly #store: DurableStore;
  readonly #journal: DockerLifecycleJournal;
  readonly #binding: WorkspaceAuthorityBinding;
  readonly #recipient: WorkspaceRecipientHandle;
  readonly #bound: string;
  readonly #initial: boolean;
  readonly #profile: DockerProfile;
  #active: WorkspaceEffectScope | null = null;
  #anchorCreating = false;
  readonly #leaseClosures = new WeakMap<object, () => Promise<void>>();
  #held: string | null = null;
  readonly #activity = new WorkspaceActivityCustody(() =>
    liveActivityScope(lifecycles.has(this), this.#held, this.#active, this.#active ? scopes.get(this.#active) : undefined, this, this.#recipient.generation),
  );

  constructor(
    host: PinnedDockerHost,
    store: DurableStore,
    binding: WorkspaceAuthorityBinding,
    recipient: WorkspaceRecipientHandle,
    journal: DockerLifecycleJournal,
    profile: DockerProfile,
    initial: boolean,
  ) {
    this.#host = host;
    this.#store = store;
    this.#binding = structuredClone(binding);
    this.#recipient = recipient;
    this.#journal = journal;
    this.#bound = journal.bindingDigest;
    this.#initial = initial;
    this.#profile = snapshotDockerProfile(profile) ?? fail('INVALID_LAUNCH_PROFILE');
    this.workspaceId = binding.workspaceId;
    this.taskId = binding.taskId;
    const { repoVolumeId: repo, scratchVolumeId: scratch } = binding.resources as Readonly<Record<string, string>>;
    this.volumes = Object.freeze({ repo: String(repo), scratch: String(scratch) });
  }

  get imageDigest(): string {
    return this.#profile.imageDigest;
  }
  matchesProfile(profile: DockerProfile): boolean {
    const captured = snapshotDockerProfile(profile);
    return captured !== null && computeCanonicalSha256(captured) === computeCanonicalSha256(this.#profile);
  }

  get platform(): string {
    return this.#binding.platform;
  }

  verifyDaemon(): Promise<string | null> {
    return this.#host.verify();
  }

  async settled(): Promise<boolean> {
    return !this.#held && lifecycleSettled(await this.#read(), this.volumes);
  }

  hold(reason: string): void {
    this.#held ??= reason;
  }

  transportScopeOpen(scope: unknown): boolean {
    return this.#active === scope && this.#held === null;
  }

  /** Ends A after effects and leases close. */
  async withOperation<T>(kind: string, fn: (scope: WorkspaceEffectScope) => Promise<T>): Promise<T> {
    assertWorkspaceActivity(lifecycles.has(this), this.#held, this.#active);
    return this.#activity.run(() => this.#operate(kind, fn));
  }

  observeActivity<T>(read: () => T): Promise<T | null> {
    const observe = (): T => {
      const operation = this.#active ? scopes.get(this.#active)?.operation : undefined;
      const result = operation ? withWorkspaceOperationObservation(operation, read) : null;
      return result?.status === 'observed' ? result.value : fail('WORKSPACE_ACTIVITY_UNAVAILABLE');
    };
    return this.#activity.observe(observe, use => this.withOperation('approval-activity', async () => use()));
  }

  async #operate<T>(kind: string, fn: (scope: WorkspaceEffectScope) => Promise<T>): Promise<T> {
    const daemon = await this.verifyDaemon();
    if (daemon) fail(`WORKSPACE_DAEMON_REFUSED: ${daemon}`);
    await this.#verifyAnchor(kind);
    const begun = await beginWorkspaceOperation(this.#recipient, {
      kind,
      payloadDigest: computeCanonicalSha256({ kind, workspaceId: this.workspaceId, nonce: randomUUID() }),
      resources: Object.values(this.#binding.resources),
    });
    if (begun.status !== 'committed') {
      if (begun.status === 'uncertain') this.#held = 'begin-outcome-unknown';
      return fail(`WORKSPACE_AUTHORITY_REFUSED: ${begun.reason}`);
    }
    const operation = begun.operation;
    const observed = await readWorkspaceAuthority(this.#store, this.#binding);
    if (observed.status !== 'observed' || observed.view.pending?.operationId !== operation.operationId) {
      this.#held = 'foreign-operation';
      return fail('WORKSPACE_AUTHORITY_REFUSED: operation is not pending in the selected store');
    }
    const scope: WorkspaceEffectScope = Object.freeze({ kind: 'workspace-effect-scope', operationId: operation.operationId });
    const state: LifecycleScopeState = { lifecycle: this, host: this.#host, operation, open: true, retained: 0, admission: new WorkspaceEffectAdmission() };
    scopes.set(scope, state);
    this.#active = scope;
    const closure = this.#journal.createClosure(operation.operationId, { initializeMissing: true });
    return finishAdmittedWorkspaceActivity(
      state.admission,
      () => fn(scope),
      failed =>
        closeWorkspaceActivity(state, {
          deactivate: () => {
            this.#active = null;
          },
          held: () => this.#held !== null,
          hold: reason => {
            this.#held = reason;
          },
          ...closure,
          end: evidenceDigest => endWorkspaceOperation(operation, { status: failed ? 'failed' : 'succeeded', evidenceDigest }),
          retain: close => {
            this.#leaseClosures.set(scope, close);
          },
          release: () => {
            this.#leaseClosures.delete(scope);
          },
        }),
    );
  }

  /** Retains A through lease release. */
  assertLeaseRelease(scope: WorkspaceEffectScope): void {
    const state = scopes.get(scope);
    if (!state || state.lifecycle !== this || (state.open ? state.retained <= 0 || this.#active !== scope : !this.#leaseClosures.has(scope))) fail('STALE_WORKSPACE_LEASE');
  }

  retain(scope: WorkspaceEffectScope): () => Promise<void> {
    this.#own(scope);
    const state = scopes.get(scope) ?? fail('UNAUTHENTIC_SCOPE');
    return retainOriginalActivityLease(
      state,
      () => this.assertLeaseRelease(scope),
      () => readWorkspaceAuthority(this.#store, this.#binding),
      () => this.#leaseClosures.get(scope)?.(),
    );
  }

  /** Journalled create → inspect → persist ID → start/wait → exact-ID removal. */
  run(scope: WorkspaceEffectScope, kind: 'helper' | 'execution', spec: LifecycleRunSpec, options: StructuredSpawnOptions, onName?: (name: string) => void): Promise<StructuredSpawnResult> {
    return timeDocker(kind, () => this.#admit(scope, () => this.#run(scope, kind, spec, options, onName)));
  }

  async #run(scope: WorkspaceEffectScope, kind: 'helper' | 'execution', spec: LifecycleRunSpec, options: StructuredSpawnOptions, onName?: (name: string) => void): Promise<StructuredSpawnResult> {
    const operationId = this.#own(scope);
    const journal = await this.#read();
    for (const mount of spec.mounts) if (journal.volumes[mount.source]?.state !== 'created') fail(`UNOWNED_VOLUME: '${mount.source}' is not a journalled workspace volume`);
    const { name, id } = await this.#create(operationId, kind, spec);
    try {
      onName?.(name);
    } catch (error) {
      try {
        await this.#remove(name, id);
      } catch {
        this.hold('diagnostic-cleanup-unknown');
      }
      throw error;
    }
    await this.#mutate(j => this.#set(j, name, { state: 'start-intent' }));
    const result = await startAndWaitPinned(this.#host, id, spec.stdin === true, options, scope);
    await timeDocker('cleanup', () => this.#remove(name, id, result.exitCode));
    if (result.exitCode === null || result.timedOut || result.cancelled === true) this.hold('launch-outcome-unknown');
    return result;
  }

  /** Anchor original volumes without starting a container. */
  createAnchor(scope: WorkspaceEffectScope): Promise<void> {
    return this.#admit(scope, () => this.#createAnchor(scope));
  }

  async #createAnchor(scope: WorkspaceEffectScope): Promise<void> {
    if (this.#anchorCreating) fail('ANCHOR_EXISTS');
    this.#anchorCreating = true;
    try {
      const operationId = this.#own(scope);
      const journal = await this.#read();
      if (journal.anchor !== null) fail('ANCHOR_EXISTS');
      const { repo, scratch } = this.volumes;
      if (journal.volumes[repo]?.state !== 'created' || journal.volumes[scratch]?.state !== 'created') fail('ANCHOR_VOLUMES_UNALLOCATED');
      await this.#create(operationId, 'anchor', anchorRunSpec(this.#profile, this.volumes.repo, this.volumes.scratch));
    } finally {
      this.#anchorCreating = false;
    }
  }

  /** Refuses unexplained existing volumes. */
  createVolume(scope: WorkspaceEffectScope, volumeId: string): Promise<void> {
    return timeDocker('volume', () => this.#admit(scope, () => this.#createVolume(scope, volumeId)));
  }

  async #createVolume(scope: WorkspaceEffectScope, volumeId: string): Promise<void> {
    const operationId = this.#own(scope);
    const role = this.#role(volumeId);
    const entry = (await this.#read()).volumes[volumeId];
    if (entry?.state === 'created') return;
    if (entry && entry.state !== 'removed') this.#hold(`volume '${volumeId}' is ${entry.state}`);
    if ((await this.#inspectVolume(scope, volumeId)) !== 'absent') fail(`UNEXPLAINED_EXISTING_VOLUME: '${volumeId}'`);
    await this.#volumeEffect(operationId, volumeId, role, ['create', `--label=uc03.lifecycle=${this.#bound.slice(7, 39)}`], 'create');
  }

  /** Removes a journalled view volume; anchored original volumes are never ordinarily removed. */
  removeVolume(scope: WorkspaceEffectScope, volumeId: string): Promise<void> {
    return this.#admit(scope, () => this.#removeVolume(scope, volumeId));
  }

  async #removeVolume(scope: WorkspaceEffectScope, volumeId: string): Promise<void> {
    const operationId = this.#own(scope);
    if (this.#role(volumeId) !== 'view') fail(`ORIGINAL_VOLUME_ANCHORED: '${volumeId}' cannot be removed by ordinary cleanup`);
    if ((await this.#read()).volumes[volumeId]?.state !== 'created') fail(`UNOWNED_VOLUME: '${volumeId}' is not a journalled view volume`);
    await this.#volumeEffect(operationId, volumeId, 'view', ['rm'], 'remove');
  }

  /** Intent Ã¢â€ â€™ exact-name volume effect Ã¢â€ â€™ resolution; an unconfirmed reply holds the intent. */
  async #volumeEffect(operationId: string, volumeId: string, role: LifecycleVolumeRole, verb: readonly string[], effect: 'create' | 'remove'): Promise<void> {
    return applyLifecycleVolumeEffect(
      operationId,
      volumeId,
      role,
      verb,
      effect,
      change => this.#mutate(change),
      args => this.#docker(args, OP),
      reason => this.#hold(reason),
    );
  }

  /** Owned-volume inspection; failures never mean absence. */
  inspectVolume(scope: WorkspaceEffectScope, volumeId: string): Promise<'present' | 'absent'> {
    return this.#admit(scope, () => this.#inspectVolume(scope, volumeId));
  }

  async #inspectVolume(scope: WorkspaceEffectScope, volumeId: string): Promise<'present' | 'absent'> {
    this.#own(scope);
    this.#role(volumeId);
    return (await inspectPinnedVolume(this.#host, volumeId)) ?? fail(`VOLUME_INSPECT_FAILED: '${volumeId}'`);
  }

  /** Inspect only owned volumes on the pinned host. */
  inspectOnlySpawn(scope: WorkspaceEffectScope): StructuredSpawn {
    return (command, args, options) =>
      this.#admit(scope, async () => {
        this.#own(scope);
        const volumeId = inspectOnlyVolume(command, args);
        this.#role(volumeId);
        const result = await this.#docker(['volume', 'inspect', volumeId], options);
        return result ?? fail('VOLUME_INSPECT_FAILED');
      });
  }

  async viewVolumes(): Promise<readonly string[]> {
    const journal = await this.#read();
    return Object.entries(journal.volumes)
      .filter(([, v]) => v.role === 'view' && v.state === 'created')
      .map(([name]) => name);
  }

  async hasAnchor(): Promise<boolean> {
    return (await this.#read()).anchor !== null;
  }

  #admit<T>(scope: WorkspaceEffectScope, use: () => Promise<T>): Promise<T> {
    this.#own(scope);
    return (scopes.get(scope) ?? fail('UNAUTHENTIC_SCOPE')).admission.run(use);
  }

  #own(scope: WorkspaceEffectScope): string {
    if (openScopeLifecycle(scope) !== this) fail('FOREIGN_WORKSPACE_OPERATION');
    if (this.#held) fail(`WORKSPACE_LIFECYCLE_HELD: ${this.#held}`);
    return scope.operationId;
  }

  #role(volumeId: string): LifecycleVolumeRole {
    assertVolumeName(volumeId);
    if (volumeId === this.volumes.repo) return 'repo';
    if (volumeId === this.volumes.scratch) return 'scratch';
    return volumeId.startsWith(`view-${this.workspaceId}-`) ? 'view' : fail(`FOREIGN_VOLUME: '${volumeId}' is not owned by workspace '${this.workspaceId}'`);
  }

  async #create(operationId: string, kind: LifecycleContainerKind, spec: LifecycleRunSpec): Promise<{ name: string; id: string }> {
    return createOwnedLifecycleContainer(
      {
        namespace: this.#host.namespace,
        operationId,
        kind,
        spec,
        platform: this.#binding.platform,
        imageDigest: this.#profile.imageDigest,
        labels: [`uc03.lifecycle=${this.#bound.slice(7, 39)}`, `uc03.operation=${operationId}`, `uc03.role=${kind}`],
      },
      {
        mutate: change => this.#mutate(change),
        docker: args => this.#docker(args, OP),
        inspect: (id, name, labels) => this.#inspectMatches(id, name, spec.mounts, labels, 'created'),
        remove: (name, id) => this.#remove(name, id),
        hold: reason => this.#hold(reason),
      },
    );
  }

  async #inspectMatches(id: string, name: string, mounts: LifecycleRunSpec['mounts'], labels: readonly string[], status: string, neverStarted = false): Promise<boolean> {
    const result = await this.#docker(['container', 'inspect', id], OP);
    return ok(result) && inspectMatchesIntent(result.stdout, { id, name, imageDigest: this.#profile.imageDigest, mounts, labels, status, neverStarted });
  }

  /** Remove the exact ID without volumes; confirm absence. */
  async #remove(name: string, id: string, exitCode: number | null = null): Promise<void> {
    await this.#mutate(j => this.#set(j, name, { state: 'remove-intent', exitCode }));
    if (!(await removeAndConfirmPinned(this.#host, id, this.#active))) this.#hold(`removal of '${name}' unconfirmed`);
    await this.#mutate(j => this.#set(j, name, { state: 'removed' }));
  }

  async #verifyAnchor(kind: string): Promise<void> {
    return verifyDockerLifecycleAnchor(await this.#read(), this.#profile, this.volumes, this.#bound, kind === 'workspace-create' && this.#initial, id =>
      this.#docker(['container', 'inspect', id], OP),
    );
  }

  #set(j: LifecycleJournal, name: string, change: Partial<LifecycleContainerEntry>): void {
    j.containers[name] = { ...(j.containers[name] ?? fail('LIFECYCLE_JOURNAL_CORRUPT')), ...change };
  }

  #hold(reason: string): never {
    this.#held ??= reason;
    return fail(`WORKSPACE_EFFECT_UNRESOLVED: ${reason}`);
  }

  #docker(args: readonly string[], options: StructuredSpawnOptions): Promise<StructuredSpawnResult | null> {
    return callPinnedHost(this.#host, args, options, this.#active);
  }

  async #read(): Promise<LifecycleJournal> {
    const read = await this.#journal.read();
    if (read.status === 'missing') return { volumes: {}, containers: {}, anchor: null };
    return read.status === 'observed' ? read.journal : this.#hold('lifecycle journal corrupt or foreign');
  }

  async #mutate(change: (journal: LifecycleJournal) => void): Promise<void> {
    try {
      await this.#journal.mutate(change, { initializeMissing: true });
    } catch (error) {
      if (error instanceof LifecycleJournalWriteError) this.#hold('lifecycle journal write outcome unknown');
      if (error instanceof Error && error.message === 'LIFECYCLE_JOURNAL_INVALID') this.#hold('lifecycle journal corrupt or foreign');
      throw error;
    }
  }
}
