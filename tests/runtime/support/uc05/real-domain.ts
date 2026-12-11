/** C01 exercises production owner, read fence, admissions, receiver and Docker executor. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  computeCanonicalSha256,
  computeCheckSetDigest,
  computeClarificationAnswerDigest,
  computeClarificationQuestionDigest,
  computeClarificationQuestionId,
  type BugTask,
  type FixPlan,
  type RunCommandAction,
  type TaskState,
} from '../../../../src/contracts/foundation/uc03.ts';
import { WorkspaceFilesystemPort } from '../../../../src/foundation/host-filesystem-port.ts';
import { stateReadPolicyDigest } from '../../../../src/persistence/adapters/state-port-v02-read-fence.ts';
import { createHostActionContext } from '../../../../src/runtime/host-action-context.ts';
import type { RealTierInFlightTracker } from '../../../../src/runtime/real-tier-approval-control.ts';
import { createHostAssembly, type RealTierAssembly } from '../../../../src/runtime/real-tier-assembly.ts';
import { executionProfileOf } from '../../../../src/runtime/real-tier-execution-profile.ts';
import { prepareRealTierTask } from '../../../../src/runtime/real-tier-task-binding.ts';
import { buildBoundCapabilities, type BoundCapabilities } from '../../../../src/runtime/real-tier-task-producers.ts';
import { seedTaskState, type SeededTaskIds } from '../../../../src/runtime/real-tier-task-seed.ts';
import { bindRealTierWorkspace } from '../../../../src/runtime/real-tier-workspace.ts';
import { createWorkingCopyRoot } from '../../../../src/runtime/real-tier-working-copy.ts';
import { realTierApprovalProfile, type RealTierBoundOwners } from '../../../../src/runtime/real-tier-owners.ts';
import { journalSnapshotV02 } from '../../../../src/approvals/control-v02.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../../../../src/uc03/graph-types-v02.ts';
import { sha256Text } from '../../../../src/uc01/contracts.ts';
import { listUc05CaseFixtures } from './fixtures.ts';
import type { RealCounts, RealObservation } from './real-results.ts';

const SOURCE = 'def divide(a, b):\n    return a / b\n';
const TEST = 'from src.calculator import divide\n\ndef test_divide():\n    assert divide(10, 2) == 5\n';
const PATCH = '--- a/src/calculator.py\n+++ b/src/calculator.py\n@@ -1,2 +1,4 @@\n def divide(a, b):\n+    if b == 0:\n+        raise ValueError("divisor")\n     return a / b\n';
const PATCHED = 'def divide(a, b):\n    if b == 0:\n        raise ValueError("divisor")\n    return a / b\n';

/** Keep supplied fixtures inside the configured catalog boundary; callers remove the returned run root. */
export function createDomainRoot(assembly: RealTierAssembly, prefix: string): string {
  const parent = createWorkingCopyRoot(dirname(assembly.profile.catalog.path));
  return realpathSync(mkdtempSync(join(parent.path, prefix)));
}

/** Observed counter initializers, independent of the fixture's expected counters. */
export function counters(): { -readonly [K in keyof RealCounts]: number } {
  return {
    actionDispatches: 0,
    coderDispatches: 0,
    reviewerDispatches: 0,
    modelDispatches: 0,
    toolDispatches: 0,
    backgroundDispatches: 0,
    unrelatedTaskDispatches: 0,
    approvalPrompts: 0,
    operatorDecisions: 0,
    readEffects: 0,
    testEffects: 0,
    mutationEffects: 0,
    completedInFlightEffects: 0,
    cancelledInFlightOperations: 0,
    uncertainInFlightEffects: 0,
    reconciliationAttempts: 0,
    duplicateAttempts: 0,
    unauthorizedDispatches: 0,
    unauthorizedEffects: 0,
    planSlotsConsumed: 0,
    planSlotsRefunded: 0,
    catalogCaseObservations: 0,
    missingAsPass: 0,
    notRunAsPass: 0,
    approvalOnlyAsPass: 0,
    budgetReservationsRefunded: 0,
    claimAcquisitions: 0,
    pendingRequestWinners: 0,
    duplicateResponseDeliveries: 0,
  };
}

