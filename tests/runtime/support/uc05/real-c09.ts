/** Real C09: genuine charged plan-2 setup, then reject/revise/fresh action consent without counter rebinding. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { computeCanonicalSha256 } from '../../../../src/contracts/foundation/uc03.ts';
import { journalSnapshotV02 } from '../../../../src/approvals/control-v02.ts';
import { createHostAssembly } from '../../../../src/runtime/real-tier-assembly.ts';
import { runUC03GraphV02 } from '../../../../src/uc03/graph-v02.ts';
import { approvePlan, counters, createDomain, type RealDomain } from './real-domain.ts';
import { listUc05CaseFixtures } from './fixtures.ts';
import type { RealObservation } from './real-results.ts';

async function history(d: RealDomain) {
  const first = await d.owners.approvalService.history(d.ids.taskId, 1);
  const pages = [first];
  for (let page = 2; page <= first.pageCount; page++) pages.push(await d.owners.approvalService.history(d.ids.taskId, page));
  const entries: Record<string, unknown>[] = [];
  for (const page of pages) {
    const value: unknown = JSON.parse(page.content);
    assert.ok(Array.isArray(value));
    for (const entry of value) {
      assert.ok(typeof entry === 'object' && entry !== null && !Array.isArray(entry));
      entries.push(entry as Record<string, unknown>);
    }
  }
  return { pages, entries };
}

async function decide(d: RealDomain, decisionId: string, choice: 'approve' | 'reject', responseKey: string) {
  const view = await d.owners.approvalService.show(d.ids.taskId, decisionId);
  const receipt = await d.owners.approvalService.decide({
    taskId: d.ids.taskId,
    decisionId,
    taskVersion: view.control.version,
    requestVersion: view.presentation.requestVersion,
    presentationDigest: view.presentation.presentationDigest,
    decision: choice,
    responseKey,
  });
  assert.equal(receipt.outcome, 'ok');
  return receipt;
}

/** Counts exclude the explicit plan-2 prelude and the separately labeled approved-effect supplement. */
export async function runC09(root: string): Promise<{ readonly observations: readonly RealObservation[]; readonly supplemental: readonly Readonly<Record<string, unknown>>[] }> {
  const created = createHostAssembly({
    stateRoot: join(root, 'state-c09'),
    verifyDirection: async (state, direction) => {
      if (state.taskId !== d.ids.taskId) return false;
      const actual = await d.owners.statePort.loadTask(state.taskId);
      const listed = await d.owners.approvalService.list(state.taskId);
      const committed = await history(d);
      return (
        computeCanonicalSha256(actual) === computeCanonicalSha256(state) &&
        listed.control.mode === 'runnable' &&
        committed.entries.some(
          entry =>
            entry.kind === 'direction' &&
            entry.direction === 'revise' &&
            entry.taskId === state.taskId &&
            entry.runId === state.runId &&
            entry.safeScopeRef === direction.rejectedDecisionId &&
            entry.expectedVersion === listed.control.version - 1 &&
            entry.expectedEpoch === listed.control.epoch - 1,
        )
      );
    },
  });
  assert.ok('assembly' in created);
  const assembly = created.assembly;
  const source = '[tool.example]\n';
  const patch = '--- a/pyproject.toml\n+++ b/pyproject.toml\n@@ -1 +1 @@\n-[tool.example]\n+[tool.updated]\n';
  const d = await createDomain(assembly, root, 'reject-then-revise', { path: 'pyproject.toml', source });
  try {
    const initial = await d.owners.statePort.loadTask(d.ids.taskId);
    assert.ok(initial?.plan);
    const plan = initial.plan;
    assert.ok(plan.decisionRef);
    const binding = {
      decisionId: plan.decisionRef,
      actionKind: 'fix_plan' as const,
      normalizedActionDigest: computeCanonicalSha256({
        actionId: plan.decisionRef,
        kind: 'approve_fix_plan',
        planVersion: plan.planVersion,
        strategyDigest: plan.strategyDigest,
        diagnosisEvidenceRefs: plan.evidenceRefs,
        checkSetDigest: plan.checkSetDigest,
      }),
      taskId: initial.taskId,
      workspaceId: initial.workspaceId,
      repositoryRevisionDigest: initial.repositoryRevisionDigest,
      policyId: d.task.configId,
      policyVersion: d.task.configVersion,
      planVersion: plan.planVersion,
      strategyDigest: plan.strategyDigest,
      baselineRef: plan.baselineRef,
      evidenceRefs: plan.evidenceRefs,
      criteriaDigest: computeCanonicalSha256(initial.acceptanceCriteria),
      checkSetDigest: plan.checkSetDigest,
      status: 'pending' as const,
    };
    assert.equal((await d.bound.ports.approvalPort.requestDecision(binding)).status, 'pending');
    const setupRejection = await decide(d, plan.decisionRef, 'reject', 'setup-reject-initial-plan');
    const rejected = await runUC03GraphV02(d.task, d.bound.ports, d.bound.config, initial);
    assert.equal(rejected.state?.node, 'AwaitFeedback', JSON.stringify(rejected.reasons));
    const current = await d.owners.statePort.loadTask(d.ids.taskId);
    assert.ok(current?.plan?.decisionRef);
    const held = await d.owners.approvalService.list(d.ids.taskId);
    const setupDirection = await d.owners.approvalService.control({ taskId: d.ids.taskId, taskVersion: held.control.version, direction: 'revise', responseKey: 'setup-revise-plan' });
    assert.equal(setupDirection.outcome, 'ok');
    const strategy = 'Apply the exact inspected configuration update and verify the preserved calculator behavior';
    const candidatePlan = { ...current.plan, planVersion: 2, strategy, strategyDigest: computeCanonicalSha256(strategy) };
    const reserved = await d.owners.replanPort.accept({
      taskId: current.taskId,
      runId: current.runId,
      workspaceId: current.workspaceId,
      repositoryId: current.repositoryId,
      configurationId: d.task.configId,
      configurationVersion: d.task.configVersion,
      proposalId: 'c09-setup-material-replan',
      candidatePlan,
      candidatePlanDigest: computeCanonicalSha256(candidatePlan),
      priorPlanVersion: current.planVersion,
      priorStateVersion: current.stateVersion,
      priorReplanCount: current.replanCount,
      expectedNextReplanCount: current.replanCount + 1,
      direction: {
        directive: 'revise',
        taskId: current.taskId,
        workspaceId: current.workspaceId,
        repositoryRevisionDigest: current.repositoryRevisionDigest,
        stateVersion: current.stateVersion,
        planVersion: current.planVersion,
        rejectedDecisionId: current.plan.decisionRef,
        strategyDigest: current.plan.strategyDigest,
      },
    });
    assert.equal(reserved.outcome, 'accepted', JSON.stringify(reserved));
    assert.ok(reserved.outcome === 'accepted');
    const setupApproval = await approvePlan(d);
    const state = await d.owners.statePort.loadTask(d.ids.taskId);
    assert.ok(state?.plan);
    assert.equal(state.planVersion, 2);
    assert.equal(state.plan.planVersion, 2);
    assert.equal(state.replanCount, 1);
    const replanLedger = state.budgetLedgers?.find(ledger => ledger.scope === 'task' && ledger.kind === 'replan');
    assert.ok(replanLedger?.reservations.some(row => row.reservationId === reserved.reservationReceipt && row.amount === 1));
    const setup = {
      attribution: 'genuine-owner-material-replan-prelude-excluded-from-action-counters',
      initialPlanRejection: setupRejection,
      direction: setupDirection,
      reservationReceipt: reserved.reservationReceipt,
      transitionReceipt: reserved.transitionReceipt,
      finalPlanApproval: setupApproval,
      planVersion: state.planVersion,
      planBindingVersion: state.plan.planVersion,
      replanCount: state.replanCount,
      replanLedger,
    };

    const before = await d.filesystem.getCurrentRevisionDigest();
    const journalBefore = journalSnapshotV02(d.owners.statePort.getJournalSnapshot(d.ids.taskId));
    assert.ok(journalBefore);
    const historyBefore = await history(d);
    const resolver = d.bound.config.admissionContext;
    assert.equal(typeof resolver, 'function');
    if (typeof resolver !== 'function') throw new Error('patch admission unavailable');
    const request = { task: d.task, state, patchContent: patch, targetPaths: ['pyproject.toml'] };
    const first = await resolver(request);
    assert.ok(first && 'outcome' in first && first.outcome === 'pending-approval');
    await decide(d, first.decisionId, 'reject', 'c09-reject-old-action');
    const rejectedHistory = await history(d);
    const originalRejection = rejectedHistory.entries.find(entry => entry.kind === 'resolution' && entry.decisionId === first.decisionId);
    assert.equal(originalRejection?.decision, 'rejected');
    const rejectedControl = await d.owners.approvalService.list(d.ids.taskId);
    const direction = await d.owners.approvalService.control({ taskId: d.ids.taskId, taskVersion: rejectedControl.control.version, direction: 'revise', responseKey: 'c09-revise-action' });
    assert.equal(direction.outcome, 'ok');
    const fresh = await resolver(request);
    assert.ok(fresh && 'outcome' in fresh && fresh.outcome === 'pending-approval');
    assert.notEqual(fresh.decisionId, first.decisionId);
    const view = await d.owners.approvalService.show(d.ids.taskId, fresh.decisionId);
    assert.equal(view.control.mode, 'waiting');
    const repeated = await d.bound.config.retainedPatch?.(d.task, state);
    assert.deepEqual(repeated, fresh);
    let inspected = '';
    for (let page = 1; page <= view.presentation.page.pageCount; page++) inspected += (await d.owners.approvalService.inspect(d.ids.taskId, fresh.decisionId, page)).content;
    const inspectedAction: unknown = JSON.parse(inspected);
    assert.ok(typeof inspectedAction === 'object' && inspectedAction !== null && 'patchContent' in inspectedAction && inspectedAction.patchContent === patch);
    const newDecision = await decide(d, fresh.decisionId, 'approve', 'c09-approve-new-action');
    const admission = await resolver(request);
    assert.ok(admission && !('outcome' in admission));
    assert.equal(admission.context.policyEvaluationReceipt.result, 'APPROVAL_REQUIRED');
    assert.equal(admission.context.actionDecisionReceipt?.decisionId, fresh.decisionId);
    const historyAfter = await history(d);
    assert.deepEqual(
      historyAfter.entries.find(entry => entry.kind === 'resolution' && entry.decisionId === first.decisionId),
      originalRejection,
    );
    const journalAfter = journalSnapshotV02(d.owners.statePort.getJournalSnapshot(d.ids.taskId));
    assert.ok(journalAfter);
    const afterState = await d.owners.statePort.loadTask(d.ids.taskId);
    assert.ok(afterState);
    assert.equal(afterState.replanCount, state.replanCount);
    assert.deepEqual(afterState.budgetLedgers, state.budgetLedgers);
    assert.equal(await d.filesystem.getCurrentRevisionDigest(), before);
    assert.equal(readFileSync(join(d.repositoryRoot, 'pyproject.toml'), 'utf8'), source);
    const counts = counters();
    const count = (entries: readonly Record<string, unknown>[], kind: string): number => entries.filter(entry => entry.kind === kind).length;
    counts.approvalPrompts = count(historyAfter.entries, 'request') - count(historyBefore.entries, 'request');
    counts.operatorDecisions = count(historyAfter.entries, 'resolution') - count(historyBefore.entries, 'resolution');
    counts.claimAcquisitions = journalAfter.claims.length - journalBefore.claims.length;
    counts.actionDispatches = journalAfter.attempts.length - journalBefore.attempts.length;
    counts.toolDispatches = counts.actionDispatches;
    counts.modelDispatches = assembly.runUsageCountersFor(d.ids.taskId, d.ids.runId)?.calls ?? 0;
    counts.planSlotsConsumed = afterState.replanCount - state.replanCount;
    assert.equal(counts.approvalPrompts, 2);
    assert.equal(counts.operatorDecisions, 2);
    assert.equal(counts.claimAcquisitions, 0);
    assert.equal(counts.actionDispatches, 0);
    const fixture = listUc05CaseFixtures().find(item => item.caseId === 'C09');
    assert.ok(fixture);
    const observation: RealObservation = {
      caseId: 'C09',
      vectorId: 'reject-then-revise',
      fixtureDigest: fixture.fixtureDigest,
      oracleDigest: fixture.oracle.digest,
      evidenceLevel: 'real',
      outcome: 'approval-required',
      counts,
      proof: {
        composition: 'production-bound-capabilities',
        ids: d.ids,
        setup,
        oldDecisionId: first.decisionId,
        newDecisionId: fresh.decisionId,
        direction,
        newDecision,
        actualActionDirectionCount: count(historyAfter.entries, 'direction') - count(historyBefore.entries, 'direction'),
        retainedExactPatchDigest: computeCanonicalSha256(patch),
        inspectionDigest: computeCanonicalSha256(inspected),
        oldRejectionUnchanged: true,
        historyBefore: historyBefore.pages,
        historyAfter: historyAfter.pages,
        journalBefore,
        journalAfter,
        before,
        unchangedBeforeSupplement: true,
        finalActionReceipt: admission.context.actionDecisionReceipt,
        counterScope: {
          noCoderReviewerBackgroundOrUnrelatedTaskStarted: true,
          noConcurrentRequestOrResponseRace: true,
          noInFlightOperationOrReconciliation: true,
          noCancellationOrBudgetRefund: true,
          planSetupExcluded: true,
          approvedEffectExcluded: true,
        },
        profileDigest: assembly.metadata.profileDigest,
        imageId: assembly.metadata.imageId,
      },
    };

    const executed = await d.bound.ports.executionGuard.validateAndExecute(admission.context.action, state, admission.context);
    assert.equal(executed.outcome, 'success', JSON.stringify(executed));
    assert.equal(readFileSync(join(d.repositoryRoot, 'pyproject.toml'), 'utf8'), '[tool.updated]\n');
    const settled = journalSnapshotV02(d.owners.statePort.getJournalSnapshot(d.ids.taskId));
    assert.ok(settled);
    assert.equal(settled.claims.length - journalAfter.claims.length, 1);
    assert.equal(settled.attempts.length - journalAfter.attempts.length, 1);
    return {
      observations: [observation],
      supplemental: [
        {
          caseId: 'C09',
          vectorId: 'reject-then-revise',
          scope: 'explicit-new-decision-exact-patch-effect-excluded-from-vector-counters',
          actionDecisionReceipt: admission.context.actionDecisionReceipt,
          executed,
          observedClaimDelta: 1,
          observedAttemptDelta: 1,
          exactExpectedBytesObserved: true,
          settled,
          catalogCountersChanged: false,
        },
      ],
    };
  } finally {
    await assembly.workspaceManager.disposeWorkspace(d.ids.taskId, d.ids.workspaceId);
  }
}
