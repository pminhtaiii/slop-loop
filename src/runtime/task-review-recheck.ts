/** Consume a saved correction under the existing task lock. Reuse only check authority. */
import { isDeepStrictEqual } from 'node:util';
import { digest, ensure } from './task-state.ts';
import { exhausted } from './task-journal.ts';
import { readHistory } from './task-history.ts';
import { savedCorrection } from './task-review-repair.ts';
import { verifyRepair } from './task-verify.ts';
import { ContinuityLost } from './task-review-continuity.ts';
import { CheckHold, IsolatedChecks } from './task-runner.ts';
import type { TaskContext } from './task-save.ts';

export async function recheck(ctx: TaskContext, binding: string): Promise<Awaited<ReturnType<typeof verifyRepair>>['verification'] | { status: 'held'; reason: string }> {
  const h = await readHistory(ctx);
  const host = ctx.host.verification;
  ensure(host instanceof IsolatedChecks && ctx.host.review && ctx.host.released && ctx.host.resume);
  ensure((await savedCorrection(ctx, h, binding)).canRecheck);
  ensure(!exhausted(h.state.budgets) && h.state.budgets.every(b => !b.reserved));
  const run = await ctx.host.resume({ taskId: ctx.location.taskId, projectId: ctx.project.id, tree: h.progress.tree, operationId: h.operationId, state: structuredClone(h.state) });
  ensure(run && isDeepStrictEqual(run.state(), h.state) && digest(run.scope) === digest(h.scope) && run.authorize('resume', {}) === true);
  try {
    return (await verifyRepair(ctx, run, h.progress, host, false, h.event === 'handoff')).verification;
  } catch (error) {
    if (error instanceof ContinuityLost) return { status: 'held', reason: 'continuity' };
    if (error instanceof CheckHold) return { status: 'held', reason: error.reason };
    throw error;
  }
}