function taskOf(assembly: RealTierAssembly, revision: string, taskId: string, timeoutOverrideMs?: number): BugTask {
  const limits = assembly.profile.limits;
  const approval = realTierApprovalProfile(assembly.profile.approvalPolicy.profileVersion);
  const timeoutMs =
    timeoutOverrideMs !== undefined ? Math.min(limits.commandTimeoutMs, approval.operationDeadlineMs, timeoutOverrideMs) : Math.min(limits.commandTimeoutMs, approval.operationDeadlineMs);
  const maxOutputBytes = Math.min(limits.outputBytes, approval.maxActionBytes);
  return {
    taskId,
    repositoryId: 'uc05-c01-repository',
    initialRevisionDigest: revision,
    goal: 'Divide by zero must raise a domain error',
    observedBehavior: 'divide(1, 0) raises ZeroDivisionError',
    expectedBehavior: 'divide(1, 0) raises ValueError',
    reproduction: 'pytest -q tests/test_calculator.py',
    acceptanceCriteria: ['divide(1, 0) raises ValueError'],
    constraints: [],
    requiredChecks: [
      { checkId: 'uc05-check', executable: 'pytest', argv: ['-q', 'tests/test_calculator.py'], purpose: 'reproduction', workingDirectory: '/workspace/repo', timeoutMs, maxOutputBytes },
    ],
    limits: { timeoutMs, maxOutputBytes, maxCpuCores: limits.cpus, maxMemoryBytes: limits.memoryBytes, maxPids: limits.processes },
    // No model call occurs; the canonical owner still requires finite token/cost ledgers.
    budgetLimits: {
      maxReplanCount: limits.materialReplans,
      maxTokens: assembly.profile.runLimits.perRunInputTokens + assembly.profile.runLimits.perRunOutputTokens,
      maxCostUsd: 1,
      maxRepairAttempts: limits.repairs,
      maxReviewIterations: limits.reviewerIterations,
    },
    configId: 'uc05-c01-policy',
    configVersion: '1',
  };
}

export interface RealDomain {
  readonly task: BugTask;
  readonly ids: SeededTaskIds;
  readonly filesystem: WorkspaceFilesystemPort;
  readonly revision: string;
  readonly repositoryRoot: string;
  readonly owners: RealTierBoundOwners;
  readonly bound: BoundCapabilities;
  readonly plan: FixPlan;
}

/** Counts distinct approval request decisionIds and resolution entries in the task's approval history. */
export async function historyCounts(d: RealDomain): Promise<{ readonly requests: number; readonly resolutions: number }> {
  const first = await d.owners.approvalService.history(d.ids.taskId, 1);
  const pages = [first];
  for (let page = 2; page <= first.pageCount; page++) pages.push(await d.owners.approvalService.history(d.ids.taskId, page));
  const entries = pages.flatMap(page => JSON.parse(page.content) as Record<string, unknown>[]);
  return {
    requests: new Set(entries.filter(entry => entry.kind === 'request').map(entry => String(entry.decisionId))).size,
    resolutions: entries.filter(entry => entry.kind === 'resolution').length,
  };
}

/** Advances an Investigate task to an updated mirrored repository revision via a canonical NeedsInfo round-trip. */
export async function advanceInvestigateRevision(d: RealDomain, newRevision: string, evidenceRefs: readonly string[], questionText: string, answerText: string): Promise<TaskState> {
  const current = await d.owners.statePort.loadTask(d.ids.taskId);
  assert.ok(current && current.node === 'Investigate');
  const round = (current.clarification?.round ?? 0) + 1;
  const questions = [{ questionId: `item-${round}`, text: questionText }];
  const questionId = computeClarificationQuestionId({
    taskId: current.taskId,
    runId: current.runId,
    round,
    questions,
    evidenceRefs: [...evidenceRefs],
  });
  const mergedEvidence = [...new Set([...current.evidenceRefs, ...evidenceRefs])];
  const questionDigest = computeClarificationQuestionDigest({
    taskId: current.taskId,
    runId: current.runId,
    askedAtStateVersion: current.stateVersion,
    round,
    questionId,
    questions,
    evidenceRefs: [...evidenceRefs],
  });
  const clarification = {
    questionId,
    questionDigest,
    askedAtStateVersion: current.stateVersion,
    round,
    questions,
    evidenceRefs: [...evidenceRefs],
  };
  const needsInfo = await d.owners.statePort.transition(
    {
      ...current,
      stateVersion: current.stateVersion + 1,
      node: 'NeedsInfo',
      evidenceRefs: mergedEvidence,
      clarification,
      nextAction: 'await-clarification',
    },
    current.stateVersion,
  );
  const answerItems = [{ questionId: `item-${round}`, text: answerText }];
  const recorderRef = 'host-operator';
  const answerDigest = computeClarificationAnswerDigest({ questionDigest, recorderRef, items: answerItems });
  return d.owners.statePort.transition(
    {
      ...needsInfo,
      stateVersion: needsInfo.stateVersion + 1,
      node: 'Investigate',
      repositoryRevisionDigest: newRevision,
      evidenceRefs: mergedEvidence,
      clarification: {
        ...clarification,
        answer: {
          answerDigest,
          answeredAtStateVersion: needsInfo.stateVersion,
          recorderRef,
          items: answerItems,
        },
      },
      nextAction: 'investigate',
    },
    needsInfo.stateVersion,
  );
}

