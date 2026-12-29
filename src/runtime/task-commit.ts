import { lineage, resolvedBlockers } from './task-review-continuity.ts';
import { confirmReview } from './task-review-journal.ts';
import { changes, savedCorrection, type Corrected } from './task-review-repair.ts';
import { squashEvidence } from './task-review-squash.ts';
import { ready } from './task-review-results.ts';
/** Only the task feature ref receives a verified commit. Reconcile an exact operation, never replay missing writes. */
import { assess, reviewBinding, type Checks } from './task-review.ts';
import type { Assessment, RoleReport } from './task-review-host.ts';
import { verifyChecks } from './task-attempts.ts';
import { directRef } from './task-refs.ts';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { digest, ensure, directoryId } from './task-state.ts';
import { readGit, readRegular } from './project-source.ts';
import { baseline, writeObjects } from './task-git.ts';
import { admitRepository } from './task-admission.ts';
import { readHistory, type History } from './task-history.ts';
import type { TaskContext } from './task-save.ts';
import type { Inputs, VerificationHost } from './task-verify-host.ts';
import { inputsFor, checkedPolicy } from './task-evidence.ts';
import { describe } from './task-risk.ts';
import { publishRecord } from './task-durable.ts';
import { readDecision, recordDecision, interruptedDecision } from './task-decision.ts';
import { isObj } from './workspace-ui-repair-request.ts';

export interface Report {
  readonly passed: number;
  readonly failed: number;
  readonly unrelated: readonly string[];
}
export interface Review extends Report {
  readonly assessment?: Assessment;
  readonly equivalence?: Awaited<ReturnType<typeof squashEvidence>>;
  readonly binding: string;
  readonly message: string;
  readonly changes: readonly { path: string; kind: string }[];
  readonly ordinary: boolean;
}
interface Proposal {
  readonly review: Review;
  readonly details: Checks;
}
const exists = (folder: string, file: string) => !!lstatSync(join(folder, file), { throwIfNoEntry: false });

async function read(folder: string, file: string) {
  const bytes = await readRegular(folder, file, 32 * 1024 * 1024);
  ensure(bytes);
  const value: unknown = JSON.parse(bytes.toString());
  ensure(isObj(value) && JSON.stringify(value) === bytes.toString());
  return value;
}

function proposal(ctx: TaskContext, history: History, host: VerificationHost, inputs: Inputs, details: Proposal['details'], report: Report, assessment?: Assessment): Proposal {
  const { changes, ordinary } = describe(ctx, host, inputs);
  ensure(history.event === 'verification' && !history.progress.paused && digest(checkedPolicy(host)) === digest(details.policy));
  const binding = digest([inputs, history.operationId, history.progress.sequence, history.progress.commit, details, report, changes, ordinary, ...(assessment ? [assessment] : [])]);
  const message = 'Studio verified repair ' + binding;
  return { review: { ...report, changes, ordinary, binding, message, ...(assessment ? { assessment } : {}) }, details };
}

