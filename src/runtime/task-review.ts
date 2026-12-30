import { exists } from './task-cleanup.ts';
import { join } from 'node:path';
import { changedFiles } from './task-files.ts';
/** Run the two read-only reviews on checked task trees, under the task writer fence. */
import { lineage, sessionFor } from './task-review-continuity.ts';
import { reviewProgress, reviewerProgress, savedReview, startReview } from './task-review-journal.ts';
import type { Report } from './task-commit.ts';
import { reportFor } from './task-review-results.ts';
import { admitRepository } from './task-admission.ts';
import { directRef } from './task-refs.ts';
import { computeCanonicalSha256 as hash, validateProviderUsage, validateBugTask, validateProviderAdmissionV02 } from '../contracts/foundation/uc03.ts';
import { createRuntimeReviewer, reviewerContextDigest } from '../foundation/reviewer.ts';
import { validateReviewDiff, validateReviewProfile } from '../uc06/validation.ts';
import { verifyChecks } from './task-attempts.ts';
import { readHistory, type History } from './task-history.ts';
import type { TaskContext } from './task-save.ts';
import type { CheckPolicy } from './task-verify-host.ts';
import type { Evidence } from './task-evidence.ts';
import { checkedPolicy, inputsFor } from './task-evidence.ts';
import { readGit } from './project-source.ts';
import { savedFiles } from './project-snapshot.ts';
import { digest, ensure } from './task-state.ts';
import type { Assessment, ReviewCandidate, ReviewPolicy, RoleReport } from './task-review-host.ts';
import { prepare } from './task-review-reads.ts';

export interface Checks {
  readonly comparisons?: readonly string[];
  readonly policy: CheckPolicy;
  readonly evidence: readonly (Evidence | string)[];
}

export function reviewBinding(ctx: TaskContext, history: History, details: Checks): { candidate: ReviewCandidate; policy: ReviewPolicy; binding: string } {
  const host = ctx.host.review;
  ensure(host && history.event === 'verification' && !history.progress.paused);
  const [baseline, ...records] = details.evidence;
  ensure(baseline && typeof baseline !== 'string' && baseline.phase === 'reproduce' && records.every(r => typeof r === 'string'));
  const comparisons: { recipe: string; receipt: string }[] = [];
  let index = 0;
  const receipts = details.policy.checks.map(({ recipe, mandatory }) => {
    const candidate = records[index++];
    ensure(candidate);
    if (details.comparisons?.[comparisons.length] === recipe) {
      const receipt = records[index++];
      ensure(receipt && !mandatory && details.policy.allowUnrelated);
      comparisons.push({ recipe, receipt });
    }
    return candidate;
  });
  ensure(index === records.length && comparisons.length === (details.comparisons?.length ?? 0));
  const { intent } = ctx.setup;
  const candidate: ReviewCandidate = {
    taskId: ctx.location.taskId,
    owner: ctx.location.owner,
    projectId: ctx.project.id,
    binding: intent.binding,
    tree: intent.tree,
    baseRevisionDigest: hash(intent.tree),
    checkedTree: history.progress.tree,
    revision: history.progress.commit,
    sequence: history.progress.sequence,
    operationId: history.operationId,
    scope: history.scope,
    checks: details.policy,
    receipts,
    ...(comparisons.length ? { comparisons } : {}),
    baseline: digest(baseline),
  };
  const policy = structuredClone(host.policy(structuredClone(candidate)));
  ensure(policy && host.permitted(structuredClone(candidate), structuredClone(policy)) === true);
  ensure((policy.squash !== undefined) === (typeof host.proposedSquash === 'function'));
  const { task, profile, readMs } = policy;
  ensure(
    validateBugTask(task).ok &&
      task.taskId === candidate.taskId &&
      task.repositoryId === candidate.projectId &&
      task.initialRevisionDigest === candidate.baseRevisionDigest &&
      task.requiredChecks.length === receipts.length,
  );
  ensure(validateReviewProfile(profile).ok && Number.isSafeInteger(readMs) && readMs > 0 && readMs <= 60000);
  return { candidate, policy, binding: digest([candidate, policy]) };
}

