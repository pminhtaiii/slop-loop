/**
 * UC-03 Verified Code Repair - Unit Tests for Gated LangGraph Route & CLI
 *
 * Owned path: tests/runtime/unit/uc03-graph.test.ts
 * Feature: specs/001-verified-code-repair
 * Task: T026 (wire gated LangGraph route and thin entry point)
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { spawnSync } from 'node:child_process';

import {
  computeActionDigest,
  computeCanonicalSha256,
  computeCheckSetDigest,
  computeRequestContentDigest,
  type Baseline,
  type ApprovalBindingContext,
  type ApprovalBinding,
  type ApprovalPort,
  type ContextualApprovalVerifierV02,
  type BugTask,
  type ClaimReceiptV02,
  type FixPlan,
  type ProviderAdmissionContextV02,
  type RepositoryAdmissionContextV02,
  type ProviderRequest,
  type ProviderPricingIdentityV02,
  type PolicyAuthorityRefV02,
  type ReviewResult,
  type SourceEvidence,
  type StateTransitionOptions,
  type TaskState,
  type VerificationResult,
  validateStateTransition,
  validateRepositoryAdmissionV02,
} from '../../../src/contracts/foundation/uc03.ts';
import { createAwaitPlanNode, runUC03Graph, type UC03GraphConfig, type UC03GraphPorts, type UC03GraphState } from '../../../src/uc03/graph.ts';
import { createAwaitFeedbackNode } from '../../../src/uc03/graph-feedback.ts';
import { currentPlanBindingDigest, validSettledPatchEvidence } from '../../../src/uc03/graph-validation.ts';
import { createRepairNode } from '../../../src/uc03/graph-nodes.ts';
import { runUC03Cli } from '../../../src/cli/uc03.ts';
import { createCoderAgentV02 } from '../../../src/uc03/agent.ts';
import { computeContextDigest } from '../../../src/foundation/model.ts';
import type { CoderBudget, UC03CoderAdmission } from '../../../src/uc03/agent-types.ts';
import {
  createFixtureBugTask,
  createFixtureCheckDefinition,
  createFixtureExecutorIdentityV02,
  createFixturePolicyAuthorityRefV02,
  createFixtureProviderAdmissionReceiptV02,
} from '../support/uc03/port-fixtures.ts';
import { createGraphRepositoryPort, createGraphTaskState, seedGraphTaskState } from '../support/uc03/graph-fixtures.ts';
import {
  createTestApprovalBinding,
  createTestProviderAdmissionContextV02,
  createTestProviderAdmissionTrustedContextV02,
  createTestProviderOutcomeReceiptV02,
  createTestProviderRequest,
  createTestRepositoryAdmissionContextV02,
  createTestRepositoryCommandAdmissionContextV02,
  createTestRepositoryAdmissionTrustedContextV02,
} from '../support/uc03/state-fixtures.ts';
import { FakeRepositoryPort } from '../support/uc03/fake-repository.ts';
import { MemoryStatePortV02 } from '../support/uc03/memory-state.ts';
import { ScriptedApprovalPort } from '../support/uc03/scripted-approval.ts';
import { ScriptedModelPort, ScriptedModelPortV02 } from '../support/uc03/scripted-model.ts';
import { createRuntimeReviewer, reviewerContextDigest } from '../../../src/foundation/reviewer.ts';
import type {
  TrustedHostPort,
  TrustedHostSnapshot,
  TrustedHostSnapshotRequest,
  TrustedHostExpectedContext,
  BaselineEvidenceWriter,
  BaselineEvidenceWriteRequest,
  BaselineEvidenceAcknowledgement,
} from '../../../src/uc03/investigation.ts';
import { computeTestProtectionDigest } from '../../../src/uc03/investigation.ts';
import { createExecutionGuardV02 } from '../../../src/foundation/execution-guard.ts';
import { transitionState } from '../../../src/uc03/graph-transitions.ts';

function createMockHostAuthority(expectedTestFileContent = 'def test_divide(): pass\n'): TrustedHostPort {
  return {
    async loadSnapshot(request: TrustedHostSnapshotRequest): Promise<TrustedHostSnapshot> {
      const testFilePath = 'tests/test_calculator.py';
      return {
        taskId: request.taskId,
        workspaceId: request.workspaceId,
        repositoryId: request.repositoryId,
        currentRevision: request.expectedRevisionDigest,
        checkSetDigest: request.expectedCheckSetDigest,
        testFiles: [
          {
            path: testFilePath,
            content: expectedTestFileContent,
          },
        ],
        expectedTestFiles: request.expectedTestFiles,
      };
    },
  };
}

function createMockBaselineEvidenceWriter(onPersist?: (request: BaselineEvidenceWriteRequest) => void): BaselineEvidenceWriter {
  const records = new Map<string, { readonly content: BaselineEvidenceWriteRequest['content']; readonly acknowledgement: BaselineEvidenceAcknowledgement }>();
  return {
    async persistBaselineEvidence(request: BaselineEvidenceWriteRequest): Promise<BaselineEvidenceAcknowledgement> {
      onPersist?.(request);
      const { content } = request;
      const acknowledgement: BaselineEvidenceAcknowledgement = {
        evidenceId: `uc04://baseline/${content.taskId}/1`,
        taskId: content.taskId,
        workspaceId: content.workspaceId,
        repositoryId: content.repositoryId,
        contentDigest: request.contentDigest,
        repositorySnapshotDigest: content.repositorySnapshotDigest,
        criteriaDigest: content.criteriaDigest,
        checkSetDigest: content.checkSetDigest,
        testProtectionDigest: content.testProtectionDigest,
        reproductionCheckId: content.reproductionCheckId,
        expectedPassingCheckIds: content.expectedPassingCheckIds,
        expectedTestFiles: content.expectedTestFiles,
        requiredCheckIds: content.requiredChecks.map(c => c.checkId),
      };
      records.set(`${content.taskId}\0${content.workspaceId}\0${content.repositoryId}\0${acknowledgement.evidenceId}`, {
        content: structuredClone(content),
        acknowledgement: structuredClone(acknowledgement),
      });
      return acknowledgement;
    },
    async loadBaselineEvidence(taskId, workspaceId, repositoryId, evidenceId) {
      const record = records.get(`${taskId}\0${workspaceId}\0${repositoryId}\0${evidenceId}`);
      return record ? structuredClone(record) : null;
    },
  };
}

interface ControllableApprovalPort extends ApprovalPort {
  setDecision(d: 'approved' | 'pending' | 'rejected'): void;
}

interface ContextualControllableApprovalPort extends ControllableApprovalPort, ContextualApprovalVerifierV02 {
  scriptDecision(binding: ApprovalBinding, generation?: number): void;
  getRecordedBindings(): readonly ApprovalBinding[];
  setV02AuthorityRef(authority: PolicyAuthorityRefV02 | undefined): void;
}

function createControllableApprovalPort(initialDecision: 'approved' | 'pending' | 'rejected' = 'approved'): ControllableApprovalPort {
  let currentDecision = initialDecision;
  let currentBinding: ApprovalBinding | undefined;
  return {
    provenance: 'mock' as const,
    setDecision(d: 'approved' | 'pending' | 'rejected') {
      currentDecision = d;
    },
    async classify() {
      return 'APPROVAL_REQUIRED' as const;
    },
    async requestDecision(binding: ApprovalBinding): Promise<ApprovalBinding> {
      currentBinding = binding;
      return {
        ...binding,
        status: currentDecision,
        ...(currentDecision === 'rejected' ? { reason: 'explicit rejection' } : {}),
      };
    },
    async validateBinding(binding: ApprovalBinding): Promise<boolean> {
      return currentDecision === 'approved' && binding.status === 'approved' && currentBinding?.decisionId === binding.decisionId;
    },
    async resolve(decisionId: string): Promise<ApprovalBinding> {
      if (!currentBinding || currentBinding.decisionId !== decisionId) throw new Error('Decision binding was not persisted by the approval owner');
      return {
        ...currentBinding,
        status: currentDecision,
        ...(currentDecision === 'rejected' ? { reason: 'explicit rejection' } : {}),
      };
    },
  };
}

function createContextualApprovalPort(initialBinding: ApprovalBinding, currentContext: ApprovalBindingContext, authorityRef: PolicyAuthorityRefV02): ContextualControllableApprovalPort {
  const issuer = new ScriptedApprovalPort({ decisions: [initialBinding], currentContext, v02AuthorityRef: authorityRef });
  return {
    provenance: 'mock',
    setDecision(status) {
      const current = issuer.getRecordedBindings().at(-1) ?? initialBinding;
      issuer.scriptDecision({ ...current, status });
    },
    classify: action => issuer.classify(action),
    requestDecision: binding => issuer.requestDecision(binding),
    validateBinding: binding => issuer.validateBinding(binding),
    resolve: decisionId => issuer.resolve(decisionId),
    scriptDecision: (binding, generation) => issuer.scriptDecision(binding, generation),
    getRecordedBindings: () => issuer.getRecordedBindings(),
    setV02AuthorityRef: authority => issuer.setV02AuthorityRef(authority),
    resolvePlanDecisionInContext: (decisionId, context) => issuer.resolvePlanDecisionInContext(decisionId, context),
  };
}

interface ControllableReviewerPort {
  readonly provenance: 'mock' | 'real';
  review(task: BugTask, diff: string, evidence: readonly SourceEvidence[], request: ProviderRequest, admission: ProviderAdmissionContextV02, claim: ClaimReceiptV02): Promise<ReviewResult>;
  setStatus(s: 'accepted' | 'findings'): void;
}

function createControllableReviewerPort(repositoryPort: FakeRepositoryPort, statePort: MemoryStatePortV02, initialStatus: 'accepted' | 'findings' = 'accepted'): ControllableReviewerPort {
  let currentStatus = initialStatus;
  return {
    provenance: 'mock' as const,
    setStatus(s: 'accepted' | 'findings') {
      currentStatus = s;
    },
    async review(task: BugTask, diff: string, _evidence, request: ProviderRequest, admission: ProviderAdmissionContextV02, claim?: ClaimReceiptV02): Promise<ReviewResult> {
      // The graph no longer preclaims: this mock stands in for the model boundary, which claims for itself.
      const effectiveClaim = claim ?? (await statePort.claim(admission));
      if (!effectiveClaim.claimId) throw new Error('Persisted reviewer allowance was not supplied by the route');
      const attempt = await statePort.beginAttempt(effectiveClaim.claimId, createFixtureExecutorIdentityV02({ payloadDigest: computeRequestContentDigest(request) }));
      if (!attempt.attemptId) throw new Error('Persisted reviewer attempt was refused');
      const outcome = await statePort.recordOutcome(createTestProviderOutcomeReceiptV02(effectiveClaim, attempt, admission));
      if (outcome.outcome !== 'settled') throw new Error('Persisted reviewer allowance did not settle');
      return {
        reviewId: `review-${request.providerRequestId}`,
        status: currentStatus,
        repoDigest: repositoryPort.currentRevision,
        diffDigest: computeCanonicalSha256(diff || ''),
        checkSetDigest: computeCheckSetDigest(task.requiredChecks),
        reviewerRoleConfigId: admission.providerIdentity.configId,
        iterationReservationRef: request.reservationRef,
        findings:
          currentStatus === 'findings'
            ? [
                {
                  file: 'src/calculator.py',
                  line: 2,
                  side: 'new',
                  severity: 'error',
                  message: 'Zero check missing',
                },
              ]
            : [],
      };
    },
  };
}

const ROUTE_PLAN_DETAILS = {
  diagnosis: 'The divide implementation lacks a zero denominator guard.',
  strategy: 'Reject a zero denominator before division.',
  suspectedCauseLocations: ['src/calculator.py'],
  scopedChanges: ['src/calculator.py'],
  decisionRef: 'decision-route-test-001',
} as const;

function createGraphState(input: {
  task: BugTask;
  state: TaskState;
  baseline?: Baseline;
  failureEvidence?: readonly (VerificationResult | ReviewResult)[];
  patchAdmission?: UC03GraphState['patchAdmission'];
  patchReceipt?: UC03GraphState['patchReceipt'];
}): UC03GraphState {
  return {
    task: input.task,
    state: input.state,
    baseline: input.baseline,
    verificationResults: [],
    reviewResult: undefined,
    reviewRequest: undefined,
    patchAdmission: input.patchAdmission,
    patchReceipt: input.patchReceipt,
    failureEvidence: input.failureEvidence ?? [],
    finalReport: undefined,
    reasons: [],
    terminalOutcome: undefined,
    milestones: [],
  };
}

function createPlanApprovalContext(task: BugTask): Readonly<
  Record<
    number,
    NonNullable<StateTransitionOptions['trusted']> & {
      readonly approval?: { readonly binding: ApprovalBinding; readonly freshness: ApprovalBindingContext };
    }
  >
> {
  const state = createGraphTaskState(task);
  const baselineRef = `uc04://baseline/${task.taskId}/1`;
  const evidenceRefs = [baselineRef];
  const checkSetDigest = computeCheckSetDigest(task.requiredChecks);
  const strategyDigest = computeCanonicalSha256(ROUTE_PLAN_DETAILS.strategy);
  const action = {
    actionId: ROUTE_PLAN_DETAILS.decisionRef,
    kind: 'approve_fix_plan' as const,
    planVersion: state.planVersion,
    strategyDigest,
    diagnosisEvidenceRefs: evidenceRefs,
    checkSetDigest,
  };
  const digest = computeCanonicalSha256(action);
  const binding = createTestApprovalBinding({
    decisionId: ROUTE_PLAN_DETAILS.decisionRef,
    actionKind: 'fix_plan',
    normalizedActionDigest: digest,
    taskId: task.taskId,
    workspaceId: state.workspaceId,
    repositoryRevisionDigest: task.initialRevisionDigest,
    policyId: task.configId,
    policyVersion: task.configVersion,
    planVersion: state.planVersion,
    strategyDigest,
    baselineRef,
    evidenceRefs,
    criteriaDigest: computeCanonicalSha256(task.acceptanceCriteria),
    checkSetDigest,
    status: 'approved',
  });
  const freshness: ApprovalBindingContext = {
    currentTaskId: task.taskId,
    currentWorkspaceId: state.workspaceId,
    currentRepositoryRevisionDigest: task.initialRevisionDigest,
    currentPolicyId: task.configId,
    currentPolicyVersion: task.configVersion,
    currentNormalizedActionDigest: digest,
    currentPlanVersion: state.planVersion,
    currentStrategyDigest: strategyDigest,
    currentBaselineRef: baselineRef,
    currentEvidenceRefs: evidenceRefs,
    currentCriteriaDigest: computeCanonicalSha256(task.acceptanceCriteria),
    currentCheckSetDigest: checkSetDigest,
  };
  return { 3: { approval: { binding, freshness } } };
}

test('Mock route approval fixture binds its transition to the exact generated plan', () => {
  const task = createFixtureBugTask();
  const initial = createGraphTaskState(task);
  const baselineRef = `uc04://baseline/${task.taskId}/1`;
  const plan: FixPlan = {
    planVersion: initial.planVersion,
    diagnosis: ROUTE_PLAN_DETAILS.diagnosis,
    suspectedCauseLocations: ROUTE_PLAN_DETAILS.suspectedCauseLocations,
    evidenceRefs: [baselineRef],
    strategy: ROUTE_PLAN_DETAILS.strategy,
    scopedChanges: ROUTE_PLAN_DETAILS.scopedChanges,
    checkSetDigest: computeCheckSetDigest(task.requiredChecks),
    baselineRef,
    strategyDigest: computeCanonicalSha256(ROUTE_PLAN_DETAILS.strategy),
    decisionRef: ROUTE_PLAN_DETAILS.decisionRef,
  };
  const current: TaskState = {
    ...initial,
    stateVersion: 2,
    node: 'AwaitPlan',
    plan,
    activeDecisionId: ROUTE_PLAN_DETAILS.decisionRef,
    evidenceRefs: [baselineRef],
  };
  const next: TaskState = { ...current, stateVersion: 3, node: 'Patch', nextAction: 'apply-patch' };
  const trusted = createPlanApprovalContext(task)[3];
  assert.ok(trusted?.approval);
  const validation = validateStateTransition(current, next, { trusted });
  assert.ok(validation.ok, validation.ok ? '' : validation.errors.map(error => error.message).join('; '));
});

function createResourceReservationRefs(actionId: string): readonly string[] {
  const kinds = ['timeoutMs', 'maxOutputBytes', 'maxCpuSeconds', 'maxMemoryBytes', 'maxProcessCount'] as const;
  return (['task', 'run'] as const).flatMap(scope => kinds.map(kind => `${scope}:${kind}:${actionId}`));
}

function createPlanBindingDigest(task: BugTask, state: TaskState): string {
  const plan = state.plan;
  if (!plan?.decisionRef) return '';
  return computeCanonicalSha256({
    taskId: state.taskId,
    planVersion: plan.planVersion,
    strategyDigest: plan.strategyDigest,
    baselineRef: plan.baselineRef ?? '',
    evidenceRefs: plan.evidenceRefs ?? [],
    criteriaDigest: computeCanonicalSha256(task.acceptanceCriteria),
    checkSetDigest: plan.checkSetDigest,
    decisionRef: plan.decisionRef,
  });
}

function createMockPatchAdmissionResolver(repositoryPort: FakeRepositoryPort, statePort: MemoryStatePortV02) {
  return async ({
    task,
    state,
    patchContent,
    targetPaths,
    actionId,
  }: {
    readonly task: BugTask;
    readonly state: TaskState;
    readonly patchContent: string;
    readonly targetPaths: readonly string[];
    readonly actionId?: string | undefined;
  }) => {
    const authority = await statePort.readVerificationAuthoritySnapshot(state.taskId);
    if (!authority) return undefined;
    if (state.node === 'Patch') repositoryPort.setCommandResult('pytest -q tests/test_calculator.py -k test_divide_zero', { exitCode: 0, stdout: '1 passed', stderr: '' });
    const action = {
      actionId: actionId ?? `patch-${state.taskId}-${state.stateVersion}`,
      kind: 'apply_patch' as const,
      patchContent,
      targetPaths,
      baseRevisionDigest: state.repositoryRevisionDigest,
    };
    const journal = statePort.getJournalSnapshot();
    const context = createTestRepositoryAdmissionContextV02({
      taskId: state.taskId,
      runId: state.runId,
      workspaceId: state.workspaceId,
      repositoryId: state.repositoryId,
      canonicalRevision: state.repositoryRevisionDigest,
      expectedTaskStateVersion: state.stateVersion,
      expectedControlVersion: journal.controlVersion,
      expectedEpoch: journal.epoch,
      policyAuthorityRef: {
        ...authority.policyIdentity,
        decisionAuthorityGeneration: authority.decisionAuthorityGeneration,
      },
      action,
      planDecisionRef: state.plan?.decisionRef,
      planBindingDigest: createPlanBindingDigest(task, state),
      reservationRefs: [`repair-slot:${state.taskId}:${state.stateVersion}`],
      runnableNode: state.node,
      planApplicability: 'approved-plan',
    });
    repositoryPort.setExecutorIdentity(createFixtureExecutorIdentityV02({ payloadDigest: computeActionDigest(action) }));
    return { context, trustedContext: createTestRepositoryAdmissionTrustedContextV02(context) };
  };
}

function createMockReviewerAdmissionResolver(statePort: MemoryStatePortV02) {
  return async ({
    task,
    state,
    diff,
  }: {
    readonly task: BugTask;
    readonly state: TaskState;
    readonly diff: { readonly diff: string; readonly diffDigest: string; readonly changedFiles: readonly string[] };
  }) => {
    const ownerAuthority = await statePort.readVerificationAuthoritySnapshot(task.taskId);
    if (!ownerAuthority) return undefined;
    const contextDigest = reviewerContextDigest(task, diff.diff, [], state.repositoryRevisionDigest, {
      runId: state.runId,
      expectedTaskStateVersion: state.stateVersion,
      clarification: state.clarification,
    });
    if (contextDigest === null) return undefined;
    const request = createTestProviderRequest({
      providerRequestId: `provider-${task.taskId}-${state.stateVersion}`,
      taskId: task.taskId,
      runId: state.runId,
      role: 'reviewer',
      purpose: 'final-review',
      configId: ownerAuthority.policyIdentity.configId,
      pricingPolicyId: ownerAuthority.policyIdentity.policyId,
      contextDigest,
      reservationRef: `review-allowance:${task.taskId}:${state.stateVersion}`,
    });
    const providerIdentity: ProviderPricingIdentityV02 = {
      providerId: request.providerId,
      modelId: request.modelId,
      configId: request.configId,
      configVersion: ownerAuthority.policyIdentity.configVersion,
      pricingPolicyId: ownerAuthority.policyIdentity.policyId,
      pricingPolicyVersion: ownerAuthority.policyIdentity.policyVersion,
      issuerKeyRef: ownerAuthority.policyIdentity.issuerKeyRef,
      decisionAuthorityGeneration: ownerAuthority.decisionAuthorityGeneration,
    };
    const providerAdmissionReceipt = createFixtureProviderAdmissionReceiptV02({
      providerRequestId: request.providerRequestId,
      role: 'reviewer',
      requestContentDigest: computeRequestContentDigest(request),
      providerId: providerIdentity.providerId,
      modelId: providerIdentity.modelId,
      configId: providerIdentity.configId,
      configVersion: providerIdentity.configVersion,
      decisionAuthorityGeneration: providerIdentity.decisionAuthorityGeneration,
    });
    const journal = statePort.getJournalSnapshot();
    const context = createTestProviderAdmissionContextV02({
      providerRequest: request,
      providerIdentity,
      providerAdmissionReceipt,
      taskId: task.taskId,
      runId: state.runId,
      runnableNode: 'Review',
      role: 'reviewer',
      expectedTaskStateVersion: state.stateVersion,
      expectedControlVersion: journal.controlVersion,
      expectedEpoch: journal.epoch,
      planApplicability: 'approved-plan',
      planDecisionRef: state.plan?.decisionRef,
      planBindingDigest: createPlanBindingDigest(task, state),
      budgetRefs: [
        `task-tokens:${request.providerRequestId}`,
        `task-cost:${request.providerRequestId}`,
        `run-tokens:${request.providerRequestId}`,
        `run-cost:${request.providerRequestId}`,
        `task-iteration:${request.providerRequestId}`,
      ],
    });
    return { request, context, trustedContext: createTestProviderAdmissionTrustedContextV02(context) };
  };
}

function createTestSetup(overrides?: {
  taskOverrides?: Partial<BugTask>;
  initialDecision?: 'approved' | 'pending' | 'rejected';
  initialReviewStatus?: 'accepted' | 'findings';
  transitionContexts?: Readonly<Record<number, NonNullable<StateTransitionOptions['trusted']>>>;
  contextualApprovalIssuer?: boolean;
  wrapContextualApprovalVerifier?: (issuer: ContextualControllableApprovalPort) => ContextualApprovalVerifierV02;
}) {
  const checkRepro = createFixtureCheckDefinition({
    checkId: 'check-pytest-reproduction',
    executable: 'pytest',
    argv: ['-q', 'tests/test_calculator.py', '-k', 'test_divide_zero'],
    purpose: 'reproduction',
  });
  const checkRegression = createFixtureCheckDefinition({
    checkId: 'check-pytest-regression',
    executable: 'pytest',
    argv: ['-q', 'tests/test_calculator.py'],
    purpose: 'regression',
  });

  const task = createFixtureBugTask({
    requiredChecks: [checkRepro, checkRegression],
    ...overrides?.taskOverrides,
  });

  const transitionContexts = { ...createPlanApprovalContext(task), ...(overrides?.transitionContexts ?? {}) };
  const authorityRef = createFixturePolicyAuthorityRefV02({
    policyId: task.configId,
    policyVersion: task.configVersion,
    configId: task.configId,
    configVersion: task.configVersion,
    decisionAuthorityGeneration: 3,
  });
  const initialPlanApproval = createPlanApprovalContext(task)[3]?.approval;
  const contextualApprovalPort =
    overrides?.contextualApprovalIssuer && initialPlanApproval
      ? createContextualApprovalPort({ ...initialPlanApproval.binding, status: overrides.initialDecision ?? 'approved' }, initialPlanApproval.freshness, authorityRef)
      : undefined;
  const contextualVerifier = contextualApprovalPort ? (overrides?.wrapContextualApprovalVerifier?.(contextualApprovalPort) ?? contextualApprovalPort) : undefined;
  const statePort = new MemoryStatePortV02({
    transitionContexts,
    initialAuthorityRef: authorityRef,
    ...(contextualVerifier ? { verificationApprovalVerifier: contextualVerifier } : {}),
  });

  const repositoryPort = new FakeRepositoryPort({
    initialRevision: task.initialRevisionDigest,
    initialFiles: {
      'tests/test_calculator.py': 'def test_divide(): pass\n',
      'src/calculator.py': 'def divide(a, b): return a / b\n',
    },
    commandResults: {
      'pytest -q tests/test_calculator.py -k test_divide_zero': {
        exitCode: 1,
        stdout: 'FAILED tests/test_calculator.py::test_divide_zero - ZeroDivisionError: division by zero',
        stderr: '',
      },
      'pytest -q tests/test_calculator.py': {
        exitCode: 0,
        stdout: '1 passed',
        stderr: '',
      },
      default: {
        exitCode: 0,
        stdout: '1 passed',
        stderr: '',
      },
    },
  });
  repositoryPort.setStatePort(statePort);
  const ownerSettledRepositoryPort = createGraphRepositoryPort(repositoryPort, statePort);

  const approvalPort: ControllableApprovalPort = contextualApprovalPort ?? createControllableApprovalPort(overrides?.initialDecision ?? 'approved');
  const modelPort = new ScriptedModelPort();
  const reviewerPort = createControllableReviewerPort(repositoryPort, statePort, overrides?.initialReviewStatus ?? 'accepted');
  const executionGuard = createExecutionGuardV02({ ports: { statePort, repositoryPort: ownerSettledRepositoryPort, approvalPort } });
  const hostAuthority = createMockHostAuthority();
  let baselineEvidenceRequest: BaselineEvidenceWriteRequest | undefined;
  const baselineEvidenceWriter = createMockBaselineEvidenceWriter(request => {
    baselineEvidenceRequest = request;
  });
  const verificationAdmissions: RepositoryAdmissionContextV02[] = [];

  // Verification results for post-patch
  repositoryPort.setTestResult('check-pytest-reproduction', {
    checkId: 'check-pytest-reproduction',
    outcome: 'pass',
    outputExcerpt: '1 passed',
    durationMs: 100,
  });
  repositoryPort.setTestResult('check-pytest-regression', {
    checkId: 'check-pytest-regression',
    outcome: 'pass',
    outputExcerpt: '1 passed',
    durationMs: 100,
  });

  const trustedExpectedContext: TrustedHostExpectedContext = {
    taskId: task.taskId,
    workspaceId: createGraphTaskState(task).workspaceId,
    repositoryId: task.repositoryId,
    revisionDigest: task.initialRevisionDigest,
    criteriaDigest: computeCanonicalSha256(task.acceptanceCriteria),
    checkSetDigest: computeCheckSetDigest(task.requiredChecks),
    expectedTestFiles: ['tests/test_calculator.py'],
    executionGuard,
    statePort,
    admissionContextForCheck: async ({ check, action, currentState }) => {
      const ownerAuthority = await statePort.readVerificationAuthoritySnapshot(currentState.taskId);
      if (!ownerAuthority) return undefined;
      const isVerify = currentState.node === 'Verify';
      const journal = statePort.getJournalSnapshot();
      const planBindingDigest = isVerify ? createPlanBindingDigest(task, currentState) : undefined;
      const context = createTestRepositoryCommandAdmissionContextV02({
        taskId: currentState.taskId,
        runId: currentState.runId,
        workspaceId: currentState.workspaceId,
        repositoryId: currentState.repositoryId,
        canonicalRevision: currentState.repositoryRevisionDigest,
        expectedTaskStateVersion: currentState.stateVersion,
        expectedControlVersion: journal.controlVersion,
        expectedEpoch: journal.epoch,
        policyAuthorityRef: {
          ...ownerAuthority.policyIdentity,
          decisionAuthorityGeneration: ownerAuthority.decisionAuthorityGeneration,
        },
        action,
        reservationRefs: createResourceReservationRefs(action.actionId),
        runnableNode: isVerify ? 'Verify' : 'Investigate',
        planApplicability: isVerify ? 'approved-plan' : 'pre-plan-diagnostic',
        taskCriteriaDigest: computeCanonicalSha256(task.acceptanceCriteria),
        checkSetDigest: computeCheckSetDigest(task.requiredChecks),
        checkId: check.checkId,
        testPath: 'tests/test_calculator.py',
        ...(isVerify ? { planBindingDigest, planDecisionRef: currentState.plan?.decisionRef } : { planBindingDigest: undefined, planDecisionRef: undefined, diagnosticPurpose: check.purpose }),
      });
      if (isVerify) verificationAdmissions.push(context);
      repositoryPort.setExecutorIdentity(createFixtureExecutorIdentityV02({ payloadDigest: computeActionDigest(action) }));
      return context;
    },
  };

  const ports: UC03GraphPorts = {
    statePort: statePort.getUnderlying(),
    approvalPort,
    repositoryPort: ownerSettledRepositoryPort,
    modelPort,
    reviewerPort,
    hostAuthority,
    baselineEvidenceWriter,
    executionGuard,
  };

  return {
    task,
    ports,
    statePort,
    repositoryPort,
    approvalPort,
    authorityRef,
    verificationAdmissions,
    verificationApprovalPort: contextualApprovalPort,
    modelPort,
    reviewerPort,
    hostAuthority,
    baselineEvidenceWriter,
    executionGuard,
    trustedExpectedContext,
    get baselineEvidenceRequest() {
      return baselineEvidenceRequest;
    },
  };
}

/* ------------------------------------------------------------------
 * 1. Production Mode Fail-Closed & Provenance Guard
 * ------------------------------------------------------------------ */

