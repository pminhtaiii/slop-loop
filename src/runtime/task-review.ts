/** Run the two read-only reviews on checked task trees, under the task writer fence. */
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

interface Checks {
  readonly policy: CheckPolicy;
  readonly evidence: readonly (Evidence | string)[];
}

export function reviewBinding(ctx: TaskContext, history: History, details: Checks): { candidate: ReviewCandidate; policy: ReviewPolicy; binding: string } {
  const host = ctx.host.review;
  ensure(host && history.event === 'verification' && !history.progress.paused);
  const [baseline, ...receipts] = details.evidence;
  ensure(baseline && typeof baseline !== 'string' && baseline.phase === 'reproduce' && receipts.every(r => typeof r === 'string') && receipts.length === details.policy.checks.length);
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

export async function assess(ctx: TaskContext, history: History, details: Checks): Promise<Assessment> {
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
  const deadline = Date.now() + policy.readMs;
  const diff = (
    await readGit(ctx.project.root, [
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-renames',
      '--no-color',
      '--unified=0',
      '--src-prefix=a/',
      '--dst-prefix=b/',
      candidate.tree,
      candidate.checkedTree,
      '--',
    ])
  ).toString();
  const parsed = validateReviewDiff(diff, profile.maxDiffBytes);
  const delta = inputsFor(ctx, history.progress, history.state).delta;
  ensure(Date.now() <= deadline && parsed.ok && digest(Object.keys(parsed.value).sort()) === digest(Object.keys(delta).sort()));
  const files = savedFiles(history.progress.input);
  const roles = (['standards', 'spec'] as const).map(role => {
    const prepared = prepare(candidate, policy, role, files, diff, deadline);
    const { context, evidence } = prepared;
    const revision = context.binding.headRevisionDigest;
    const contextDigest = reviewerContextDigest(task, diff, evidence, revision, { runId: policy.runId, expectedTaskStateVersion: policy.authority.taskStateVersion }, context);
    ensure(contextDigest);
    return { role, prepared, revision, contextDigest };
  });
  const reports: RoleReport[] = [];
  const requests = new Set<string>();
  for (const { role, prepared, revision, contextDigest } of roles) {
    await current();
    const grant = await host.admit({ candidate: structuredClone(candidate), role, contextDigest });
    ensure(grant);
    const validated = validateProviderAdmissionV02(grant.context, grant.trustedContext);
    ensure(validated.ok);
    const admission = validated.value;
    const req = admission.providerRequest;
    ensure(admission.runnableNode === 'Review' && admission.planApplicability === 'approved-plan' && req.contextDigest === contextDigest && !requests.has(req.providerRequestId));
    requests.add(req.providerRequestId);
    const reviewer = createRuntimeReviewer({ model: host.model, resolveRepoDigest: () => revision, resolveReviewContext: () => prepared });
    await current();
    const result = await reviewer.review(task, diff, prepared.evidence, req, admission);
    await current();
    const usage = validateProviderUsage(reviewer.lastObservedUsage);
    ensure(
      usage.ok &&
        usage.value.costUsd <= req.maxCostUsd &&
        usage.value.inputTokens <= req.maxInputTokens &&
        usage.value.outputTokens <= req.maxOutputTokens &&
        (usage.value.billableTokens ?? usage.value.inputTokens + usage.value.outputTokens) <= req.maxBillableTokens,
    );
    reports.push(reportFor(role, result, candidate.revision));
  }
  ensure(reviewBinding(ctx, await readHistory(ctx), details).binding === binding);
  const reads = roles.flatMap(({ prepared, role }) => prepared.context.evidence.map(({ evidenceRef, contentDigest, path }) => ({ role, path, evidenceRef, contentDigest })));
  const omitted = profile.optionalEvidenceRefs.filter(ref => !reads.some(r => r.evidenceRef === ref));
  return { binding, reports, reads, omitted };
}
