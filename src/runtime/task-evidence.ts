import { exhausted } from './task-journal.ts';
import type { CheckPolicy, Recipe, VerificationHost, Inputs, Phase, Failure } from './task-verify-host.ts';
import type { TaskContext, Progress } from './task-save.ts';
import type { Workflow } from './task-host.ts';
import { isObj, only } from './workspace-ui-repair-request.ts';
import { containsCredential } from './project-source.ts';
import { savedFiles, savedMode } from './project-snapshot.ts';
import { digest, ensure } from './task-state.ts';
import { lstatSync } from 'node:fs';
import { rename } from 'node:fs/promises';
import { join } from 'node:path';
import { syncDirectory } from './task-durable.ts';
import { CheckHold, IsolatedChecks } from './task-runner.ts';

export function id(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_.:/-]{1,160}$/u.test(value) && !containsCredential(value);
}
export function checkedPolicy(host: VerificationHost): CheckPolicy {
  const policy = structuredClone(host.policy);
  const { id: name, target, checks, allowUnrelated, retries, timeoutMs } = policy;
  ensure(
    isObj(policy) &&
      only(policy, ['id', 'target', 'checks', 'allowUnrelated', 'retries', 'timeoutMs']) &&
      id(name) &&
      id(target) &&
      typeof allowUnrelated === 'boolean' &&
      Number.isSafeInteger(retries) &&
      retries >= 0 &&
      retries <= 5 &&
      Number.isSafeInteger(timeoutMs) &&
      timeoutMs > 0 &&
      timeoutMs <= 600000,
  );
  ensure(Array.isArray(checks) && checks.length > 0 && checks.length <= 16);
  for (const check of checks)
    ensure(
      isObj(check) &&
        only(check, ['recipe', 'environment', 'dependencies', 'selection', 'mandatory']) &&
        (check.mandatory === undefined || typeof check.mandatory === 'boolean') &&
        id(check.recipe) &&
        id(check.environment) &&
        id(check.dependencies) &&
        id(check.selection),
    );
  ensure(new Set(checks.map(digest)).size === checks.length);
  return policy;
}

export function inputsFor(ctx: TaskContext, progress: Progress, state: Workflow): Inputs {
  const before = savedFiles(ctx.setup.intent.input),
    after = savedFiles(progress.input);
  const paths = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  for (const path of paths) {
    if (!Object.hasOwn(before, path) || !Object.hasOwn(after, path)) continue;
    ensure(savedMode(ctx.setup.intent.input, path) === savedMode(progress.input, path));
  }
  const delta = Object.fromEntries(paths.filter(path => before[path] !== after[path]).map(path => [path, Object.hasOwn(after, path) ? (after[path] ?? null) : null]));
  return { taskId: ctx.location.taskId, binding: ctx.setup.intent.binding, tree: progress.tree, delta, state: structuredClone(state) };
}

export interface Evidence {
  readonly phase: Phase;
  readonly identity: string;
  readonly passed: readonly string[];
  readonly failed: readonly Failure[];
}
function isFailure(value: unknown): value is Failure {
  return isObj(value) && only(value, ['test', 'cause']) && id(value.test) && id(value.cause);
}
export async function check(
  ctx: TaskContext,
  host: VerificationHost,
  policy: CheckPolicy,
  progress: Progress,
  inputs: Inputs,
  phase: Phase,
  recipe: Recipe,
  assignmentReceipt?: string,
): Promise<Evidence> {
  ensure(!exhausted(inputs.state.budgets));
  const files = savedFiles(phase === 'candidate' ? progress.input : ctx.setup.intent.input);
  const identity = digest([inputs, progress.commit, policy, phase, recipe, ...(assignmentReceipt ? [assignmentReceipt] : [])]);
  const permitted = () => ctx.host.released === true && host.released === true && digest(host.policy) === digest(policy) && host.permitted(structuredClone(inputs), phase, identity) === true;
  ensure((await ctx.current()) && permitted());
  if (!assignmentReceipt && host instanceof IsolatedChecks && phase === 'candidate' && recipe === policy.checks[0]) {
    // Consume the handoff before dispatch. A crash or timeout after this point has uncertain effects.
    const folder = ctx.location.folder;
    const marker = lstatSync(join(folder, 'checks-started'), { throwIfNoEntry: false }) ? progress.sequence + '.checks-started' : 'checks-started';
    await rename(join(folder, progress.sequence + '.checks-ready'), join(folder, marker));
    await syncDirectory(folder);
    ensure((await ctx.current()) && permitted());
  }
  const signal = AbortSignal.timeout(policy.timeoutMs);
  const expiry = new Promise<undefined>(resolve => signal.addEventListener('abort', () => resolve(undefined), { once: true }));
  const raw = structuredClone(await Promise.race([host.check({ phase, identity, files, recipe: structuredClone(recipe), signal }), expiry]));
  if (signal.aborted && host instanceof IsolatedChecks) throw new CheckHold('runner-unavailable');
  ensure(!signal.aborted && isObj(raw) && only(raw, ['identity', 'recipe', 'passed', 'failed', 'stable']) && raw.identity === identity && digest(raw.recipe) === digest(recipe) && raw.stable === true);
  return validateEvidence(raw, phase, identity);
}
export function validateEvidence(raw: Record<string, unknown>, phase: Phase, identity: string): Evidence {
  ensure(raw.phase === undefined || raw.phase === phase);
  ensure(raw.identity === identity);
  const { passed, failed } = raw;
  ensure(
    Array.isArray(passed) &&
      Array.isArray(failed) &&
      passed.length + failed.length > 0 &&
      passed.length + failed.length <= 10000 &&
      Array.from(passed).every(id) &&
      Array.from(failed).every(isFailure),
  );
  ensure(new Set([...passed, ...failed.map(item => item.test)]).size === passed.length + failed.length);
  return { phase, identity, passed, failed };
}
