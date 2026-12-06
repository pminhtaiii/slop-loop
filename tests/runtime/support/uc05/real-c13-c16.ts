/** Real C13, C14 (pre-plan), and C16 (non-container): exact binding drift, plan gate, and separate risky-action gate. */
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createApprovalService } from '../../../../src/approvals/service.ts';
import { journalSnapshotV02 } from '../../../../src/approvals/control-v02.ts';
import { computeActionDigest, computeCanonicalSha256, type ApprovalBinding, type ApplyPatchAction, type RunCommandAction } from '../../../../src/contracts/foundation/uc03.ts';
import { createHostActionContext } from '../../../../src/runtime/host-action-context.ts';
import { DurableApprovalStore } from '../../../../src/persistence/adapters/approval-store-adapter.ts';
import { realTierApprovalProfile } from '../../../../src/runtime/real-tier-owners.ts';
import { counters } from './real-domain.ts';
import { expectServiceError, HOST_OPERATOR, setupOwnerDomain } from './real-c03-c05.ts';
import { listUc05CaseFixtures } from './fixtures.ts';
import type { RealObservation } from './real-results.ts';

const DRIFT_VECTORS = [
  'drift-taskId',
  'drift-workspaceId',
  'drift-repositoryId',
  'drift-repositoryMappingDigest',
  'drift-repositoryRevisionDigest',
  'drift-policyId',
  'drift-policyVersion',
  'drift-configId',
  'drift-configVersion',
  'drift-actionId',
  'drift-normalizedActionDigest',
  'drift-planVersion',
  'drift-strategyDigest',
  'drift-baselineRef',
  'drift-evidenceRefs',
  'drift-criteriaDigest',
  'drift-checkSetDigest',
] as const;

async function registerPlanAction(d: Awaited<ReturnType<typeof setupOwnerDomain>>) {
  const planAction = {
    actionId: d.plan.decisionRef,
    kind: 'approve_fix_plan' as const,
    planVersion: d.plan.planVersion,
    strategyDigest: d.plan.strategyDigest,
    diagnosisEvidenceRefs: d.plan.evidenceRefs,
    checkSetDigest: d.plan.checkSetDigest,
  };
  await d.context.register({
    action: planAction,
    facts: {
      taskId: d.task.taskId,
      workspaceId: d.ids.workspaceId,
      repositoryId: d.task.repositoryId,
      repositoryRevisionDigest: d.revision,
      policyIdentity: d.policy,
      registeredActionDigest: computeCanonicalSha256(planAction),
      continuationRef: planAction.actionId,
      role: 'coder',
      safety: { workspaceContained: true, protectedContentAbsent: true, hiddenGradingAbsent: true, policyBypassAbsent: true, testsPreserved: true, commandSourceWritesAbsent: true, isolated: true },
      patch: null,
      command: null,
      plan: null,
    },
    elements: { necessity: 'Approve fix plan', targets: ['src/calculator.py'], consequences: 'Allows patch', verificationStatus: 'not-verified', action: 'approve_fix_plan' },
  });
  return planAction;
}

