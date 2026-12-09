import { assertWorkspaceActivity, finishWorkspaceActivity, liveActivityScope, WorkspaceActivityCustody } from './docker-workspace-activity.ts';
/**
 * Journalled retained-volume effects and leases; unknown work keeps the selected-store A operation pending.
 */
import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import { StatePortStore } from '../persistence/adapters/state-port-v02-storage.ts';
import {
  beginWorkspaceOperation,
  endWorkspaceOperation,
  readWorkspaceAuthority,
  type WorkspaceAuthorityBinding,
  type WorkspaceRecipientHandle,
} from '../persistence/adapters/workspace-operation-authority.ts';
import type { DurableStore } from '../persistence/store.ts';
import { anchorRunSpec, assertVolumeName, createArguments, inspectMatchesIntent, type RunArgumentSpec } from './docker-controller-argv.ts';
import type { StructuredSpawn, StructuredSpawnOptions, StructuredSpawnResult } from './docker-controller.ts';
import { callPinnedHost, inspectPinnedVolume, removeAndConfirmPinned, spawnSucceeded as ok, spawnSettled, startAndWaitPinned } from './docker-spawn.ts';
import { pinnedHostOf, type PinnedDockerHost, type WorkspaceLifecycleRefusal } from './docker-workspace-host.ts';
import {
  type CreateLifecycleOptions,
  type LifecycleScopeState,
  closeLifecycleOperation,
  inspectOnlyVolume,
  LIFECYCLE_PROTOCOL,
  lifecycleSettled,
  openLifecycleJournal,
  sealLifecycleJournal,
  type DockerProfile,
  type LifecycleContainerEntry,
  type LifecycleContainerKind,
  type LifecycleJournal,
  type LifecycleVolumeRole,
  type WorkspaceEffectScope,
} from './docker-workspace-types.ts';

const JOURNAL = 'docker-lifecycle.json';
const OP: StructuredSpawnOptions = Object.freeze({ timeoutMs: 30_000, maxOutputBytes: 64 * 1024 });
const FULL_ID = /^[a-f0-9]{64}$/u;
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
  const host = pinnedHostOf(options?.host);
  if (!host) return { status: 'refused', reason: 'unauthentic-host' };
  const { store, binding, recipient, profile } = options;
  if (!isRecord(binding) || !isRecord(binding.daemon) || binding.daemon.endpoint !== host.endpoint || binding.daemon.identity !== host.daemonIdentity)
    return { status: 'refused', reason: 'daemon-binding-mismatch' };
  if (!isRecord(recipient) || recipient.taskId !== binding.taskId) return { status: 'refused', reason: 'foreign-recipient' };
  const view = await readWorkspaceAuthority(store, binding);
  if (view.status !== 'observed') return { status: 'refused', reason: `authority-${view.reason}` };
  if (view.view.generation !== recipient.generation) return { status: 'refused', reason: 'stale-recipient' };
  const { repoVolumeId: repo, scratchVolumeId: scratch, ...rest } = binding.resources as Readonly<Record<string, string>>;
  if (!repo || !scratch || Object.keys(rest).length) return { status: 'refused', reason: 'resources-unsupported' };
  const selected = await realpath(store.baseDir);
  if (host.store !== null && host.store !== selected) return { status: 'refused', reason: 'foreign-store' };
  const { endpoint, daemonIdentity: daemon, namespace, tier, lifetime } = host;
  const bound = computeCanonicalSha256({ protocol: LIFECYCLE_PROTOCOL, store: selected, binding, host: { endpoint, daemon, namespace, tier, lifetime } });
  const lifecycle = new DockerOwnedLifecycle(host, store, structuredClone(binding), recipient, bound, profile);
  const unverified = await lifecycle.verifyDaemon();
  if (unverified) return { status: 'refused', reason: unverified };
  lifecycles.add(lifecycle);
  return lifecycle;
}

export function isDockerOwnedLifecycle(value: unknown): value is DockerOwnedLifecycle {
  return isRecord(value) && lifecycles.has(value);
}

