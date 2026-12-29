/** Store only host-bound plans. The public projection omits the assignment graph. */
import { investigate, type Investigation } from '../agents/investigator/index.ts';
import { validateProposal, type Proposal } from '../agents/investigator/proposal.ts';
import { computeCanonicalSha256 as hash } from '../contracts/foundation/uc03.ts';
import { computeContextDigest } from '../foundation/model.ts';
import { readHistory } from './task-history.ts';
import { isObj } from './workspace-ui-repair-request.ts';
import { readRegular, containsCredential } from './project-source.ts';
import { savedFiles } from './project-snapshot.ts';
import { admitProvider } from './task-live-admission.ts';
import { provider } from './task-live-provider.ts';
import { admittedFiles, type Authority } from './task-live-config.ts';
import { diagnostic } from './task-live-plan.ts';
import type { TaskFiles, TaskRun } from './task-host.ts';
import type { TaskContext, Progress } from './task-save.ts';
import { checkedPolicy } from './task-evidence.ts';
import { reproduce } from './task-gates.ts';
import { publishRecord } from './task-durable.ts';
import { digest, ensure } from './task-state.ts';
import { assignedRun } from './task-assignment.ts';
import { scheduledRun } from './task-schedule.ts';
import { parallelAllowed } from './task-parallel-host.ts';

export interface Investigator {
  readonly instruction: string;
  propose(files: TaskFiles, evidenceRef: string): Promise<Investigation>;
}
export function liveInvestigator(host: Authority, key: string, send: typeof fetch, split = false): Investigator {
  const { scope } = host;
  return {
    instruction: scope.instruction,
    async propose(files, evidenceRef) {
      const selected = admittedFiles(scope, files);
      const revision = hash({ tree: scope.tree, files: selected });
      const base = diagnostic(host, revision, evidenceRef);
      const { state } = base;
      const evidence = Object.entries(selected).map(([path, boundedExcerpt]) => ({ path, revisionDigest: revision, boundedExcerpt, resultCount: 1, truncated: false }));
      const admission = admitProvider(host, base, 'investigator', digest([host.id.taskId, 'investigator']), computeContextDigest(state, evidence));
      if (!admission) return { reason: 'investigator-unavailable' };
      const result = await investigate(
        provider(host, key, send, undefined, false, undefined, split),
        state,
        evidence,
        admission.request,
        admission.context,
        [scope.source],
        ['pytest'],
        containsCredential,
      );
      ensure(host.current());
      return result;
    },
  };
}
export function planRecord(
  ctx: TaskContext,
  proposal: Proposal,
  evidenceRef: string,
): { proposal: Proposal; evidenceRef: string; revision: string; view: { status: 'plan-approval'; taskId: string; binding: string; fixPlan: Proposal['fixPlan']; failed: string; checks: string[] } } {
  const { taskId, owner } = ctx.location;
  const { tree, binding: capture } = ctx.setup.intent;
  const { investigator, verification } = ctx.host;
  ensure(verification && investigator);
  const policy = checkedPolicy(verification);
  const checks = policy.checks.map(item => item.selection);
  const binding = digest([taskId, owner, tree, capture, policy, evidenceRef, investigator.instruction, proposal.fixPlan]);
  const revision = digest([binding, capture, null, proposal.executionPlan]);
  return { proposal, evidenceRef, revision, view: { status: 'plan-approval' as const, taskId, binding, fixPlan: proposal.fixPlan, failed: policy.target, checks } };
}
type PlanView = ReturnType<typeof planRecord>['view'];
interface Hold {
  status: 'held';
  reason: string;
}
export async function proposeInvestigation(ctx: TaskContext, progress: Progress): Promise<PlanView | Hold> {
  const { verification, investigator } = ctx.host;
  ensure(investigator && verification);
  const policy = checkedPolicy(verification);
  const { result } = await reproduce(ctx, verification, policy, progress, true);
  const evidenceRef = digest(result);
  const answer = await investigator.propose(savedFiles(progress.input), evidenceRef);
  if ('reason' in answer) return { status: 'held' as const, reason: answer.reason };
  if (answer.proposal.executionPlan.length !== 1 && !parallelAllowed(ctx.host)) return { status: 'held' as const, reason: 'parallel-unavailable' };
  ensure(await ctx.current());
  const record = planRecord(ctx, answer.proposal, evidenceRef);
  await publishRecord(ctx.location.folder, 'investigation.json', JSON.stringify(record));
  return record.view;
}

async function currentPlan(ctx: TaskContext) {
  const { host, location } = ctx;
  const { investigator, verification } = host;
  if (!investigator || !host.released || !verification || (await readRegular(location.folder, 'plan-decision.json'))) return;
  const bytes = await readRegular(location.folder, 'investigation.json');
  if (!bytes) return;
  const history = await readHistory(ctx);
  if (history.event !== 'admitted' || history.progress.sequence !== 1 || history.progress.paused || !history.verification) return;
  const policy = checkedPolicy(verification);
  const { result } = await reproduce(ctx, verification, policy, history.progress, false, history);
  const raw: unknown = JSON.parse(bytes.toString());
  if (!isObj(raw)) return;
  const proposal = validateProposal(
    raw.proposal,
    history.scope,
    policy.checks.map(item => item.recipe),
  );
  if (!proposal || (proposal.executionPlan.length !== 1 && !parallelAllowed(host)) || containsCredential(JSON.stringify(proposal))) return;
  const record = planRecord(ctx, proposal, digest(result));
  if (JSON.stringify(record) !== bytes.toString()) return;
  return { record, progress: history.progress, reproduced: result };
}
/** Rebuild the developer view from a verified admission. Never redispatch on read. */
export async function pendingPlan(ctx: TaskContext): Promise<PlanView | undefined> {
  return (await currentPlan(ctx))?.record.view;
}
/** Under the task lock, consume a decision once before exposing patch authority. */
export async function decidePlan(ctx: TaskContext, instruction: string, binding: string, decision: 'approve' | 'reject' | 'clarify'): Promise<Hold | { run: TaskRun; progress: Progress }> {
  const { host, location } = ctx;
  const current = await currentPlan(ctx);
  if (!current || current.record.view.binding !== binding || host.investigator?.instruction !== instruction) return { status: 'held' as const, reason: 'stale-plan' };
  const { record, progress } = current;
  await publishRecord(location.folder, 'plan-decision.json', JSON.stringify({ binding, decision, revision: record.revision }));
  if (decision !== 'approve') return { status: 'held' as const, reason: 'awaiting-direction' };
  const approved = { fixPlan: record.view.fixPlan, binding, evidenceRef: record.evidenceRef };
  const run = await host.admit(location.taskId, ctx.project.id, approved);
  ensure(run && digest(run.scope) === digest(record.view.fixPlan.scopedChanges) && run.authorize('resume', {}) && (await ctx.current()));
  const assignment = record.proposal.executionPlan[0];
  ensure(assignment);
  if (record.proposal.executionPlan.length > 1)
    return { run: scheduledRun(ctx, progress, run, { approved, assignments: record.proposal.executionPlan, revision: record.revision, reproduced: current.reproduced }), progress };
  return { run: host.assignment?.permitted() === true ? assignedRun(ctx, progress, run, assignment, record.revision) : run, progress };
}
