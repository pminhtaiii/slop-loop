import { permitsProviderCost } from '../contracts/foundation/free-groq.ts';
/**
 * The `final-review` reviewer admission for the real tier.
 *
 * Once Verify has passed, the reviewer still needs an owner admission to read the current diff. This
 * resolver binds the current owner head, the approved plan decision and plan binding digest, the
 * current revision and its diff digest, and issues the UC-05 provider receipt through the production
 * evaluator. It is iteration-bounded by the task's remaining review-iteration room and the profile's
 * `reviewerIterations`, and returns `undefined` for any state, purpose or budget it does not cover.
 *
 * Supports both the unbound review path (when `reviewContext` is omitted, minting over the empty
 * evidence projection) and UC-06 bound review (`reviewContext` + `evidence` forwarded into
 * `reviewerContextDigest`).
 */
import { randomUUID } from 'node:crypto';
import type { BugTask, ProviderRequest, SourceEvidence, TaskState } from '../contracts/foundation/uc03.ts';
import type { ReviewContextV1 } from '../contracts/review.ts';
import { reviewerContextDigest } from '../foundation/reviewer.ts';
import { microUsd } from '../foundation/deepseek-transport-request.ts';
import type { DurableStatePortV02 } from '../persistence/adapters/state-port-v02.ts';
import type { UC03ReviewerAdmission } from '../uc03/graph-types.ts';
import { fitTokenReservation } from './real-tier-admission-budgets.ts';
import { buildRoleAdmission } from './real-tier-role-admission.ts';
import type { RealTierAssembly } from './real-tier-assembly.ts';

export type ReviewerAdmissionRefusal =
  | 'task-state-invalid'
  | 'plan-not-approved'
  | 'owner-unavailable'
  | 'decision-generation-mismatch'
  | 'budget-state-unavailable'
  | 'reviewer-iteration-ledger-missing'
  | 'reviewer-iteration-unavailable'
  | 'context-unavailable'
  | 'task-token-ledger-missing'
  | 'run-token-ledger-missing'
  | 'token-budget-unavailable'
  | 'task-cost-ledger-missing'
  | 'run-cost-ledger-missing'
  | 'cost-budget-unavailable'
  | 'provider-admission-refused'
  | 'owner-changed';

export interface ReviewerAdmissionRequest {
  readonly task: BugTask;
  readonly state: TaskState;
  readonly diff: { readonly diff: string; readonly diffDigest: string; readonly changedFiles: readonly string[] };
  readonly evidence: readonly SourceEvidence[];
  readonly reviewContext?: ReviewContextV1 | undefined;
  /** Reports one fixed refusal code; observer exceptions propagate. Admission reports nothing. */
  readonly reportRefusal?: (reason: ReviewerAdmissionRefusal) => void;
}

/** The plan-bound reviewer proposal a Review turn may make once its plan is approved and verified. */
export function realTierReviewerAdmission(
  assembly: RealTierAssembly,
  task: BugTask,
  port: DurableStatePortV02,
  request: ReviewerAdmissionRequest,
): Promise<UC03ReviewerAdmission | undefined> | UC03ReviewerAdmission | undefined {
  const { state } = request;
  if (state.taskId !== task.taskId || state.node !== 'Review') {
    request.reportRefusal?.('task-state-invalid');
    return undefined;
  }
  return resolveReviewerAdmission(assembly, task, port, request);
}

