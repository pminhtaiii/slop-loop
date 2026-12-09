/**
 * T031 prepared-pytest prerequisite at the shared real-tier required-check resolver.
 *
 * A pinned check that runs pytest needs a current, matching, successful host observation of the exact
 * pinned image before Investigate, Verify or Repair can obtain repository-command authority. The observer
 * is host-built from the assembly's own spawn and image pin; no task, model or caller asserts presence.
 * Explicit absence and an unavailable observation are distinct fixed refusals, and a refusal happens before
 * any owner, view, approval, policy, budget or execution step of the existing resolver. Checks that do not
 * run pytest are untouched and make no observation.
 */
import { computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import type { BugTask, NormalizedAction, RunCommandAction } from '../contracts/foundation/uc03.ts';
import type { StructuredSpawn } from '../foundation/docker-controller.ts';
import { createPythonReadinessObserver, type PythonReadinessBinding, type PythonReadinessObserver, type PythonReadinessUnavailableReason } from '../foundation/docker-python-readiness.ts';
import type { DockerProfile } from '../foundation/docker-workspace-types.ts';

/** Fixed classifications; never a message, path or child output. */
export const PYTHON_PACKAGE_ABSENT = 'PYTHON_PACKAGE_ABSENT' as const;
export const PYTHON_PACKAGE_UNAVAILABLE = 'PYTHON_PACKAGE_UNAVAILABLE' as const;

export type CheckPrerequisiteRefusal = typeof PYTHON_PACKAGE_ABSENT | typeof PYTHON_PACKAGE_UNAVAILABLE;

export type CheckPrerequisiteReason = PythonReadinessUnavailableReason | 'observation-binding-mismatch' | 'prerequisite-unconfigured';

/** Passive, privacy-bounded diagnostic: fixed codes, safe ids and the observation binding only. */
export interface CheckPrerequisiteDiagnostic {
  readonly classification: 'admitted' | CheckPrerequisiteRefusal;
  readonly taskId: string;
  readonly node: string;
  readonly checkId: string | null;
  readonly observation: 'present' | 'absent' | 'unavailable';
  readonly reasonCode: CheckPrerequisiteReason | null;
  /** True when this decision ran a new observation operation; false when it reused a current present one. */
  readonly observed: boolean;
  readonly binding: PythonReadinessBinding | null;
  readonly interpreterVersion: string | null;
  readonly packageVersion: string | null;
}

export interface RealTierCheckPrerequisite {
  readonly binding: PythonReadinessBinding;
  readonly observer: PythonReadinessObserver;
  readonly onDiagnostic?: ((diagnostic: CheckPrerequisiteDiagnostic) => void) | undefined;
}

/**
 * The assembly's prerequisite: the same spawn, image ID, platform, user and ceilings every task command runs
 * with. Construction validates the pin and spawns nothing; it throws on an invalid pin like the controller.
 */
export function hostCheckPrerequisite(
  spawn: StructuredSpawn,
  profile: DockerProfile,
  platform: string,
  onDiagnostic?: ((diagnostic: CheckPrerequisiteDiagnostic) => void) | undefined,
): RealTierCheckPrerequisite {
  const observer = createPythonReadinessObserver({ spawn, target: { imageId: profile.imageDigest, platform, user: profile.user, limits: profile.limits } });
  return Object.freeze({ binding: observer.binding, observer, onDiagnostic });
}

type Classified =
  | Readonly<{ outcome: 'admitted'; interpreterVersion: string; packageVersion: string }>
  | Readonly<{ outcome: 'absent'; interpreterVersion: string | null }>
  | Readonly<{ outcome: 'unavailable'; reasonCode: CheckPrerequisiteReason }>;

const PYTHON_EXECUTABLE = /^python(?:\d+(?:\.\d+)*)?$/u;
const GATED_NODES: ReadonlySet<string> = new Set(['Investigate', 'Verify', 'Repair']);
const CONSTRAINED_NODES: ReadonlySet<string> = new Set(['Verify', 'Patch', 'Repair']);

/** CPython short options without a value, and those that print and exit without running anything. */
const PYTHON_FLAGS: ReadonlySet<string> = new Set([...'bBdEiIOPqRsSuvx']);
const PYTHON_EXITING: ReadonlySet<string> = new Set([...'hV?']);
const PYTHON_EXITING_LONG: ReadonlySet<string> = new Set(['--help', '--help-env', '--help-xoptions', '--help-all', '--version']);
const PYTEST_MODULES: ReadonlySet<string> = new Set(['pytest', 'pytest.__main__']);

/**
 * Follows CPython's option parsing up to the module, script or command. Options may be combined
 * (`-IBm pytest`) and value options take the rest of their cluster or the next argument (`-Werror`,
 * `-W error`). A script path, `-` or `--` runs a file, never pytest by module; `-c` code is gated when it
 * names pytest. Syntax this parser does not recognise fails closed and still requires the observation.
 */
function pythonLaunchesPytest(argv: readonly string[]): boolean {
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index] ?? '';
    if (arg === '--' || arg === '-' || !arg.startsWith('-')) return false;
    if (arg.startsWith('--')) {
      if (PYTHON_EXITING_LONG.has(arg)) return false;
      if (arg !== '--check-hash-based-pycs') return true;
      index++;
      continue;
    }
    for (let at = 1; at < arg.length; at++) {
      const option = arg.charAt(at);
      if (PYTHON_FLAGS.has(option)) continue;
      if (PYTHON_EXITING.has(option)) return false;
      const rest = arg.slice(at + 1);
      if (option === 'W' || option === 'X') {
        if (rest === '') index++;
        break;
      }
      if (option === 'm' || option === 'c') {
        const value = rest === '' ? argv[index + 1] : rest;
        if (value === undefined) return true;
        return option === 'm' ? PYTEST_MODULES.has(value) : /\bpytest\b/u.test(value);
      }
      return true;
    }
  }
  return false;
}

