/** Repair graph node: retained exact proposals, owner admission and settled receipt validation. */
import { validateRepositoryAdmissionV02 } from '../contracts/foundation/uc03.ts';
import { checkAccounting, failureRefs } from './repair-types.ts';
import { repairFailureEvidence } from './repair-failure-evidence.ts';
import { createRepairActionId, createTrustedRepairContext, executeRepair } from './repair.ts';
import type { UC03GraphConfig, UC03GraphPorts } from './graph-types.ts';
import type { UC03GraphNode, UC03GraphState } from './graph-state.ts';
import { generate, generationRefusal, generates } from './graph-generation.ts';
import { currentPlanBindingDigest, resolveExecutionGuard, samePaths, trustedExpectedContext, validSettledPatchEvidence } from './graph-validation.ts';
import { reloadAuthoritativeState, transitionState } from './graph-transitions.ts';

export function createRepairNode(ports: UC03GraphPorts, config?: UC03GraphConfig): UC03GraphNode {
  const run: UC03GraphNode = async (state: UC03GraphState) => {
    if (!state.task || !state.state || state.state.node !== 'Repair') return { terminalOutcome: 'INCOMPLETE' as const };
    const refusal = generationRefusal(config, 'Repair');
    if (refusal) return { terminalOutcome: 'INCOMPLETE' as const, reasons: [refusal] };
    const current = await reloadAuthoritativeState(state.state, ports.statePort);
    if (!current.ok) return { state: state.state, terminalOutcome: 'INCOMPLETE' as const, reasons: [current.reason] };
    const retained = await config?.retainedPatch?.(state.task, current.state);
    if (retained?.outcome === 'pending-approval') return { state: current.state, terminalOutcome: 'pending-approval' as const };
    if (retained?.outcome === 'unavailable') return { state: current.state, terminalOutcome: 'IMPLEMENTED_UNVERIFIED' as const, reasons: [retained.reason] };
    const failures = retained?.outcome === 'retained' ? (retained.request.failureEvidence ?? []) : (state.failureEvidence ?? []);
    const retainedRefs = failureRefs(failures);
    let repairPatch =
      retained?.outcome === 'retained'
        ? { diff: retained.request.patchContent, affectedPaths: retained.request.targetPaths, evidenceRefs: retainedRefs.evidence, diagnosticRefs: retainedRefs.diagnostics }
        : config?.repairPatch;
    let ownerState = current.state;
    if (config && repairPatch === undefined && generates(config)) {
      const accounting = checkAccounting(current.state);
      if (!accounting.ok) return { state: current.state, terminalOutcome: 'INCOMPLETE' as const, reasons: [accounting.reason] };
      const generated = await generate(config, state.task, current.state, 'propose-repair', repairFailureEvidence(state.task, failures, current.state.repositoryRevisionDigest));
      if (!generated.ok) return { state: current.state, terminalOutcome: generated.reason.startsWith('HUMAN_WAIT') ? ('needs-info' as const) : ('INCOMPLETE' as const), reasons: [generated.reason] };
      if (generated.proposal.kind !== 'propose-patch')
        return { state: current.state, terminalOutcome: 'INCOMPLETE' as const, reasons: [`Expected a repair proposal, received ${generated.proposal.kind}`] };
      // As in the patch node: the coder claim moved the ledgers, not the state version.
      const postClaim = await reloadAuthoritativeState(current.state, ports.statePort, { allowAccountingChange: true });
      if (!postClaim.ok) return { state: current.state, terminalOutcome: 'INCOMPLETE' as const, reasons: [postClaim.reason] };
      ownerState = postClaim.state;
      const refs = failureRefs(failures);
      repairPatch = { diff: generated.proposal.diff, affectedPaths: generated.proposal.targetPaths, evidenceRefs: refs.evidence, diagnosticRefs: refs.diagnostics };
    }
    if (!config || !repairPatch) {
      const outcome: 'IMPLEMENTED_UNVERIFIED' | 'INCOMPLETE' = ownerState.changedPaths.length ? 'IMPLEMENTED_UNVERIFIED' : 'INCOMPLETE';
      const next = { ...ownerState, stateVersion: ownerState.stateVersion + 1, node: 'Incomplete' as const, outcome, nextAction: 'halt-no-repair-proposal' };
      const persisted = await transitionState(ports.statePort, next, ownerState.stateVersion);
      return { state: persisted, terminalOutcome: outcome, reasons: ['No repair patch proposal provided'] };
    }
    const expected = trustedExpectedContext(config, state.task, ownerState);
    const guard = resolveExecutionGuard(ports, config),
      source = config.admissionContext;
    if (!expected?.statePort || !guard || !source) {
      const outcome: 'IMPLEMENTED_UNVERIFIED' | 'INCOMPLETE' = ownerState.changedPaths.length ? 'IMPLEMENTED_UNVERIFIED' : 'INCOMPLETE';
      const next = { ...ownerState, stateVersion: ownerState.stateVersion + 1, node: 'Incomplete' as const, outcome, nextAction: 'halt-missing-repair-admission' };
      const persisted = await transitionState(ports.statePort, next, ownerState.stateVersion);
      return { state: persisted, terminalOutcome: outcome, reasons: ['Repair requires current v0.2 admission and finite owner configuration'] };
    }
    const actionId = createRepairActionId(ownerState, failures);
    if (!actionId) return { state: ownerState, terminalOutcome: 'IMPLEMENTED_UNVERIFIED' as const, reasons: ['Repair requires current actionable failure evidence'] };
    const admission =
      typeof source === 'function'
        ? await source({ task: state.task, state: ownerState, patchContent: repairPatch.diff, targetPaths: repairPatch.affectedPaths, actionId, failureEvidence: failures })
        : source;
    if (!admission) return { state: ownerState, terminalOutcome: 'IMPLEMENTED_UNVERIFIED' as const, reasons: ['Owner did not issue a repair admission for the current task state'] };
    if ('outcome' in admission) return { state: ownerState, terminalOutcome: 'pending-approval' as const };
    const validated = validateRepositoryAdmissionV02(admission.context, admission.trustedContext);
    if (
      !validated.ok ||
      validated.value.runnableNode !== 'Repair' ||
      validated.value.planApplicability !== 'approved-plan' ||
      validated.value.action.kind !== 'apply_patch' ||
      validated.value.action.actionId !== actionId ||
      validated.value.action.patchContent !== repairPatch.diff ||
      !samePaths(validated.value.action.targetPaths, repairPatch.affectedPaths) ||
      validated.value.canonicalRevision !== ownerState.repositoryRevisionDigest ||
      validated.value.expectedTaskStateVersion !== ownerState.stateVersion ||
      validated.value.planDecisionRef !== ownerState.plan?.decisionRef ||
      validated.value.planBindingDigest !== currentPlanBindingDigest(state.task, ownerState)
    ) {
      return { state: ownerState, terminalOutcome: 'IMPLEMENTED_UNVERIFIED' as const, reasons: ['Repair admission does not bind the current owner state and exact repair patch'] };
    }
    const before = await reloadAuthoritativeState(ownerState, ports.statePort);
    if (!before.ok) return { state: ownerState, terminalOutcome: 'IMPLEMENTED_UNVERIFIED' as const, reasons: [before.reason] };
    const trustedRepairContext = createTrustedRepairContext(ownerState, failures, validated.value);
    if (!trustedRepairContext) return { state: ownerState, terminalOutcome: 'IMPLEMENTED_UNVERIFIED' as const, reasons: ['Repair evidence cannot be bound to the current owner state'] };
    const result = await executeRepair(
      { taskId: ownerState.taskId, failureEvidence: failures, repairPatch, actionId, admissionContext: validated.value },
      {
        statePort: expected.statePort,
        repositoryPort: ports.repositoryPort,
        executionGuard: guard,
        approvalPort: ports.approvalPort,
        admissionContext: validated.value,
        trustedRepairContext,
        trustedTransitionContext: config.trustedTransitionContext,
      },
    );
    if (!result.state) return { state: state.state, terminalOutcome: 'INCOMPLETE' as const, reasons: result.reasons };
    const persisted = await reloadAuthoritativeState(result.state, ports.statePort);
    if (!persisted.ok) return { state: state.state, terminalOutcome: 'INCOMPLETE' as const, reasons: [persisted.reason] };
    if (result.outcome !== 'REPAIR_PREPARED' || !result.executionReceipt) {
      return {
        state: persisted.state,
        patchAdmission: undefined,
        patchReceipt: undefined,
        terminalOutcome: 'IMPLEMENTED_UNVERIFIED' as const,
        reasons: result.reasons.length ? result.reasons : ['Repair owner settlement receipt is missing'],
      };
    }
    const nextEvidence: UC03GraphState = { ...state, state: persisted.state, patchAdmission: admission, patchReceipt: result.executionReceipt };
    if (!validSettledPatchEvidence(nextEvidence, state.task, persisted.state)) {
      return {
        state: persisted.state,
        patchAdmission: undefined,
        patchReceipt: undefined,
        terminalOutcome: 'IMPLEMENTED_UNVERIFIED' as const,
        reasons: ['Repair owner settlement receipt does not bind the latest revision'],
      };
    }
    return { state: persisted.state, patchAdmission: admission, patchReceipt: result.executionReceipt };
  };
  return async state => ({ patchAdmission: undefined, patchReceipt: undefined, ...(await run(state)) });
}
