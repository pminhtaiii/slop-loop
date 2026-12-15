import { ApprovalServiceError } from '../approvals/service-data.ts';
import { END, START, StateGraph } from '@langchain/langgraph';
import { AsyncLocalStorageProviderSingleton } from '@langchain/core/singletons';
import { BaseCallbackHandler } from '@langchain/core/callbacks/base';
import { traceAgentStep } from '../runtime/langsmith-tracing.ts';
import { isAdmittedForProduction, type BugTask, type TaskState } from '../contracts/foundation/uc03.ts';
import { createInvestigateNode, createPatchNode, createRepairNode } from './graph-nodes.ts';
import { createVerifyNode } from './graph-verify.ts';
import { restoreVerificationEvidence } from './graph-patch-ancestry.ts';
import { addMilestone, decisionMatchesState, validateGraphInput, trustedExpectedContext } from './graph-validation.ts';
import { createAwaitFeedbackNode } from './graph-feedback.ts';
import { reloadAuthoritativeState, transitionState } from './graph-transitions.ts';
import { createDeliverNode, createIncompleteNode } from './graph-deliver.ts';
import { type Milestone } from './report.ts';
import { UC03StateAnnotation, type UC03GraphNode, type UC03GraphState } from './graph-state.ts';
import {
  attachUC03ExecutionEvidence,
  graphRecursionLimit,
  isGraphRecursionError,
  type UC03ExecutionEvidence,
  type UC03GraphConfig,
  type UC03GraphPorts,
  type UC03WorkflowResult,
} from './graph-types.ts';
import { createReviewNode } from './graph-review.ts';
import { usesCanonicalReviewerIngress } from '../foundation/reviewer.ts';
import { handlePlanRejection } from './repair.ts';
import { createEvaluationDiagnostic } from '../runtime/evaluation-diagnostics.ts';
import { diagnosticForOutcome, stageForNode } from './graph-diagnostics.ts';
import { boundReviewEnabled, restoreBoundReview } from './verification-review.ts';

export { UC03StateAnnotation };
export type { UC03ExecutionEvidence, UC03GraphConfig, UC03GraphPorts, UC03GraphState, UC03WorkflowResult };

const WORKFLOW_NODES = ['Investigate', 'AwaitPlan', 'AwaitFeedback', 'Patch', 'Verify', 'Review', 'Repair', 'Deliver', 'Incomplete'] as const;

class DisabledLangChainTracer extends BaseCallbackHandler {
  readonly name = 'langchain_tracer';

  getRunTreeWithTracingConfig(): undefined {
    return undefined;
  }
}

function step(name: 'Validate' | (typeof WORKFLOW_NODES)[number], node: UC03GraphNode): UC03GraphNode {
  return state =>
    traceAgentStep(
      name,
      () => node(state),
      update => update.terminalOutcome ?? 'COMPLETED',
    );
}