test('Production guard: refuses mock dependencies and real dispatch when mode is production', async () => {
  const { task, ports } = createTestSetup();

  assert.equal(ports.statePort.provenance, 'mock');
  assert.equal(ports.repositoryPort.provenance, 'mock');

  const result = await runUC03Graph(task, ports, { mode: 'production' });

  assert.equal(result.outcome, 'INCOMPLETE');
  assert.ok(
    result.reasons.some(r => r.includes('PRODUCTION_ADMISSION_REFUSED')),
    `Expected PRODUCTION_ADMISSION_REFUSED in reasons, got: ${result.reasons.join(', ')}`,
  );
  assert.equal(result.finalReport, undefined);
});

test('State transition rejection propagates instead of returning the proposed state', async () => {
  const task = createFixtureBugTask();
  const state = createGraphTaskState(task);
  const statePort = new MemoryStatePortV02({ initialTaskState: state }).getUnderlying();
  statePort.transition = async () => {
    throw new Error('CAS_CONFLICT');
  };

  await assert.rejects(transitionState(statePort, { ...state, stateVersion: 2, node: 'AwaitPlan' }, 1), /CAS_CONFLICT/);
});

test('Route exceptions return a fixed safe reason and do not expose exception text', async () => {
  const { task, ports, statePort, repositoryPort, trustedExpectedContext } = createTestSetup();
  await seedGraphTaskState(statePort, createGraphTaskState(task, { node: 'Validate' }));
  statePort.getUnderlying().transition = async () => {
    const error = new Error('MARKER_SECRET_GRAPH_EXCEPTION');
    error.name = 'GraphRecursionError';
    throw error;
  };

  const result = await runUC03Graph(task, ports, {
    mode: 'development',
    trustedExpectedContext,
    planDetails: ROUTE_PLAN_DETAILS,
  });
  const serialized = JSON.stringify(result);

  assert.equal(result.outcome, 'INCOMPLETE');
  assert.deepEqual(result.reasons, ['UC-03 route stopped after an unconfirmed owner transition']);
  assert.equal(result.diagnostic?.reasonCode, 'unconfirmed-owner-transition', 'A same-name foreign error is not LangGraph exhaustion');
  assert.doesNotMatch(serialized, /MARKER_SECRET_GRAPH_EXCEPTION/u);
  assert.equal(repositoryPort.patches.length, 0);
  assert.equal(repositoryPort.commands.length, 0);
});

test('Route reports the actual LangGraph recursion error with the bounded project reason', async () => {
  const { task, ports, statePort, repositoryPort, trustedExpectedContext } = createTestSetup();
  await seedGraphTaskState(statePort, createGraphTaskState(task, { node: 'Validate' }));

  const result = await runUC03Graph(task, ports, {
    mode: 'development',
    trustedExpectedContext,
    planDetails: ROUTE_PLAN_DETAILS,
    recursionLimit: 1,
  });

  assert.equal(result.outcome, 'INCOMPLETE');
  assert.deepEqual(result.reasons, ['UC-03 route stopped at the project graph recursion limit']);
  assert.equal(result.diagnostic?.reasonCode, 'graph-recursion-exhausted');
  assert.equal(result.state?.node, 'Investigate');
  assert.equal(repositoryPort.patches.length, 0);
  assert.equal(repositoryPort.commands.length, 0);
});

test('Rejected approval CAS halts before the graph enters Patch', async () => {
  const { task, ports, statePort, approvalPort, repositoryPort, reviewerPort, trustedExpectedContext } = createTestSetup({ initialDecision: 'pending' });
  await seedGraphTaskState(statePort, createGraphTaskState(task));
  const config = { mode: 'development' as const, trustedExpectedContext, planDetails: ROUTE_PLAN_DETAILS };
  const paused = await runUC03Graph(task, ports, config);
  assert.equal(paused.outcome, 'pending-approval');
  assert.equal(paused.state?.node, 'AwaitPlan');
  assert.ok(paused.state);
  assert.deepEqual(await statePort.loadTask(task.taskId), paused.state);

  approvalPort.setDecision('approved');
  const ownerBeforeRejectedCas = await statePort.loadTask(task.taskId);
  const transition = ports.statePort.transition.bind(ports.statePort);
  ports.statePort.transition = async (next, expectedVersion) => {
    if (next.node === 'Patch') throw new Error('CAS_CONFLICT');
    return transition(next, expectedVersion);
  };
  let diffReads = 0;
  let reviewerCalls = 0;
  const inspectDiff = repositoryPort.inspectDiff.bind(repositoryPort);
  const review = reviewerPort.review.bind(reviewerPort);
  repositoryPort.inspectDiff = async revision => {
    diffReads += 1;
    return inspectDiff(revision);
  };
  reviewerPort.review = async (...args) => {
    reviewerCalls += 1;
    return review(...args);
  };

  const result = await runUC03Graph(
    task,
    ports,
    {
      ...config,
      admissionContext: createMockPatchAdmissionResolver(repositoryPort, statePort),
      patchContent: 'diff --git a/src/calculator.py b/src/calculator.py\n',
      targetPaths: ['src/calculator.py'],
    },
    paused.state,
  );

  const persisted = await statePort.loadTask(task.taskId);
  assert.equal(result.outcome, 'INCOMPLETE');
  assert.deepEqual(result.state, ownerBeforeRejectedCas);
  assert.equal(result.finalReport, undefined);
  assert.deepEqual(result.reasons, ['UC-03 route stopped after an unconfirmed owner transition']);
  assert.doesNotMatch(JSON.stringify(result), /CAS_CONFLICT/u);
  assert.ok(persisted !== null);
  assert.equal(persisted.node, 'AwaitPlan');
  assert.deepEqual(result.state, persisted);
  assert.deepEqual(persisted.changedPaths, []);
  assert.equal(repositoryPort.patches.length, 0);
  assert.equal(diffReads, 0);
  assert.equal(reviewerCalls, 0);
});

test('Stale restored state is refused before repository, approval, or model effects', async () => {
  const { task, ports, statePort, repositoryPort, approvalPort, modelPort, hostAuthority } = createTestSetup();
  const current = createGraphTaskState(task);
  await seedGraphTaskState(statePort, current);
  let repositoryEffects = 0;
  let snapshotReads = 0;
  let approvalResolves = 0;
  let modelCalls = 0;
  const inspectDiff = repositoryPort.inspectDiff.bind(repositoryPort);
  const runTests = repositoryPort.runTests.bind(repositoryPort);
  const resolveDecision = approvalPort.resolve.bind(approvalPort);
  const propose = modelPort.propose.bind(modelPort);
  const loadSnapshot = hostAuthority.loadSnapshot.bind(hostAuthority);
  repositoryPort.inspectDiff = async revision => {
    repositoryEffects += 1;
    return inspectDiff(revision);
  };
  repositoryPort.runTests = async check => {
    repositoryEffects += 1;
    return runTests(check);
  };
  approvalPort.resolve = async decisionId => {
    approvalResolves += 1;
    return resolveDecision(decisionId);
  };
  modelPort.propose = async (...args) => {
    modelCalls += 1;
    return propose(...args);
  };
  hostAuthority.loadSnapshot = async request => {
    snapshotReads += 1;
    return loadSnapshot(request);
  };

  const result = await runUC03Graph(task, ports, { mode: 'development' }, { ...current, stateVersion: 2 });
  const invalidTaskResult = await runUC03Graph({ ...task, acceptanceCriteria: [] }, ports, { mode: 'development' }, current);
  const crossTaskResult = await runUC03Graph({ ...task, taskId: 'task-cross-owner' }, ports, { mode: 'development' }, current);

  assert.notEqual(result.outcome, 'COMPLETED');
  assert.equal(invalidTaskResult.outcome, 'needs-info');
  assert.notEqual(crossTaskResult.outcome, 'COMPLETED');
  assert.equal(repositoryEffects, 0);
  assert.equal(snapshotReads, 0);
  assert.equal(approvalResolves, 0);
  assert.equal(modelCalls, 0);
  const persisted = await statePort.loadTask(task.taskId);
  assert.equal(persisted?.stateVersion, current.stateVersion);
  assert.equal(persisted?.node, current.node);
});

test('AwaitFeedback requires a bound revise direction and a validated changed candidate', async () => {
  const { task, ports, statePort, repositoryPort } = createTestSetup();
  const baselineRef = task.initialRevisionDigest;
  const strategy = 'Retain the current bounded repair strategy';
  const plan: FixPlan = {
    planVersion: 1,
    diagnosis: 'The denominator guard is missing.',
    suspectedCauseLocations: ['src/calculator.py'],
    evidenceRefs: [baselineRef],
    strategy,
    scopedChanges: ['src/calculator.py'],
    checkSetDigest: computeCheckSetDigest(task.requiredChecks),
    baselineRef,
    strategyDigest: computeCanonicalSha256(strategy),
    decisionRef: 'decision-feedback-001',
  };
  const decisionRef = plan.decisionRef;
  assert.ok(decisionRef);
  const feedback = createGraphTaskState(task, {
    stateVersion: 1,
    node: 'AwaitFeedback',
    plan,
    activeDecisionId: decisionRef,
    evidenceRefs: [baselineRef],
    nextAction: 'await-human-feedback-and-direction',
  });
  await seedGraphTaskState(statePort, feedback);
  const direction = {
    directive: 'revise' as const,
    taskId: feedback.taskId,
    workspaceId: feedback.workspaceId,
    repositoryRevisionDigest: feedback.repositoryRevisionDigest,
    stateVersion: feedback.stateVersion,
    planVersion: feedback.planVersion,
    rejectedDecisionId: decisionRef,
    strategyDigest: plan.strategyDigest,
  };
  const missing = await createAwaitFeedbackNode(ports, { trustedDirection: direction })(createGraphState({ task, state: feedback }));
  assert.equal(missing.terminalOutcome, 'needs-info');
  assert.deepEqual(await statePort.loadTask(task.taskId), feedback);

  const revisedStrategy = 'Use an explicit zero denominator check before division';
  const revisedPlan: FixPlan = { ...plan, strategy: revisedStrategy, strategyDigest: computeCanonicalSha256(revisedStrategy) };
  const denied = await createAwaitFeedbackNode(ports, { trustedDirection: direction, revisedPlan })(createGraphState({ task, state: feedback }));
  assert.equal(denied.terminalOutcome, 'INCOMPLETE');
  assert.deepEqual(await statePort.loadTask(task.taskId), feedback);
  const replanLedger = statePort.getLedgers().find(ledger => ledger.scope === 'task' && ledger.kind === 'replan');
  assert.equal(replanLedger?.consumed, 0);
  assert.deepEqual(replanLedger?.reservations, []);
  assert.equal(repositoryPort.patches.length, 0);
  assert.equal(repositoryPort.commands.length, 0);
});

