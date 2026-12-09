/**
 * T031 prepared-pytest prerequisite: one fixed, bounded, host-built observation of whether the exact
 * pinned image's interpreter can import pytest and launch its console script. Like `docker-readiness.ts`
 * it is a trusted host-controller observation, never an agent tool: a fixed argv through the structured
 * spawn, no shell, no repository/scratch/grading/credential/host mount, network disabled, read-only root,
 * no download or installation, and nothing taken from a model, task or caller.
 *
 * It returns detached `present`, `absent` or `unavailable` facts bound to the exact observation command.
 * Absence needs a complete well-formed absent record from a zero exit; a spawn failure, non-zero exit,
 * timeout, cancellation, truncation, malformed, foreign or inconsistent record is only `unavailable`.
 *
 * Each observation container carries a fresh exact owned name. Killing the client on timeout or
 * cancellation does not stop the container, so the observer then removes that exact name only, bounded and
 * counted separately. Removal is confirmed only when Docker reports that exact container removed; anything
 * else (including one "no such container", which cannot rule out late creation) stays pending, and while a
 * name is pending no new observation container starts.
 */
import { randomBytes } from 'node:crypto';
import { computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import type { StructuredSpawn, StructuredSpawnOptions, StructuredSpawnResult } from './docker-controller.ts';
import { DEFAULT_CONTAINER_ENV, SHA256_HEX_REGEX } from './docker-workspace-policy.ts';

export const PYTHON_READINESS_VERSION = 'uc03-python-readiness/1' as const;

/** Bounded time and output for the single observation command. */
export const PYTHON_READINESS_OPTIONS = Object.freeze({ timeoutMs: 20_000, maxOutputBytes: 4 * 1024 });

/** Fixed resource bounds, lowered to the admitted profile ceilings when those are smaller. */
const FIXED_LIMITS = Object.freeze({ maxMemoryBytes: 268_435_456, maxCpuCores: 1, maxPids: 32 });

/** The label lets a host (or a controlled test substrate) recognise the observation without parsing its script. */
export const PYTHON_READINESS_LABEL = 'uc03.observation=python-readiness-1';

/** Exact owned container names; the binding digests the fixed template slot, never a per-observation name. */
const NAME_PREFIX = 'uc03-python-readiness-';
const NAME_RE = /^uc03-python-readiness-[a-f0-9]{32}$/u;
const NAME_TEMPLATE = `${NAME_PREFIX}{observation}`;

/** Bounded removal of one exact owned container after the client was killed; never the caller's signal. */
export const PYTHON_READINESS_CLEANUP_OPTIONS = Object.freeze({ timeoutMs: 10_000, maxOutputBytes: 1024 });

/**
 * Isolated interpreter (`-I`: no PYTHON* variables, user site or current directory) with only the fixed
 * container PATH. `find_spec` and `importlib.metadata` locate pytest without importing it, so no plugin or
 * repository code runs. The console script's interpreter must be this same interpreter.
 */
const OBSERVATION_SCRIPT = [
  'import importlib.util,json,os,shutil,sys',
  "spec=importlib.util.find_spec('pytest')",
  'version=None',
  'if spec is not None:',
  '  import importlib.metadata as metadata',
  '  try:',
  "    version=metadata.version('pytest')",
  '  except Exception:',
  '    version=None',
  "script=shutil.which('pytest')",
  'same=False',
  'if script is not None:',
  '  try:',
  "    with open(script,'rb') as handle:",
  '      first=handle.readline(256)',
  "    line=first.decode('utf-8','strict').strip()",
  "    if line.startswith('#!'):",
  '      parts=line[2:].split()',
  "      target=shutil.which(parts[1]) if len(parts)==2 and os.path.basename(parts[0])=='env' else (parts[0] if len(parts)==1 else None)",
  '      same=target is not None and os.path.realpath(target)==os.path.realpath(sys.executable)',
  '  except Exception:',
  '    same=False',
  `print(json.dumps({'v':'${PYTHON_READINESS_VERSION}','python':'%d.%d.%d'%sys.version_info[:3],'module':spec is not None,'version':version,'script':script is not None,'scriptInterpreter':same}))`,
].join('\n');

export interface PythonReadinessTarget {
  /** Content-addressed image ID, the same reference every task command runs. */
  readonly imageId: string;
  readonly platform: string;
  readonly user: string;
  /** Admitted profile ceilings; the fixed observation bounds never exceed them. */
  readonly limits: Readonly<{ maxMemoryBytes: number; maxCpuCores: number; maxPids: number }>;
}

/** Exact identity of what was observed: image, interpreter policy, package and the full fixed command. */
export interface PythonReadinessBinding {
  readonly observationVersion: typeof PYTHON_READINESS_VERSION;
  readonly imageId: string;
  readonly platform: string;
  readonly user: string;
  readonly interpreter: 'python3';
  readonly package: 'pytest';
  readonly commandDigest: string;
}

export type PythonReadinessUnavailableReason =
  | 'observation-spawn-failed'
  | 'observation-exit'
  | 'observation-timeout'
  | 'observation-cancelled'
  | 'observation-truncated'
  | 'observation-malformed'
  | 'observation-inconsistent'
  | 'observation-cleanup-unconfirmed';

/** Outcome of removing a killed observation's owned container; only `removed` is a confirmation. */
export type PythonReadinessCleanup = 'removed' | 'unconfirmed';

export type PythonReadinessObservation =
  | Readonly<{ status: 'present'; binding: PythonReadinessBinding; interpreterVersion: string; packageVersion: string }>
  | Readonly<{ status: 'absent'; binding: PythonReadinessBinding; interpreterVersion: string }>
  | Readonly<{ status: 'unavailable'; binding: PythonReadinessBinding; reasonCode: PythonReadinessUnavailableReason; cleanup?: PythonReadinessCleanup }>;

export interface PythonReadinessObserver {
  readonly binding: PythonReadinessBinding;
  /**
   * At most one counted observation per call; the caller decides whether to reuse a `present` result.
   * Bounded owned-container removals (`isPythonReadinessCleanup`) are separate operations.
   */
  observe(signal?: AbortSignal): Promise<PythonReadinessObservation>;
}

const PLATFORM_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)?$/u;
const USER_RE = /^[A-Za-z0-9._-]{1,64}(?::[A-Za-z0-9._-]{1,64})?$/u;
const PYTHON_VERSION_RE = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/u;
const PACKAGE_VERSION_RE = /^[A-Za-z0-9.+!_-]{1,64}$/u;
const RECORD_KEYS = ['v', 'python', 'module', 'version', 'script', 'scriptInterpreter'] as const;

