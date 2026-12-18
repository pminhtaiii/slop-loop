import type { StructuredSpawnOptions } from './docker-workspace-types.ts';
import { isConsequentialPlan } from './consequential-command-registry.ts';
import { isCanonicalRelativePath, validateExecutionLimits } from '../contracts/foundation/uc03.ts';
import type { ExecutionLimits } from '../contracts/foundation/uc03.ts';
import {
  ALLOWED_EXECUTABLES,
  computeFileDigest,
  containsProtectedContent,
  DEFAULT_MAX_OUTPUT_BYTES,
  validateDockerProfile,
  FORBIDDEN_ENV_KEYS,
  SHELL_METACHARS_RE,
  truncateUtf8,
} from './docker-workspace-policy.ts';
import type { CanonicalSnapshotEntry, DockerContainerPlan, DockerMountConfig, DockerProfile } from './docker-workspace-types.ts';

export const SNAPSHOT_SCRIPT = [
  'import base64,json,os',
  "root='/workspace/repo'",
  'entries=[]',
  'for base,dirs,files in os.walk(root):',
  '  dirs.sort()',
  '  for name in sorted(files):',
  '    full=os.path.join(base,name)',
  '    if os.path.islink(full):',
  '      continue',
  "    rel=os.path.relpath(full,root).replace(os.sep,'/')",
  "    with open(full,'rb') as handle:",
  "      entries.append({'path':rel,'content':base64.b64encode(handle.read()).decode('ascii')})",
  "print(json.dumps({'entries':entries}))",
].join('\n');

export const WRITE_SCRIPT = [
  'import base64,json,os,sys',
  "root='/workspace/repo'",
  'payload=json.load(sys.stdin)',
  "for item in payload['files']:",
  "  path=item['path']",
  "  if path.startswith('/') or '..' in path.split('/'):",
  '    raise SystemExit(2)',
  '  full=os.path.join(root,path)',
  '  parent=os.path.dirname(full)',
  '  if parent:',
  '    os.makedirs(parent,exist_ok=True)',
  "  with open(full,'wb') as handle:",
  "    handle.write(base64.b64decode(item['b64']))",
  "print(json.dumps({'written':len(payload['files'])}))",
].join('\n');

export function parseSnapshotEntries(stdout: string): readonly CanonicalSnapshotEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error(`INVALID_SNAPSHOT_OUTPUT: volume snapshot is not valid JSON: ${truncateUtf8(stdout, 256).text}`);
  }
  if (typeof parsed !== 'object' || parsed === null || !Array.isArray((parsed as Record<string, unknown>)['entries'])) {
    throw new Error('INVALID_SNAPSHOT_OUTPUT: expected { entries: [...] }');
  }
  const entries: CanonicalSnapshotEntry[] = [];
  for (const item of (parsed as { entries: readonly unknown[] }).entries) {
    if (typeof item !== 'object' || item === null) throw new Error('INVALID_SNAPSHOT_OUTPUT: entry must be an object');
    const record = item as Record<string, unknown>;
    const filePath = record['path'];
    const content = record['content'];
    if (typeof filePath !== 'string' || !isCanonicalRelativePath(filePath)) {
      throw new Error(`INVALID_SNAPSHOT_OUTPUT: path '${String(filePath)}' is not a canonical relative path`);
    }
    if (typeof content !== 'string') throw new Error(`INVALID_SNAPSHOT_OUTPUT: entry '${filePath}' is missing base64 content`);
    const bytes = Buffer.from(content, 'base64');
    entries.push({ path: filePath, kind: 'regular', content: bytes, digest: computeFileDigest(bytes) });
  }
  return entries.sort((left, right) => left.path.localeCompare(right.path));
}

export interface RunArgumentSpec {
  readonly user: string;
  readonly memoryBytes: number;
  readonly cpus: number;
  readonly pids: number;
  readonly name: string;
  readonly mounts: readonly DockerMountConfig[];
  readonly workingDirectory?: string | undefined;
  readonly env?: Readonly<Record<string, string>> | undefined;
  readonly stdin?: boolean | undefined;
  readonly tail: readonly string[];
}

