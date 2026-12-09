import type { DockerOwnedLifecycle } from './docker-owned-lifecycle.ts';
import type { PinnedDockerHost, TrustedDockerHost } from './docker-workspace-host.ts';
import type { DurableStore } from '../persistence/store.ts';
import type { WorkspaceAuthorityBinding, WorkspaceOperationHandle, WorkspaceRecipientHandle } from '../persistence/adapters/workspace-operation-authority.ts';
import { AsyncLocalStorage } from 'node:async_hooks';
import { computeCanonicalSha256, type CommandView, type ExecutionLimits, type RunCommandAction, type TaskWorkspace } from '../contracts/foundation/uc03.ts';
import type { AttemptReceiptV02, RepositoryAdmissionContextV02 } from '../contracts/foundation/uc03/v02/ports.ts';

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

export interface DockerResourceLimits {
  readonly maxMemoryBytes: number;
  readonly maxCpuCores: number;
  readonly maxPids: number;
  readonly timeoutMs: number;
  readonly maxOutputBytes?: number | undefined;
}

export interface DockerMountConfig {
  readonly source: string;
  readonly target: string;
  readonly readOnly: boolean;
  /** Prevent image content from initializing an observation-only volume mount. */
  readonly noCopy?: boolean | undefined;
}

export interface DockerProfile {
  readonly profileId: string;
  readonly image: string;
  readonly imageDigest: string;
  readonly user: string;
  readonly readOnlyRootFilesystem: boolean;
  readonly network: 'none';
  readonly limits: DockerResourceLimits;
  readonly mounts: readonly DockerMountConfig[];
}

export type CanonicalFileKind = 'regular' | 'file' | 'symlink' | 'link' | string;

export interface CanonicalSnapshotEntry {
  readonly path: string;
  readonly kind: 'regular' | 'file' | 'symlink' | 'link' | string;
  readonly content?: string | Uint8Array;
  readonly digest: string;
  readonly linkTarget?: string;
}

export interface CanonicalRepositorySnapshot {
  readonly canonicalRevisionDigest: string;
  readonly entries: readonly CanonicalSnapshotEntry[];
  readonly requiredFiles?: readonly string[];
  readonly exclusionsPolicyVersion?: string;
}

/**
 * Opaque process-local workspace operation scope, minted only after a committed selected-store
 * `beginWorkspaceOperation`. Copies, serialized forms and closed scopes carry no authority.
 */
export interface WorkspaceEffectScope {
  readonly kind: 'workspace-effect-scope';
  readonly operationId: string;
}

export type LifecycleContainerKind = 'helper' | 'execution' | 'anchor';
export type LifecycleVolumeRole = 'repo' | 'scratch' | 'view';
/** One journalled volume effect in `docker-owned-lifecycle/1`. */
export interface LifecycleVolumeEntry {
  role: LifecycleVolumeRole;
  state: 'create-intent' | 'created' | 'remove-intent' | 'removed';
  operationId: string;
}
/** One journalled container launch: its intent digest, validated full ID and resolution state. */
export interface LifecycleContainerEntry {
  kind: LifecycleContainerKind;
  operationId: string;
  intent: string;
  id: string | null;
  state: 'create-intent' | 'rejected' | 'created' | 'start-intent' | 'remove-intent' | 'removed';
  exitCode: number | null;
}
/** The selected-store lifecycle journal content: unresolved or retained effects plus the anchor pointer. */
export interface LifecycleJournal {
  volumes: Record<string, LifecycleVolumeEntry>;
  containers: Record<string, LifecycleContainerEntry>;
  anchor: string | null;
}

export const LIFECYCLE_PROTOCOL = 'docker-owned-lifecycle/1';
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The stored envelope: content checksummed and bound to one store/binding/host digest and tier. */
export function sealLifecycleJournal(bound: string, tier: string, content: LifecycleJournal): Record<string, unknown> {
  return { protocol: LIFECYCLE_PROTOCOL, binding: bound, tier, content, checksum: computeCanonicalSha256({ binding: bound, content }) };
}

