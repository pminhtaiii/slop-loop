import { isCanonicalRelativePath, isProtectedPath } from '../contracts/foundation/uc03.ts';
import type { ExecutionLimits } from '../contracts/foundation/uc03.ts';
import { computeFileDigest, DEFAULT_MAX_OUTPUT_BYTES, SHA256_HEX_REGEX, truncateUtf8 } from './docker-workspace-policy.ts';
import { assertPlan, assertVolumeName, snapshotDockerProfile, parseSnapshotEntries, SNAPSHOT_SCRIPT, WRITE_SCRIPT } from './docker-controller-argv.ts';
import { isDockerOwnedLifecycle, openScopeLifecycle, type DockerOwnedLifecycle, type LifecycleRunSpec } from './docker-owned-lifecycle.ts';
import { mirrorRepositoryVolume } from './docker-repository-mirror.ts';
import { measureRepositoryVolume } from './docker-repository-measurement.ts';
import { observeContainer, type ContainerObservation } from './docker-container-observation.ts';
import type {
  DockerControllerOptions,
  CanonicalRepositorySnapshot,
  ContainerExecutionOptions,
  ContainerExecutionOutput,
  DockerContainerPlan,
  DockerLifecycleController as DockerLifecycleControllerPort,
  DockerProfile,
  MaterializeViewParams,
  WorkspaceEffectScope,
} from './docker-workspace-types.ts';
import { ambientWorkspaceOperation, withWorkspaceOperation } from './docker-workspace-types.ts';

import type { StructuredSpawn, StructuredSpawnOptions, StructuredSpawnResult } from './docker-workspace-types.ts';
export type { StructuredSpawn, StructuredSpawnOptions, StructuredSpawnResult } from './docker-workspace-types.ts';

export type { DockerControllerOptions } from './docker-workspace-types.ts';

const PLATFORM_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)?$/;
const VOLUME_OP_OPTIONS: StructuredSpawnOptions = Object.freeze({ timeoutMs: 30_000, maxOutputBytes: 64 * 1024 });
// shortcut: 8 MiB view payload ceiling, raise when a pinned case repository legitimately exceeds it.
const MAX_VIEW_PAYLOAD_BYTES = 8 * 1024 * 1024;

function failureDetail(stderr: string): string {
  return truncateUtf8(stderr, 2048).text;
}

/** Every effect requires an installed lifecycle and open scope; observeContainer grants no authority. */
export class DockerLifecycleController implements DockerLifecycleControllerPort {
  readonly provenance = 'real' as const;
  readonly #brand = true;

  private readonly trustedProfile: DockerProfile;
  private readonly platform: string;
  private readonly spawnProcess: StructuredSpawn;
  private readonly resolveWorkspaceBinding: DockerControllerOptions['resolveWorkspace'];
  readonly #lifecycles = new Map<string, DockerOwnedLifecycle>();
  readonly #mirrors = new Set<string>();
  private readonly uncertainWorkspaces = new Set<string>();
  private readonly supersededVolumes = new Set<string>();
  private readonly currentViewVolume = new Map<string, string>();
  private readonly volumeOwners = new Map<string, string>();

  /** Branded instances only; a structural `provenance: 'real'` object never enforces. */
  static isAuthentic(value: unknown): value is DockerLifecycleController {
    return typeof value === 'object' && value !== null && #brand in value;
  }

  constructor(options: DockerControllerOptions) {
    if (!options || typeof options !== 'object') throw new Error('INVALID_CONTROLLER_OPTIONS: options must be an object');
    if (typeof options.spawn !== 'function') throw new Error('SPAWN_REQUIRED: an injected structured process spawn is required');
    if (typeof options.resolveWorkspace !== 'function') throw new Error('WORKSPACE_RESOLVER_REQUIRED: an injected workspace volume/revision resolver is required');
    if (typeof options.platform !== 'string' || !PLATFORM_RE.test(options.platform.trim())) {
      throw new Error(`INVALID_PLATFORM: '${String(options.platform)}' is not a pinned engine platform such as linux/amd64`);
    }
    const profile = snapshotDockerProfile(options.profile);
    if (!profile) throw new Error('INVALID_DOCKER_PROFILE');
    this.trustedProfile = profile;
    this.platform = options.platform.trim();
    this.spawnProcess = options.spawn;
    this.resolveWorkspaceBinding = options.resolveWorkspace;
  }