const VOLUME_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const SOCKET_PATH_RE = /(?:docker\.sock|containerd\.sock|\/var\/run\/|\/proc\/self|\/sys\/)/i;
export const ALLOWED_MOUNT_TARGETS: ReadonlyMap<string, boolean> = new Map([
  ['/workspace/repo', true],
  ['/workspace/scratch', false],
]);

export function assertVolumeName(volumeId: string): void {
  if (typeof volumeId !== 'string' || !VOLUME_NAME_RE.test(volumeId) || volumeId.includes('..')) {
    throw new Error(`INVALID_VOLUME_ID: '${String(volumeId)}' is not a safe docker volume name`);
  }
}

/** Validates a plan against the pinned trusted profile and limits before anything is spawned. */
export function assertPlan(plan: DockerContainerPlan, trustedProfile: DockerProfile): ExecutionLimits {
  if (!plan || typeof plan !== 'object') throw new Error('INVALID_CONTAINER_PLAN: plan must be an object');
  if (plan.image !== trustedProfile.image || plan.imageDigest !== trustedProfile.imageDigest) {
    throw new Error(`IMAGE_DIGEST_MISMATCH: plan image '${plan.image}@${plan.imageDigest}' does not match the pinned profile '${trustedProfile.image}@${trustedProfile.imageDigest}'`);
  }
  if (plan.user !== trustedProfile.user) throw new Error(`PINNED_USER_MISMATCH: plan user '${plan.user}' does not match the pinned profile user`);
  if (plan.readOnlyRootFilesystem !== true || plan.network !== 'none' || plan.noNewPrivileges !== true || !plan.dropCapabilities.includes('ALL')) {
    throw new Error('ISOLATION_PROFILE_MISMATCH: read-only root, network none, no-new-privileges and a full capability drop are required');
  }

  if (!Array.isArray(plan.mounts) || plan.mounts.length !== 2) throw new Error('INVALID_MOUNTS: a container plan requires exactly the repo and scratch mounts');
  const targets = new Set<string>();
  for (const mount of plan.mounts) {
    const expectedReadOnly = ALLOWED_MOUNT_TARGETS.get(mount.target);
    if (expectedReadOnly === undefined) throw new Error(`ARBITRARY_MOUNT_TARGET_FORBIDDEN: '${mount.target}'`);
    if (mount.readOnly !== expectedReadOnly) throw new Error(`MOUNT_READONLY_MISMATCH: '${mount.target}' must be ${expectedReadOnly ? 'read-only' : 'writable'}`);
    if (targets.has(mount.target)) throw new Error(`DUPLICATE_MOUNT_TARGET_FORBIDDEN: '${mount.target}'`);
    assertVolumeName(mount.source);
    targets.add(mount.target);
  }

  for (const [key, value] of Object.entries(plan.env ?? {})) {
    if (typeof value !== 'string') throw new Error(`INVALID_ENVIRONMENT: '${key}' must be a string`);
    if (FORBIDDEN_ENV_KEYS.test(key) || containsProtectedContent(value) || SOCKET_PATH_RE.test(key) || SOCKET_PATH_RE.test(value) || key.includes('=') || key.includes('\0')) {
      throw new Error(`FORBIDDEN_ENVIRONMENT_VARIABLE: '${key}' carries a credential or socket-looking value`);
    }
  }

  if (!ALLOWED_EXECUTABLES.has(plan.executable) && !isConsequentialPlan(plan)) throw new Error(`DISALLOWED_EXECUTABLE: '${plan.executable}' is not in the allowed executable set`);
  for (const arg of plan.argv) {
    if (typeof arg !== 'string' || SHELL_METACHARS_RE.test(arg)) throw new Error('FORBIDDEN_SHELL_CHARACTERS: an argument carries shell metacharacters or is not a string');
  }
  const wd = plan.workingDirectory;
  const inWorkspace = typeof wd === 'string' && (wd === '/workspace/repo' || wd === '/workspace/scratch' || wd.startsWith('/workspace/repo/') || wd.startsWith('/workspace/scratch/'));
  if (!inWorkspace || wd.includes('..') || SHELL_METACHARS_RE.test(wd)) {
    throw new Error(`INVALID_WORKING_DIRECTORY: '${String(wd)}' must resolve inside /workspace/repo or /workspace/scratch`);
  }

  const limitsRes = validateExecutionLimits(plan.limits);
  if (!limitsRes.ok) throw new Error(`INVALID_EXECUTION_LIMITS: ${limitsRes.errors.map(e => e.message).join('; ')}`);
  const limits = limitsRes.value;
  const ceiling = trustedProfile.limits;
  if (
    limits.timeoutMs > ceiling.timeoutMs ||
    limits.maxMemoryBytes > ceiling.maxMemoryBytes ||
    limits.maxCpuCores > ceiling.maxCpuCores ||
    limits.maxPids > ceiling.maxPids ||
    limits.maxOutputBytes > (ceiling.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES)
  ) {
    throw new Error('RESOURCE_LIMIT_EXCEEDS_PROFILE_CEILING: plan limits exceed the pinned profile ceilings');
  }
  return limits;
}

