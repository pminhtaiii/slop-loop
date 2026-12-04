/** Real action requests and exact, host-held patch continuation; no executor or competing store. */
import { computeCanonicalSha256, type ApplyPatchAction } from '../contracts/foundation/uc03.ts';
import { computeActionDecisionReceiptDigest, type ActionDecisionReceipt } from '../contracts/approvals/contracts.ts';
import type { PolicyFactsV02 } from '../approvals/policy.ts';
import type { UC03GraphConfig, UC03PatchAdmissionRequest, UC03PatchPending } from '../uc03/graph-types.ts';
import type { HostActionContext } from './host-action-context.ts';
import type { RealTierBoundOwners } from './real-tier-owners.ts';
import { approvedPlanBindingDigest } from './real-tier-verify-admission.ts';

interface Retained {
  readonly key: string;
  readonly request: UC03PatchAdmissionRequest;
  readonly action: ApplyPatchAction;
  requested: boolean;
}

const proposals = new WeakMap<RealTierBoundOwners, Retained>();

function keyOf(request: Pick<UC03PatchAdmissionRequest, 'task' | 'state'>): string {
  const { task, state } = request;
  return computeCanonicalSha256([
    state.taskId,
    state.runId,
    state.workspaceId,
    state.node,
    state.stateVersion,
    state.repositoryRevisionDigest,
    state.plan?.decisionRef && approvedPlanBindingDigest(task, state, state.plan.decisionRef),
  ]);
}

/** A same-assembly rebind uses the same owners. Missing original material never triggers replacement generation. */
export function retainedPatchFor(owners: RealTierBoundOwners): NonNullable<UC03GraphConfig['retainedPatch']> {
  return async (task, state) => {
    const retained = proposals.get(owners);
    if (retained?.key === keyOf({ task, state })) {
      const pending = await owners.approvalService.list(state.taskId);
      if (pending.control.mode === 'waiting' && pending.decisionId === retained.action.actionId) {
        return { outcome: 'pending-approval', decisionId: retained.action.actionId };
      }
      if (pending.control.mode !== 'runnable') return { outcome: 'unavailable', reason: 'Patch continuation remains held by owner control' };
      return { outcome: 'retained', request: structuredClone(retained.request) };
    }
    // No source bytes are reconstructed from journal metadata. Prior current-revision action
    // requests prove that generation is no longer a fresh step, even if the host lost its payload.
    const first = await owners.approvalService.history(state.taskId, 1);
    for (let page = 1; page <= first.pageCount; page++) {
      const current = page === 1 ? first : await owners.approvalService.history(state.taskId, page);
      const entries: unknown = JSON.parse(current.content);
      if (!Array.isArray(entries)) return { outcome: 'unavailable', reason: 'Patch continuation history unavailable' };
      if (
        entries.some(
          entry =>
            typeof entry === 'object' &&
            entry !== null &&
            entry.kind === 'request' &&
            entry.createdRunId === state.runId &&
            entry.binding?.actionKind === 'action' &&
            entry.binding?.repositoryRevisionDigest === state.repositoryRevisionDigest,
        )
      ) {
        return { outcome: 'unavailable', reason: 'Original patch continuation is missing or changed; regeneration is refused' };
      }
    }
    return { outcome: 'none' };
  };
}

/** Registers only caller-measured/preflighted material, then delegates consent and receipt issuance to UC05. */
export async function admitPatchDecision(
  owners: RealTierBoundOwners,
  request: UC03PatchAdmissionRequest,
  action: ApplyPatchAction,
  facts: PolicyFactsV02,
): Promise<UC03PatchPending | { readonly evaluation: Awaited<ReturnType<RealTierBoundOwners['approvalService']['evaluatePolicy']>>; readonly decision?: ActionDecisionReceipt }> {
  const source = owners.contextSource as Partial<HostActionContext>;
  if (typeof source.register !== 'function') throw new Error('PATCH_REGISTRY_REQUIRED');
  const prior = proposals.get(owners);
  const key = keyOf(request);
  if (prior?.key === key && computeCanonicalSha256(prior.action) !== computeCanonicalSha256(action)) throw new Error('PATCH_CONTINUATION_CHANGED');
  const retained = prior?.key === key ? prior : { key, request: structuredClone(request), action: structuredClone(action), requested: false };
  const elements = {
    action: 'Apply the exact inspected patch',
    necessity: request.state.plan?.strategy ?? 'Implement the approved repair plan',
    targets: [...action.targetPaths],
    consequences: 'Changes the listed repository files; dependency or configuration behavior may change',
    verificationStatus: 'Patch has not executed; existing plan baseline is retained and post-patch verification is pending',
  };
  await source.register({ action, facts, elements });
  const options = { planApplicability: 'approved-plan' as const, planBindingDigest: facts.planBindingDigest ?? '', planDecisionRef: facts.planDecisionRef ?? '' };
  const evaluation = await owners.approvalService.evaluatePolicy(action, options);
  if (evaluation.result !== 'APPROVAL_REQUIRED') return { evaluation };
  proposals.set(owners, retained);
  if (!retained.requested) {
    const pending = await owners.approvalService.requestDecision({
      decisionId: action.actionId,
      actionKind: 'action',
      normalizedActionDigest: facts.registeredActionDigest,
      taskId: facts.taskId,
      workspaceId: facts.workspaceId,
      repositoryRevisionDigest: facts.repositoryRevisionDigest,
      policyId: facts.policyIdentity.policyId,
      policyVersion: facts.policyIdentity.policyVersion,
      status: 'pending',
    });
    if (pending.status !== 'pending') throw new Error('PATCH_PENDING_REFUSED');
    retained.requested = true;
    return { outcome: 'pending-approval', decisionId: action.actionId };
  }
  const resolved = await owners.approvalService.resolve(action.actionId);
  if (resolved.status !== 'approved' || !(await owners.approvalService.validateBinding(resolved))) throw new Error('PATCH_DECISION_NOT_CURRENT');
  const decision = await owners.approvalService.issueActionDecision(action.actionId, evaluation.receiptId);
  return { evaluation, decision };
}

/** Canonical repository admission carries the existing v0.2 action decision body, without the companion schema tag. */
export function repositoryActionDecision(receipt: ActionDecisionReceipt): Record<string, unknown> {
  const body = {
    decisionId: receipt.decisionId,
    actionDigest: receipt.actionDigest,
    evaluationReceiptRef: receipt.evaluationReceiptRef,
    decisionAuthorityGeneration: receipt.decisionAuthorityGeneration,
    status: receipt.status,
    ...(receipt.reason === undefined ? {} : { reason: receipt.reason }),
  };
  return { ...body, decisionDigest: computeActionDecisionReceiptDigest(body) };
}