test('AwaitFeedback rejects a missing or different rejected-decision pointer before coder or replan admission', async () => {
  for (const pointer of ['missing', 'different', 'matching'] as const) {
    const setup = createTestSetup();
    const { task, ports, statePort } = setup;
    const decisionId = 'decision-feedback-pointer';
    const strategy = 'Keep the approved strategy while awaiting a specific revision';
    const plan: FixPlan = {
      planVersion: 1,
      diagnosis: 'The denominator guard is missing.',
      suspectedCauseLocations: ['src/calculator.py'],
      evidenceRefs: [task.initialRevisionDigest],
      strategy,
      scopedChanges: ['src/calculator.py'],
      checkSetDigest: computeCheckSetDigest(task.requiredChecks),
      baselineRef: task.initialRevisionDigest,
      strategyDigest: computeCanonicalSha256(strategy),
      decisionRef: decisionId,
    };
    const feedback = createGraphTaskState(task, {
      stateVersion: 1,
      node: 'AwaitFeedback',
      plan,
      ...(pointer === 'missing' ? {} : { activeDecisionId: pointer === 'different' ? 'decision-other' : decisionId }),
      evidenceRefs: [task.initialRevisionDigest],
      nextAction: 'await-human-feedback-and-direction',
    });
    await seedGraphTaskState(statePort, feedback);
    let coderAdmissions = 0;
    let modelCalls = 0;
    let replanCalls = 0;
    const portsWithReplan: UC03GraphPorts = {
      ...ports,
      replanPort: {
        provenance: 'mock',
        accept: async () => {
          replanCalls += 1;
          throw new Error('replan should not be reached');
        },
      },
    };
    const config: UC03GraphConfig = {
      mode: 'controlled',
      trustedExpectedContext: setup.trustedExpectedContext,
      trustedDirection: {
        directive: 'revise',
        taskId: feedback.taskId,
        workspaceId: feedback.workspaceId,
        repositoryRevisionDigest: feedback.repositoryRevisionDigest,
        stateVersion: feedback.stateVersion,
        planVersion: feedback.planVersion,
        rejectedDecisionId: decisionId,
        strategyDigest: plan.strategyDigest,
      },
      generation: {
        budget: { maxModelCalls: 2, maxActiveMs: 1000, maxRepairs: 1, maxReplans: 1 },
        agent: {
          counters: { modelCalls: 0, modelOutputFailures: 0, repairs: 0, replans: 0, activeMs: 0 },
          turn: async () => {
            modelCalls += 1;
            return { outcome: 'waiting', reason: 'unexpected', counters: { modelCalls: 0, modelOutputFailures: 0, repairs: 0, replans: 0, activeMs: 0 } };
          },
        },
      },
      coderAdmission: () => {
        coderAdmissions += 1;
        return undefined;
      },
    };

    const result = await createAwaitFeedbackNode(portsWithReplan, config)(createGraphState({ task, state: feedback }));
    if (pointer === 'matching') assert.equal(coderAdmissions, 1, 'matching pointer must reach the admission resolver');
    else assert.equal(coderAdmissions, 0, `${pointer} pointer must refuse before coder admission`);
    assert.equal(modelCalls, 0);
    assert.equal(replanCalls, 0);
    if (pointer !== 'matching') {
      assert.equal(result.terminalOutcome, 'INCOMPLETE');
      assert.deepEqual(await statePort.loadTask(task.taskId), feedback);
    }
  }
});

test('Generated AwaitFeedback revisions call the owner once and require renewed plan approval', async () => {
  for (const ownerOutcome of ['accepted', 'uncertain'] as const) {
    const setup = createTestSetup();
    const { task, statePort, repositoryPort } = setup;
    const decisionId = 'decision-generated-replan';
    const strategy = 'Use the original bounded strategy';
    const plan: FixPlan = {
      planVersion: 1,
      diagnosis: 'The denominator guard is missing.',
      suspectedCauseLocations: ['src/calculator.py'],
      evidenceRefs: [task.initialRevisionDigest],
      strategy,
      scopedChanges: ['src/calculator.py'],
      checkSetDigest: computeCheckSetDigest(task.requiredChecks),
      baselineRef: task.initialRevisionDigest,
      strategyDigest: computeCanonicalSha256(strategy),
      decisionRef: decisionId,
    };
    const feedback = createGraphTaskState(task, {
      stateVersion: 1,
      node: 'AwaitFeedback',
      plan,
      activeDecisionId: decisionId,
      evidenceRefs: [task.initialRevisionDigest],
      nextAction: 'await-human-feedback-and-direction',
    });
    await seedGraphTaskState(statePort, feedback);
    const authority = await statePort.readVerificationAuthoritySnapshot(task.taskId);
    assert.ok(authority);
    const journal = statePort.getJournalSnapshot();
    const requestId = `coder-replan-${ownerOutcome}`;
    const request = createTestProviderRequest({
      providerRequestId: requestId,
      taskId: task.taskId,
      runId: feedback.runId,
      role: 'coder',
      purpose: 'propose-replan',
      configId: authority.policyIdentity.configId,
      pricingPolicyId: authority.policyIdentity.policyId,
      contextDigest: computeContextDigest(feedback, []),
      reservationRef: `replan-provider-reservation:${requestId}`,
    });
    const providerIdentity: ProviderPricingIdentityV02 = {
      providerId: request.providerId,
      modelId: request.modelId,
      configId: request.configId,
      configVersion: authority.policyIdentity.configVersion,
      pricingPolicyId: authority.policyIdentity.policyId,
      pricingPolicyVersion: authority.policyIdentity.policyVersion,
      issuerKeyRef: authority.policyIdentity.issuerKeyRef,
      decisionAuthorityGeneration: authority.decisionAuthorityGeneration,
    };
    const providerAdmissionReceipt = createFixtureProviderAdmissionReceiptV02({
      providerRequestId: requestId,
      role: 'coder',
      requestContentDigest: computeRequestContentDigest(request),
      providerId: providerIdentity.providerId,
      modelId: providerIdentity.modelId,
      configId: providerIdentity.configId,
      configVersion: providerIdentity.configVersion,
      decisionAuthorityGeneration: providerIdentity.decisionAuthorityGeneration,
    });
    const context = createTestProviderAdmissionContextV02({
      providerRequest: request,
      providerIdentity,
      providerAdmissionReceipt,
      taskId: task.taskId,
      runId: feedback.runId,
      runnableNode: 'AwaitFeedback',
      role: 'coder',
      expectedTaskStateVersion: feedback.stateVersion,
      expectedControlVersion: journal.controlVersion,
      expectedEpoch: journal.epoch,
      planApplicability: 'approved-plan',
      planDecisionRef: decisionId,
      planBindingDigest: currentPlanBindingDigest(task, feedback),
      budgetRefs: [`task-tokens:${requestId}`, `task-cost:${requestId}`, `run-tokens:${requestId}`, `run-cost:${requestId}`],
    });
    const admission: UC03CoderAdmission = { request, context, trustedContext: createTestProviderAdmissionTrustedContextV02(context) };
    const scripted = new ScriptedModelPort({
      statePort,
      executorIdentity: createFixtureExecutorIdentityV02({ payloadDigest: computeRequestContentDigest(request) }),
      responses: [
        {
          outcome: 'observed',
          result: {
            observedUsage: { inputTokens: 1, outputTokens: 1, costUsd: 0.01, billableTokens: 2 },
            proposal: {
              proposalId: `model-${requestId}`,
              content: JSON.stringify({
                kind: 'propose-plan',
                proposalId: `proposal-${requestId}`,
                diagnosis: 'The denominator guard is missing.',
                strategy: 'Check zero before division, then raise the domain error.',
                suspectedLocations: ['src/calculator.py'],
                scopedPaths: ['src/calculator.py'],
                evidenceRefs: [task.initialRevisionDigest],
              }),
            },
          },
        },
      ],
    });
    const agent = createCoderAgentV02({
      model: new ScriptedModelPortV02(scripted),
      repository: repositoryPort,
      budget: { maxModelCalls: 2, maxActiveMs: 60_000, maxRepairs: 1, maxReplans: 3 } satisfies CoderBudget,
    });
    let ownerCalls = 0;
    const ports: UC03GraphPorts = {
      ...setup.ports,
      // The accepted owner path must run through the v0.2 port: the legacy port cannot own the transaction.
      statePort,
      replanPort: {
        provenance: 'mock',
        accept: async request => {
          ownerCalls += 1;
          assert.equal(request.direction.rejectedDecisionId, decisionId);
          if (ownerOutcome === 'uncertain') return { outcome: 'uncertain', operationRef: `uncertain-${requestId}` };
          const owner = statePort.getUnderlying();
          const current = await owner.loadTask(task.taskId);
          assert.ok(current);
          const replanLedger = owner.getLedgers().find(ledger => ledger.scope === 'task' && ledger.kind === 'replan');
          assert.ok(replanLedger);
          // The owner's one durable transaction records the allowance as a reservation bound to the proposal.
          owner.internalSetLedger({
            ...replanLedger,
            reservations: [...replanLedger.reservations, { reservationId: `reservation-${requestId}`, keyedId: request.proposalId, amount: 1 }],
            version: replanLedger.version + 1,
          });
          const next: TaskState = {
            ...current,
            // AwaitFeedback reaches AwaitPlan only through Investigate, so the state advances by two.
            stateVersion: request.priorStateVersion + 2,
            node: 'AwaitPlan',
            nextAction: 'approve-fix-plan',
            planVersion: request.priorPlanVersion + 1,
            plan: { ...request.candidatePlan, planVersion: request.priorPlanVersion + 1, decisionRef: `renewed-${requestId}` },
            activeDecisionId: `renewed-${requestId}`,
            latestReviewRef: undefined,
            reviewRefs: [],
            replanCount: request.expectedNextReplanCount,
            budgetLedgers: owner.getLedgers(),
          };
          owner.internalSetTask(next);
          const saved = await owner.loadTask(task.taskId);
          assert.ok(saved);
          return { outcome: 'accepted', state: saved, reservationReceipt: `reservation-${requestId}`, transitionReceipt: `transition-${requestId}` };
        },
      },
    };
    const direction = {
      directive: 'revise' as const,
      taskId: feedback.taskId,
      workspaceId: feedback.workspaceId,
      repositoryRevisionDigest: feedback.repositoryRevisionDigest,
      stateVersion: feedback.stateVersion,
      planVersion: feedback.planVersion,
      rejectedDecisionId: decisionId,
      strategyDigest: plan.strategyDigest,
    };
    const result = await createAwaitFeedbackNode(ports, {
      mode: 'controlled',
      trustedExpectedContext: setup.trustedExpectedContext,
      trustedDirection: direction,
      generationV02: { agent },
      coderAdmission: admission,
    })(createGraphState({ task, state: feedback }));

    assert.equal(scripted.simulatedDispatches, 1, JSON.stringify({ outcome: result.terminalOutcome, reasons: result.reasons, admissions: scripted.attemptedCalls }));
    assert.equal(scripted.v02Calls.length, 1);
    assert.equal(ownerCalls, 1, JSON.stringify({ outcome: result.terminalOutcome, reasons: result.reasons, model: scripted.v02Calls.map(call => call.outcome) }));
    assert.equal(repositoryPort.patches.length, 0);
    assert.equal(repositoryPort.commands.length, 0);
    if (ownerOutcome === 'accepted') {
      assert.equal(result.state?.node, 'AwaitPlan');
      assert.equal(result.state?.planVersion, feedback.planVersion + 1);
      assert.equal(result.state?.plan?.decisionRef, `renewed-${requestId}`);
      assert.equal(result.state?.activeDecisionId, result.state?.plan?.decisionRef);
      assert.equal(result.state?.nextAction, 'approve-fix-plan');
      assert.equal(result.state?.replanCount, feedback.replanCount + 1);
      assert.deepEqual(result.state?.reviewRefs, []);
      assert.equal(result.state?.latestReviewRef, undefined);
      assert.equal(result.terminalOutcome, undefined);

      const renewedState = result.state;
      assert.ok(renewedState?.plan);
      const renewedDecisionId = renewedState.activeDecisionId;
      assert.ok(renewedDecisionId);
      const renewedPlan = renewedState.plan;
      const pendingBinding: ApprovalBinding = {
        decisionId: renewedDecisionId,
        actionKind: 'fix_plan',
        normalizedActionDigest: computeCanonicalSha256({
          actionId: renewedDecisionId,
          kind: 'approve_fix_plan',
          planVersion: renewedPlan.planVersion,
          strategyDigest: renewedPlan.strategyDigest,
          diagnosisEvidenceRefs: renewedPlan.evidenceRefs,
          checkSetDigest: renewedPlan.checkSetDigest,
        }),
        taskId: renewedState.taskId,
        workspaceId: renewedState.workspaceId,
        repositoryRevisionDigest: renewedState.repositoryRevisionDigest,
        policyId: renewedState.taskContext?.configId ?? '',
        policyVersion: renewedState.taskContext?.configVersion ?? '',
        planVersion: renewedPlan.planVersion,
        strategyDigest: renewedPlan.strategyDigest,
        baselineRef: renewedPlan.baselineRef,
        evidenceRefs: renewedPlan.evidenceRefs,
        criteriaDigest: computeCanonicalSha256(renewedState.acceptanceCriteria),
        checkSetDigest: renewedPlan.checkSetDigest,
        status: 'pending',
      };
      let renewedResolveCalls = 0;
      const renewedApprovalNode = createAwaitPlanNode({
        ...ports,
        approvalPort: {
          ...ports.approvalPort,
          resolve: async decisionId => {
            renewedResolveCalls += 1;
            assert.equal(decisionId, renewedDecisionId);
            return pendingBinding;
          },
        },
      });
      const renewedApproval = await renewedApprovalNode(createGraphState({ task, state: renewedState }));
      assert.equal(renewedResolveCalls, 1);
      assert.equal(renewedApproval.terminalOutcome, 'pending-approval');
      assert.equal(renewedApproval.state?.activeDecisionId, renewedDecisionId);
    } else {
      assert.equal(result.terminalOutcome, 'INCOMPLETE');
      assert.equal(result.state?.node, 'AwaitFeedback');
      assert.equal(result.state?.replanCount, feedback.replanCount);
    }
  }
});

test('Restored Deliver without baseline, current checks, and review cannot claim completion', async () => {
  const { task, ports, statePort, repositoryPort, reviewerPort } = createTestSetup();
  const delivered = createGraphTaskState(task, { node: 'Deliver', outcome: 'COMPLETED' });
  await seedGraphTaskState(statePort, delivered);
  let repositoryReads = 0;
  let reviewerCalls = 0;
  const inspectDiff = repositoryPort.inspectDiff.bind(repositoryPort);
  const review = reviewerPort.review.bind(reviewerPort);
  repositoryPort.inspectDiff = async revision => {
    repositoryReads += 1;
    return inspectDiff(revision);
  };
  reviewerPort.review = async (...args) => {
    reviewerCalls += 1;
    return review(...args);
  };

  const result = await runUC03Graph(task, ports, { mode: 'development' }, delivered);

  assert.notEqual(result.outcome, 'COMPLETED');
  assert.notEqual(result.finalReport?.outcome, 'COMPLETED');
  assert.equal(result.outcome, result.finalReport?.outcome);
  assert.equal(result.finalReport?.isComplete, false);
  assert.equal(repositoryReads, 0);
  assert.equal(reviewerCalls, 0);
});

/* ------------------------------------------------------------------
 * 2. Full Gated Success Route
 * ------------------------------------------------------------------ */