export function proposalFile(ctx: TaskContext, history: History): string {
  const later = 'review-' + history.progress.sequence + '.proposal.json';
  return history.verifications.length > 1 && (exists(ctx.location.folder, later) || exists(ctx.location.folder, 'repair-round-1.json')) ? later : 'review.json';
}
async function stored(ctx: TaskContext, history: History, host: VerificationHost, inputs: Inputs) {
  const value = await read(ctx.location.folder, proposalFile(ctx, history));
  const { review, details } = value;
  ensure(isObj(review) && isObj(details) && Array.isArray(details.evidence) && details.evidence.length > 1);
  const { passed, failed, unrelated } = review;
  ensure(typeof passed === 'number' && typeof failed === 'number' && Array.isArray(unrelated) && unrelated.every(v => typeof v === 'string'));
  // Only the owner can create these private records. Rebuild the exact proposal against live inputs before consuming it.
  const comparisons = details.comparisons;
  ensure(comparisons === undefined || (Array.isArray(comparisons) && comparisons.every(name => typeof name === 'string')));
  const checked = { evidence: details.evidence, policy: checkedPolicy(host), ...(comparisons ? { comparisons } : {}) };
  const assessment = review.assessment;
  // Preserve an already-issued legacy proposal across rollout. Never downgrade a reviewed task.
  if (assessment === undefined) {
    ensure(!exists(ctx.location.folder, 'review-' + history.progress.sequence + '.start.json') && !exists(ctx.location.folder, 'checked-' + history.operationId + '.json'));
  }
  const bound = assessment !== undefined ? reviewBinding(ctx, history, checked) : undefined;
  let priorReports: RoleReport[][] = [];
  if (bound) {
    ensure(isObj(assessment) && typeof assessment.binding === 'string' && assessment.binding === bound.binding && Array.isArray(assessment.reports));
    priorReports = (await lineage(ctx, history, bound.policy)).reports;
    await confirmReview(ctx.location.folder, history.progress.sequence, assessment.binding, assessment.reports);
  }
  const current = proposal(ctx, history, host, inputs, checked, { passed, failed, unrelated }, assessment as Assessment | undefined);
  ensure(digest(current) === digest(value));
  await verifyChecks(ctx.location.folder, details.evidence);
  return { ...current, goal: bound?.policy.task.goal, priorReports };
}
/** Inspect a pending proposal without reconciling a commit, recording a decision or retiring work. */
export async function pendingApproval(ctx: TaskContext, history: History): Promise<{ status: 'approval'; passed: number; failed: number } | undefined> {
  const { folder } = ctx.location;
  const host = ctx.host.verification;
  if (!ctx.host.released || !host?.released || history.event !== 'verification' || !exists(folder, proposalFile(ctx, history))) return;
  if (['decision.claim', 'decision.json', 'verified.intent.json', 'verified.json'].some(file => exists(folder, file))) return;
  const { review } = await stored(ctx, history, host, inputsFor(ctx, history.progress, history.state));
  if (!ready(review.assessment) || (review.assessment && ctx.host.review?.proposedSquash)) return;
  if (!review.ordinary) return { status: 'approval', passed: review.passed, failed: review.failed };
  return;
}

function planned(ctx: TaskContext, history: History, review: Review) {
  const { taskId } = ctx.location;
  const plan = baseline(history.progress.input, review.binding, ctx.setup.intent.commit, true);
  const intent = {
    taskId,
    workspaceId: ctx.setup.intent.workspaceId,
    operationId: review.binding,
    tree: plan.treeId,
    parent: ctx.setup.intent.commit,
    ref: 'refs/studio/' + taskId + '/feature',
    expected: '0'.repeat(plan.commit.length),
    commit: plan.commit,
  };
  return { plan, intent };
}

async function checkFeature(ctx: TaskContext, ref: string, commit?: string) {
  const common = await admitRepository(ctx.project);
  const directory = 'refs/studio/' + ctx.location.taskId;
  for (const parent of [directory, 'logs/' + directory]) {
    if (exists(common, parent)) await directoryId(join(common, parent));
  }
  const log = 'logs/' + ref;
  if (exists(common, log)) ensure(commit && (await readRegular(common, log, 4 * 1024 * 1024)));
  ensure((await directRef(common, ref)) === commit);
}
async function decision(ctx: TaskContext, review: Review) {
  const { folder, owner } = ctx.location;
  const value = await readDecision(folder, owner);
  if (!value) return;
  ensure(!review.ordinary && value.binding === review.binding);
  return value.decision;
}

async function reconcile(ctx: TaskContext, history: History, review: Review) {
  const { folder } = ctx.location;
  const { plan, intent } = planned(ctx, history, review);
  ensure(ready(review.assessment));
  ensure(review.ordinary || (await decision(ctx, review)) === 'approve');
  ensure(digest(await read(folder, 'verified.intent.json')) === digest(intent));
  await checkFeature(ctx, intent.ref, intent.commit);
  const bytes = await readGit(ctx.project.root, ['cat-file', 'commit', intent.commit]);
  ensure(plan.objects.get(intent.commit)?.data.equals(bytes));
  const receipt = { ...intent, review, receipt: digest([intent, review]) };
  if (exists(folder, 'verified.json')) ensure(digest(await read(folder, 'verified.json')) === digest(receipt));
  else {
    ensure(ctx.host.released === true && ctx.host.verification?.released === true && (await ctx.current()));
    await publishRecord(folder, 'verified.json', JSON.stringify(receipt));
  }
  return receipt;
}

