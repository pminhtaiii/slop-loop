/** C14 runtime-node witnesses. Supplied checks are explicitly not-run; this never claims repair completion. */
import { computeCanonicalSha256, computeCheckSetDigest, type TaskState } from '../../../src/contracts/foundation/uc03.ts';
import { parseUnifiedDiff } from '../../../src/foundation/reviewer.ts';
import { createReviewNode } from '../../../src/uc03/graph-review.ts';
import { createIncompleteNode } from '../../../src/uc03/graph-deliver.ts';
import type { UC03GraphConfig, UC03GraphPorts } from '../../../src/uc03/graph-types.ts';
import type { UC03GraphState } from '../../../src/uc03/graph-state.ts';
import { journalViewOf, observeTransport } from './uc03-success-real-c10.ts';
import { REVIEW_DIFFS } from './uc03-review-real-diffs.ts';
import type { ReviewHarnessInput } from './uc03-review-real-cases.ts';

export interface RuntimeReviewInput extends ReviewHarnessInput {
  readonly ports: UC03GraphPorts;
  readonly config: UC03GraphConfig;
  /** The root the bound ports read and write; measurements must use this, not a catalog re-read. Absent for in-memory doubles. */
  readonly repositoryRoot?: string;
  readonly approveVerification: () => Promise<void>;
}
interface RuntimeRound {
  readonly taskId: string;
  readonly diffDigest: string;
  readonly reviewId?: string;
  readonly decision: string;
  readonly consumed: number;
  readonly limit: number;
  readonly fetches: number;
  readonly claims: number;
  readonly node: string;
  readonly nextAction?: string;
  readonly outcome?: string;
  readonly reason?: string;
}
export interface RuntimeReviewEvidence {
  readonly taskId: string;
  readonly limit: number;
  readonly rounds: readonly RuntimeRound[];
  readonly invalidation: {
    readonly priorDigest: string;
    readonly changedDigest: string;
    readonly priorReviewId: string;
    readonly outcome: string;
    readonly reason: string;
    readonly reportOutcome: string;
    readonly node: string;
    readonly reportComplete: boolean;
  };
}
const STALE_REASON = 'Reviewer result does not match the admitted current diff and persisted reservation';
const LIMIT_REASON = 'Owner did not issue a reviewer admission for the current diff';
const info = (diff: string) => ({ diff, diffDigest: computeCanonicalSha256(diff), changedFiles: Object.keys(parseUnifiedDiff(diff) ?? {}) });

async function move(input: RuntimeReviewInput, node: TaskState['node']): Promise<TaskState> {
  const state = await input.owner.loadTask(input.task.taskId);
  if (!state) throw new Error('RUNTIME_REVIEW_TASK_MISSING');
  return input.owner.transition(
    { ...state, stateVersion: state.stateVersion + 1, node, ...(node === 'Review' ? { activeDecisionId: state.plan?.decisionRef } : {}), outcome: undefined, nextAction: 'review-supplied-diff' },
    state.stateVersion,
  );
}

/** Settle an actual admitted patch before asking the runtime Review node to trust its ancestry. */
async function patch(input: RuntimeReviewInput, patchContent: string): Promise<TaskState> {
  const state = await input.owner.loadTask(input.task.taskId);
  const source = input.config.admissionContext;
  if (!state || !source || !input.ports.executionGuard) throw new Error('RUNTIME_REVIEW_PATCH_UNAVAILABLE');
  const request = { task: input.task, state, patchContent, targetPaths: ['counter.py'] };
  const admission = typeof source === 'function' ? await source(request) : source;
  if (!admission || !('context' in admission) || admission.context.action.kind !== 'apply_patch') throw new Error('RUNTIME_REVIEW_PATCH_NOT_ADMITTED');
  const result = await input.ports.executionGuard.validateAndExecute(admission.context.action, state, admission.context);
  if (result.outcome !== 'success') throw new Error(`RUNTIME_REVIEW_PATCH_${result.outcome}`);
  await input.approveVerification();
  return move(input, 'Review');
}

