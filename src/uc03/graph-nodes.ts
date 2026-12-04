import { type Baseline } from '../contracts/foundation/uc03.ts';
import { investigateBaseline, prepareFixPlanAndApproval, type BaselineEvidenceCandidate } from './investigation.ts';
import type { UC03GraphConfig, UC03GraphPorts } from './graph-types.ts';
import type { UC03GraphNode, UC03GraphState } from './graph-state.ts';
import { generate, generationRefusal, generates } from './graph-generation.ts';
import { askClarification, clarificationRoundRefusal } from './clarification.ts';
import { retainClarificationBaseline, reuseClarificationBaseline } from './graph-investigation-baseline.ts';

import { addMilestone, resolveExecutionGuard, trustedExpectedContext, trustedOwnerStateMatches } from './graph-validation.ts';
import { reloadAuthoritativeState } from './graph-transitions.ts';

export { coderContextDigest, generate, generationRefusal, generates } from './graph-generation.ts';
export type { CoderGeneration, CoderPurpose } from './graph-generation.ts';
export { createPatchNode } from './graph-patch.ts';

export function createInvestigateNode(ports: UC03GraphPorts, config?: UC03GraphConfig): UC03GraphNode {
  return async (state: UC03GraphState) => {
    if (!state.task || !state.state || state.state.node !== 'Investigate') {
      return { terminalOutcome: 'INCOMPLETE' as const, reasons: ['Investigate requires authoritative task state at the Investigate node'] };
    }
    const planDetails = config?.planDetails;
    const refusal = generationRefusal(config, 'Investigate');
    if (refusal) return { terminalOutcome: 'INCOMPLETE' as const, reasons: [refusal] };
    const trustedContext = trustedExpectedContext(config, state.task, state.state);
    const guard = resolveExecutionGuard(ports, config);
    if ((!planDetails && !generates(config)) || !trustedContext || !trustedContext.statePort || !guard || !ports.hostAuthority) {
      return { terminalOutcome: 'INCOMPLETE' as const, reasons: ['Investigation requires explicit plan, host snapshot, and v0.2 admission configuration'] };
    }
    if (!(await trustedOwnerStateMatches(trustedContext, state.state))) {
      return { state: state.state, terminalOutcome: 'INCOMPLETE' as const, reasons: ['Trusted host configuration does not share the current owner task state'] };
    }

    let baselineCandidate: BaselineEvidenceCandidate;
    let retainedForClarification = false;
    // Production composition supplies generationV02. The direct controlled graph keeps its
    // injected agent under generation; that exact agent object is stable across its ask/resume
    // calls and remains an in-process-only retention key.
    const retentionKey = config?.generationV02 ?? config?.generation?.agent;
    if (state.state.clarification?.answer) {
      const retained = await reuseClarificationBaseline({
        generation: retentionKey,
        task: state.task,
        state: state.state,
        statePort: trustedContext.statePort,
        hostAuthority: ports.hostAuthority,
        expectedContext: trustedContext,
      });
      if (retained.ok) {
        baselineCandidate = retained.baseline;
        retainedForClarification = true;
      } else if (!config?.generationV02?.agentFor) {
        // Every non-service route (the legacy injected agent, the controlled fixture) permits a
        // caller-seeded answer with no prior graph invocation. Reproduce and revalidate the baseline
        // there. Only the service adapter's run-scoped selector is retained-only, so its resume never
        // reruns checks — and that refusal must not preempt the ask-path refusals below, which are
        // observable contract: the round cap and the answered-record replay.
        const baselineResult = await investigateBaseline(state.task, ports.repositoryPort, ports.hostAuthority, {
          ...trustedContext,
          executionGuard: guard,
          statePort: trustedContext.statePort,
        });
        if (baselineResult.status !== 'reproduced' || !baselineResult.baseline) {
          return {
            state: state.state,
            terminalOutcome: 'INCOMPLETE' as const,
            reasons: [`Baseline investigation failed: ${baselineResult.status}${baselineResult.reason ? ` (${baselineResult.reason})` : ''}`],
          };
        }
        baselineCandidate = baselineResult.baseline;
        // Mirror the fresh branch: this route reproduced under the same generation key, so a later
        // ask in the same round cap must find retained evidence rather than refuse the pause.
        retainedForClarification = retainClarificationBaseline(retentionKey, state.task, state.state, baselineCandidate);
      } else {
        return { state: state.state, terminalOutcome: 'INCOMPLETE' as const, reasons: [retained.reason] };
      }
    } else {
      const baselineResult = await investigateBaseline(state.task, ports.repositoryPort, ports.hostAuthority, {
        ...trustedContext,
        executionGuard: guard,
        statePort: trustedContext.statePort,
      });
      if (baselineResult.status !== 'reproduced' || !baselineResult.baseline) {
        return {
          state: state.state,
          terminalOutcome: 'INCOMPLETE' as const,
          reasons: [`Baseline investigation failed: ${baselineResult.status}${baselineResult.reason ? ` (${baselineResult.reason})` : ''}`],
        };
      }
      baselineCandidate = baselineResult.baseline;
      retainedForClarification = retainClarificationBaseline(retentionKey, state.task, state.state, baselineCandidate);
    }
    const postBaseline = await reloadAuthoritativeState(state.state, ports.statePort, { allowAccountingChange: true });
    if (!postBaseline.ok) return { state: state.state, terminalOutcome: 'INCOMPLETE' as const, reasons: [postBaseline.reason] };

    // A generated plan is bound to the post-baseline owner state, so the admission reserves against
    // the same version the proposal is written into.
    let suppliedPlan = planDetails;
    let ownerState = postBaseline.state;
    if (suppliedPlan === undefined && config !== undefined) {
      const generated = await generate(config, state.task, postBaseline.state, 'propose-plan', []);
      if (!generated.ok)
        return { state: postBaseline.state, terminalOutcome: generated.reason.startsWith('HUMAN_WAIT') ? ('needs-info' as const) : ('INCOMPLETE' as const), reasons: [generated.reason] };
      if (generated.proposal.kind === 'request-info') {
        if (!retainedForClarification)
          return { state: postBaseline.state, terminalOutcome: 'INCOMPLETE' as const, reasons: ['Clarification cannot pause without an active run-scoped baseline candidate'] };
        // The claim committed the coder reservations without bumping stateVersion, as for the plan write.
        const postClaim = await reloadAuthoritativeState(postBaseline.state, ports.statePort, { allowAccountingChange: true });
        if (!postClaim.ok) return { state: postBaseline.state, terminalOutcome: 'INCOMPLETE' as const, reasons: [postClaim.reason] };
        // Rounds are exhausted: refuse here, so the producer's throw never becomes an unconfirmed transition.
        const roundRefusal = clarificationRoundRefusal(postClaim.state, generated.proposal);
        if (roundRefusal !== undefined) return { state: postClaim.state, terminalOutcome: 'INCOMPLETE' as const, reasons: [roundRefusal] };
        const asked = await askClarification({ statePort: ports.statePort, prior: postClaim.state, proposal: generated.proposal });
        // A replayed ask on an already-answered record leaves no open question, so it cannot be a pause.
        // It also cannot return without an outcome: the replay leaves `node` at Investigate, so the edge
        // would route straight back here and re-run this model turn on every lap until the runner's own
        // step limit stops it. `round` is unchanged on a replay, so the section 8 cap does not bound that.
        if (asked.replayed && asked.state.clarification?.answer)
          return {
            state: asked.state,
            terminalOutcome: 'INCOMPLETE' as const,
            reasons: ['The clarification record already answers this ask, so no question is open to pause on'],
          };
        return { state: asked.state, terminalOutcome: 'needs-info' as const, reasons: ['Task paused on a bound coder question'], baselineCandidate };
      }
      if (generated.proposal.kind !== 'propose-plan')
        return { state: postBaseline.state, terminalOutcome: 'INCOMPLETE' as const, reasons: [`Expected a plan proposal, received ${generated.proposal.kind}`] };
      // The claim committed the coder reservations without bumping stateVersion; the plan write must
      // carry those ledgers, so reload rather than trusting the pre-claim snapshot.
      const postClaim = await reloadAuthoritativeState(postBaseline.state, ports.statePort, { allowAccountingChange: true });
      if (!postClaim.ok) return { state: postBaseline.state, terminalOutcome: 'INCOMPLETE' as const, reasons: [postClaim.reason] };
      ownerState = postClaim.state;
      suppliedPlan = {
        diagnosis: generated.proposal.diagnosis,
        strategy: generated.proposal.strategy,
        suspectedCauseLocations: generated.proposal.suspectedLocations,
        scopedChanges: generated.proposal.scopedPaths,
      };
    }

    let milestones = addMilestone(
      state.milestones ?? [],
      state.state.taskId,
      state.state.runId,
      'Investigate',
      'investigation_completed',
      'Baseline reproduced and test protection digest computed',
      'success',
    );
    const planResult = await prepareFixPlanAndApproval(
      ownerState,
      baselineCandidate,
      {
        repository: ports.repositoryPort,
        state: ports.statePort,
        approval: ports.approvalPort,
        baselineEvidenceWriter: ports.baselineEvidenceWriter,
        model: ports.modelPort,
        host: ports.hostAuthority,
        config: ports.configPort,
      },
      suppliedPlan,
    );
    milestones = addMilestone(milestones, state.state.taskId, state.state.runId, 'Investigate', 'plan_proposed', `Fix plan proposal finished with ${planResult.outcome}`, 'info');
    if (!planResult.state) {
      return { state: state.state, terminalOutcome: 'INCOMPLETE' as const, reasons: [planResult.reason ?? 'Plan preparation did not persist owner state'], milestones };
    }
    const persisted = await reloadAuthoritativeState(planResult.state, ports.statePort);
    if (!persisted.ok) return { state: state.state, terminalOutcome: 'INCOMPLETE' as const, reasons: [persisted.reason], milestones };
    if (planResult.outcome === 'rejected') {
      if (persisted.state.node === 'AwaitFeedback') return { state: persisted.state, milestones };
      return { state: persisted.state, terminalOutcome: 'INCOMPLETE' as const, reasons: [planResult.reason ?? 'Plan was rejected'], milestones };
    }
    if (planResult.outcome === 'approved') {
      milestones = addMilestone(milestones, state.state.taskId, state.state.runId, 'AwaitPlan', 'plan_approved', 'Fix plan explicitly approved', 'success');
    }

    const baselineRef = planResult.plan?.baselineRef;
    if (!baselineRef) return { state: persisted.state, terminalOutcome: 'INCOMPLETE' as const, reasons: ['Persisted baseline reference is missing'], milestones };
    const baseline: Baseline = {
      evidenceId: baselineRef,
      repositorySnapshotDigest: baselineCandidate.repositorySnapshotDigest,
      checkSetDigest: baselineCandidate.checkSetDigest,
      reproductionFailureSignature: baselineCandidate.reproductionFailureSignature,
      checkResults: baselineCandidate.checkResults,
      testProtectionDigest: baselineCandidate.testProtectionDigest,
    };
    return { state: persisted.state, baseline, milestones };
  };
}

export { createRepairNode } from './graph-repair.ts';
