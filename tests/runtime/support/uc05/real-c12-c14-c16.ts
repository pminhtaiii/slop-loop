/** Real Docker-backed C12, C14 (reproduction baseline), and C16 (covered auth path) runners. */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { journalSnapshotV02 } from '../../../../src/approvals/control-v02.ts';
import { createRealContextProvider } from '../../../../src/approvals/real-context-provider.ts';
import { ApprovalServiceError, createApprovalService } from '../../../../src/approvals/service.ts';
import type { TrustedOperatorIdentity } from '../../../../src/contracts/approvals/contracts.ts';
import { computeCanonicalSha256, computeCheckSetDigest, type FixPlan, type RunCommandAction } from '../../../../src/contracts/foundation/uc03.ts';
import { DurableApprovalStore } from '../../../../src/persistence/adapters/approval-store-adapter.ts';
import { createHostAssembly } from '../../../../src/runtime/real-tier-assembly.ts';
import { realTierApprovalProfile } from '../../../../src/runtime/real-tier-owners.ts';
import { mirrorRealTierWorkspace } from '../../../../src/runtime/real-tier-workspace.ts';
import type { BaselineEvidenceCandidate } from '../../../../src/uc03/investigation-types.ts';
import { advanceInvestigateRevision, approvePlan, counters, createDomain, historyCounts } from './real-domain.ts';
import { listUc05CaseFixtures } from './fixtures.ts';
import type { RealObservation } from './real-results.ts';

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

    // Real concurrent race: two independent real ApprovalService instances sharing the same durable
    // storage directory overlap inside decide() before any decision commits.
    const policyId = { policyId: d.task.configId, policyVersion: d.task.configVersion, configId: d.task.configId, configVersion: d.task.configVersion };
    const peerProfile = realTierApprovalProfile(created.assembly.profile.approvalPolicy.profileVersion, policyId);
    const primaryRaceStore = new DurableApprovalStore({
      storageDir: join(root, 'state-c12', 'approvals'),
      durableStore: created.assembly.owners.store,
      profile: peerProfile,
      provenance: 'real',
    });
    const peerStore = new DurableApprovalStore({
      storageDir: join(root, 'state-c12', 'approvals'),
      durableStore: created.assembly.owners.store,
      profile: peerProfile,
      provenance: 'real',
    });
    const primaryProvider = createRealContextProvider({
      durable: { loadTask: id => d.owners.statePort.loadTask(id) as never },
      approvals: primaryRaceStore,
      source: d.owners.contextSource,
    });
    const peerProvider = createRealContextProvider({
      durable: { loadTask: id => d.owners.statePort.loadTask(id) as never },
      approvals: peerStore,
      source: d.owners.contextSource,
    });
    let overlapped = 0;
    let releaseRace: (() => void) | undefined;
    const raceGate = new Promise<void>(resolve => {
      releaseRace = resolve;
    });
    const synchronizedLoad = (provider: typeof peerProvider, deferOneTick: boolean) => async (id: string) => {
      const ctx = await provider.loadForDecision(id);
      overlapped += 1;
      if (overlapped >= 4) releaseRace?.();
      await raceGate;
      if (deferOneTick) await Promise.resolve();
      return ctx;
    };
    const hostOperator = { identity: { actorId: 'host-operator', channelRef: 'host-console', provenance: 'real' as const } };
    let primaryCalls = 0;
    const primaryRaceService = createApprovalService({
      taskId: d.ids.taskId,
      store: primaryRaceStore,
      provenance: 'real',
      profile: peerProfile,
      context: {
        loadForAction: (id, action) => primaryProvider.loadForAction(id, action),
        loadForDecision: id => {
          primaryCalls += 1;
          return synchronizedLoad(primaryProvider, primaryCalls > 1)(id);
        },
      },
      operator: hostOperator,
    });
    const peerService = createApprovalService({
      taskId: d.ids.taskId,
      store: peerStore,
      provenance: 'real',
      profile: peerProfile,
      context: {
        loadForAction: (id, action) => peerProvider.loadForAction(id, action),
        loadForDecision: synchronizedLoad(peerProvider, true),
      },
      operator: hostOperator,
    });

    // All 4 contenders (approve winner, conflicting reject same key, conflicting reject other key,
    // and identical-key duplicate approve) overlap in-flight inside decide() before any resolves.
    const [firstSettled, sameKeySettled, otherKeySettled, dupSettled] = await Promise.allSettled([
      primaryRaceService.decide(decideInput),
      peerService.decide({ ...decideInput, decision: 'reject', responseKey: 'c12-approve' }),
      peerService.decide({ ...decideInput, decision: 'reject', responseKey: 'c12-reject-race' }),
      primaryRaceService.decide(decideInput),
    ]);
    assert.equal(overlapped, 4, 'all four racing contenders must overlap in-flight inside decide()');

    assert.equal(firstSettled.status, 'fulfilled');
    assert.equal(firstSettled.value.outcome, 'ok');
    const first = firstSettled.value;
    assert.equal(dupSettled.status, 'fulfilled', 'concurrent identical-key duplicate must succeed idempotently');
    assert.equal(dupSettled.value.outcome, 'ok');
    assert.equal(dupSettled.value.eventRef, first.eventRef, 'duplicate delivery must return the exact original eventRef');
    const duplicate = dupSettled.value;

    const conflictOutcomes: string[] = [];
    for (const raced of [sameKeySettled, otherKeySettled]) {
      assert.equal(raced.status, 'rejected', 'concurrent conflicting reject contender must fail with conflict');
      assert.ok(raced.reason instanceof ApprovalServiceError);
      assert.equal(raced.reason.outcome, 'conflict');
      conflictOutcomes.push(raced.reason.outcome);
    }

    // Verify durable history and the primary task service observe the single authoritative winner.
    assert.equal((await d.owners.approvalService.list(d.ids.taskId)).control.mode, 'runnable');
    const raceHistory = peerStore.readHistory(d.ids.taskId);
    assert.equal(raceHistory.safe.outcome, 'ok');
    const resolutionsAfterRace = raceHistory.value?.resolutions.filter(entry => entry.decisionId === pending.decisionId) ?? [];
    assert.equal(resolutionsAfterRace.length, 1);
    assert.equal(resolutionsAfterRace[0]?.decision, 'approved');
    assert.equal(resolutionsAfterRace[0]?.responseKey, 'c12-approve');
    assert.equal(resolutionsAfterRace[0]?.eventId, first.eventRef);

    // Foreign decision / untrusted operator is denied without side effects.
    const foreignStore = new DurableApprovalStore({
      storageDir: join(root, 'state-c12', 'approvals'),
      durableStore: created.assembly.owners.store,
      profile: peerProfile,
      provenance: 'real',
    });
    // Foreign decision / untrusted operator is denied without side effects:
    // 1. Direct durable-store replay from a foreign operator channel hits `denied/foreign-operator`,
    //    and untrusted provenance hits `denied/missing-trusted-operator`.
    const foreignResponse = {
      schemaVersion: 'uc05-approval/0.1-draft',
      decisionId: pending.decisionId,
      responseKey: 'c12-approve',
      expectedRequestVersion: view.presentation.requestVersion,
      operatorChannelRef: 'foreign-channel',
      decision: 'approved',
      safeReasonCode: 'developer-approved',
      decidedAt: '2026-12-07T00:00:00.000Z',
      eventId: computeCanonicalSha256({ type: 'response', taskId: d.ids.taskId, decisionId: pending.decisionId, responseKey: 'c12-approve' }),
    };
    const foreignEvent = {
      schemaVersion: 'uc05-approval/0.1-draft',
      eventId: foreignResponse.eventId,
      taskId: d.ids.taskId,
      runId: d.ids.runId,
      decisionId: pending.decisionId,
      directionId: null,
      claimId: null,
      type: 'human-resolution-recorded',
      outcome: 'ok',
      policyRef: policyId,
      safeReasonCode: 'developer-approved',
      timestamp: '2026-12-07T00:00:00.000Z',
    };
    const foreignReplay = foreignStore.resolvePending({
      expectedControlVersion: view.control.version,
      expectedRequestVersion: view.presentation.requestVersion,
      trustedOperator: { actorId: 'foreign-actor', channelRef: 'foreign-channel', provenance: 'real' },
      trustedResponse: foreignResponse,
      event: foreignEvent,
    });
    assert.equal(foreignReplay.safe.outcome, 'denied');
    assert.equal(foreignReplay.safe.safeReasonCode, 'foreign-operator');
    const mockOperatorReplay = foreignStore.resolvePending({
      expectedControlVersion: view.control.version,
      expectedRequestVersion: view.presentation.requestVersion,
      trustedOperator: { actorId: 'foreign-actor', channelRef: 'foreign-channel', provenance: 'mock' } as unknown as TrustedOperatorIdentity,
      trustedResponse: foreignResponse,
      event: foreignEvent,
    });
    assert.equal(mockOperatorReplay.safe.outcome, 'denied');
    assert.equal(mockOperatorReplay.safe.safeReasonCode, 'invalid-resolution');

    // 2. Service-level foreign operator fails closed when reading committed history from another channel.
    const foreignService = createApprovalService({
      taskId: d.ids.taskId,
      store: foreignStore,
      provenance: 'real',
      context: {
        loadForAction: (id, action) => peerProvider.loadForAction(id, action),
        loadForDecision: id => peerProvider.loadForDecision(id),
      },
      profile: peerProfile,
      operator: { identity: { actorId: 'foreign-actor', channelRef: 'foreign-channel', provenance: 'mock' } as unknown as TrustedOperatorIdentity },
    });
    let foreignOutcome: string | null = null;
    try {
      await foreignService.decide({ ...decideInput, responseKey: 'c12-foreign' });
    } catch (err) {
      assert.ok(err instanceof ApprovalServiceError);
      foreignOutcome = err.outcome;
    }
    assert.equal(foreignOutcome, 'unavailable');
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
        proof: {
          firstEventRef: first.eventRef,
          duplicateEventRef: duplicate.eventRef,
          concurrentRaceOverlapped: overlapped,
          conflictOutcomes,
          foreignStoreOutcome: `${foreignReplay.safe.outcome}/${foreignReplay.safe.safeReasonCode}`,
          mockOperatorOutcome: `${mockOperatorReplay.safe.outcome}/${mockOperatorReplay.safe.safeReasonCode}`,
          foreignOutcome,
          foreignDecisionOutcome,
        },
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
  // Start BEFORE any reproduction test exists so the initial check passes at initialRevision.
  const d = await createDomain(created.assembly, root, 'c14-repro', {
    path: 'src/calculator.py',
    source: 'def divide(a, b):\n    return a / b\n',
    node: 'Investigate',
  });
  try {
    const initialRevision = d.revision;
    const initialState = await d.owners.statePort.loadTask(d.ids.taskId);
    assert.ok(initialState && initialState.node === 'Investigate');
    const check = d.task.requiredChecks[0];
    assert.ok(check?.workingDirectory);

    // 1. Measure initial pre-reproduction baseline in Docker: existing test_divide passes.
    const initialAction: RunCommandAction = {
      actionId: `initial-check-${d.task.taskId}`,
      kind: 'run_command',
      executable: check.executable,
      argv: check.argv,
      workingDirectory: check.workingDirectory,
      purpose: check.purpose,
    };
    const initialAdm = await d.bound.config.trustedExpectedContext?.admissionContextForCheck?.({ check, action: initialAction, currentState: initialState });
    assert.ok(initialAdm);
    const initialExec = await d.bound.ports.executionGuard.validateAndExecute(initialAction, initialState, initialAdm);
    assert.equal(initialExec.outcome, 'success');
    const initialExitCode = (initialExec.result as { readonly exitCode: number }).exitCode;
    assert.equal(initialExitCode, 0, 'initial baseline check must pass before adding the reproduction test');
    const initialBaselineRef = computeCanonicalSha256({
      revision: initialRevision,
      checkId: check.checkId,
      outcome: 'pass',
      exitCode: initialExitCode,
    });

    // 2. Add a permitted, test-preserving reproduction test and mirror the new revision into Docker.
    const existingTest = readFileSync(join(d.repositoryRoot, 'tests/test_calculator.py'), 'utf8');
    const updatedTest = `${existingTest}\nimport pytest\n\ndef test_divide_zero():\n    with pytest.raises(ValueError):\n        divide(1, 0)\n`;
    writeFileSync(join(d.repositoryRoot, 'tests/test_calculator.py'), updatedTest);
    const reproRevision = await d.filesystem.getCurrentRevisionDigest();
    assert.notEqual(reproRevision, initialRevision, 'adding the reproduction test must change the repository revision');
    await mirrorRealTierWorkspace(created.assembly, d.ids, d.filesystem, reproRevision, d.task.limits.maxOutputBytes, d.task.requiredChecks);

    // Advance durable task state to the post-reproduction revision while retaining initialBaselineRef.
    const state = await advanceInvestigateRevision(d, reproRevision, [initialBaselineRef], 'Confirm permitted reproduction test for ZeroDivisionError', 'Confirmed reproduction test revision');
    assert.equal(state.node, 'Investigate');
    assert.equal(state.repositoryRevisionDigest, reproRevision);

    // 3. Observation window: run the reproduction check in Docker and persist the updated durable baseline.
    const journalBefore = journalSnapshotV02(d.owners.statePort.getJournalSnapshot(d.ids.taskId));
    assert.ok(journalBefore);
    const histBefore = await historyCounts(d);

    const action: RunCommandAction = {
      actionId: `repro-check-${d.task.taskId}`,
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

    const criteriaDigest = computeCanonicalSha256(d.task.acceptanceCriteria);
    const checkSetDigest = computeCheckSetDigest(d.task.requiredChecks);
    const testProtectionDigest = computeCanonicalSha256({ testPaths: ['tests/test_calculator.py'], testContent: updatedTest });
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
      repositorySnapshotDigest: reproRevision,
      checkSetDigest,
      reproductionFailureSignature: `ZeroDivisionError:${exitCode}`,
      checkResults: [{ checkId: check.checkId, outcome: 'fail', outputExcerpt: 'ZeroDivisionError in divide(1, 0)' }],
      testProtectionDigest,
    };
    const ack = await d.bound.ports.baselineEvidence.persistBaselineEvidence({ content: candidate, contentDigest: computeCanonicalSha256(candidate) });
    assert.match(ack.evidenceId, /^uc04-baseline:\/\/[0-9a-f]{64}$/);
    assert.notEqual(ack.evidenceId, initialBaselineRef);
    const reloaded = await d.bound.ports.baselineEvidence.loadBaselineEvidence(state.taskId, state.workspaceId, state.repositoryId, ack.evidenceId);
    assert.equal(reloaded?.acknowledgement.evidenceId, ack.evidenceId);
    assert.equal(reloaded?.acknowledgement.repositorySnapshotDigest, reproRevision);
    assert.notEqual(reloaded?.acknowledgement.repositorySnapshotDigest, initialRevision);

    // 4. Bind the new fix plan to the updated baseline and prove stale old-baseline bindings are refused.
    const strategy = 'Guard zero divisor after reproduction baseline update';
    const planDecisionRef = `plan-${d.task.taskId}-repro`;
    const newPlan: FixPlan = {
      planVersion: 1,
      diagnosis: 'Reproduction confirmed ZeroDivisionError in src/calculator.py after updating baseline',
      suspectedCauseLocations: ['src/calculator.py:1'],
      evidenceRefs: [initialBaselineRef, ack.evidenceId],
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
      {
        ...prePlan,
        stateVersion: prePlan.stateVersion + 1,
        node: 'AwaitPlan',
        plan: newPlan,
        activeDecisionId: planDecisionRef,
        evidenceRefs: [initialBaselineRef, ack.evidenceId],
        nextAction: 'await-plan-approval',
      },
      prePlan.stateVersion,
    );
    const freshBinding = {
      decisionId: planDecisionRef,
      actionKind: 'fix_plan' as const,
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
      repositoryRevisionDigest: reproRevision,
      policyId: d.task.configId,
      policyVersion: d.task.configVersion,
      planVersion: newPlan.planVersion,
      strategyDigest: newPlan.strategyDigest,
      baselineRef: ack.evidenceId,
      evidenceRefs: [initialBaselineRef, ack.evidenceId],
      criteriaDigest,
      checkSetDigest,
      status: 'pending' as const,
    };
    // Stale binding referencing the pre-reproduction revision or pre-reproduction baseline must be refused.
    await assert.rejects(() => d.bound.ports.approvalPort.requestDecision({ ...freshBinding, repositoryRevisionDigest: initialRevision }), /PLAN_REGISTRATION_REFUSED/u);
    await assert.rejects(() => d.bound.ports.approvalPort.requestDecision({ ...freshBinding, baselineRef: initialBaselineRef }), /PLAN_REGISTRATION_REFUSED/u);
    assert.deepEqual(await historyCounts(d), histBefore, 'refused stale bindings must not create approval prompts');

    const pendingPlan = await d.bound.ports.approvalPort.requestDecision(freshBinding);
    assert.equal(pendingPlan.status, 'pending');
    assert.equal(pendingPlan.repositoryRevisionDigest, reproRevision);
    assert.equal(pendingPlan.baselineRef, ack.evidenceId);
    const view = await d.owners.approvalService.show(d.ids.taskId, planDecisionRef);
    assert.equal(view.control.mode, 'waiting');
    const resolvedPlan = await d.owners.approvalService.resolve(planDecisionRef);
    assert.equal(resolvedPlan.status, 'pending');
    assert.equal(resolvedPlan.repositoryRevisionDigest, reproRevision);
    assert.equal(resolvedPlan.baselineRef, ack.evidenceId);

    const histAfter = await historyCounts(d);
    const journalAfter = journalSnapshotV02(d.owners.statePort.getJournalSnapshot(d.ids.taskId));
    assert.ok(journalAfter);
    const counts = counters();
    counts.approvalPrompts = histAfter.requests - histBefore.requests;
    counts.operatorDecisions = histAfter.resolutions - histBefore.resolutions;
    counts.claimAcquisitions = journalAfter.claims.length - journalBefore.claims.length;
    counts.actionDispatches = journalAfter.attempts.length - journalBefore.attempts.length;
    counts.toolDispatches = counts.actionDispatches;
    counts.testEffects = 1;
    assert.equal(counts.operatorDecisions, 0, 'baseline update must never auto-approve the plan');
    return [
      {
        caseId: 'C14',
        vectorId: 'reproduction-updates-baseline',
        fixtureDigest: fixture.fixtureDigest,
        oracleDigest: fixture.oracle.digest,
        evidenceLevel: 'real',
        outcome: 'approval-required',
        counts,
        proof: {
          initialRevision,
          initialBaselineRef,
          initialCheckExitCode: initialExitCode,
          reproRevision,
          baselineEvidenceId: ack.evidenceId,
          baselineChanged: ack.evidenceId !== initialBaselineRef && reproRevision !== initialRevision,
          staleOldBaselineRefused: true,
          planDecisionRef,
        },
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