function checkpoint(input: RuntimeReviewInput, state: TaskState): UC03GraphState {
  const digest = computeCheckSetDigest(input.task.requiredChecks);
  return {
    task: input.task,
    state,
    baseline: {
      evidenceId: state.plan?.baselineRef ?? '',
      repositorySnapshotDigest: input.task.initialRevisionDigest,
      checkSetDigest: digest,
      reproductionFailureSignature: 'supplied-review-only',
      checkResults: [],
      testProtectionDigest: computeCanonicalSha256('not-measured'),
    },
    verificationResults: [
      {
        evidenceId: 'supplied-review-not-run',
        taskId: state.taskId,
        runId: state.runId,
        actionId: 'no-check-execution',
        phase: 'focused',
        repoDigest: state.repositoryRevisionDigest,
        commandIdentity: 'not-run',
        outcome: 'not-run',
        testedIds: [],
        diagnosticRefs: [],
      },
    ],
    reviewResult: undefined,
    reviewRequest: undefined,
    patchAdmission: undefined,
    patchReceipt: undefined,
    failureEvidence: [],
    finalReport: undefined,
    terminalOutcome: undefined,
    reasons: [],
    milestones: [],
  };
}
function replacement(before: string, after: string): string {
  return `--- a/counter.py\n+++ b/counter.py\n@@ -1,2 +1,2 @@\n-def count_through(n):\n-    return ${before}\n+def count_through(n):\n+    return ${after}\n`;
}

/** Drive Review nodes on two owner tasks; supplied patches advance state, while checks remain not-run. */
export async function runtimeReviewWitness(prepare: (kind: 'runtime-drift' | 'runtime-loop') => Promise<RuntimeReviewInput>, fetches: () => number): Promise<RuntimeReviewEvidence> {
  const drift = await prepare('runtime-drift');
  const driftState = await patch(drift, replacement('max(0, n)', 'max(0, n)'));
  const reviewer = drift.assembly.reviewer;
  const first = await createReviewNode(
    { ...drift.ports, reviewerPort: reviewer, repositoryPort: { ...drift.ports.repositoryPort, inspectDiff: async () => info(REVIEW_DIFFS.good) } },
    drift.config,
  )(checkpoint(drift, driftState));
  const prior = first.reviewResult;
  if (!prior || prior.status !== 'accepted')
    throw new Error(
      `RUNTIME_DRIFT_ACCEPTANCE_NOT_OBSERVED: ${JSON.stringify({ node: driftState?.node, outcome: first.terminalOutcome, reason: first.reasons, result: first.reviewResult?.status, failure: reviewer.lastFailureReason })}`,
    );
  const changedState = await patch(drift, replacement('max(0, n)', 'max(0, n) + 0'));
  // Replay retained real reviewer output against the new supplied final diff; the runtime owns refusal.
  const changed = info(REVIEW_DIFFS.repaired);
  const refused = await createReviewNode(
    { ...drift.ports, reviewerPort: { provenance: reviewer.provenance, review: async () => prior }, repositoryPort: { ...drift.ports.repositoryPort, inspectDiff: async () => changed } },
    drift.config,
  )(checkpoint(drift, changedState));
  const halted = await createIncompleteNode(drift.ports, drift.config)({ ...checkpoint(drift, changedState), ...refused, reviewResult: prior });
  const report = halted.finalReport;
  if (!report || !halted.state) throw new Error('RUNTIME_DRIFT_REPORT_MISSING');

  const input = await prepare('runtime-loop');
  const limit = input.assembly.profile.limits.reviewerIterations;
  let state = await patch(input, replacement('max(0, n - 1)', 'max(0, n - 1)'));
  const rounds: RuntimeRound[] = [];
  const realReviewer = input.assembly.reviewer;
  for (let round = 0; round <= limit; round++) {
    const diff = info(round === 0 ? REVIEW_DIFFS.logic : REVIEW_DIFFS.security);
    const journal = () => journalViewOf(input.owner.getJournalSnapshot(input.task.taskId));
    const j0 = journal(),
      f0 = fetches();
    const observer = observeTransport(input.model.options.transport, journal, fetches);
    let result: Partial<UC03GraphState>;
    try {
      result = await createReviewNode(
        { ...input.ports, reviewerPort: realReviewer, repositoryPort: { ...input.ports.repositoryPort, inspectDiff: async () => diff } },
        input.config,
      )(checkpoint(input, state));
    } finally {
      observer.restore();
    }
    const current = await input.owner.loadTask(input.task.taskId);
    if (!current) throw new Error('RUNTIME_REVIEW_TASK_MISSING');
    const ledger = current.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'iteration');
    rounds.push({
      taskId: current.taskId,
      diffDigest: diff.diffDigest,
      ...(result.reviewResult ? { reviewId: result.reviewResult.reviewId } : {}),
      decision: result.reviewResult?.status ?? 'refused',
      consumed: ledger?.consumed ?? -1,
      limit: ledger?.limit ?? -1,
      fetches: fetches() - f0,
      claims: journal().claims.length - j0.claims.length,
      node: current.node,
      ...(result.reviewResult ? { nextAction: current.nextAction } : { outcome: result.terminalOutcome ?? '', reason: result.reasons?.join(',') ?? '' }),
    });
    if (round === 0 && result.reviewResult?.status === 'findings') state = await patch(input, replacement('max(0, n - 1)', 'max(0, eval(str(n)))'));
    else if (round < limit && result.reviewResult?.status === 'findings') {
      state = await patch(input, replacement('max(0, eval(str(n)))', 'max(0, eval(str(n))) + 0'));
    } else break;
  }
  return {
    taskId: input.task.taskId,
    limit,
    rounds,
    invalidation: {
      priorDigest: prior.diffDigest,
      changedDigest: changed.diffDigest,
      priorReviewId: prior.reviewId,
      outcome: refused.terminalOutcome ?? '',
      reason: refused.reasons?.join(',') ?? '',
      reportOutcome: report.outcome,
      node: halted.state.node,
      reportComplete: report.isComplete,
    },
  };
}

