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
  { status: Block | 'empty' | 'startup' | 'timeout' | 'missing' } | { status: 'conflict'; choices: RecipeId[] } | { status: 'passed' | 'assertions-failed'; recipe: RecipeId; collected: number };
export interface BaselineHost {
  /** Check prerequisites and reserve the operation under the current isolated runner policy. */
  admit(operation: Operation, paths: readonly string[]): Promise<{ status: Block } | { status: 'admitted'; timeoutMs: number; run(task: BaselineTask): Promise<unknown> }>;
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
export function readiness(checks: readonly RecipeId[], host?: BaselineHost): Check {
  const attempts = new Map<string, Promise<Result>>();
  const holds = new Set<string>();
  async function execute(input: ProjectSnapshot, current: () => Promise<boolean>, choice?: RecipeId): Promise<Result | { status: 'unsettled' }> {
    const files = savedFiles(input);
    const found = discoverChecks(
      Object.entries(files).map(([path, text]) => ({ path, text })),
      checks,
    );
    const recipe = choice ?? found.candidates[0]?.id;
    if (!recipe) return { status: 'missing' };
    if (!host) return { status: 'docker' };
    if (found.status === 'conflict' && !choice) return { status: 'conflict', choices: found.candidates.map(c => c.id) };
    if (choice && (found.status !== 'conflict' || !found.candidates.some(c => c.id === choice))) return { status: 'held' };

    const op = Object.freeze({ projectId: input.projectId, operationId: randomUUID(), recipe });
    const admission = await host.admit(op, Object.keys(files));
    const { status } = admission;
    if (status !== 'admitted') return { status: status === 'denied' || status === 'input' || status === 'docker' || status === 'unknown' ? status : 'held' };
    if (!intOf(admission.timeoutMs, 1) || admission.timeoutMs > 2147483647 || !(await current())) return { status: 'held' };
    const signal = AbortSignal.timeout(admission.timeoutMs);
    const timeout = new Promise<undefined>(resolve => signal.addEventListener('abort', () => resolve(undefined), { once: true }));
    try {
      const response = await Promise.race([admission.run({ ...op, files, signal }), timeout]);
      return signal.aborted ? { status: 'unsettled' } : outcome(response, op);
    } catch {
      return { status: signal.aborted ? 'unsettled' : 'unknown' };
    }
  }
  const conflicts = new Set<string>();
  const selected = new Map<string, RecipeId>();
  return (key, input, current, choice) => {
    if (choice) {
      if (conflicts.delete(key)) {
        attempts.delete(key);
        selected.set(key, choice);
      } else if (selected.get(key) !== choice) return Promise.resolve({ status: 'held' });
    }
    const previous = attempts.get(key);
    if (previous) return previous;
    if (holds.has(input.projectId)) return Promise.resolve({ status: 'unknown' });
    holds.add(input.projectId);
    const pending = execute(input, current, choice)
      .catch((): Result => ({ status: 'unknown' }))
      .then((result): Result => {
        // Aborting a local wait does not settle an isolated operation.
        if (result.status === 'unsettled') return { status: 'timeout' };
        if (result.status === 'conflict') conflicts.add(key);
        if (result.status !== 'unknown') holds.delete(input.projectId);
        return result;
      });
    attempts.set(key, pending);
    return pending;
  };
}