async function resolveReviewerAdmission(
  assembly: RealTierAssembly,
  task: BugTask,
  port: DurableStatePortV02,
  { task: requestedTask, state, diff, evidence, reviewContext, reportRefusal }: ReviewerAdmissionRequest,
): Promise<UC03ReviewerAdmission | undefined> {
  const refuse = (reason: ReviewerAdmissionRefusal): undefined => {
    reportRefusal?.(reason);
    return undefined;
  };
  const admission = await buildRoleAdmission(task, port, { role: 'reviewer', state, requestedTask: requestedTask });
  if (!admission.ok) return refuse(admission.reason);
  const { owner } = admission;
  const current = await port.loadTask(state.taskId);
  if (!current?.budgetLedgers) return refuse('budget-state-unavailable');
  // A review may use only the review-iteration room this task has left; none left is a refusal.
  const iterationLedgers = current.budgetLedgers.filter(ledger => ledger.kind === 'iteration' || ledger.kind === 'review_iteration');
  if (!iterationLedgers.some(ledger => ledger.scope === 'task')) return refuse('reviewer-iteration-ledger-missing');
  const iterationRoom = Math.min(
    ...(iterationLedgers.length > 0
      ? iterationLedgers.map(ledger => ledger.limit - ledger.consumed - ledger.reservations.reduce((sum, reservation) => sum + reservation.amount, 0))
      : [task.budgetLimits.maxReviewIterations]),
  );
  const maxReviewerIterations = Math.min(assembly.profile.limits.reviewerIterations, task.budgetLimits.maxReviewIterations);
  if (!Number.isSafeInteger(maxReviewerIterations) || maxReviewerIterations <= 0 || !Number.isSafeInteger(iterationRoom) || iterationRoom <= 0) return refuse('reviewer-iteration-unavailable');
  // The reviewer request is minted over exactly the evidence projection the Review node dispatches.
  const contextDigest = reviewerContextDigest(
    task,
    diff.diff,
    evidence,
    state.repositoryRevisionDigest,
    {
      runId: state.runId,
      expectedTaskStateVersion: state.stateVersion,
      clarification: state.clarification,
    },
    reviewContext,
  );
  if (contextDigest === null) return refuse('context-unavailable');
  const { limits, pricing, runLimits } = assembly.profile;
  const costLedgers = current.budgetLedgers.filter(ledger => ledger.kind === 'cost');
  const tokenLedgers = current.budgetLedgers.filter(ledger => ledger.kind === 'tokens');
  if (!tokenLedgers.some(ledger => ledger.scope === 'task')) return refuse('task-token-ledger-missing');
  if (!tokenLedgers.some(ledger => ledger.scope === 'run')) return refuse('run-token-ledger-missing');
  const remainingCost = Math.min(
    ...(costLedgers.length > 0
      ? costLedgers.map(ledger => ledger.limit - ledger.consumed - ledger.reservations.reduce((sum, reservation) => sum + reservation.amount, 0))
      : [task.budgetLimits.maxCostUsd]),
    task.budgetLimits.maxCostUsd,
  );
  const remainingTokens = Math.min(
    ...(tokenLedgers.length > 0
      ? tokenLedgers.map(ledger => ledger.limit - ledger.consumed - ledger.reservations.reduce((sum, reservation) => sum + reservation.amount, 0))
      : [task.budgetLimits.maxTokens]),
    task.budgetLimits.maxTokens,
  );
  const maxInputCeiling = Math.min(limits.inputTokensPerRequest, runLimits.perRunInputTokens, task.budgetLimits.maxTokens);
  const maxOutputCeiling = Math.min(limits.outputTokensPerRequest, runLimits.perRunOutputTokens, task.budgetLimits.maxTokens);
  const fittedTokens = fitTokenReservation(remainingTokens, maxInputCeiling, maxOutputCeiling);
  if (!fittedTokens) return refuse('token-budget-unavailable');
  if (!costLedgers.some(ledger => ledger.scope === 'task')) return refuse('task-cost-ledger-missing');
  if (!costLedgers.some(ledger => ledger.scope === 'run')) return refuse('run-cost-ledger-missing');
  const { maxInputTokens, maxOutputTokens, maxBillableTokens } = fittedTokens;
  const maxCostUsd = Math.min(remainingCost, task.budgetLimits.maxCostUsd, microUsd(pricing, maxInputTokens, maxOutputTokens, maxInputTokens) / 1_000_000);
  if (!permitsProviderCost(maxCostUsd, task, current.budgetLedgers, pricing, assembly.providerIdentity, owner.policyIdentity.configId)) return refuse('cost-budget-unavailable');
  const providerRequestId = `reviewer-${randomUUID()}`;
  const providerRequest: ProviderRequest = {
    providerRequestId,
    taskId: state.taskId,
    runId: state.runId,
    role: 'reviewer',
    purpose: 'final-review',
    ...assembly.providerIdentity,
    configId: owner.policyIdentity.configId,
    pricingPolicyId: owner.policyIdentity.policyId,
    contextDigest,
    timeoutMs: limits.providerTimeoutMs,
    maxInputTokens,
    maxOutputTokens,
    maxBillableTokens,
    maxCostUsd,
    reservationRef: `res-${providerRequestId}`,
    dispatchState: 'reserved',
  };
  const result = await admission.admitProvider(assembly, providerRequest, { maxInputTokens, maxOutputTokens, maxBillableTokens, maxCostUsd, maxReviewerIterations });
  if (!result.ok) return refuse(result.reason);
  return result.admission;
}