test('Mock route delivers only after baseline, owner-settled patch, current checks, and accounted review', async () => {
  const patchContent =
    '--- a/src/calculator.py\n+++ b/src/calculator.py\n@@ -1 +1,2 @@\n-def divide(a, b): return a / b\n+def divide(a, b):\n+    if b == 0: raise CalculationError("zero denominator")\n+    return a / b\n';
  const runPassingMockRoute = async (
    setup: ReturnType<typeof createTestSetup>,
    trustedTransitionContext?: NonNullable<StateTransitionOptions['trusted']>,
    onReview?: (result: ReviewResult, request: ProviderRequest) => void,
    resumeState?: TaskState,
    onOpenVerifyClaim?: (state: TaskState, rerun: (resume: TaskState) => ReturnType<typeof runUC03Graph>, reviewerCalls: number) => Promise<void>,
  ) => {
    if (!resumeState) await seedGraphTaskState(setup.statePort, createGraphTaskState(setup.task));
    const guardReasons: string[] = [];
    const approvalStages: string[] = [];
    let reviewedOwnerState: TaskState | undefined;
    const execute = setup.executionGuard.validateAndExecute.bind(setup.executionGuard);
    setup.executionGuard.validateAndExecute = async (...args) => {
      const effect = await execute(...args);
      if (effect.outcome !== 'success') guardReasons.push(effect.reason ?? effect.outcome);
      return effect;
    };
    const review = setup.reviewerPort.review.bind(setup.reviewerPort);
    let reviewerCalls = 0;
    setup.reviewerPort.review = async (task, diff, evidence, request, admission, claim) => {
      reviewerCalls += 1;
      reviewedOwnerState = (await setup.statePort.loadTask(task.taskId)) ?? undefined;
      const result = await review(task, diff, evidence, request, admission, claim);
      onReview?.(result, request);
      return result;
    };
    setup.repositoryPort.setTestResult('check-pytest-reproduction', {
      checkId: 'check-pytest-reproduction',
      outcome: 'fail',
      outputExcerpt: 'FAILED tests/test_calculator.py::test_divide_zero - ZeroDivisionError: division by zero',
      durationMs: 150,
    });
    setup.repositoryPort.setTestResult('check-pytest-regression', { checkId: 'check-pytest-regression', outcome: 'pass', outputExcerpt: '1 passed', durationMs: 100 });
    const routeConfig = {
      mode: 'development',
      trustedExpectedContext: setup.trustedExpectedContext,
      planDetails: ROUTE_PLAN_DETAILS,
      admissionContext: createMockPatchAdmissionResolver(setup.repositoryPort, setup.statePort),
      reviewerAdmission: createMockReviewerAdmissionResolver(setup.statePort),
      patchContent,
      targetPaths: ['src/calculator.py'],
      ...(trustedTransitionContext ? { trustedTransitionContext } : {}),
    } as const;
    if (onOpenVerifyClaim) {
      const beginAttempt = setup.statePort.beginAttempt.bind(setup.statePort);
      let nestedRunStarted = false;
      setup.statePort.beginAttempt = async (...args) => {
        const attempt = await beginAttempt(...args);
        const current = await setup.statePort.loadTask(setup.task.taskId);
        if (!nestedRunStarted && current?.node === 'Verify' && setup.statePort.getJournalSnapshot().activeClaimId) {
          nestedRunStarted = true;
          await onOpenVerifyClaim(current, resume => runUC03Graph(setup.task, setup.ports, routeConfig, resume), reviewerCalls);
        }
        return attempt;
      };
    }
    let result = await runUC03Graph(setup.task, setup.ports, routeConfig, resumeState);
    if (setup.verificationApprovalPort) {
      approvalStages.push(result.outcome);
      if (result.outcome === 'pending-approval' && result.state) {
        const pendingState = result.state;
        const beforeAncestry = await setup.statePort.readSettledPatchAncestry({
          taskId: pendingState.taskId,
          runId: pendingState.runId,
          resultingRepositoryRevisionDigest: pendingState.repositoryRevisionDigest,
        });
        const beforeReceiptDigest = beforeAncestry
          ? computeCanonicalSha256({
              admissionContext: beforeAncestry.admissionContext,
              claim: beforeAncestry.claim,
              attempt: beforeAncestry.attempt,
              outcome: beforeAncestry.outcome,
              settlement: beforeAncestry.settlement,
            })
          : '';
        const d1 = setup.verificationApprovalPort.getRecordedBindings().find(binding => binding.decisionId.startsWith('dec-verify-'));
        const snapshot = await setup.statePort.readVerificationAuthoritySnapshot(pendingState.taskId);
        if (d1 && snapshot) {
          const nextAuthority = {
            ...setup.authorityRef,
            decisionAuthorityGeneration: snapshot.decisionAuthorityGeneration + 1,
          };
          const publication = await setup.statePort.publishAuthority({ authorityRef: nextAuthority });
          if (publication.status === 'published') {
            setup.verificationApprovalPort.scriptDecision({ ...d1, status: 'approved' }, nextAuthority.decisionAuthorityGeneration);
            const resumed = await runUC03Graph(setup.task, setup.ports, routeConfig, pendingState);
            approvalStages.push(resumed.outcome);
            result = resumed;
          } else {
            approvalStages.push(`publication-${publication.status}`);
          }
        } else {
          approvalStages.push('missing-d1-or-snapshot');
        }
        const afterAncestry = await setup.statePort.readSettledPatchAncestry({
          taskId: pendingState.taskId,
          runId: pendingState.runId,
          resultingRepositoryRevisionDigest: pendingState.repositoryRevisionDigest,
        });
        const afterReceiptDigest = afterAncestry
          ? computeCanonicalSha256({
              admissionContext: afterAncestry.admissionContext,
              claim: afterAncestry.claim,
              attempt: afterAncestry.attempt,
              outcome: afterAncestry.outcome,
              settlement: afterAncestry.settlement,
            })
          : '';
        return { result, reviewerCalls, guardReasons, approvalStages, reviewedOwnerState, patchReceiptUnchanged: !!beforeReceiptDigest && beforeReceiptDigest === afterReceiptDigest };
      }
    }
    return { result, reviewerCalls, guardReasons, approvalStages, reviewedOwnerState, patchReceiptUnchanged: false };
  };

  // A first source run captures the mock owners' actual baseline, checks, patch revision, and review record.
  const probe = createTestSetup({ contextualApprovalIssuer: true });
  const probeInitialState = createGraphTaskState(probe.task);
  await seedGraphTaskState(probe.statePort, probeInitialState);
  const baselineCheck = probe.task.requiredChecks[0];
  assert.ok(baselineCheck);
  const baselineAdmission = await probe.trustedExpectedContext.admissionContextForCheck?.({
    check: baselineCheck,
    action: {
      actionId: baselineCheck.checkId,
      kind: 'run_command',
      executable: baselineCheck.executable,
      argv: [...baselineCheck.argv],
      workingDirectory: baselineCheck.workingDirectory ?? 'tests',
      purpose: baselineCheck.purpose,
    },
    currentState: probeInitialState,
  });
  const baselineAdmissionValidation = baselineAdmission ? validateRepositoryAdmissionV02(baselineAdmission, createTestRepositoryAdmissionTrustedContextV02(baselineAdmission)) : undefined;
  let observedReview: ReviewResult | undefined;
  let observedRequest: ProviderRequest | undefined;
  const probeRun = await runPassingMockRoute(
    probe,
    undefined,
    (review, request) => {
      observedReview = review;
      observedRequest = request;
    },
    probeInitialState,
  );
  assert.equal(
    probeRun.result.outcome,
    'IMPLEMENTED_UNVERIFIED',
    JSON.stringify({
      reasons: probeRun.result.reasons,
      approvalStages: probeRun.approvalStages,
      state: probeRun.result.state,
      guardReasons: probeRun.guardReasons,
      baselineAdmissionValidation,
    }),
  );
  const probeState = probeRun.result.state;
  const baselineWrite = probe.baselineEvidenceRequest;
  assert.ok(baselineWrite, 'Mock route did not persist its baseline evidence');
  assert.ok(probeState, 'Mock route did not retain the owner task state');
  assert.ok(
    observedReview && observedRequest,
    `Mock route did not reach independently accounted review: ${JSON.stringify({
      guardReasons: probeRun.guardReasons,
      resultReasons: probeRun.result.reasons,
      verificationAdmissions: probe.verificationAdmissions.map(context => validateRepositoryAdmissionV02(context, createTestRepositoryAdmissionTrustedContextV02(context))),
    })}`,
  );
  const ownerReview = observedReview;
  const ownerRequest = observedRequest;
  assert.equal(probeState.node, 'Repair');
  assert.equal(probeState.nextAction, 'halt-missing-completion-evidence');
  const baseline: Baseline = {
    evidenceId: `uc04://baseline/${probe.task.taskId}/1`,
    repositorySnapshotDigest: baselineWrite.content.repositorySnapshotDigest,
    checkSetDigest: baselineWrite.content.checkSetDigest,
    reproductionFailureSignature: baselineWrite.content.reproductionFailureSignature,
    checkResults: baselineWrite.content.checkResults,
    testProtectionDigest: baselineWrite.content.testProtectionDigest,
  };
  const diffInfo = await probe.repositoryPort.inspectDiff(probe.task.initialRevisionDigest);
  const protectedSnapshot = await probe.hostAuthority.loadSnapshot({
    taskId: probe.task.taskId,
    workspaceId: probeState.workspaceId,
    repositoryId: probe.task.repositoryId,
    expectedRevisionDigest: probeState.repositoryRevisionDigest,
    expectedCriteriaDigest: computeCanonicalSha256(probe.task.acceptanceCriteria),
    expectedCheckSetDigest: computeCheckSetDigest(probe.task.requiredChecks),
    expectedTestFiles: probe.trustedExpectedContext.expectedTestFiles,
  });
  const deliveryTrustedContext: NonNullable<StateTransitionOptions['trusted']> = {
    ...(createPlanApprovalContext(probe.task)[3] ?? {}),
    completion: {
      taskId: probe.task.taskId,
      runId: probeState.runId,
      repositoryRevisionDigest: probeState.repositoryRevisionDigest,
      diffDigest: diffInfo.diffDigest,
      checkSetDigest: computeCheckSetDigest(probe.task.requiredChecks),
      baselineRef: baseline.evidenceId,
      criteriaDigest: computeCanonicalSha256(probe.task.acceptanceCriteria),
      authorizedDiffDigest: diffInfo.diffDigest,
      protectedTestsDigest: computeTestProtectionDigest(protectedSnapshot.testFiles),
      originalProtectedTestsDigest: baseline.testProtectionDigest,
      reviewerRoleConfigId: ownerReview.reviewerRoleConfigId,
      reviewIterationReservationRef: ownerRequest.reservationRef,
      checks: probe.task.requiredChecks.map(check => ({
        checkId: check.checkId,
        outcome: 'pass' as const,
        repositoryRevisionDigest: probeState.repositoryRevisionDigest,
        diffDigest: diffInfo.diffDigest,
      })),
      review: ownerReview,
    },
  };
  // The halted Repair and the delivering Deliver are both written one version past the same Review state.
  const deliveryStateVersion = probeState.stateVersion;
  const setup = createTestSetup({ contextualApprovalIssuer: true, transitionContexts: { [deliveryStateVersion]: deliveryTrustedContext } });
  const { task, statePort, repositoryPort } = setup;
  const { result, reviewerCalls, approvalStages, reviewedOwnerState, patchReceiptUnchanged } = await runPassingMockRoute(setup, deliveryTrustedContext);

  assert.equal(result.outcome, 'COMPLETED', result.reasons.join('; '));
  assert.ok(result.state !== null);
  assert.equal(result.state.node, 'Deliver');
  assert.ok(result.finalReport !== undefined);
  assert.equal(result.finalReport.isComplete, true);
  const executionEvidence = result.executionEvidence;
  assert.ok(executionEvidence?.baseline);
  assert.equal(executionEvidence?.verificationResults?.length, task.requiredChecks.length);
  assert.ok(executionEvidence?.reviewRequest);
  assert.ok(executionEvidence?.reviewResult);
  assert.ok(executionEvidence?.patchAdmission);
  assert.ok(executionEvidence?.patchReceipt);
  assert.deepEqual(executionEvidence?.finalState, result.state);
  assert.equal(Object.getOwnPropertyDescriptor(result, 'executionEvidence')?.enumerable, false);
  assert.equal(({ ...result } as typeof result).executionEvidence, undefined);
  assert.doesNotMatch(JSON.stringify(result), /executionEvidence|patchAdmission|patchReceipt/u);
  assert.ok(Object.isFrozen(executionEvidence));
  assert.ok(Object.isFrozen(executionEvidence.verificationResults));
  assert.equal(result.finalReport.outcome, 'COMPLETED');
  assert.equal(result.finalReport.evidence.verificationRefs.length, task.requiredChecks.length);
  assert.ok(result.finalReport.evidence.baselineRef);
  assert.ok(result.finalReport.evidence.reviewRef);
  assert.equal(result.finalReport.delivery?.outcome, 'COMPLETED');
  assert.deepEqual(await statePort.loadTask(task.taskId), result.state);
  assert.ok(setup.verificationApprovalPort);
  const verificationDecision = setup.verificationApprovalPort.getRecordedBindings().find(binding => binding.decisionId.startsWith('dec-verify-'));
  assert.ok(verificationDecision);
  assert.notEqual(verificationDecision.decisionId, ROUTE_PLAN_DETAILS.decisionRef);
  assert.equal(result.state.plan?.decisionRef, verificationDecision.decisionId);
  assert.equal(result.state.activeDecisionId, undefined);
  assert.equal(reviewedOwnerState?.plan?.decisionRef, verificationDecision.decisionId);
  assert.equal(reviewedOwnerState?.activeDecisionId, verificationDecision.decisionId);
  assert.deepEqual(approvalStages, ['pending-approval', 'COMPLETED']);
  assert.equal(patchReceiptUnchanged, true);
  assert.equal(setup.verificationAdmissions.length, task.requiredChecks.length);
  assert.deepEqual(
    setup.verificationAdmissions.map(admission => (admission.subjectKind === 'repository-action' && admission.planApplicability === 'approved-plan' ? admission.checkId : undefined)).sort(),
    task.requiredChecks.map(check => check.checkId).sort(),
  );
  assert.ok(
    setup.verificationAdmissions.every(
      admission =>
        admission.subjectKind === 'repository-action' &&
        admission.planApplicability === 'approved-plan' &&
        admission.runnableNode === 'Verify' &&
        admission.planDecisionRef === verificationDecision.decisionId,
    ),
  );
  assert.equal(result.state.plan?.baselineRef, result.finalReport.evidence.baselineRef);
  assert.notEqual(result.state.repositoryRevisionDigest, task.initialRevisionDigest);
  assert.equal(repositoryPort.patches.length, 1);
  assert.equal(repositoryPort.commands.length, task.requiredChecks.length * 2);
  for (const check of task.requiredChecks) {
    assert.equal(repositoryPort.commands.filter(command => command.actionId === check.checkId).length, 1);
  }
  assert.equal(reviewerCalls, 1);
  assert.equal(statePort.getLedgers().find(ledger => ledger.scope === 'task' && ledger.kind === 'repair')?.consumed, 1);
  assert.equal(result.state.replanCount, 0);
  assert.equal(statePort.getLedgers().find(ledger => ledger.scope === 'task' && ledger.kind === 'iteration')?.consumed, 1);
  assert.equal(statePort.getJournalSnapshot().attempts.length, 1 + task.requiredChecks.length * 2 + 1);
  assert.ok(result.milestones.some(milestone => milestone.kind === 'task_completed'));

  // A mismatched reviewer claim is refused inside the model boundary, not here, and with zero
  // provider dispatch; tests/runtime/unit/model.test.ts owns that assertion.

  const staleD0Setup = createTestSetup({
    contextualApprovalIssuer: true,
    wrapContextualApprovalVerifier: issuer => ({
      async resolvePlanDecisionInContext(decisionId, context) {
        if (context.purpose === 'historical-patch') return { outcome: 'stale', reasonCode: 'STALE_D0_TEST_RECORD' };
        return issuer.resolvePlanDecisionInContext(decisionId, context);
      },
    }),
  });
  const staleD0Run = await runPassingMockRoute(staleD0Setup);
  assert.notEqual(staleD0Run.result.outcome, 'COMPLETED');
  assert.equal(staleD0Run.result.state?.node, 'Verify');
  assert.equal(staleD0Run.result.state?.plan?.decisionRef, ROUTE_PLAN_DETAILS.decisionRef);
  assert.equal(staleD0Run.result.state?.activeDecisionId, undefined);
  assert.equal(staleD0Setup.verificationApprovalPort?.getRecordedBindings().filter(binding => binding.decisionId.startsWith('dec-verify-')).length, 0);
  assert.equal(staleD0Setup.verificationAdmissions.length, 0);
  assert.equal(staleD0Setup.repositoryPort.commands.length, staleD0Setup.task.requiredChecks.length);
  assert.equal(staleD0Setup.repositoryPort.patches.length, 1);
  assert.equal(staleD0Run.reviewerCalls, 0);

  for (const keepOrdinary of [false, true]) {
    const bounded = createTestSetup({ contextualApprovalIssuer: true, initialReviewStatus: 'findings' });
    const originalReview = bounded.reviewerPort.review.bind(bounded.reviewerPort);
    bounded.reviewerPort.review = async (...args) => {
      const result = await originalReview(...args);
      const ordinary = result.findings[0];
      assert.ok(ordinary);
      const file = `${('a'.repeat(64) + '/').repeat(8)}x.py`;
      assert.equal(Buffer.byteLength(file), 524);
      return { ...result, findings: [{ ...ordinary, file }, ...(keepOrdinary ? [ordinary] : [])] };
    };
    const repaired = await runPassingMockRoute(bounded);
    assert.equal(repaired.reviewerCalls, 1);
    assert.equal(repaired.result.state?.node, 'Repair');
    assert.equal(repaired.result.state.nextAction, 'repair-review-findings');
    assert.equal(repaired.result.state.reviewFindings?.truncated, true);
    assert.deepEqual(
      repaired.result.state.reviewFindings?.findings.map(item => item.file),
      keepOrdinary ? ['src/calculator.py'] : [],
    );
  }

  const openClaimSetup = createTestSetup({ contextualApprovalIssuer: true });
  let concurrentResult: Awaited<ReturnType<typeof runUC03Graph>> | undefined;
  await runPassingMockRoute(openClaimSetup, undefined, undefined, undefined, async (current, rerun, reviewerCalls) => {
    const journal = openClaimSetup.statePort.getJournalSnapshot();
    const commandCount = openClaimSetup.repositoryPort.commands.length;
    assert.ok(journal.activeClaimId);
    concurrentResult = await rerun(current);
    assert.notEqual(concurrentResult.outcome, 'COMPLETED');
    assert.equal(openClaimSetup.repositoryPort.commands.length, commandCount);
    assert.equal(openClaimSetup.statePort.getJournalSnapshot().activeClaimId, journal.activeClaimId);
    assert.equal(reviewerCalls, 0);
  });
  assert.ok(concurrentResult);
  assert.equal(openClaimSetup.verificationAdmissions.length, openClaimSetup.task.requiredChecks.length);
  assert.equal(openClaimSetup.repositoryPort.patches.length, 1);
  assert.equal(openClaimSetup.verificationApprovalPort?.getRecordedBindings().filter(binding => binding.decisionId.startsWith('dec-verify-')).length, 1);
});

/* ------------------------------------------------------------------
 * 3. Pending Plan Approval & Resume from Restored State
 * ------------------------------------------------------------------ */

test('Pending plan approval: pauses at AwaitPlan and resumes when approved', async () => {
  const setup = createTestSetup({ initialDecision: 'pending', contextualApprovalIssuer: true });
  const { task, ports, statePort, repositoryPort, reviewerPort, trustedExpectedContext } = setup;
  await seedGraphTaskState(statePort, createGraphTaskState(task));
  let diffReads = 0;
  let reviewerCalls = 0;
  const inspectDiff = repositoryPort.inspectDiff.bind(repositoryPort);
  const review = reviewerPort.review.bind(reviewerPort);
  repositoryPort.inspectDiff = async revision => {
    diffReads += 1;
    return inspectDiff(revision);
  };
  reviewerPort.review = async (...args) => {
    reviewerCalls += 1;
    return review(...args);
  };

  // First run: should pause at AwaitPlan
  const pausedResult = await runUC03Graph(task, ports, {
    mode: 'development',
    trustedExpectedContext,
    planDetails: ROUTE_PLAN_DETAILS,
  });

  assert.equal(pausedResult.outcome, 'pending-approval');
  assert.ok(pausedResult.state !== null);
  assert.equal(pausedResult.state.node, 'AwaitPlan');
  assert.ok(pausedResult.state.plan !== undefined);
  assert.deepEqual(await statePort.loadTask(task.taskId), pausedResult.state);
  assert.equal(repositoryPort.patches.length, 0);
  assert.equal(diffReads, 0);
  assert.equal(reviewerCalls, 0);

  // Publish the explicit D0 approval at a new owner generation, then resume from the owner TaskState.
  assert.ok(setup.verificationApprovalPort);
  const d0 = setup.verificationApprovalPort.getRecordedBindings().find(binding => binding.decisionId === ROUTE_PLAN_DETAILS.decisionRef);
  const initialAuthority = await statePort.readVerificationAuthoritySnapshot(task.taskId);
  assert.ok(d0 && initialAuthority);
  const d0Authority = { ...setup.authorityRef, decisionAuthorityGeneration: initialAuthority.decisionAuthorityGeneration + 1 };
  assert.equal((await statePort.publishAuthority({ authorityRef: d0Authority })).status, 'published');
  setup.verificationApprovalPort.setV02AuthorityRef(d0Authority);
  setup.verificationApprovalPort.scriptDecision({ ...d0, status: 'approved' }, d0Authority.decisionAuthorityGeneration);
  repositoryPort.setTestResult('check-pytest-reproduction', {
    checkId: 'check-pytest-reproduction',
    outcome: 'pass',
    outputExcerpt: '1 passed',
    durationMs: 100,
  });

  // Second run: resume from restored state
  const pendingVerification = await runUC03Graph(
    task,
    ports,
    {
      mode: 'development',
      trustedExpectedContext,
      planDetails: ROUTE_PLAN_DETAILS,
      admissionContext: createMockPatchAdmissionResolver(repositoryPort, statePort),
      reviewerAdmission: createMockReviewerAdmissionResolver(statePort),
      patchContent:
        '--- a/src/calculator.py\n+++ b/src/calculator.py\n@@ -1 +1,2 @@\n-def divide(a, b): return a / b\n+def divide(a, b):\n+    if b == 0: raise CalculationError("zero denominator")\n+    return a / b\n',
      targetPaths: ['src/calculator.py'],
    },
    pausedResult.state,
  );

  assert.equal(pendingVerification.outcome, 'pending-approval');
  assert.equal(pendingVerification.state?.node, 'Verify');
  assert.deepEqual(await statePort.loadTask(task.taskId), pendingVerification.state);
  assert.ok(pendingVerification.state && pendingVerification.state.stateVersion > pausedResult.state.stateVersion);
  assert.notEqual(pendingVerification.state?.repositoryRevisionDigest, task.initialRevisionDigest);
  assert.equal(repositoryPort.patches.length, 1);
  assert.equal(repositoryPort.commands.length, 2);
  assert.equal(diffReads, 0);
  assert.equal(reviewerCalls, 0);
  const d1 = setup.verificationApprovalPort.getRecordedBindings().find(binding => binding.decisionId.startsWith('dec-verify-'));
  const verificationAuthority = await statePort.readVerificationAuthoritySnapshot(task.taskId);
  assert.ok(d1 && verificationAuthority);
  const d1Authority = { ...setup.authorityRef, decisionAuthorityGeneration: verificationAuthority.decisionAuthorityGeneration + 1 };
  assert.equal((await statePort.publishAuthority({ authorityRef: d1Authority })).status, 'published');
  setup.verificationApprovalPort.setV02AuthorityRef(d1Authority);
  setup.verificationApprovalPort.scriptDecision({ ...d1, status: 'approved' }, d1Authority.decisionAuthorityGeneration);
  const resumedResult = await runUC03Graph(
    task,
    ports,
    {
      mode: 'development',
      trustedExpectedContext,
      planDetails: ROUTE_PLAN_DETAILS,
      admissionContext: createMockPatchAdmissionResolver(repositoryPort, statePort),
      reviewerAdmission: createMockReviewerAdmissionResolver(statePort),
      patchContent:
        '--- a/src/calculator.py\n+++ b/src/calculator.py\n@@ -1 +1,2 @@\n-def divide(a, b): return a / b\n+def divide(a, b):\n+    if b == 0: raise CalculationError("zero denominator")\n+    return a / b\n',
      targetPaths: ['src/calculator.py'],
    },
    pendingVerification.state ?? undefined,
  );

  assert.equal(resumedResult.outcome, 'IMPLEMENTED_UNVERIFIED', `${resumedResult.reasons.join('; ')}; state=${resumedResult.state?.node ?? 'none'}`);
  assert.equal(resumedResult.state?.node, 'Repair');
  assert.equal(resumedResult.state?.nextAction, 'halt-missing-completion-evidence');
  assert.deepEqual(await statePort.loadTask(task.taskId), resumedResult.state);
  assert.equal(repositoryPort.patches.length, 1);
  assert.equal(repositoryPort.commands.length, 4);
  assert.equal(diffReads, 2);
  assert.equal(reviewerCalls, 1);
  assert.equal(statePort.getJournalSnapshot().authorityPublications.length, 2);
});

