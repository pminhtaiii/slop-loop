/** Re-enter the isolated coder once, under the same task lock and exact checked review binding. */
import { reviewFindingsAreSafe } from '../foundation/review-findings.ts';
import { edit } from './task-coder.ts';
import { readRegular } from './project-source.ts';
import { execute } from './task-events.ts';
import { group } from './task-review-assignment.ts';
import { rounds, claimRound, correctionProgress, beginCorrection, retainCorrection } from './task-review-rounds.ts';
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
  if (h.event === 'handoff') {
    const ready = await readRegular(ctx.location.folder, h.progress.sequence + '.checks-ready', 64);
    ensure(ready?.toString() === h.operationId);
  }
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
  const folder = ctx.location.folder;
  const active = previous?.sequence === h.progress.sequence ? previous : undefined;
  const round = active ? used : used + 1;
  if (round > limit) return show('exhausted');
  if (active) ensure(active.binding === assignment.binding);
  const recovery = active?.operation ? await correctionProgress(folder, active.operation) : undefined;
  if (active && !recovery) return show(used >= limit ? 'exhausted' : 'uncertain');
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
    return permitted() && !paused(current) && !exhausted(current.budgets) && current.budgets.every(b => b.reserved === 0) && (owner.limit ?? 3) >= round;
  };
  const revalidate = async () => {
    await request.revalidate();
    return Boolean(await ctx.current()) && allowed();
  };
  if (!(await revalidate()) || !plan.authorize('retry', {})) return show('permission');
  const operation = active?.operation ?? (await claimRound(ctx, h, budget, assignment));
  const instruction = { owner: ctx.location.owner, taskId: assignment.taskId, projectId: assignment.projectId, tree: h.progress.tree, binding: assignment.binding, instruction: request.goal };
  const saved = await execute(
    ctx,
    {
      scope,
      state,
      authorize: (event, delta) => allowed() && plan.authorize(event, delta),
      async run({ files, events }) {
        if (recovery?.status === 'saved') {
          ensure((await revalidate()) && digest(state()) === recovery.state);
          await events.batch(recovery.delta);
          return;
        }
        const coder = {
          async turn(input: typeof files) {
            await beginCorrection(folder, operation);
            ensure(await revalidate());
            return plan.turn(input);
          },
          grant: plan.grant.bind(plan),
        };
        const delta = await edit(instruction, files, coder, scope, revalidate, assignment.reviewFindings);
        ensure(Object.keys(delta).some(path => delta[path] !== files[path]));
        await retainCorrection(folder, operation, state(), delta);
        await events.batch(delta);
      },
    },
    h.progress,
  );
  ensure(!saved.paused);
  return { status: 'corrected', canRecheck: canRecheck(ctx), binding: assignment.binding, repair: { ...counts, used: round, status: 'checks' } };
}
