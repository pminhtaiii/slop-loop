import { randomUUID } from 'node:crypto';
import { isCanonicalRelativePath, isProtectedPath } from '../contracts/foundation/uc03.ts';
import type { ExecutionLimits } from '../contracts/foundation/uc03.ts';
import { computeFileDigest, DEFAULT_MAX_OUTPUT_BYTES, SHA256_HEX_REGEX, truncateUtf8, validateDockerProfile } from './docker-workspace-policy.ts';
import { assertPlan, assertVolumeName, parseSnapshotEntries, runArguments, SNAPSHOT_SCRIPT, WRITE_SCRIPT, type RunArgumentSpec } from './docker-controller-argv.ts';
import { confirmedContainerRemoval, mirrorRepositoryVolume, runRepositoryHelper } from './docker-repository-mirror.ts';
import { measureRepositoryVolume } from './docker-repository-measurement.ts';
import { observeContainer, type ContainerObservation } from './docker-container-observation.ts';
import type {
  CanonicalRepositorySnapshot,
  ContainerExecutionOptions,
  ContainerExecutionOutput,
  DockerContainerPlan,
  DockerLifecycleController as DockerLifecycleControllerPort,
  DockerProfile,
  MaterializeViewParams,
} from './docker-workspace-types.ts';

/** Structured process spawn: argv array plus options, never a shell string. */
export interface StructuredSpawnOptions {
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
  readonly stdin?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface StructuredSpawnResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  /** True when stopped by an explicit caller AbortSignal. */
  readonly cancelled?: boolean | undefined;
  /** True when the captured output hit maxOutputBytes. */
  readonly truncated?: boolean | undefined;
}

export type StructuredSpawn = (command: string, args: readonly string[], options: StructuredSpawnOptions) => Promise<StructuredSpawnResult>;

export interface DockerControllerOptions {
  readonly profile: DockerProfile;
  readonly platform: string;
  readonly spawn: StructuredSpawn;
  /**
   * Trusted host binding from workspace to its canonical repository volume and revision digest.
   * The lifecycle port keys snapshots by workspaceId only, so this association cannot be derived here.
   */
  readonly resolveWorkspace: (workspaceId: string) => { readonly repoVolumeId: string; readonly canonicalRevisionDigest: string } | undefined;
}

const PLATFORM_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)?$/;
const VOLUME_OP_OPTIONS: StructuredSpawnOptions = Object.freeze({ timeoutMs: 30_000, maxOutputBytes: 64 * 1024 });
// shortcut: 8 MiB view payload ceiling, raise when a pinned case repository legitimately exceeds it.
const MAX_VIEW_PAYLOAD_BYTES = 8 * 1024 * 1024;

interface ContainerRecord {
  readonly name: string;
  readonly kind: 'execution' | 'helper';
  /** Unknown effects (timeout / no exit code): preserved for reconciliation instead of deleted. */
  uncertain: boolean;
  readonly mirrorVolume?: string;
  mirrorRunning?: boolean;
}

function failureDetail(stderr: string): string {
  return truncateUtf8(stderr, 2048).text;
}

export class DockerLifecycleController implements DockerLifecycleControllerPort {
  readonly provenance = 'real' as const;

  private readonly trustedProfile: DockerProfile;
  private readonly platform: string;
  private readonly spawnProcess: StructuredSpawn;
  private readonly resolveWorkspaceBinding: DockerControllerOptions['resolveWorkspace'];
  private readonly createdVolumes = new Set<string>();
  private readonly volumeOwners = new Map<string, string>();
  private readonly uncertainWorkspaces = new Set<string>();
  private readonly containers = new Set<ContainerRecord>();
  private readonly supersededVolumes = new Set<string>();
  private readonly currentViewVolume = new Map<string, string>();
  private unattributedUncertainty = false;

  constructor(options: DockerControllerOptions) {
    if (!options || typeof options !== 'object') throw new Error('INVALID_CONTROLLER_OPTIONS: options must be an object');
    if (typeof options.spawn !== 'function') throw new Error('SPAWN_REQUIRED: an injected structured process spawn is required');
    if (typeof options.resolveWorkspace !== 'function') throw new Error('WORKSPACE_RESOLVER_REQUIRED: an injected workspace volume/revision resolver is required');
    if (typeof options.platform !== 'string' || !PLATFORM_RE.test(options.platform.trim())) {
      throw new Error(`INVALID_PLATFORM: '${String(options.platform)}' is not a pinned engine platform such as linux/amd64`);
    }
    const profileRes = validateDockerProfile(options.profile);
    if (!profileRes.ok) throw new Error(`INVALID_DOCKER_PROFILE: ${profileRes.errors.map(e => e.message).join('; ')}`);
    this.trustedProfile = Object.freeze(profileRes.value);
    this.platform = options.platform.trim();
    this.spawnProcess = options.spawn;
    this.resolveWorkspaceBinding = options.resolveWorkspace;
  }