function createWorkflowApp(ports: UC03GraphPorts, config?: UC03GraphConfig) {
  const nodes = {
    startTask: async (state: TaskState) => {
      const current = await reloadAuthoritativeState(state, ports.statePort);
      if (!current.ok) throw new Error(current.reason);
      return transitionState(
        ports.statePort,
        {
          ...current.state,
          stateVersion: current.state.stateVersion + 1,
          node: 'Investigate',
          nextAction: 'investigate-baseline',
        },
        current.state.stateVersion,
      );
    },
    taskStarted: (state: TaskState, milestones: readonly Milestone[]) => addMilestone(milestones, state.taskId, state.runId, 'Validate', 'task_started', `Task ${state.taskId} validated and started`),
    Investigate: createInvestigateNode(ports, config),
    AwaitPlan: createAwaitPlanNode(ports),
    AwaitFeedback: createAwaitFeedbackNode(ports, config),
    Patch: createPatchNode(ports, config),
    Verify: createVerifyNode(ports, config),
    Review: createReviewNode(ports, config),
    Repair: createRepairNode(ports, config),
    Deliver: createDeliverNode(ports, config),
    Incomplete: createIncompleteNode(ports, config),
    Validate: async (state: UC03GraphState): ReturnType<UC03GraphNode> => {
      if (!state.task) return { terminalOutcome: 'INCOMPLETE' as const, reasons: ['Missing required task'] };
      const validation = await validateGraphInput(state.task, state.state, ports.statePort);
      if (!validation.ok) {
        return { state: undefined, terminalOutcome: validation.outcome, reasons: validation.reasons };
      }

      let authoritative = validation.state;
      const starting = authoritative.node === 'Validate';
      if (authoritative.node === 'Validate') {
        authoritative = await nodes.startTask(authoritative);
      }
      if (authoritative.node === 'NeedsInfo') {
        return { state: authoritative, terminalOutcome: 'needs-info' as const, reasons: ['Task is paused for required information'] };
      }
      if (config && boundReviewEnabled(config) && (authoritative.node === 'Review' || authoritative.node === 'Deliver') && !state.verificationResults?.length) {
        const restored = await restoreBoundReview(state.task, authoritative, ports, config);
        return restored ?? { state: authoritative, terminalOutcome: 'IMPLEMENTED_UNVERIFIED' as const, reasons: ['EVIDENCE_UNACKNOWLEDGED: TaskState-only review recovery failed'] };
      }
      if (authoritative.node === 'Verify' && (!state.baseline || !state.patchAdmission || !state.patchReceipt)) {
        const trusted = trustedExpectedContext(config, state.task, authoritative);
        const restored = trusted?.statePort ? await restoreVerificationEvidence(state.task, authoritative, trusted.statePort, ports.baselineEvidenceWriter, trusted.expectedTestFiles) : undefined;
        if (!restored) {
          return { state: authoritative, terminalOutcome: 'INCOMPLETE' as const, reasons: ['TaskState-only verification resume lacks owner-retained baseline and settled patch evidence'] };
        }
        return {
          state: authoritative,
          baseline: restored.baseline,
          patchAdmission: restored.admission,
          patchReceipt: restored.receipt,
          milestones: starting ? nodes.taskStarted(authoritative, state.milestones ?? []) : state.milestones,
        };
      }
      const milestones = starting ? nodes.taskStarted(authoritative, state.milestones ?? []) : state.milestones;
      return { state: authoritative, milestones };
    },
  };
  const workflow = new StateGraph(UC03StateAnnotation)
    .addNode('Validate', step('Validate', nodes.Validate))
    .addNode('Investigate', step('Investigate', nodes.Investigate))
    .addNode('AwaitPlan', step('AwaitPlan', nodes.AwaitPlan))
    .addNode('AwaitFeedback', step('AwaitFeedback', nodes.AwaitFeedback))
    .addNode('Patch', step('Patch', nodes.Patch))
    .addNode('Verify', step('Verify', nodes.Verify))
    .addNode('Review', step('Review', nodes.Review))
    .addNode('Repair', step('Repair', nodes.Repair))
    .addNode('Deliver', step('Deliver', nodes.Deliver))
    .addNode('Incomplete', step('Incomplete', nodes.Incomplete));

  workflow.addEdge(START, 'Validate');
  workflow.addConditionalEdges('Validate', (state: UC03GraphState) => {
    if (state.terminalOutcome) return END;
    return routeFromPersistedNode(state.state?.node);
  });
  workflow.addConditionalEdges('Investigate', (state: UC03GraphState) => {
    if (state.terminalOutcome === 'needs-info') return END;
    if (state.terminalOutcome) return 'Incomplete';
    return routeFromPersistedNode(state.state?.node, 'Incomplete');
  });
  workflow.addConditionalEdges('AwaitPlan', (state: UC03GraphState) => {
    if (state.terminalOutcome === 'pending-approval') return END;
    if (state.terminalOutcome) return 'Incomplete';
    return routeFromPersistedNode(state.state?.node, 'Incomplete');
  });
  workflow.addConditionalEdges('AwaitFeedback', (state: UC03GraphState) => {
    if (state.terminalOutcome === 'needs-info') return END;
    if (state.terminalOutcome) return 'Incomplete';
    return routeFromPersistedNode(state.state?.node, 'Incomplete');
  });
  workflow.addConditionalEdges('Patch', (state: UC03GraphState) => {
    if (state.terminalOutcome === 'pending-approval') return END;
    if (state.terminalOutcome) return 'Incomplete';
    return routeFromPersistedNode(state.state?.node, 'Incomplete');
  });
  workflow.addConditionalEdges('Verify', (state: UC03GraphState) => {
    if (state.terminalOutcome === 'pending-approval') return END;
    if (state.terminalOutcome) return 'Incomplete';
    return routeFromPersistedNode(state.state?.node, 'Incomplete');
  });
  workflow.addConditionalEdges('Review', (state: UC03GraphState) => {
    if (state.terminalOutcome) return 'Incomplete';
    return routeFromPersistedNode(state.state?.node, 'Incomplete');
  });
  workflow.addConditionalEdges('Repair', (state: UC03GraphState) => {
    if (state.terminalOutcome === 'pending-approval') return END;
    if (state.terminalOutcome) return 'Incomplete';
    return routeFromPersistedNode(state.state?.node, 'Incomplete');
  });
  workflow.addEdge('Deliver', END);
  workflow.addEdge('Incomplete', END);
  return workflow.compile();
}