/** Under withTaskLock, resolve a committed candidate for retirement. Requires current matching evidence, never creates a commit. */
export async function readVerified(ctx: TaskContext): Promise<Awaited<ReturnType<typeof reconcile>>> {
  const host = ctx.host.verification;
  ensure(host);
  const history = await readHistory(ctx);
  const inputs = inputsFor(ctx, history.progress, history.state);
  const { review } = await stored(ctx, history, host, inputs);
  return reconcile(ctx, history, review);
}

/** Only a complete private verification can authorize an independent local delivery proposal. */
export async function deliveryEvidence(ctx: TaskContext): Promise<{
  resolved: ReturnType<typeof resolvedBlockers>;
  history: History;
  inputs: Inputs;
  details: Checks;
  verified: Awaited<ReturnType<typeof reconcile>>;
  current(): boolean;
}> {
  const host = ctx.host.verification;
  ensure(host && ctx.host.review && ctx.setup.intent.start && exists(ctx.location.folder, 'verified.json'));
  const history = await readHistory(ctx);
  const inputs = inputsFor(ctx, history.progress, history.state);
  const { review, details, priorReports } = await stored(ctx, history, host, inputs);
  const assessment = review.assessment;
  ensure(assessment && ready(assessment) && !ctx.host.review.proposedSquash);
  const current = () =>
    ctx.host.released &&
    host.released &&
    digest(checkedPolicy(host)) === digest(details.policy) &&
    reviewBinding(ctx, history, details).binding === assessment.binding &&
    host.permitted(structuredClone(inputs), 'commit', review.binding) === true &&
    details.policy.checks.every(recipe => {
      const permitted = (phase: 'candidate' | 'compare') => host.permitted(structuredClone(inputs), phase, digest([inputs, history.progress.commit, details.policy, phase, recipe])) === true;
      return permitted('candidate') && (!details.comparisons?.includes(recipe.recipe) || permitted('compare'));
    });
  ensure(current());
  const verified = await reconcile(ctx, history, review);
  return { history, inputs, details, verified, current, resolved: resolvedBlockers([...priorReports, assessment.reports]) };
}

async function commit(ctx: TaskContext, history: History, host: VerificationHost, inputs: Inputs, review: Review) {
  const { folder } = ctx.location;
  const { plan, intent } = planned(ctx, history, review);
  ensure(ready(review.assessment));
  ensure(review.ordinary || (await decision(ctx, review)) === 'approve');
  ensure(!exists(folder, 'verified.json'));
  await checkFeature(ctx, intent.ref);
  ensure((await ctx.current()) && ctx.host.released === true && host.released === true && digest((await readHistory(ctx)).progress) === digest(history.progress));
  ensure((await stored(ctx, history, host, inputs)).review.binding === review.binding && host.permitted(structuredClone(inputs), 'commit', review.binding) === true);
  if (exists(folder, 'verified.intent.json')) ensure(digest(await read(folder, 'verified.intent.json')) === digest(intent));
  else await publishRecord(folder, 'verified.intent.json', JSON.stringify(intent));
  await writeObjects(ctx.project.root, plan);
  await readGit(ctx.project.root, ['update-ref', '--no-deref', intent.ref, intent.commit, intent.expected]);
  await reconcile(ctx, history, review);
  return { ...review, ...(ctx.setup.intent.start ? { localDelivery: true } : {}), status: 'committed' as const };
}

export async function propose(
  ctx: TaskContext,
  host: VerificationHost,
  inputs: Inputs,
  details: Proposal['details'],
  report: Report,
  resume?: string,
): Promise<Review & { status: 'approval' | 'committed' | 'changes' | 'equivalent' | 'held' }> {
  const history = await readHistory(ctx);
  ensure(digest(inputsFor(ctx, history.progress, history.state)) === digest(inputs));
  ensure(resume === undefined || ctx.host.review);
  const assessment = ctx.host.review ? await assess(ctx, history, details, report, resume) : undefined;
  const value = proposal(ctx, history, host, inputs, details, report, assessment);
  ensure(host.released === true && ctx.host.released === true && (await ctx.current()));
  // At most 160,000 ASCII failure IDs and one inline reproduction fit below the reader limit.
  const bytes = JSON.stringify(value);
  ensure(Buffer.byteLength(bytes) <= 32 * 1024 * 1024);
  await publishRecord(ctx.location.folder, proposalFile(ctx, history), bytes);
  if (!ready(assessment)) {
    const result = await changes(ctx, history, value.review);
    ensure(result.status === 'changes');
    return result;
  }
  if (assessment && ctx.host.review?.proposedSquash) return compareProposal(ctx, history, value.review, details, assessment.binding);
  if (!value.review.ordinary) return { ...value.review, status: 'approval' };
  return commit(ctx, history, host, inputs, value.review);
}