export function judgeRuntimeReview(e: RuntimeReviewEvidence | undefined): boolean {
  if (!e || !e.taskId || e.limit !== 2 || !Array.isArray(e.rounds) || e.rounds.length !== 3 || !e.invalidation) return false;
  const s = e.invalidation;
  if (
    !s.priorDigest ||
    !s.changedDigest ||
    s.priorDigest === s.changedDigest ||
    !s.priorReviewId ||
    s.outcome !== 'IMPLEMENTED_UNVERIFIED' ||
    s.reason !== STALE_REASON ||
    s.reportOutcome !== 'IMPLEMENTED_UNVERIFIED' ||
    s.node !== 'Review' ||
    s.reportComplete !== false
  )
    return false;
  const [a, b, c] = e.rounds;
  if (!a || !b || !c || !a.diffDigest || !b.diffDigest || a.diffDigest === b.diffDigest || b.diffDigest !== c.diffDigest || !a.reviewId || !b.reviewId || a.reviewId === b.reviewId) return false;
  return e.rounds.every(
    (r, i) =>
      r.taskId === e.taskId &&
      r.limit === e.limit &&
      r.consumed === Math.min(i + 1, e.limit) &&
      (i < e.limit
        ? r.decision === 'findings' && r.fetches === 1 && r.claims === 1 && r.node === 'Repair' && r.nextAction === 'repair-review-findings' && r.outcome === undefined && r.reason === undefined
        : r.decision === 'refused' &&
          r.reviewId === undefined &&
          r.fetches === 0 &&
          r.claims === 0 &&
          r.node === 'Review' &&
          r.nextAction === undefined &&
          r.outcome === 'IMPLEMENTED_UNVERIFIED' &&
          r.reason === LIMIT_REASON),
  );
}
