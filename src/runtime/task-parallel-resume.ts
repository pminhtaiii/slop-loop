import { exists } from './task-cleanup.ts';
import { join } from 'node:path';
import { checkedPolicy } from './task-evidence.ts';
import { reproduce } from './task-gates.ts';
import { planRecord } from './task-investigation.ts';
import { validateProposal } from '../agents/investigator/proposal.ts';
import { type Schedule, parallelAllowed } from './task-parallel-host.ts';
import { type Continuation, record, reconcileSchedule } from './task-parallel-journal.ts';
import { containsCredential } from './project-source.ts';
import { digest, ensure } from './task-state.ts';
import type { TaskContext } from './task-save.ts';
import type { History } from './task-history.ts';
import { scheduleBudget } from './task-schedule.ts';
import { exhausted } from './task-journal.ts';

export async function continuation(ctx: TaskContext, h: History): Promise<{ state: Continuation; plan: Schedule }> {
  const {
    host,
    location: { folder },
  } = ctx;
  ensure(
    !exists(join(folder, 'schedule-stopped.json')) &&
      parallelAllowed(host) &&
      host.verification &&
      host.investigator &&
      host.review &&
      h.verification &&
      !h.progress.paused &&
      !exhausted(h.state.budgets) &&
      !h.state.budgets.some(b => b.reserved),
  );
  const policy = checkedPolicy(host.verification);
  const { result } = await reproduce(ctx, host.verification, policy, h.progress, false, h);
  const raw = await record(folder, 'investigation.json');
  const proposal = validateProposal(
    raw.proposal,
    h.scope,
    policy.checks.map(item => item.recipe),
  );
  ensure(proposal && proposal.executionPlan.length > 1 && !containsCredential(JSON.stringify(proposal)));
  const approvedRecord = planRecord(ctx, proposal, digest(result));
  const {
    view: { binding, fixPlan },
    evidenceRef,
    revision,
  } = approvedRecord;
  ensure(digest(raw) === digest(approvedRecord) && digest(await record(folder, 'plan-decision.json')) === digest({ binding, decision: 'approve', revision }));
  const plan = { approved: { binding, fixPlan, evidenceRef }, revision, assignments: proposal.executionPlan, reproduced: result };
  const saved = await record(folder, 'schedule.json');
  ensure(typeof saved.deadline === 'number');
  const budget = scheduleBudget(ctx, plan, saved.deadline);
  ensure(digest(saved) === digest(budget));
  const state = await reconcileSchedule(ctx, h.progress, plan, budget, saved.deadline);
  ensure(await ctx.current());
  return { state, plan };
}
