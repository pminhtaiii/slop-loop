/** Evaluate the plan under UC-05 before reserving a scoped provider call. */
import { randomUUID } from 'node:crypto';
import { computeCanonicalSha256 as hash, computeRequestContentDigest, validateProviderAdmissionV02, type ProviderRequest } from '../contracts/foundation/uc03.ts';
import { evaluateProviderAdmissionV02 } from '../approvals/policy.ts';
import { approvedRolePlanFacts } from './real-tier-role-admission.ts';
import { realTierApprovalProfile } from './real-tier-owners.ts';
import type { UC03CoderAdmission } from '../uc03/graph-types.ts';
import type { Authority } from './task-live-config.ts';
import type { Approved } from './task-live-plan.ts';
import type { ReviewRole } from './task-review-host.ts';
import { ensure } from './task-state.ts';
import { reserve, reservedReview } from './task-live-ledger.ts';

export function admitProvider(host: Authority, plan: Approved, specialist: 'coder' | ReviewRole, operation: string, contextDigest: string, reservedRequestId?: string): UC03CoderAdmission | undefined {
  const { task, state, owner, decision, binding } = plan;
  ensure(host.current() && state.plan && state.plan.decisionRef === decision && binding);
  const role = specialist === 'coder' ? 'coder' : 'reviewer';
  const purpose = role === 'reviewer' ? 'final-review' : state.node === 'Repair' ? 'propose-repair' : 'propose-patch';
  const { taskId, runId, decisionAuthorityGeneration, policyIdentity } = owner;
  const { policyId, policyVersion, configId, configVersion, issuerKeyRef } = policyIdentity;
  const identity = { providerId: 'provider-groq', modelId: host.scope.model };
  const finiteBounds = { maxInputTokens: 16384, maxOutputTokens: 4096, maxBillableTokens: 20480, maxCostUsd: 0, ...(role === 'reviewer' ? { maxReviewerIterations: 8 } : {}) };
  const { maxInputTokens, maxOutputTokens, maxBillableTokens, maxCostUsd } = finiteBounds;
  const providerRequestId = reservedRequestId ?? role + '-' + randomUUID();
  const request: ProviderRequest = {
    taskId,
    runId,
    role,
    purpose,
    providerRequestId,
    ...identity,
    configId,
    pricingPolicyId: policyId,
    contextDigest,
    timeoutMs: 60000,
    maxInputTokens,
    maxOutputTokens,
    maxBillableTokens,
    maxCostUsd,
    reservationRef: 'res-' + providerRequestId,
    dispatchState: 'reserved',
  };
  const action = hash({ taskId, stateVersion: state.stateVersion, purpose });
  const facts = { ...approvedRolePlanFacts(task, state, state.plan, decision, owner, binding, purpose, action), role, providerRequest: request, checkSetDigest: state.plan.checkSetDigest };
  const applicability = { planApplicability: 'approved-plan' as const, planDecisionRef: decision, planBindingDigest: binding };
  const result = evaluateProviderAdmissionV02(realTierApprovalProfile('1', facts.policyIdentity), request, facts, { decisionAuthorityGeneration, role, ...applicability });
  ensure(result.ok);
  const { receiptId, receiptDigest } = result.receipt;
  const requestContentDigest = computeRequestContentDigest(request);
  const common = {
    subjectKind: 'provider-request' as const,
    taskStateSchemaVersion: '0.2.0',
    controlSchemaVersion: '0.2.0',
    expectedTaskStateVersion: state.stateVersion,
    expectedControlVersion: owner.controlVersion,
    expectedEpoch: owner.epoch,
    taskId,
    runId,
    runnableNode: state.node,
    ...applicability,
    role: role as 'coder' | 'reviewer',
    providerRequestId,
    requestContentDigest,
    providerIdentity: { ...identity, configId, configVersion, pricingPolicyId: policyId, pricingPolicyVersion: policyVersion, issuerKeyRef, decisionAuthorityGeneration },
    requestReservationReceipt: request.reservationRef,
    budgetRefs: ['task-tokens', 'task-cost', 'run-tokens', 'run-cost', ...(role === 'reviewer' ? ['task-iteration'] : [])].map(kind => kind + '-' + providerRequestId),
  };
  const providerAdmissionReceipt = {
    receiptId,
    receiptDigest,
    providerRequestId,
    role: role as 'coder' | 'reviewer',
    requestContentDigest,
    ...identity,
    configId,
    configVersion,
    decisionAuthorityGeneration,
  };
  const admission: UC03CoderAdmission = {
    request,
    context: { ...common, schemaVersion: '0.2.0', providerRequest: request, providerAdmissionReceipt, finiteBounds },
    trustedContext: { ...common, providerAdmissionReceiptRef: receiptId, providerAdmissionReceiptDigest: receiptDigest, requestLimits: { timeoutMs: request.timeoutMs, ...finiteBounds } },
  };
  ensure(validateProviderAdmissionV02(admission.context, admission.trustedContext).ok);
  if (reservedRequestId !== undefined) {
    if (specialist === 'coder' || reservedReview(host, specialist, operation, contextDigest) !== reservedRequestId) return;
  } else if (!reserve(host, request, specialist, operation)) return;
  return admission;
}