async function compareProposal(ctx: TaskContext, history: History, review: Review, details: Checks, binding: string) {
  const equivalence = await squashEvidence(ctx, history, details, binding);
  return equivalence ? { ...review, status: 'equivalent' as const, equivalence } : { ...review, status: 'held' as const };
}

export async function decide(
  ctx: TaskContext,
  history: History,
  requested?: { decision: 'approve' | 'reject' | 'finish' | 'repair'; binding: string },
): Promise<Corrected | { status: 'rejected' } | (Review & { status: 'changes' | 'committed' | 'approval' | 'approved' | 'confirm' | 'rejecting' | 'unfinished' | 'held' | 'equivalent' })> {
  const { folder, owner } = ctx.location,
    host = ctx.host.verification;
  ensure(host && host.released === true && ctx.host.released === true);
  if (history.event !== 'verification' && (!requested || requested.decision === 'repair')) return savedCorrection(ctx, history, requested?.binding);
  const inputs = inputsFor(ctx, history.progress, history.state);
  const { review, goal, details } = await stored(ctx, history, host, inputs);
  if (requested?.decision === 'repair') {
    ensure(!ready(review.assessment) && goal && requested.binding === review.binding);
    const common = await admitRepository(ctx.project);
    return changes(ctx, history, review, {
      binding: requested.binding,
      goal,
      async revalidate() {
        ensure((await directRef(common, 'refs/studio/' + ctx.location.taskId + '/checkpoint')) === history.progress.commit);
        ensure((await stored(ctx, history, host, inputs)).review.binding === review.binding);
      },
    });
  }
  if (!ready(review.assessment)) return changes(ctx, history, review);
  if (review.assessment && ctx.host.review?.proposedSquash) {
    ensure(!requested);
    return compareProposal(ctx, history, review, details, review.assessment.binding);
  }
  const intended = exists(folder, 'verified.intent.json');
  if (intended) {
    const { intent } = planned(ctx, history, review);
    ensure(digest(await read(folder, 'verified.intent.json')) === digest(intent));
    if (await directRef(await admitRepository(ctx.project), intent.ref)) {
      await reconcile(ctx, history, review);
      return { ...review, ...(ctx.setup.intent.start ? { localDelivery: true } : {}), status: 'committed' as const };
    }
  }
  ensure(!exists(folder, 'verified.json'));
  if (review.ordinary) {
    ensure(!exists(folder, 'decision.claim') && !exists(folder, 'decision.json'));
    if (!requested) return { ...review, status: intended ? 'unfinished' : 'held' };
    ensure(intended && requested.decision === 'finish' && requested.binding === review.binding);
    return commit(ctx, history, host, inputs, review);
  }
  const interrupted = intended ? undefined : await interruptedDecision(folder, owner, review.binding);
  const prior = interrupted ? undefined : await decision(ctx, review);
  if (prior === 'reject') return { status: 'rejected' };
  ensure(!intended || prior === 'approve');
  if (!requested) {
    if (prior) return { ...review, status: 'approved' };
    if (interrupted) return { ...review, status: interrupted === 'reject' ? 'rejecting' : 'confirm' };
    return { ...review, status: 'approval' };
  }
  ensure(requested.decision !== 'finish' && requested.binding === review.binding && (await ctx.current()));
  if (prior || interrupted) ensure(requested.decision === (prior ?? interrupted));
  if (!prior) await recordDecision(folder, owner, { decision: requested.decision, binding: requested.binding });
  if (requested.decision === 'reject') return { status: 'rejected' };
  return commit(ctx, history, host, inputs, review);
}
