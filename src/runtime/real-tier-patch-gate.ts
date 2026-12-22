/** Real action requests and exact, host-held patch continuation; no executor or competing store. */
import { computeCanonicalSha256, type ActionDecisionReceiptV02, type ApplyPatchAction } from '../contracts/foundation/uc03.ts';
import { computeActionDecisionReceiptDigest, type ActionDecisionReceipt } from '../contracts/approvals/contracts.ts';
import type { PolicyFactsV02 } from '../approvals/policy.ts';
import type { UC03GraphConfig, UC03PatchAdmissionRequest, UC03PatchPending } from '../uc03/graph-types.ts';
import type { HostActionContext } from './host-action-context.ts';
import type { RealTierBoundOwners } from './real-tier-owners.ts';
import { approvedPlanBindingDigest } from './real-tier-verify-admission.ts';
import { bindRealTierActionDecision } from './real-tier-plan-context.ts';

interface Retained {
  readonly key: string;
  readonly request: UC03PatchAdmissionRequest;
  readonly action: ApplyPatchAction;
  decisionId: string;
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
      if (pending.control.mode === 'waiting' && pending.decisionId === retained.decisionId) {
        return { outcome: 'pending-approval', decisionId: retained.decisionId };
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
  const retained = prior?.key === key ? prior : { key, request: structuredClone(request), action: structuredClone(action), decisionId: action.actionId, requested: false };
  const requested = retained.requested;
  let decisionId = retained.decisionId;
  const elements = {
    action: 'Apply the exact inspected patch',
    necessity: request.state.plan?.strategy ?? 'Implement the approved repair plan',
    targets: [...action.targetPaths],
    consequences: 'Risk: HIGH. Changes the listed repository files; dependency or configuration behavior may change',
    verificationStatus: 'Patch has not executed; existing plan baseline is retained and post-patch verification is pending',
  };
  await source.register({ action, facts, elements });
  const options = { planApplicability: 'approved-plan' as const, planBindingDigest: facts.planBindingDigest ?? '', planDecisionRef: facts.planDecisionRef ?? '' };
  const evaluation = await owners.approvalService.evaluatePolicy(action, options);
  if (evaluation.result !== 'APPROVAL_REQUIRED') return { evaluation };
  proposals.set(owners, retained);
  if (requested) {
    const resolved = await owners.approvalService.resolve(decisionId);
    if (resolved.status === 'approved' && (await owners.approvalService.validateBinding(resolved))) {
      const decision = await owners.approvalService.issueActionDecision(resolved.decisionId, evaluation.receiptId);
      return { evaluation, decision };
    }
    if (resolved.status !== 'rejected') throw new Error('PATCH_DECISION_NOT_CURRENT');
    const current = await owners.approvalService.list(facts.taskId);
    if (current.control.mode !== 'runnable') throw new Error('PATCH_DECISION_NOT_CURRENT');
    let directed = false;
    const first = await owners.approvalService.history(facts.taskId, 1);
    for (let page = 1; page <= first.pageCount; page++) {
      const history = page === 1 ? first : await owners.approvalService.history(facts.taskId, page);
      const entries: unknown = JSON.parse(history.content);
      if (!Array.isArray(entries)) throw new Error('PATCH_DIRECTION_REQUIRED');
      directed ||= entries.some(
        entry =>
          typeof entry === 'object' &&
          entry !== null &&
          entry.kind === 'direction' &&
          entry.taskId === facts.taskId &&
          entry.safeScopeRef === action.actionId &&
          (entry.direction === 'resume' || entry.direction === 'revise') &&
          entry.expectedVersion === current.control.version - 1 &&
          entry.expectedEpoch === current.control.epoch - 1,
      );
    }
    if (!directed) throw new Error('PATCH_DIRECTION_REQUIRED');
    decisionId = `patch-decision-${computeCanonicalSha256([resolved.decisionId, current.control.version, current.control.epoch]).slice(7)}`;
    await bindRealTierActionDecision(owners.contextSource, facts.taskId, action.actionId, decisionId);
    if (retained.decisionId === resolved.decisionId) {
      retained.decisionId = decisionId;
      retained.requested = false;
    } else if (retained.decisionId !== decisionId) throw new Error('PATCH_DECISION_NOT_CURRENT');
  }
  const pending = await owners.approvalService.requestDecision({
    decisionId,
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
  if (retained.decisionId === pending.decisionId) retained.requested = true;
  return { outcome: 'pending-approval', decisionId: pending.decisionId };
}

/** Canonical repository admission carries the existing v0.2 action decision body, without the companion schema tag. */
export function repositoryActionDecision(receipt: ActionDecisionReceipt): ActionDecisionReceiptV02 {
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
