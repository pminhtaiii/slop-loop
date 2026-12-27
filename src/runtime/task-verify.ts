import { checkBudgets, exhausted, paused, workflow } from './task-journal.ts';
import { evaluate } from './task-comparison.ts';
import { execute } from './task-events.ts';
import { save, type Progress, type TaskContext } from './task-save.ts';
import type { TaskRun } from './task-host.ts';
import type { VerificationHost } from './task-verify-host.ts';
import { reproduce } from './task-gates.ts';
import { checkedPolicy, inputsFor } from './task-evidence.ts';
import { digest, ensure } from './task-state.ts';
import { propose } from './task-commit.ts';
import { CheckHold, IsolatedChecks } from './task-runner.ts';

export async function verifyRepair(
  ctx: TaskContext,
  run: TaskRun,
  start: Progress,
  host: VerificationHost,
  initial: boolean,
  handoff = false,
): Promise<{ status: 'saved'; sequence: number; verification: Awaited<ReturnType<typeof propose>> }> {
  const policy = checkedPolicy(host);
  const { result: reproduced, retries } = await reproduce(ctx, host, policy, start, initial);
  let attempt = retries,
    last = handoff ? start : await execute(ctx, run, start);
  for (;;) {
    ensure(!last.paused);
    const state = workflow(run.state());
    checkBudgets(last.budgets, state.budgets);
    ensure(!paused(state) && !exhausted(state.budgets));
    const inputs = inputsFor(ctx, last, state);
    ensure(Object.keys(inputs.delta).length);
    const outcome = await evaluate(ctx, host, policy, last, inputs);
    const { results, passed, failed, unrelated, regressions } = outcome;
    const progress = await save(ctx, run, last, 'verification', {});
    ensure(!progress.paused);
    if (regressions.length) {
      if (host instanceof IsolatedChecks) throw new CheckHold('checks-failed');
      ensure(progress.budgets && !exhausted(progress.budgets));
      ensure(attempt++ < policy.retries && host.repair && host.permitted(structuredClone(inputs), 'retry', digest([inputs, policy, results])) === true);
      const retry = await save(ctx, run, progress, 'retry', {});
      ensure(retry.budgets && !exhausted(retry.budgets) && !retry.paused && host.released === true && ctx.host.released === true && (await ctx.current()));
      const repair = await host.repair(structuredClone(inputs), regressions);
      ensure(repair);
      last = await execute(ctx, { scope: run.scope, authorize: run.authorize.bind(run), state: run.state.bind(run), run: repair }, retry);
      continue;
    }
    const verification = await propose(ctx, host, inputs, { evidence: [reproduced, ...results], policy }, { passed, failed, unrelated });
    return { status: 'saved' as const, sequence: progress.sequence, verification };
  }
}