test('Current post-patch D1 routes failed checks through owner-admitted Repair', async () => {
  const setup = createTestSetup({ contextualApprovalIssuer: true });
  const { task, ports, statePort, repositoryPort, trustedExpectedContext } = setup;
  await seedGraphTaskState(statePort, createGraphTaskState(task));
  const patchContent = 'add the approved zero denominator guard';
  const baseAdmission = createMockPatchAdmissionResolver(repositoryPort, statePort);
  const initialConfig = {
    mode: 'development' as const,
    trustedExpectedContext,
    planDetails: ROUTE_PLAN_DETAILS,
    admissionContext: baseAdmission,
    reviewerAdmission: createMockReviewerAdmissionResolver(statePort),
    patchContent,
    targetPaths: ['src/calculator.py'],
  };

  const pending = await runUC03Graph(task, ports, initialConfig);
  assert.equal(pending.outcome, 'pending-approval');
  assert.equal(pending.state?.node, 'Verify');
  assert.ok(pending.state);
  assert.notEqual(pending.state.repositoryRevisionDigest, task.initialRevisionDigest);

  const d1 = setup.verificationApprovalPort?.getRecordedBindings().find(binding => binding.decisionId.startsWith('dec-verify-'));
  const currentAuthority = await statePort.readVerificationAuthoritySnapshot(task.taskId);
  assert.ok(d1 && currentAuthority);
  const d1Authority = { ...setup.authorityRef, decisionAuthorityGeneration: currentAuthority.decisionAuthorityGeneration + 1 };
  assert.equal((await statePort.publishAuthority({ authorityRef: d1Authority })).status, 'published');
  setup.verificationApprovalPort?.setV02AuthorityRef(d1Authority);
  setup.verificationApprovalPort?.scriptDecision({ ...d1, status: 'approved' }, d1Authority.decisionAuthorityGeneration);
  const classifyRepair = setup.approvalPort.classify.bind(setup.approvalPort);
  setup.approvalPort.classify = async action => (action.kind === 'apply_patch' ? 'ALLOWED' : classifyRepair(action));

  const regression = task.requiredChecks.find(check => check.purpose === 'regression');
  assert.ok(regression);
  const diffInfo = await repositoryPort.inspectDiff(task.initialRevisionDigest);
  const failureEvidenceId = `evidence-verif-${regression.checkId}-${computeCanonicalSha256([pending.state.runId, regression.checkId, pending.state.repositoryRevisionDigest, diffInfo.diffDigest])}`;
  repositoryPort.setCommandResult(`${regression.executable} ${regression.argv.join(' ')}`, {
    exitCode: 1,
    stdout: 'regression check failed after D1 approval',
    stderr: '',
  });
  const repairPatch = {
    diff: 'apply the owner-admitted correction after the regression failure',
    affectedPaths: ['src/calculator.py'],
    evidenceRefs: [failureEvidenceId],
    diagnosticRefs: ['execution-guard:success'],
  };
  const repairAdmissions: RepositoryAdmissionContextV02[] = [];
  const observingAdmission = async (request: Parameters<typeof baseAdmission>[0]) => {
    const resolved = await baseAdmission(request);
    if (request.state.node === 'Repair' && resolved) repairAdmissions.push(resolved.context);
    return resolved;
  };
  let reviewerCalls = 0;
  const originalReview = setup.reviewerPort.review.bind(setup.reviewerPort);
  setup.reviewerPort.review = async (...args) => {
    reviewerCalls += 1;
    return originalReview(...args);
  };
  const repairLedgerBefore = statePort.getLedgers().find(ledger => ledger.scope === 'task' && ledger.kind === 'repair')?.consumed ?? 0;
  const resumed = await runUC03Graph(
    task,
    ports,
    {
      ...initialConfig,
      admissionContext: observingAdmission,
      repairPatch,
    },
    pending.state,
  );

  assert.notEqual(resumed.outcome, 'COMPLETED');
  assert.equal(repairAdmissions.length, 1);
  const repairAdmission = repairAdmissions[0];
  assert.ok(repairAdmission);
  assert.equal(repairAdmission.runnableNode, 'Repair');
  assert.equal(repairAdmission.planDecisionRef, d1.decisionId);
  assert.equal(repairAdmission.canonicalRevision, pending.state.repositoryRevisionDigest);
  assert.equal(repositoryPort.patches.length, 2, `${resumed.outcome}: ${resumed.reasons.join('; ')}`);
  const persistedAfterRepair = await statePort.loadTask(task.taskId);
  assert.ok(persistedAfterRepair);
  assert.equal(persistedAfterRepair.repositoryRevisionDigest, repositoryPort.currentRevision);
  assert.notEqual(persistedAfterRepair.repositoryRevisionDigest, pending.state.repositoryRevisionDigest);
  assert.deepEqual(resumed.state, persistedAfterRepair);
  assert.equal(statePort.getLedgers().find(ledger => ledger.scope === 'task' && ledger.kind === 'repair')?.consumed, repairLedgerBefore + 1);
  assert.equal(reviewerCalls, 0);
  assert.equal(resumed.state?.node, 'Verify');
});

test('Rejected current post-patch D1 reports INCOMPLETE and preserves the owner hold', async () => {
  const setup = createTestSetup({ contextualApprovalIssuer: true });
  const { task, ports, statePort, repositoryPort, trustedExpectedContext } = setup;
  await seedGraphTaskState(statePort, createGraphTaskState(task));
  const admissionContext = createMockPatchAdmissionResolver(repositoryPort, statePort);
  const config = {
    mode: 'development' as const,
    trustedExpectedContext,
    planDetails: ROUTE_PLAN_DETAILS,
    admissionContext,
    reviewerAdmission: createMockReviewerAdmissionResolver(statePort),
    patchContent: 'add the approved zero denominator guard',
    targetPaths: ['src/calculator.py'],
  };
  let reviewerCalls = 0;
  const originalReview = setup.reviewerPort.review.bind(setup.reviewerPort);
  setup.reviewerPort.review = async (...args) => {
    reviewerCalls += 1;
    return originalReview(...args);
  };

  const pending = await runUC03Graph(task, ports, config);
  assert.equal(pending.outcome, 'pending-approval');
  assert.equal(pending.state?.node, 'Verify');
  assert.ok(pending.state);
  assert.deepEqual(await statePort.loadTask(task.taskId), pending.state);
  const d1 = setup.verificationApprovalPort?.getRecordedBindings().find(binding => binding.decisionId.startsWith('dec-verify-'));
  const currentAuthority = await statePort.readVerificationAuthoritySnapshot(task.taskId);
  assert.ok(d1 && currentAuthority);
  const d1Authority = { ...setup.authorityRef, decisionAuthorityGeneration: currentAuthority.decisionAuthorityGeneration + 1 };
  assert.equal((await statePort.publishAuthority({ authorityRef: d1Authority })).status, 'published');
  setup.verificationApprovalPort?.setV02AuthorityRef(d1Authority);
  setup.verificationApprovalPort?.scriptDecision({ ...d1, status: 'rejected', reason: 'owner rejected verification approval' }, d1Authority.decisionAuthorityGeneration);

  const beforeJournal = statePort.getJournalSnapshot();
  const beforeLedgers = statePort.getLedgers();
  const beforeCommands = repositoryPort.commands.length;
  const beforePatches = repositoryPort.patches.length;
  let diffReads = 0;
  const inspectDiff = repositoryPort.inspectDiff.bind(repositoryPort);
  repositoryPort.inspectDiff = async (...args) => {
    diffReads += 1;
    return inspectDiff(...args);
  };
  const rejected = await runUC03Graph(task, ports, config, pending.state);
  const afterJournal = statePort.getJournalSnapshot();
  const persisted = await statePort.loadTask(task.taskId);

  assert.equal(rejected.outcome, 'INCOMPLETE');
  assert.equal(rejected.finalReport?.outcome, 'INCOMPLETE');
  assert.equal(rejected.finalReport?.isComplete, false);
  assert.ok(rejected.reasons.some(reason => reason.includes('approval was rejected')));
  assert.deepEqual(rejected.state, persisted);
  assert.deepEqual(persisted, pending.state, 'rejection must not mutate persisted TaskState');
  assert.equal(afterJournal.mode, 'rejected');
  assert.ok(afterJournal.holdRef?.startsWith('verification-rejected-'));
  assert.equal(afterJournal.controlVersion, beforeJournal.controlVersion + 1);
  assert.equal(afterJournal.epoch, beforeJournal.epoch);
  assert.equal(afterJournal.activeAuthorityRef?.decisionAuthorityGeneration, beforeJournal.activeAuthorityRef?.decisionAuthorityGeneration);
  assert.deepEqual(afterJournal.claims, beforeJournal.claims);
  assert.deepEqual(afterJournal.attempts, beforeJournal.attempts);
  assert.deepEqual(afterJournal.outcomes, beforeJournal.outcomes);
  assert.deepEqual(statePort.getLedgers(), beforeLedgers);
  assert.equal(repositoryPort.commands.length, beforeCommands);
  assert.equal(repositoryPort.patches.length, beforePatches);
  assert.equal(diffReads, 0);
  assert.equal(reviewerCalls, 0);
});

test('Owner-minted reviewer admission satisfies the real runtime reviewer', async () => {
  const setup = createTestSetup({ contextualApprovalIssuer: true });
  const { task, ports, statePort, repositoryPort, trustedExpectedContext } = setup;
  await seedGraphTaskState(statePort, createGraphTaskState(task));
  const config = {
    mode: 'development' as const,
    trustedExpectedContext,
    planDetails: ROUTE_PLAN_DETAILS,
    admissionContext: createMockPatchAdmissionResolver(repositoryPort, statePort),
    reviewerAdmission: createMockReviewerAdmissionResolver(statePort),
    patchContent: 'add the approved zero denominator guard',
    targetPaths: ['src/calculator.py'],
  };
  const pending = await runUC03Graph(task, ports, config);
  assert.equal(pending.outcome, 'pending-approval');
  assert.ok(pending.state);
  const d1 = setup.verificationApprovalPort?.getRecordedBindings().find(binding => binding.decisionId.startsWith('dec-verify-'));
  const authority = await statePort.readVerificationAuthoritySnapshot(task.taskId);
  assert.ok(d1 && authority);
  const nextAuthority = { ...setup.authorityRef, decisionAuthorityGeneration: authority.decisionAuthorityGeneration + 1 };
  assert.equal((await statePort.publishAuthority({ authorityRef: nextAuthority })).status, 'published');
  setup.verificationApprovalPort?.setV02AuthorityRef(nextAuthority);
  setup.verificationApprovalPort?.scriptDecision({ ...d1, status: 'approved' }, nextAuthority.decisionAuthorityGeneration);

  // The real reviewer recomputes the snapshot context digest; the graph mints it through the same helper.
  const scripted = new ScriptedModelPort();
  scripted.queueResponse({
    outcome: 'observed',
    result: {
      proposal: { proposalId: 'review-1', content: JSON.stringify({ status: 'accepted', findings: [] }) },
      observedUsage: { inputTokens: 1, outputTokens: 1, billableTokens: 2, costUsd: 0.001 },
    },
  });
  const reviewer = createRuntimeReviewer({
    model: new ScriptedModelPortV02(scripted),
    resolveRepoDigest: async current => (await statePort.loadTask(current.taskId))?.repositoryRevisionDigest,
  });
  let reviewed: ReviewResult | undefined;
  setup.reviewerPort.review = async (reviewTask, diff, evidence, request, admission) => {
    // The real reviewer holds no accounting authority; this port settles the allowance around it.
    const claim = await statePort.claim(admission);
    const attempt = await statePort.beginAttempt(claim.claimId, createFixtureExecutorIdentityV02({ payloadDigest: computeRequestContentDigest(request) }));
    assert.equal((await statePort.recordOutcome(createTestProviderOutcomeReceiptV02(claim, attempt, admission))).outcome, 'settled');
    reviewed = await reviewer.review(reviewTask, diff, evidence, request, admission);
    return reviewed;
  };

  const resumed = await runUC03Graph(task, ports, config, pending.state);
  assert.ok(reviewed, `route stopped before review: ${resumed.reasons.join('; ')}`);
  assert.equal(reviewer.lastFailureReason, undefined);
  assert.equal(reviewed.status, 'accepted');
  assert.deepEqual(reviewed.findings, []);
  assert.equal(scripted.simulatedDispatches, 1);
});

/* ------------------------------------------------------------------
 * 4. Plan Rejection & Human Feedback
 * ------------------------------------------------------------------ */

test('Plan rejection: transitions to AwaitFeedback and pauses or replans', async () => {
  const { task, ports, statePort, trustedExpectedContext } = createTestSetup({
    initialDecision: 'rejected',
  });
  await seedGraphTaskState(statePort, createGraphTaskState(task));

  // First run without direction: should enter AwaitFeedback and pause
  const feedbackResult = await runUC03Graph(task, ports, {
    mode: 'development',
    trustedExpectedContext,
    planDetails: ROUTE_PLAN_DETAILS,
  });

  assert.equal(feedbackResult.outcome, 'needs-info');
  assert.ok(feedbackResult.state !== null);
  assert.equal(feedbackResult.state.node, 'AwaitFeedback');
  assert.equal(feedbackResult.state.activeDecisionId, feedbackResult.state.plan?.decisionRef);

  // Now terminate via human direction
  const terminateResult = await runUC03Graph(
    task,
    ports,
    {
      mode: 'development',
      trustedExpectedContext,
      planDetails: ROUTE_PLAN_DETAILS,
      trustedDirection: {
        directive: 'terminate',
        taskId: task.taskId,
        workspaceId: feedbackResult.state.workspaceId,
        repositoryRevisionDigest: feedbackResult.state.repositoryRevisionDigest,
        stateVersion: feedbackResult.state.stateVersion,
        planVersion: feedbackResult.state.planVersion,
        rejectedDecisionId: feedbackResult.state.plan?.decisionRef ?? 'dec-plan-rejected',
        strategyDigest: feedbackResult.state.plan?.strategyDigest ?? '',
      },
    },
    feedbackResult.state,
  );

  assert.equal(terminateResult.outcome, 'INCOMPLETE');
  assert.equal(terminateResult.state?.node, 'Incomplete');
});

/* ------------------------------------------------------------------
 * 5. Verification Failure & Repair Route
 * ------------------------------------------------------------------ */

test('Verification failure: routes to Repair on test failure', async () => {
  const { task, ports, statePort, repositoryPort, trustedExpectedContext } = createTestSetup({
    initialDecision: 'approved',
  });
  await seedGraphTaskState(statePort, createGraphTaskState(task));

  // Script post-patch test run to fail (regression check fails)
  repositoryPort.setTestResult('check-pytest-regression', {
    checkId: 'check-pytest-regression',
    outcome: 'fail',
    outputExcerpt: 'FAILED tests/test_calculator.py - AssertionError',
    durationMs: 120,
  });
  repositoryPort.setCommandResult('pytest -q tests/test_calculator.py', {
    exitCode: 1,
    stdout: 'FAILED tests/test_calculator.py - AssertionError',
    stderr: '',
  });

  const result = await runUC03Graph(task, ports, {
    mode: 'development',
    trustedExpectedContext,
    planDetails: ROUTE_PLAN_DETAILS,
    admissionContext: createMockPatchAdmissionResolver(repositoryPort, statePort),
    patchContent: '--- a/src/calculator.py\n+++ b/src/calculator.py\n@@ -1 +1,2 @@\n-def divide(a, b): return a / b\n+def divide(a, b): return 0\n',
    targetPaths: ['src/calculator.py'],
  });

  // Repair without repair proposal stops at INCOMPLETE
  assert.equal(result.outcome, 'INCOMPLETE');
  assert.ok(
    result.milestones.some(m => m.node === 'Repair' || m.kind === 'task_failed'),
    'Expected Repair or task_failed milestone',
  );
});