  get platformPin(): string {
    return this.platform;
  }

  /** Installs one authentic lifecycle per workspace; nothing else grants this controller workspace effects. */
  installWorkspaceLifecycle(lifecycle: DockerOwnedLifecycle): void {
    if (!isDockerOwnedLifecycle(lifecycle)) throw new Error('UNAUTHENTIC_LIFECYCLE: only a lifecycle minted from selected authority can be installed');
    if (!lifecycle.matchesProfile(this.trustedProfile)) throw new Error('LIFECYCLE_PROFILE_MISMATCH');
    if (lifecycle.platform !== this.platform) throw new Error('LIFECYCLE_PLATFORM_MISMATCH');
    if (this.#lifecycles.has(lifecycle.workspaceId)) throw new Error(`LIFECYCLE_ALREADY_INSTALLED: '${lifecycle.workspaceId}'`);
    this.#lifecycles.set(lifecycle.workspaceId, lifecycle);
  }

  /** Runs `fn` in `outer` or the ambient operation (which must govern this workspace), else in one new ambient operation. */
  async operate<T>(workspaceId: string, kind: string, outer: WorkspaceEffectScope | undefined, fn: (scope: WorkspaceEffectScope) => Promise<T>): Promise<T> {
    const scope = outer ?? ambientWorkspaceOperation();
    if (scope !== undefined) {
      this.assertScope(workspaceId, scope);
      return withWorkspaceOperation(scope, () => fn(scope));
    }
    const lifecycle = this.#lifecycles.get(workspaceId);
    if (!lifecycle) throw new Error(`WORKSPACE_AUTHORITY_REQUIRED: no selected workspace authority is installed for '${workspaceId}'`);
    return lifecycle.withOperation(kind, opened => withWorkspaceOperation(opened, () => fn(opened)));
  }

  /** Checks the installed open scope before metadata mutation. */
  assertScope(workspaceId: string, operation: WorkspaceEffectScope | undefined): void {
    const scope = operation ?? ambientWorkspaceOperation();
    const lifecycle = openScopeLifecycle(scope);
    if (!lifecycle.transportScopeOpen(scope)) throw new Error('WORKSPACE_LIFECYCLE_HELD');
    if (this.#lifecycles.get(workspaceId) !== lifecycle) throw new Error(`FOREIGN_WORKSPACE_OPERATION: the operation does not govern '${workspaceId}'`);
  }

  /** No ambient scope is lent: the callback can read manager-owned metadata only. */
  observeApprovalActivity<T>(workspaceId: string, read: () => T): Promise<T | null> {
    return this.#lifecycles.get(workspaceId)?.observeActivity(read) ?? Promise.resolve(null);
  }

  hasJournalledAnchor(workspaceId: string): Promise<boolean> {
    this.assertScope(workspaceId, undefined);
    return this.#lifecycles.get(workspaceId)?.hasAnchor() ?? Promise.resolve(false);
  }

  /** Creates the never-started original-volume anchor inside the allocation operation. */
  async createAnchor(workspaceId: string, operation: WorkspaceEffectScope): Promise<void> {
    this.assertScope(workspaceId, operation);
    return this.#lifecycle(operation).createAnchor(operation);
  }

  /** Observes bytes only; durable exclusion/incarnation proof is still required before restart admission. */
  async measureRepositoryVolume(volumeId: string, operation?: WorkspaceEffectScope): Promise<CanonicalRepositorySnapshot> {
    operation ??= ambientWorkspaceOperation();
    assertVolumeName(volumeId);
    const lifecycle = this.#lifecycle(operation);
    return measureRepositoryVolume(volumeId, this.trustedProfile, lifecycle.inspectOnlySpawn(operation as WorkspaceEffectScope), (spec, options) => this.#run(operation, 'helper', spec, options));
  }

  /** Mirrors trusted host files into a canonical volume and returns its measured tree revision. */
  async mirrorRepository(volumeId: string, files: Readonly<Record<string, Uint8Array>>, operation?: WorkspaceEffectScope): Promise<string> {
    assertVolumeName(volumeId);
    this.#lifecycle(operation);
    if (this.#mirrors.has(volumeId)) throw new Error('MIRROR_HELPER_PENDING');
    this.#mirrors.add(volumeId);
    try {
      return await mirrorRepositoryVolume(volumeId, files, this.trustedProfile, (spec, options) => this.#run(operation, 'helper', spec, options));
    } catch (error) {
      this.#lifecycle(operation).hold('mirror-unverified');
      throw error;
    } finally {
      this.#mirrors.delete(volumeId);
    }
  }

  observeContainer(id: string): Promise<ContainerObservation> {
    return observeContainer(id, this.spawnProcess, VOLUME_OP_OPTIONS);
  }

  /** Workspaces whose last execution ended with unknown effects. */
  getUncertainWorkspaces(): readonly string[] {
    return [...this.uncertainWorkspaces].sort();
  }

  /** Idempotent for journalled volumes; an unexplained pre-existing volume refuses. */
  async createVolume(volumeId: string, operation?: WorkspaceEffectScope): Promise<void> {
    operation ??= ambientWorkspaceOperation();
    return this.#lifecycle(operation).createVolume(operation as WorkspaceEffectScope, volumeId);
  }

  async hasVolume(volumeId: string, operation?: WorkspaceEffectScope): Promise<boolean> {
    operation ??= ambientWorkspaceOperation();
    return (await this.#lifecycle(operation).inspectVolume(operation as WorkspaceEffectScope, volumeId)) === 'present';
  }

  async hasVolumeStrict(volumeId: string, operation?: WorkspaceEffectScope): Promise<boolean> {
    return this.hasVolume(volumeId, operation);
  }

  /** Returns tracked view volume IDs (current and any remaining superseded) owned by the workspace. */
  getWorkspaceViewVolumes(workspaceId: string): readonly string[] {
    this.assertScope(workspaceId, undefined);
    const out: string[] = [];
    const current = this.currentViewVolume.get(workspaceId);
    if (current !== undefined) out.push(current);
    for (const volumeId of this.supersededVolumes) {
      if (this.volumeOwners.get(volumeId) === workspaceId && !out.includes(volumeId)) out.push(volumeId);
    }
    return out;
  }

  async removeVolume(volumeId: string, operation?: WorkspaceEffectScope): Promise<void> {
    operation ??= ambientWorkspaceOperation();
    await this.#lifecycle(operation).removeVolume(operation as WorkspaceEffectScope, volumeId);
    const owner = this.volumeOwners.get(volumeId);
    if (owner !== undefined && this.currentViewVolume.get(owner) === volumeId) this.currentViewVolume.delete(owner);
    this.supersededVolumes.delete(volumeId);
    this.volumeOwners.delete(volumeId);
  }

  async getCanonicalSnapshot(workspaceId: string, operation?: WorkspaceEffectScope): Promise<CanonicalRepositorySnapshot> {
    this.assertScope(workspaceId, operation);
    const binding = this.resolveWorkspaceBinding(workspaceId);
    if (!binding) throw new Error(`WORKSPACE_NOT_FOUND: no canonical repository volume is bound to workspace '${workspaceId}'`);
    assertVolumeName(binding.repoVolumeId);
    if (!SHA256_HEX_REGEX.test(binding.canonicalRevisionDigest)) {
      throw new Error(`INVALID_REVISION_DIGEST: workspace '${workspaceId}' revision '${binding.canonicalRevisionDigest}' must be a sha256 hex digest`);
    }

    const limits = this.trustedProfile.limits;
    const result = await this.#run(operation, 'helper', this.#helperSpec([{ source: binding.repoVolumeId, target: '/workspace/repo', readOnly: true }], ['python3', '-c', SNAPSHOT_SCRIPT]), {
      timeoutMs: limits.timeoutMs,
      maxOutputBytes: limits.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES,
    });
    if (result.timedOut) throw new Error(`SNAPSHOT_READ_TIMEOUT: workspace '${workspaceId}'`);
    if (result.truncated === true) throw new Error(`SNAPSHOT_OUTPUT_TOO_LARGE: workspace '${workspaceId}' exceeded the output ceiling`);
    if (result.exitCode !== 0) throw new Error(`SNAPSHOT_READ_FAILED: workspace '${workspaceId}': ${failureDetail(result.stderr)}`);

    const entries = parseSnapshotEntries(result.stdout);
    if (entries.length === 0) throw new Error(`EMPTY_CANONICAL_SNAPSHOT: workspace '${workspaceId}' has no canonical repository entries`);
    return { canonicalRevisionDigest: binding.canonicalRevisionDigest, entries };
  }

  async materializeView(params: MaterializeViewParams): Promise<void> {
    const operation = params?.operation ?? ambientWorkspaceOperation();
    this.#lifecycle(operation);
    const view = params?.view;
    if (!view || typeof view !== 'object') throw new Error('INVALID_MATERIALIZE_PARAMS: view is required');
    if (view.mountedReadOnly !== true) throw new Error('COMMAND_VIEW_NOT_READONLY: admitted views must be mounted read-only');
    if (typeof view.workspaceId !== 'string' || view.workspaceId.length === 0) throw new Error('INVALID_MATERIALIZE_PARAMS: view.workspaceId is required');
    this.assertScope(view.workspaceId, operation);
    assertVolumeName(view.viewId);
    assertVolumeName(view.scratchIdentity);

    // Only bytes the view builder already admitted may reach the view volume.
    const admitted = new Map(view.admittedFiles.map(file => [file.path, file.digest]));
    const files = Object.entries(params.files ?? {});
    if (files.length === 0) throw new Error('EMPTY_MATERIALIZE_FILES: no permitted files were supplied for the view');
    // The volume must be exactly the admitted set, so an omitted admitted file cannot be silently absent.
    if (files.length !== admitted.size) {
      throw new Error(`VIEW_FILE_SET_MISMATCH: view '${view.viewId}' admits ${admitted.size} file(s) but ${files.length} were supplied`);
    }

    const payload: { path: string; b64: string }[] = [];
    for (const [filePath, content] of files) {
      if (!isCanonicalRelativePath(filePath) || isProtectedPath(filePath)) {
        throw new Error(`UNSAFE_VIEW_PATH: '${filePath}' cannot be written into an admitted view`);
      }
      const bytes = typeof content === 'string' ? Buffer.from(content, 'utf8') : Buffer.from(content);
      if (admitted.get(filePath) !== computeFileDigest(bytes)) {
        throw new Error(`UNADMITTED_VIEW_FILE: '${filePath}' is not an admitted file of view '${view.viewId}'`);
      }
      payload.push({ path: filePath, b64: bytes.toString('base64') });
    }
    const stdin = JSON.stringify({ files: payload });
    if (Buffer.byteLength(stdin, 'utf8') > MAX_VIEW_PAYLOAD_BYTES) throw new Error('VIEW_PAYLOAD_TOO_LARGE: admitted view exceeds the materialization ceiling');

    // The view volume must be exactly the admitted set, so a journalled earlier materialization is replaced
    // rather than written over (WRITE_SCRIPT never deletes files); an unjournalled one refuses.
    if ((await this.#lifecycle(operation).viewVolumes()).includes(view.viewId)) await this.removeVolume(view.viewId, operation);
    await this.createVolume(view.viewId, operation);
    // Owned before the write, so a failed write leaves the volume where release and cleanup find it.
    this.volumeOwners.set(view.viewId, view.workspaceId);
    this.supersededVolumes.add(view.viewId);
    const limits = this.trustedProfile.limits;
    // This view volume is the only writable target here; execution re-mounts it read-only.
    const spec = { ...this.#helperSpec([{ source: view.viewId, target: '/workspace/repo', readOnly: false }], ['python3', '-c', WRITE_SCRIPT]), stdin: true };
    const result = await this.#run(operation, 'helper', spec, { timeoutMs: limits.timeoutMs, maxOutputBytes: limits.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES, stdin });
    if (result.timedOut || result.exitCode !== 0) throw new Error(`VIEW_MATERIALIZATION_FAILED: ${failureDetail(result.stderr)}`);

    const previous = this.currentViewVolume.get(view.workspaceId);
    if (previous !== undefined && previous !== view.viewId) this.supersededVolumes.add(previous);
    // A re-activated volume is live again, so cleanup must not remove it as superseded.
    this.supersededVolumes.delete(view.viewId);
    this.currentViewVolume.set(view.workspaceId, view.viewId);
    this.volumeOwners.set(view.viewId, view.workspaceId);
    this.volumeOwners.set(view.scratchIdentity, view.workspaceId);
  }

  async executeContainer(plan: DockerContainerPlan, options?: ContainerExecutionOptions): Promise<ContainerExecutionOutput> {
    const limits = this.assertPlan(plan);
    const operation = options?.operation ?? ambientWorkspaceOperation();
    const lifecycle = this.#lifecycle(operation);
    const repoMount = plan.mounts[0];
    const scratchMount = plan.mounts[1];
    if (!repoMount || !scratchMount) throw new Error('INVALID_MOUNTS: a container plan requires both workspace mounts');
    const workspaceId = lifecycle.workspaceId;

    const started = performance.now();
    const spec: LifecycleRunSpec = {
      user: plan.user,
      memoryBytes: limits.maxMemoryBytes,
      cpus: limits.maxCpuCores,
      pids: limits.maxPids,
      mounts: plan.mounts,
      workingDirectory: plan.workingDirectory,
      env: plan.env,
      tail: [plan.executable, ...plan.argv],
    };
    const runOptions = { timeoutMs: limits.timeoutMs, maxOutputBytes: limits.maxOutputBytes, ...(options?.signal === undefined ? {} : { signal: options.signal }) };
    // The run removes the exact container before returning; unconfirmed removal holds the operation.
    const result = await lifecycle.run(operation as WorkspaceEffectScope, 'execution', spec, runOptions, options?.onStarted);
    const durationMs = result.durationMs ?? Math.round(performance.now() - started);

    const cancelled = result.cancelled === true || options?.signal?.aborted === true;
    if (cancelled && !result.timedOut && repoMount.readOnly) throw new Error('COMMAND_CANCELLED: execution container removed on cancellation');
    // Container termination is confirmed, but writable scratch effects of an unfinished run stay unknown.
    if (result.timedOut || result.exitCode === null) this.uncertainWorkspaces.add(workspaceId);
    if (!result.timedOut && result.exitCode === null) {
      throw new Error('INDETERMINATE_EXECUTION: the container ended without an exit code or timeout; the effect is uncertain');
    }

    const stdout = truncateUtf8(result.stdout, limits.maxOutputBytes);
    const stderr = truncateUtf8(result.stderr, Math.max(0, limits.maxOutputBytes - stdout.byteLength));
    return { exitCode: result.exitCode, stdout: stdout.text, stderr: stderr.text, durationMs, timedOut: result.timedOut };
  }

  /** Removes the operation workspace's superseded journalled views; never anchors or original volumes. Unscoped calls do nothing. */
  async cleanup(operation?: WorkspaceEffectScope): Promise<void> {
    if (operation === undefined) return;
    const lifecycle = this.#lifecycle(operation);
    if (this.uncertainWorkspaces.has(lifecycle.workspaceId)) return;
    for (const volumeId of [...this.supersededVolumes]) {
      if (this.volumeOwners.get(volumeId) !== lifecycle.workspaceId) continue;
      await this.removeVolume(volumeId, operation);
    }
  }

  /** The installed lifecycle governing an open scope; refuses before any spawn otherwise. */
  #lifecycle(operation: WorkspaceEffectScope | undefined): DockerOwnedLifecycle {
    const lifecycle = openScopeLifecycle(operation ?? ambientWorkspaceOperation());
    if (this.#lifecycles.get(lifecycle.workspaceId) !== lifecycle) throw new Error('FOREIGN_WORKSPACE_OPERATION: the operation is not installed on this controller');
    return lifecycle;
  }

  #run(operation: WorkspaceEffectScope | undefined, kind: 'helper', spec: LifecycleRunSpec, options: StructuredSpawnOptions): Promise<StructuredSpawnResult> {
    operation ??= ambientWorkspaceOperation();
    return this.#lifecycle(operation).run(operation as WorkspaceEffectScope, kind, spec, options);
  }

  #helperSpec(mounts: LifecycleRunSpec['mounts'], tail: readonly string[]): LifecycleRunSpec {
    const limits = this.trustedProfile.limits;
    return { user: this.trustedProfile.user, memoryBytes: limits.maxMemoryBytes, cpus: limits.maxCpuCores, pids: limits.maxPids, mounts, tail };
  }

  /** Validates a plan against the pinned trusted profile and limits before anything is spawned. */
  private assertPlan(plan: DockerContainerPlan): ExecutionLimits {
    return assertPlan(plan, this.trustedProfile);
  }
}
