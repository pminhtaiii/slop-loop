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

/** The narrow requirement: the command launches pytest, directly or as `python -m pytest`. */
export function requiresPytest(command: Readonly<{ executable: string; argv: readonly string[] }>): boolean {
  if (command.executable === 'pytest' || command.executable === 'py.test') return true;
  return PYTHON_EXECUTABLE.test(command.executable) && command.argv[0] === '-m' && command.argv[1] === 'pytest';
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
  const decide = async (taskId: string, node: string, checkId: string | null): Promise<CheckPrerequisiteRefusal | undefined> => {
    if (prerequisite === undefined) {
      emit({
        classification: PYTHON_PACKAGE_UNAVAILABLE,
        taskId,
        node,
        checkId,
        observation: 'unavailable',
        reasonCode: 'prerequisite-unconfigured',
        observed: false,
        binding: null,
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
      return decide(taskId, node, required.checkId);
    },
    refusalForCommand: async ({ action, node, taskId }: Parameters<CheckPrerequisiteGate['refusalForCommand']>[0]) => {
      if (taskId !== task.taskId || !CONSTRAINED_NODES.has(node) || action.kind !== 'run_command' || !requiresPytest(action)) return undefined;
      return decide(taskId, node, null);
    },
  });
}