function routeFromPersistedNode(node: TaskState['node'] | undefined, fallback = 'Incomplete'): string {
  return node && (WORKFLOW_NODES as readonly string[]).includes(node) ? node : fallback;
}

export type UC03WorkflowApp = ReturnType<typeof createWorkflowApp>;

export function buildUC03Graph(ports: UC03GraphPorts, config?: UC03GraphConfig): UC03WorkflowApp {
  return createWorkflowApp(ports, config);
}

export function createAwaitPlanNode(ports: UC03GraphPorts): UC03GraphNode {
  return async (state: UC03GraphState) => {
    if (!state.task || !state.state || state.state.node !== 'AwaitPlan' || !state.state.activeDecisionId || !state.state.plan) {
      return { terminalOutcome: 'INCOMPLETE' as const, reasons: ['AwaitPlan lacks the persisted decision or plan binding'] };
    }
    const current = await reloadAuthoritativeState(state.state, ports.statePort);
    if (!current.ok) return { state: state.state, terminalOutcome: 'INCOMPLETE' as const, reasons: [current.reason] };
    const decisionId = current.state.activeDecisionId;
    if (!decisionId) return { state: current.state, terminalOutcome: 'INCOMPLETE' as const, reasons: ['Current owner state no longer has an active decision'] };
    const resolved = await ports.approvalPort.resolve(decisionId);
    if (!decisionMatchesState(resolved, current.state))
      return { state: current.state, terminalOutcome: 'INCOMPLETE' as const, reasons: ['Resolved plan decision is stale or does not match current owner state'] };
    if (resolved.status === 'pending') return { state: current.state, terminalOutcome: 'pending-approval' as const };
    if (resolved.status === 'rejected') {
      const rejection = await handlePlanRejection(
        { taskId: current.state.taskId, decisionId: resolved.decisionId, rejectionReason: resolved.reason ?? 'Human rejected plan' },
        { statePort: ports.statePort, approvalPort: ports.approvalPort },
      );
      const persisted = await reloadAuthoritativeState(rejection.state, ports.statePort);
      if (!persisted.ok) return { terminalOutcome: 'INCOMPLETE' as const, reasons: [persisted.reason] };
      return {
        state: persisted.state,
        milestones: addMilestone(state.milestones ?? [], state.state.taskId, state.state.runId, 'AwaitPlan', 'plan_rejected', 'Fix plan rejected by human', 'pending'),
      };
    }
    if (!(await ports.approvalPort.validateBinding(resolved))) {
      return { state: current.state, terminalOutcome: 'INCOMPLETE' as const, reasons: ['Plan approval is not current owner authority'] };
    }
    const next: TaskState = {
      ...current.state,
      stateVersion: current.state.stateVersion + 1,
      node: 'Patch',
      nextAction: 'apply-patch',
    };
    const persisted = await transitionState(ports.statePort, next, current.state.stateVersion);
    return {
      state: persisted,
      milestones: addMilestone(state.milestones ?? [], persisted.taskId, persisted.runId, 'AwaitPlan', 'plan_approved', 'Fix plan explicitly approved', 'success'),
    };
  };
}

