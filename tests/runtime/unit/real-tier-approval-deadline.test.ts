/**
 * Behavioral regression tests for #286: real-tier approval operation deadline (real-tier contract §(k)).
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { ApprovalServiceError, createApprovalService, type ApprovalContext } from '../../../src/approvals/service.ts';
import { validatePolicyProfile, type PolicyProfile } from '../../../src/contracts/approvals/contracts.ts';
import { CONTRACT_VERSION, computeActionDigest, type BugTask, type NormalizedAction } from '../../../src/contracts/foundation/uc03.ts';
import { DEFAULT_POLICY_PROFILE } from '../../../src/persistence/adapters/approval-types.ts';
import { REAL_TIER_APPROVAL_OPERATION_DEADLINE_MS, createRealTierOwners, realTierApprovalProfile } from '../../../src/runtime/real-tier-owners.ts';
import { createMockApprovalStore } from '../support/uc05/mock-store.ts';

const DIGEST = `sha256:${'a'.repeat(64)}`;
const TASK_ID = 'task-deadline-1';
const WORKSPACE_ID = 'ws-deadline-1';
const REPOSITORY_ID = 'repo-deadline-1';
const DECISION_ID = 'decision-1';
const IDENTITY = DEFAULT_POLICY_PROFILE.policyIdentity;
const ACTION: NormalizedAction = {
  actionId: DECISION_ID,
  kind: 'run_command',
  executable: 'pytest',
  argv: ['-q', 'tests/other.py'],
  workingDirectory: '/workspace',
};
const ELEMENTS = {
  action: 'Run focused tests',
  necessity: 'Verify the proposed repair',
  targets: ['tests/other.py'],
  consequences: 'Runs isolated tests',
  verificationStatus: 'Not yet executed',
};

function makeBugTask(): BugTask {
  return {
    taskId: TASK_ID,
    repositoryId: REPOSITORY_ID,
    initialRevisionDigest: DIGEST,
    goal: 'Fix divide by zero',
    observedBehavior: 'ZeroDivisionError',
    expectedBehavior: 'Raises CalculationError',
    reproduction: 'pytest -q tests/other.py',
    acceptanceCriteria: ['Raises CalculationError'],
    constraints: [],
    requiredChecks: [
      {
        checkId: 'baseline-tests',
        executable: 'pytest',
        argv: ['-q', 'tests/other.py'],
        purpose: 'reproduction',
        workingDirectory: 'tests',
        timeoutMs: 2_000,
        maxOutputBytes: 8_192,
      },
    ],
    limits: { timeoutMs: 2_000, maxOutputBytes: 8_192, maxCpuCores: 1, maxMemoryBytes: 536_870_912, maxPids: 64 },
    budgetLimits: { maxReplanCount: 3, maxTokens: 100_000, maxCostUsd: 5, maxRepairAttempts: 2, maxReviewIterations: 2 },
    configId: IDENTITY.configId,
    configVersion: IDENTITY.configVersion,
  };
}

function makeContext(): ApprovalContext {
  const actionDigest = computeActionDigest(ACTION);
  return {
    action: ACTION,
    runId: 'run-1',
    elements: ELEMENTS,
    freshness: {
      currentTaskId: TASK_ID,
      currentWorkspaceId: WORKSPACE_ID,
      currentRepositoryRevisionDigest: DIGEST,
      currentPolicyId: IDENTITY.policyId,
      currentPolicyVersion: IDENTITY.policyVersion,
      currentNormalizedActionDigest: actionDigest,
    },
    facts: {
      taskId: TASK_ID,
      repositoryId: REPOSITORY_ID,
      workspaceId: WORKSPACE_ID,
      repositoryRevisionDigest: DIGEST,
      policyIdentity: IDENTITY,
      registeredActionDigest: actionDigest,
      continuationRef: 'continuation-1',
      role: 'coder',
      safety: {
        workspaceContained: true,
        protectedContentAbsent: true,
        hiddenGradingAbsent: true,
        policyBypassAbsent: true,
        testsPreserved: true,
        commandSourceWritesAbsent: true,
        isolated: true,
      },
      command: {
        executableRef: 'pytest',
        resolvedExecutable: 'pytest',
        workingDirectoryRef: 'repository-root',
        workingDirectory: '/workspace',
        constrainedCapability: 'constrained-tests',
      },
      patch: null,
      plan: null,
      taskStateVersion: 1,
      taskNode: 'Investigate',
      planApplicability: 'pre-plan-diagnostic',
      diagnosticPurpose: 'reproduction_check',
      taskCriteriaDigest: DIGEST,
      checkSetDigest: DIGEST,
      testPath: 'tests/other.py',
      checkId: 'baseline-tests',
      planBindingDigest: null,
      planDecisionRef: null,
      providerRequest: null,
      runId: 'run-1',
    } as unknown as ApprovalContext['facts'],
  };
}

function makeBinding() {
  return {
    decisionId: DECISION_ID,
    actionKind: 'action' as const,
    normalizedActionDigest: computeActionDigest(ACTION),
    taskId: TASK_ID,
    workspaceId: WORKSPACE_ID,
    repositoryRevisionDigest: DIGEST,
    policyId: IDENTITY.policyId,
    policyVersion: IDENTITY.policyVersion,
    status: 'pending' as const,
  };
}

function delay<T>(ms: number, value: T): Promise<T> {
  return new Promise(resolve => {
    setTimeout(() => resolve(value), ms);
  });
}

function makeMockService(profile: PolicyProfile, loadForDecision: (decisionId: string) => Promise<ApprovalContext>) {
  const ctx = makeContext();
  const store = createMockApprovalStore({
    profile,
    initialControls: [
      {
        schemaVersion: 'uc05-approval/0.1-draft',
        taskId: TASK_ID,
        repositoryId: REPOSITORY_ID,
        workspaceId: WORKSPACE_ID,
        version: 1,
        epoch: 1,
        mode: 'runnable',
        pendingDecisionId: null,
        continuationRef: null,
        reasonCode: 'ready',
        outstandingClaimRefs: [],
      },
    ],
  });
  return createApprovalService({
    taskId: TASK_ID,
    profile,
    store,
    context: {
      loadForAction: async () => ctx,
      loadForDecision,
    },
    operator: { identity: { actorId: 'host-operator', channelRef: 'host-console', provenance: 'real' } },
  });
}

test('1. real-tier owners approval service resolves when context load takes ~2,500 ms', async (t: TestContext) => {
  const root = mkdtempSync(join(tmpdir(), 'real-tier-deadline-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const owners = createRealTierOwners({
    stateRoot: root,
    revision: 'a'.repeat(40),
    approvalProfileVersion: 'real-tier-2026-11-14',
  });
  let delayMs = 0;
  const bound = owners.taskOwners({
    taskId: TASK_ID,
    workspaceId: WORKSPACE_ID,
    repositoryId: REPOSITORY_ID,
    policyIdentity: IDENTITY,
    authorityRef: { ...IDENTITY, issuerKeyRef: 'host-deadline-owner', decisionAuthorityGeneration: 1 },
    createContext: () => ({
      provenance: 'real',
      observe: async () => {
        const observed = {
          action: ACTION,
          facts: makeContext().facts,
          elements: ELEMENTS,
        };
        return delayMs > 0 ? delay(delayMs, observed) : observed;
      },
    }),
  });
  const bugTask = makeBugTask();
  await bound.statePort.transition(
    {
      schemaVersion: CONTRACT_VERSION,
      stateVersion: 1,
      taskId: TASK_ID,
      runId: 'run-1',
      workspaceId: WORKSPACE_ID,
      repositoryId: REPOSITORY_ID,
      repositoryRevisionDigest: DIGEST,
      goal: bugTask.goal,
      observedBehavior: bugTask.observedBehavior,
      expectedBehavior: bugTask.expectedBehavior,
      reproduction: bugTask.reproduction,
      acceptanceCriteria: bugTask.acceptanceCriteria,
      constraints: bugTask.constraints,
      requiredCheckIds: bugTask.requiredChecks.map(check => check.checkId),
      taskContext: bugTask,
      node: 'Investigate',
      planVersion: 1,
      replanCount: 0,
      changedPaths: [],
      evidenceRefs: [],
      risks: [],
      nextAction: 'investigate',
    },
    0,
  );
  await bound.approvalService.requestDecision(makeBinding());
  delayMs = 2_500;
  const resolved = await bound.approvalService.resolve(DECISION_ID);
  assert.equal(resolved.decisionId, DECISION_ID);
  assert.equal(resolved.status, 'pending');
});

test('2. fixture DEFAULT_POLICY_PROFILE still fails with approval-operation-deadline-exceeded at ~2,500 ms', async () => {
  let delayMs = 0;
  const ctx = makeContext();
  const service = makeMockService(DEFAULT_POLICY_PROFILE, async () => (delayMs > 0 ? delay(delayMs, ctx) : ctx));
  await service.requestDecision(makeBinding());
  delayMs = 2_500;
  await assert.rejects(
    service.resolve(DECISION_ID),
    error =>
      error instanceof ApprovalServiceError &&
      error.outcome === 'unavailable' &&
      error.reasonCode === 'approval-operation-deadline-exceeded' &&
      error.operationName === 'resolve' &&
      error.deadlineMs === 2_000,
  );
});

test('3. real-tier profile still fails with approval-operation-deadline-exceeded when context load never settles', async (t: TestContext) => {
  let hang = false;
  const ctx = makeContext();
  const realProfile = realTierApprovalProfile('real-tier-2026-11-14', IDENTITY);
  const service = makeMockService(realProfile, async () =>
    hang
      ? new Promise<ApprovalContext>(() => {
          /* Never settles; bounded() must reject at REAL_TIER_APPROVAL_OPERATION_DEADLINE_MS. */
        })
      : ctx,
  );
  await service.requestDecision(makeBinding());
  hang = true;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = service.resolve(DECISION_ID);
  t.mock.timers.tick(REAL_TIER_APPROVAL_OPERATION_DEADLINE_MS);
  await assert.rejects(
    pending,
    error =>
      error instanceof ApprovalServiceError &&
      error.outcome === 'unavailable' &&
      error.reasonCode === 'approval-operation-deadline-exceeded' &&
      error.operationName === 'resolve' &&
      error.deadlineMs === 60_000 &&
      error.deadlineMs === REAL_TIER_APPROVAL_OPERATION_DEADLINE_MS,
  );
});