export async function assess(ctx: TaskContext, history: History, details: Checks, report: Report, resume?: string): Promise<Assessment> {
  const host = ctx.host.review;
  ensure(host);
  const { candidate, policy, binding } = reviewBinding(ctx, history, details);
  const { profile, task } = policy;
  const common = await admitRepository(ctx.project);
  async function current() {
    ensure(ctx.host.released && ctx.host.verification?.released && digest(checkedPolicy(ctx.host.verification)) === digest(details.policy));
    await verifyChecks(ctx.location.folder, details.evidence);
    ensure((await directRef(common, 'refs/studio/' + candidate.taskId + '/checkpoint')) === candidate.revision);
    ensure((await ctx.current()) && reviewBinding(ctx, history, details).binding === binding);
  }
  await current();
  const chain = await lineage(ctx, history, policy);
  const deadline = Date.now() + policy.readMs;
  const changes = async (from: string) =>
    (
      await readGit(
        ctx.project.root,
        ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-color', '--unified=0', '--src-prefix=a/', '--dst-prefix=b/', from, candidate.checkedTree, '--'],
        undefined,
        undefined,
        { deadline, maxBytes: profile.maxDiffBytes },
      )
    ).toString();
  const fullDiff = await changes(candidate.tree);
  const parsed = validateReviewDiff(fullDiff, profile.maxDiffBytes);
  const delta = inputsFor(ctx, history.progress, history.state).delta;
  ensure(Date.now() <= deadline && parsed.ok && digest(Object.keys(parsed.value).sort()) === digest(Object.keys(delta).sort()));
  const priorPoint = history.verifications.at(-2);
  const diff = priorPoint ? await changes(priorPoint.tree) : fullDiff;
  ensure(Date.now() <= deadline && validateReviewDiff(diff, profile.maxDiffBytes).ok);
  const files = savedFiles(history.progress.input);
  const roles = (['standards', 'spec'] as const).map(role => {
    const prior = chain.previous.get(role);
    const prepared = prepare(candidate, policy, role, files, diff, deadline, prior);
    const { context, evidence } = prepared;
    const revision = context.binding.headRevisionDigest;
    const contextDigest = reviewerContextDigest(task, diff, evidence, revision, { runId: policy.runId, expectedTaskStateVersion: policy.authority.taskStateVersion }, context);
    ensure(contextDigest);
    return { role, prepared, revision, contextDigest };
  });
  const reports: RoleReport[] = [];

  const { folder } = ctx.location;
  const { sequence } = candidate;
  const start = { candidate, binding, contexts: roles.map(r => r.contextDigest), details, report };
  if (resume === undefined) await startReview(folder, sequence, start);
  else ensure(digest(await savedReview(folder, sequence)) === digest(start));
  const { requests, results, reserved, revision: savedRevision } = await reviewProgress(folder, sequence, start, resume === undefined ? undefined : host);
  ensure(resume === undefined ? results.length === 0 : savedRevision === resume);
  for (const request of chain.requests) {
    ensure(!requests.has(request));
    requests.add(request);
  }
  const previousUsage = [...chain.usage, ...results.map(r => r.usage)];
  for (const item of results) reports.push(item.report);
  const pending = roles.filter(item => !reports.some(r => r.role === item.role));
  if (host.firstRole === 'spec') pending.reverse();
  const sessions = pending.map(item =>
    sessionFor(
      host,
      candidate,
      item.role,
      chain.previous.get(item.role),
      fullDiff,
      new Set(item.prepared.context.evidence.filter(r => r.evidenceRef !== 'previous' && r.evidenceRef !== 'criteria').map(r => r.evidenceRef)),
    ),
  );
  for (const [index, { role, prepared, revision, contextDigest }] of pending.entries()) {
    const session = sessions[index];
    ensure(session && session.current());
    await current();

    const progress = reviewerProgress(folder, sequence, start, role);
    const input = { candidate: structuredClone(candidate), role, contextDigest, operation: progress.operation, previousUsage: structuredClone(previousUsage) };
    const prior = reserved.get(role);
    if (!prior) await progress.begin();
    try {
      await current();
      ensure(session.current());
    } catch (error) {
      // No admission effect is possible yet. After admission starts, a thrown error is uncertain.
      if (!prior) await progress.declined();
      throw error;
    }
    const grant = await host.admit(prior ? { ...input, reservedRequestId: prior.requestId } : input);
    if (!grant && !prior) await progress.declined();
    ensure(grant);
    const validated = validateProviderAdmissionV02(grant.context, grant.trustedContext);
    ensure(validated.ok);
    const admission = validated.value;
    const req = admission.providerRequest;
    ensure(admission.runnableNode === 'Review' && admission.planApplicability === 'approved-plan' && req.contextDigest === contextDigest && !requests.has(req.providerRequestId));
    requests.add(req.providerRequestId);
    ensure(!prior || prior.requestId === req.providerRequestId);
    if (prior?.reservationRef !== undefined) ensure(prior.reservationRef === req.reservationRef);
    else await progress.grant(req.providerRequestId, req.reservationRef);
    const reviewer = createRuntimeReviewer({ model: session.model, resolveRepoDigest: () => revision, resolveReviewContext: () => prepared });
    await current();
    ensure(session.current());
    ctx.activity?.reviewing(role);
    const result = await reviewer.review(task, diff, prepared.evidence, req, admission);
    const usage = validateProviderUsage(reviewer.lastObservedUsage);
    if (usage.ok) await progress.charge(usage.value);
    if (exists(join(folder, 'schedule.json'))) ensure((await changedFiles(ctx.location.workspace, history.progress.input)) === 0);
    await current();
    ensure(
      usage.ok &&
        usage.value.costUsd <= req.maxCostUsd &&
        usage.value.inputTokens <= req.maxInputTokens &&
        usage.value.outputTokens <= req.maxOutputTokens &&
        (usage.value.billableTokens ?? usage.value.inputTokens + usage.value.outputTokens) <= req.maxBillableTokens,
    );
    ensure(session.current());
    const validatedReport = session.finish(reportFor(role, result, candidate.revision));
    await progress.finish(validatedReport);
    reports.push(validatedReport);
    previousUsage.push(usage.value);
  }
  reports.sort((a, b) => (a.role === b.role ? 0 : a.role === 'standards' ? -1 : 1));
  ensure(reviewBinding(ctx, await readHistory(ctx), details).binding === binding);
  const reads = roles.flatMap(({ prepared, role }) => prepared.context.evidence.map(({ evidenceRef, contentDigest, path }) => ({ role, path, evidenceRef, contentDigest })));
  const omitted = profile.optionalEvidenceRefs.filter(ref => !reads.some(r => r.evidenceRef === ref));
  return { binding, reports, reads, omitted };
}