/**
 * Docker argv array for `docker run`; each element is one argument, so no shell ever parses it.
 * The image is referenced by its content-addressed ID (`sha256:…`) with `--pull=never`, so a run
 * never contacts a registry and `_image` (the profile's tag, validated alongside the digest) never
 * becomes the reference.
 */
export function runArguments(spec: RunArgumentSpec, platform: string, _image: string, imageDigest: string): string[] {
  const args = [
    'run',
    '--rm',
    '--network=none',
    '--read-only',
    `--user=${spec.user}`,
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    `--platform=${platform}`,
    `--memory=${spec.memoryBytes}`,
    `--cpus=${spec.cpus}`,
    `--pids-limit=${spec.pids}`,
    '--pull=never',
    `--name=${spec.name}`,
  ];
  if (spec.workingDirectory !== undefined) args.push('-w', spec.workingDirectory);
  for (const [key, value] of Object.entries(spec.env ?? {})) args.push('-e', `${key}=${value}`);
  if (spec.stdin === true) args.push('-i');
  for (const mount of spec.mounts) {
    if (mount.ephemeralScratch) {
      if (mount.target !== '/workspace/scratch' || mount.readOnly) throw Error('INVALID_SCRATCH_MOUNT');
      args.push('--mount=type=tmpfs,target=/workspace/scratch,tmpfs-mode=1777');
      continue;
    }
    args.push(`--mount=type=volume,source=${mount.source},target=${mount.target}${mount.readOnly ? ',readonly' : ''}${mount.noCopy === true ? ',volume-nocopy' : ''}`);
  }
  args.push(imageDigest, ...spec.tail);
  return args;
}

const LABEL_RE = /^[a-z0-9.-]{1,64}=[A-Za-z0-9:._-]{1,128}$/u;

/**
 * Retained-workspace launch: `docker container create` with the same isolation, limits and mounts as
 * {@link runArguments}, but never auto-removed and never restarted. The container is started, awaited
 * and removed by its validated full ID; `runArguments` is kept only for compatibility checks.
 */
export function createArguments(spec: RunArgumentSpec, platform: string, imageDigest: string, labels: readonly string[]): string[] {
  for (const label of labels) if (!LABEL_RE.test(label)) throw new Error('INVALID_CONTAINER_LABEL');
  const run = runArguments(spec, platform, '', imageDigest);
  return ['container', 'create', '--restart=no', ...labels.map(label => `--label=${label}`), ...run.slice(2)];
}

/** The original-volume anchor's mounts: both retained volumes, read-only and no-copy. */
export function anchorMounts(repo: string, scratch: string): DockerMountConfig[] {
  return [
    { source: repo, target: '/workspace/repo', readOnly: true, noCopy: true },
    { source: scratch, target: '/workspace/scratch', readOnly: true, noCopy: true },
  ];
}