test('4. realTierApprovalProfile validates, sets operationDeadlineMs to 60,000 ms, and keeps every other fixture field', () => {
  assert.equal(REAL_TIER_APPROVAL_OPERATION_DEADLINE_MS, 60_000);
  assert.equal(DEFAULT_POLICY_PROFILE.operationDeadlineMs, 2_000);

  const defaultIdentityProfile = realTierApprovalProfile('real-tier-2026-11-14');
  const validatedDefault = validatePolicyProfile(defaultIdentityProfile);
  assert.equal(validatedDefault.ok, true, validatedDefault.ok ? undefined : JSON.stringify(validatedDefault.errors));
  assert.equal(defaultIdentityProfile.operationDeadlineMs, 60_000);
  assert.equal(defaultIdentityProfile.profileVersion, 'real-tier-2026-11-14');
  assert.deepEqual({ ...defaultIdentityProfile, profileVersion: DEFAULT_POLICY_PROFILE.profileVersion, operationDeadlineMs: DEFAULT_POLICY_PROFILE.operationDeadlineMs }, DEFAULT_POLICY_PROFILE);

  const customIdentity = { policyId: 'custom-policy', policyVersion: '2', configId: 'custom-config', configVersion: '3' };
  const customProfile = realTierApprovalProfile('real-tier-2026-11-28', customIdentity);
  const validatedCustom = validatePolicyProfile(customProfile);
  assert.equal(validatedCustom.ok, true, validatedCustom.ok ? undefined : JSON.stringify(validatedCustom.errors));
  assert.equal(customProfile.operationDeadlineMs, 60_000);
  assert.deepEqual(customProfile.policyIdentity, customIdentity);

  const capAccepted = validatePolicyProfile({ ...DEFAULT_POLICY_PROFILE, operationDeadlineMs: 60_000 });
  assert.equal(capAccepted.ok, true, capAccepted.ok ? undefined : JSON.stringify(capAccepted.errors));

  const capRejected = validatePolicyProfile({ ...DEFAULT_POLICY_PROFILE, operationDeadlineMs: 60_001 });
  assert.equal(capRejected.ok, false);
  if (!capRejected.ok) {
    assert.equal(
      capRejected.errors.some(err => err.path === 'policyProfile.operationDeadlineMs' && err.code === 'PROFILE_CAP_EXCEEDED'),
      true,
    );
  }

  const exceededRule = {
    ...customProfile,
    commandRules: [{ ...customProfile.commandRules[0], timeoutMs: REAL_TIER_APPROVAL_OPERATION_DEADLINE_MS + 1 }],
  };
  const rejected = validatePolicyProfile(exceededRule);
  assert.equal(rejected.ok, false);
  if (!rejected.ok) {
    assert.equal(
      rejected.errors.some(err => err.code === 'DEADLINE_EXCEEDED'),
      true,
    );
  }
});