const invalid = (): never => {
  throw new Error('PYTHON_READINESS_TARGET_INVALID: the observation needs a pinned image, platform, user and positive bounds');
};

const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;

function argvOf(target: PythonReadinessTarget, name: string): readonly string[] {
  const memory = Math.min(FIXED_LIMITS.maxMemoryBytes, Math.floor(target.limits.maxMemoryBytes));
  const cpus = Math.min(FIXED_LIMITS.maxCpuCores, target.limits.maxCpuCores);
  const pids = Math.min(FIXED_LIMITS.maxPids, Math.floor(target.limits.maxPids));
  return Object.freeze([
    'run',
    '--rm',
    `--name=${name}`,
    '--network=none',
    '--read-only',
    `--user=${target.user}`,
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    `--platform=${target.platform}`,
    `--memory=${memory}`,
    `--cpus=${cpus}`,
    `--pids-limit=${pids}`,
    '--pull=never',
    `--label=${PYTHON_READINESS_LABEL}`,
    '-w',
    '/',
    '-e',
    `PATH=${DEFAULT_CONTAINER_ENV.PATH}`,
    target.imageId,
    'python3',
    '-I',
    '-c',
    OBSERVATION_SCRIPT,
  ]);
}

/** True only for this module's fixed observation argv shape. */
export function isPythonReadinessObservation(args: readonly string[]): boolean {
  return args[0] === 'run' && args.includes(`--label=${PYTHON_READINESS_LABEL}`) && args.at(-1) === OBSERVATION_SCRIPT;
}

/** True only for the bounded removal of one exact owned observation container. */
export function isPythonReadinessCleanup(args: readonly string[]): boolean {
  return args.length === 3 && args[0] === 'rm' && args[1] === '--force' && NAME_RE.test(args[2] ?? '');
}

function pinTarget(target: PythonReadinessTarget): PythonReadinessTarget {
  if (typeof target !== 'object' || target === null) return invalid();
  if (typeof target.imageId !== 'string' || !SHA256_HEX_REGEX.test(target.imageId)) return invalid();
  if (typeof target.platform !== 'string' || !PLATFORM_RE.test(target.platform)) return invalid();
  if (typeof target.user !== 'string' || !USER_RE.test(target.user)) return invalid();
  if (
    !Number.isSafeInteger(target.limits?.maxMemoryBytes) ||
    target.limits.maxMemoryBytes < 1 ||
    !positive(target.limits.maxCpuCores) ||
    !Number.isSafeInteger(target.limits.maxPids) ||
    target.limits.maxPids < 1
  )
    return invalid();
  return Object.freeze({ ...target, limits: Object.freeze({ ...target.limits }) });
}

function bindingOf(pinned: PythonReadinessTarget): PythonReadinessBinding {
  return Object.freeze({
    observationVersion: PYTHON_READINESS_VERSION,
    imageId: pinned.imageId,
    platform: pinned.platform,
    user: pinned.user,
    interpreter: 'python3',
    package: 'pytest',
    commandDigest: computeCanonicalSha256(argvOf(pinned, NAME_TEMPLATE)),
  });
}

/**
 * The exact binding an observer for this pin reports, derived without spawning: the digest covers the
 * fixed command with effective bounds (fixed bounds lowered to the admitted ceilings) and the owned-name slot.
 */
