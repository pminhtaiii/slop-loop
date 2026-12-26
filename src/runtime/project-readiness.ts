/** Share one isolated attempt per private input. Only the host owns permission, budget and execution. */
import { randomUUID } from 'node:crypto';
import { discoverChecks, type RecipeId } from './project-checks.ts';
import { savedFiles, type ProjectSnapshot } from './project-snapshot.ts';
import { isObj, intOf, only } from './workspace-ui-repair-request.ts';
interface Operation {
  readonly projectId: string;
  readonly operationId: string;
  readonly recipe: RecipeId;
}
export interface BaselineTask extends Operation {
  readonly files: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
}
type Block = 'docker' | 'input' | 'denied' | 'held' | 'unknown';
type Result =
  | { status: Block | 'unconfigured' | 'empty' | 'startup' | 'timeout' | 'missing' }
  | { status: 'conflict'; choices: RecipeId[] }
  | { status: 'passed' | 'assertions-failed'; recipe: RecipeId; collected: number };
export interface BaselineHost {
  readonly admissionTimeoutMs?: number;
  /** Read-only settlement evidence for a previous uncertain reservation or execution. */
  reconcile?(operation: Operation, signal: AbortSignal): Promise<unknown>;
  /** Check prerequisites and reserve the operation under the current isolated runner policy. */
  admit(operation: Operation, paths: readonly string[], signal: AbortSignal): Promise<{ status: Block } | { status: 'admitted'; timeoutMs: number; run(task: BaselineTask): Promise<unknown> }>;
}
function refused(status: Block | 'admitted') {
  return status === 'denied' || status === 'docker' || status === 'input' || status === 'held';
}
function deadline(signal: AbortSignal): Promise<undefined> {
  return new Promise(resolve => signal.addEventListener('abort', () => resolve(undefined), { once: true }));
}
function outcome(result: unknown, op: Operation): Result {
  if (!isObj(result) || result.operationId !== op.operationId || !only(result, ['operationId', 'status', 'collected'])) return { status: 'unknown' };
  const { status, collected } = result;
  if (status === 'startup' || status === 'timeout' || status === 'held' || status === 'denied') return { status };
  if (status === 'passed' || status === 'assertions-failed') {
    if (collected === 0) return { status: 'empty' };
    if (typeof collected === 'number' && intOf(collected, 1)) return { status, recipe: op.recipe, collected };
  }
  return { status: 'unknown' };
}
type Check = (key: string, input: ProjectSnapshot, current: () => Promise<boolean>, choice?: RecipeId) => Promise<Result>;
export function readiness(checks: readonly RecipeId[], host?: BaselineHost): { check: Check; replay(key: string, choice?: RecipeId): Promise<Result> | undefined } {
  const attempts = new Map<string, Promise<Result>>();
  const holds = new Map<string, { operation: Operation; uncertain: boolean }>();
  function release(op: Operation) {
    if (holds.get(op.projectId)?.operation === op) holds.delete(op.projectId);
  }
  async function reconcile(op: Operation, wait: number) {
    if (!host?.reconcile) return;
    const signal = AbortSignal.timeout(wait);
    const proof = await Promise.race([host.reconcile(op, signal), deadline(signal)]);
    if (!signal.aborted && isObj(proof) && only(proof, ['operationId', 'status']) && proof.operationId === op.operationId && proof.status === 'settled') release(op);
  }
  async function execute(input: ProjectSnapshot, current: () => Promise<boolean>, choice?: RecipeId): Promise<Result> {
    const files = savedFiles(input);
    const found = discoverChecks(
      Object.entries(files).map(([path, text]) => ({ path, text })),
      checks,
    );
    const recipe = choice ?? found.candidates[0]?.id;
    if (!recipe) return { status: 'missing' };
    if (!host) return { status: 'unconfigured' };
    if (found.status === 'conflict' && !choice) return { status: 'conflict', choices: found.candidates.map(c => c.id) };
    if (choice && (found.status !== 'conflict' || !found.candidates.some(c => c.id === choice))) return { status: 'held' };

    const op = Object.freeze({ projectId: input.projectId, operationId: randomUUID(), recipe });
    const wait = host.admissionTimeoutMs ?? 5000;
    if (!intOf(wait, 1) || wait > 2147483647) return { status: 'held' };
    const existing = holds.get(input.projectId);
    if (existing?.uncertain) await reconcile(existing.operation, wait);
    if (holds.has(input.projectId)) return { status: 'unknown' };
    const hold = { operation: op, uncertain: false };
    holds.set(op.projectId, hold);
    try {
      const reservation = AbortSignal.timeout(wait);
      const pending = host.admit(op, Object.keys(files), reservation).then(admission => {
        // Only a refusal proves that no reservation survived the local deadline.
        if (refused(admission.status)) release(op);
        return admission;
      });
      const expired = deadline(reservation);
      const admission = await Promise.race([pending, expired]);
      if (!admission || reservation.aborted) return { status: 'timeout' };
      const { status } = admission;
      if (status !== 'admitted') return { status: refused(status) ? status : 'unknown' };
      if (!intOf(admission.timeoutMs, 1) || admission.timeoutMs > 2147483647) return { status: 'held' };
      const valid = await Promise.race([current(), expired]);
      if (reservation.aborted) return { status: 'timeout' };
      if (!valid) return { status: 'held' };
      const signal = AbortSignal.timeout(admission.timeoutMs);
      const running = admission.run({ ...op, files, signal }).then(response => {
        const result = outcome(response, op);
        if (result.status !== 'unknown') release(op);
        return result;
      });
      const result = await Promise.race([running, deadline(signal)]);
      return signal.aborted || !result ? { status: 'timeout' } : result;
    } finally {
      hold.uncertain = true;
    }
  }
  const conflicts = new Set<string>();
  const selected = new Map<string, RecipeId>();
  function replay(key: string, choice?: RecipeId) {
    if (!attempts.has(key) || (choice && conflicts.has(key))) return;
    if (choice && selected.get(key) !== choice) return Promise.resolve<Result>({ status: 'held' });
    return attempts.get(key);
  }
  const check: Check = (key, input, current, choice) => {
    if (choice) {
      if (conflicts.delete(key)) {
        attempts.delete(key);
        selected.set(key, choice);
      } else if (selected.get(key) !== choice) return Promise.resolve({ status: 'held' });
    }
    const previous = attempts.get(key);
    if (previous) return previous;
    const pending = execute(input, current, choice)
      .catch((): Result => ({ status: 'unknown' }))
      .then((result): Result => {
        if (result.status === 'conflict') conflicts.add(key);
        return result;
      });
    attempts.set(key, pending);
    return pending;
  };
  return { check, replay };
}