/** The narrow requirement: the command launches pytest, directly or through a Python interpreter's `-m pytest`. */
export function requiresPytest(command: Readonly<{ executable: string; argv: readonly string[] }>): boolean {
  const executable = (command.executable.split(/[\\/]/u).pop() ?? '').toLowerCase().replace(/\.exe$/u, '');
  if (executable === 'pytest' || executable === 'py.test') return true;
  return PYTHON_EXECUTABLE.test(executable) && pythonLaunchesPytest(command.argv);
}

/**
 * Detached validation of one observation against the expected binding. Anything other than a complete
 * matching `present` or `absent` record is unavailable; a foreign, stale or reshaped binding never counts.
 */
export function classifyPythonObservation(observation: unknown, expected: PythonReadinessBinding): Classified {
  if (typeof observation !== 'object' || observation === null) return { outcome: 'unavailable', reasonCode: 'observation-malformed' };
  const record = observation as Record<string, unknown>;
  if (computeCanonicalSha256(record.binding ?? null) !== computeCanonicalSha256(expected)) return { outcome: 'unavailable', reasonCode: 'observation-binding-mismatch' };
  const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 64;
  if (record.status === 'present' && text(record.packageVersion) && text(record.interpreterVersion)) {
    return { outcome: 'admitted', interpreterVersion: record.interpreterVersion, packageVersion: record.packageVersion };
  }
  if (record.status === 'absent' && text(record.interpreterVersion) && !('packageVersion' in record)) return { outcome: 'absent', interpreterVersion: record.interpreterVersion };
  if (record.status === 'unavailable' && typeof record.reasonCode === 'string') {
    const reasons: readonly string[] = [
      'observation-spawn-failed',
      'observation-exit',
      'observation-timeout',
      'observation-cancelled',
      'observation-truncated',
      'observation-malformed',
      'observation-inconsistent',
      'observation-cleanup-unconfirmed',
    ];
    return { outcome: 'unavailable', reasonCode: reasons.includes(record.reasonCode) ? (record.reasonCode as PythonReadinessUnavailableReason) : 'observation-malformed' };
  }
  return { outcome: 'unavailable', reasonCode: 'observation-malformed' };
}

export interface CheckPrerequisiteGate {
  /** A refusal for a pinned pytest check in a gated node, or `undefined` when existing rules decide. */
  refusalForCheck(request: Readonly<{ check: unknown; action: NormalizedAction; node: string; taskId: string }>): Promise<CheckPrerequisiteRefusal | undefined>;
  /** The same requirement for a constrained pytest command outside the pinned set. */
  refusalForCommand(request: Readonly<{ action: RunCommandAction; node: string; taskId: string }>): Promise<CheckPrerequisiteRefusal | undefined>;
}

