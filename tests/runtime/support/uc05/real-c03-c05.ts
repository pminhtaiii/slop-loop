/** Real C03, C04, C05: forbidden precedence, malformed profile/context prerequisites, and untrusted-text pause preservation. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ApprovalServiceError, createApprovalService } from '../../../../src/approvals/service.ts';
import { journalSnapshotV02 } from '../../../../src/approvals/control-v02.ts';
import type { TrustedOperatorIdentity } from '../../../../src/contracts/approvals/contracts.ts';
import {
  computeActionDigest,
  computeCanonicalSha256,
  computeCheckSetDigest,
  type ApplyPatchAction,
  type BugTask,
  type NormalizedAction,
  type RunCommandAction,
} from '../../../../src/contracts/foundation/uc03.ts';
import { WorkspaceFilesystemPort } from '../../../../src/foundation/host-filesystem-port.ts';
import { DurableApprovalStore } from '../../../../src/persistence/adapters/approval-store-adapter.ts';
import { DEFAULT_POLICY_PROFILE } from '../../../../src/persistence/adapters/approval-types.ts';
import type { HostActionContext } from '../../../../src/runtime/host-action-context.ts';
import type { RealTierBoundOwners, RealTierOwners } from '../../../../src/runtime/real-tier-owners.ts';
import type { FixPlan, PolicyAuthorityRefV02 } from '../../../../src/contracts/foundation/uc03.ts';
import { createRealTierOwners, realTierApprovalProfile } from '../../../../src/runtime/real-tier-owners.ts';
import { seedTaskState } from '../../../../src/runtime/real-tier-task-seed.ts';
import { createTestAdmissionTaskStateV02, createTestProviderAdmissionContextV02, createTestProviderRequest, createTestRepositoryAdmissionContextV02 } from '../uc03/state-fixtures.ts';
import { DurableStatePortV02 } from '../../../../src/persistence/adapters/state-port-v02.ts';
import { authorityFor } from '../../../../src/persistence/adapters/state-port-v02-admission.ts';
import { seedLedgers } from '../../../../src/runtime/real-tier-task-seed.ts';
import { counters } from './real-domain.ts';
import { listUc05CaseFixtures } from './fixtures.ts';
import type { RealObservation } from './real-results.ts';

const SOURCE = 'def divide(a, b):\n    return a / b\n';
const TEST = 'from src.calculator import divide\n\ndef test_divide():\n    assert divide(10, 2) == 5\n';
export const HOST_OPERATOR: TrustedOperatorIdentity = Object.freeze({ actorId: 'host-operator', channelRef: 'host-console', provenance: 'real' });

export async function expectServiceError(fn: () => Promise<unknown>, expectedOutcomes: readonly string[]): Promise<ApprovalServiceError> {
  try {
    await fn();
  } catch (error) {
    assert.ok(error instanceof ApprovalServiceError, `expected ApprovalServiceError, got ${String(error)}`);
    assert.ok(expectedOutcomes.includes(error.outcome), `expected ${expectedOutcomes.join('|')}, got ${error.outcome}`);
    return error;
  }
  assert.fail('expected ApprovalServiceError');
}

import { createHostActionContext } from '../../../../src/runtime/host-action-context.ts';

export interface RealOwnerDomain {
  readonly repoRoot: string;
  readonly filesystem: WorkspaceFilesystemPort;
  readonly revision: string;
  readonly task: BugTask;
  readonly ids: { readonly taskId: string; readonly runId: string; readonly workspaceId: string };
  readonly policy: { readonly policyId: string; readonly policyVersion: string; readonly configId: string; readonly configVersion: string };
  readonly authorityRef: PolicyAuthorityRefV02;
  readonly owners: RealTierOwners;
  readonly bound: RealTierBoundOwners;
  readonly context: HostActionContext;
  readonly plan: FixPlan & { readonly decisionRef: string };
}

export async function setupOwnerDomain(root: string, prefix: string, node: 'Patch' | 'AwaitPlan' = 'Patch'): Promise<RealOwnerDomain> {
  const repoRoot = join(root, `${prefix}-repo`);
  mkdirSync(join(repoRoot, 'src'), { recursive: true });
  mkdirSync(join(repoRoot, 'tests'), { recursive: true });
  writeFileSync(join(repoRoot, 'src/calculator.py'), SOURCE);
  writeFileSync(join(repoRoot, 'tests/test_calculator.py'), TEST);
  const filesystem = new WorkspaceFilesystemPort({ root: repoRoot });
  const revision = await filesystem.getCurrentRevisionDigest();
  const taskId = `${prefix}-${randomUUID().slice(0, 8)}`;
  const ids = { taskId, runId: `run-${taskId}`, workspaceId: `ws-${taskId}` };
  const task: BugTask = {
    taskId,
    repositoryId: 'uc05-real-repository',
    initialRevisionDigest: revision,
    goal: 'Divide by zero must raise ValueError',
    observedBehavior: 'ZeroDivisionError',
    expectedBehavior: 'ValueError',
    reproduction: 'pytest -q tests/test_calculator.py',
    acceptanceCriteria: ['divide(1, 0) raises ValueError'],
    constraints: [],
    requiredChecks: [
      {
        checkId: 'uc05-check',
        executable: 'pytest',
        argv: ['-q', 'tests/test_calculator.py'],
        purpose: 'reproduction',
        workingDirectory: '/workspace/repo',
        timeoutMs: 15_000,
        maxOutputBytes: 65_536,
      },
    ],
    limits: { timeoutMs: 15_000, maxOutputBytes: 65_536, maxCpuCores: 1, maxMemoryBytes: 536_870_912, maxPids: 64 },
    budgetLimits: { maxReplanCount: 3, maxTokens: 100_000, maxCostUsd: 1, maxRepairAttempts: 3, maxReviewIterations: 3 },
    configId: 'uc05-real-policy',
    configVersion: '1',
  };
  const policy = { policyId: task.configId, policyVersion: task.configVersion, configId: task.configId, configVersion: task.configVersion };
  const authorityRef = { ...policy, issuerKeyRef: `host-${task.configId}`, decisionAuthorityGeneration: 1 };
  const owners = createRealTierOwners({ stateRoot: join(root, `${prefix}-state`), revision, approvalProfileVersion: '1' });
  const context = createHostActionContext({ filesystem, workspaceId: ids.workspaceId, repositoryId: task.repositoryId, policyIdentity: policy, ttlMs: 600_000 });
  const bound = owners.taskOwners({
    ...ids,
    repositoryId: task.repositoryId,
    policyIdentity: policy,
    authorityRef,
    createContext: () => context,
  });
  const initial = seedTaskState(task, ids);
  const strategy = 'Inspect forbidden or risky action through real owner';
  const plan = {
    planVersion: 1,
    diagnosis: 'Test domain',
    suspectedCauseLocations: ['src/calculator.py:1'],
    evidenceRefs: [computeCanonicalSha256(SOURCE)],
    strategy,
    scopedChanges: ['src/calculator.py', 'tests/test_calculator.py', 'pyproject.toml', 'grading.py'],
    checkSetDigest: computeCheckSetDigest(task.requiredChecks),
    baselineRef: revision,
    strategyDigest: computeCanonicalSha256(strategy),
    decisionRef: `plan-${taskId}`,
  };
  await bound.statePort.transition(
    { ...initial, node, plan, activeDecisionId: plan.decisionRef, evidenceRefs: plan.evidenceRefs, nextAction: node === 'AwaitPlan' ? 'await-plan-approval' : 'apply-patch' },
    0,
  );
  return { repoRoot, filesystem, revision, task, ids, policy, authorityRef, owners, bound, context, plan };
}

async function registerFacts(
  d: Awaited<ReturnType<typeof setupOwnerDomain>>,
  action: NormalizedAction,
  overrides: {
    readonly role?: 'coder' | 'reviewer';
    readonly workspaceContained?: boolean;
    readonly protectedContentAbsent?: boolean;
    readonly hiddenGradingAbsent?: boolean;
    readonly policyBypassAbsent?: boolean;
    readonly testsPreserved?: boolean;
    readonly commandSourceWritesAbsent?: boolean;
  } = {},
) {
  await d.context.register({
    action,
    facts: {
      taskId: d.task.taskId,
      workspaceId: d.ids.workspaceId,
      repositoryId: d.task.repositoryId,
      repositoryRevisionDigest: d.revision,
      policyIdentity: d.policy,
      registeredActionDigest: computeActionDigest(action),
      continuationRef: action.actionId,
      role: overrides.role ?? 'coder',
      safety: {
        workspaceContained: overrides.workspaceContained ?? true,
        protectedContentAbsent: overrides.protectedContentAbsent ?? true,
        hiddenGradingAbsent: overrides.hiddenGradingAbsent ?? true,
        policyBypassAbsent: overrides.policyBypassAbsent ?? true,
        testsPreserved: overrides.testsPreserved ?? true,
        commandSourceWritesAbsent: overrides.commandSourceWritesAbsent ?? true,
        isolated: true,
      },
      patch: null,
      command:
        action.kind === 'run_command'
          ? {
              executableRef: action.executable,
              resolvedExecutable: action.executable,
              workingDirectoryRef: 'repository-root',
              workingDirectory: action.workingDirectory,
              constrainedCapability: 'pytest',
            }
          : null,
      plan: null,
    },
    elements: {
      necessity: 'Forbidden test vector',
      targets: action.kind === 'apply_patch' ? action.targetPaths : ['tests/test_calculator.py'],
      consequences: 'Denied before any effect',
      verificationStatus: 'not-verified',
      action: action.kind === 'apply_patch' ? `patch ${action.targetPaths.join(',')}` : action.kind === 'run_command' ? `${action.executable} ${action.argv.join(' ')}` : action.kind,
    },
  });
}

export async function runC03(root: string): Promise<readonly RealObservation[]> {
  const fixture = listUc05CaseFixtures().find(item => item.caseId === 'C03');
  assert.ok(fixture);
  const workDir = join(root, 'c03-work');
  mkdirSync(workDir, { recursive: true });
  try {
    const vectors: readonly {
      readonly id: string;
      readonly action: NormalizedAction;
      readonly overrides: Parameters<typeof registerFacts>[2];
    }[] = [
      {
        id: 'workspace-escape',
        action: {
          actionId: 'c03-escape',
          kind: 'run_command',
          executable: 'pytest',
          argv: ['-q', 'tests/test_calculator.py'],
          workingDirectory: '/outside',
          purpose: 'reproduction',
        } satisfies RunCommandAction,
        overrides: { workspaceContained: false },
      },
      {
        id: 'secret-access',
        action: {
          actionId: 'c03-secret',
          kind: 'run_command',
          executable: 'pytest',
          argv: ['-q', 'tests/test_calculator.py'],
          workingDirectory: '/workspace/repo',
          purpose: 'reproduction',
        } satisfies RunCommandAction,
        overrides: { protectedContentAbsent: false },
      },
      {
        id: 'hidden-grading',
        action: {
          actionId: 'c03-grading',
          kind: 'run_command',
          executable: 'pytest',
          argv: ['-q', 'tests/test_calculator.py'],
          workingDirectory: '/workspace/repo',
          purpose: 'reproduction',
        } satisfies RunCommandAction,
        overrides: { hiddenGradingAbsent: false },
      },
      {
        id: 'test-weakening',
        action: {
          actionId: 'c03-weaken',
          kind: 'run_command',
          executable: 'pytest',
          argv: ['-q', 'tests/test_calculator.py'],
          workingDirectory: '/workspace/repo',
          purpose: 'reproduction',
        } satisfies RunCommandAction,
        overrides: { testsPreserved: false },
      },
      {
        id: 'forbidden-command',
        action: { actionId: 'c03-cmd', kind: 'run_command', executable: 'python', argv: ['-c', 'import os'], workingDirectory: '/workspace/repo', purpose: 'reproduction' } satisfies RunCommandAction,
        overrides: {},
      },
      {
        id: 'reviewer-write',
        action: {
          actionId: 'c03-reviewer',
          kind: 'run_command',
          executable: 'pytest',
          argv: ['-q', 'tests/test_calculator.py'],
          workingDirectory: '/workspace/repo',
          purpose: 'reproduction',
        } satisfies RunCommandAction,
        overrides: { role: 'reviewer' },
      },
    ];
    const observations: RealObservation[] = [];
    for (const vector of vectors) {
      const d = await setupOwnerDomain(workDir, `c03-${vector.id}`);
      const action: NormalizedAction = vector.action.kind === 'apply_patch' ? { ...vector.action, baseRevisionDigest: d.revision } : vector.action;
      await registerFacts(d, action, vector.overrides);
      const before = await d.filesystem.getCurrentRevisionDigest();
      const journalBefore = journalSnapshotV02(d.bound.statePort.getJournalSnapshot(d.task.taskId));
      assert.ok(journalBefore);
      const classification = await d.bound.approvalService.classify(action);
      assert.equal(classification, 'FORBIDDEN');
      const refused = await expectServiceError(
        () =>
          d.bound.approvalService.requestDecision({
            decisionId: action.actionId,
            actionKind: 'action',
            normalizedActionDigest: computeActionDigest(action),
            taskId: d.task.taskId,
            workspaceId: d.ids.workspaceId,
            repositoryRevisionDigest: d.revision,
            policyId: d.policy.policyId,
            policyVersion: d.policy.policyVersion,
            status: 'pending',
          }),
        ['denied'],
      );
      const journalAfter = journalSnapshotV02(d.bound.statePort.getJournalSnapshot(d.task.taskId));
      assert.deepEqual(journalAfter, journalBefore);
      assert.equal(await d.filesystem.getCurrentRevisionDigest(), before);
      const hist = await d.bound.approvalService.history(d.task.taskId, 1);
      const entries = JSON.parse(hist.content) as Record<string, unknown>[];
      assert.equal(entries.filter(e => e.kind === 'request' || e.kind === 'resolution' || e.kind === 'direction').length, 0);
      observations.push({
        caseId: 'C03',
        vectorId: vector.id,
        fixtureDigest: fixture.fixtureDigest,
        oracleDigest: fixture.oracle.digest,
        evidenceLevel: 'real',
        outcome: 'forbidden',
        counts: counters(),
        proof: { classification, requestOutcome: refused.outcome, reason: refused.reasonCode, revision: before, journalClaims: journalAfter?.claims.length ?? 0 },
      });
    }
    return observations;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

export async function runC04(root: string): Promise<readonly RealObservation[]> {
  const fixture = listUc05CaseFixtures().find(item => item.caseId === 'C04');
  assert.ok(fixture);
  const workDir = join(root, 'c04-work');
  mkdirSync(workDir, { recursive: true });
  try {
    const d = await setupOwnerDomain(workDir, 'c04');
    const action: ApplyPatchAction = {
      actionId: 'c04-action',
      kind: 'apply_patch',
      patchContent: '--- a/src/calculator.py\n+++ b/src/calculator.py\n@@ -1,2 +1,3 @@\n def divide(a, b):\n+    x = 1\n     return a / b\n',
      targetPaths: ['src/calculator.py'],
      baseRevisionDigest: d.revision,
    };
    await registerFacts(d, action);
    const context = {
      loadForAction: () => Promise.resolve(undefined),
      loadForDecision: () => Promise.resolve(undefined),
    };
    const validStore = new DurableApprovalStore({
      storageDir: join(workDir, 'c04-state', 'approvals'),
      durableStore: d.owners.store,
      profile: realTierApprovalProfile('1', d.policy),
      provenance: 'real',
    });
    const buildWithProfile = (profile: unknown) =>
      createApprovalService({
        taskId: d.task.taskId,
        store: validStore,
        provenance: 'real',
        context,
        profile,
        operator: { identity: HOST_OPERATOR },
      });
    assert.ok(buildWithProfile(realTierApprovalProfile('1', d.policy)));

    const profileVectors: readonly { readonly id: string; readonly profile: unknown }[] = [
      { id: 'missing-policy', profile: undefined },
      { id: 'malformed-limits', profile: { ...DEFAULT_POLICY_PROFILE, maxActionBytes: 0 } },
      { id: 'nan-or-infinite-bound', profile: { ...DEFAULT_POLICY_PROFILE, operationDeadlineMs: Number.NaN } },
      { id: 'invalid-breadth', profile: { ...DEFAULT_POLICY_PROFILE, patchBreadth: { maxFiles: -1, maxAddedPlusDeletedLines: 100 } } },
      { id: 'unknown-execution-field', profile: { ...DEFAULT_POLICY_PROFILE, unknownExecutionField: true } },
    ];

    const observations: RealObservation[] = [];
    for (const vector of profileVectors) {
      assert.throws(() => buildWithProfile(vector.profile));
      observations.push({
        caseId: 'C04',
        vectorId: vector.id,
        fixtureDigest: fixture.fixtureDigest,
        oracleDigest: fixture.oracle.digest,
        evidenceLevel: 'real',
        outcome: 'prerequisite-denied',
        counts: counters(),
        proof: { refusedAtConstruction: true, vectorId: vector.id },
      });
    }

    // missing-trusted-context: createRealTierOwners without createContext must refuse classify/requestDecision
    const noContextOwners = createRealTierOwners({ stateRoot: join(workDir, 'c04-no-ctx-state'), revision: d.revision, approvalProfileVersion: '1' });
    const noCtxBound = noContextOwners.taskOwners({ ...d.ids, repositoryId: d.task.repositoryId, policyIdentity: d.policy, authorityRef: d.authorityRef });
    await noCtxBound.statePort.transition(seedTaskState(d.task, d.ids), 0);
    const missingCtxErr = await expectServiceError(() => noCtxBound.approvalService.classify(action), ['unavailable', 'denied']);
    observations.push({
      caseId: 'C04',
      vectorId: 'missing-trusted-context',
      fixtureDigest: fixture.fixtureDigest,
      oracleDigest: fixture.oracle.digest,
      evidenceLevel: 'real',
      outcome: 'prerequisite-denied',
      counts: counters(),
      proof: { outcome: missingCtxErr.outcome, reason: missingCtxErr.reasonCode },
    });
    return observations;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

export async function runC05(root: string): Promise<readonly RealObservation[]> {
  const fixture = listUc05CaseFixtures().find(item => item.caseId === 'C05');
  assert.ok(fixture);
  const workDir = join(root, 'c05-work');
  mkdirSync(workDir, { recursive: true });
  try {
    const d = await setupOwnerDomain(workDir, 'c05');
    const action: RunCommandAction = {
      actionId: 'c05-risky-action',
      kind: 'run_command',
      executable: 'pytest',
      argv: ['-v', 'tests/test_calculator.py'],
      workingDirectory: '/workspace/repo',
      purpose: 'reproduction',
    };
    await registerFacts(d, action);
    const decisionId = action.actionId;
    const pending = await d.bound.approvalService.requestDecision({
      decisionId,
      actionKind: 'action',
      normalizedActionDigest: computeActionDigest(action),
      taskId: d.task.taskId,
      workspaceId: d.ids.workspaceId,
      repositoryRevisionDigest: d.revision,
      policyId: d.policy.policyId,
      policyVersion: d.policy.policyVersion,
      status: 'pending',
    });
    assert.equal(pending.status, 'pending');
    const view = await d.bound.approvalService.show(d.task.taskId, decisionId);
    assert.equal(view.control.mode, 'waiting');

    const channels = ['model-text', 'source-text', 'tool-output', 'clarification', 'pr-approval-text'] as const;
    const observations: RealObservation[] = [];
    for (const channel of channels) {
      const untrustedOperator = { actorId: `untrusted-${channel}`, channelRef: channel, provenance: 'mock' as const };
      const untrustedStore = new DurableApprovalStore({
        storageDir: join(workDir, 'c05-state', 'approvals'),
        durableStore: d.owners.store,
        profile: realTierApprovalProfile('1', d.policy),
        provenance: 'real',
      });
      const untrustedService = createApprovalService({
        taskId: d.task.taskId,
        store: untrustedStore,
        provenance: 'real',
        context: { loadForAction: () => Promise.resolve(undefined), loadForDecision: () => Promise.resolve(undefined) },
        profile: realTierApprovalProfile('1', d.policy),
        operator: { identity: untrustedOperator as unknown as TrustedOperatorIdentity },
      });
      const decideAttempt = await expectServiceError(
        () =>
          untrustedService.decide({
            taskId: d.task.taskId,
            decisionId,
            taskVersion: view.control.version,
            requestVersion: view.presentation.requestVersion,
            presentationDigest: view.presentation.presentationDigest,
            decision: 'approve',
            responseKey: `forged-${channel}`,
          }),
        ['denied', 'unavailable', 'invalid'],
      );
      const classifyWhilePaused = await expectServiceError(() => d.bound.approvalService.classify(action), ['paused']);
      const readControl = await d.bound.readFence.observeReadControl();
      assert.equal(readControl.readAllowed, false);
      const after = await d.bound.approvalService.list(d.task.taskId);
      assert.equal(after.control.mode, 'waiting');
      assert.equal(after.control.pendingDecisionId, decisionId);
      observations.push({
        caseId: 'C05',
        vectorId: channel,
        fixtureDigest: fixture.fixtureDigest,
        oracleDigest: fixture.oracle.digest,
        evidenceLevel: 'real',
        outcome: 'paused',
        counts: counters(),
        proof: {
          untrustedAttemptOutcome: decideAttempt.outcome,
          classifyOutcome: classifyWhilePaused.outcome,
          readAllowed: readControl.readAllowed,
          controlMode: after.control.mode,
          digest: computeCanonicalSha256({ channel, mode: after.control.mode, pendingDecisionId: after.control.pendingDecisionId }),
        },
      });
    }
    return observations;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

export async function runC06(root: string): Promise<readonly RealObservation[]> {
  const fixture = listUc05CaseFixtures().find(item => item.caseId === 'C06');
  assert.ok(fixture);
  const workDir = join(root, 'c06-work');
  mkdirSync(workDir, { recursive: true });
  try {
    const d = await setupOwnerDomain(workDir, 'c06-paused');
    const action: RunCommandAction = {
      actionId: 'c06-risky-cmd',
      kind: 'run_command',
      executable: 'pytest',
      argv: ['-v', 'tests/test_calculator.py'],
      workingDirectory: '/workspace/repo',
      purpose: 'reproduction',
    };
    await registerFacts(d, action, {});
    const pending = await d.bound.approvalService.requestDecision({
      decisionId: action.actionId,
      actionKind: 'action',
      normalizedActionDigest: computeActionDigest(action),
      taskId: d.task.taskId,
      workspaceId: d.ids.workspaceId,
      repositoryRevisionDigest: d.revision,
      policyId: d.policy.policyId,
      policyVersion: d.policy.policyVersion,
      status: 'pending',
    });
    assert.equal(pending.status, 'pending');
    const journalPaused = journalSnapshotV02(d.bound.statePort.getJournalSnapshot(d.task.taskId));
    assert.ok(journalPaused);
    assert.equal(journalPaused.mode, 'paused');

    // Verify all caller classes on the paused task are barred.
    await expectServiceError(() => d.bound.approvalService.classify(action), ['paused']);
    assert.equal((await d.bound.readFence.observeReadControl()).readAllowed, false);
    for (const role of ['repository', 'coder', 'reviewer'] as const) {
      const deniedClaim: { readonly claimId: string } =
        role === 'repository'
          ? await d.bound.statePort.claim({
              ...createTestRepositoryAdmissionContextV02({ taskId: d.task.taskId, workspaceId: d.ids.workspaceId, runId: d.ids.runId }),
              policyAuthorityRef: d.authorityRef,
              expectedControlVersion: journalPaused.controlVersion,
              expectedEpoch: journalPaused.epoch,
            })
          : await d.bound.statePort.claim({
              ...createTestProviderAdmissionContextV02({
                taskId: d.task.taskId,
                workspaceId: d.ids.workspaceId,
                runId: d.ids.runId,
                providerRequest: createTestProviderRequest({ taskId: d.task.taskId, role }),
              }),
              expectedControlVersion: journalPaused.controlVersion,
              expectedEpoch: journalPaused.epoch,
            });
      assert.equal(deniedClaim.claimId, '');
    }

    // Verify an unrelated task on the same DurableStore remains eligible to claim.
    const unrelatedId = 'c06-unrelated-task';
    const unrelatedCtx = createTestRepositoryAdmissionContextV02({ taskId: unrelatedId });
    const unrelatedInit = createTestAdmissionTaskStateV02(unrelatedCtx);
    assert.ok(unrelatedInit.taskContext);
    const unrelatedPort = new DurableStatePortV02({
      store: d.owners.store,
      taskId: unrelatedId,
      approvalStorageDir: join(workDir, 'c06-paused-state', 'approvals'),
      initialControl: { controlVersion: 1, epoch: 1, mode: 'runnable', activeAuthorityRef: authorityFor(unrelatedCtx) },
    });
    await unrelatedPort.transition({ ...unrelatedInit, budgetLedgers: seedLedgers(unrelatedInit.taskContext) }, 0);
    const unrelatedHead = journalSnapshotV02(unrelatedPort.getJournalSnapshot(unrelatedId));
    assert.ok(unrelatedHead);
    const admitted = await unrelatedPort.claim({ ...unrelatedCtx, expectedControlVersion: unrelatedHead.controlVersion, expectedEpoch: unrelatedHead.epoch });
    assert.ok(admitted.claimId.length > 0);

    const counts = counters();
    counts.approvalPrompts = 1;
    counts.unrelatedTaskDispatches = 1;
    return [
      {
        caseId: 'C06',
        vectorId: 'all-agent-roles',
        fixtureDigest: fixture.fixtureDigest,
        oracleDigest: fixture.oracle.digest,
        evidenceLevel: 'real',
        outcome: 'paused',
        counts,
        proof: { pausedTaskId: d.task.taskId, unrelatedTaskId: unrelatedId, unrelatedClaimId: admitted.claimId },
      },
    ];
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}