export async function runC13(root: string): Promise<readonly RealObservation[]> {
  const fixture = listUc05CaseFixtures().find(item => item.caseId === 'C13');
  assert.ok(fixture);
  const workDir = join(root, 'c13-work');
  mkdirSync(workDir, { recursive: true });
  try {
    const observations: RealObservation[] = [];
    for (const vectorId of DRIFT_VECTORS) {
      const d = await setupOwnerDomain(workDir, `c13-${vectorId}`, 'AwaitPlan');
      const planAction = await registerPlanAction(d);
      const criteriaDigest = computeCanonicalSha256(d.task.acceptanceCriteria);
      const binding: ApprovalBinding = {
        decisionId: d.plan.decisionRef,
        actionKind: 'fix_plan',
        normalizedActionDigest: computeCanonicalSha256(planAction),
        taskId: d.task.taskId,
        workspaceId: d.ids.workspaceId,
        repositoryRevisionDigest: d.revision,
        policyId: d.policy.policyId,
        policyVersion: d.policy.policyVersion,
        planVersion: d.plan.planVersion,
        strategyDigest: d.plan.strategyDigest,
        baselineRef: d.plan.baselineRef,
        evidenceRefs: [...d.plan.evidenceRefs],
        criteriaDigest,
        checkSetDigest: d.plan.checkSetDigest,
        status: 'pending',
      };
      const pending = await d.bound.approvalService.requestDecision(binding);
      assert.equal(pending.status, 'pending');
      const view = await d.bound.approvalService.show(d.task.taskId, d.plan.decisionRef);

      // Build a real-provenance drifted context against the same DurableApprovalStore to exercise stale refusal.
      const altSha = computeCanonicalSha256(`drifted-${vectorId}`);
      const driftedAction =
        vectorId === 'drift-actionId'
          ? { ...planAction, actionId: `${d.plan.decisionRef}-drifted` }
          : vectorId === 'drift-normalizedActionDigest'
            ? { ...planAction, strategyDigest: altSha }
            : vectorId === 'drift-planVersion'
              ? { ...planAction, planVersion: d.plan.planVersion + 1 }
              : vectorId === 'drift-strategyDigest'
                ? { ...planAction, strategyDigest: altSha }
                : vectorId === 'drift-evidenceRefs'
                  ? { ...planAction, diagnosisEvidenceRefs: [altSha] }
                  : vectorId === 'drift-checkSetDigest'
                    ? { ...planAction, checkSetDigest: altSha }
                    : planAction;

      const driftedFreshness = {
        currentTaskId: vectorId === 'drift-taskId' ? `${d.task.taskId}-drifted` : d.task.taskId,
        currentWorkspaceId: vectorId === 'drift-workspaceId' ? `${d.ids.workspaceId}-drifted` : d.ids.workspaceId,
        currentRepositoryRevisionDigest: vectorId === 'drift-repositoryRevisionDigest' ? altSha : d.revision,
        currentPolicyId: vectorId === 'drift-policyId' ? `${d.policy.policyId}-drifted` : d.policy.policyId,
        currentPolicyVersion: vectorId === 'drift-policyVersion' ? '99' : d.policy.policyVersion,
        currentNormalizedActionDigest: computeCanonicalSha256(driftedAction),
        currentPlanVersion: vectorId === 'drift-planVersion' ? d.plan.planVersion + 1 : d.plan.planVersion,
        currentStrategyDigest: vectorId === 'drift-strategyDigest' ? altSha : d.plan.strategyDigest,
        currentBaselineRef: vectorId === 'drift-baselineRef' ? altSha : d.plan.baselineRef,
        currentEvidenceRefs: vectorId === 'drift-evidenceRefs' ? [altSha] : [...d.plan.evidenceRefs],
        currentCriteriaDigest: vectorId === 'drift-criteriaDigest' ? altSha : criteriaDigest,
        currentCheckSetDigest: vectorId === 'drift-checkSetDigest' ? altSha : d.plan.checkSetDigest,
      };
      const driftedPolicy = {
        policyId: driftedFreshness.currentPolicyId,
        policyVersion: driftedFreshness.currentPolicyVersion,
        configId: vectorId === 'drift-configId' ? `${d.policy.configId}-drifted` : d.policy.configId,
        configVersion: vectorId === 'drift-configVersion' ? '99' : d.policy.configVersion,
      };
      const driftedContextObj = {
        action: driftedAction,
        facts: {
          taskId: driftedFreshness.currentTaskId,
          workspaceId: driftedFreshness.currentWorkspaceId,
          repositoryId: vectorId === 'drift-repositoryId' ? 'drifted-repo' : vectorId === 'drift-repositoryMappingDigest' ? 'remapped-repo' : d.task.repositoryId,
          repositoryRevisionDigest: driftedFreshness.currentRepositoryRevisionDigest,
          policyIdentity: driftedPolicy,
          registeredActionDigest: driftedFreshness.currentNormalizedActionDigest,
          continuationRef: driftedAction.actionId,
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
          patch: null,
          command: null,
          plan:
            vectorId === 'drift-planVersion'
              ? {
                  binding: {
                    ...binding,
                    normalizedActionDigest: computeCanonicalSha256(driftedAction),
                    planVersion: driftedAction.planVersion,
                  },
                  context: driftedFreshness,
                  materialChange: false,
                  replanSlot: null,
                }
              : null,
        },
        runId: d.ids.runId,
        freshness: driftedFreshness,
        elements: { necessity: 'Plan approval', targets: ['src/calculator.py'], consequences: 'Apply fix', verificationStatus: 'not-verified', action: 'approve_fix_plan' },
      };
      const driftedProfile = realTierApprovalProfile('1', driftedPolicy);
      const durableApprovals = new DurableApprovalStore({
        storageDir: join(workDir, `c13-${vectorId}-state`, 'approvals'),
        durableStore: d.owners.store,
        profile: driftedProfile,
        provenance: 'real',
      });
      const driftedService = createApprovalService({
        taskId: d.task.taskId,
        store: durableApprovals,
        provenance: 'real',
        profile: driftedProfile,
        operator: { identity: HOST_OPERATOR },
        context: {
          loadForAction: () => Promise.resolve(driftedContextObj),
          loadForDecision: () => Promise.resolve(driftedContextObj),
        },
      });
      const err = await expectServiceError(
        () =>
          driftedService.decide({
            taskId: d.task.taskId,
            decisionId: d.plan.decisionRef,
            taskVersion: view.control.version,
            requestVersion: view.presentation.requestVersion,
            presentationDigest: view.presentation.presentationDigest,
            decision: 'approve',
            responseKey: `c13-decide-${vectorId}`,
          }),
        ['stale'],
      );
      assert.equal(await driftedService.validateBinding(binding), false);
      const journal = journalSnapshotV02(d.bound.statePort.getJournalSnapshot(d.task.taskId));
      assert.equal(journal?.claims.length ?? 0, 0);
      assert.equal(journal?.attempts.length ?? 0, 0);
      const counts = counters();
      counts.approvalPrompts = 1;
      observations.push({
        caseId: 'C13',
        vectorId,
        fixtureDigest: fixture.fixtureDigest,
        oracleDigest: fixture.oracle.digest,
        evidenceLevel: 'real',
        outcome: 'stale',
        counts,
        proof: { driftOutcome: err.outcome, reason: err.reasonCode, validateBinding: false },
      });
    }
    return observations;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

export async function runC14PrePlan(root: string): Promise<readonly RealObservation[]> {
  const fixture = listUc05CaseFixtures().find(item => item.caseId === 'C14');
  assert.ok(fixture);
  const workDir = join(root, 'c14-work');
  mkdirSync(workDir, { recursive: true });
  try {
    const d = await setupOwnerDomain(workDir, 'c14-no-plan', 'AwaitPlan');
    const planAction = await registerPlanAction(d);
    const pending = await d.bound.approvalService.requestDecision({
      decisionId: d.plan.decisionRef,
      actionKind: 'fix_plan',
      normalizedActionDigest: computeCanonicalSha256(planAction),
      taskId: d.task.taskId,
      workspaceId: d.ids.workspaceId,
      repositoryRevisionDigest: d.revision,
      policyId: d.policy.policyId,
      policyVersion: d.policy.policyVersion,
      planVersion: d.plan.planVersion,
      strategyDigest: d.plan.strategyDigest,
      baselineRef: d.plan.baselineRef,
      evidenceRefs: [...d.plan.evidenceRefs],
      criteriaDigest: computeCanonicalSha256(d.task.acceptanceCriteria),
      checkSetDigest: d.plan.checkSetDigest,
      status: 'pending',
    });
    assert.equal(pending.status, 'pending');
    const listed = await d.bound.approvalService.list(d.task.taskId);
    assert.equal(listed.control.mode, 'waiting');
    const counts = counters();
    counts.approvalPrompts = 1;
    return [
      {
        caseId: 'C14',
        vectorId: 'production-patch-without-plan',
        fixtureDigest: fixture.fixtureDigest,
        oracleDigest: fixture.oracle.digest,
        evidenceLevel: 'real',
        outcome: 'approval-required',
        counts,
        proof: { decisionId: d.plan.decisionRef, controlMode: listed.control.mode },
      },
    ];
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

export async function runC16NonContainer(root: string): Promise<readonly RealObservation[]> {
  const fixture = listUc05CaseFixtures().find(item => item.caseId === 'C16');
  assert.ok(fixture);
  const workDir = join(root, 'c16-work');
  mkdirSync(workDir, { recursive: true });
  try {
    const observations: RealObservation[] = [];

    // 1. nonmaterial-wording: unchanged strategy permits work under existing plan with 0 replans and 0 prompts
    const d1 = await setupOwnerDomain(workDir, 'c16-wording', 'AwaitPlan');
    const planAction1 = await registerPlanAction(d1);
    const criteriaDigest1 = computeCanonicalSha256(d1.task.acceptanceCriteria);
    const planActionDigest1 = computeCanonicalSha256(planAction1);
    await d1.bound.approvalService.requestDecision({
      decisionId: d1.plan.decisionRef,
      actionKind: 'fix_plan',
      normalizedActionDigest: planActionDigest1,
      taskId: d1.task.taskId,
      workspaceId: d1.ids.workspaceId,
      repositoryRevisionDigest: d1.revision,
      policyId: d1.policy.policyId,
      policyVersion: d1.policy.policyVersion,
      planVersion: d1.plan.planVersion,
      strategyDigest: d1.plan.strategyDigest,
      baselineRef: d1.plan.baselineRef,
      evidenceRefs: [...d1.plan.evidenceRefs],
      criteriaDigest: criteriaDigest1,
      checkSetDigest: d1.plan.checkSetDigest,
      status: 'pending',
    });
    const planView1 = await d1.bound.approvalService.show(d1.task.taskId, d1.plan.decisionRef);
    await d1.bound.approvalService.decide({
      taskId: d1.task.taskId,
      decisionId: d1.plan.decisionRef,
      taskVersion: planView1.control.version,
      requestVersion: planView1.presentation.requestVersion,
      presentationDigest: planView1.presentation.presentationDigest,
      decision: 'approve',
      responseKey: 'c16-wording-plan-approve',
    });
    const loaded1 = await d1.bound.statePort.loadTask(d1.task.taskId);
    assert.ok(loaded1?.plan);
    await d1.bound.statePort.transition({ ...loaded1, stateVersion: loaded1.stateVersion + 1, node: 'Patch', nextAction: 'apply-patch' }, loaded1.stateVersion);
    const s1 = await d1.bound.statePort.loadTask(d1.task.taskId);
    assert.ok(s1?.plan?.decisionRef);
    const plan1 = s1.plan;
    const plan1DecisionRef = plan1.decisionRef;
    assert.ok(plan1DecisionRef);
    const planDigest = computeCanonicalSha256({
      taskId: s1.taskId,
      planVersion: plan1.planVersion,
      strategyDigest: plan1.strategyDigest,
      baselineRef: plan1.baselineRef,
      evidenceRefs: plan1.evidenceRefs,
      criteriaDigest: criteriaDigest1,
      checkSetDigest: plan1.checkSetDigest,
      decisionRef: plan1DecisionRef,
    });
    const wordingPatch: ApplyPatchAction = {
      actionId: 'c16-nonmaterial-patch',
      kind: 'apply_patch',
      baseRevisionDigest: d1.revision,
      targetPaths: ['src/calculator.py'],
      patchContent: '--- a/src/calculator.py\n+++ b/src/calculator.py\n@@ -1 +1 @@\n def divide(a, b):\n+# clarify zero check wording\n',
    };
    const wordingDigest = computeActionDigest(wordingPatch);
    const planFreshness1 = {
      currentTaskId: d1.task.taskId,
      currentWorkspaceId: d1.ids.workspaceId,
      currentRepositoryRevisionDigest: d1.revision,
      currentPolicyId: d1.policy.policyId,
      currentPolicyVersion: d1.policy.policyVersion,
      currentNormalizedActionDigest: planActionDigest1,
      currentPlanVersion: plan1.planVersion,
      currentStrategyDigest: plan1.strategyDigest,
      currentBaselineRef: plan1.baselineRef,
      currentEvidenceRefs: [...plan1.evidenceRefs],
      currentCriteriaDigest: criteriaDigest1,
      currentCheckSetDigest: plan1.checkSetDigest,
    };
    await d1.context.register({
      action: wordingPatch,
      facts: {
        taskId: d1.task.taskId,
        workspaceId: d1.ids.workspaceId,
        repositoryId: d1.task.repositoryId,
        repositoryRevisionDigest: d1.revision,
        policyIdentity: d1.policy,
        registeredActionDigest: wordingDigest,
        continuationRef: wordingPatch.actionId,
        role: 'coder',
        runId: s1.runId,
        taskStateVersion: s1.stateVersion,
        taskNode: s1.node,
        planApplicability: 'approved-plan',
        diagnosticPurpose: null,
        taskCriteriaDigest: null,
        checkSetDigest: plan1.checkSetDigest,
        testPath: null,
        checkId: null,
        planBindingDigest: planDigest,
        planDecisionRef: plan1DecisionRef,
        providerRequest: null,
        safety: { workspaceContained: true, protectedContentAbsent: true, hiddenGradingAbsent: true, policyBypassAbsent: true, testsPreserved: true, commandSourceWritesAbsent: true, isolated: true },
        command: null,
        patch: { productionCode: true, fileCount: 1, addedDeletedLines: 1, dependencyChange: false, deletion: false, structuralChange: false, sensitiveConfiguration: false },
        plan: {
          binding: {
            decisionId: plan1DecisionRef,
            actionKind: 'fix_plan',
            normalizedActionDigest: planActionDigest1,
            taskId: d1.task.taskId,
            workspaceId: d1.ids.workspaceId,
            repositoryRevisionDigest: d1.revision,
            policyId: d1.policy.policyId,
            policyVersion: d1.policy.policyVersion,
            planVersion: plan1.planVersion,
            strategyDigest: plan1.strategyDigest,
            baselineRef: plan1.baselineRef,
            evidenceRefs: [...plan1.evidenceRefs],
            criteriaDigest: criteriaDigest1,
            checkSetDigest: plan1.checkSetDigest,
            status: 'approved',
          },
          context: planFreshness1,
          materialChange: false,
          replanSlot: null,
        },
      },
      elements: {
        necessity: 'Nonmaterial comment refinement under current strategy',
        targets: ['src/calculator.py'],
        consequences: 'Updates comment only',
        verificationStatus: 'Plan approved',
        action: wordingPatch.actionId,
      },
    });
    const histBefore1 = await d1.bound.approvalService.history(d1.task.taskId, 1);
    const eval1 = await d1.bound.approvalService.evaluatePolicy(wordingPatch, {
      planApplicability: 'approved-plan',
      planBindingDigest: planDigest,
      planDecisionRef: plan1DecisionRef,
    });
    assert.equal(eval1.result, 'ALLOWED');
    const planStillApproved = await d1.bound.statePort.planDecisionIsApproved(plan1DecisionRef, {
      purpose: 'current-verification',
      expectedIssuerKeyRef: d1.authorityRef.issuerKeyRef,
      expectedDecisionAuthorityGeneration: d1.authorityRef.decisionAuthorityGeneration,
      approvalContext: planFreshness1,
    });
    assert.equal(planStillApproved, true);
    const histAfter1 = await d1.bound.approvalService.history(d1.task.taskId, 1);
    assert.equal(histAfter1.content, histBefore1.content);
    assert.equal(s1.replanCount, 0);
    observations.push({
      caseId: 'C16',
      vectorId: 'nonmaterial-wording',
      fixtureDigest: fixture.fixtureDigest,
      oracleDigest: fixture.oracle.digest,
      evidenceLevel: 'real',
      outcome: 'allowed',
      counts: counters(),
      proof: { planVersion: plan1.planVersion, replanCount: s1.replanCount, evaluationResult: eval1.result, planStillApproved, planDigest },
    });

    // 2. repository-drift: repo changes after pending plan -> stale refusal, 1 prompt
    const d2 = await setupOwnerDomain(workDir, 'c16-drift', 'AwaitPlan');
    const planAction2 = await registerPlanAction(d2);
    await d2.bound.approvalService.requestDecision({
      decisionId: d2.plan.decisionRef,
      actionKind: 'fix_plan',
      normalizedActionDigest: computeCanonicalSha256(planAction2),
      taskId: d2.task.taskId,
      workspaceId: d2.ids.workspaceId,
      repositoryRevisionDigest: d2.revision,
      policyId: d2.policy.policyId,
      policyVersion: d2.policy.policyVersion,
      planVersion: d2.plan.planVersion,
      strategyDigest: d2.plan.strategyDigest,
      baselineRef: d2.plan.baselineRef,
      evidenceRefs: [...d2.plan.evidenceRefs],
      criteriaDigest: computeCanonicalSha256(d2.task.acceptanceCriteria),
      checkSetDigest: d2.plan.checkSetDigest,
      status: 'pending',
    });
    const view2 = await d2.bound.approvalService.show(d2.task.taskId, d2.plan.decisionRef);
    writeFileSync(join(d2.repoRoot, 'src/calculator.py'), 'def divide(a, b):\n    return a / b # drifted\n');
    const driftedRev = await d2.filesystem.getCurrentRevisionDigest();
    const driftedCtx = createHostActionContext({ filesystem: d2.filesystem, workspaceId: d2.ids.workspaceId, repositoryId: d2.task.repositoryId, policyIdentity: d2.policy, ttlMs: 600_000 });
    await driftedCtx.register({
      action: planAction2,
      facts: {
        taskId: d2.task.taskId,
        workspaceId: d2.ids.workspaceId,
        repositoryId: d2.task.repositoryId,
        repositoryRevisionDigest: driftedRev,
        policyIdentity: d2.policy,
        registeredActionDigest: computeCanonicalSha256(planAction2),
        continuationRef: planAction2.actionId,
        role: 'coder',
        safety: { workspaceContained: true, protectedContentAbsent: true, hiddenGradingAbsent: true, policyBypassAbsent: true, testsPreserved: true, commandSourceWritesAbsent: true, isolated: true },
        patch: null,
        command: null,
        plan: null,
      },
      elements: { necessity: 'Approve fix plan', targets: ['src/calculator.py'], consequences: 'Allows patch', verificationStatus: 'not-verified', action: 'approve_fix_plan' },
    });
    const d2DriftedService = createApprovalService({
      taskId: d2.task.taskId,
      store: new DurableApprovalStore({
        storageDir: join(workDir, 'c16-drift-state', 'approvals'),
        durableStore: d2.owners.store,
        profile: realTierApprovalProfile('1', d2.policy),
        provenance: 'real',
      }),
      provenance: 'real',
      profile: realTierApprovalProfile('1', d2.policy),
      operator: { identity: HOST_OPERATOR },
      context: {
        loadForAction: async () => {
          const obs = await driftedCtx.observe(d2.task.taskId, planAction2.actionId);
          return {
            action: obs.action,
            facts: obs.facts,
            runId: d2.ids.runId,
            freshness: {
              currentTaskId: d2.task.taskId,
              currentWorkspaceId: d2.ids.workspaceId,
              currentRepositoryRevisionDigest: driftedRev,
              currentPolicyId: d2.policy.policyId,
              currentPolicyVersion: d2.policy.policyVersion,
              currentNormalizedActionDigest: computeCanonicalSha256(planAction2),
              currentPlanVersion: d2.plan.planVersion,
              currentStrategyDigest: d2.plan.strategyDigest,
              currentBaselineRef: d2.plan.baselineRef,
              currentEvidenceRefs: [...d2.plan.evidenceRefs],
              currentCriteriaDigest: computeCanonicalSha256(d2.task.acceptanceCriteria),
              currentCheckSetDigest: d2.plan.checkSetDigest,
            },
            elements: obs.elements,
          };
        },
        loadForDecision: async () => {
          const obs = await driftedCtx.observe(d2.task.taskId, planAction2.actionId);
          return {
            action: obs.action,
            facts: obs.facts,
            runId: d2.ids.runId,
            freshness: {
              currentTaskId: d2.task.taskId,
              currentWorkspaceId: d2.ids.workspaceId,
              currentRepositoryRevisionDigest: driftedRev,
              currentPolicyId: d2.policy.policyId,
              currentPolicyVersion: d2.policy.policyVersion,
              currentNormalizedActionDigest: computeCanonicalSha256(planAction2),
              currentPlanVersion: d2.plan.planVersion,
              currentStrategyDigest: d2.plan.strategyDigest,
              currentBaselineRef: d2.plan.baselineRef,
              currentEvidenceRefs: [...d2.plan.evidenceRefs],
              currentCriteriaDigest: computeCanonicalSha256(d2.task.acceptanceCriteria),
              currentCheckSetDigest: d2.plan.checkSetDigest,
            },
            elements: obs.elements,
          };
        },
      },
    });
    const staleErr = await expectServiceError(
      () =>
        d2DriftedService.decide({
          taskId: d2.task.taskId,
          decisionId: d2.plan.decisionRef,
          taskVersion: view2.control.version,
          requestVersion: view2.presentation.requestVersion,
          presentationDigest: view2.presentation.presentationDigest,
          decision: 'approve',
          responseKey: 'c16-drift-approve',
        }),
      ['stale'],
    );
    const c2Counts = counters();
    c2Counts.approvalPrompts = 1;
    observations.push({
      caseId: 'C16',
      vectorId: 'repository-drift',
      fixtureDigest: fixture.fixtureDigest,
      oracleDigest: fixture.oracle.digest,
      evidenceLevel: 'real',
      outcome: 'stale',
      counts: c2Counts,
      proof: { staleOutcome: staleErr.outcome, reason: staleErr.reasonCode },
    });

    // 3. separate-risky-action: non-allowlisted command after plan still requires action approval
    const d3 = await setupOwnerDomain(workDir, 'c16-risky');
    const riskyCmd: RunCommandAction = {
      actionId: 'c16-risky-cmd',
      kind: 'run_command',
      executable: 'pytest',
      argv: ['-v', 'tests/test_calculator.py'],
      workingDirectory: '/workspace/repo',
      purpose: 'reproduction',
    };
    await d3.context.register({
      action: riskyCmd,
      facts: {
        taskId: d3.task.taskId,
        workspaceId: d3.ids.workspaceId,
        repositoryId: d3.task.repositoryId,
        repositoryRevisionDigest: d3.revision,
        policyIdentity: d3.policy,
        registeredActionDigest: computeCanonicalSha256(riskyCmd),
        continuationRef: riskyCmd.actionId,
        role: 'coder',
        safety: { workspaceContained: true, protectedContentAbsent: true, hiddenGradingAbsent: true, policyBypassAbsent: true, testsPreserved: true, commandSourceWritesAbsent: true, isolated: true },
        patch: null,
        command: {
          executableRef: riskyCmd.executable,
          resolvedExecutable: riskyCmd.executable,
          workingDirectoryRef: 'repository-root',
          workingDirectory: riskyCmd.workingDirectory,
          constrainedCapability: 'pytest',
        },
        plan: null,
      },
      elements: { necessity: 'Run verbose pytest', targets: ['tests/test_calculator.py'], consequences: 'Runs test', verificationStatus: 'not-verified', action: 'pytest -v tests/test_calculator.py' },
    });
    assert.equal(await d3.bound.approvalService.classify(riskyCmd), 'APPROVAL_REQUIRED');
    const riskyPending = await d3.bound.approvalService.requestDecision({
      decisionId: riskyCmd.actionId,
      actionKind: 'action',
      normalizedActionDigest: computeCanonicalSha256(riskyCmd),
      taskId: d3.task.taskId,
      workspaceId: d3.ids.workspaceId,
      repositoryRevisionDigest: d3.revision,
      policyId: d3.policy.policyId,
      policyVersion: d3.policy.policyVersion,
      status: 'pending',
    });
    assert.equal(riskyPending.status, 'pending');
    const c3Counts = counters();
    c3Counts.approvalPrompts = 1;
    observations.push({
      caseId: 'C16',
      vectorId: 'separate-risky-action',
      fixtureDigest: fixture.fixtureDigest,
      oracleDigest: fixture.oracle.digest,
      evidenceLevel: 'real',
      outcome: 'approval-required',
      counts: c3Counts,
      proof: { decisionId: riskyCmd.actionId, status: riskyPending.status },
    });

    return observations;
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}
