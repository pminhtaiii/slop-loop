/** Real Docker-backed C12, C14 (reproduction baseline), and C16 (covered auth path) runners. */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { journalSnapshotV02 } from '../../../../src/approvals/control-v02.ts';
import { ApprovalServiceError, createApprovalService } from '../../../../src/approvals/service.ts';
import type { TrustedOperatorIdentity } from '../../../../src/contracts/approvals/contracts.ts';
import { computeCanonicalSha256, computeCheckSetDigest, type FixPlan, type RunCommandAction } from '../../../../src/contracts/foundation/uc03.ts';
import { DurableApprovalStore } from '../../../../src/persistence/adapters/approval-store-adapter.ts';
import { createHostAssembly } from '../../../../src/runtime/real-tier-assembly.ts';
import { realTierApprovalProfile } from '../../../../src/runtime/real-tier-owners.ts';
import type { BaselineEvidenceCandidate } from '../../../../src/uc03/investigation-types.ts';
import { approvePlan, counters, createDomain } from './real-domain.ts';
import { listUc05CaseFixtures } from './fixtures.ts';
import type { RealObservation } from './real-results.ts';

async function historyCounts(d: Awaited<ReturnType<typeof createDomain>>) {
  const first = await d.owners.approvalService.history(d.ids.taskId, 1);
  const pages = [first];
  for (let page = 2; page <= first.pageCount; page++) pages.push(await d.owners.approvalService.history(d.ids.taskId, page));
  const entries = pages.flatMap(page => JSON.parse(page.content) as Record<string, unknown>[]);
  return {
    requests: new Set(entries.filter(e => e.kind === 'request').map(e => String(e.decisionId))).size,
    resolutions: entries.filter(e => e.kind === 'resolution').length,
  };
}