/** Copies and closed scopes refuse. */
export function openScopeLifecycle(scope: unknown): DockerOwnedLifecycle {
  const state = isRecord(scope) ? scopes.get(scope) : undefined;
  if (!state) return fail('WORKSPACE_AUTHORITY_REQUIRED: an authentic workspace operation is required');
  return state.open ? state.lifecycle : fail('STALE_WORKSPACE_OPERATION: the workspace operation has ended');
}

/** Only the authentic open scope grants transport effects. */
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
  readonly #storage: StatePortStore;
  readonly #binding: WorkspaceAuthorityBinding;
  readonly #recipient: WorkspaceRecipientHandle;
  readonly #bound: string;
  readonly #profile: DockerProfile;
  #active: WorkspaceEffectScope | null = null;
  #held: string | null = null;
  readonly #activity = new WorkspaceActivityCustody(() =>
    liveActivityScope(lifecycles.has(this), this.#held, this.#active, this.#active ? scopes.get(this.#active) : undefined, this, this.#recipient.generation),
  );

  constructor(host: PinnedDockerHost, store: DurableStore, binding: WorkspaceAuthorityBinding, recipient: WorkspaceRecipientHandle, bound: string, profile: DockerProfile) {
    this.#host = host;
    this.#store = store;
    this.#binding = binding;
    this.#recipient = recipient;
    this.#bound = bound;
    this.#profile = profile;
    this.#storage = new StatePortStore(store, binding.taskId);
    this.workspaceId = binding.workspaceId;
    this.taskId = binding.taskId;
    const { repoVolumeId: repo, scratchVolumeId: scratch } = binding.resources as Readonly<Record<string, string>>;
    this.volumes = Object.freeze({ repo: String(repo), scratch: String(scratch) });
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

  /** Metadata grants no scope. */
  observeActivity<T>(read: () => T): Promise<T | null> {
    return this.#activity.observe(read, use => this.withOperation('approval-activity', async () => use()));
  }

  async #operate<T>(kind: string, fn: (scope: WorkspaceEffectScope) => Promise<T>): Promise<T> {
    const daemon = await this.verifyDaemon();
    if (daemon) fail(`WORKSPACE_DAEMON_REFUSED: ${daemon}`);
    await this.#verifyAnchor();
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
    const state: LifecycleScopeState = { lifecycle: this, host: this.#host, operation, open: true, retained: 0 };
    scopes.set(scope, state);
    this.#active = scope;
    return finishWorkspaceActivity(
      () => fn(scope),
      async failed => {
        state.open = false;
        this.#active = null;
        const evidence = this.#held || state.retained > 0 ? null : await this.#close(operation.operationId).catch(() => null);
        const ended = evidence && (await endWorkspaceOperation(operation, { status: failed ? 'failed' : 'succeeded', evidenceDigest: evidence }));
        if (!ended || ended.status === 'refused' || ended.status === 'uncertain') {
          this.#held = evidence ? 'end-not-recorded' : 'unresolved-effects';
          return false;
        }
        return true;
      },
    );
  }

  /** Retains A through lease release. */
  retain(scope: WorkspaceEffectScope): () => void {
    this.#own(scope);
    const state = scopes.get(scope) ?? fail('UNAUTHENTIC_SCOPE');
    state.retained++;
    let released = false;
    return () => {
      if (released) return;
      this.#own(scope);
      released = true;
      state.retained--;
    };
  }

  /** Journalled create → inspect → persist ID → start/wait → exact-ID removal. */
  async run(scope: WorkspaceEffectScope, kind: 'helper' | 'execution', spec: LifecycleRunSpec, options: StructuredSpawnOptions, onName?: (name: string) => void): Promise<StructuredSpawnResult> {
    const operationId = this.#own(scope);
    const journal = await this.#read();
    for (const mount of spec.mounts) if (journal.volumes[mount.source]?.state !== 'created') fail(`UNOWNED_VOLUME: '${mount.source}' is not a journalled workspace volume`);
    const { name, id } = await this.#create(operationId, kind, spec);
    onName?.(name);
    await this.#mutate(j => this.#set(j, name, { state: 'start-intent' }));
    const result = await startAndWaitPinned(this.#host, id, spec.stdin === true, options, scope);
    await this.#remove(name, id, result.exitCode);
    if (!spawnSettled(result)) this.hold('launch-outcome-unknown');
    return result;
  }

  /** Retains original volumes read-only/no-copy in a never-started anchor. */
  async createAnchor(scope: WorkspaceEffectScope): Promise<void> {
    const operationId = this.#own(scope);
    const journal = await this.#read();
    if (journal.anchor !== null) fail('ANCHOR_EXISTS');
    const { repo, scratch } = this.volumes;
    if (journal.volumes[repo]?.state !== 'created' || journal.volumes[scratch]?.state !== 'created') fail('ANCHOR_VOLUMES_UNALLOCATED');
    await this.#create(operationId, 'anchor', this.#anchorSpec());
  }

  /** Refuses unexplained existing volumes. */
  async createVolume(scope: WorkspaceEffectScope, volumeId: string): Promise<void> {
    const operationId = this.#own(scope);
    const role = this.#role(volumeId);
    const entry = (await this.#read()).volumes[volumeId];
    if (entry?.state === 'created') return;
    if (entry && entry.state !== 'removed') this.#hold(`volume '${volumeId}' is ${entry.state}`);
    if ((await this.inspectVolume(scope, volumeId)) !== 'absent') fail(`UNEXPLAINED_EXISTING_VOLUME: '${volumeId}'`);
    await this.#volumeEffect(operationId, volumeId, role, ['create', `--label=uc03.lifecycle=${this.#bound.slice(7, 39)}`], 'create');
  }

  /** Removes a journalled view volume; anchored original volumes are never ordinarily removed. */
  async removeVolume(scope: WorkspaceEffectScope, volumeId: string): Promise<void> {
    const operationId = this.#own(scope);
    if (this.#role(volumeId) !== 'view') fail(`ORIGINAL_VOLUME_ANCHORED: '${volumeId}' cannot be removed by ordinary cleanup`);
    if ((await this.#read()).volumes[volumeId]?.state !== 'created') fail(`UNOWNED_VOLUME: '${volumeId}' is not a journalled view volume`);
    await this.#volumeEffect(operationId, volumeId, 'view', ['rm'], 'remove');
  }

  /** Intent → exact-name volume effect → resolution; an unconfirmed reply holds the intent. */
  async #volumeEffect(operationId: string, volumeId: string, role: LifecycleVolumeRole, verb: readonly string[], effect: 'create' | 'remove'): Promise<void> {
    await this.#mutate(j => {
      j.volumes[volumeId] = { role, state: `${effect}-intent`, operationId };
    });
    const result = await this.#docker(['volume', ...verb, volumeId], OP);
    if (!ok(result) || result.stdout.trim() !== volumeId) this.#hold(`volume '${volumeId}' ${effect} outcome unknown`);
    await this.#mutate(j => {
      j.volumes[volumeId] = { role, state: effect === 'create' ? 'created' : 'removed', operationId };
    });
  }

  /** Exact owned-volume inspection; failures never mean absence. */
  async inspectVolume(scope: WorkspaceEffectScope, volumeId: string): Promise<'present' | 'absent'> {
    this.#own(scope);
    this.#role(volumeId);
    return (await inspectPinnedVolume(this.#host, volumeId)) ?? fail(`VOLUME_INSPECT_FAILED: '${volumeId}'`);
  }

  inspectOnlySpawn(scope: WorkspaceEffectScope): StructuredSpawn {
    return async (command, args, options) => {
      this.#own(scope);
      const volumeId = inspectOnlyVolume(command, args);
      this.#role(volumeId);
      const result = await this.#docker(['volume', 'inspect', volumeId], options);
      return result ?? fail('VOLUME_INSPECT_FAILED');
    };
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

  #labels(operationId: string, kind: LifecycleContainerKind): string[] {
    return [`uc03.lifecycle=${this.#bound.slice(7, 39)}`, `uc03.operation=${operationId}`, `uc03.role=${kind}`];
  }

  #anchorSpec(): LifecycleRunSpec {
    return anchorRunSpec(this.#profile, this.volumes.repo, this.volumes.scratch);
  }

  async #create(operationId: string, kind: LifecycleContainerKind, spec: LifecycleRunSpec): Promise<{ name: string; id: string }> {
    const name = `${this.#host.namespace}-${kind}-${randomUUID()}`;
    const labels = this.#labels(operationId, kind);
    const args = createArguments({ ...spec, name }, this.#binding.platform, this.#profile.imageDigest, labels);
    await this.#mutate(j => {
      j.containers[name] = { kind, operationId, intent: computeCanonicalSha256(args), id: null, state: 'create-intent', exitCode: null };
    });
    const created = await this.#docker(args, OP);
    const id = ok(created) ? created.stdout.replace(/\n$/u, '') : '';
    // A lost reply may create later; never retry its name.
    if (!FULL_ID.test(id)) this.#hold(`create outcome unknown for '${name}'`);
    if (!(await this.#inspectMatches(id, name, spec.mounts, labels, 'created'))) {
      await this.#mutate(j => this.#set(j, name, { id, state: 'rejected' }));
      await this.#remove(name, id);
      fail('LAUNCH_INSPECT_REJECTED: created container does not match its journalled intent');
    }
    await this.#mutate(j => {
      this.#set(j, name, { id, state: 'created' });
      if (kind === 'anchor') j.anchor = name;
    });
    return { name, id };
  }

  async #inspectMatches(id: string, name: string, mounts: LifecycleRunSpec['mounts'], labels: readonly string[], status: string, neverStarted = false): Promise<boolean> {
    const result = await this.#docker(['container', 'inspect', id], OP);
    return ok(result) && inspectMatchesIntent(result.stdout, { id, name, imageDigest: this.#profile.imageDigest, mounts, labels, status, neverStarted });
  }

  /** Exact-ID removal, never volumes. */
  async #remove(name: string, id: string, exitCode: number | null = null): Promise<void> {
    await this.#mutate(j => this.#set(j, name, { state: 'remove-intent', exitCode }));
    if (!(await removeAndConfirmPinned(this.#host, id, this.#active))) this.#hold(`removal of '${name}' unconfirmed`);
    await this.#mutate(j => this.#set(j, name, { state: 'removed' }));
  }

  async #verifyAnchor(): Promise<void> {
    const journal = await this.#read();
    const { repo, scratch } = this.volumes;
    const allocated = journal.volumes[repo]?.state === 'created' || journal.volumes[scratch]?.state === 'created';
    if (journal.anchor === null) {
      if (allocated) fail('ANCHOR_MISSING: allocated original volumes have no journalled anchor');
      return;
    }
    const entry = journal.containers[journal.anchor];
    const labels = this.#labels(entry?.operationId ?? '', 'anchor');
    const valid = entry?.state === 'created' && entry.id !== null && (await this.#inspectMatches(entry.id, journal.anchor, this.#anchorSpec().mounts, labels, 'created', true));
    if (!valid) fail('ANCHOR_INVALID: the original-volume anchor is missing, replaced or was started');
  }

  /** Null while any effect remains unresolved. */
  async #close(operationId: string): Promise<string | null> {
    let evidence: string | null = null;
    await this.#mutate(j => {
      evidence = closeLifecycleOperation(j, this.#bound, operationId);
    });
    if (evidence === null) this.#held = 'unresolved-effects';
    return evidence;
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
    const raw = await this.#storage.readText(this.#storage.statePath(this.taskId, JOURNAL));
    if (raw === null) return { volumes: {}, containers: {}, anchor: null };
    return openLifecycleJournal(raw, this.#bound, this.#host.tier) ?? this.#hold('lifecycle journal corrupt or foreign');
  }

  async #mutate(change: (journal: LifecycleJournal) => void): Promise<void> {
    let writing = false;
    try {
      await this.#storage.locked(this.taskId, async () => {
        const journal = await this.#read();
        change(journal);
        writing = true;
        await this.#storage.writeJson(this.#storage.statePath(this.taskId, JOURNAL), sealLifecycleJournal(this.#bound, this.#host.tier, journal));
      });
    } catch (error) {
      // Unknown writes hold; pre-write refusals propagate.
      if (writing) this.#hold('lifecycle journal write outcome unknown');
      throw error;
    }
  }
}