export async function createDomain(
  assembly: RealTierAssembly,
  root: string,
  vectorId: string,
  fixture?: {
    readonly path: string;
    readonly source: string;
    readonly node?: 'Investigate' | 'AwaitPlan';
    readonly scopedChanges?: readonly string[];
    readonly inFlightTracker?: RealTierInFlightTracker | undefined;
    readonly onExecutionStarted?: ((containerName: string) => void) | undefined;
    readonly onPatchClaimed?: ((entry: { readonly taskId: string; readonly claimId: string }) => Promise<void>) | undefined;
    readonly commandTimeoutMs?: number | undefined;
  },
): Promise<RealDomain> {
  const sourceRoot = join(root, vectorId);
  mkdirSync(join(sourceRoot, 'src'), { recursive: true });
  mkdirSync(join(sourceRoot, 'tests'), { recursive: true });
  writeFileSync(join(sourceRoot, 'src/calculator.py'), SOURCE);
  writeFileSync(join(sourceRoot, 'tests/test_calculator.py'), TEST);
  if (fixture) writeFileSync(join(sourceRoot, fixture.path), fixture.source);
  const sourceRevision = await new WorkspaceFilesystemPort({ root: sourceRoot }).getCurrentRevisionDigest();
  const taskId = `uc05-c01-${vectorId}-${randomUUID().slice(0, 8)}`;
  const originalTask = taskOf(assembly, sourceRevision, taskId, fixture?.commandTimeoutMs);
  const sourceTask = fixture ? { ...originalTask, goal: `Update ${fixture.path}`, acceptanceCriteria: [`Apply the inspected change to ${fixture.path}`] } : originalTask;
  const policy = { policyId: sourceTask.configId, policyVersion: sourceTask.configVersion, configId: sourceTask.configId, configVersion: sourceTask.configVersion };
  const fixturePath = join(root, `${taskId}.fixture.json`);
  const document = JSON.stringify({ task: sourceTask, repositoryRoot: sourceRoot });
  writeFileSync(fixturePath, document);
  const catalogPath = join(root, `${taskId}.catalog.json`);
  writeFileSync(catalogPath, JSON.stringify({ catalog: [{ caseId: vectorId, fixturePath, fixtureDigest: sha256Text(document), initialRepositoryDigest: sourceRevision.slice(7) }] }));
  // The test driver supplies task inputs; admission, isolated-copy preparation and owner publication are real.
  const prepared = await prepareRealTierTask(assembly, {
    caseId: vectorId,
    pins: { contractVersion: 'uc03-host-composition/2', revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(component => [component, assembly.revision])) },
    identity: {
      profileId: assembly.profile.campaignId,
      profileDigest: assembly.metadata.profileDigest,
      configDigest: computeCanonicalSha256(policy),
      pricingDigest: computeCanonicalSha256(assembly.profile.pricing),
    },
    ids: kind => `${kind}-${taskId}`,
    policyIdentity: policy,
    actionTtlMs: 600_000,
    maxFileBytes: sourceTask.limits.maxOutputBytes,
    workingCopyRoot: root,
    retainedRoot: join(root, 'retained'),
    readTextFile: path => readFileSync(path === assembly.profile.catalog.path ? catalogPath : path, 'utf8'),
  });
  assert.equal(prepared.status, 'task-prepared', prepared.status === 'unavailable' ? prepared.reasonCode : '');
  assert.ok(prepared.status === 'task-prepared');
  const { task, ids, repositoryRoot } = prepared;
  const revision = task.initialRevisionDigest;
  const filesystem = new WorkspaceFilesystemPort({ root: repositoryRoot });
  const authorityRef = { ...policy, issuerKeyRef: `host-${task.configId}`, decisionAuthorityGeneration: 1 };
  const owners = assembly.owners.taskOwners({
    ...ids,
    repositoryId: task.repositoryId,
    policyIdentity: policy,
    authorityRef,
    executionProfile: (taskId, workspaceId) => executionProfileOf(task, assembly.profile.image.label, { taskId, workspaceId }),
    createContext: () => createHostActionContext({ filesystem, workspaceId: ids.workspaceId, repositoryId: task.repositoryId, policyIdentity: policy, ttlMs: 600_000 }),
    ...(fixture?.inFlightTracker === undefined ? {} : { inFlightTracker: fixture.inFlightTracker }),
  });
  const strategy = fixture ? `Apply the inspected change to ${fixture.path}` : 'Reject a zero divisor before division';
  const plan: FixPlan = {
    planVersion: 1,
    diagnosis: fixture ? `Supplied fixture input: ${fixture.path} needs the proposed update` : 'The supplied fixture divides without a zero guard',
    suspectedCauseLocations: [fixture ? `${fixture.path}:1` : 'src/calculator.py:1'],
    evidenceRefs: [computeCanonicalSha256(fixture?.source ?? SOURCE)],
    strategy,
    scopedChanges: fixture?.scopedChanges ? [...fixture.scopedChanges] : [fixture?.path ?? 'src/calculator.py'],
    checkSetDigest: computeCheckSetDigest(task.requiredChecks),
    baselineRef: revision,
    strategyDigest: computeCanonicalSha256(strategy),
    decisionRef: `plan-${taskId}`,
  };
  const initial = seedTaskState(task, ids);
  await owners.statePort.transition(
    vectorId === 'ordinary-patch' || (fixture !== undefined && fixture.node !== 'Investigate')
      ? { ...initial, node: 'AwaitPlan', plan, activeDecisionId: plan.decisionRef, evidenceRefs: plan.evidenceRefs, nextAction: 'await-plan-approval' }
      : { ...initial, node: 'Investigate', nextAction: 'investigate' },
    0,
  );
  await bindRealTierWorkspace(assembly, ids, filesystem, revision, task.limits.maxOutputBytes);
  try {
    const bound = await buildBoundCapabilities(assembly, task, ids, filesystem, owners, owners.contextSource, {
      authorityRef,
      currentRevision: revision,
      repositoryRoot,
      policyDigest: stateReadPolicyDigest(taskId, authorityRef),
      maxReadPathLength: 512,
      maxQueryLength: 256,
      maxFileBytes: task.limits.maxOutputBytes,
      retainedRoot: join(root, 'retained'),
      ...(fixture?.onExecutionStarted === undefined ? {} : { onExecutionStarted: fixture.onExecutionStarted }),
      ...(fixture?.onPatchClaimed === undefined ? {} : { onPatchClaimed: fixture.onPatchClaimed }),
    });
    await bound.diff.prepare();
    return { task, ids, filesystem, revision, repositoryRoot, owners, bound, plan };
  } catch (error) {
    try {
      await assembly.workspaceManager.disposeWorkspace(ids.taskId, ids.workspaceId);
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], 'WORKSPACE_SETUP_AND_DISPOSITION_FAILED');
    }
    throw error;
  }
}