for (const evidenceKind of ['verification', 'review'] as const) {
  test(`Repair forwards its exact owner receipt after ${evidenceKind} failure`, async () => {
    const { task, ports, statePort, repositoryPort, trustedExpectedContext, approvalPort } = createTestSetup();
    const checkSetDigest = computeCheckSetDigest(task.requiredChecks);
    const baselineRef = `uc04://baseline/${task.taskId}/1`;
    const strategyDigest = computeCanonicalSha256(ROUTE_PLAN_DETAILS.strategy);
    const plan: FixPlan = {
      planVersion: 1,
      diagnosis: ROUTE_PLAN_DETAILS.diagnosis,
      suspectedCauseLocations: [...ROUTE_PLAN_DETAILS.suspectedCauseLocations],
      evidenceRefs: [baselineRef],
      strategy: ROUTE_PLAN_DETAILS.strategy,
      scopedChanges: [...ROUTE_PLAN_DETAILS.scopedChanges],
      checkSetDigest,
      baselineRef,
      strategyDigest,
      decisionRef: ROUTE_PLAN_DETAILS.decisionRef,
    };
    const failureDigest = computeCanonicalSha256(`failure-${evidenceKind}`);
    const verificationFailure: VerificationResult = {
      evidenceId: `evidence-failed-${evidenceKind}`,
      taskId: task.taskId,
      runId: 'run-graph-001',
      actionId: 'action-verify-check-pytest-reproduction',
      phase: 'focused',
      repoDigest: task.initialRevisionDigest,
      diffDigest: failureDigest,
      commandIdentity: 'pytest -q tests/test_calculator.py -k test_divide_zero',
      outcome: 'fail',
      testedIds: ['check-pytest-reproduction'],
      diagnosticRefs: [`verify-${evidenceKind}-failure`],
    };
    const reviewFailure: ReviewResult = {
      reviewId: `review-failed-${evidenceKind}`,
      status: 'findings',
      repoDigest: task.initialRevisionDigest,
      diffDigest: failureDigest,
      checkSetDigest,
      reviewerRoleConfigId: 'reviewer-config-route-test',
      iterationReservationRef: 'review-allowance-route-test',
      findings: [{ file: 'src/calculator.py', line: 1, side: 'new', severity: 'error', message: 'Zero check is missing', evidenceRef: `review-${evidenceKind}-finding` }],
    };
    const failure = evidenceKind === 'verification' ? verificationFailure : reviewFailure;
    const evidenceRefs =
      evidenceKind === 'verification'
        ? [baselineRef, verificationFailure.evidenceId, verificationFailure.actionId, ...verificationFailure.diagnosticRefs]
        : [baselineRef, reviewFailure.reviewId, reviewFailure.iterationReservationRef, `review-${evidenceKind}-finding`];
    const repairState = createGraphTaskState(task, {
      stateVersion: 1,
      node: 'Repair',
      plan,
      activeDecisionId: plan.decisionRef,
      changedPaths: ['src/calculator.py'],
      evidenceRefs,
      ...(evidenceKind === 'review' ? { latestReviewRef: reviewFailure.reviewId, reviewRefs: [reviewFailure.reviewId] } : {}),
    });
    await seedGraphTaskState(statePort, repairState);
    approvalPort.classify = async () => 'ALLOWED';
    approvalPort.validateBinding = async () => true;
    const repairPatch = {
      diff: 'add a zero denominator guard',
      affectedPaths: ['src/calculator.py'],
      evidenceRefs: [evidenceKind === 'verification' ? verificationFailure.evidenceId : reviewFailure.reviewId],
      diagnosticRefs: evidenceKind === 'verification' ? [...verificationFailure.diagnosticRefs] : [`review-${evidenceKind}-finding`],
    };
    const baseline: Baseline = {
      evidenceId: baselineRef,
      repositorySnapshotDigest: task.initialRevisionDigest,
      checkSetDigest,
      reproductionFailureSignature: 'baseline reproduction failed',
      checkResults: task.requiredChecks.map(check => ({ checkId: check.checkId, outcome: check.purpose === 'reproduction' ? 'fail' : 'pass', outputExcerpt: 'mock check', durationMs: 1 })),
      testProtectionDigest: computeCanonicalSha256('protected-test-snapshot'),
    };
    const retainedPatch: NonNullable<UC03GraphConfig['retainedPatch']> = async () => ({
      outcome: 'retained',
      request: {
        task,
        state: repairState,
        patchContent: repairPatch.diff,
        targetPaths: repairPatch.affectedPaths,
        failureEvidence: [failure],
      },
    });
    const pending = await runUC03Graph(
      task,
      ports,
      {
        mode: 'development',
        trustedExpectedContext,
        retainedPatch,
        admissionContext: () => ({ outcome: 'pending-approval', decisionId: 'pending-repair-action' }),
      },
      repairState,
    );
    assert.equal(pending.outcome, 'pending-approval', pending.reasons.join('; '));
    assert.equal(pending.state?.node, 'Repair');
    assert.equal(repositoryPort.patches.length, 0, 'pending repair cannot dispatch');
    // A TaskState-only continuation has lost graph-local failureEvidence; the retained original restores it.
    const graphState = createGraphState({ task, state: repairState, baseline });
    const repaired = await createRepairNode(ports, {
      mode: 'development',
      trustedExpectedContext,
      trustedTransitionContext: createPlanApprovalContext(task)[3],
      admissionContext: createMockPatchAdmissionResolver(repositoryPort, statePort),
      retainedPatch,
    })(graphState);

    assert.equal(repaired.terminalOutcome, undefined, repaired.reasons?.join('; '));
    assert.equal(repaired.state?.node, 'Verify');
    assert.equal(repaired.patchAdmission?.context.runnableNode, 'Repair');
    assert.ok(repaired.patchReceipt);
    assert.equal(repaired.patchReceipt.outcome.observedResultRevisionDigest, repaired.state?.repositoryRevisionDigest);
    const repairedState = repaired.state;
    assert.ok(repairedState);
    const nextEvidence = createGraphState({ task, state: repairedState, baseline, failureEvidence: [failure], patchAdmission: repaired.patchAdmission, patchReceipt: repaired.patchReceipt });
    assert.equal(validSettledPatchEvidence(nextEvidence, task, repairedState), true);
    const staleState = { ...repairedState, repositoryRevisionDigest: task.initialRevisionDigest };
    assert.equal(validSettledPatchEvidence({ ...nextEvidence, state: staleState }, task, staleState), false);
    assert.equal(repositoryPort.patches.length, 1);
    assert.equal(statePort.getJournalSnapshot().attempts.length, 1);
    assert.equal(statePort.getLedgers().find(ledger => ledger.scope === 'task' && ledger.kind === 'repair')?.consumed, 1);
  });
}

/* ------------------------------------------------------------------
 * 6. CLI Thin Adapter Tests
 * ------------------------------------------------------------------ */

test('CLI: rejects missing task arguments and unknown flags', async () => {
  const noArgs = await runUC03Cli([]);
  assert.equal(noArgs.exitCode, 2);

  const unknown = await runUC03Cli(['--task', 'task.json', '--wat', 'value']);
  assert.equal(unknown.exitCode, 2);
  assert.ok(unknown.output.includes('INVALID_ARGUMENTS'));
  const badMode = await runUC03Cli(['--task', 'task.json', '--mode', 'real']);
  assert.equal(badMode.exitCode, 2);
});