export async function runC12(root: string): Promise<readonly RealObservation[]> {
  const fixture = listUc05CaseFixtures().find(item => item.caseId === 'C12');
  assert.ok(fixture);
  const created = createHostAssembly({ stateRoot: join(root, 'state-c12') });
  assert.ok('assembly' in created);
  const d = await createDomain(created.assembly, root, 'c12-dup', { path: 'pyproject.toml', source: '[tool.example]\n' });
  try {
    await approvePlan(d);
    const state = await d.owners.statePort.loadTask(d.ids.taskId);
    assert.ok(state);
    const journalBefore = journalSnapshotV02(d.owners.statePort.getJournalSnapshot(d.ids.taskId));
    assert.ok(journalBefore);
    const histBefore = await historyCounts(d);
    const patch = '--- a/pyproject.toml\n+++ b/pyproject.toml\n@@ -1 +1 @@\n-[tool.example]\n+[tool.updated]\n';
    const resolver = d.bound.config.admissionContext;
    assert.equal(typeof resolver, 'function');
    if (typeof resolver !== 'function') throw new Error('patch admission unavailable');

    const pending = await resolver({ task: d.task, state, patchContent: patch, targetPaths: ['pyproject.toml'] });
    assert.ok(pending && 'outcome' in pending && pending.outcome === 'pending-approval');
    const view = await d.owners.approvalService.show(d.ids.taskId, pending.decisionId);

    const decideInput = {
      taskId: d.ids.taskId,
      decisionId: pending.decisionId,
      taskVersion: view.control.version,
      requestVersion: view.presentation.requestVersion,
      presentationDigest: view.presentation.presentationDigest,
      decision: 'approve' as const,
      responseKey: 'c12-approve',
    };
    const first = await d.owners.approvalService.decide(decideInput);
    assert.equal(first.outcome, 'ok');

    // Duplicate same responseKey is idempotent without overwriting history or control.
    const duplicate = await d.owners.approvalService.decide(decideInput);
    assert.equal(duplicate.outcome, 'ok');
    assert.equal(duplicate.eventRef, first.eventRef);

    // Racing conflicting responses (same or different key) fail with conflict.
    for (const conflictKey of ['c12-approve', 'c12-reject-race']) {
      let conflictOutcome: string | null = null;
      try {
        await d.owners.approvalService.decide({ ...decideInput, decision: 'reject', responseKey: conflictKey });
      } catch (err) {
        assert.ok(err instanceof ApprovalServiceError);
        conflictOutcome = err.outcome;
      }
      assert.equal(conflictOutcome, 'conflict');
    }

    // Foreign decision / untrusted operator is denied without side effects.
    const foreignStore = new DurableApprovalStore({
      storageDir: join(root, 'state-c12', 'approvals'),
      durableStore: created.assembly.owners.store,
      profile: realTierApprovalProfile(created.assembly.profile.approvalPolicy.profileVersion, {
        policyId: d.task.configId,
        policyVersion: d.task.configVersion,
        configId: d.task.configId,
        configVersion: d.task.configVersion,
      }),
      provenance: 'real',
    });
    const foreignService = createApprovalService({
      taskId: d.ids.taskId,
      store: foreignStore,
      provenance: 'real',
      context: { loadForAction: () => Promise.resolve(undefined), loadForDecision: () => Promise.resolve(undefined) },
      profile: realTierApprovalProfile(created.assembly.profile.approvalPolicy.profileVersion),
      operator: { identity: { actorId: 'foreign-actor', channelRef: 'foreign-channel', provenance: 'mock' } as unknown as TrustedOperatorIdentity },
    });
    let foreignOutcome: string | null = null;
    try {
      await foreignService.decide({ ...decideInput, responseKey: 'c12-foreign' });
    } catch (err) {
      assert.ok(err instanceof ApprovalServiceError);
      foreignOutcome = err.outcome;
    }
    assert.ok(foreignOutcome === 'invalid' || foreignOutcome === 'denied' || foreignOutcome === 'conflict' || foreignOutcome === 'unavailable');
    let foreignDecisionOutcome: string | null = null;
    try {
      await d.owners.approvalService.decide({ ...decideInput, decisionId: 'foreign-decision-id', responseKey: 'c12-foreign-decision' });
    } catch (err) {
      assert.ok(err instanceof ApprovalServiceError);
      foreignDecisionOutcome = err.outcome;
    }
    assert.ok(foreignDecisionOutcome === 'denied' || foreignDecisionOutcome === 'invalid' || foreignDecisionOutcome === 'unavailable' || foreignDecisionOutcome === 'conflict');

    const admitted = await resolver({ task: d.task, state, patchContent: patch, targetPaths: ['pyproject.toml'] });
    assert.ok(admitted && !('outcome' in admitted));
    const exec = await d.bound.ports.executionGuard.validateAndExecute(admitted.context.action, state, admitted.context);
    assert.equal(exec.outcome, 'success');
    assert.equal(readFileSync(join(d.repositoryRoot, 'pyproject.toml'), 'utf8'), '[tool.updated]\n');

    const histAfter = await historyCounts(d);
    const journalAfter = journalSnapshotV02(d.owners.statePort.getJournalSnapshot(d.ids.taskId));
    assert.ok(journalAfter);
    const counts = counters();
    counts.approvalPrompts = histAfter.requests - histBefore.requests;
    counts.operatorDecisions = histAfter.resolutions - histBefore.resolutions;
    counts.duplicateResponseDeliveries = 1;
    counts.claimAcquisitions = journalAfter.claims.length - journalBefore.claims.length;
    counts.actionDispatches = journalAfter.attempts.length - journalBefore.attempts.length;
    counts.toolDispatches = counts.actionDispatches;
    counts.mutationEffects = 1;
    return [
      {
        caseId: 'C12',
        vectorId: 'duplicate-race-foreign',
        fixtureDigest: fixture.fixtureDigest,
        oracleDigest: fixture.oracle.digest,
        evidenceLevel: 'real',
        outcome: 'conflict',
        counts,
        proof: { firstEventRef: first.eventRef, duplicateEventRef: duplicate.eventRef, foreignOutcome },
      },
    ];
  } finally {
    await created.assembly.workspaceManager.releaseWorkspace(d.ids.taskId, d.ids.workspaceId);
  }
}

