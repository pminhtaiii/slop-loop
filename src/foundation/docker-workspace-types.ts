import { computeCanonicalSha256, type CommandView, type ExecutionLimits, type RunCommandAction, type TaskWorkspace } from '../contracts/foundation/uc03.ts';
import type { AttemptReceiptV02, RepositoryAdmissionContextV02 } from '../contracts/foundation/uc03/v02/ports.ts';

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
export function openLifecycleJournal(raw: string, bound: string, tier: string, resources?: Readonly<{ repo: string; scratch: string; workspaceId: string }>): LifecycleJournal | null {
  let stored: unknown;
  try {
    stored = JSON.parse(raw);
  } catch {
    // Recover: a torn journal is reported as invalid, and the caller holds the workspace.
    return null;
  }
  if (!isObject(stored) || stored['protocol'] !== LIFECYCLE_PROTOCOL || stored['binding'] !== bound || stored['tier'] !== tier || !isObject(stored['content'])) return null;
  if (stored['checksum'] !== computeCanonicalSha256({ binding: bound, content: stored['content'] })) return null;
  const content = stored['content'];
  if (!validLifecycleContent(content)) return null;
  if (
    resources &&
    Object.entries(content.volumes).some(([name, entry]) =>
      entry.role === 'repo' ? name !== resources.repo : entry.role === 'scratch' ? name !== resources.scratch : !name.startsWith(`view-${resources.workspaceId}-`),
    )
  )
    return null;
  return content;
}

const exactKeys = (value: Record<string, unknown>, keys: readonly string[]) => Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const safeName = (value: string) => /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$/u.test(value);
const operation = (value: unknown): value is string => typeof value === 'string' && /^op-[a-f0-9-]{36}$/u.test(value);
/** Checks nested entries before any access or effect; checksums alone confer no schema validity. */
function validLifecycleContent(value: unknown): value is LifecycleJournal {
  if (!isObject(value) || !exactKeys(value, ['volumes', 'containers', 'anchor']) || !isObject(value.volumes) || !isObject(value.containers)) return false;
  const volumes = value.volumes;
  if (Object.keys(value.volumes).length > 100000 || Object.keys(value.containers).length > 100000) return false;
  for (const [name, entry] of Object.entries(value.volumes)) {
    if (!safeName(name) || !isObject(entry) || !exactKeys(entry, ['role', 'state', 'operationId']) || !operation(entry.operationId)) return false;
    if (
      typeof entry.role !== 'string' ||
      !['repo', 'scratch', 'view'].includes(entry.role) ||
      typeof entry.state !== 'string' ||
      !['create-intent', 'created', 'remove-intent', 'removed'].includes(entry.state)
    )
      return false;
  }
  const ids = new Set<string>();
  for (const [name, entry] of Object.entries(value.containers)) {
    if (!safeName(name) || !isObject(entry) || !exactKeys(entry, ['kind', 'operationId', 'intent', 'id', 'state', 'exitCode']) || !operation(entry.operationId)) return false;
    if (
      typeof entry.kind !== 'string' ||
      !['helper', 'execution', 'anchor'].includes(entry.kind) ||
      typeof entry.state !== 'string' ||
      !['create-intent', 'rejected', 'created', 'start-intent', 'remove-intent', 'removed'].includes(entry.state)
    )
      return false;
    if (typeof entry.intent !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(entry.intent)) return false;
    if (entry.id !== null && (typeof entry.id !== 'string' || !/^[a-f0-9]{64}$/u.test(entry.id) || ids.has(entry.id))) return false;
    if (typeof entry.id === 'string') ids.add(entry.id);
    if (entry.exitCode !== null && (typeof entry.exitCode !== 'number' || !Number.isSafeInteger(entry.exitCode) || entry.exitCode < 0 || entry.exitCode > 255)) return false;
    if ((entry.state === 'create-intent') !== (entry.id === null) || (['create-intent', 'created', 'start-intent', 'rejected'].includes(entry.state) && entry.exitCode !== null)) return false;
  }
  if (value.anchor === null)
    return (
      Object.values(value.containers).filter(entry => isObject(entry) && entry.kind === 'anchor' && entry.state !== 'removed').length <= 1 &&
      !Object.values(value.containers).some(entry => isObject(entry) && entry.kind === 'anchor' && !['create-intent', 'rejected', 'remove-intent', 'removed'].includes(String(entry.state)))
    );
  if (typeof value.anchor !== 'string' || !safeName(value.anchor)) return false;
  const anchor = value.containers[value.anchor];
  return (
    isObject(anchor) &&
    anchor.kind === 'anchor' &&
    anchor.state === 'created' &&
    anchor.id !== null &&
    anchor.exitCode === null &&
    Object.values(value.containers).filter(entry => isObject(entry) && entry.kind === 'anchor' && entry.state !== 'removed').length === 1 &&
    ['repo', 'scratch'].every(role => Object.values(volumes).filter(entry => isObject(entry) && entry.role === role && entry.state === 'created').length === 1)
  );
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
  /** Attached command time only, excluding create/inspect/wait/removal. */
  readonly durationMs?: number | undefined;
  /** True when stopped by an explicit caller AbortSignal. */
  readonly cancelled?: boolean | undefined;
  /** True when the captured output hit maxOutputBytes. */
  readonly truncated?: boolean | undefined;
}

export type StructuredSpawn = (command: string, args: readonly string[], options: StructuredSpawnOptions) => Promise<StructuredSpawnResult>;

export type CommandExecutorEnvironmentPolicy =
  | DockerEnvironmentPolicy
  | readonly string[]
  | ReadonlySet<string>
  | {
      readonly environmentPolicy?: DockerEnvironmentPolicy | undefined;
      readonly allowedEnvKeys?: readonly string[] | ReadonlySet<string> | undefined;
    };

export function resolveCommandEnvironmentPolicy(environmentPolicy: CommandExecutorEnvironmentPolicy | undefined): {
  environmentPolicy: DockerEnvironmentPolicy | readonly string[] | ReadonlySet<string> | undefined;
  allowedEnvKeys: readonly string[] | ReadonlySet<string> | undefined;
} {
  let resolvedPolicy: DockerEnvironmentPolicy | readonly string[] | ReadonlySet<string> | undefined;
  let resolvedAllowedKeys: readonly string[] | ReadonlySet<string> | undefined;

  if (environmentPolicy !== undefined) {
    if (
      typeof environmentPolicy === 'object' &&
      environmentPolicy !== null &&
      !(environmentPolicy instanceof Set) &&
      !Array.isArray(environmentPolicy) &&
      ('environmentPolicy' in environmentPolicy || 'allowedEnvKeys' in environmentPolicy)
    ) {
      resolvedPolicy = environmentPolicy.environmentPolicy;
      resolvedAllowedKeys = environmentPolicy.allowedEnvKeys;
    } else {
      resolvedPolicy = environmentPolicy as DockerEnvironmentPolicy | readonly string[] | ReadonlySet<string>;
    }
  }

  return { environmentPolicy: resolvedPolicy, allowedEnvKeys: resolvedAllowedKeys };
}
