/**
 * Slice B journalled Docker lifecycle: every retained-volume effect runs inside one committed A operation and is
 * journalled before it happens; anything indeterminate stays unresolved and the A operation pending.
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
  type WorkspaceOperationHandle,
  type WorkspaceRecipientHandle,
} from '../persistence/adapters/workspace-operation-authority.ts';
import type { DurableStore } from '../persistence/store.ts';
import { anchorMounts, assertVolumeName, createArguments, inspectMatchesIntent, type RunArgumentSpec } from './docker-controller-argv.ts';
import type { StructuredSpawn, StructuredSpawnOptions, StructuredSpawnResult } from './docker-controller.ts';
import {
  callPinnedHost,
  inspectPinnedVolume,
  pinnedHostOf,
  removeAndConfirmPinned,
  spawnSucceeded as ok,
  startAndWaitPinned,
  type PinnedDockerHost,
  type TrustedDockerHost,
  type WorkspaceLifecycleRefusal,
} from './docker-spawn.ts';
import {
  closeLifecycleOperation,
  LIFECYCLE_PROTOCOL,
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
interface ScopeState {
  lifecycle: DockerOwnedLifecycle;
  operation: WorkspaceOperationHandle;
  open: boolean;
}
export type LifecycleRunSpec = Omit<RunArgumentSpec, 'name'>;

const lifecycles = new WeakSet<object>();
const scopes = new WeakMap<object, ScopeState>();

const fail = (code: string): never => {
  throw new Error(code);
};
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export type CreateLifecycleOptions = Readonly<{ store: DurableStore; binding: WorkspaceAuthorityBinding; recipient: WorkspaceRecipientHandle; host: TrustedDockerHost; profile: DockerProfile }>;

/** Mints the authentic lifecycle for one selected store/binding/recipient, or refuses without any effect. */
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
  const resources = Object.values(binding.resources);
  const { repoVolumeId: repo, scratchVolumeId: scratch } = binding.resources as Readonly<Record<string, string>>;
  if (!repo || !scratch || resources.length !== 2) return { status: 'refused', reason: 'resources-unsupported' };
  const bound = computeCanonicalSha256({
    protocol: LIFECYCLE_PROTOCOL,
    store: await realpath(store.baseDir),
    binding,
    host: { endpoint: host.endpoint, daemon: host.daemonIdentity, namespace: host.namespace, tier: host.tier },
  });
  const lifecycle = new DockerOwnedLifecycle(host, store, structuredClone(binding), recipient, bound, profile);
  const daemon = await lifecycle.verifyDaemon();
  if (daemon) return { status: 'refused', reason: daemon };
  lifecycles.add(lifecycle);
  return lifecycle;
}

export function isDockerOwnedLifecycle(value: unknown): value is DockerOwnedLifecycle {
  return isRecord(value) && lifecycles.has(value);
}