/** The never-started anchor: both original volumes read-only and no-copy, within the profile's limits. */
export function anchorRunSpec(
  profile: Readonly<{ user: string; limits: Readonly<{ maxMemoryBytes: number; maxCpuCores: number; maxPids: number }> }>,
  repo: string,
  scratch: string,
): Omit<RunArgumentSpec, 'name'> {
  const { user, limits } = profile;
  return { user, memoryBytes: limits.maxMemoryBytes, cpus: limits.maxCpuCores, pids: limits.maxPids, mounts: anchorMounts(repo, scratch), tail: ['true'] };
}

const NEVER_STARTED = '0001-01-01T00:00:00Z';
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export type CreatedContainerIntent = Readonly<{
  id: string;
  name: string;
  imageDigest: string;
  mounts: readonly DockerMountConfig[];
  labels: readonly string[];
  status: string;
  neverStarted: boolean;
}>;

/** True only when one `container inspect` record matches the journalled create intent exactly; anything unparseable is a mismatch. */
export function inspectMatchesIntent(stdout: string, expected: CreatedContainerIntent): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    // Recover: unparseable inspect output is a mismatch, never adopted.
    return false;
  }
  const record: unknown = Array.isArray(parsed) && parsed.length === 1 ? parsed[0] : null;
  if (!isObject(record) || !isObject(record['Config']) || !isObject(record['HostConfig']) || !isObject(record['State'])) return false;
  const hostConfig = record['HostConfig'];
  const state = record['State'];
  const restart = isObject(hostConfig['RestartPolicy']) ? hostConfig['RestartPolicy']['Name'] : undefined;
  const actual = Array.isArray(hostConfig['Mounts']) ? (hostConfig['Mounts'] as unknown[]) : [];
  const recorded = isObject(record['Config']['Labels']) ? record['Config']['Labels'] : {};
  const mountMatches = (m: DockerMountConfig) => (a: unknown) =>
    isObject(a) &&
    (m.ephemeralScratch
      ? a['Type'] === 'tmpfs' && a['Target'] === '/workspace/scratch' && a['ReadOnly'] !== true
      : a['Type'] === 'volume' &&
        a['Source'] === m.source &&
        a['Target'] === m.target &&
        (a['ReadOnly'] === true) === m.readOnly &&
        (isObject(a['VolumeOptions']) && a['VolumeOptions']['NoCopy'] === true) === (m.noCopy === true));
  return (
    record['Id'] === expected.id &&
    record['Name'] === `/${expected.name}` &&
    record['Image'] === expected.imageDigest &&
    hostConfig['AutoRemove'] === false &&
    (restart === 'no' || restart === '') &&
    expected.labels.every(label => recorded[label.slice(0, label.indexOf('='))] === label.slice(label.indexOf('=') + 1)) &&
    actual.length === expected.mounts.length &&
    expected.mounts.every(m => actual.some(mountMatches(m))) &&
    state['Status'] === expected.status &&
    (!expected.neverStarted || state['StartedAt'] === NEVER_STARTED)
  );
}

/** Detached validated launch facts captured synchronously before any lifecycle await. */
export function snapshotDockerProfile(input: unknown): DockerProfile | null {
  const result = validateDockerProfile(input);
  if (!result.ok) return null;
  const profile = result.value;
  return Object.freeze({ ...profile, limits: Object.freeze(profile.limits), mounts: Object.freeze(profile.mounts.map(m => Object.freeze(m))) });
}

export const PLATFORM_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)?$/;
export const VOLUME_OP_OPTIONS: StructuredSpawnOptions = Object.freeze({ timeoutMs: 30_000, maxOutputBytes: 64 * 1024 });
// shortcut: 8 MiB view payload ceiling, raise when a pinned case repository legitimately exceeds it.
export const MAX_VIEW_PAYLOAD_BYTES = 8 * 1024 * 1024;

export function failureDetail(stderr: string): string {
  return truncateUtf8(stderr, 2048).text;
}
