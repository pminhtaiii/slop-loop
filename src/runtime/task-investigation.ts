/** Store only host-bound plans. The public projection omits the assignment graph. */
import { investigate, type Investigation } from '../agents/investigator/index.ts';
import { validateProposal, type Proposal } from '../agents/investigator/proposal.ts';
import { computeCanonicalSha256 as hash } from '../contracts/foundation/uc03.ts';
import { computeContextDigest } from '../foundation/model.ts';
import { readHistory } from './task-history.ts';
import { readdir } from 'node:fs/promises';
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
import { scheduledRun, scheduleBudget } from './task-schedule.ts';
import { parallelAllowed, type Reconsider, type Continuation } from './task-parallel-host.ts';

export interface Investigator {
  readonly instruction: string;
  propose(files: TaskFiles, evidenceRef: string, reconsider?: Reconsider): Promise<Investigation>;
}
export function liveInvestigator(host: Authority, key: string, send: typeof fetch, split = false): Investigator {
  const { scope } = host;
  return {
    instruction: scope.instruction,
    async propose(files, evidenceRef, reconsider) {
      const selected = admittedFiles(scope, files);
      const revision = hash({ tree: scope.tree, files: selected });
      const base = diagnostic(host, revision, evidenceRef);
      const { state } = base;
      const evidence = Object.entries(selected).map(([path, boundedExcerpt]) => ({ path, revisionDigest: revision, boundedExcerpt, resultCount: 1, truncated: false }));
      const admission = admitProvider(host, base, 'investigator', digest([host.id.taskId, 'investigator', ...(reconsider ? [evidenceRef] : [])]), computeContextDigest(state, evidence));
      if (!admission) return { reason: 'investigator-unavailable' };
      const result = await investigate(
        provider(host, key, send, undefined, false, undefined, split, reconsider),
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
  continuation?: Continuation,
): { proposal: Proposal; evidenceRef: string; revision: string; view: { status: 'plan-approval'; taskId: string; binding: string; fixPlan: Proposal['fixPlan']; failed: string; checks: string[] } } {
  const { taskId, owner } = ctx.location;
  const { tree, binding: capture } = ctx.setup.intent;
  const { investigator, verification } = ctx.host;
  ensure(verification && investigator);
  const policy = checkedPolicy(verification);
  const checks = policy.checks.map(item => item.selection);
  const binding = digest([taskId, owner, tree, capture, policy, evidenceRef, investigator.instruction, proposal.fixPlan, ...(continuation ? [continuation] : [])]);
  const revision = digest([binding, capture, continuation?.prior ?? null, proposal.executionPlan]);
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
  if (!investigator || !host.released || !verification) return;
  const initialDecision = await readRegular(location.folder, 'plan-decision.json');
  const round = (await readdir(location.folder)).filter(name => name.startsWith('material-')).length;
  if (round > 3 || Boolean(initialDecision) !== Boolean(round)) return;
  const decisionFile = round ? 'plan-decision-' + round + '.json' : 'plan-decision.json';
  if (round && (!parallelAllowed(host) || (await readRegular(location.folder, decisionFile)))) return;
  const bytes = await readRegular(location.folder, 'investigation.json');
  if (!bytes) return;
  const history = await readHistory(ctx);
  if ((!round && (history.event !== 'admitted' || history.progress.sequence !== 1)) || history.progress.paused || !history.verification) return;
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
  let record = planRecord(ctx, proposal, digest(result));
  if (JSON.stringify(record) !== bytes.toString()) return;
  let continuation: Continuation | undefined;
  for (let number = 1; number <= round; number++) {
    const previous = number === 1 ? initialDecision : await readRegular(location.folder, 'plan-decision-' + (number - 1) + '.json');
    if (previous?.toString() !== JSON.stringify({ binding: record.view.binding, decision: 'approve', revision: record.revision })) return;
    const saved = await readRegular(location.folder, 'material-' + number + '.json');
    if (!saved) return;
    const value: unknown = JSON.parse(saved.toString());
    if (!isObj(value) || !isObj(value.claim) || digest(value.claim) !== value.receipt) return;
    const { taskId, capture, proposal: rawProposal, evidenceRef, continuation: resume } = value.claim;
    if (taskId !== location.taskId || capture !== ctx.setup.intent.binding || typeof evidenceRef !== 'string' || !isObj(resume) || resume.round !== number) return;
    const { calls, prior, checkpoint, deadline } = resume;
    if (
      typeof calls !== 'number' ||
      !Number.isSafeInteger(calls) ||
      calls <= (continuation?.calls ?? 0) ||
      typeof prior !== 'string' ||
      typeof checkpoint !== 'string' ||
      typeof deadline !== 'number' ||
      !Number.isSafeInteger(deadline)
    )
      return;
    if (continuation && deadline !== continuation.deadline) return;
    if (number === round && checkpoint !== digest([history.progress.sequence, history.progress.commit, history.progress.tree])) return;
    const source = await readRegular(location.folder, 'reconsider-' + calls + '.json');
    if (!source) return;
    const request: unknown = JSON.parse(source.toString());
    if (
      !isObj(request) ||
      request.prior !== prior ||
      request.deadline !== deadline ||
      request.calls !== calls ||
      request.checkpoint !== checkpoint ||
      request.evidenceRef !== evidenceRef ||
      evidenceRef !== digest([record.evidenceRef, prior, checkpoint, request.request])
    )
      return;
    const next = validateProposal(
      rawProposal,
      history.scope,
      policy.checks.map(item => item.recipe),
    );
    if (!next || containsCredential(JSON.stringify(next)) || digest(next.fixPlan.scopedChanges) !== digest(history.scope)) return;
    continuation = { prior, checkpoint, calls, deadline, round: number };
    record = planRecord(ctx, next, evidenceRef, continuation);
  }
  return { record, progress: history.progress, reproduced: result, decisionFile, continuation };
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
  const approved = { fixPlan: record.view.fixPlan, binding, evidenceRef: record.evidenceRef };
  const schedule = {
    approved,
    assignments: record.proposal.executionPlan,
    revision: record.revision,
    reproduced: current.reproduced,
    ...(current.continuation ? { continuation: current.continuation } : {}),
  };
  // Persist the budget first. Until the exact approval exists, this grants no execution authority.
  let prepared: ReturnType<typeof scheduleBudget> | undefined;
  if (decision === 'approve' && schedule.assignments.length > 1 && !current.continuation) {
    const bytes = await readRegular(location.folder, 'schedule.json');
    if (bytes) {
      const saved: unknown = JSON.parse(bytes.toString());
      ensure(isObj(saved) && typeof saved.deadline === 'number');
      prepared = scheduleBudget(ctx, schedule, saved.deadline);
      ensure(bytes.toString() === JSON.stringify(prepared));
    } else {
      prepared = scheduleBudget(ctx, schedule);
      await publishRecord(location.folder, 'schedule.json', JSON.stringify(prepared));
    }
  }
  await publishRecord(location.folder, current.decisionFile, JSON.stringify({ binding, decision, revision: record.revision }));
  if (decision !== 'approve') return { status: 'held' as const, reason: 'awaiting-direction' };
  const run = await host.admit(location.taskId, ctx.project.id, approved);
  ensure(run && digest(run.scope) === digest(record.view.fixPlan.scopedChanges) && run.authorize('resume', {}) && (await ctx.current()));
  const assignment = record.proposal.executionPlan[0];
  ensure(assignment);
  if (record.proposal.executionPlan.length > 1 || current.continuation)
    return {
      run: scheduledRun(ctx, progress, run, schedule, undefined, prepared),
      progress,
    };
  return { run: host.assignment?.permitted() === true ? assignedRun(ctx, progress, run, assignment, record.revision) : run, progress };
}