/** The journal content of a valid envelope for this binding and tier; null for torn, corrupt or foreign records. */
export function openLifecycleJournal(raw: string, bound: string, tier: string): LifecycleJournal | null {
  let stored: unknown;
  try {
    stored = JSON.parse(raw);
  } catch {
    // Recover: a torn journal is reported as invalid, and the caller holds the workspace.
    return null;
  }
  if (!isObject(stored) || stored['protocol'] !== LIFECYCLE_PROTOCOL || stored['binding'] !== bound || stored['tier'] !== tier || !isObject(stored['content'])) return null;
  if (stored['checksum'] !== computeCanonicalSha256({ binding: bound, content: stored['content'] })) return null;
  const content = stored['content'] as unknown as LifecycleJournal;
  const shaped = isObject(content.volumes) && isObject(content.containers) && (content.anchor === null || typeof content.anchor === 'string');
  return shaped ? content : null;
}

/**
 * Closes one operation in `journal` when all of its effects are resolved and the anchor is intact: returns the
 * evidence digest binding the closed history and prunes it; otherwise returns null and changes nothing.
 */
export function closeLifecycleOperation(journal: LifecycleJournal, bound: string, operationId: string): string | null {
  const mine = Object.entries(journal.containers).filter(([, c]) => c.operationId === operationId && c.kind !== 'anchor');
  const open = mine.some(([, c]) => c.state !== 'removed') || Object.values(journal.volumes).some(v => v.operationId === operationId && v.state.endsWith('intent'));
  if (open || (journal.anchor !== null && journal.containers[journal.anchor]?.state !== 'created')) return null;
  const evidence = computeCanonicalSha256({ bound, operationId, containers: Object.fromEntries(mine), volumes: journal.volumes, anchor: journal.anchor });
  journal.containers = Object.fromEntries(Object.entries(journal.containers).filter(([, c]) => c.operationId !== operationId || c.kind === 'anchor'));
  journal.volumes = Object.fromEntries(Object.entries(journal.volumes).filter(([, v]) => v.state !== 'removed'));
  return evidence;
}

const ambient = new AsyncLocalStorage<WorkspaceEffectScope>();
/** Runs `fn` with `scope` as the ambient workspace operation, so nested ingress reuses one A interval. */
export function withWorkspaceOperation<T>(scope: WorkspaceEffectScope, fn: () => Promise<T>): Promise<T> {
  return ambient.run(scope, fn);
}
/** The current async context's operation; once it has ended every use still refuses as stale. */
export function ambientWorkspaceOperation(): WorkspaceEffectScope | undefined {
  return ambient.getStore();
}

/** Attachable journal: only the created anchor remains, both original volumes exist and no effect is unresolved. */
export function lifecycleSettled(journal: LifecycleJournal, volumes: Readonly<{ repo: string; scratch: string }>): boolean {
  const [only, ...others] = Object.entries(journal.containers);
  const anchored = journal.anchor !== null && !others.length && only?.[0] === journal.anchor && only[1].state === 'created' && only[1].id !== null;
  return anchored && !!journal.volumes[volumes.repo] && !!journal.volumes[volumes.scratch] && Object.values(journal.volumes).every(v => v.state === 'created');
}

/** The volume of an exact `docker volume inspect <volume>` call; anything else throws before a spawn. */
export function inspectOnlyVolume(command: string, args: readonly string[]): string {
  const [verb, action, volumeId, ...rest] = args;
  if (command !== 'docker' || verb !== 'volume' || action !== 'inspect' || volumeId === undefined || rest.length) throw new Error('LIFECYCLE_INSPECT_ONLY');
  return volumeId;
}

export interface MaterializeViewParams {
  readonly view: CommandView;
  readonly files: Readonly<Record<string, string | Uint8Array>>;
  readonly operation?: WorkspaceEffectScope | undefined;
}

export interface DockerContainerPlan {
  readonly image: string;
  readonly imageDigest: string;
  readonly user: string;
  readonly readOnlyRootFilesystem: true;
  readonly network: 'none';
  readonly dropCapabilities: readonly string[];
  readonly noNewPrivileges: true;
  readonly mounts: readonly DockerMountConfig[];
  readonly executable: string;
  readonly argv: readonly string[];
  readonly workingDirectory: string;
  readonly env: Readonly<Record<string, string>>;
  readonly limits: ExecutionLimits;
}

export interface ContainerExecutionOutput {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
  readonly timedOut: boolean;
}

export interface StructuredExecutionResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
  readonly timedOut: boolean;
  readonly outcome: 'success' | 'failure' | 'timeout' | 'error';
  readonly plan: DockerContainerPlan;
  readonly truncated: boolean;
}

export type WorkspaceLeaseKind = 'read' | 'write';

export interface WorkspaceLease {
  readonly leaseId: string;
  readonly workspaceId: string;
  readonly kind: WorkspaceLeaseKind;
  readonly fencingGeneration: number;
  readonly canonicalRevision: string;
  release(): Promise<void> | void;
}

