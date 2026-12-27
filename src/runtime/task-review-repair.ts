/** Re-enter the isolated coder once, under the same task lock and exact checked review binding. */
import { reviewFindingsAreSafe } from '../foundation/review-findings.ts';
import { edit } from './task-coder.ts';
import { execute } from './task-events.ts';
import { group } from './task-review-assignment.ts';
import { rounds, claimRound } from './task-review-rounds.ts';
import { workflow, checkBudgets, paused, exhausted } from './task-journal.ts';
import { ensure, digest } from './task-state.ts';
import type { TaskContext } from './task-save.ts';
import type { History } from './task-history.ts';
import type { Review } from './task-commit.ts';

interface RepairStatus {
  readonly used: number;
  readonly limit: number;
  readonly actions: number;
  readonly excluded: number;
  readonly status: 'available' | 'exhausted' | 'permission' | 'uncertain' | 'oversized' | 'checks';
}
export interface Corrected {
  readonly status: 'corrected';
  readonly canRecheck: boolean;
  readonly binding: string;
  readonly repair: RepairStatus;
}
interface ExecuteRepair {
  readonly binding: string;
  readonly goal: string;
  readonly revalidate: () => Promise<void>;
}

function canRecheck(ctx: TaskContext): boolean {
  return typeof ctx.host.review?.restoreSession === 'function' && typeof ctx.host.resume === 'function';
}

export async function savedCorrection(ctx: TaskContext, h: History, binding?: string): Promise<Corrected> {
  const { used, limit, previous } = await rounds(ctx, h);
  ensure(previous && (binding === undefined || binding === previous.binding) && h.state.next === 'checks' && !h.progress.paused);
  ensure((h.event === 'batch' && h.progress.sequence === previous.sequence + 1) || (h.event === 'handoff' && h.progress.sequence === previous.sequence + 2));
  return {
    status: 'corrected',
    canRecheck: canRecheck(ctx),
    binding: previous.binding,
    repair: { used, limit, actions: previous.actions, excluded: previous.excluded, status: 'checks' },
  };
}

export async function changes(ctx: TaskContext, h: History, review: Review, request?: ExecuteRepair): Promise<(Review & { status: 'changes'; repair?: RepairStatus }) | Corrected> {
  const owner = ctx.host.correction;
  const result = { ...review, status: 'changes' as const };
  if (!owner) return result;
  const assignment = group(ctx, h, review);
  const budget = await rounds(ctx, h);
  const { used, limit, previous } = budget;
  const counts = { used, limit, actions: assignment.actions.length, excluded: assignment.excluded.length };
  const show = (status: RepairStatus['status']) => ({ ...result, repair: { ...counts, status } });
  if (used >= limit) return show('exhausted');
  if (previous?.sequence === h.progress.sequence) return show('uncertain');
  if (!reviewFindingsAreSafe(assignment.reviewFindings)) return show('oversized');
  const permitted = () => ctx.host.released === true && ctx.host.verification?.released === true && owner.permitted(structuredClone(assignment)) === true;
  if (!permitted() || exhausted(h.state.budgets) || h.state.budgets.some(b => b.reserved)) return show('permission');
  if (!request) return show('available');
  ensure(request.binding === review.binding && (await ctx.current()));
  const plan = await owner.admit(structuredClone(assignment));
  if (!plan) return show('permission');
  const scope = Object.freeze([...plan.scope]);
  ensure(digest(scope) === digest(h.scope));
  const state = () => workflow({ ...plan.state(), next: 'checks' });
  const allowed = () => {
    const current = state();
    checkBudgets(h.state.budgets, current.budgets);
    return permitted() && !paused(current) && !exhausted(current.budgets) && current.budgets.every(b => b.reserved === 0) && (owner.limit ?? 3) >= used + 1;
  };
  const revalidate = async () => {
    await request.revalidate();
    return allowed() && Boolean(await ctx.current());
  };
  if (!(await revalidate()) || !plan.authorize('retry', {})) return show('permission');
  await claimRound(ctx, h, budget, assignment);
  const instruction = { owner: ctx.location.owner, taskId: assignment.taskId, projectId: assignment.projectId, tree: h.progress.tree, binding: assignment.binding, instruction: request.goal };
  const saved = await execute(
    ctx,
    {
      scope,
      state,
      authorize: (event, delta) => allowed() && plan.authorize(event, delta),
      async run({ files, events }) {
        const delta = await edit(instruction, files, plan, scope, revalidate, assignment.reviewFindings);
        ensure(Object.keys(delta).some(path => delta[path] !== files[path]));
        await events.batch(delta);
      },
    },
    h.progress,
  );
  ensure(!saved.paused);
  return { status: 'corrected', canRecheck: canRecheck(ctx), binding: assignment.binding, repair: { ...counts, used: used + 1, status: 'checks' } };
}