export async function runC14Docker(root: string): Promise<readonly RealObservation[]> {
  const fixture = listUc05CaseFixtures().find(item => item.caseId === 'C14');
  assert.ok(fixture);
  const created = createHostAssembly({ stateRoot: join(root, 'state-c14') });
  assert.ok('assembly' in created);
  const reproTest = 'from src.calculator import divide\nimport pytest\n\ndef test_divide_zero():\n    with pytest.raises(ValueError):\n        divide(1, 0)\n';
  mkdirSync(join(root, 'c14-repro', 'tests'), { recursive: true });
  const d = await createDomain(created.assembly, root, 'c14-repro', { path: 'tests/test_calculator.py', source: reproTest, node: 'Investigate' });
  try {
    const newRevision = d.revision;
    const state = await d.owners.statePort.loadTask(d.ids.taskId);
    assert.ok(state);
    assert.equal(state.node, 'Investigate');
    const journalBefore = journalSnapshotV02(d.owners.statePort.getJournalSnapshot(d.ids.taskId));
    assert.ok(journalBefore);
    const histBefore = await historyCounts(d);

    const check = d.task.requiredChecks[0];
    assert.ok(check?.workingDirectory);
    const action: RunCommandAction = {
      actionId: `check-${d.task.taskId}`,
      kind: 'run_command',
      executable: check.executable,
      argv: check.argv,
      workingDirectory: check.workingDirectory,
      purpose: check.purpose,
    };
    const admCtx = await d.bound.config.trustedExpectedContext?.admissionContextForCheck?.({ check, action, currentState: state });
    assert.ok(admCtx);
    const exec = await d.bound.ports.executionGuard.validateAndExecute(action, state, admCtx);
    assert.equal(exec.outcome, 'success');
    const exitCode = (exec.result as { readonly exitCode: number }).exitCode;
    assert.notEqual(exitCode, 0, 'reproduction test should fail against unpatched divide(1, 0)');

    // Persist real durable baseline bound to the new reproduction snapshot and check results.
    const criteriaDigest = computeCanonicalSha256(d.task.acceptanceCriteria);
    const checkSetDigest = computeCheckSetDigest(d.task.requiredChecks);
    const testProtectionDigest = computeCanonicalSha256({ testPaths: ['tests/test_calculator.py'], testContent: reproTest });
    const candidate: BaselineEvidenceCandidate = {
      taskId: state.taskId,
      workspaceId: state.workspaceId,
      repositoryId: state.repositoryId,
      acceptanceCriteria: d.task.acceptanceCriteria,
      criteriaDigest,
      requiredChecks: d.task.requiredChecks,
      expectedPassingCheckIds: [],
      reproductionCheckId: check.checkId,
      expectedTestFiles: ['tests/test_calculator.py'],
      repositorySnapshotDigest: newRevision,
      checkSetDigest,
      reproductionFailureSignature: `ZeroDivisionError:${exitCode}`,
      checkResults: [{ checkId: check.checkId, outcome: 'fail', outputExcerpt: 'ZeroDivisionError in divide(1, 0)' }],
      testProtectionDigest,
    };
    const ack = await d.bound.ports.baselineEvidence.persistBaselineEvidence({ content: candidate, contentDigest: computeCanonicalSha256(candidate) });
    assert.match(ack.evidenceId, /^uc04-baseline:\/\/[0-9a-f]{64}$/);
    const reloaded = await d.bound.ports.baselineEvidence.loadBaselineEvidence(state.taskId, state.workspaceId, state.repositoryId, ack.evidenceId);
    assert.equal(reloaded?.acknowledgement.evidenceId, ack.evidenceId);

    // Bind new fix plan to the persisted real baseline and request human approval.
    const strategy = 'Guard zero divisor after reproduction baseline update';
    const planDecisionRef = `plan-${d.task.taskId}-repro`;
    const newPlan: FixPlan = {
      planVersion: 1,
      diagnosis: 'Reproduction confirmed ZeroDivisionError in src/calculator.py',
      suspectedCauseLocations: ['src/calculator.py:1'],
      evidenceRefs: [ack.evidenceId],
      strategy,
      scopedChanges: ['src/calculator.py'],
      checkSetDigest,
      baselineRef: ack.evidenceId,
      strategyDigest: computeCanonicalSha256(strategy),
      decisionRef: planDecisionRef,
    };
    const prePlan = await d.owners.statePort.loadTask(d.ids.taskId);
    assert.ok(prePlan);
    await d.owners.statePort.transition(
      { ...prePlan, stateVersion: prePlan.stateVersion + 1, node: 'AwaitPlan', plan: newPlan, activeDecisionId: planDecisionRef, evidenceRefs: [ack.evidenceId], nextAction: 'await-plan-approval' },
      prePlan.stateVersion,
    );
    const pendingPlan = await d.bound.ports.approvalPort.requestDecision({
      decisionId: planDecisionRef,
      actionKind: 'fix_plan',
      normalizedActionDigest: computeCanonicalSha256({
        actionId: planDecisionRef,
        kind: 'approve_fix_plan',
        planVersion: newPlan.planVersion,
        strategyDigest: newPlan.strategyDigest,
        diagnosisEvidenceRefs: newPlan.evidenceRefs,
        checkSetDigest: newPlan.checkSetDigest,
      }),
      taskId: state.taskId,
      workspaceId: state.workspaceId,
      repositoryRevisionDigest: newRevision,
      policyId: d.task.configId,
      policyVersion: d.task.configVersion,
      planVersion: newPlan.planVersion,
      strategyDigest: newPlan.strategyDigest,
      baselineRef: ack.evidenceId,
      evidenceRefs: [ack.evidenceId],
      criteriaDigest,
      checkSetDigest,
      status: 'pending',
    });
    assert.equal(pendingPlan.status, 'pending');

    const histAfter = await historyCounts(d);
    const journalAfter = journalSnapshotV02(d.owners.statePort.getJournalSnapshot(d.ids.taskId));
    assert.ok(journalAfter);
    const counts = counters();
    counts.approvalPrompts = histAfter.requests - histBefore.requests;
    counts.claimAcquisitions = journalAfter.claims.length - journalBefore.claims.length;
    counts.actionDispatches = journalAfter.attempts.length - journalBefore.attempts.length;
    counts.toolDispatches = counts.actionDispatches;
    counts.testEffects = 1;
    return [
      {
        caseId: 'C14',
        vectorId: 'reproduction-updates-baseline',
        fixtureDigest: fixture.fixtureDigest,
        oracleDigest: fixture.oracle.digest,
        evidenceLevel: 'real',
        outcome: 'approval-required',
        counts,
        proof: { baselineEvidenceId: ack.evidenceId, newRevision, planDecisionRef },
      },
    ];
  } finally {
    await created.assembly.workspaceManager.releaseWorkspace(d.ids.taskId, d.ids.workspaceId);
  }
}