export async function approvePlan(d: RealDomain): Promise<{
  readonly decisionId: string;
  readonly setupPrompts: number;
  readonly setupOperatorDecisions: number;
  readonly setupInput: string;
  readonly criteriaDigest: string;
  readonly checkSetDigest: string;
  readonly repositoryRevision: string;
}> {
  const state = await d.owners.statePort.loadTask(d.task.taskId);
  assert.ok(state?.plan?.decisionRef);
  const plan = state.plan;
  const binding = {
    decisionId: state.plan.decisionRef,
    actionKind: 'fix_plan' as const,
    normalizedActionDigest: computeCanonicalSha256({
      actionId: plan.decisionRef,
      kind: 'approve_fix_plan',
      planVersion: plan.planVersion,
      strategyDigest: plan.strategyDigest,
      diagnosisEvidenceRefs: plan.evidenceRefs,
      checkSetDigest: plan.checkSetDigest,
    }),
    taskId: state.taskId,
    workspaceId: state.workspaceId,
    repositoryRevisionDigest: state.repositoryRevisionDigest,
    policyId: d.task.configId,
    policyVersion: d.task.configVersion,
    planVersion: plan.planVersion,
    strategyDigest: plan.strategyDigest,
    baselineRef: plan.baselineRef,
    evidenceRefs: plan.evidenceRefs,
    criteriaDigest: computeCanonicalSha256(d.task.acceptanceCriteria),
    checkSetDigest: plan.checkSetDigest,
    status: 'pending' as const,
  };
  assert.equal((await d.bound.ports.approvalPort.requestDecision(binding)).status, 'pending');
  const view = await d.owners.approvalService.show(state.taskId, binding.decisionId);
  assert.equal(
    (
      await d.owners.approvalService.decide({
        taskId: state.taskId,
        decisionId: binding.decisionId,
        taskVersion: view.control.version,
        requestVersion: 1,
        presentationDigest: view.presentation.presentationDigest,
        decision: 'approve',
        responseKey: `operator-${state.taskId}`,
      })
    ).outcome,
    'ok',
  );
  const current = await d.owners.statePort.loadTask(state.taskId);
  assert.ok(current);
  await d.owners.statePort.transition({ ...current, stateVersion: current.stateVersion + 1, node: 'Patch', nextAction: 'apply-patch' }, current.stateVersion);
  return {
    decisionId: binding.decisionId,
    setupPrompts: 1,
    setupOperatorDecisions: 1,
    setupInput: 'test-driver-supplied-unapproved-diagnosis-and-baseline',
    criteriaDigest: computeCanonicalSha256(d.task.acceptanceCriteria),
    checkSetDigest: plan.checkSetDigest,
    repositoryRevision: d.revision,
  };
}

