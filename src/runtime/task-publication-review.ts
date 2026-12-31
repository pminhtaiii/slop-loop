/** Fresh Standards and Spec contexts use the outgoing revision and its own verification receipts. */
import { createRuntimeReviewer, reviewerContextDigest } from '../foundation/reviewer.ts';
import { validateProviderAdmissionV02, validateProviderUsage, validateBugTask, type ProviderUsage } from '../contracts/foundation/uc03.ts';
import { validateReviewDiff, validateReviewProfile } from '../uc06/validation.ts';
import { digest, ensure } from './task-state.ts';
import { prepare } from './task-review-reads.ts';
import { reportFor } from './task-review-results.ts';
import type { TaskReviewHost, ReviewCandidate, RoleReport } from './task-review-host.ts';
import { patch } from './task-publication-scope.ts';
import type { TaskFiles } from './task-host.ts';

export async function reviewOutgoing(
  root: string,
  base: string,
  candidate: ReviewCandidate & { modeChanges: string[] },
  host: TaskReviewHost,
  files: TaskFiles,
  current: () => Promise<void>,
  plannedTree?: string,
): Promise<{ reports: RoleReport[]; policyDigest: string }> {
  const policy = structuredClone(host.policy(structuredClone(candidate)));
  ensure(policy);
  const { task, profile, readMs } = policy;
  ensure(
    validateBugTask(task).ok &&
      task.taskId === candidate.taskId &&
      task.repositoryId === candidate.projectId &&
      task.initialRevisionDigest === candidate.baseRevisionDigest &&
      task.requiredChecks.length === candidate.receipts.length,
  );
  ensure(validateReviewProfile(profile).ok && Number.isSafeInteger(readMs) && readMs > 0 && readMs <= 60000);
  ensure(!plannedTree || plannedTree === candidate.checkedTree);
  const raw = await patch(root, base, plannedTree ?? candidate.revision, true);
  // UC-06 admits textual changes only. Bind executable-bit changes separately in review/history.json.
  const modes: string[] = [];
  const diff = raw.replace(/^diff --git a\/(\S+) b\/\1\nold mode (100(?:644|755))\nnew mode (100(?:644|755))\n/gmu, (header: string, path: string, from: string, to: string, offset: number) => {
    modes.push(path + ' ' + from + ' → ' + to);
    return raw.startsWith('index ', offset + header.length) ? 'diff --git a/' + path + ' b/' + path + '\n' : '';
  });
  ensure(digest(modes.sort()) === digest([...candidate.modeChanges].sort()) && validateReviewDiff(diff, profile.maxDiffBytes).ok);
  const permitted = async () => {
    await current();
    ensure(digest(host.policy(structuredClone(candidate))) === digest(policy) && host.permitted(structuredClone(candidate), structuredClone(policy)));
  };
  const previousUsage: ProviderUsage[] = [],
    reports: RoleReport[] = [];
  const ids = new Set<string>();
  for (const role of ['standards', 'spec'] as const) {
    await permitted();
    const prepared = prepare(candidate, policy, role, files, diff, Date.now() + readMs);
    const revision = prepared.context.binding.headRevisionDigest;
    const contextDigest = reviewerContextDigest(task, diff, prepared.evidence, revision, { runId: policy.runId, expectedTaskStateVersion: policy.authority.taskStateVersion }, prepared.context);
    ensure(contextDigest);
    const grant = await host.admit({
      candidate: structuredClone(candidate),
      role,
      contextDigest,
      operation: digest(['publication', candidate, role, contextDigest]),
      previousUsage: structuredClone(previousUsage),
    });
    ensure(grant);
    const checked = validateProviderAdmissionV02(grant.context, grant.trustedContext);
    ensure(checked.ok);
    const request = checked.value.providerRequest;
    ensure(checked.value.runnableNode === 'Review' && checked.value.planApplicability === 'approved-plan' && request.contextDigest === contextDigest && !ids.has(request.providerRequestId));
    ids.add(request.providerRequestId);
    const reviewer = createRuntimeReviewer({ model: host.model, resolveRepoDigest: () => revision, resolveReviewContext: () => prepared });
    await permitted();
    const result = await reviewer.review(task, diff, prepared.evidence, request, checked.value);
    await permitted();
    const usage = validateProviderUsage(reviewer.lastObservedUsage);
    ensure(
      usage.ok &&
        usage.value.costUsd <= request.maxCostUsd &&
        usage.value.inputTokens <= request.maxInputTokens &&
        usage.value.outputTokens <= request.maxOutputTokens &&
        (usage.value.billableTokens ?? usage.value.inputTokens + usage.value.outputTokens) <= request.maxBillableTokens,
    );
    previousUsage.push(usage.value);
    reports.push(reportFor(role, result, candidate.revision));
  }
  ensure(reports.every(r => r.status === 'pass'));
  return { reports, policyDigest: digest(policy) };
}