test('CLI: validates task file with --command validate', async () => {
  const task = createFixtureBugTask();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uc03-cli-test-'));
  const taskFile = path.join(tmpDir, 'task.json');
  fs.writeFileSync(taskFile, JSON.stringify(task, null, 2), 'utf8');

  try {
    const res = await runUC03Cli(['--task-file', taskFile, '--command', 'validate']);
    assert.equal(res.exitCode, 0);
    assert.ok(res.output.includes('"outcome":"ok"'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CLI: rejects unavailable production configuration on run', async () => {
  const task = createFixtureBugTask();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uc03-cli-test-'));
  const taskFile = path.join(tmpDir, 'task.json');
  const configFile = path.join(tmpDir, 'trusted-config.json');
  fs.writeFileSync(taskFile, JSON.stringify(task, null, 2), 'utf8');
  fs.writeFileSync(configFile, JSON.stringify({ mode: 'production' }), 'utf8');

  try {
    const res = await runUC03Cli(['--task', taskFile, '--config', configFile, '--mode', 'production']);
    assert.equal(res.exitCode, 5);
    assert.ok(res.output.includes('unavailable-production-configuration'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CLI source entry point writes output and exits nonzero when real ports are unavailable', () => {
  const task = createFixtureBugTask();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uc03-cli-process-'));
  const taskFile = path.join(tmpDir, 'task.json');
  const configFile = path.join(tmpDir, 'trusted-config.json');
  const outputFile = path.join(tmpDir, 'report.json');
  fs.writeFileSync(taskFile, JSON.stringify(task), 'utf8');
  fs.writeFileSync(configFile, JSON.stringify({ mode: 'production' }), 'utf8');

  try {
    const cliPath = path.resolve(process.cwd(), 'src/cli/uc03.ts');
    const child = spawnSync(process.execPath, ['--experimental-strip-types', cliPath, '--task', taskFile, '--config', configFile, '--output', outputFile], { cwd: process.cwd(), encoding: 'utf8' });
    assert.equal(child.status, 5, child.stderr || child.stdout);
    assert.ok(child.stdout.includes('unavailable-production-configuration'));
    assert.match(fs.readFileSync(outputFile, 'utf8'), /"outcome":"unavailable-production-configuration"/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

function assertSafeCliError(output: string, code: string, protectedContent: string): void {
  assert.ok(Buffer.byteLength(output, 'utf8') <= 256);
  assert.equal(output.includes(protectedContent), false);
  const result = JSON.parse(output) as { readonly error?: unknown };
  assert.equal(result.error, code);
}

function trackRuntimePortCalls(ports: UC03GraphPorts): { readonly ports: UC03GraphPorts; readonly calls: string[] } {
  const calls: string[] = [];
  const trackedPorts = new Proxy(ports, {
    get(target, portName, receiver) {
      const port: unknown = Reflect.get(target, portName, receiver);
      if (typeof port !== 'object' || port === null) return port;
      return new Proxy(port, {
        get(portTarget, methodName, portReceiver) {
          const method: unknown = Reflect.get(portTarget, methodName, portReceiver);
          if (typeof method !== 'function') return method;
          return (...args: unknown[]) => {
            calls.push(`${String(portName)}.${String(methodName)}`);
            return Reflect.apply(method, portTarget, args);
          };
        },
      });
    },
  });
  return { ports: trackedPorts, calls };
}

test('CLI: malformed task and config JSON diagnostics omit input and make no runtime port calls', async () => {
  const task = createFixtureBugTask();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uc03-cli-safe-json-'));
  const taskFile = path.join(tmpDir, 'task.json');
  const configFile = path.join(tmpDir, 'config.json');
  const tracked = trackRuntimePortCalls(createTestSetup().ports);

  try {
    const taskMarker = 'tSKR3t!!';
    fs.writeFileSync(taskFile, `${taskMarker} is not JSON`, 'utf8');
    const taskResult = await runUC03Cli(['--task', taskFile], { ports: tracked.ports });
    assert.equal(taskResult.exitCode, 2);
    assertSafeCliError(taskResult.output, 'TASK_JSON_ERROR', taskMarker);

    const configMarker = 'cFGR3t!!';
    fs.writeFileSync(taskFile, JSON.stringify(task), 'utf8');
    fs.writeFileSync(configFile, `${configMarker} is not JSON`, 'utf8');
    const configResult = await runUC03Cli(['--task', taskFile, '--config', configFile], { ports: tracked.ports });
    assert.equal(configResult.exitCode, 2);
    assertSafeCliError(configResult.output, 'CONFIG_JSON_ERROR', configMarker);
    assert.deepEqual(tracked.calls, []);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CLI: oversized malformed task and config JSON stay bounded in results and process output', async () => {
  const task = createFixtureBugTask();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uc03-cli-safe-large-'));
  const taskFile = path.join(tmpDir, 'task.json');
  const configFile = path.join(tmpDir, 'config.json');
  const taskOutputFile = path.join(tmpDir, 'task-output.json');
  const configOutputFile = path.join(tmpDir, 'config-output.json');
  const tracked = trackRuntimePortCalls(createTestSetup().ports);
  const taskMarker = 'tSKR3t!!';
  const configMarker = 'cFGR3t!!';
  const largeTaskInput = `${taskMarker} ${'x'.repeat(128 * 1024)}`;
  const largeConfigInput = `${configMarker} ${'y'.repeat(128 * 1024)}`;

  try {
    fs.writeFileSync(taskFile, largeTaskInput, 'utf8');
    const taskResult = await runUC03Cli(['--task', taskFile], { ports: tracked.ports });
    assert.equal(taskResult.exitCode, 2);
    assertSafeCliError(taskResult.output, 'TASK_JSON_ERROR', taskMarker);

    fs.writeFileSync(taskFile, JSON.stringify(task), 'utf8');
    fs.writeFileSync(configFile, largeConfigInput, 'utf8');
    const configResult = await runUC03Cli(['--task', taskFile, '--config', configFile], { ports: tracked.ports });
    assert.equal(configResult.exitCode, 2);
    assertSafeCliError(configResult.output, 'CONFIG_JSON_ERROR', configMarker);
    assert.deepEqual(tracked.calls, []);

    for (const scenario of [
      { taskInput: largeTaskInput, errorCode: 'TASK_JSON_ERROR', marker: taskMarker, outputFile: taskOutputFile, configInput: undefined },
      { taskInput: JSON.stringify(task), errorCode: 'CONFIG_JSON_ERROR', marker: configMarker, outputFile: configOutputFile, configInput: largeConfigInput },
    ]) {
      fs.writeFileSync(taskFile, scenario.taskInput, 'utf8');
      if (scenario.configInput !== undefined) fs.writeFileSync(configFile, scenario.configInput, 'utf8');
      const cliArgs = [
        '--experimental-strip-types',
        path.resolve(process.cwd(), 'src/cli/uc03.ts'),
        '--task',
        taskFile,
        '--output',
        scenario.outputFile,
        ...(scenario.configInput === undefined ? [] : ['--config', configFile]),
      ];
      const child = spawnSync(process.execPath, cliArgs, { cwd: process.cwd(), encoding: 'utf8' });
      assert.equal(child.status, 2);
      assertSafeCliError(child.stdout.trimEnd(), scenario.errorCode, scenario.marker);
      assert.equal(fs.existsSync(scenario.outputFile), false);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CLI: argument, validation, read, and write errors omit input and paths', async () => {
  const task = createFixtureBugTask();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uc03-cli-safe-errors-'));
  const taskFile = path.join(tmpDir, 'task.json');
  const protectedPathMarker = 'PATH_MARKER_SECRET';
  const tracked = trackRuntimePortCalls(createTestSetup().ports);

  try {
    const argumentMarker = 'ARGUMENT_MARKER_SECRET';
    const argumentResult = await runUC03Cli([`--${argumentMarker}`], { ports: tracked.ports });
    assert.equal(argumentResult.exitCode, 2);
    assertSafeCliError(argumentResult.output, 'INVALID_ARGUMENTS', argumentMarker);

    fs.writeFileSync(taskFile, JSON.stringify({ [argumentMarker]: 'protected value' }), 'utf8');
    const validationResult = await runUC03Cli(['--task', taskFile], { ports: tracked.ports });
    assert.equal(validationResult.exitCode, 2);
    assertSafeCliError(validationResult.output, 'INVALID_TASK_PAYLOAD', argumentMarker);

    const missingTaskResult = await runUC03Cli(['--task', path.join(tmpDir, `${protectedPathMarker}.json`)], { ports: tracked.ports });
    assert.equal(missingTaskResult.exitCode, 2);
    assertSafeCliError(missingTaskResult.output, 'TASK_READ_ERROR', protectedPathMarker);

    fs.writeFileSync(taskFile, JSON.stringify(task), 'utf8');
    const missingConfigResult = await runUC03Cli(['--task', taskFile, '--config', path.join(tmpDir, `${protectedPathMarker}.json`)], { ports: tracked.ports });
    assert.equal(missingConfigResult.exitCode, 2);
    assertSafeCliError(missingConfigResult.output, 'CONFIG_READ_ERROR', protectedPathMarker);

    const outputDirectory = path.join(tmpDir, protectedPathMarker);
    fs.mkdirSync(outputDirectory);
    const writeResult = await runUC03Cli(['--task', taskFile, '--command', 'validate', '--output', outputDirectory], { ports: tracked.ports });
    assert.equal(writeResult.exitCode, 2);
    assertSafeCliError(writeResult.output, 'OUTPUT_WRITE_ERROR', protectedPathMarker);

    const runMarker = 'RUN_MARKER_SECRET';
    const throwingPorts = new Proxy(tracked.ports, {
      get() {
        throw new Error(runMarker);
      },
    });
    fs.writeFileSync(path.join(tmpDir, 'config.json'), JSON.stringify({ mode: 'production' }), 'utf8');
    const runResult = await runUC03Cli(['--task', taskFile, '--config', path.join(tmpDir, 'config.json')], { ports: throwingPorts });
    assert.equal(runResult.exitCode, 1);
    assertSafeCliError(runResult.output, 'UC03_RUN_FAILED', runMarker);
    assert.deepEqual(tracked.calls, []);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('production runner refuses a real-labeled reviewer without canonical accounting before effects', async () => {
  const { task, ports } = createTestSetup();
  let calls = 0;
  const realPorts = {
    ...ports,
    statePort: {
      ...ports.statePort,
      provenance: 'real' as const,
      loadTask: async () => {
        calls++;
        return null;
      },
    },
    approvalPort: { ...ports.approvalPort, provenance: 'real' as const },
    repositoryPort: { ...ports.repositoryPort, provenance: 'real' as const },
    modelPort: { ...ports.modelPort, provenance: 'real' as const },
    reviewerPort: {
      ...ports.reviewerPort,
      provenance: 'real' as const,
      review: async () => {
        calls++;
        throw new Error('Unaccounted dispatch');
      },
    },
    executionGuard: undefined,
  };
  const result = await runUC03Graph(task, realPorts, { mode: 'production' });
  assert.equal(result.outcome, 'INCOMPLETE');
  assert.equal(result.state, null);
  assert.ok(result.reasons.some(reason => reason.includes('canonical accounted model ingress')));
  assert.equal(calls, 0);
});

test('Route identifies a bounded approval deadline without exposing exception text', async () => {
  const { ApprovalServiceError } = await import('../../../src/approvals/service.ts');
  const { task, ports, statePort, trustedExpectedContext } = createTestSetup();
  await seedGraphTaskState(statePort, createGraphTaskState(task, { node: 'Validate' }));
  statePort.getUnderlying().transition = async () => {
    const error = new ApprovalServiceError('unavailable', 'approval-operation-deadline-exceeded');
    error.message = 'MARKER_SECRET_APPROVAL_EXCEPTION';
    throw error;
  };
  const result = await runUC03Graph(task, ports, { mode: 'development', trustedExpectedContext, planDetails: ROUTE_PLAN_DETAILS });
  assert.equal(result.outcome, 'INCOMPLETE');
  assert.ok(result.diagnostic?.limitations.includes('Thrown error class: ApprovalServiceError; code: approval-operation-deadline-exceeded'));
  assert.equal(result.diagnostic?.component, 'approval');
  assert.equal(result.diagnostic?.reasonCode, 'approval-operation-deadline-exceeded');
  assert.equal(result.diagnostic?.attributionConfidence, 'observed');
  assert.equal(result.diagnostic?.effects, 'unknown');
  assert.doesNotMatch(JSON.stringify(result), /MARKER_SECRET_APPROVAL_EXCEPTION/u);
});

test('Route keeps unknown approval codes on the generic thrown-route fallback', async () => {
  const { ApprovalServiceError } = await import('../../../src/approvals/service.ts');
  const { task, ports, statePort, trustedExpectedContext } = createTestSetup();
  await seedGraphTaskState(statePort, createGraphTaskState(task, { node: 'Validate' }));
  statePort.getUnderlying().transition = async () => {
    throw new ApprovalServiceError('unavailable', 'MARKER_SECRET_UNKNOWN_APPROVAL_CODE');
  };
  const result = await runUC03Graph(task, ports, { mode: 'development', trustedExpectedContext, planDetails: ROUTE_PLAN_DETAILS });
  assert.equal(result.diagnostic?.component, 'workflow');
  assert.equal(result.diagnostic?.reasonCode, 'unconfirmed-owner-transition');
  assert.equal(result.diagnostic?.attributionConfidence, 'unknown');
  assert.doesNotMatch(JSON.stringify(result), /MARKER_SECRET_UNKNOWN_APPROVAL_CODE/u);
});

test('Route classifies bounded project errors and omits unsafe codes and plain Error messages', async () => {
  class OwnerTransitionError extends Error {
    readonly code: string;
    constructor(code: string) {
      super('DO_NOT_RETAIN_MESSAGE https://private.invalid/payload');
      this.code = code;
    }
  }
  const constructorless = [null, undefined].map(constructor => Object.defineProperty(new Error('DO_NOT_RETAIN_MESSAGE'), 'constructor', { value: constructor }));
  for (const [error, expected] of [
    ...constructorless.map(error => [error, 'Thrown error class: unknown'] as const),
    [new OwnerTransitionError('owner-state-conflict'), 'Thrown error class: OwnerTransitionError; code: owner-state-conflict'],
    [new OwnerTransitionError('https://private.invalid/DO_NOT_RETAIN_CODE'), 'Thrown error class: OwnerTransitionError'],
    [new Error('DO_NOT_RETAIN_MESSAGE'), 'Thrown error class: unknown'],
  ] as const) {
    const { task, ports, statePort, trustedExpectedContext } = createTestSetup();
    await seedGraphTaskState(statePort, createGraphTaskState(task, { node: 'Validate' }));
    statePort.getUnderlying().transition = async () => {
      throw error;
    };
    const result = await runUC03Graph(task, ports, { mode: 'development', trustedExpectedContext, planDetails: ROUTE_PLAN_DETAILS });
    assert.equal(result.diagnostic?.reasonCode, 'unconfirmed-owner-transition');
    assert.ok(result.diagnostic?.limitations.includes(expected));
    assert.doesNotMatch(JSON.stringify(result), /DO_NOT_RETAIN|private\.invalid/u);
  }
});

test('Route reports the operation and deadline of an actual stalled approval service call', async () => {
  const { createApprovalServiceCore } = await import('../../../src/approvals/service-v01.ts');
  const { recoveryProfile } = await import('../support/uc05/mock-recovery.ts');
  const { task, ports, statePort, trustedExpectedContext } = createTestSetup();
  const { service } = createApprovalServiceCore({
    taskId: task.taskId,
    profile: { ...recoveryProfile, operationDeadlineMs: 20, commandRules: recoveryProfile.commandRules.map(rule => ({ ...rule, timeoutMs: 20 })) },
    context: {
      loadForAction: () =>
        new Promise(() => {
          /* Host never responds. */
        }),
      loadForDecision: () =>
        new Promise(() => {
          /* Host never responds. */
        }),
    },
  });
  await seedGraphTaskState(statePort, createGraphTaskState(task, { node: 'Validate' }));
  statePort.getUnderlying().transition = async () => {
    await service.requestDecision(createTestApprovalBinding({ status: 'pending' }));
    throw new Error('Expected deadline');
  };
  const result = await runUC03Graph(task, ports, { mode: 'development', trustedExpectedContext, planDetails: ROUTE_PLAN_DETAILS });
  assert.equal(result.diagnostic?.component, 'approval');
  assert.equal(result.diagnostic?.reasonCode, 'approval-operation-deadline-exceeded');
  assert.ok(result.diagnostic?.limitations.some(line => line.includes('operation: requestDecision; deadlineMs: 20')));
  const { observeAndGradeWorkflowResult } = await import('../../../eval/uc03/workflow-driver.ts');
  const digest = task.initialRevisionDigest;
  const observation = await observeAndGradeWorkflowResult(
    {
      task,
      expectedWait: null,
      entry: {
        catalogEntryId: 'entry-C01',
        caseId: 'C01',
        version: '1.0.0',
        caseDigest: digest,
        publicTaskDigest: digest,
        initialRepositoryDigest: digest,
        fixturePath: 'fixture.json',
        fixtureDigest: digest,
        grader: { version: '1.0.0', digest, path: 'grader.json' },
      },
    },
    result,
    undefined,
    'controlled-model',
    'real',
  );
  assert.ok(observation.limitations.some(line => line.includes('operation: requestDecision; deadlineMs: 20')));
});

/* ------------------------------------------------------------------
 * 7. T026 Historical Gap Route Witnesses (Replan, STD-R3-002, SPEC-R3-001)
 * ------------------------------------------------------------------ */

function createDynamicRouteSetup(overrides?: {
  initialDecision?: 'approved' | 'pending' | 'rejected';
  initialReviewStatus?: 'accepted' | 'findings';
  initialFiles?: Readonly<Record<string, string>>;
  taskOverrides?: Partial<BugTask>;
  transitionContextFor?: (next: Readonly<TaskState>) => NonNullable<StateTransitionOptions['trusted']> | undefined;
}) {
  const checkRepro = createFixtureCheckDefinition({
    checkId: 'check-pytest-reproduction',
    executable: 'pytest',
    argv: ['-q', 'tests/test_calculator.py', '-k', 'test_divide_zero'],
    purpose: 'reproduction',
  });
  const checkRegression = createFixtureCheckDefinition({
    checkId: 'check-pytest-regression',
    executable: 'pytest',
    argv: ['-q', 'tests/test_calculator.py'],
    purpose: 'regression',
  });
  const task = createFixtureBugTask({
    requiredChecks: [checkRepro, checkRegression],
    ...overrides?.taskOverrides,
  });
  const initialPlanApproval = createPlanApprovalContext(task)[3]?.approval;
  assert.ok(initialPlanApproval);
  const authorityRef = createFixturePolicyAuthorityRefV02({
    policyId: task.configId,
    policyVersion: task.configVersion,
    configId: task.configId,
    configVersion: task.configVersion,
    decisionAuthorityGeneration: 3,
  });
  const approvalIssuer = new ScriptedApprovalPort({
    decisions: [{ ...initialPlanApproval.binding, status: overrides?.initialDecision ?? 'pending' }],
    currentContext: initialPlanApproval.freshness,
    v02AuthorityRef: authorityRef,
  });
  const approvalPort = {
    provenance: 'mock' as const,
    setDecision(status: ApprovalBinding['status']) {
      const current = approvalIssuer.getRecordedBindings().at(-1) ?? initialPlanApproval.binding;
      approvalIssuer.scriptDecision({ ...current, status });
    },
    classify: (action: Parameters<ScriptedApprovalPort['classify']>[0]) => approvalIssuer.classify(action),
    requestDecision: (binding: ApprovalBinding) => approvalIssuer.requestDecision(binding),
    validateBinding: (binding: ApprovalBinding) => approvalIssuer.validateBinding(binding),
    resolve: (decisionId: string) => approvalIssuer.resolve(decisionId),
    scriptDecision: (binding: ApprovalBinding, generation?: number) => approvalIssuer.scriptDecision(binding, generation),
    scriptClassification: (actionIdOrKind: string, permission: 'ALLOWED' | 'APPROVAL_REQUIRED' | 'FORBIDDEN') => approvalIssuer.scriptClassification(actionIdOrKind, permission),
    getRecordedBindings: () => approvalIssuer.getRecordedBindings(),
    setV02AuthorityRef: (authority: PolicyAuthorityRefV02 | undefined) => approvalIssuer.setV02AuthorityRef(authority),
    resolvePlanDecisionInContext: (decisionId: string, context: Parameters<ContextualApprovalVerifierV02['resolvePlanDecisionInContext']>[1]) =>
      approvalIssuer.resolvePlanDecisionInContext(decisionId, context),
  };
  const dynamicContexts = new Map<number, NonNullable<StateTransitionOptions['trusted']>>();
  const statePort = new MemoryStatePortV02({
    initialAuthorityRef: authorityRef,
    verificationApprovalVerifier: approvalPort,
    transitionContextFor: next => {
      if (next.node === 'Patch' && next.planVersion === 1) return createPlanApprovalContext(task)[3];
      return overrides?.transitionContextFor?.(next) ?? dynamicContexts.get(next.stateVersion);
    },
  });
  const repositoryPort = new FakeRepositoryPort({
    initialRevision: task.initialRevisionDigest,
    initialFiles: overrides?.initialFiles ?? {
      'tests/test_calculator.py': 'def test_divide(): pass\n',
      'src/calculator.py': 'def divide(a, b): return a / b\n',
    },
    commandResults: {
      'pytest -q tests/test_calculator.py -k test_divide_zero': {
        exitCode: 1,
        stdout: 'FAILED tests/test_calculator.py::test_divide_zero - ZeroDivisionError: division by zero',
        stderr: '',
      },
      'pytest -q tests/test_calculator.py': {
        exitCode: 0,
        stdout: '1 passed',
        stderr: '',
      },
      default: { exitCode: 0, stdout: '1 passed', stderr: '' },
    },
  });
  repositoryPort.setStatePort(statePort);
  const ownerSettledRepositoryPort = createGraphRepositoryPort(repositoryPort, statePort);
  const modelPort = new ScriptedModelPort();
  let currentReviewStatus: 'accepted' | 'findings' = overrides?.initialReviewStatus ?? 'accepted';
  const reviewerPort: ControllableReviewerPort = {
    provenance: 'mock' as const,
    setStatus(s: 'accepted' | 'findings') {
      currentReviewStatus = s;
    },
    async review(reviewTask, diff, _evidence, request, admission, claim) {
      const effectiveClaim = claim ?? (await statePort.claim(admission));
      if (!effectiveClaim.claimId) throw new Error('Persisted reviewer allowance was not supplied by the route');
      const attempt = await statePort.beginAttempt(effectiveClaim.claimId, createFixtureExecutorIdentityV02({ payloadDigest: computeRequestContentDigest(request) }));
      if (!attempt.attemptId) throw new Error('Persisted reviewer attempt was refused');
      const outcome = await statePort.recordOutcome(
        createTestProviderOutcomeReceiptV02(effectiveClaim, attempt, admission, {
          receiptId: `prov-out-${attempt.attemptId}`,
        }),
      );
      if (outcome.outcome !== 'settled') throw new Error('Persisted reviewer allowance did not settle');
      return {
        reviewId: `review-${request.providerRequestId}`,
        status: currentReviewStatus,
        repoDigest: repositoryPort.currentRevision,
        diffDigest: computeCanonicalSha256(diff || ''),
        checkSetDigest: computeCheckSetDigest(reviewTask.requiredChecks),
        reviewerRoleConfigId: admission.providerIdentity.configId,
        iterationReservationRef: request.reservationRef,
        findings:
          currentReviewStatus === 'findings'
            ? [
                {
                  file: 'src/calculator.py',
                  line: 2,
                  side: 'new',
                  severity: 'error',
                  message: 'Zero check missing',
                },
              ]
            : [],
      };
    },
  };
  const executionGuard = createExecutionGuardV02({ ports: { statePort, repositoryPort: ownerSettledRepositoryPort, approvalPort } });
  const hostAuthority = createMockHostAuthority();
  const baselineEvidenceWriter = createMockBaselineEvidenceWriter();
  const trustedExpectedContext: TrustedHostExpectedContext = {
    taskId: task.taskId,
    workspaceId: createGraphTaskState(task).workspaceId,
    repositoryId: task.repositoryId,
    revisionDigest: task.initialRevisionDigest,
    criteriaDigest: computeCanonicalSha256(task.acceptanceCriteria),
    checkSetDigest: computeCheckSetDigest(task.requiredChecks),
    expectedTestFiles: ['tests/test_calculator.py'],
    executionGuard,
    statePort,
    admissionContextForCheck: async ({ check, action, currentState }) => {
      const ownerAuthority = await statePort.readVerificationAuthoritySnapshot(currentState.taskId);
      if (!ownerAuthority) return undefined;
      const isVerify = currentState.node === 'Verify';
      const journal = statePort.getJournalSnapshot();
      const context = createTestRepositoryCommandAdmissionContextV02({
        taskId: currentState.taskId,
        runId: currentState.runId,
        workspaceId: currentState.workspaceId,
        repositoryId: currentState.repositoryId,
        canonicalRevision: currentState.repositoryRevisionDigest,
        expectedTaskStateVersion: currentState.stateVersion,
        expectedControlVersion: journal.controlVersion,
        expectedEpoch: journal.epoch,
        policyAuthorityRef: {
          ...ownerAuthority.policyIdentity,
          decisionAuthorityGeneration: ownerAuthority.decisionAuthorityGeneration,
        },
        action,
        reservationRefs: createResourceReservationRefs(action.actionId),
        runnableNode: isVerify ? 'Verify' : 'Investigate',
        planApplicability: isVerify ? 'approved-plan' : 'pre-plan-diagnostic',
        taskCriteriaDigest: computeCanonicalSha256(task.acceptanceCriteria),
        checkSetDigest: computeCheckSetDigest(task.requiredChecks),
        checkId: check.checkId,
        testPath: 'tests/test_calculator.py',
        ...(isVerify
          ? { planBindingDigest: createPlanBindingDigest(task, currentState), planDecisionRef: currentState.plan?.decisionRef }
          : { planBindingDigest: undefined, planDecisionRef: undefined, diagnosticPurpose: check.purpose }),
      });
      repositoryPort.setExecutorIdentity(createFixtureExecutorIdentityV02({ payloadDigest: computeActionDigest(action) }));
      return context;
    },
  };
  const ports: UC03GraphPorts = {
    statePort,
    approvalPort,
    repositoryPort: ownerSettledRepositoryPort,
    modelPort,
    reviewerPort,
    hostAuthority,
    baselineEvidenceWriter,
    executionGuard,
  };
  return { task, ports, statePort, repositoryPort, approvalPort, reviewerPort, authorityRef, trustedExpectedContext, dynamicContexts };
}

test('Route Gap 1: material replan retains baseline evidence ID, enforces renewed AwaitPlan approval, and completes', async () => {
  let mintedCompletion: NonNullable<NonNullable<StateTransitionOptions['trusted']>['completion']> | undefined;
  const setup = createDynamicRouteSetup({
    initialDecision: 'rejected',
    transitionContextFor: next =>
      next.node === 'Deliver' && next.outcome === 'COMPLETED' && mintedCompletion?.repositoryRevisionDigest === next.repositoryRevisionDigest ? { completion: mintedCompletion } : undefined,
  });
  const { task, statePort, repositoryPort, approvalPort, authorityRef, trustedExpectedContext, dynamicContexts } = setup;
  await seedGraphTaskState(statePort, createGraphTaskState(task));

  const patchContent =
    '--- a/src/calculator.py\n+++ b/src/calculator.py\n@@ -1 +1,3 @@\n-def divide(a, b): return a / b\n+def divide(a, b):\n+    if b == 0: raise CalculationError("zero denominator")\n+    return a / b\n';
  const baseConfig: UC03GraphConfig = {
    mode: 'development',
    trustedExpectedContext,
    planDetails: ROUTE_PLAN_DETAILS,
    admissionContext: createMockPatchAdmissionResolver(repositoryPort, statePort),
    reviewerAdmission: createMockReviewerAdmissionResolver(statePort),
    completionContextFor: async input => {
      const record: NonNullable<NonNullable<StateTransitionOptions['trusted']>['completion']> = {
        taskId: input.task.taskId,
        runId: input.state.runId,
        repositoryRevisionDigest: input.state.repositoryRevisionDigest,
        diffDigest: input.diffInfo.diffDigest,
        checkSetDigest: input.checkSetDigest,
        baselineRef: input.baseline.evidenceId,
        criteriaDigest: computeCanonicalSha256(input.task.acceptanceCriteria),
        authorizedDiffDigest: input.diffInfo.diffDigest,
        protectedTestsDigest: input.protectedTestsDigest,
        originalProtectedTestsDigest: input.originalProtectedTestsDigest,
        reviewerRoleConfigId: input.reviewResult.reviewerRoleConfigId,
        reviewIterationReservationRef: input.reviewRequest.reservationRef,
        checks: input.verificationResults,
        review: input.reviewResult,
      };
      mintedCompletion = record;
      return structuredClone(record);
    },
    patchContent,
    targetPaths: ['src/calculator.py'],
  };

  // 1. Initial plan is rejected -> pauses at AwaitFeedback with baseline evidence ID preserved.
  const feedbackPaused = await runUC03Graph(task, setup.ports, baseConfig);
  assert.equal(feedbackPaused.outcome, 'needs-info');
  assert.equal(feedbackPaused.state?.node, 'AwaitFeedback');
  const expectedBaselineRef = `uc04://baseline/${task.taskId}/1`;
  assert.equal(feedbackPaused.state?.plan?.baselineRef, expectedBaselineRef);
  assert.ok(feedbackPaused.state?.plan);

  const direction = {
    directive: 'revise' as const,
    taskId: feedbackPaused.state.taskId,
    workspaceId: feedbackPaused.state.workspaceId,
    repositoryRevisionDigest: feedbackPaused.state.repositoryRevisionDigest,
    stateVersion: feedbackPaused.state.stateVersion,
    planVersion: feedbackPaused.state.planVersion,
    rejectedDecisionId: feedbackPaused.state.activeDecisionId ?? '',
    strategyDigest: feedbackPaused.state.plan.strategyDigest,
  };
  const revisedStrategy = 'Raise CalculationError explicitly when denominator is zero';
  const validRevisedPlan: FixPlan = {
    ...feedbackPaused.state.plan,
    strategy: revisedStrategy,
    strategyDigest: computeCanonicalSha256(revisedStrategy),
    decisionRef: undefined,
  };

  // 2. Swapping baselineRef for initialRevisionDigest must be rejected before replanPort is called.
  let replanCalls = 0;
  const renewedDecisionId = 'decision-route-renewed-002';
  let renewedPendingBinding: ApprovalBinding | undefined;
  const portsWithReplan: UC03GraphPorts = {
    ...setup.ports,
    replanPort: {
      provenance: 'mock',
      accept: async request => {
        replanCalls += 1;
        const owner = statePort.getUnderlying();
        const current = await owner.loadTask(task.taskId);
        assert.ok(current);
        const replanLedger = owner.getLedgers().find(ledger => ledger.scope === 'task' && ledger.kind === 'replan');
        assert.ok(replanLedger);
        owner.internalSetLedger({
          ...replanLedger,
          reservations: [...replanLedger.reservations, { reservationId: `res-${request.proposalId}`, keyedId: request.proposalId, amount: 1 }],
          version: replanLedger.version + 1,
        });
        const renewedPlan: FixPlan = { ...request.candidatePlan, planVersion: request.priorPlanVersion + 1, decisionRef: renewedDecisionId };
        renewedPendingBinding = createTestApprovalBinding({
          decisionId: renewedDecisionId,
          actionKind: 'fix_plan',
          normalizedActionDigest: computeCanonicalSha256({
            actionId: renewedDecisionId,
            kind: 'approve_fix_plan',
            planVersion: renewedPlan.planVersion,
            strategyDigest: renewedPlan.strategyDigest,
            diagnosisEvidenceRefs: renewedPlan.evidenceRefs,
            checkSetDigest: renewedPlan.checkSetDigest,
          }),
          taskId: task.taskId,
          workspaceId: current.workspaceId,
          repositoryRevisionDigest: current.repositoryRevisionDigest,
          policyId: task.configId,
          policyVersion: task.configVersion,
          planVersion: renewedPlan.planVersion,
          strategyDigest: renewedPlan.strategyDigest,
          baselineRef: renewedPlan.baselineRef,
          evidenceRefs: renewedPlan.evidenceRefs,
          criteriaDigest: computeCanonicalSha256(task.acceptanceCriteria),
          checkSetDigest: renewedPlan.checkSetDigest,
          status: 'pending',
        });
        approvalPort.scriptDecision(renewedPendingBinding);
        const committed: TaskState = {
          ...current,
          stateVersion: request.priorStateVersion + 2,
          node: 'AwaitPlan',
          nextAction: 'approve-fix-plan',
          planVersion: renewedPlan.planVersion,
          plan: renewedPlan,
          activeDecisionId: renewedDecisionId,
          latestReviewRef: undefined,
          reviewRefs: [],
          replanCount: request.expectedNextReplanCount,
          budgetLedgers: owner.getLedgers(),
        };
        owner.internalSetTask(committed);
        const saved = await owner.loadTask(task.taskId);
        assert.ok(saved);
        return { outcome: 'accepted', state: saved, reservationReceipt: `res-${request.proposalId}`, transitionReceipt: `tr-${request.proposalId}` };
      },
    },
  };

  const swappedBaseline = await runUC03Graph(
    task,
    portsWithReplan,
    { ...baseConfig, trustedDirection: direction, revisedPlan: { ...validRevisedPlan, baselineRef: task.initialRevisionDigest } },
    feedbackPaused.state,
  );
  assert.equal(swappedBaseline.outcome, 'INCOMPLETE');
  assert.ok(swappedBaseline.reasons.includes('candidate-plan-binding-mismatch'));
  assert.equal(replanCalls, 0);
  assert.equal(repositoryPort.patches.length, 0);

  // 3. Valid material replan commits renewed plan at AwaitPlan and pauses for renewed human approval.
  const replannedPending = await runUC03Graph(task, portsWithReplan, { ...baseConfig, trustedDirection: direction, revisedPlan: validRevisedPlan }, feedbackPaused.state);
  assert.equal(replannedPending.outcome, 'pending-approval', JSON.stringify(replannedPending.reasons));
  assert.equal(replannedPending.state?.node, 'AwaitPlan');
  assert.equal(replannedPending.state?.planVersion, 2);
  assert.equal(replannedPending.state?.replanCount, 1);
  assert.equal(replannedPending.state?.plan?.baselineRef, expectedBaselineRef);
  assert.equal(replannedPending.state?.activeDecisionId, renewedDecisionId);
  assert.equal(replanCalls, 1);
  assert.equal(repositoryPort.patches.length, 0);
  assert.ok(renewedPendingBinding && replannedPending.state);

  // 4. Approve the renewed D0 decision and verify Patch -> Verify (D1) -> Review -> Deliver -> COMPLETED.
  const snapD0 = await statePort.readVerificationAuthoritySnapshot(task.taskId);
  assert.ok(snapD0);
  const d0Authority = { ...authorityRef, decisionAuthorityGeneration: snapD0.decisionAuthorityGeneration + 1 };
  assert.equal((await statePort.publishAuthority({ authorityRef: d0Authority })).status, 'published');
  approvalPort.setV02AuthorityRef(d0Authority);
  const renewedApprovedBinding: ApprovalBinding = { ...renewedPendingBinding, status: 'approved' };
  approvalPort.scriptDecision(renewedApprovedBinding, d0Authority.decisionAuthorityGeneration);
  const validateBindingOrig = approvalPort.validateBinding.bind(approvalPort);
  const approvedPortsWithReplan: UC03GraphPorts = {
    ...portsWithReplan,
    approvalPort: {
      ...approvalPort,
      validateBinding: async (binding: ApprovalBinding) =>
        binding.decisionId === renewedDecisionId ? computeCanonicalSha256(binding) === computeCanonicalSha256(renewedApprovedBinding) : validateBindingOrig(binding),
    },
  };
  dynamicContexts.set(replannedPending.state.stateVersion + 1, {
    approval: {
      binding: renewedApprovedBinding,
      freshness: {
        currentTaskId: task.taskId,
        currentWorkspaceId: replannedPending.state.workspaceId,
        currentRepositoryRevisionDigest: task.initialRevisionDigest,
        currentPolicyId: task.configId,
        currentPolicyVersion: task.configVersion,
        currentNormalizedActionDigest: renewedApprovedBinding.normalizedActionDigest,
        currentPlanVersion: 2,
        currentStrategyDigest: validRevisedPlan.strategyDigest,
        currentBaselineRef: expectedBaselineRef,
        currentEvidenceRefs: validRevisedPlan.evidenceRefs,
        currentCriteriaDigest: computeCanonicalSha256(task.acceptanceCriteria),
        currentCheckSetDigest: validRevisedPlan.checkSetDigest,
      },
    },
  });

  const postPatchPending = await runUC03Graph(task, approvedPortsWithReplan, baseConfig, replannedPending.state);
  assert.equal(postPatchPending.outcome, 'pending-approval', JSON.stringify(postPatchPending.reasons));
  assert.equal(postPatchPending.state?.node, 'Verify');
  assert.equal(repositoryPort.patches.length, 1);

  const d1 = approvalPort.getRecordedBindings().find(binding => binding.decisionId.startsWith('dec-verify-'));
  const snapD1 = await statePort.readVerificationAuthoritySnapshot(task.taskId);
  assert.ok(d1 && snapD1 && postPatchPending.state);
  const d1Authority = { ...authorityRef, decisionAuthorityGeneration: snapD1.decisionAuthorityGeneration + 1 };
  assert.equal((await statePort.publishAuthority({ authorityRef: d1Authority })).status, 'published');
  approvalPort.setV02AuthorityRef(d1Authority);
  approvalPort.scriptDecision({ ...d1, status: 'approved' }, d1Authority.decisionAuthorityGeneration);

  const completed = await runUC03Graph(task, approvedPortsWithReplan, baseConfig, postPatchPending.state);
  assert.equal(completed.outcome, 'COMPLETED', JSON.stringify(completed.reasons));
  assert.equal(completed.state?.node, 'Deliver');
  assert.equal(completed.state?.planVersion, 2);
  assert.equal(completed.state?.replanCount, 1);
  assert.equal(completed.state?.plan?.baselineRef, expectedBaselineRef);
  assert.equal(completed.finalReport?.isComplete, true);
  assert.equal(completed.finalReport?.evidence.baselineRef, expectedBaselineRef);
});

test('Route Gap 2 (STD-R3-002): post-review accounting survives Review -> Repair CAS and completes after bounded repair', async () => {
  let mintedCompletion: NonNullable<NonNullable<StateTransitionOptions['trusted']>['completion']> | undefined;
  const setup = createDynamicRouteSetup({
    initialDecision: 'approved',
    initialReviewStatus: 'findings',
    transitionContextFor: next =>
      next.node === 'Deliver' && next.outcome === 'COMPLETED' && mintedCompletion?.repositoryRevisionDigest === next.repositoryRevisionDigest ? { completion: mintedCompletion } : undefined,
  });
  const { task, ports, statePort, repositoryPort, approvalPort, reviewerPort, authorityRef, trustedExpectedContext } = setup;
  await seedGraphTaskState(statePort, createGraphTaskState(task));

  const patchContent = '--- a/src/calculator.py\n+++ b/src/calculator.py\n@@ -1 +1,2 @@\n-def divide(a, b): return a / b\n+def divide(a, b):\n+    if b == 0: return 0\n+    return a / b\n';
  const repairDiff =
    '--- a/src/calculator.py\n+++ b/src/calculator.py\n@@ -1,3 +1,3 @@\n def divide(a, b):\n-    if b == 0: return 0\n+    if b == 0: raise CalculationError("zero denominator")\n     return a / b\n';

  let reviewerCalls = 0;
  let capturedRepairEntryState: TaskState | undefined;
  let postFindingsLedgersDigest: string | undefined;
  const origReview = reviewerPort.review.bind(reviewerPort);
  reviewerPort.review = async (reviewTask, diff, evidence, request, admission, claim) => {
    reviewerCalls += 1;
    const res = await origReview(reviewTask, diff, evidence, request, admission, claim);
    if (reviewerCalls === 1) {
      postFindingsLedgersDigest = computeCanonicalSha256(statePort.getLedgers());
      // Flip reviewer to accept on the subsequent post-repair review pass.
      reviewerPort.setStatus('accepted');
    }
    return res;
  };
  const origTransition = ports.statePort.transition.bind(ports.statePort);
  ports.statePort.transition = async (next, expectedVersion) => {
    const persisted = await origTransition(next, expectedVersion);
    if (persisted.node === 'Repair' && persisted.nextAction === 'repair-review-findings') {
      capturedRepairEntryState = persisted;
    }
    return persisted;
  };
  approvalPort.scriptClassification('apply_patch', 'ALLOWED');

  const config: UC03GraphConfig = {
    mode: 'development',
    trustedExpectedContext,
    planDetails: ROUTE_PLAN_DETAILS,
    admissionContext: createMockPatchAdmissionResolver(repositoryPort, statePort),
    reviewerAdmission: createMockReviewerAdmissionResolver(statePort),
    completionContextFor: async input => {
      const record: NonNullable<NonNullable<StateTransitionOptions['trusted']>['completion']> = {
        taskId: input.task.taskId,
        runId: input.state.runId,
        repositoryRevisionDigest: input.state.repositoryRevisionDigest,
        diffDigest: input.diffInfo.diffDigest,
        checkSetDigest: input.checkSetDigest,
        baselineRef: input.baseline.evidenceId,
        criteriaDigest: computeCanonicalSha256(input.task.acceptanceCriteria),
        authorizedDiffDigest: input.diffInfo.diffDigest,
        protectedTestsDigest: input.protectedTestsDigest,
        originalProtectedTestsDigest: input.originalProtectedTestsDigest,
        reviewerRoleConfigId: input.reviewResult.reviewerRoleConfigId,
        reviewIterationReservationRef: input.reviewRequest.reservationRef,
        checks: input.verificationResults,
        review: input.reviewResult,
      };
      mintedCompletion = record;
      return structuredClone(record);
    },
    patchContent,
    targetPaths: ['src/calculator.py'],
    repairPatch: {
      diff: repairDiff,
      affectedPaths: ['src/calculator.py'],
      evidenceRefs: ['review-pending'],
      diagnosticRefs: ['Zero check missing'],
    },
  };

  // Initial Patch settles -> Verify pauses on D1.
  const pendingD1 = await runUC03Graph(task, ports, config);
  assert.equal(pendingD1.outcome, 'pending-approval', JSON.stringify(pendingD1.reasons));
  const d1 = approvalPort.getRecordedBindings().find(binding => binding.decisionId.startsWith('dec-verify-'));
  const snapD1 = await statePort.readVerificationAuthoritySnapshot(task.taskId);
  assert.ok(d1 && snapD1 && pendingD1.state);
  const d1Authority = { ...authorityRef, decisionAuthorityGeneration: snapD1.decisionAuthorityGeneration + 1 };
  assert.equal((await statePort.publishAuthority({ authorityRef: d1Authority })).status, 'published');
  approvalPort.setV02AuthorityRef(d1Authority);
  approvalPort.scriptDecision({ ...d1, status: 'approved' }, d1Authority.decisionAuthorityGeneration);

  // Prepare repairPatch binding dynamically when Review transitions to Repair with reviewId.
  const baseReviewConfig: UC03GraphConfig = {
    ...config,
    repairPatch: undefined,
  };
  // Use a dynamic transition watcher? No: in Repair, createRepairNode reads config.repairPatch; supply reviewId-bound repairPatch dynamically!
  const originalReviewWrapper = reviewerPort.review.bind(reviewerPort);
  let dynamicRepairPatch: UC03GraphConfig['repairPatch'];
  reviewerPort.review = async (reviewTask, diff, evidence, request, admission, claim) => {
    const res = await originalReviewWrapper(reviewTask, diff, evidence, request, admission, claim);
    if (res.status === 'findings') {
      dynamicRepairPatch = {
        diff: repairDiff,
        affectedPaths: ['src/calculator.py'],
        evidenceRefs: [res.reviewId],
        diagnosticRefs: [res.findings[0]?.evidenceRef ?? res.reviewId],
      };
    }
    return res;
  };
  const dynamicConfig: UC03GraphConfig = {
    ...baseReviewConfig,
    get repairPatch() {
      return dynamicRepairPatch;
    },
  };

  const pendingRepairD1 = await runUC03Graph(task, ports, dynamicConfig, pendingD1.state);
  assert.equal(pendingRepairD1.outcome, 'pending-approval', JSON.stringify(pendingRepairD1.reasons));
  assert.equal(pendingRepairD1.state?.node, 'Verify');
  const d1AfterRepair = approvalPort
    .getRecordedBindings()
    .filter(binding => binding.decisionId.startsWith('dec-verify-'))
    .at(-1);
  const snapD1AfterRepair = await statePort.readVerificationAuthoritySnapshot(task.taskId);
  assert.ok(d1AfterRepair && snapD1AfterRepair && pendingRepairD1.state);
  const d1AfterRepairAuthority = { ...authorityRef, decisionAuthorityGeneration: snapD1AfterRepair.decisionAuthorityGeneration + 1 };
  assert.equal((await statePort.publishAuthority({ authorityRef: d1AfterRepairAuthority })).status, 'published');
  approvalPort.setV02AuthorityRef(d1AfterRepairAuthority);
  approvalPort.scriptDecision({ ...d1AfterRepair, status: 'approved' }, d1AfterRepairAuthority.decisionAuthorityGeneration);

  const completed = await runUC03Graph(task, ports, dynamicConfig, pendingRepairD1.state);
  assert.equal(completed.outcome, 'COMPLETED', JSON.stringify({ reasons: completed.reasons, node: completed.state?.node, diagnostic: completed.diagnostic }));
  assert.equal(completed.state?.node, 'Deliver');
  assert.equal(completed.finalReport?.isComplete, true);
  assert.ok(capturedRepairEntryState, 'expected Review findings to persist Repair state');
  assert.ok(postFindingsLedgersDigest);
  // STD-R3-002: settled post-review ledgers survived Review -> Repair CAS intact.
  assert.equal(computeCanonicalSha256(capturedRepairEntryState.budgetLedgers ?? []), postFindingsLedgersDigest);
  assert.equal(reviewerCalls, 2, 'exactly 1 reviewer dispatch per review pass, no duplicates');
  assert.equal(repositoryPort.patches.length, 2);
  assert.equal(statePort.getLedgers().find(ledger => ledger.scope === 'task' && ledger.kind === 'iteration')?.consumed, 2);
  assert.equal(statePort.getLedgers().find(ledger => ledger.scope === 'task' && ledger.kind === 'repair')?.consumed, 2);
});

function createSubsetPatchAdmissionResolver(repositoryPort: FakeRepositoryPort, statePort: MemoryStatePortV02) {
  return async ({
    task,
    state,
    patchContent,
    targetPaths,
    actionId,
  }: {
    readonly task: BugTask;
    readonly state: TaskState;
    readonly patchContent: string;
    readonly targetPaths: readonly string[];
    readonly actionId?: string | undefined;
  }) => {
    const authority = await statePort.readVerificationAuthoritySnapshot(state.taskId);
    if (!authority) return undefined;
    if (state.node === 'Patch' || state.node === 'Repair') {
      repositoryPort.setCommandResult('pytest -q tests/test_calculator.py -k test_divide_zero', { exitCode: 0, stdout: '1 passed', stderr: '' });
    }
    const action = {
      actionId: actionId ?? `patch-${state.taskId}-${state.stateVersion}`,
      kind: 'apply_patch' as const,
      patchContent,
      targetPaths,
      baseRevisionDigest: state.repositoryRevisionDigest,
    };
    const journal = statePort.getJournalSnapshot();
    const context = createTestRepositoryAdmissionContextV02({
      taskId: state.taskId,
      runId: state.runId,
      workspaceId: state.workspaceId,
      repositoryId: state.repositoryId,
      canonicalRevision: state.repositoryRevisionDigest,
      expectedTaskStateVersion: state.stateVersion,
      expectedControlVersion: journal.controlVersion,
      expectedEpoch: journal.epoch,
      policyAuthorityRef: { ...authority.policyIdentity, decisionAuthorityGeneration: authority.decisionAuthorityGeneration },
      action,
      baseRevision: state.repositoryRevisionDigest,
      targetPaths,
      patchDigest: computeCanonicalSha256(patchContent),
      planDecisionRef: state.plan?.decisionRef,
      planBindingDigest: createPlanBindingDigest(task, state),
      reservationRefs: [`repair-slot:${state.taskId}:${state.stateVersion}`],
      runnableNode: state.node,
      planApplicability: 'approved-plan',
    });
    repositoryPort.setExecutorIdentity(createFixtureExecutorIdentityV02({ payloadDigest: computeActionDigest(action) }));
    return { context, trustedContext: createTestRepositoryAdmissionTrustedContextV02(context) };
  };
}

test('Route Gap 3 (SPEC-R3-001): subset repair completes when cumulative diff A+B is covered by settled Patch + Repair admissions', async () => {
  const driveSubsetRoute = async (tamperUnadmittedC: boolean) => {
    let mintedCompletion: NonNullable<NonNullable<StateTransitionOptions['trusted']>['completion']> | undefined;
    const setup = createDynamicRouteSetup({
      initialDecision: 'pending',
      initialFiles: {
        'tests/test_calculator.py': 'def test_divide(): pass\n',
        'src/a.py': 'def a(): return 1\n',
        'src/b.py': 'def b(): return 1\n',
      },
      transitionContextFor: next =>
        next.node === 'Deliver' && next.outcome === 'COMPLETED' && mintedCompletion?.repositoryRevisionDigest === next.repositoryRevisionDigest ? { completion: mintedCompletion } : undefined,
    });
    const { task, ports, statePort, repositoryPort, approvalPort, authorityRef, trustedExpectedContext } = setup;
    await seedGraphTaskState(statePort, createGraphTaskState(task));
    approvalPort.scriptClassification('apply_patch', 'ALLOWED');

    const patchAB = [
      '--- a/src/a.py',
      '+++ b/src/a.py',
      '@@ -1 +1 @@',
      '-def a(): return 1',
      '+def a(): return 2',
      '--- a/src/b.py',
      '+++ b/src/b.py',
      '@@ -1 +1 @@',
      '-def b(): return 1',
      '+def b(): return 0',
      '',
    ].join('\n');
    const repairB = ['--- a/src/b.py', '+++ b/src/b.py', '@@ -1 +1 @@', '-def b(): return 0', '+def b(): return 2', ''].join('\n');
    const regressionCmd = 'pytest -q tests/test_calculator.py';

    const approveNext = async (prefix: 'dec-plan-' | 'dec-verify-') => {
      const binding =
        prefix === 'dec-plan-'
          ? approvalPort.getRecordedBindings().find(candidate => candidate.decisionId === ROUTE_PLAN_DETAILS.decisionRef)
          : approvalPort
              .getRecordedBindings()
              .filter(candidate => candidate.decisionId.startsWith(prefix))
              .at(-1);
      assert.ok(binding);
      const snap = await statePort.readVerificationAuthoritySnapshot(task.taskId);
      assert.ok(snap);
      const nextAuth = { ...authorityRef, decisionAuthorityGeneration: snap.decisionAuthorityGeneration + 1 };
      assert.equal((await statePort.publishAuthority({ authorityRef: nextAuth })).status, 'published');
      approvalPort.setV02AuthorityRef(nextAuth);
      approvalPort.scriptDecision({ ...binding, status: 'approved' }, nextAuth.decisionAuthorityGeneration);
    };

    const config: UC03GraphConfig = {
      mode: 'development',
      trustedExpectedContext,
      planDetails: {
        ...ROUTE_PLAN_DETAILS,
        suspectedCauseLocations: ['src/a.py', 'src/b.py'],
        scopedChanges: ['src/a.py', 'src/b.py'],
      },
      admissionContext: createSubsetPatchAdmissionResolver(repositoryPort, statePort),
      reviewerAdmission: createMockReviewerAdmissionResolver(statePort),
      completionContextFor: async input => {
        const record: NonNullable<NonNullable<StateTransitionOptions['trusted']>['completion']> = {
          taskId: input.task.taskId,
          runId: input.state.runId,
          repositoryRevisionDigest: input.state.repositoryRevisionDigest,
          diffDigest: input.diffInfo.diffDigest,
          checkSetDigest: input.checkSetDigest,
          baselineRef: input.baseline.evidenceId,
          criteriaDigest: computeCanonicalSha256(input.task.acceptanceCriteria),
          authorizedDiffDigest: input.diffInfo.diffDigest,
          protectedTestsDigest: input.protectedTestsDigest,
          originalProtectedTestsDigest: input.originalProtectedTestsDigest,
          reviewerRoleConfigId: input.reviewResult.reviewerRoleConfigId,
          reviewIterationReservationRef: input.reviewRequest.reservationRef,
          checks: input.verificationResults,
          review: input.reviewResult,
        };
        mintedCompletion = record;
        return structuredClone(record);
      },
      patchContent: patchAB,
      targetPaths: ['src/a.py', 'src/b.py'],
    };

    const planPending = await runUC03Graph(task, ports, config);
    assert.equal(planPending.outcome, 'pending-approval');
    await approveNext('dec-plan-');

    const postPatchPending = await runUC03Graph(task, ports, config);
    assert.equal(postPatchPending.outcome, 'pending-approval', JSON.stringify({ reasons: postPatchPending.reasons, node: postPatchPending.state?.node }));
    assert.ok(postPatchPending.state);

    const regression = task.requiredChecks.find(check => check.purpose === 'regression');
    assert.ok(regression);
    repositoryPort.setCommandResult(regressionCmd, { exitCode: 1, stdout: 'regression failed after A+B', stderr: '' });
    const diffAfterPatch = await repositoryPort.inspectDiff(task.initialRevisionDigest);
    const failureEvidenceId = `evidence-verif-${regression.checkId}-${computeCanonicalSha256([postPatchPending.state.runId, regression.checkId, postPatchPending.state.repositoryRevisionDigest, diffAfterPatch.diffDigest])}`;

    await approveNext('dec-verify-');
    const repairedPending = await runUC03Graph(
      task,
      ports,
      {
        ...config,
        repairPatch: { diff: repairB, affectedPaths: ['src/b.py'], evidenceRefs: [failureEvidenceId], diagnosticRefs: ['execution-guard:success'] },
      },
      postPatchPending.state,
    );
    assert.equal(repairedPending.outcome, 'pending-approval');
    assert.equal(repositoryPort.patches.length, 2);
    assert.deepEqual([...(repositoryPort.patches[1]?.targetPaths ?? [])], ['src/b.py']);
    assert.ok(repairedPending.state);

    if (tamperUnadmittedC) {
      repositoryPort.setSnapshot(repairedPending.state.repositoryRevisionDigest, {
        'tests/test_calculator.py': 'def test_divide(): pass\n',
        'src/a.py': 'def a(): return 2\n',
        'src/b.py': 'def b(): return 2\n',
        'src/c.py': 'def unadmitted(): return 0\n',
      });
    }

    repositoryPort.setCommandResult(regressionCmd, { exitCode: 0, stdout: '1 passed', stderr: '' });
    await approveNext('dec-verify-');
    return runUC03Graph(task, ports, config, repairedPending.state);
  };

  const positive = await driveSubsetRoute(false);
  assert.equal(positive.outcome, 'COMPLETED', JSON.stringify(positive.reasons));
  assert.equal(positive.state?.node, 'Deliver');
  assert.equal(positive.finalReport?.isComplete, true);
  assert.deepEqual([...(positive.state?.changedPaths ?? [])].sort(), ['src/a.py', 'src/b.py']);

  const negative = await driveSubsetRoute(true);
  assert.notEqual(negative.outcome, 'COMPLETED');
  assert.equal(negative.finalReport?.isComplete, false);
  assert.ok(
    negative.reasons.some(reason => reason.includes('Owner-settled patch receipt does not bind the approved plan and current repository diff')),
    JSON.stringify(negative.reasons),
  );
});