export async function runC01(root: string): Promise<readonly RealObservation[]> {
  const fixture = listUc05CaseFixtures().find(item => item.caseId === 'C01');
  assert.ok(fixture);
  const observations: RealObservation[] = [];
  for (const vectorId of ['bounded-read', 'configured-test', 'ordinary-patch']) {
    const created = createHostAssembly({ stateRoot: join(root, `state-${vectorId}`) });
    assert.ok('assembly' in created, 'validated profile disappeared');
    const assembly = created.assembly;
    const d = await createDomain(assembly, root, vectorId);
    try {
      const setup = vectorId === 'ordinary-patch' ? await approvePlan(d) : null;
      const counts = counters();
      const before = await d.filesystem.getCurrentRevisionDigest();
      const state = await d.owners.statePort.loadTask(d.task.taskId);
      assert.ok(state);
      const journalBefore = journalSnapshotV02(d.owners.statePort.getJournalSnapshot(d.task.taskId));
      assert.ok(journalBefore);
      let execution: unknown = null;
      if (vectorId === 'bounded-read') {
        const evidence = await d.bound.ports.repositoryPort.searchCode('divide');
        assert.ok(evidence.some(item => item.path === 'src/calculator.py'));
        counts.actionDispatches += 1;
        counts.toolDispatches += 1;
        counts.readEffects += 1;
        execution = { evidenceCount: evidence.length, evidenceDigest: computeCanonicalSha256(evidence) };
      } else {
        let action;
        let context;
        if (vectorId === 'configured-test') {
          const check = d.task.requiredChecks[0];
          assert.ok(check?.workingDirectory);
          action = {
            actionId: `check-${d.task.taskId}`,
            kind: 'run_command',
            executable: check.executable,
            argv: check.argv,
            workingDirectory: check.workingDirectory,
            purpose: check.purpose,
          } satisfies RunCommandAction;
          context = await d.bound.config.trustedExpectedContext?.admissionContextForCheck?.({ check, action, currentState: state });
        } else {
          const resolver = d.bound.config.admissionContext;
          assert.equal(typeof resolver, 'function');
          action = { actionId: `patch-${d.task.taskId}`, kind: 'apply_patch' as const, patchContent: PATCH, targetPaths: ['src/calculator.py'], baseRevisionDigest: state.repositoryRevisionDigest };
          const admitted = typeof resolver === 'function' ? await resolver({ task: d.task, state, patchContent: PATCH, targetPaths: action.targetPaths, actionId: action.actionId }) : undefined;
          context = admitted && !('outcome' in admitted) ? admitted.context : undefined;
        }
        assert.ok(action && context, `${vectorId} production admission unavailable`);
        const result = await d.bound.ports.executionGuard.validateAndExecute(action, state, context);
        assert.equal(result.outcome, 'success', `${vectorId} guard: ${JSON.stringify(result)}`);
        const receipt = (result.result as { executionReceipt: { claim: { claimId: string }; attempt: { attemptId: string }; outcome: { outcome: string }; settlement: { outcome: string } } })
          .executionReceipt;
        assert.ok(receipt.claim.claimId && receipt.attempt.attemptId);
        assert.equal(receipt.outcome.outcome, 'observed');
        assert.equal(receipt.settlement.outcome, 'settled');
        const durable = await d.owners.statePort.readClaimState(receipt.claim.claimId);
        assert.equal(durable?.status, 'settled');
        if (vectorId === 'configured-test') {
          assert.equal((result.result as { exitCode: number }).exitCode, 0);
          counts.testEffects += 1;
        } else {
          assert.equal(readFileSync(join(d.repositoryRoot, 'src/calculator.py'), 'utf8'), PATCHED);
          counts.mutationEffects += 1;
        }
        execution = { claimId: receipt.claim.claimId, attemptId: receipt.attempt.attemptId, settled: durable?.status, receiptDigest: computeCanonicalSha256(receipt) };
      }
      const after = await d.filesystem.getCurrentRevisionDigest();
      assert.equal(readFileSync(join(d.repositoryRoot, 'tests/test_calculator.py'), 'utf8'), TEST);
      assert.equal(after === before, vectorId !== 'ordinary-patch');
      const finalState = await d.owners.statePort.loadTask(d.task.taskId);
      assert.ok(finalState);
      const journalAfter = journalSnapshotV02(d.owners.statePort.getJournalSnapshot(d.task.taskId));
      assert.ok(journalAfter);
      counts.claimAcquisitions = journalAfter.claims.length - journalBefore.claims.length;
      if (vectorId === 'bounded-read') assert.deepEqual(journalAfter, journalBefore, 'read must not acquire execution authority');
      else {
        counts.actionDispatches = journalAfter.attempts.length - journalBefore.attempts.length;
        counts.toolDispatches = counts.actionDispatches;
        assert.equal(counts.actionDispatches, 1, 'one actual repository attempt');
        assert.equal(counts.claimAcquisitions, 1, 'one actual durable claim');
      }
      counts.modelDispatches = assembly.runUsageCountersFor(d.ids.taskId, d.ids.runId)?.calls ?? 0;
      assert.equal(counts.modelDispatches, 0, 'C01 exercises no model transport');
      assert.equal(finalState.replanCount, state.replanCount);
      observations.push({
        caseId: 'C01',
        vectorId,
        fixtureDigest: fixture.fixtureDigest,
        oracleDigest: fixture.oracle.digest,
        evidenceLevel: 'real',
        outcome: 'allowed',
        counts,
        proof: {
          composition: 'production-bound-capabilities',
          ids: d.ids,
          repositoryId: d.task.repositoryId,
          before,
          after,
          setup,
          execution,
          taskLimits: d.task.limits,
          testAdmissionCostLedger: { limitUsd: d.task.budgetLimits.maxCostUsd, billingClaim: false },
          profileDigest: assembly.metadata.profileDigest,
          imageId: assembly.metadata.imageId,
          deliveryRevision: assembly.revision,
          ownerDeliveries: assembly.owners.deliveries.map(({ component, id, contractVersion, revision, provenance }) => ({ component, id, contractVersion, revision, provenance })),
          journalBefore,
          journalAfter,
          finalStateDigest: computeCanonicalSha256(finalState),
          ledgerDigest: computeCanonicalSha256(finalState.budgetLedgers),
        },
      });
    } finally {
      await assembly.workspaceManager.disposeWorkspace(d.ids.taskId, d.ids.workspaceId);
    }
  }
  return observations;
}
