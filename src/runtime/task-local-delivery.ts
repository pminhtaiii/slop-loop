/** Propose, approve and reconcile one local revision under the task's exclusive lock. */
import { readGit, readRegular } from './project-source.ts';
import { snapshot } from './project-snapshot.ts';
import { deliveryEvidence } from './task-commit.ts';
import { writeObjects } from './task-git.ts';
import { reconstruct } from './task-delivery-tree.ts';
import { target } from './task-delivery-ref.ts';
import { publishRecord } from './task-durable.ts';
import { digest, ensure, localPolicy } from './task-state.ts';
import type { TaskContext } from './task-save.ts';
import { exhausted } from './task-journal.ts';
import type { ProjectOptions } from './project-library.ts';
import { isObj } from './workspace-ui-repair-request.ts';
import { decisionName, receiptName, maxIntent, acknowledgment } from './task-delivery-receipt.ts';

interface Choice {
  readonly decision: 'approve' | 'reject';
  readonly binding: string;
}

async function divergence(ctx: TaskContext, previous?: string): Promise<boolean> {
  if (previous !== undefined) {
    // Reconstruct the approved disclosure. The entire intent is compared before reconciliation.
    const value: unknown = JSON.parse(previous);
    ensure(isObj(value) && isObj(value.offer) && typeof value.offer.diverged === 'boolean');
    return value.offer.diverged;
  }
  const observed = await ctx.current();
  ensure(observed);
  const capture = await snapshot(observed, false, 'survey').catch(() => undefined);
  return !capture || digest(capture.input) !== ctx.setup.intent.start?.checkout;
}

async function proposal(ctx: TaskContext, previous?: string) {
  const { location, project, setup } = ctx;
  const { input, start } = setup.intent;
  ensure(start);
  const evidence = await deliveryEvidence(ctx);
  const { verified, history, details, current } = evidence;
  ensure(!exhausted(history.state.budgets));
  const { plan, inherited, diff } = await reconstruct(ctx, evidence);
  const { review } = verified;
  const value = {
    taskId: location.taskId,
    projectId: project.id,
    source: start.source,
    ...(start.sourceBranch ? { sourceBranch: start.sourceBranch } : {}),
    diverged: await divergence(ctx, previous),
    ...(start.previous ? { previous: start.previous } : {}),
    branch: start.branch,
    parent: input.head,
    tree: plan.treeId,
    commit: plan.commit,
    message: review.message,
    capture: setup.intent.tree,
    verified: verified.commit,
    reviewed: history.progress.commit,
    changes: review.changes,
    inherited,
    diff,
    checks: details.policy.checks,
    passed: review.passed,
    failed: review.failed,
    unrelated: review.unrelated,
    assessment: review.assessment,
    corrections: history.verifications.length - 1,
    ...(evidence.resolved.length ? { resolved: evidence.resolved } : {}),
  };
  const binding = digest([location.owner, setup.intent.binding, verified.receipt, value]);
  return { plan, offer: { ...value, binding }, current, verified };
}
export type Offer = Awaited<ReturnType<typeof proposal>>['offer'];
type Result = ({ status: 'delivered' | 'delivery-approval' } & Offer) | { status: 'rejected' };

/** Under the task lock, require bound host authority or a fresh approval matching the disclosed checkout state.
 * Rejection persists. An interrupted approval may acknowledge the exact final effect only,
 * never repeat the branch update or reinterpret a subsequent developer edit. */
export async function deliver(ctx: TaskContext, options: ProjectOptions, choice?: Choice): Promise<Result> {
  const { project, location } = ctx;
  const { folder } = location;
  const policy = options.localDelivery;
  const previous = (await readRegular(folder, decisionName, maxIntent))?.toString();
  const { plan, offer, current, verified } = await proposal(ctx, previous);
  const automatic = ctx.setup.intent.start?.authority === localPolicy && verified.review.ordinary;
  const allowed = () => ensure(options.taskSetup !== false && options.localDelivery === policy && policy?.permitted() === true && (!automatic || policy.automatic === true) && current());
  allowed();
  ensure(!choice || (!automatic && choice.binding === offer.binding));
  const intent = (decision: Choice['decision'] | typeof localPolicy) => JSON.stringify({ owner: location.owner, identity: project.identity, decision, offer });
  const authority = automatic ? localPolicy : 'approve';
  const authorized = intent(authority);
  ensure(Buffer.byteLength(authorized) <= maxIntent);

  const receipt = acknowledgment(offer, authorized, authority);
  const saved = (await readRegular(folder, receiptName))?.toString();
  if (previous === intent('reject')) {
    ensure(!saved);
    return { status: 'rejected' };
  }
  if (previous) {
    // An interrupted ref operation is never replayed. Only its exact final effect can be acknowledged.
    ensure(previous === authorized && (!saved || saved === receipt));
  } else {
    ensure(!saved);
    await target(ctx, offer.parent);
    allowed();
    if (!automatic && !choice) return { ...offer, status: 'delivery-approval' };
    await publishRecord(folder, decisionName, intent(choice?.decision ?? authority));
    if (choice?.decision === 'reject') return { status: 'rejected' };
    allowed();
    await writeObjects(project.root, plan);
    policy?.checkpoint?.('before-ref');
    ensure((await readRegular(folder, decisionName, maxIntent))?.toString() === authorized);
    ensure((await readRegular(folder, 'verified.json', 32 * 1024 * 1024))?.toString() === JSON.stringify(verified));
    await target(ctx, offer.parent, plan);
    allowed();
    await readGit(project.root, ['update-ref', '--no-deref', offer.branch, offer.commit, offer.parent]);
    policy?.checkpoint?.('after-ref');
  }
  await target(ctx, offer.commit, plan);
  allowed();
  if (!saved) {
    await publishRecord(folder, receiptName, receipt);
    policy?.checkpoint?.('before-ack');
  }
  return { ...offer, status: 'delivered' };
}