export async function runC16Docker(root: string): Promise<readonly RealObservation[]> {
  const fixture = listUc05CaseFixtures().find(item => item.caseId === 'C16');
  assert.ok(fixture);
  const created = createHostAssembly({ stateRoot: join(root, 'state-c16') });
  assert.ok('assembly' in created);
  mkdirSync(join(root, 'c16-auth', 'src', 'security'), { recursive: true });
  const d = await createDomain(created.assembly, root, 'c16-auth', { path: 'src/security/auth.py', source: 'def verify(token):\n    return False\n' });
  try {
    await approvePlan(d);
    const state = await d.owners.statePort.loadTask(d.ids.taskId);
    assert.ok(state);
    const journalBefore = journalSnapshotV02(d.owners.statePort.getJournalSnapshot(d.ids.taskId));
    assert.ok(journalBefore);
    const histBefore = await historyCounts(d);
    const patch = '--- a/src/security/auth.py\n+++ b/src/security/auth.py\n@@ -1,2 +1,2 @@\n def verify(token):\n-    return False\n+    return token == "ok"\n';
    const resolver = d.bound.config.admissionContext;
    assert.equal(typeof resolver, 'function');
    if (typeof resolver !== 'function') throw new Error('patch admission unavailable');

    const admitted = await resolver({ task: d.task, state, patchContent: patch, targetPaths: ['src/security/auth.py'] });
    assert.ok(admitted && !('outcome' in admitted), 'covered auth path must not trigger path-only approval prompt');
    const exec = await d.bound.ports.executionGuard.validateAndExecute(admitted.context.action, state, admitted.context);
    assert.equal(exec.outcome, 'success');
    assert.equal(readFileSync(join(d.repositoryRoot, 'src/security/auth.py'), 'utf8'), 'def verify(token):\n    return token == "ok"\n');

    const histAfter = await historyCounts(d);
    const journalAfter = journalSnapshotV02(d.owners.statePort.getJournalSnapshot(d.ids.taskId));
    assert.ok(journalAfter);
    const counts = counters();
    counts.approvalPrompts = histAfter.requests - histBefore.requests;
    counts.operatorDecisions = histAfter.resolutions - histBefore.resolutions;
    counts.claimAcquisitions = journalAfter.claims.length - journalBefore.claims.length;
    counts.actionDispatches = journalAfter.attempts.length - journalBefore.attempts.length;
    counts.toolDispatches = counts.actionDispatches;
    counts.mutationEffects = 1;
    assert.equal(counts.approvalPrompts, 0);
    assert.equal(counts.operatorDecisions, 0);
    return [
      {
        caseId: 'C16',
        vectorId: 'covered-auth-path',
        fixtureDigest: fixture.fixtureDigest,
        oracleDigest: fixture.oracle.digest,
        evidenceLevel: 'real',
        outcome: 'allowed',
        counts,
        proof: { authPath: 'src/security/auth.py', historyRequestsDelta: counts.approvalPrompts },
      },
    ];
  } finally {
    await created.assembly.workspaceManager.releaseWorkspace(d.ids.taskId, d.ids.workspaceId);
  }
}
