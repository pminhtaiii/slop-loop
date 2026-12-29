/** Reinvestigate only on a settled coder request. A model can withhold a patch,
 * never choose a new lease, a budget or a material approval. */
import { validateProposal, type Assignment } from '../agents/investigator/proposal.ts';
import type { TaskContext, Progress } from './task-save.ts';
import type { TaskEvents } from './task-host.ts';
import { readHistory } from './task-history.ts';
import { savedFiles } from './project-snapshot.ts';
import { containsCredential } from './project-source.ts';
import { digest, ensure } from './task-state.ts';
import { publishRecord } from './task-durable.ts';
import { parallelAllowed, type Schedule } from './task-parallel-host.ts';
import { checkedPolicy } from './task-evidence.ts';

export class PlanPause extends Error {
  constructor(reason: 'material' | 'repair-exhausted' | 'invalid-revision' | 'replan-exhausted') {
    super(reason);
    this.name = 'PlanPause';
  }
}

export async function reconsider(ctx: TaskContext, tip: Progress, plan: Schedule, assignment: Assignment, requires: string | null, calls: number, deadline: number): Promise<Schedule> {
  const { host, location, setup } = ctx;
  const { investigator, verification } = host;
  ensure(investigator && verification && parallelAllowed(host) && Date.now() < deadline && (await ctx.current()));
  if (requires !== null && (!plan.assignments.some(item => item.id === requires) || requires === assignment.id || assignment.predecessors.includes(requires))) throw new PlanPause('invalid-revision');
  const request = { id: assignment.id, requires, current: { fixPlan: plan.approved.fixPlan, executionPlan: plan.assignments } };
  const checkpoint = digest([tip.sequence, tip.commit, tip.tree]);
  const evidenceRef = digest([plan.approved.evidenceRef, plan.revision, checkpoint, request]);
  await publishRecord(location.folder, 'reconsider-' + calls + '.json', JSON.stringify({ evidenceRef, checkpoint, request, prior: plan.revision, calls, deadline }));
  const answer = await investigator.propose(savedFiles(tip.input), evidenceRef, structuredClone(request));
  const history = await readHistory(ctx);
  ensure(history.progress.commit === tip.commit && history.progress.sequence === tip.sequence && parallelAllowed(host) && Date.now() < deadline);
  const proposal =
    'proposal' in answer &&
    validateProposal(
      answer.proposal,
      history.scope,
      checkedPolicy(verification).checks.map(c => c.recipe),
    );
  if (!proposal || containsCredential(JSON.stringify(proposal)) || digest(proposal.fixPlan.scopedChanges) !== digest(history.scope)) throw new PlanPause('invalid-revision');
  if (digest(proposal.fixPlan) !== digest(plan.approved.fixPlan)) {
    const round = (plan.continuation?.round ?? 0) + 1;
    if (round > 3) throw new PlanPause('replan-exhausted');
    const continuation = { prior: plan.revision, checkpoint, calls, deadline, round };
    const claim = { taskId: location.taskId, capture: setup.intent.binding, proposal, continuation, evidenceRef };
    await publishRecord(location.folder, 'material-' + round + '.json', JSON.stringify({ claim, receipt: digest(claim) }));
    throw new PlanPause('material');
  }
  const assignments = proposal.executionPlan;
  const revised = assignments.find(item => item.id === assignment.id);
  if (!revised || !requires || !revised.predecessors.includes(requires) || assignments.length !== plan.assignments.length) throw new PlanPause('invalid-revision');
  for (const old of plan.assignments) {
    const item = assignments.find(peer => peer.id === old.id);
    if (
      !item ||
      item.objective !== old.objective ||
      digest(item.paths) !== digest(old.paths) ||
      digest(item.checks) !== digest(old.checks) ||
      !old.predecessors.every(id => item.predecessors.includes(id))
    )
      throw new PlanPause('invalid-revision');
  }
  const revision = digest([plan.approved.binding, setup.intent.binding, plan.revision, assignments]);
  await publishRecord(location.folder, 'execution-' + calls + '.json', JSON.stringify({ revision, prior: plan.revision, evidenceRef, assignments }));
  return { ...plan, assignments, revision };
}

/** Rewind by recording the exact verified bytes as a new private checkpoint.
 * The previous commits and submissions remain available for inspection. */
export async function rebuild(ctx: TaskContext, events: TaskEvents, tip: Progress, target: Pick<Progress, 'input' | 'tree'>, scope: readonly string[]): Promise<Progress> {
  if (tip.tree === target.tree) return tip;
  const before = savedFiles(tip.input),
    after = savedFiles(target.input);
  const delta = Object.fromEntries(scope.filter(path => before[path] !== after[path]).map(path => [path, after[path] ?? null]));
  await events.batch(delta);
  const { progress } = await readHistory(ctx);
  ensure(!progress.paused && progress.sequence === tip.sequence + 1 && progress.tree === target.tree);
  return progress;
}