  get platformPin(): string {
    return this.platform;
  }

  /** Observes bytes only; durable exclusion/incarnation proof is still required before restart admission. */
  measureRepositoryVolume(volumeId: string): Promise<CanonicalRepositorySnapshot> {
    assertVolumeName(volumeId);
    return measureRepositoryVolume(volumeId, this.trustedProfile, this.spawnProcess, (spec, options) => {
      const record = this.trackContainer('helper');
      return runRepositoryHelper(this.spawnProcess, this.runArguments({ ...spec, name: record.name }), options, () => this.containers.delete(record));
    });
  }

  /** Mirrors trusted host files into a canonical volume and returns its measured tree revision. */
  mirrorRepository(volumeId: string, files: Readonly<Record<string, Uint8Array>>): Promise<string> {
    assertVolumeName(volumeId);
    return mirrorRepositoryVolume(volumeId, files, this.trustedProfile, async (spec, options) => {
      if ([...this.containers].some(record => record.mirrorVolume === volumeId)) throw new Error('MIRROR_HELPER_PENDING');
      const record = this.trackContainer('helper', volumeId);
      record.mirrorRunning = true;
      try {
        return await runRepositoryHelper(this.spawnProcess, this.runArguments({ ...spec, name: record.name }), options, () => this.containers.delete(record));
      } finally {
        record.mirrorRunning = false;
      }
    });
  }

  observeContainer(id: string): Promise<ContainerObservation> {
    return observeContainer(id, this.spawnProcess, VOLUME_OP_OPTIONS);
  }

  /** Workspaces whose last execution ended with unknown effects; their containers and volumes are preserved. */
  getUncertainWorkspaces(): readonly string[] {
    return [...this.uncertainWorkspaces].sort();
  }

  /** Idempotent: creating a volume this controller already created is a no-op. */
  async createVolume(volumeId: string): Promise<void> {
    assertVolumeName(volumeId);
    if (this.createdVolumes.has(volumeId)) return;
    const result = await this.spawnProcess('docker', ['volume', 'create', volumeId], VOLUME_OP_OPTIONS);
    if (result.timedOut || result.exitCode !== 0) throw new Error(`VOLUME_CREATE_FAILED: '${volumeId}': ${failureDetail(result.stderr)}`);
    this.createdVolumes.add(volumeId);
  }

  async hasVolume(volumeId: string): Promise<boolean> {
    assertVolumeName(volumeId);
    const result = await this.spawnProcess('docker', ['volume', 'inspect', volumeId], VOLUME_OP_OPTIONS);
    if (result.timedOut) throw new Error(`VOLUME_INSPECT_TIMEOUT: '${volumeId}'`);
    return result.exitCode === 0;
  }

  /** Inspects a volume strictly for terminal release: only confirmed "no such volume" returns false. */
  async hasVolumeStrict(volumeId: string): Promise<boolean> {
    assertVolumeName(volumeId);
    const result = await this.spawnProcess('docker', ['volume', 'inspect', volumeId], VOLUME_OP_OPTIONS);
    if (result.timedOut) throw new Error(`VOLUME_INSPECT_TIMEOUT: '${volumeId}'`);
    if (result.exitCode === 0) return true;
    if (result.exitCode !== null && result.truncated !== true && /\bno such volume\b/iu.test(result.stderr)) return false;
    throw new Error(`VOLUME_INSPECT_FAILED: '${volumeId}': ${failureDetail(result.stderr)}`);
  }

  /** Returns tracked view volume IDs (current and any remaining superseded) owned by the workspace. */
  getWorkspaceViewVolumes(workspaceId: string): readonly string[] {
    const out: string[] = [];
    const current = this.currentViewVolume.get(workspaceId);
    if (current !== undefined) out.push(current);
    for (const volumeId of this.supersededVolumes) {
      if (this.volumeOwners.get(volumeId) === workspaceId && !out.includes(volumeId)) out.push(volumeId);
    }
    return out;
  }