function classifyThrownError(error: unknown) {
  const className = error instanceof Error ? (error.constructor?.name ?? '') : '';
  const errorClass = /^[A-Z][A-Za-z0-9]{0,63}Error$/u.test(className) ? className : 'unknown';
  const fields = typeof error === 'object' && error !== null ? Object.getOwnPropertyDescriptors(error) : {};
  const code = ['reasonCode', 'code', 'outcome'].map(key => fields[key]?.value as unknown).find(value => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/u.test(value));
  return {
    approvalDeadline: error instanceof ApprovalServiceError && error.outcome === 'unavailable' && code === 'approval-operation-deadline-exceeded',
    limitation: `Thrown error class: ${errorClass}${typeof code === 'string' ? `; code: ${code}` : ''}${error instanceof ApprovalServiceError && error.operationName !== undefined && error.deadlineMs !== undefined ? `; operation: ${error.operationName}; deadlineMs: ${error.deadlineMs}` : ''}`,
  };
}

export async function runUC03Graph(task: BugTask, ports: UC03GraphPorts, config?: UC03GraphConfig, initialState?: TaskState): Promise<UC03WorkflowResult> {
  if (
    config?.mode === 'production' &&
    (!isAdmittedForProduction([ports.statePort, ports.approvalPort, ports.repositoryPort, ports.modelPort, ports.reviewerPort, ...(ports.executionGuard ? [ports.executionGuard] : [])]) ||
      !usesCanonicalReviewerIngress(ports.reviewerPort))
  ) {
    return {
      outcome: 'INCOMPLETE',
      state: null,
      reasons: ['PRODUCTION_ADMISSION_REFUSED: All effectful ports must declare real provenance and satisfy production admission; the reviewer must use the canonical accounted model ingress'],
      milestones: [],
      diagnostic: createEvaluationDiagnostic({
        stage: 'preflight',
        component: 'workflow',
        attribution: 'integration',
        attributionConfidence: 'observed',
        reasonCode: 'production-admission-refused',
        limitations: ['Refusal observes port provenance declarations only; no effectful component was exercised'],
      }),
    };
  }

  const app = buildUC03Graph(ports, config);
  try {
    const output = await AsyncLocalStorageProviderSingleton.getInstance().run(undefined, () =>
      app.invoke(
        { task, state: initialState, reasons: [], milestones: [] },
        {
          callbacks: [new DisabledLangChainTracer()],
          recursionLimit: graphRecursionLimit(config?.recursionLimit),
        },
      ),
    );
    const reportOutcome = output.finalReport?.outcome;
    const outcome = reportOutcome ?? output.terminalOutcome ?? output.state?.outcome ?? 'INCOMPLETE';
    return attachUC03ExecutionEvidence(
      {
        outcome,
        state: output.state ?? null,
        finalReport: output.finalReport,
        reasons: output.finalReport?.failureReasons ?? output.reasons ?? [],
        milestones: output.milestones ?? [],
        ...diagnosticForOutcome(output),
      },
      output,
    );
  } catch (error) {
    let current: TaskState | null = null;
    try {
      current = await ports.statePort.loadTask(task.taskId);
    } catch {
      /* No authoritative state is available. */
    }
    const outcome = current?.changedPaths.length ? 'IMPLEMENTED_UNVERIFIED' : 'INCOMPLETE';
    const exhausted = isGraphRecursionError(error);
    const { approvalDeadline, limitation } = classifyThrownError(error);
    return {
      outcome,
      state: current?.outcome === 'COMPLETED' ? null : current,
      reasons: [
        exhausted
          ? 'UC-03 route stopped at the project graph recursion limit'
          : approvalDeadline
            ? 'UC-03 route stopped at the approval operation deadline'
            : 'UC-03 route stopped after an unconfirmed owner transition',
      ],
      milestones: [],
      diagnostic: createEvaluationDiagnostic({
        stage: stageForNode(current?.node),
        component: approvalDeadline ? 'approval' : 'workflow',
        attribution: 'unknown',
        attributionConfidence: approvalDeadline ? 'observed' : 'unknown',
        reasonCode: exhausted ? 'graph-recursion-exhausted' : approvalDeadline ? 'approval-operation-deadline-exceeded' : 'unconfirmed-owner-transition',
        evidenceRefs: current ? current.evidenceRefs : [],
        limitations: [
          limitation,
          exhausted
            ? 'The finite project graph recursion allowance was exhausted; completion is withheld'
            : approvalDeadline
              ? 'The approval operation deadline elapsed; its effects and the cause of the delay are unproven'
              : 'Route stopped on a thrown failure; the failing component and its effects are unproven',
          ...(current ? [] : ['No authoritative owner state could be reloaded after the failure']),
        ],
      }),
    };
  }
}