/** The open scope's lifecycle; copies, closed or foreign scopes throw before any effect. */
export function openScopeLifecycle(scope: unknown): DockerOwnedLifecycle {
  const state = isRecord(scope) ? scopes.get(scope) : undefined;
  if (!state) return fail('WORKSPACE_AUTHORITY_REQUIRED: an authentic workspace operation is required');
  return state.open ? state.lifecycle : fail('STALE_WORKSPACE_OPERATION: the workspace operation has ended');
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

  /** Use {@link createDockerOwnedLifecycle}: only instances it registers are authentic. */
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

  /** Null when the pinned endpoint reports the bound daemon identity; otherwise the refusal reason. */
  async verifyDaemon(): Promise<string | null> {
    const info = await this.#docker(['info', '--format', '{{.ID}}'], OP);
    return ok(info) && info.stdout.trim() === this.#host.daemonIdentity ? null : 'daemon-identity-unverified';
  }

  /** One serialized A operation around `fn`; it ends only when every journalled effect is resolved. */
  async withOperation<T>(kind: string, fn: (scope: WorkspaceEffectScope) => Promise<T>): Promise<T> {
    if (!lifecycles.has(this)) fail('UNAUTHENTIC_LIFECYCLE');
    if (this.#held) fail(`WORKSPACE_LIFECYCLE_HELD: ${this.#held}`);
    if (this.#active) fail('WORKSPACE_OPERATION_PENDING: one workspace operation at a time');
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
    const state: ScopeState = { lifecycle: this, operation, open: true };
    scopes.set(scope, state);
    this.#active = scope;
    let result: { value: T } | { error: unknown };
    try {
      result = { value: await fn(scope) };
    } catch (error) {
      // Recover: the terminal record must still be reconciled before the failure surfaces.
      result = { error };
    }
    state.open = false;
    this.#active = null;
    const evidence = await this.#close(operation.operationId).catch(() => null);
    const failed = 'error' in result;
    const ended = evidence && (await endWorkspaceOperation(operation, { status: failed ? 'failed' : 'succeeded', evidenceDigest: evidence }));
    if (!ended || ended.status === 'refused' || ended.status === 'uncertain') {
      this.#held = evidence ? 'end-not-recorded' : 'unresolved-effects';
      throw new Error('WORKSPACE_EFFECT_UNRESOLVED: the workspace operation remains pending', 'error' in result ? { cause: result.error } : undefined);
    }
    if ('error' in result) throw result.error;
    return result.value;
  }

  /** Journalled create → inspect → persist ID → start/wait → exact-ID removal. */
  async run(scope: WorkspaceEffectScope, kind: 'helper' | 'execution', spec: LifecycleRunSpec, options: StructuredSpawnOptions, onName?: (name: string) => void): Promise<StructuredSpawnResult> {
    const operationId = this.#own(scope);
    const journal = await this.#read();
    for (const mount of spec.mounts) if (journal.volumes[mount.source]?.state !== 'created') fail(`UNOWNED_VOLUME: '${mount.source}' is not a journalled workspace volume`);
    const { name, id } = await this.#create(operationId, kind, spec);
    onName?.(name);
    await this.#mutate(j => this.#set(j, name, { state: 'start-intent' }));
    const result = await startAndWaitPinned(this.#host, id, spec.stdin === true, options);
    await this.#remove(name, id, result.exitCode);
    return result;
  }

  /** The never-started original-volume anchor: read-only, no-copy, retained for the workspace lifetime. */
  async createAnchor(scope: WorkspaceEffectScope): Promise<void> {
    const operationId = this.#own(scope);
    const journal = await this.#read();
    if (journal.anchor !== null) fail('ANCHOR_EXISTS');
    const { repo, scratch } = this.volumes;
    if (journal.volumes[repo]?.state !== 'created' || journal.volumes[scratch]?.state !== 'created') fail('ANCHOR_VOLUMES_UNALLOCATED');
    await this.#create(operationId, 'anchor', this.#anchorSpec());
  }

  /** Creates an absent owned volume; an unexplained existing volume refuses. */
  async createVolume(scope: WorkspaceEffectScope, volumeId: string): Promise<void> {
    const operationId = this.#own(scope);
    const role = this.#role(volumeId);
    const entry = (await this.#read()).volumes[volumeId];
    if (entry?.state === 'created') return;
    if (entry && entry.state !== 'removed') this.#hold(`volume '${volumeId}' is ${entry.state}`);
    if ((await this.inspectVolume(scope, volumeId)) !== 'absent') fail(`UNEXPLAINED_EXISTING_VOLUME: '${volumeId}'`);
    await this.#volumeEffect(operationId, volumeId, role, ['create', `--label=uc03.lifecycle=${this.#bound.slice(7, 39)}`], 'create');
  }

  /** Removes a journalled view volume; original volumes are anchored and never ordinarily removed. */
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

  /** Exact inspect of an owned volume through the pinned endpoint; failures throw, never mean absence. */
  async inspectVolume(scope: WorkspaceEffectScope, volumeId: string): Promise<'present' | 'absent'> {
    this.#own(scope);
    this.#role(volumeId);
    return (await inspectPinnedVolume(this.#host, volumeId)) ?? fail(`VOLUME_INSPECT_FAILED: '${volumeId}'`);
  }

  /** Endpoint-pinned spawn restricted to `volume inspect` of an owned volume, for the strict measurement parser. */
  inspectOnlySpawn(scope: WorkspaceEffectScope): StructuredSpawn {
    return async (command, args, options) => {
      this.#own(scope);
      const [verb, action, volumeId, ...rest] = args;
      if (command !== 'docker' || verb !== 'volume' || action !== 'inspect' || volumeId === undefined || rest.length) fail('LIFECYCLE_INSPECT_ONLY');
      this.#role(volumeId as string);
      const result = await this.#docker(['volume', 'inspect', volumeId as string], options);
      return result ?? fail('VOLUME_INSPECT_FAILED');
    };
  }

  /** Journalled view volumes other than `keep`. */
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
    const { user, limits } = this.#profile;
    return { user, memoryBytes: limits.maxMemoryBytes, cpus: limits.maxCpuCores, pids: limits.maxPids, mounts: anchorMounts(this.volumes.repo, this.volumes.scratch), tail: ['true'] };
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
    // A lost or malformed reply may still create later: the intent stays unresolved and nothing is retried.
    if (!FULL_ID.test(id)) this.#hold(`create outcome unknown for '${name}'`);
    if (!(await this.#inspectMatches(id, name, spec.mounts, labels, 'created'))) {
      await this.#mutate(j => this.#set(j, name, { id, state: 'rejected' }));
      await this.#remove(name, id);
      fail('LAUNCH_INSPECT_REJECTED: created container does not match its journalled intent');
    }
    // The anchor pointer commits with its validated ID, before anything relies on it.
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

  /** Exact-ID force removal (never `-v`) confirmed by a same-endpoint exact not-found. */
  async #remove(name: string, id: string, exitCode: number | null = null): Promise<void> {
    await this.#mutate(j => this.#set(j, name, { state: 'remove-intent', exitCode }));
    if (!(await removeAndConfirmPinned(this.#host, id))) this.#hold(`removal of '${name}' unconfirmed`);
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

  /** Records the operation's resolution; null (held) while any of its effects is unresolved. */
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
    return callPinnedHost(this.#host, args, options);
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
      // Translate: an unknown write outcome holds the operation; a refusal before writing surfaces unchanged.
      if (writing) this.#hold('lifecycle journal write outcome unknown');
      throw error;
    }
  }
}