export interface ExecuteCommandParams {
  readonly workspaceId: string;
  readonly action?: RunCommandAction | undefined;
  readonly executable?: string | undefined;
  readonly argv?: readonly string[] | undefined;
  readonly workingDirectory?: string | undefined;
  readonly limits: ExecutionLimits;
  readonly view?: CommandView | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly profile?: DockerProfile | undefined;
  readonly context?: RepositoryAdmissionContextV02 | undefined;
  readonly attempt?: AttemptReceiptV02 | undefined;
  readonly preInvokeBarrier?: (() => Promise<void> | void) | undefined;
  readonly signal?: AbortSignal | undefined;
  /** Diagnostic generated container name, reported before create; never launch evidence. */
  readonly onExecutionStarted?: ((containerName: string) => void) | undefined;
  /** Enclosing workspace operation; real controllers otherwise open one for the whole execution. */
  readonly operation?: WorkspaceEffectScope | undefined;
}

export interface ContainerExecutionOptions {
  readonly signal?: AbortSignal | undefined;
  /** Diagnostic generated container name, reported before create; never launch evidence. */
  readonly onStarted?: ((containerName: string) => void) | undefined;
  readonly operation?: WorkspaceEffectScope | undefined;
}

/** Trailing `operation` arguments are required by real controllers and ignored by controlled mocks. */
export interface DockerLifecycleController {
  readonly provenance: 'mock' | 'real';
  createVolume(volumeId: string, operation?: WorkspaceEffectScope): Promise<void>;
  hasVolume(volumeId: string, operation?: WorkspaceEffectScope): Promise<boolean>;
  /** Strictly distinguishes confirmed absence from inspect failures for terminal release retryability. */
  hasVolumeStrict?(volumeId: string, operation?: WorkspaceEffectScope): Promise<boolean>;
  removeVolume(volumeId: string, operation?: WorkspaceEffectScope): Promise<void>;
  /** Returns tracked view volume IDs (current and any remaining superseded) owned by the workspace. */
  getWorkspaceViewVolumes?(workspaceId: string): readonly string[];
  getCanonicalSnapshot?(workspaceId: string, operation?: WorkspaceEffectScope): Promise<CanonicalRepositorySnapshot>;
  materializeView?(params: MaterializeViewParams): Promise<void>;
  executeContainer?(plan: DockerContainerPlan, options?: ContainerExecutionOptions): Promise<ContainerExecutionOutput>;
  executePlan?(plan: DockerContainerPlan, options?: ContainerExecutionOptions): Promise<ContainerExecutionOutput>;
  cleanup?(operation?: WorkspaceEffectScope): Promise<void> | void;
}

export interface CreateWorkspaceParams {
  readonly taskId: string;
  readonly workspaceId: string;
  readonly initialRevisionDigest: string;
  readonly profile: DockerProfile;
  readonly operation?: WorkspaceEffectScope | undefined;
}

export interface ResumeWorkspaceParams {
  readonly workspace: TaskWorkspace;
  readonly profile: DockerProfile;
  readonly expectedRevisionDigest?: string;
  readonly operation?: WorkspaceEffectScope | undefined;
}

export interface AdmitCommandViewParams {
  readonly workspaceId: string;
  readonly expectedRevisionDigest?: string;
  readonly canonicalRevisionDigest?: string;
  readonly requiredFiles?: readonly string[];
  readonly exclusionsPolicyVersion?: string;
}

export interface DockerEnvironmentPolicy {
  readonly allowedKeys?: readonly string[] | ReadonlySet<string> | undefined;
}

export type CommandExecutorEnvironmentPolicy =
  | DockerEnvironmentPolicy
  | readonly string[]
  | ReadonlySet<string>
  | {
      readonly environmentPolicy?: DockerEnvironmentPolicy | undefined;
      readonly allowedEnvKeys?: readonly string[] | ReadonlySet<string> | undefined;
    };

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

export interface LifecycleScopeState {
  lifecycle: DockerOwnedLifecycle;
  host: PinnedDockerHost;
  operation: WorkspaceOperationHandle;
  open: boolean;
  retained: number;
}

export type CreateLifecycleOptions = Readonly<{ store: DurableStore; binding: WorkspaceAuthorityBinding; recipient: WorkspaceRecipientHandle; host: TrustedDockerHost; profile: DockerProfile }>;
