/** Evaluate the plan under UC-05 before reserving a scoped provider call. */
import { randomUUID } from 'node:crypto';
import { computeCanonicalSha256 as hash, computeRequestContentDigest, validateProviderAdmissionV02, type ProviderRequest } from '../contracts/foundation/uc03.ts';
import { evaluateProviderAdmissionV02 } from '../approvals/policy.ts';
import { approvedRolePlanFacts, policyFacts } from './real-tier-role-admission.ts';
import { realTierApprovalProfile } from './real-tier-owners.ts';
import type { UC03CoderAdmission } from '../uc03/graph-types.ts';
import type { Authority } from './task-live-config.ts';
import type { Approved, Diagnostic } from './task-live-plan.ts';
import type { ReviewRole } from './task-review-host.ts';
import { ensure } from './task-state.ts';
import { reserve, reservedReview } from './task-live-ledger.ts';

export function admitProvider(
  host: Authority,
  plan: Approved | Diagnostic,
  specialist: 'coder' | 'investigator' | ReviewRole,
  operation: string,
  contextDigest: string,
  reservedRequestId?: string,
): UC03CoderAdmission | undefined {
  const { task, state, owner } = plan;
  const diagnostic = specialist === 'investigator';
  ensure(host.current());
  // UC-05 classifies a pre-plan diagnostic under the coder envelope. The specialist, prompt and ledger are Investigator-only.
  const role = specialist === 'coder' || diagnostic ? 'coder' : 'reviewer';
  const purpose = diagnostic ? 'propose-plan' : role === 'reviewer' ? 'final-review' : state.node === 'Repair' ? 'propose-repair' : 'propose-patch';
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
  function authority() {
    if (diagnostic) {
      ensure(state.node === 'Investigate' && !state.plan && !('decision' in plan));
      return {
        facts: { ...policyFacts(task, state, owner, purpose), providerRequest: request },
        applicability: { planApplicability: 'pre-plan-diagnostic' as const, diagnosticPurpose: purpose, taskCriteriaDigest: hash(task.acceptanceCriteria) },
      };
    }
    ensure('decision' in plan && state.plan && state.plan.decisionRef === plan.decision && plan.binding);
    return {
      facts: {
        ...approvedRolePlanFacts(task, state, state.plan, plan.decision, owner, plan.binding, purpose, action),
        role: request.role,
        providerRequest: request,
        checkSetDigest: state.plan.checkSetDigest,
      },
      applicability: { planApplicability: 'approved-plan' as const, planDecisionRef: plan.decision, planBindingDigest: plan.binding },
    };
  }
  const { facts, applicability } = authority();
  const result = evaluateProviderAdmissionV02(realTierApprovalProfile('1', facts.policyIdentity), request, facts, { decisionAuthorityGeneration, role, ...applicability });
  if (!result.ok && diagnostic) return;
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
    if (specialist === 'coder' || specialist === 'investigator' || reservedReview(host, specialist, operation, contextDigest) !== reservedRequestId) return;
  } else if (!reserve(host, request, specialist, operation)) return;
  return admission;
}