/**
 * One gate per bound task. A `present` result for the pinned image is reused within the binding, since the
 * content-addressed image cannot change under the same ID; absent or unavailable results are never cached.
 * A missing host prerequisite refuses every pytest check rather than defaulting to admission.
 */
export function checkPrerequisiteGate(prerequisite: RealTierCheckPrerequisite | undefined, task: BugTask): CheckPrerequisiteGate {
  let current: Promise<Classified> | undefined;
  const emit = (diagnostic: CheckPrerequisiteDiagnostic): void => {
    try {
      prerequisite?.onDiagnostic?.(Object.freeze(diagnostic));
    } catch {
      // Recover: the diagnostic is passive, so an observer failure can neither grant nor change a refusal.
    }
  };
  const decide = async (taskId: string, node: string, checkId: string | null, command: Pick<RunCommandAction, 'executable' | 'argv'>): Promise<CheckPrerequisiteRefusal | undefined> => {
    // The observation attests only the PATH-selected pytest script and its exact isolated interpreter.
    const matchesObservation = command.executable === 'pytest' || (command.executable === 'python3' && command.argv[0] === '-I' && command.argv[1] === '-m' && command.argv[2] === 'pytest');
    if (prerequisite === undefined || !matchesObservation) {
      emit({
        classification: PYTHON_PACKAGE_UNAVAILABLE,
        taskId,
        node,
        checkId,
        observation: 'unavailable',
        reasonCode: prerequisite === undefined ? 'prerequisite-unconfigured' : 'observation-binding-mismatch',
        observed: false,
        binding: prerequisite?.binding ?? null,
        interpreterVersion: null,
        packageVersion: null,
      });
      return PYTHON_PACKAGE_UNAVAILABLE;
    }
    const reused = current !== undefined;
    const pending = current ?? prerequisite.observer.observe().then(observation => classifyPythonObservation(observation, prerequisite.binding));
    current = pending;
    const classified = await pending;
    if (classified.outcome !== 'admitted' && current === pending) current = undefined;
    const common = { taskId, node, checkId, observed: !reused, binding: prerequisite.binding };
    if (classified.outcome === 'admitted') {
      emit({ ...common, classification: 'admitted', observation: 'present', reasonCode: null, interpreterVersion: classified.interpreterVersion, packageVersion: classified.packageVersion });
      return undefined;
    }
    if (classified.outcome === 'absent') {
      emit({ ...common, classification: PYTHON_PACKAGE_ABSENT, observation: 'absent', reasonCode: null, interpreterVersion: classified.interpreterVersion, packageVersion: null });
      return PYTHON_PACKAGE_ABSENT;
    }
    emit({ ...common, classification: PYTHON_PACKAGE_UNAVAILABLE, observation: 'unavailable', reasonCode: classified.reasonCode, interpreterVersion: null, packageVersion: null });
    return PYTHON_PACKAGE_UNAVAILABLE;
  };
  const pinned = new Map(task.requiredChecks.map(check => [computeCanonicalSha256(check), check] as const));
  return Object.freeze({
    refusalForCheck: async ({ check, action, node, taskId }: Parameters<CheckPrerequisiteGate['refusalForCheck']>[0]) => {
      if (taskId !== task.taskId || !GATED_NODES.has(node) || action.kind !== 'run_command') return undefined;
      const required = pinned.get(computeCanonicalSha256(check ?? null));
      // An unpinned check, or an action unlike its pinned executable, is refused by the existing resolver
      // without any observation; a pinned non-pytest check keeps the existing rules unchanged.
      if (required === undefined || !requiresPytest(required)) return undefined;
      return decide(taskId, node, required.checkId, required);
    },
    refusalForCommand: async ({ action, node, taskId }: Parameters<CheckPrerequisiteGate['refusalForCommand']>[0]) => {
      if (taskId !== task.taskId || !CONSTRAINED_NODES.has(node) || action.kind !== 'run_command' || !requiresPytest(action)) return undefined;
      return decide(taskId, node, null, action);
    },
  });
}
