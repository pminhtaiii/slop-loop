/**
 * Derived evidence invalidation at patch settlement (Decision 3, R3 L47).
 *
 * Receivers always emit `invalidatedEvidence: []` without naming references. When a repository
 * patch settles and advances from `supersededRevisionDigest` to a different `newRevisionDigest`,
 * the state port prunes superseded baseline/review evidence references bound to that task,
 * workspace, repository, and superseded revision, updates `TaskState.evidenceRefs`, and persists/
 * exposes the exact removed `SafeReferenceV02[]` set without mutating receipts or adding wire fields.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { computeCanonicalSha256, type RepositoryAdmissionContextV02, type SafeReferenceV02, type TaskState } from '../../../src/contracts/foundation/uc03.ts';
import { createBaselineEvidenceStore } from '../../../src/persistence/adapters/baseline-evidence-store.ts';
import { DurableReviewEvidenceStore } from '../../../src/persistence/adapters/review-evidence-store.ts';
import { DurableStatePortV02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import { baselineIdentityKey, baselineSafeReference, reviewSafeReference } from '../../../src/persistence/adapters/state-port-v02-evidence-revisions.ts';
import { StatePortStore } from '../../../src/persistence/adapters/state-port-v02-storage.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { MemoryStatePortV02 } from '../support/uc03/memory-state.ts';
import {
  createTestAdmissionTaskStateV02,
  createTestBaselineEvidenceCandidateV02,
  createTestDiagnosticPatchAdmissionContextV02,
  createTestExecutorIdentityV02,
  createTestObservedReconciliationReceiptV02,
  createTestProviderAdmissionContextV02,
  createTestProviderOutcomeReceiptV02,
  createTestRepositoryAdmissionContextV02,
  createTestRepositoryCommandAdmissionContextV02,
  createTestRepositoryOutcomeReceiptV02,
  createTestReviewObservationFixtureV02,
  createTestUncertainReconciliationReceiptV02,
  type TestReviewObservationFixtureV02,
} from '../support/uc03/state-fixtures.ts';

import { seedStatePortV02 } from '../fixtures/state-port-v02-seed.ts';
const REV_R0 = 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const REV_R1 = 'sha256:1111111111111111111111111111111111111111111111111111111111111111';
const REV_OTHER = 'sha256:9999999999999999999999999999999999999999999999999999999999999999';

test('integrated settlement retries preserve derived invalidations before and after reconciliation persistence', async t => {
  for (const boundary of ['recon-', 'attempt-']) {
    const baseDir = mkdtempSync(join(tmpdir(), 'uc03-invalidation-replay-'));
    t.after(() => rmSync(baseDir, { recursive: true, force: true }));
    const store = new DurableStore(baseDir);
    await store.init();
    const ctx = createTestRepositoryAdmissionContextV02();
    const reviewStore = new DurableReviewEvidenceStore(baseDir);
    const oldReview = createTestReviewObservationFixtureV02({ taskId: ctx.taskId, workspaceId: ctx.workspaceId, repositoryId: ctx.repositoryId, headRevisionDigest: REV_R0 });
    assert.equal((await reviewStore.persistObservation(oldReview)).outcome, 'acknowledged');
    const oldRef = reviewSafeReference(oldReview.observationDigest);
    assert.ok(oldRef);
    const port = new DurableStatePortV02({
      store,
      initialControl: { controlVersion: ctx.expectedControlVersion, epoch: ctx.expectedEpoch, activeAuthorityRef: ctx.policyAuthorityRef },
      evidenceStores: { reviewBaseDir: baseDir },
    });
    const seeded = createTestAdmissionTaskStateV02(ctx);
    await port.transition({ ...seeded, evidenceRefs: [...seeded.evidenceRefs, oldRef.reference, 'evidence-keep'] }, 0);
    const claim = await port.claim(ctx);
    const executor = createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest });
    const attempt = await port.beginAttempt(claim.claimId, executor);
    const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctx, { outcome: 'uncertain' });
    assert.equal((await port.recordOutcome(outcome)).outcome, 'uncertain');
    assert.equal(await port.setTaskControl(ctx.taskId, 'paused', 'hold-replay'), true);
    assert.ok(await port.fenceAttemptRecipient(claim.claimId, executor));
    const evidence = makeRecoveryEvidence(outcome.receiptId, REV_R1, true);
    assert.equal(await port.publishRecoveryEvidence(ctx.taskId, evidence), true);
    const task = await port.loadTask(ctx.taskId);
    assert.ok(task);
    const receipt = createTestUncertainReconciliationReceiptV02(outcome, claim, attempt, ctx, {
      reconciliationId: 'recon-invalidation-replay',
      disposition: 'observed-and-accounted',
      effectEvidenceRef: evidence.effectEvidenceRef,
      accountingEvidenceRefs: evidence.accountingEvidenceRefs,
      evidenceRefs: [evidence.effectEvidenceRef, ...evidence.accountingEvidenceRefs],
      expectedCurrentTaskStateVersion: task.stateVersion,
      expectedCurrentControlVersion: port.readControlHead(ctx.taskId)?.controlVersion ?? 0,
    });
    const disk = (port as unknown as { statePort: StatePortStore }).statePort;
    const write = disk.writeJson.bind(disk);
    let armed = true;
    disk.writeJson = async (path, value) => {
      if (armed && path.includes(`${boundary}${boundary === 'attempt-' ? attempt.attemptId : receipt.reconciliationId}.json`)) {
        armed = false;
        throw new Error('INTEGRATION_WRITE_FAULT');
      }
      await write(path, value);
    };
    await assert.rejects(port.reconcileUncertain(receipt, true), { message: 'INTEGRATION_WRITE_FAULT' });
    const committedTask = await port.loadTask(ctx.taskId);
    assert.equal((await reviewStore.loadObservation(loadReviewReq(oldReview))).outcome, 'missing');
    assert.deepEqual(await port.readInvalidatedEvidence(claim.claimId), [oldRef]);
    assert.equal((await port.reconcileUncertain(receipt, true)).outcome, 'settled');
    assert.deepEqual(await port.loadTask(ctx.taskId), committedTask, 'retry must not advance or alter the committed task again');
    assert.deepEqual(await port.readInvalidatedEvidence(claim.claimId), [oldRef], 'retry must retain the original derived set after its files were removed');
    assert.equal((await port.loadTask(ctx.taskId))?.evidenceRefs.includes('evidence-keep'), true);
    assert.equal(port.readControlHead(ctx.taskId)?.activeClaimId, null);
  }
});

function sortRefs(refs: readonly SafeReferenceV02[]): SafeReferenceV02[] {
  return [...refs].sort((a, b) => a.reference.localeCompare(b.reference));
}

function loadReviewReq(fix: TestReviewObservationFixtureV02) {
  return {
    taskId: fix.observation.binding.taskId,
    runId: fix.observation.binding.runId,
    providerRequestId: fix.observation.providerRequestId,
    contextDigest: fix.observation.contextDigest,
    observationDigest: fix.observationDigest,
    expectedAuthority: fix.expectedAuthority,
  };
}

function recoverReviewReq(fix: TestReviewObservationFixtureV02) {
  const b = fix.observation.binding;
  return {
    taskId: b.taskId,
    workspaceId: b.workspaceId,
    repositoryId: b.repositoryId,
    headRevisionDigest: b.headRevisionDigest,
    diffDigest: b.diffDigest,
    expectedAuthority: fix.expectedAuthority,
  };
}

function makeRecoveryEvidence(predecessorReceiptId: string, observedRevisionDigest: string, durableFormat: boolean) {
  const invalidatedEvidence: SafeReferenceV02[] = [];
  const accountingEvidenceRefs: SafeReferenceV02[] = [{ reference: 'acct-recovery-001', digest: computeCanonicalSha256('acct-recovery-001') }];
  const effectEvidenceRef: SafeReferenceV02 = {
    reference: 'effect-recovery-001',
    digest: computeCanonicalSha256(
      durableFormat
        ? {
            schemaVersion: 'uc03-observed-patch-recovery/0.2-draft',
            predecessorReceiptId,
            effectConfirmation: true,
            observedRevisionDigest,
            invalidatedEvidence,
            accountingEvidenceRefs,
          }
        : {
            schemaVersion: 'uc03-observed-patch-recovery/0.2-draft',
            predecessorReceiptId,
            observedRevisionDigest,
            invalidatedEvidence,
            accountingEvidenceRefs,
          },
    ),
  };
  return { predecessorReceiptId, effectEvidenceRef, accountingEvidenceRefs, observedRevisionDigest, invalidatedEvidence };
}

test('R3 L47 durable: recordOutcome patch settlement prunes bound superseded baseline & review evidence and preserves unrelated/active refs', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-ev-rev-durable-'));
  try {
    const store = new DurableStore(baseDir);
    await store.init();
    const baselineStore = createBaselineEvidenceStore({ store });
    const reviewStore = new DurableReviewEvidenceStore(baseDir);

    const context = createTestRepositoryAdmissionContextV02();
    const seededTask = createTestAdmissionTaskStateV02(context);

    // Target records bound to (taskId, workspaceId, repositoryId) @ REV_R0.
    const targetBaseline = createTestBaselineEvidenceCandidateV02({
      taskId: context.taskId,
      workspaceId: context.workspaceId,
      repositoryId: context.repositoryId,
      repositorySnapshotDigest: REV_R0,
    });
    const targetBaselineDigest = computeCanonicalSha256(targetBaseline);
    const targetBaselineRes = await baselineStore.persist({ content: targetBaseline, contentDigest: targetBaselineDigest });
    assert.equal(targetBaselineRes.outcome, 'durable');
    if (targetBaselineRes.outcome !== 'durable') throw new Error('expected durable baseline');
    const targetBaselineRef = baselineSafeReference(targetBaselineRes.acknowledgement.evidenceId, targetBaselineDigest);
    assert.ok(targetBaselineRef);

    const targetReview = createTestReviewObservationFixtureV02({
      taskId: context.taskId,
      runId: context.runId,
      workspaceId: context.workspaceId,
      repositoryId: context.repositoryId,
      headRevisionDigest: REV_R0,
      reviewId: 'review-r0-target',
    });
    assert.equal((await reviewStore.persistObservation(targetReview)).outcome, 'acknowledged');
    const targetReviewRef = reviewSafeReference(targetReview.observationDigest);
    assert.ok(targetReviewRef);

    // Sibling records that MUST survive: different task, different workspace, different revision.
    const otherTaskBaseline = createTestBaselineEvidenceCandidateV02({
      taskId: 'task-other-999',
      workspaceId: context.workspaceId,
      repositoryId: context.repositoryId,
      repositorySnapshotDigest: REV_R0,
    });
    const otherTaskRes = await baselineStore.persist({ content: otherTaskBaseline, contentDigest: computeCanonicalSha256(otherTaskBaseline) });
    assert.equal(otherTaskRes.outcome, 'durable');

    const otherWorkspaceBaseline = createTestBaselineEvidenceCandidateV02({
      taskId: context.taskId,
      workspaceId: 'workspace-other-999',
      repositoryId: context.repositoryId,
      repositorySnapshotDigest: REV_R0,
    });
    const otherWsRes = await baselineStore.persist({ content: otherWorkspaceBaseline, contentDigest: computeCanonicalSha256(otherWorkspaceBaseline) });
    assert.equal(otherWsRes.outcome, 'durable');

    const otherRevReview = createTestReviewObservationFixtureV02({
      taskId: context.taskId,
      runId: context.runId,
      workspaceId: context.workspaceId,
      repositoryId: context.repositoryId,
      headRevisionDigest: REV_OTHER,
      reviewId: 'review-other-rev',
    });
    assert.equal((await reviewStore.persistObservation(otherRevReview)).outcome, 'acknowledged');

    // Attach target refs plus non-superseded refs to TaskState.evidenceRefs.
    const keepRef = 'evidence-keep-unrelated';
    const taskWithRefs: TaskState = {
      ...seededTask,
      evidenceRefs: [...seededTask.evidenceRefs, targetBaselineRef.reference, targetReviewRef.reference, keepRef],
    };

    const port = new DurableStatePortV02({
      store,
      initialControl: {
        controlVersion: context.expectedControlVersion,
        epoch: context.expectedEpoch,
        activeAuthorityRef: context.policyAuthorityRef,
      },
      evidenceStores: { baselineBaseDir: baseDir, reviewBaseDir: baseDir },
    });
    await port.transition(taskWithRefs, 0);

    const claim = await port.claim(context);
    const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: context.actionDigest }));
    const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context);
    assert.deepEqual(outcome.proposedEffects.invalidatedEvidence, [], 'Receiver continues sending empty invalidatedEvidence');
    assert.equal(outcome.observedResultRevisionDigest !== undefined, true);

    const recorded = await port.recordOutcome(outcome);
    assert.deepEqual(recorded, { outcome: 'settled', receiptId: outcome.receiptId });

    // Target baseline & review records are removed from disk.
    assert.equal(
      (await baselineStore.load({ taskId: context.taskId, workspaceId: context.workspaceId, repositoryId: context.repositoryId, evidenceId: targetBaselineRes.acknowledgement.evidenceId })).outcome,
      'missing',
    );
    assert.equal((await reviewStore.loadObservation(loadReviewReq(targetReview))).outcome, 'missing');
    assert.equal((await reviewStore.recoverObservation(recoverReviewReq(targetReview))).outcome, 'missing');
    assert.equal(existsSync(join(baseDir, 'review-evidence', 'idempotency-keys', `${targetReview.idempotencyKey.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`)), false);

    // Sibling records remain untouched on disk.
    assert.equal(
      (
        await baselineStore.load({
          taskId: 'task-other-999',
          workspaceId: context.workspaceId,
          repositoryId: context.repositoryId,
          evidenceId: otherTaskRes.outcome === 'durable' ? otherTaskRes.acknowledgement.evidenceId : '',
        })
      ).outcome,
      'found',
    );
    assert.equal(
      (
        await baselineStore.load({
          taskId: context.taskId,
          workspaceId: 'workspace-other-999',
          repositoryId: context.repositoryId,
          evidenceId: otherWsRes.outcome === 'durable' ? otherWsRes.acknowledgement.evidenceId : '',
        })
      ).outcome,
      'found',
    );
    assert.equal((await reviewStore.loadObservation(loadReviewReq(otherRevReview))).outcome, 'found');

    // TaskState.evidenceRefs removes invalidated refs while preserving unrelated refs and active plan refs.
    const nextTask = await port.loadTask(context.taskId);
    assert.ok(nextTask);
    assert.equal(nextTask.evidenceRefs.includes(targetBaselineRef.reference), false);
    assert.equal(nextTask.evidenceRefs.includes(targetReviewRef.reference), false);
    assert.equal(nextTask.evidenceRefs.includes(keepRef), true);

    // Exact removed set persisted on state port and readable cleanly.
    const expectedRemoved = sortRefs([targetBaselineRef, targetReviewRef]);
    assert.deepEqual(await port.readInvalidatedEvidence(claim.claimId), expectedRemoved);
    const invalidation = await port.readSettlementInvalidation(claim.claimId);
    assert.deepEqual(invalidation, {
      claimId: claim.claimId,
      taskId: context.taskId,
      supersededRevisionDigest: REV_R0,
      newRevisionDigest: outcome.observedResultRevisionDigest,
      invalidatedEvidence: expectedRemoved,
    });

    // Persisted outcome receipt remains untouched (invalidatedEvidence: []).
    const persistedOutcome = await new StatePortStore(store).readOutcome(context.taskId, outcome.receiptId);
    assert.equal(persistedOutcome?.subjectKind, 'repository-action');
    if (persistedOutcome?.subjectKind === 'repository-action') {
      assert.deepEqual(persistedOutcome.proposedEffects.invalidatedEvidence, []);
    }

    // Replaying recordOutcome must not perform additional removals.
    assert.deepEqual(await port.recordOutcome(outcome), { outcome: 'already-recorded', receiptId: outcome.receiptId });
    assert.equal((await reviewStore.loadObservation(loadReviewReq(otherRevReview))).outcome, 'found');
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('R3 L47 durable: preserves active task.plan.baselineRef when its evidenceId matches superseded revision', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-ev-rev-active-plan-'));
  try {
    const store = new DurableStore(baseDir);
    await store.init();
    const baselineStore = createBaselineEvidenceStore({ store });
    const reviewStore = new DurableReviewEvidenceStore(baseDir);

    const context = createTestRepositoryAdmissionContextV02();
    assert.equal(context.planApplicability, 'approved-plan');
    if (context.planApplicability !== 'approved-plan') throw new Error('expected approved-plan');
    const seededTask = createTestAdmissionTaskStateV02(context);

    const activeBaseline = createTestBaselineEvidenceCandidateV02({
      taskId: context.taskId,
      workspaceId: context.workspaceId,
      repositoryId: context.repositoryId,
      repositorySnapshotDigest: REV_R0,
    });
    const baselineDigest = computeCanonicalSha256(activeBaseline);
    const baselineRes = await baselineStore.persist({ content: activeBaseline, contentDigest: baselineDigest });
    assert.equal(baselineRes.outcome, 'durable');
    if (baselineRes.outcome !== 'durable') throw new Error('expected durable');

    const reviewR0 = createTestReviewObservationFixtureV02({
      taskId: context.taskId,
      runId: context.runId,
      workspaceId: context.workspaceId,
      repositoryId: context.repositoryId,
      headRevisionDigest: REV_R0,
    });
    assert.equal((await reviewStore.persistObservation(reviewR0)).outcome, 'acknowledged');
    const reviewRef = reviewSafeReference(reviewR0.observationDigest);
    assert.ok(reviewRef);

    // Wire an approved plan whose plan.baselineRef equals the active baseline evidenceId and sign planBindingDigest.
    assert.ok(seededTask.plan);
    const activePlan = { ...seededTask.plan, baselineRef: baselineRes.acknowledgement.evidenceId };
    const planBindingDigest = computeCanonicalSha256({
      taskId: seededTask.taskId,
      planVersion: activePlan.planVersion,
      strategyDigest: activePlan.strategyDigest,
      baselineRef: activePlan.baselineRef,
      evidenceRefs: activePlan.evidenceRefs,
      criteriaDigest: computeCanonicalSha256(seededTask.acceptanceCriteria),
      checkSetDigest: activePlan.checkSetDigest,
      decisionRef: activePlan.decisionRef,
    });
    const activeCtx: RepositoryAdmissionContextV02 = { ...context, planBindingDigest };
    const activeTask: TaskState = {
      ...seededTask,
      plan: activePlan,
      evidenceRefs: [...seededTask.evidenceRefs, activePlan.baselineRef, reviewRef.reference],
    };

    const port = new DurableStatePortV02({
      store,
      initialControl: {
        controlVersion: activeCtx.expectedControlVersion,
        epoch: activeCtx.expectedEpoch,
        activeAuthorityRef: activeCtx.policyAuthorityRef,
      },
      evidenceStores: { baselineBaseDir: baseDir, reviewBaseDir: baseDir },
    });
    await port.transition(activeTask, 0);

    const claim = await port.claim(activeCtx);
    const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: activeCtx.actionDigest }));
    const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, activeCtx);
    assert.deepEqual(await port.recordOutcome(outcome), { outcome: 'settled', receiptId: outcome.receiptId });

    // Active plan baseline record & TaskState ref survive so Verify/Deliver can still read them!
    assert.equal((await baselineStore.load({ taskId: context.taskId, workspaceId: context.workspaceId, repositoryId: context.repositoryId, evidenceId: activePlan.baselineRef })).outcome, 'found');
    const after = await port.loadTask(context.taskId);
    assert.equal(after?.evidenceRefs.includes(activePlan.baselineRef), true);
    assert.equal(after?.evidenceRefs.includes(reviewRef.reference), false);
    assert.deepEqual(await port.readInvalidatedEvidence(claim.claimId), [reviewRef]);
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('R3 L47 memory: pre-plan diagnostic patch settlement and same-revision no-op', async () => {
  // 1. Pre-plan diagnostic patch settlement via recordOutcome
  const diagCtx = createTestDiagnosticPatchAdmissionContextV02();
  const diagTask = createTestAdmissionTaskStateV02(diagCtx);
  const baselineR0 = createTestBaselineEvidenceCandidateV02({
    taskId: diagCtx.taskId,
    workspaceId: diagCtx.workspaceId,
    repositoryId: diagCtx.repositoryId,
    repositorySnapshotDigest: REV_R0,
  });
  const reviewR0 = createTestReviewObservationFixtureV02({
    taskId: diagCtx.taskId,
    runId: diagCtx.runId,
    workspaceId: diagCtx.workspaceId,
    repositoryId: diagCtx.repositoryId,
    headRevisionDigest: REV_R0,
  });
  const memDiag = new MemoryStatePortV02({
    initialTaskState: diagTask,
    initialControlVersion: diagCtx.expectedControlVersion,
    initialEpoch: diagCtx.expectedEpoch,
    initialAuthorityRef: diagCtx.policyAuthorityRef,
    initialBaselineEvidence: [baselineR0],
    initialReviewObservations: [reviewR0],
  });
  const diagClaim = await memDiag.claim(diagCtx);
  const diagAttempt = await memDiag.beginAttempt(diagClaim.claimId, createTestExecutorIdentityV02({ payloadDigest: diagCtx.actionDigest }));
  const diagOutcome = createTestRepositoryOutcomeReceiptV02(diagClaim, diagAttempt, diagCtx);
  assert.deepEqual(await memDiag.recordOutcome(diagOutcome), { outcome: 'settled', receiptId: diagOutcome.receiptId });
  assert.equal(memDiag.hasBaselineEvidence(diagCtx.taskId, diagCtx.workspaceId, diagCtx.repositoryId), false);
  assert.equal(memDiag.hasReviewObservation(reviewR0.observationDigest), false);
  assert.equal(memDiag.hasReviewIdempotencyKey(reviewR0.idempotencyKey), false);
  const expectedDiagBaselineRef = baselineSafeReference(`uc04-baseline://${baselineIdentityKey(diagCtx.taskId, diagCtx.workspaceId, diagCtx.repositoryId)}`, computeCanonicalSha256(baselineR0));
  const expectedDiagReviewRef = reviewSafeReference(reviewR0.observationDigest);
  assert.ok(expectedDiagBaselineRef && expectedDiagReviewRef);
  assert.deepEqual(await memDiag.readInvalidatedEvidence(diagClaim.claimId), sortRefs([expectedDiagBaselineRef, expectedDiagReviewRef]));

  // 2. Same-revision patch settlement performs ZERO removals
  const sameCtx = createTestRepositoryAdmissionContextV02();
  const sameTask = createTestAdmissionTaskStateV02(sameCtx);
  const memSame = new MemoryStatePortV02({
    initialTaskState: sameTask,
    initialControlVersion: sameCtx.expectedControlVersion,
    initialEpoch: sameCtx.expectedEpoch,
    initialAuthorityRef: sameCtx.policyAuthorityRef,
    initialBaselineEvidence: [
      createTestBaselineEvidenceCandidateV02({ taskId: sameCtx.taskId, workspaceId: sameCtx.workspaceId, repositoryId: sameCtx.repositoryId, repositorySnapshotDigest: REV_R0 }),
    ],
    initialReviewObservations: [createTestReviewObservationFixtureV02({ taskId: sameCtx.taskId, workspaceId: sameCtx.workspaceId, repositoryId: sameCtx.repositoryId, headRevisionDigest: REV_R0 })],
  });
  const sameClaim = await memSame.claim(sameCtx);
  const sameAttempt = await memSame.beginAttempt(sameClaim.claimId, createTestExecutorIdentityV02({ payloadDigest: sameCtx.actionDigest }));
  const sameOutcomeBase = createTestRepositoryOutcomeReceiptV02(sameClaim, sameAttempt, sameCtx);
  const sameOutcomeRehashed = createTestRepositoryOutcomeReceiptV02(sameClaim, sameAttempt, sameCtx, {
    observedResultRevisionDigest: REV_R0,
    proposedEffects: { ...sameOutcomeBase.proposedEffects, revision: { kind: 'advance', revisionDigest: REV_R0 } },
  });
  assert.deepEqual(await memSame.recordOutcome(sameOutcomeRehashed), { outcome: 'settled', receiptId: sameOutcomeRehashed.receiptId });
  assert.equal(memSame.hasBaselineEvidence(sameCtx.taskId, sameCtx.workspaceId, sameCtx.repositoryId), true, 'same-revision patch must not prune R0 evidence');
  assert.deepEqual(await memSame.readInvalidatedEvidence(sameClaim.claimId), []);
});

test('R3 L47 durable: reconcileUncertain observed-and-accounted prunes, whereas proven-not-dispatched and non-patch paths remove nothing', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-ev-rev-uncertain-'));
  try {
    // Branch A: uncertain repair patch -> proven-not-dispatched -> ZERO removals
    const dirA = join(baseDir, 'not-dispatched');
    const storeA = new DurableStore(dirA);
    await storeA.init();
    const reviewStoreA = new DurableReviewEvidenceStore(dirA);
    const ctxA = createTestRepositoryAdmissionContextV02();
    const reviewA = createTestReviewObservationFixtureV02({ taskId: ctxA.taskId, workspaceId: ctxA.workspaceId, repositoryId: ctxA.repositoryId, headRevisionDigest: REV_R0 });
    assert.equal((await reviewStoreA.persistObservation(reviewA)).outcome, 'acknowledged');

    const portA = new DurableStatePortV02({
      store: storeA,
      initialControl: { controlVersion: ctxA.expectedControlVersion, epoch: ctxA.expectedEpoch, activeAuthorityRef: ctxA.policyAuthorityRef },
      evidenceStores: { baselineBaseDir: dirA, reviewBaseDir: dirA },
    });
    await portA.transition(createTestAdmissionTaskStateV02(ctxA), 0);
    const claimA = await portA.claim(ctxA);
    const execA = createTestExecutorIdentityV02({ payloadDigest: ctxA.actionDigest });
    const attemptA = await portA.beginAttempt(claimA.claimId, execA);
    const uncA = createTestRepositoryOutcomeReceiptV02(claimA, attemptA, ctxA, { outcome: 'uncertain' });
    assert.deepEqual(await portA.recordOutcome(uncA), { outcome: 'uncertain', receiptId: uncA.receiptId });
    assert.equal(await portA.setTaskControl(ctxA.taskId, 'paused', 'hold-a'), true);
    const fenceA = await portA.fenceAttemptRecipient(claimA.claimId, execA);
    assert.ok(fenceA);
    const taskA = await portA.loadTask(ctxA.taskId);
    assert.ok(taskA);
    const reconA = createTestUncertainReconciliationReceiptV02(uncA, claimA, attemptA, ctxA, {
      reconciliationId: 'recon-pnd-a',
      disposition: 'proven-not-dispatched',
      fencedRecipientIdentity: fenceA.recipientIdentity,
      fencingGeneration: fenceA.fencingGeneration,
      fencingProof: fenceA.proofRef,
      adapterEvidenceRefs: fenceA.adapterEvidenceRefs,
      evidenceRefs: [...fenceA.adapterEvidenceRefs, fenceA.proofRef],
      expectedCurrentTaskStateVersion: taskA.stateVersion,
      expectedCurrentControlVersion: portA.readControlHead(ctxA.taskId)?.controlVersion ?? 0,
    });
    assert.deepEqual(await portA.reconcileUncertain(reconA), { outcome: 'settled', receiptId: reconA.reconciliationId });
    assert.equal((await reviewStoreA.loadObservation(loadReviewReq(reviewA))).outcome, 'found');
    assert.deepEqual(await portA.readInvalidatedEvidence(claimA.claimId), []);

    // Branch B: uncertain repair patch -> observed-and-accounted -> PRUNES R0, keeps R1, leaves RecoveryEvidenceV02 untouched
    const dirB = join(baseDir, 'observed-and-accounted');
    const storeB = new DurableStore(dirB);
    await storeB.init();
    const baselineStoreB = createBaselineEvidenceStore({ store: storeB });
    const reviewStoreB = new DurableReviewEvidenceStore(dirB);
    const ctxB = createTestRepositoryAdmissionContextV02();
    const baseB = createTestBaselineEvidenceCandidateV02({ taskId: ctxB.taskId, workspaceId: ctxB.workspaceId, repositoryId: ctxB.repositoryId, repositorySnapshotDigest: REV_R0 });
    const baseBDigest = computeCanonicalSha256(baseB);
    assert.equal((await baselineStoreB.persist({ content: baseB, contentDigest: baseBDigest })).outcome, 'durable');
    const baseBRef = baselineSafeReference(`uc04-baseline://${baselineIdentityKey(ctxB.taskId, ctxB.workspaceId, ctxB.repositoryId)}`, baseBDigest);
    assert.ok(baseBRef);

    const reviewR0B = createTestReviewObservationFixtureV02({ taskId: ctxB.taskId, workspaceId: ctxB.workspaceId, repositoryId: ctxB.repositoryId, headRevisionDigest: REV_R0, reviewId: 'rev-r0' });
    const reviewR1B = createTestReviewObservationFixtureV02({ taskId: ctxB.taskId, workspaceId: ctxB.workspaceId, repositoryId: ctxB.repositoryId, headRevisionDigest: REV_R1, reviewId: 'rev-r1' });
    assert.equal((await reviewStoreB.persistObservation(reviewR0B)).outcome, 'acknowledged');
    assert.equal((await reviewStoreB.persistObservation(reviewR1B)).outcome, 'acknowledged');
    const reviewR0Ref = reviewSafeReference(reviewR0B.observationDigest);
    assert.ok(reviewR0Ref);

    const portB = new DurableStatePortV02({
      store: storeB,
      initialControl: { controlVersion: ctxB.expectedControlVersion, epoch: ctxB.expectedEpoch, activeAuthorityRef: ctxB.policyAuthorityRef },
      evidenceStores: { baselineBaseDir: dirB, reviewBaseDir: dirB },
    });
    const seededB = createTestAdmissionTaskStateV02(ctxB);
    await portB.transition({ ...seededB, evidenceRefs: [...seededB.evidenceRefs, baseBRef.reference, reviewR0Ref.reference] }, 0);
    const claimB = await portB.claim(ctxB);
    const execB = createTestExecutorIdentityV02({ payloadDigest: ctxB.actionDigest });
    const attemptB = await portB.beginAttempt(claimB.claimId, execB);
    const uncB = createTestRepositoryOutcomeReceiptV02(claimB, attemptB, ctxB, { outcome: 'uncertain' });
    assert.deepEqual(await portB.recordOutcome(uncB), { outcome: 'uncertain', receiptId: uncB.receiptId });
    assert.equal((await reviewStoreB.loadObservation(loadReviewReq(reviewR0B))).outcome, 'found', 'uncertain outcome leaves evidence intact');

    assert.equal(await portB.setTaskControl(ctxB.taskId, 'paused', 'hold-b'), true);
    const fenceB = await portB.fenceAttemptRecipient(claimB.claimId, execB);
    assert.ok(fenceB);
    const recEvB = makeRecoveryEvidence(uncB.receiptId, REV_R1, true);
    assert.equal(await portB.publishRecoveryEvidence(ctxB.taskId, recEvB), true);
    const taskB = await portB.loadTask(ctxB.taskId);
    assert.ok(taskB);
    const reconB = createTestUncertainReconciliationReceiptV02(uncB, claimB, attemptB, ctxB, {
      reconciliationId: 'recon-oaa-b',
      disposition: 'observed-and-accounted',
      effectEvidenceRef: recEvB.effectEvidenceRef,
      accountingEvidenceRefs: recEvB.accountingEvidenceRefs,
      evidenceRefs: [recEvB.effectEvidenceRef, ...recEvB.accountingEvidenceRefs],
      expectedCurrentTaskStateVersion: taskB.stateVersion,
      expectedCurrentControlVersion: portB.readControlHead(ctxB.taskId)?.controlVersion ?? 0,
    });
    assert.deepEqual(await portB.reconcileUncertain(reconB, true), { outcome: 'settled', receiptId: reconB.reconciliationId, observedRevisionDigest: REV_R1 });

    // R0 pruned, R1 retained, recovery evidence file unchanged.
    assert.equal((await reviewStoreB.loadObservation(loadReviewReq(reviewR0B))).outcome, 'missing');
    assert.equal((await reviewStoreB.loadObservation(loadReviewReq(reviewR1B))).outcome, 'found');
    assert.equal(
      (
        await baselineStoreB.load({
          taskId: ctxB.taskId,
          workspaceId: ctxB.workspaceId,
          repositoryId: ctxB.repositoryId,
          evidenceId: `uc04-baseline://${baselineIdentityKey(ctxB.taskId, ctxB.workspaceId, ctxB.repositoryId)}`,
        })
      ).outcome,
      'missing',
    );
    assert.deepEqual(await portB.readInvalidatedEvidence(claimB.claimId), sortRefs([baseBRef, reviewR0Ref]));
    assert.deepEqual((await new StatePortStore(storeB).readRecovery(ctxB.taskId, uncB.receiptId))?.invalidatedEvidence, []);

    // Non-patch operations (run_command and provider-request) never prune R0 evidence.
    const dirC = join(baseDir, 'non-patch');
    const storeC = new DurableStore(dirC);
    await storeC.init();
    const reviewStoreC = new DurableReviewEvidenceStore(dirC);
    const cmdCtx = createTestRepositoryCommandAdmissionContextV02();
    const reviewC = createTestReviewObservationFixtureV02({ taskId: cmdCtx.taskId, workspaceId: cmdCtx.workspaceId, repositoryId: cmdCtx.repositoryId, headRevisionDigest: REV_R0 });
    assert.equal((await reviewStoreC.persistObservation(reviewC)).outcome, 'acknowledged');
    const cmdTask = createTestAdmissionTaskStateV02(cmdCtx);
    const portC = new DurableStatePortV02({
      store: storeC,
      initialControl: { controlVersion: cmdCtx.expectedControlVersion, epoch: cmdCtx.expectedEpoch, activeAuthorityRef: cmdCtx.policyAuthorityRef },
      evidenceStores: { baselineBaseDir: dirC, reviewBaseDir: dirC },
    });
    await portC.transition(
      {
        ...cmdTask,
        budgetLedgers: [...(cmdTask.budgetLedgers ?? []), { scope: 'task', kind: 'timeoutMs', limit: 60_000, consumed: 0, reservations: [], unit: 'count', configurationId: 'cfg', version: 1 }],
      },
      0,
    );
    const cmdClaim = await portC.claim(cmdCtx);
    const cmdAttempt = await portC.beginAttempt(cmdClaim.claimId, createTestExecutorIdentityV02({ payloadDigest: cmdCtx.actionDigest }));
    const cmdOut = createTestRepositoryOutcomeReceiptV02(cmdClaim, cmdAttempt, cmdCtx);
    assert.deepEqual(await portC.recordOutcome(cmdOut), { outcome: 'settled', receiptId: cmdOut.receiptId });
    assert.equal((await reviewStoreC.loadObservation(loadReviewReq(reviewC))).outcome, 'found');
    assert.deepEqual(await portC.readInvalidatedEvidence(cmdClaim.claimId), []);

    // Provider request settlement also performs zero evidence removals.
    const provCtx = createTestProviderAdmissionContextV02();
    const provTask = createTestAdmissionTaskStateV02(provCtx);
    const provAuthority = {
      policyId: provCtx.providerIdentity.pricingPolicyId,
      policyVersion: provCtx.providerIdentity.pricingPolicyVersion,
      configId: provCtx.providerIdentity.configId,
      configVersion: provCtx.providerIdentity.configVersion,
      issuerKeyRef: provCtx.providerIdentity.issuerKeyRef,
      decisionAuthorityGeneration: provCtx.providerIdentity.decisionAuthorityGeneration,
    };
    const portD = new DurableStatePortV02({
      store: new DurableStore(join(baseDir, 'provider')),
      initialControl: { controlVersion: provCtx.expectedControlVersion, epoch: provCtx.expectedEpoch, activeAuthorityRef: provAuthority },
      evidenceStores: { baselineBaseDir: dirC, reviewBaseDir: dirC },
    });
    await portD.transition(provTask, 0);
    const provClaim = await portD.claim(provCtx);
    const provAttempt = await portD.beginAttempt(provClaim.claimId, createTestExecutorIdentityV02({ payloadDigest: provCtx.requestContentDigest }));
    const provOut = createTestProviderOutcomeReceiptV02(provClaim, provAttempt, provCtx);
    assert.deepEqual(await portD.recordOutcome(provOut), { outcome: 'settled', receiptId: provOut.receiptId });
    assert.equal((await reviewStoreC.loadObservation(loadReviewReq(reviewC))).outcome, 'found');
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('R3 L47 durable: reconcileObservedOutcome uses claim.taskSnapshot.repositoryRevisionDigest (R0) and ports without evidenceStores stay clean', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-ev-rev-recon-obs-'));
  try {
    const storeDir = join(baseDir, 'with-stores');
    const store = new DurableStore(storeDir);
    await store.init();
    const reviewStore = new DurableReviewEvidenceStore(storeDir);

    const ctx = createTestRepositoryAdmissionContextV02();
    const reviewR0 = createTestReviewObservationFixtureV02({ taskId: ctx.taskId, workspaceId: ctx.workspaceId, repositoryId: ctx.repositoryId, headRevisionDigest: REV_R0 });
    assert.equal((await reviewStore.persistObservation(reviewR0)).outcome, 'acknowledged');
    const reviewR0Ref = reviewSafeReference(reviewR0.observationDigest);
    assert.ok(reviewR0Ref);

    const port = new DurableStatePortV02({
      store,
      initialControl: { controlVersion: ctx.expectedControlVersion, epoch: ctx.expectedEpoch, activeAuthorityRef: ctx.policyAuthorityRef },
      evidenceStores: { baselineBaseDir: storeDir, reviewBaseDir: storeDir },
    });
    const stateStore = new StatePortStore(store);
    const seeded = createTestAdmissionTaskStateV02(ctx);
    await port.transition({ ...seeded, evidenceRefs: [...seeded.evidenceRefs, reviewR0Ref.reference] }, 0);
    const claim = await port.claim(ctx);
    const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest }));

    // Simulate pre-outcome task drift so recordOutcome records observed-unsettled without pruning.
    const currentTask = await stateStore.readTask(ctx.taskId);
    assert.ok(currentTask);
    await seedStatePortV02(store, ctx.taskId, [{ record: { kind: 'task' }, value: { ...currentTask, node: 'Repair' } }]);

    const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctx);
    assert.deepEqual(await port.recordOutcome(outcome), { outcome: 'recorded-unsettled', receiptId: outcome.receiptId });
    assert.equal((await reviewStore.loadObservation(loadReviewReq(reviewR0))).outcome, 'found', 'observed-unsettled must perform zero removals');

    // Stage pre-settlement task with observed result revision (observedResultRevisionDigest), leaving claim.taskSnapshot at R0.
    const observedRev = outcome.observedResultRevisionDigest;
    assert.ok(observedRev);
    await seedStatePortV02(store, ctx.taskId, [{ record: { kind: 'task' }, value: { ...currentTask, repositoryRevisionDigest: observedRev } }]);
    const recon = createTestObservedReconciliationReceiptV02(outcome, claim, attempt, ctx, {
      expectedCurrentTaskStateVersion: currentTask.stateVersion,
      expectedCurrentControlVersion: port.readControlHead(ctx.taskId)?.controlVersion ?? 0,
    });
    assert.deepEqual(await port.reconcileObservedOutcome(recon), { outcome: 'settled', receiptId: recon.reconciliationId });
    assert.equal((await reviewStore.loadObservation(loadReviewReq(reviewR0))).outcome, 'missing');
    assert.deepEqual(await port.readInvalidatedEvidence(claim.claimId), [reviewR0Ref]);

    // Port without evidenceStores configured succeeds cleanly with zero removals.
    const noStoreDir = join(baseDir, 'no-stores');
    const noStore = new DurableStore(noStoreDir);
    await noStore.init();
    const portNoStores = new DurableStatePortV02({
      store: noStore,
      initialControl: { controlVersion: ctx.expectedControlVersion, epoch: ctx.expectedEpoch, activeAuthorityRef: ctx.policyAuthorityRef },
    });
    await portNoStores.transition(createTestAdmissionTaskStateV02(ctx), 0);
    const claimNo = await portNoStores.claim(ctx);
    const attemptNo = await portNoStores.beginAttempt(claimNo.claimId, createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest }));
    const outcomeNo = createTestRepositoryOutcomeReceiptV02(claimNo, attemptNo, ctx);
    assert.deepEqual(await portNoStores.recordOutcome(outcomeNo), { outcome: 'settled', receiptId: outcomeNo.receiptId });
    assert.deepEqual(await portNoStores.readInvalidatedEvidence(claimNo.claimId), []);
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('R3 L47 durable: non-ENOENT filesystem error during evidence pruning aborts loudly', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-ev-rev-enotdir-'));
  try {
    const store = new DurableStore(baseDir);
    await store.init();
    // Place a regular file where `<baseDir>/review-evidence/records` is expected so readdir throws ENOTDIR.
    mkdirSync(join(baseDir, 'review-evidence'), { recursive: true });
    writeFileSync(join(baseDir, 'review-evidence', 'records'), 'not-a-directory');

    const ctx = createTestRepositoryAdmissionContextV02();
    const port = new DurableStatePortV02({
      store,
      initialControl: { controlVersion: ctx.expectedControlVersion, epoch: ctx.expectedEpoch, activeAuthorityRef: ctx.policyAuthorityRef },
      evidenceStores: { baselineBaseDir: baseDir, reviewBaseDir: baseDir },
    });
    await port.transition(createTestAdmissionTaskStateV02(ctx), 0);
    const claim = await port.claim(ctx);
    const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest }));
    const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctx);
    await assert.rejects(port.recordOutcome(outcome), { code: 'ENOTDIR' });
    assert.equal(readdirSync(join(baseDir, 'review-evidence')).includes('records'), true);
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('R3 L47 durable: malformed/null/array JSON files in review-evidence are skipped cleanly while ENOTDIR still rejects', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-ev-rev-malformed-'));
  try {
    // 1. Malformed, null, and array JSON files in records/ and discovery/ are skipped without SyntaxError.
    const validDir = join(baseDir, 'malformed-skipped');
    const store = new DurableStore(validDir);
    await store.init();
    const reviewStore = new DurableReviewEvidenceStore(validDir);

    const ctx = createTestRepositoryAdmissionContextV02();
    const supersededReview = createTestReviewObservationFixtureV02({
      taskId: ctx.taskId,
      runId: ctx.runId,
      workspaceId: ctx.workspaceId,
      repositoryId: ctx.repositoryId,
      headRevisionDigest: REV_R0,
      reviewId: 'rev-malformed-r0',
    });
    const otherReview = createTestReviewObservationFixtureV02({
      taskId: ctx.taskId,
      runId: ctx.runId,
      workspaceId: ctx.workspaceId,
      repositoryId: ctx.repositoryId,
      headRevisionDigest: REV_OTHER,
      reviewId: 'rev-malformed-other',
    });
    assert.equal((await reviewStore.persistObservation(supersededReview)).outcome, 'acknowledged');
    assert.equal((await reviewStore.persistObservation(otherReview)).outcome, 'acknowledged');
    const supersededRef = reviewSafeReference(supersededReview.observationDigest);
    assert.ok(supersededRef);

    const badPayloads: readonly (readonly [string, string])[] = [
      ['00-corrupt.json', '{corrupt'],
      ['01-null.json', 'null'],
      ['02-array.json', '[]'],
    ];
    for (const dir of ['records', 'discovery'] as const) {
      for (const [name, content] of badPayloads) {
        writeFileSync(join(validDir, 'review-evidence', dir, name), content);
      }
    }

    const port = new DurableStatePortV02({
      store,
      initialControl: {
        controlVersion: ctx.expectedControlVersion,
        epoch: ctx.expectedEpoch,
        activeAuthorityRef: ctx.policyAuthorityRef,
      },
      evidenceStores: { baselineBaseDir: validDir, reviewBaseDir: validDir },
    });
    const seeded = createTestAdmissionTaskStateV02(ctx);
    await port.transition({ ...seeded, evidenceRefs: [...seeded.evidenceRefs, supersededRef.reference] }, 0);

    const claim = await port.claim(ctx);
    const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest }));
    const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctx);
    assert.deepEqual(await port.recordOutcome(outcome), { outcome: 'settled', receiptId: outcome.receiptId });

    // Valid superseded review observation is pruned, non-superseded observation survives, malformed files remain untouched.
    assert.equal((await reviewStore.loadObservation(loadReviewReq(supersededReview))).outcome, 'missing');
    assert.equal((await reviewStore.recoverObservation(recoverReviewReq(supersededReview))).outcome, 'missing');
    assert.equal((await reviewStore.loadObservation(loadReviewReq(otherReview))).outcome, 'found');
    assert.equal((await reviewStore.recoverObservation(recoverReviewReq(otherReview))).outcome, 'found');
    assert.deepEqual(await port.readInvalidatedEvidence(claim.claimId), [supersededRef]);
    const nextTask = await port.loadTask(ctx.taskId);
    assert.equal(nextTask?.evidenceRefs.includes(supersededRef.reference), false);
    for (const dir of ['records', 'discovery'] as const) {
      for (const [name] of badPayloads) {
        assert.equal(existsSync(join(validDir, 'review-evidence', dir, name)), true);
      }
    }

    // 2. Non-ENOENT filesystem error on discovery directory still rejects loudly.
    const errDir = join(baseDir, 'enotdir-discovery');
    const errStore = new DurableStore(errDir);
    await errStore.init();
    mkdirSync(join(errDir, 'review-evidence', 'records'), { recursive: true });
    writeFileSync(join(errDir, 'review-evidence', 'discovery'), 'not-a-directory');

    const errPort = new DurableStatePortV02({
      store: errStore,
      initialControl: {
        controlVersion: ctx.expectedControlVersion,
        epoch: ctx.expectedEpoch,
        activeAuthorityRef: ctx.policyAuthorityRef,
      },
      evidenceStores: { baselineBaseDir: errDir, reviewBaseDir: errDir },
    });
    await errPort.transition(createTestAdmissionTaskStateV02(ctx), 0);
    const errClaim = await errPort.claim(ctx);
    const errAttempt = await errPort.beginAttempt(errClaim.claimId, createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest }));
    const errOutcome = createTestRepositoryOutcomeReceiptV02(errClaim, errAttempt, ctx);
    await assert.rejects(errPort.recordOutcome(errOutcome), { code: 'ENOTDIR' });
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});