  async removeVolume(volumeId: string): Promise<void> {
    assertVolumeName(volumeId);
    const result = await this.spawnProcess('docker', ['volume', 'rm', volumeId], VOLUME_OP_OPTIONS);
    if (result.timedOut || result.exitCode !== 0) throw new Error(`VOLUME_REMOVE_FAILED: '${volumeId}': ${failureDetail(result.stderr)}`);
    this.createdVolumes.delete(volumeId);
    const owner = this.volumeOwners.get(volumeId);
    if (owner !== undefined && this.currentViewVolume.get(owner) === volumeId) this.currentViewVolume.delete(owner);
    this.supersededVolumes.delete(volumeId);
    this.volumeOwners.delete(volumeId);
  }

  async getCanonicalSnapshot(workspaceId: string): Promise<CanonicalRepositorySnapshot> {
    const binding = this.resolveWorkspaceBinding(workspaceId);
    if (!binding) throw new Error(`WORKSPACE_NOT_FOUND: no canonical repository volume is bound to workspace '${workspaceId}'`);
    assertVolumeName(binding.repoVolumeId);
    if (!SHA256_HEX_REGEX.test(binding.canonicalRevisionDigest)) {
      throw new Error(`INVALID_REVISION_DIGEST: workspace '${workspaceId}' revision '${binding.canonicalRevisionDigest}' must be a sha256 hex digest`);
    }

    const limits = this.trustedProfile.limits;
    const result = await this.spawnProcess(
      'docker',
      this.runArguments({
        user: this.trustedProfile.user,
        memoryBytes: limits.maxMemoryBytes,
        cpus: limits.maxCpuCores,
        pids: limits.maxPids,
        name: this.trackContainer('helper').name,
        mounts: [{ source: binding.repoVolumeId, target: '/workspace/repo', readOnly: true }],
        tail: ['python3', '-c', SNAPSHOT_SCRIPT],
      }),
      { timeoutMs: limits.timeoutMs, maxOutputBytes: limits.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES },
    );
    if (result.timedOut) throw new Error(`SNAPSHOT_READ_TIMEOUT: workspace '${workspaceId}'`);
    if (result.truncated === true) throw new Error(`SNAPSHOT_OUTPUT_TOO_LARGE: workspace '${workspaceId}' exceeded the output ceiling`);
    if (result.exitCode !== 0) throw new Error(`SNAPSHOT_READ_FAILED: workspace '${workspaceId}': ${failureDetail(result.stderr)}`);

    const entries = parseSnapshotEntries(result.stdout);
    if (entries.length === 0) throw new Error(`EMPTY_CANONICAL_SNAPSHOT: workspace '${workspaceId}' has no canonical repository entries`);
    return { canonicalRevisionDigest: binding.canonicalRevisionDigest, entries };
  }