export function derivePythonReadinessBinding(target: PythonReadinessTarget): PythonReadinessBinding {
  return bindingOf(pinTarget(target));
}

type ParsedRecord = Readonly<{ python: string; module: boolean; version: string | null; script: boolean; scriptInterpreter: boolean }>;

function parseRecord(stdout: string): ParsedRecord | undefined {
  if (Buffer.byteLength(stdout, 'utf8') > PYTHON_READINESS_OPTIONS.maxOutputBytes) return undefined;
  const lines = stdout.split(/\r?\n/u).filter(line => line.trim() !== '');
  const [line] = lines;
  if (lines.length !== 1 || line === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
  const record = parsed as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  if (keys.length !== RECORD_KEYS.length || !RECORD_KEYS.every(key => keys.includes(key))) return undefined;
  const { v, python, module, version, script, scriptInterpreter } = record;
  if (v !== PYTHON_READINESS_VERSION || typeof python !== 'string' || !PYTHON_VERSION_RE.test(python)) return undefined;
  if (typeof module !== 'boolean' || typeof script !== 'boolean' || typeof scriptInterpreter !== 'boolean') return undefined;
  if (version !== null && (typeof version !== 'string' || !PACKAGE_VERSION_RE.test(version))) return undefined;
  return { python, module, version, script, scriptInterpreter };
}

/**
 * Builds the observer from host dependencies only. Construction validates the pinned target and spawns
 * nothing; each `observe()` is exactly one fixed command.
 */
export function createPythonReadinessObserver(options: { readonly spawn: StructuredSpawn; readonly target: PythonReadinessTarget }): PythonReadinessObserver {
  const spawn = options?.spawn;
  if (typeof spawn !== 'function') return invalid();
  const pinned = pinTarget(options.target);
  const binding = bindingOf(pinned);
  /** Owned names whose removal is not confirmed; while any remains, no new observation container starts. */
  const pending = new Set<string>();
  const unavailable = (reasonCode: PythonReadinessUnavailableReason, cleanup?: PythonReadinessCleanup): PythonReadinessObservation =>
    Object.freeze(cleanup === undefined ? { status: 'unavailable', binding, reasonCode } : { status: 'unavailable', binding, reasonCode, cleanup });
  const remove = async (name: string): Promise<PythonReadinessCleanup> => {
    let result: StructuredSpawnResult;
    try {
      result = await spawn('docker', ['rm', '--force', name], { ...PYTHON_READINESS_CLEANUP_OPTIONS });
    } catch {
      // Recover: a client that could not run says nothing about the container, so it stays pending.
      return 'unconfirmed';
    }
    const confirmed = result.exitCode === 0 && !result.timedOut && result.cancelled !== true && result.truncated !== true && (result.stdout ?? '').trim() === name;
    if (!confirmed) return 'unconfirmed';
    pending.delete(name);
    return 'removed';
  };
  const settlePending = async (): Promise<boolean> => {
    for (const name of [...pending]) await remove(name);
    return pending.size === 0;
  };
  const observe = async (signal?: AbortSignal): Promise<PythonReadinessObservation> => {
    if (signal?.aborted) return unavailable('observation-cancelled');
    if (!(await settlePending())) return unavailable('observation-cleanup-unconfirmed', 'unconfirmed');
    if (signal?.aborted) return unavailable('observation-cancelled');
    if (pending.size > 0) return unavailable('observation-cleanup-unconfirmed', 'unconfirmed');
    const name = `${NAME_PREFIX}${randomBytes(16).toString('hex')}`;
    const spawnOptions: StructuredSpawnOptions = signal === undefined ? { ...PYTHON_READINESS_OPTIONS } : { ...PYTHON_READINESS_OPTIONS, signal };
    let result: StructuredSpawnResult;
    try {
      result = await spawn('docker', argvOf(pinned, name), spawnOptions);
    } catch {
      // Recover: a client that could not start says nothing about the package; its message is not retained.
      return unavailable('observation-spawn-failed');
    }
    if (result.timedOut || result.cancelled === true) {
      // The killed client leaves the container running; remove the exact owned name before reporting.
      pending.add(name);
      return unavailable(result.timedOut ? 'observation-timeout' : 'observation-cancelled', await remove(name));
    }
    if (result.truncated === true) return unavailable('observation-truncated');
    if (result.exitCode !== 0) return unavailable('observation-exit');
    const record = parseRecord(typeof result.stdout === 'string' ? result.stdout : '');
    if (record === undefined) return unavailable('observation-malformed');
    if (record.module && record.version !== null && record.script && record.scriptInterpreter) {
      return Object.freeze({ status: 'present', binding, interpreterVersion: record.python, packageVersion: record.version });
    }
    if (!record.module && record.version === null && !record.script && !record.scriptInterpreter) {
      return Object.freeze({ status: 'absent', binding, interpreterVersion: record.python });
    }
    return unavailable('observation-inconsistent');
  };
  return Object.freeze({ binding, observe });
}