  async materializeView(params: MaterializeViewParams): Promise<void> {
    const view = params?.view;
    if (!view || typeof view !== 'object') throw new Error('INVALID_MATERIALIZE_PARAMS: view is required');
    if (view.mountedReadOnly !== true) throw new Error('COMMAND_VIEW_NOT_READONLY: admitted views must be mounted read-only');
    if (typeof view.workspaceId !== 'string' || view.workspaceId.length === 0) throw new Error('INVALID_MATERIALIZE_PARAMS: view.workspaceId is required');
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

    // The view volume must be exactly the admitted set, so a volume left from an earlier
    // materialization is replaced rather than written over (WRITE_SCRIPT never deletes files).
    if (await this.hasVolume(view.viewId)) await this.removeVolume(view.viewId);
    await this.createVolume(view.viewId);
    // Owned before the write, so a failed write leaves the volume where release and cleanup find it.
    this.volumeOwners.set(view.viewId, view.workspaceId);
    this.supersededVolumes.add(view.viewId);
    const limits = this.trustedProfile.limits;
    const result = await this.spawnProcess(
      'docker',
      this.runArguments({
        user: this.trustedProfile.user,
        memoryBytes: limits.maxMemoryBytes,
        cpus: limits.maxCpuCores,
        pids: limits.maxPids,
        name: this.trackContainer('helper').name,
        // This view volume is the only writable target here; execution re-mounts it read-only.
        mounts: [{ source: view.viewId, target: '/workspace/repo', readOnly: false }],
        stdin: true,
        tail: ['python3', '-c', WRITE_SCRIPT],
      }),
      { timeoutMs: limits.timeoutMs, maxOutputBytes: limits.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES, stdin },
    );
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
    const repoMount = plan.mounts[0];
    const scratchMount = plan.mounts[1];
    if (!repoMount || !scratchMount) throw new Error('INVALID_MOUNTS: a container plan requires both workspace mounts');

    const workspaceId = this.volumeOwners.get(repoMount.source) ?? this.volumeOwners.get(scratchMount.source);
    const record = this.trackContainer('execution');
    options?.onStarted?.(record.name);

    const started = performance.now();
    const result = await this.spawnProcess(
      'docker',
      this.runArguments({
        user: plan.user,
        memoryBytes: limits.maxMemoryBytes,
        cpus: limits.maxCpuCores,
        pids: limits.maxPids,
        name: record.name,
        mounts: plan.mounts,
        workingDirectory: plan.workingDirectory,
        env: plan.env,
        tail: [plan.executable, ...plan.argv],
      }),
      { timeoutMs: limits.timeoutMs, maxOutputBytes: limits.maxOutputBytes, ...(options?.signal === undefined ? {} : { signal: options.signal }) },
    );
    const durationMs = Math.round(performance.now() - started);

    const cancelled = result.cancelled === true || options?.signal?.aborted === true;
    // Killing the docker client does not stop the container, so stop it here; the record stays for cleanup.
    const killResult = result.timedOut || cancelled ? await this.spawnProcess('docker', ['kill', record.name], VOLUME_OP_OPTIONS) : undefined;
    const killConfirmed =
      killResult !== undefined &&
      !killResult.timedOut &&
      (killResult.exitCode === 0 || (killResult.exitCode !== null && killResult.truncated !== true && /\b(no such container|is not running)\b/iu.test(killResult.stderr)));
    if (cancelled && !result.timedOut && repoMount.readOnly && killConfirmed) {
      throw new Error(`COMMAND_CANCELLED: execution container '${record.name}' stopped on cancellation`);
    }
    const unconfirmedCancel = cancelled && !killConfirmed;
    if (result.timedOut || result.exitCode === null || unconfirmedCancel) {
      record.uncertain = true;
      // A plan mounting an unmaterialized volume has no owner; treat the effect scope as unknown
      // rather than assuming no workspace was touched.
      if (workspaceId !== undefined) this.uncertainWorkspaces.add(workspaceId);
      else this.unattributedUncertainty = true;
    }
    if (!result.timedOut && (result.exitCode === null || unconfirmedCancel)) {
      throw new Error('INDETERMINATE_EXECUTION: docker run ended without an exit code or timeout; the effect is uncertain');
    }

    const stdout = truncateUtf8(result.stdout, limits.maxOutputBytes);
    const stderr = truncateUtf8(result.stderr, Math.max(0, limits.maxOutputBytes - stdout.byteLength));
    return { exitCode: result.exitCode, stdout: stdout.text, stderr: stderr.text, durationMs, timedOut: result.timedOut };
  }

  /** Removes containers it created and superseded view volumes; preserves anything tied to unknown effects. */
  async cleanup(): Promise<void> {
    for (const container of [...this.containers]) {
      if (container.uncertain || container.mirrorRunning) continue;
      const result = await this.spawnProcess('docker', ['rm', '-f', container.name], VOLUME_OP_OPTIONS);
      // A failed removal keeps the record so the next cleanup retries instead of leaking the container.
      if (confirmedContainerRemoval(result, container.name)) this.containers.delete(container);
    }

    for (const volumeId of [...this.supersededVolumes]) {
      const owner = this.volumeOwners.get(volumeId);
      if (this.unattributedUncertainty) continue;
      if (owner !== undefined && this.uncertainWorkspaces.has(owner)) continue;
      const result = await this.spawnProcess('docker', ['volume', 'rm', volumeId], VOLUME_OP_OPTIONS);
      if (result.timedOut || result.exitCode !== 0) continue;
      this.supersededVolumes.delete(volumeId);
      this.createdVolumes.delete(volumeId);
      this.volumeOwners.delete(volumeId);
    }
  }

  private trackContainer(kind: ContainerRecord['kind'], mirrorVolume?: string): ContainerRecord {
    const record: ContainerRecord = { name: `${kind === 'execution' ? 'ctr' : 'helper'}-${randomUUID()}`, kind, uncertain: false, ...(mirrorVolume === undefined ? {} : { mirrorVolume }) };
    this.containers.add(record);
    return record;
  }

  /** Validates a plan against the pinned trusted profile and limits before anything is spawned. */
  private assertPlan(plan: DockerContainerPlan): ExecutionLimits {
    return assertPlan(plan, this.trustedProfile);
  }

  /** Docker argv array; each element is one argument, so no shell ever parses it. */
  private runArguments(spec: RunArgumentSpec): string[] {
    return runArguments(spec, this.platform, this.trustedProfile.image, this.trustedProfile.imageDigest);
  }
}
