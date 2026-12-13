/**
 * Regression suite for P-001 + S-001 (INV-INTENT, INV-REPLAY-SAFETY, RECOVERY-COMPAT):
 * durable patch-invalidation intent persisted before deletion and replayed across faults.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import { computeCanonicalSha256, type SafeReferenceV02, type TaskState } from '../../../src/contracts/foundation/uc03.ts';
import { createBaselineEvidenceStore } from '../../../src/persistence/adapters/baseline-evidence-store.ts';
import { DurableReviewEvidenceStore } from '../../../src/persistence/adapters/review-evidence-store.ts';
import { DurableStatePortV02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import { baselineIdentityKey, baselineSafeReference, reviewCandidateKey, reviewSafeReference } from '../../../src/persistence/adapters/state-port-v02-evidence-revisions.ts';
import { StatePortStore } from '../../../src/persistence/adapters/state-port-v02-storage.ts';
import type { ControlRecordV02, RecoveryEvidenceV02 } from '../../../src/persistence/adapters/state-port-v02-types.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { seedStatePortV02 } from '../fixtures/state-port-v02-seed.ts';
import { MemoryStatePortV02 } from '../support/uc03/memory-state.ts';
import {
  createTestAdmissionTaskStateV02,
  createTestBaselineEvidenceCandidateV02,
  createTestDiagnosticPatchAdmissionContextV02,
  createTestExecutorIdentityV02,
  createTestObservedReconciliationReceiptV02,
  createTestRepositoryAdmissionContextV02,
  createTestRepositoryOutcomeReceiptV02,
  createTestReviewObservationFixtureV02,
  createTestUncertainReconciliationReceiptV02,
  type TestReviewObservationFixtureV02,
} from '../support/uc03/state-fixtures.ts';

const REV_R0 = 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const REV_R1 = 'sha256:1111111111111111111111111111111111111111111111111111111111111111';
const REV_OTHER = 'sha256:9999999999999999999999999999999999999999999999999999999999999999';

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

function makeRecoveryEvidence(predecessorReceiptId: string, observedRevisionDigest: string): RecoveryEvidenceV02 {
  const invalidatedEvidence: SafeReferenceV02[] = [];
  const accountingEvidenceRefs: SafeReferenceV02[] = [{ reference: 'acct-intent-001', digest: computeCanonicalSha256('acct-intent-001') }];
  const effectEvidenceRef: SafeReferenceV02 = {
    reference: 'effect-intent-001',
    digest: computeCanonicalSha256({
      schemaVersion: 'uc03-observed-patch-recovery/0.2-draft',
      predecessorReceiptId,
      effectConfirmation: true,
      observedRevisionDigest,
      invalidatedEvidence,
      accountingEvidenceRefs,
    }),
  };
  return { predecessorReceiptId, effectEvidenceRef, accountingEvidenceRefs, observedRevisionDigest, invalidatedEvidence };
}

class FaultableStatePortStore extends StatePortStore {
  failWriteJsonPrefix?: string | undefined;
  failWriteTask = false;
  failWriteOutcome = false;
  writes = 0;

  override async writeJson(path: string, value: unknown): Promise<void> {
    const name = basename(path);
    if (this.failWriteOutcome && name.startsWith('outcome-')) {
      this.failWriteOutcome = false;
      throw new Error('INJECTED_WRITE_OUTCOME_FAULT');
    }
    if (this.failWriteJsonPrefix && name.startsWith(this.failWriteJsonPrefix)) {
      this.failWriteJsonPrefix = undefined;
      throw new Error(`INJECTED_WRITE_JSON_${name}`);
    }
    this.writes += 1;
    await super.writeJson(path, value);
  }

  override async writeTask(taskId: string, task: TaskState): Promise<void> {
    if (this.failWriteTask) {
      this.failWriteTask = false;
      throw new Error('INJECTED_WRITE_TASK_FAULT');
    }
    this.writes += 1;
    await super.writeTask(taskId, task);
  }

  override async writeControl(taskId: string, control: ControlRecordV02): Promise<void> {
    this.writes += 1;
    await super.writeControl(taskId, control);
  }
}

async function seedPatchWithEvidence(baseDir: string, options: { diagnostic?: boolean; withActivePlanBaseline?: boolean } = {}) {
  const store = new DurableStore(baseDir);
  await store.init();
  const baselineStore = createBaselineEvidenceStore({ store });
  const reviewStore = new DurableReviewEvidenceStore(baseDir);
  const ctx = options.diagnostic ? createTestDiagnosticPatchAdmissionContextV02() : createTestRepositoryAdmissionContextV02();
  const seeded = createTestAdmissionTaskStateV02(ctx);

  const oldBaseline = createTestBaselineEvidenceCandidateV02({
    taskId: ctx.taskId,
    workspaceId: ctx.workspaceId,
    repositoryId: ctx.repositoryId,
    repositorySnapshotDigest: REV_R0,
  });
  const baseDigest = computeCanonicalSha256(oldBaseline);
  const baseRes = await baselineStore.persist({ content: oldBaseline, contentDigest: baseDigest });
  assert.equal(baseRes.outcome, 'durable');
  if (baseRes.outcome !== 'durable') throw new Error('expected durable baseline');
  const baseRef = baselineSafeReference(baseRes.acknowledgement.evidenceId, baseDigest);
  assert.ok(baseRef);

  const oldReview = createTestReviewObservationFixtureV02({
    taskId: ctx.taskId,
    runId: ctx.runId,
    workspaceId: ctx.workspaceId,
    repositoryId: ctx.repositoryId,
    headRevisionDigest: REV_R0,
    reviewId: 'review-r0-superseded',
  });
  assert.equal((await reviewStore.persistObservation(oldReview)).outcome, 'acknowledged');
  const revRef = reviewSafeReference(oldReview.observationDigest);
  assert.ok(revRef);

  const keepReview = createTestReviewObservationFixtureV02({
    taskId: ctx.taskId,
    runId: ctx.runId,
    workspaceId: ctx.workspaceId,
    repositoryId: ctx.repositoryId,
    headRevisionDigest: REV_OTHER,
    reviewId: 'review-other-keep',
  });
  assert.equal((await reviewStore.persistObservation(keepReview)).outcome, 'acknowledged');

  const keepRef = 'evidence-keep-unrelated';
  const task: TaskState = {
    ...seeded,
    evidenceRefs: [
      ...seeded.evidenceRefs,
      ...(options.withActivePlanBaseline && seeded.plan ? [seeded.plan.baselineRef] : [baseRes.acknowledgement.evidenceId, baseRef.reference]),
      revRef.reference,
      keepRef,
    ],
  };

  const faultStore = new FaultableStatePortStore(store, ctx.taskId);
  const port = new DurableStatePortV02({
    store,
    taskId: ctx.taskId,
    initialControl: {
      controlVersion: ctx.expectedControlVersion,
      epoch: ctx.expectedEpoch,
      activeAuthorityRef: ctx.policyAuthorityRef,
    },
    evidenceStores: { baselineBaseDir: baseDir, reviewBaseDir: baseDir },
  });
  (port as unknown as { statePort: StatePortStore }).statePort = faultStore;
  await port.transition(task, 0);

  return {
    store,
    baselineStore,
    reviewStore,
    ctx,
    port,
    faultStore,
    oldBaselineId: baseRes.acknowledgement.evidenceId,
    baseRef,
    oldReview,
    revRef,
    keepReview,
    keepRef,
  };
}

test('P-001/S-001 INV-INTENT: intent persistence failure deletes zero evidence and retry completes cleanly', async t => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-intent-predelete-'));
  t.after(() => rmSync(baseDir, { recursive: true, force: true }));
  const env = await seedPatchWithEvidence(baseDir);

  const claim = await env.port.claim(env.ctx);
  const attempt = await env.port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: env.ctx.actionDigest }));
  const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, env.ctx);

  env.faultStore.failWriteJsonPrefix = 'invalidation-intent-';
  await assert.rejects(env.port.recordOutcome(outcome), /INJECTED_WRITE_JSON_invalidation-intent-/);

  // Zero deletions before intent was persisted.
  assert.equal((await env.baselineStore.load({ taskId: env.ctx.taskId, workspaceId: env.ctx.workspaceId, repositoryId: env.ctx.repositoryId, evidenceId: env.oldBaselineId })).outcome, 'found');
  assert.equal((await env.reviewStore.loadObservation(loadReviewReq(env.oldReview))).outcome, 'found');
  const taskAfterFail = await env.port.loadTask(env.ctx.taskId);
  assert.equal(taskAfterFail?.evidenceRefs.includes(env.oldBaselineId), true);
  assert.equal(taskAfterFail?.evidenceRefs.includes(env.revRef.reference), true);

  // Retry succeeds and deletes only superseded targets.
  assert.deepEqual(await env.port.recordOutcome(outcome), { outcome: 'settled', receiptId: outcome.receiptId });
  assert.equal((await env.baselineStore.load({ taskId: env.ctx.taskId, workspaceId: env.ctx.workspaceId, repositoryId: env.ctx.repositoryId, evidenceId: env.oldBaselineId })).outcome, 'missing');
  assert.equal((await env.reviewStore.loadObservation(loadReviewReq(env.oldReview))).outcome, 'missing');
  assert.equal((await env.reviewStore.loadObservation(loadReviewReq(env.keepReview))).outcome, 'found');

  const expected = sortRefs([env.baseRef, env.revRef]);
  assert.deepEqual(await env.port.readInvalidatedEvidence(claim.claimId), expected);
  const finalTask = await env.port.loadTask(env.ctx.taskId);
  assert.equal(finalTask?.evidenceRefs.includes(env.oldBaselineId), false);
  assert.equal(finalTask?.evidenceRefs.includes(env.baseRef.reference), false);
  assert.equal(finalTask?.evidenceRefs.includes(env.revRef.reference), false);
  assert.equal(finalTask?.evidenceRefs.includes(env.keepRef), true);
});

test('P-001/S-001 INV-INTENT: writeTask failure right after invalidation commit in recordOutcome preserves exact removed set on retry', async t => {
  for (const diagnostic of [false, true]) {
    const baseDir = mkdtempSync(join(tmpdir(), `uc03-writetask-fault-${diagnostic ? 'diag' : 'rep'}-`));
    t.after(() => rmSync(baseDir, { recursive: true, force: true }));
    const env = await seedPatchWithEvidence(baseDir, { diagnostic });

    const claim = await env.port.claim(env.ctx);
    const attempt = await env.port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: env.ctx.actionDigest }));
    const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, env.ctx);

    env.faultStore.failWriteTask = true;
    await assert.rejects(env.port.recordOutcome(outcome), /INJECTED_WRITE_TASK_FAULT/);

    // Files are already deleted on disk while task still holds old evidenceRefs and outcome does not yet exist.
    assert.equal((await env.baselineStore.load({ taskId: env.ctx.taskId, workspaceId: env.ctx.workspaceId, repositoryId: env.ctx.repositoryId, evidenceId: env.oldBaselineId })).outcome, 'missing');
    assert.equal((await env.reviewStore.loadObservation(loadReviewReq(env.oldReview))).outcome, 'missing');
    assert.equal(await env.faultStore.readOutcome(env.ctx.taskId, outcome.receiptId), null);

    // Retry identical outcome receipt must reuse stored intent/record instead of rescanning empty.
    const recorded = await env.port.recordOutcome(outcome);
    assert.deepEqual(recorded, { outcome: 'settled', receiptId: outcome.receiptId });

    const expected = sortRefs([env.baseRef, env.revRef]);
    assert.deepEqual(await env.port.readInvalidatedEvidence(claim.claimId), expected);
    const invalidation = await env.port.readSettlementInvalidation(claim.claimId);
    assert.deepEqual(invalidation, {
      claimId: claim.claimId,
      taskId: env.ctx.taskId,
      supersededRevisionDigest: REV_R0,
      newRevisionDigest: outcome.observedResultRevisionDigest,
      invalidatedEvidence: expected,
    });

    const finalTask = await env.port.loadTask(env.ctx.taskId);
    assert.ok(finalTask);
    assert.equal(finalTask.stateVersion, attempt.postBeginTaskStateVersion + 1);
    assert.equal(finalTask.evidenceRefs.includes(env.oldBaselineId), false);
    assert.equal(finalTask.evidenceRefs.includes(env.baseRef.reference), false);
    assert.equal(finalTask.evidenceRefs.includes(env.revRef.reference), false);
    assert.equal(finalTask.evidenceRefs.includes(env.keepRef), true);
    assert.equal((await env.reviewStore.loadObservation(loadReviewReq(env.keepReview))).outcome, 'found');

    env.faultStore.writes = 0;
    assert.deepEqual(await env.port.recordOutcome(outcome), { outcome: 'already-recorded', receiptId: outcome.receiptId });
    assert.equal(env.faultStore.writes, 0);
  }
});

test('S-001 INV-INTENT: invalidation- record write failure after deletion recovers original set via recordOutcome, reconcileObservedOutcome, and reconcileUncertain', async t => {
  // 1. Direct recordOutcome failing at invalidation-<claimId>.json after files were deleted
  {
    const baseDir = mkdtempSync(join(tmpdir(), 'uc03-inv-rec-direct-'));
    t.after(() => rmSync(baseDir, { recursive: true, force: true }));
    const env = await seedPatchWithEvidence(baseDir);
    const claim = await env.port.claim(env.ctx);
    const attempt = await env.port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: env.ctx.actionDigest }));
    const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, env.ctx);

    env.faultStore.failWriteJsonPrefix = `invalidation-${claim.claimId}`;
    await assert.rejects(env.port.recordOutcome(outcome), /INJECTED_WRITE_JSON_invalidation-/);
    assert.equal((await env.baselineStore.load({ taskId: env.ctx.taskId, workspaceId: env.ctx.workspaceId, repositoryId: env.ctx.repositoryId, evidenceId: env.oldBaselineId })).outcome, 'missing');
    assert.equal((await env.reviewStore.loadObservation(loadReviewReq(env.oldReview))).outcome, 'missing');
    assert.equal(await env.port.readInvalidatedEvidence(claim.claimId).then(x => x.length), 0);

    assert.deepEqual(await env.port.recordOutcome(outcome), { outcome: 'settled', receiptId: outcome.receiptId });
    const expected = sortRefs([env.baseRef, env.revRef]);
    assert.deepEqual(await env.port.readInvalidatedEvidence(claim.claimId), expected);
    const finalTask = await env.port.loadTask(env.ctx.taskId);
    assert.equal(finalTask?.evidenceRefs.includes(env.oldBaselineId), false);
    assert.equal(finalTask?.evidenceRefs.includes(env.revRef.reference), false);
  }

  // 2. reconcileObservedOutcome failing at invalidation-<claimId>.json (after intent persisted & files deleted)
  {
    const baseDir = mkdtempSync(join(tmpdir(), 'uc03-inv-rec-obs-'));
    t.after(() => rmSync(baseDir, { recursive: true, force: true }));
    const env = await seedPatchWithEvidence(baseDir);
    const claim = await env.port.claim(env.ctx);
    const attempt = await env.port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: env.ctx.actionDigest }));
    const seededBeforeOutcome = await env.port.loadTask(env.ctx.taskId);
    assert.ok(seededBeforeOutcome);
    // Force observed-unsettled via same-version semantic drift before recordOutcome.
    await seedStatePortV02(env.store, env.ctx.taskId, [{ record: { kind: 'task' }, value: { ...seededBeforeOutcome, node: 'Repair' } }]);
    const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, env.ctx);
    assert.equal((await env.port.recordOutcome(outcome)).outcome, 'recorded-unsettled');

    assert.ok(outcome.observedResultRevisionDigest);
    // Align task back to attempt's postBeginTaskStateVersion and observed result revision so reconcileObservedOutcome can settle cleanly.
    const alignedTask: TaskState = { ...seededBeforeOutcome, repositoryRevisionDigest: outcome.observedResultRevisionDigest };
    await seedStatePortV02(env.store, env.ctx.taskId, [{ record: { kind: 'task' }, value: alignedTask }]);
    const ctrl = env.port.readControlHead(env.ctx.taskId);
    assert.ok(ctrl);
    const recon = createTestObservedReconciliationReceiptV02(outcome, claim, attempt, env.ctx, {
      reconciliationId: 'recon-obs-inv-fault',
      expectedCurrentTaskStateVersion: attempt.postBeginTaskStateVersion,
      expectedCurrentControlVersion: ctrl.controlVersion,
    });

    env.faultStore.failWriteJsonPrefix = `invalidation-${claim.claimId}`;
    await assert.rejects(env.port.reconcileObservedOutcome(recon), /INJECTED_WRITE_JSON_invalidation-/);
    assert.equal((await env.reviewStore.loadObservation(loadReviewReq(env.oldReview))).outcome, 'missing');

    assert.deepEqual(await env.port.reconcileObservedOutcome(recon), { outcome: 'settled', receiptId: recon.reconciliationId });
    const expected = sortRefs([env.baseRef, env.revRef]);
    assert.deepEqual(await env.port.readInvalidatedEvidence(claim.claimId), expected);
    const finalTask = await env.port.loadTask(env.ctx.taskId);
    assert.equal(finalTask?.evidenceRefs.includes(env.oldBaselineId), false);
    assert.equal(finalTask?.evidenceRefs.includes(env.revRef.reference), false);
  }

  // 3. reconcileUncertain failing at invalidation-<claimId>.json AND when remaining target still exists under stored intent
  {
    const baseDir = mkdtempSync(join(tmpdir(), 'uc03-inv-rec-unc-'));
    t.after(() => rmSync(baseDir, { recursive: true, force: true }));
    const env = await seedPatchWithEvidence(baseDir);
    const claim = await env.port.claim(env.ctx);
    const executor = createTestExecutorIdentityV02({ payloadDigest: env.ctx.actionDigest });
    const attempt = await env.port.beginAttempt(claim.claimId, executor);
    const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, env.ctx, { outcome: 'uncertain' });
    assert.equal((await env.port.recordOutcome(outcome)).outcome, 'uncertain');
    assert.equal(await env.port.setTaskControl(env.ctx.taskId, 'paused', 'hold-unc-inv'), true);
    assert.ok(await env.port.fenceAttemptRecipient(claim.claimId, executor));
    const evidence = makeRecoveryEvidence(outcome.receiptId, REV_R1);
    assert.equal(await env.port.publishRecoveryEvidence(env.ctx.taskId, evidence), true);
    const preTask = await env.port.loadTask(env.ctx.taskId);
    const preCtrl = env.port.readControlHead(env.ctx.taskId);
    assert.ok(preTask && preCtrl);
    const recon = createTestUncertainReconciliationReceiptV02(outcome, claim, attempt, env.ctx, {
      reconciliationId: 'recon-unc-inv-fault',
      disposition: 'observed-and-accounted',
      effectEvidenceRef: evidence.effectEvidenceRef,
      accountingEvidenceRefs: evidence.accountingEvidenceRefs,
      evidenceRefs: [evidence.effectEvidenceRef, ...evidence.accountingEvidenceRefs],
      expectedCurrentTaskStateVersion: preTask.stateVersion,
      expectedCurrentControlVersion: preCtrl.controlVersion,
    });

    env.faultStore.failWriteJsonPrefix = `invalidation-${claim.claimId}`;
    await assert.rejects(env.port.reconcileUncertain(recon, true), /INJECTED_WRITE_JSON_invalidation-/);
    assert.equal((await env.baselineStore.load({ taskId: env.ctx.taskId, workspaceId: env.ctx.workspaceId, repositoryId: env.ctx.repositoryId, evidenceId: env.oldBaselineId })).outcome, 'missing');
    assert.equal((await env.reviewStore.loadObservation(loadReviewReq(env.oldReview))).outcome, 'missing');

    // Simulate an interrupted deletion where the old review record still remained on disk when replay runs.
    assert.equal((await env.reviewStore.persistObservation(env.oldReview)).outcome, 'acknowledged');
    assert.deepEqual(await env.port.reconcileUncertain(recon, true), {
      outcome: 'settled',
      receiptId: recon.reconciliationId,
      observedRevisionDigest: REV_R1,
    });
    assert.equal((await env.reviewStore.loadObservation(loadReviewReq(env.oldReview))).outcome, 'missing', 'existing-intent replay must finish pending deletions rather than skipping them');
    const expected = sortRefs([env.baseRef, env.revRef]);
    assert.deepEqual(await env.port.readInvalidatedEvidence(claim.claimId), expected);
    const finalTask = await env.port.loadTask(env.ctx.taskId);
    assert.equal(finalTask?.evidenceRefs.includes(env.oldBaselineId), false);
    assert.equal(finalTask?.evidenceRefs.includes(env.revRef.reference), false);
    assert.equal(finalTask?.evidenceRefs.includes(env.keepRef), true);

    env.faultStore.writes = 0;
    assert.deepEqual(await env.port.reconcileUncertain(recon, true), {
      outcome: 'settled',
      receiptId: recon.reconciliationId,
      observedRevisionDigest: REV_R1,
    });
    assert.equal(env.faultStore.writes, 0);
  }
});

test('P-001 INV-INTENT: writeOutcome failure after writeTask committed recovers without false observed-unsettled or duplicate bump', async t => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-write-outcome-after-task-'));
  t.after(() => rmSync(baseDir, { recursive: true, force: true }));
  const env = await seedPatchWithEvidence(baseDir);

  const claim = await env.port.claim(env.ctx);
  const attempt = await env.port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: env.ctx.actionDigest }));
  const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, env.ctx);

  env.faultStore.failWriteOutcome = true;
  await assert.rejects(env.port.recordOutcome(outcome), /INJECTED_WRITE_OUTCOME_FAULT/);

  const taskAfterFail = await env.port.loadTask(env.ctx.taskId);
  assert.ok(taskAfterFail);
  assert.equal(taskAfterFail.stateVersion, attempt.postBeginTaskStateVersion + 1);

  assert.deepEqual(await env.port.recordOutcome(outcome), { outcome: 'settled', receiptId: outcome.receiptId });
  const taskAfterRetry = await env.port.loadTask(env.ctx.taskId);
  assert.ok(taskAfterRetry);
  assert.equal(taskAfterRetry.stateVersion, attempt.postBeginTaskStateVersion + 1, 'retry must not double-bump task stateVersion');
  assert.equal(env.port.readControlHead(env.ctx.taskId)?.activeClaimId, null);

  env.faultStore.writes = 0;
  assert.deepEqual(await env.port.recordOutcome(outcome), { outcome: 'already-recorded', receiptId: outcome.receiptId });
  assert.equal(env.faultStore.writes, 0);
});

test('INV-REPLAY-SAFETY: malformed, forged, cross-claim, path-traversal, and newer-revision intents fail closed with zero deletions', async t => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-intent-forged-'));
  t.after(() => rmSync(baseDir, { recursive: true, force: true }));
  const env = await seedPatchWithEvidence(baseDir);

  // Also seed a newer REV_R1 review observation that must never be touched by a forged intent.
  const newerReview = createTestReviewObservationFixtureV02({
    taskId: env.ctx.taskId,
    runId: env.ctx.runId,
    workspaceId: env.ctx.workspaceId,
    repositoryId: env.ctx.repositoryId,
    headRevisionDigest: REV_R1,
    reviewId: 'review-newer-r1',
  });
  assert.equal((await env.reviewStore.persistObservation(newerReview)).outcome, 'acknowledged');

  const claim = await env.port.claim(env.ctx);
  const attempt = await env.port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: env.ctx.actionDigest }));
  const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, env.ctx);

  const intentPath = env.faultStore.statePath(env.ctx.taskId, `invalidation-intent-${claim.claimId}.json`);
  const badPayloads: Record<string, unknown>[] = [
    {
      schemaVersion: 1,
      claimId: 'claim-other-999',
      taskId: env.ctx.taskId,
      workspaceId: env.ctx.workspaceId,
      repositoryId: env.ctx.repositoryId,
      supersededRevisionDigest: REV_R0,
      newRevisionDigest: outcome.observedResultRevisionDigest,
      invalidatedEvidence: [env.revRef],
      rawBaselineIds: [],
      targets: [{ kind: 'review-record', file: `${newerReview.observationDigest.slice('sha256:'.length)}.json` }],
    },
    {
      schemaVersion: 1,
      claimId: claim.claimId,
      taskId: env.ctx.taskId,
      workspaceId: env.ctx.workspaceId,
      repositoryId: env.ctx.repositoryId,
      supersededRevisionDigest: REV_R0,
      newRevisionDigest: outcome.observedResultRevisionDigest,
      invalidatedEvidence: [env.revRef],
      rawBaselineIds: [],
      targets: [{ kind: 'review-record', file: '../review-other.json' }],
    },
    {
      schemaVersion: 1,
      claimId: claim.claimId,
      taskId: env.ctx.taskId,
      workspaceId: env.ctx.workspaceId,
      repositoryId: env.ctx.repositoryId,
      supersededRevisionDigest: REV_OTHER,
      newRevisionDigest: outcome.observedResultRevisionDigest,
      invalidatedEvidence: [],
      rawBaselineIds: [],
      targets: [],
    },
    {
      schemaVersion: 1,
      claimId: claim.claimId,
      taskId: env.ctx.taskId,
      workspaceId: env.ctx.workspaceId,
      repositoryId: env.ctx.repositoryId,
      supersededRevisionDigest: REV_R0,
      newRevisionDigest: outcome.observedResultRevisionDigest,
      invalidatedEvidence: [env.baseRef],
      rawBaselineIds: [env.oldBaselineId],
      targets: [{ kind: 'baseline', key: baselineIdentityKey(env.ctx.taskId, env.ctx.workspaceId, env.ctx.repositoryId), evidenceRef: env.baseRef, rawBaselineId: env.oldBaselineId }],
    },
    {
      schemaVersion: 1,
      claimId: claim.claimId,
      taskId: env.ctx.taskId,
      workspaceId: env.ctx.workspaceId,
      repositoryId: env.ctx.repositoryId,
      supersededRevisionDigest: REV_R0,
      newRevisionDigest: outcome.observedResultRevisionDigest,
      invalidatedEvidence: [env.revRef],
      rawBaselineIds: [],
      targets: [],
    },
  ];

  // Replace on-disk baseline with a newer R1 baseline right before checking targets on the baseline vector.
  const newerBaseline = createTestBaselineEvidenceCandidateV02({
    taskId: env.ctx.taskId,
    workspaceId: env.ctx.workspaceId,
    repositoryId: env.ctx.repositoryId,
    repositorySnapshotDigest: REV_R1,
  });
  const baseKey = baselineIdentityKey(env.ctx.taskId, env.ctx.workspaceId, env.ctx.repositoryId);
  const baseFile = join(baseDir, 'baseline-evidence', baseKey, 'record.json');
  writeFileSync(
    baseFile,
    JSON.stringify({
      evidenceId: env.oldBaselineId,
      contentDigest: computeCanonicalSha256(newerBaseline),
      content: newerBaseline,
    }),
  );

  for (const payload of badPayloads) {
    writeFileSync(intentPath, JSON.stringify(payload, null, 2));
    env.faultStore.writes = 0;
    const res = await env.port.recordOutcome(outcome);
    assert.equal(res.receiptId, '', 'forged/mismatched/stale intent must fail closed neutrally');
    assert.equal(env.faultStore.writes, 0, 'refused intent must perform zero journal writes');
    assert.equal(existsSync(baseFile), true, 'newer baseline file must not be deleted');
    assert.equal((await env.reviewStore.loadObservation(loadReviewReq(newerReview))).outcome, 'found', 'newer R1 review must survive');
    assert.equal((await env.reviewStore.loadObservation(loadReviewReq(env.keepReview))).outcome, 'found', 'unrelated review must survive');
  }
});

test('RECOVERY-COMPAT: MemoryStatePortV02 keeps exact invalidations and preserves plan.baselineRef across settlement replay', async () => {
  const ctx = createTestRepositoryAdmissionContextV02();
  const seeded = createTestAdmissionTaskStateV02(ctx);
  const activeBaseline = createTestBaselineEvidenceCandidateV02({
    taskId: ctx.taskId,
    workspaceId: ctx.workspaceId,
    repositoryId: ctx.repositoryId,
    repositorySnapshotDigest: REV_R0,
  });
  const activeBaselineId = `uc04-baseline://${baselineIdentityKey(ctx.taskId, ctx.workspaceId, ctx.repositoryId)}`;
  assert.ok(seeded.plan);
  const activePlan = { ...seeded.plan, baselineRef: activeBaselineId };
  const planBindingDigest = computeCanonicalSha256({
    taskId: seeded.taskId,
    planVersion: activePlan.planVersion,
    strategyDigest: activePlan.strategyDigest,
    baselineRef: activePlan.baselineRef,
    evidenceRefs: activePlan.evidenceRefs,
    criteriaDigest: computeCanonicalSha256(seeded.acceptanceCriteria),
    checkSetDigest: activePlan.checkSetDigest,
    decisionRef: activePlan.decisionRef,
  });
  const activeCtx = { ...ctx, planBindingDigest } as typeof ctx;
  const revFix = createTestReviewObservationFixtureV02({
    taskId: ctx.taskId,
    runId: ctx.runId,
    workspaceId: ctx.workspaceId,
    repositoryId: ctx.repositoryId,
    headRevisionDigest: REV_R0,
    reviewId: 'mem-rev-r0',
  });
  const mem = new MemoryStatePortV02({
    initialTaskState: { ...seeded, plan: activePlan, evidenceRefs: [...seeded.evidenceRefs, activePlan.baselineRef, 'evidence-keep'] },
    initialControlVersion: activeCtx.expectedControlVersion,
    initialEpoch: activeCtx.expectedEpoch,
    initialAuthorityRef: activeCtx.policyAuthorityRef,
    initialBaselineEvidence: [activeBaseline],
    initialReviewObservations: [revFix],
  });
  const revRef = reviewSafeReference(revFix.observationDigest);
  assert.ok(revRef);

  const claim = await mem.claim(activeCtx);
  const attempt = await mem.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: activeCtx.actionDigest }));
  const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, activeCtx);
  assert.deepEqual(await mem.recordOutcome(outcome), { outcome: 'settled', receiptId: outcome.receiptId });
  assert.deepEqual(await mem.readInvalidatedEvidence(claim.claimId), [revRef]);
  assert.equal(mem.hasBaselineEvidence(ctx.taskId, ctx.workspaceId, ctx.repositoryId), true, 'active plan.baselineRef record must remain');
  const taskAfter = await mem.loadTask(ctx.taskId);
  assert.equal(taskAfter?.evidenceRefs.includes(activePlan.baselineRef), true, 'active plan.baselineRef task reference must remain');
  assert.equal(taskAfter?.evidenceRefs.includes('evidence-keep'), true);
  assert.deepEqual(await mem.recordOutcome(outcome), { outcome: 'already-recorded', receiptId: outcome.receiptId });
});

test('PR348-REVIEW-4780578907: malformed review ack on superseded revision refuses before persisting intent or deleting baseline', async t => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-malformed-review-ack-'));
  t.after(() => rmSync(baseDir, { recursive: true, force: true }));
  const env = await seedPatchWithEvidence(baseDir);
  const reviewFile = join(baseDir, 'review-evidence', 'records', `${env.oldReview.observationDigest.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`);
  writeFileSync(
    reviewFile,
    JSON.stringify({
      recordVersion: 1,
      observation: env.oldReview.observation,
      ack: { observationDigest: 'not-a-sha256-digest' },
    }),
  );

  const claim = await env.port.claim(env.ctx);
  const attempt = await env.port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: env.ctx.actionDigest }));
  const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, env.ctx);

  env.faultStore.writes = 0;
  const res = await env.port.recordOutcome(outcome);
  assert.equal(res.receiptId, '', 'malformed superseded review ack must refuse neutrally before committing');
  assert.equal(env.faultStore.writes, 0, 'refusal must write zero journal/intent files');
  assert.equal(existsSync(env.faultStore.statePath(env.ctx.taskId, `invalidation-intent-${claim.claimId}.json`)), false);
  assert.equal((await env.baselineStore.load({ taskId: env.ctx.taskId, workspaceId: env.ctx.workspaceId, repositoryId: env.ctx.repositoryId, evidenceId: env.oldBaselineId })).outcome, 'found');
});

test('PR348-REVIEW-4780578911: baseline invalidation acquires uc04-baseline lock and refuses deleting concurrent newer baseline', async t => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-baseline-lock-'));
  t.after(() => rmSync(baseDir, { recursive: true, force: true }));
  const lockCalls: string[] = [];
  class LockTrackingStore extends DurableStore {
    override async withLock<T>(resourceId: string, operation: () => Promise<T>): Promise<T> {
      lockCalls.push(resourceId);
      return await super.withLock(resourceId, operation);
    }
  }
  const trackedStore = new LockTrackingStore(baseDir);
  await trackedStore.init();
  const baselineStore = createBaselineEvidenceStore({ store: trackedStore });
  const reviewStore = new DurableReviewEvidenceStore(baseDir);
  const ctx = createTestRepositoryAdmissionContextV02();
  const seeded = createTestAdmissionTaskStateV02(ctx);
  const oldBaseline = createTestBaselineEvidenceCandidateV02({ taskId: ctx.taskId, workspaceId: ctx.workspaceId, repositoryId: ctx.repositoryId, repositorySnapshotDigest: REV_R0 });
  const oldRes = await baselineStore.persist({ content: oldBaseline, contentDigest: computeCanonicalSha256(oldBaseline) });
  assert.equal(oldRes.outcome, 'durable');
  if (oldRes.outcome !== 'durable') throw new Error('expected durable');

  const port = new DurableStatePortV02({
    store: trackedStore,
    initialControl: { controlVersion: ctx.expectedControlVersion, epoch: ctx.expectedEpoch, activeAuthorityRef: ctx.policyAuthorityRef },
    evidenceStores: { baselineBaseDir: baseDir, reviewBaseDir: baseDir },
  });
  await port.transition({ ...seeded, evidenceRefs: [...seeded.evidenceRefs, oldRes.acknowledgement.evidenceId] }, 0);
  const claim = await port.claim(ctx);
  const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest }));
  const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctx);
  void reviewStore;

  const baseKey = baselineIdentityKey(ctx.taskId, ctx.workspaceId, ctx.repositoryId);
  lockCalls.length = 0;
  assert.deepEqual(await port.recordOutcome(outcome), { outcome: 'settled', receiptId: outcome.receiptId });
  assert.equal(lockCalls.includes(`uc04-baseline-${baseKey}`), true, 'baseline invalidation must acquire uc04-baseline-${keyHash} lock');
});

test('PR348-REVIEW-4780578939 & 4780578946: replay succeeds when replacement R1 baseline exists after invalidation record, and malformed retry refuses without throwing', async t => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-replacement-baseline-replay-'));
  t.after(() => rmSync(baseDir, { recursive: true, force: true }));
  const env = await seedPatchWithEvidence(baseDir);

  const claim = await env.port.claim(env.ctx);
  const attempt = await env.port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: env.ctx.actionDigest }));
  const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, env.ctx);

  // Commit invalidation record + task, then fail writeOutcome.
  env.faultStore.failWriteOutcome = true;
  await assert.rejects(env.port.recordOutcome(outcome), /INJECTED_WRITE_OUTCOME_FAULT/);

  // Publish a replacement R1 baseline at the same baseline identity slot before replay.
  const newBaseline = createTestBaselineEvidenceCandidateV02({
    taskId: env.ctx.taskId,
    workspaceId: env.ctx.workspaceId,
    repositoryId: env.ctx.repositoryId,
    repositorySnapshotDigest: REV_R1,
  });
  const newRes = await env.baselineStore.persist({ content: newBaseline, contentDigest: computeCanonicalSha256(newBaseline) });
  assert.equal(newRes.outcome, 'durable');
  if (newRes.outcome !== 'durable') throw new Error('expected durable replacement baseline');

  // 4780578946: Malformed retry omitting proposedEffects must return typed neutral refusal rather than throwing TypeError.
  const malformedRetry = { ...outcome, proposedEffects: undefined } as unknown as typeof outcome;
  assert.equal((await env.port.recordOutcome(malformedRetry)).receiptId, '');

  // Exact replay completes cleanly without deleting the replacement R1 baseline.
  assert.deepEqual(await env.port.recordOutcome(outcome), { outcome: 'settled', receiptId: outcome.receiptId });
  const loadedNew = await env.baselineStore.load({
    taskId: env.ctx.taskId,
    workspaceId: env.ctx.workspaceId,
    repositoryId: env.ctx.repositoryId,
    evidenceId: newRes.acknowledgement.evidenceId,
  });
  assert.equal(loadedNew.outcome, 'found', 'replacement R1 baseline must remain intact');
  assert.equal(loadedNew.outcome === 'found' ? loadedNew.content.repositorySnapshotDigest : '', REV_R1);
  assert.deepEqual(await env.port.readInvalidatedEvidence(claim.claimId), sortRefs([env.baseRef, env.revRef]));
});

test('PR348-REVIEW-4781234389: review discovery verify-and-remove serializes with persistObservation so replacement index is never deleted', async t => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-discovery-lock-race-'));
  t.after(() => rmSync(baseDir, { recursive: true, force: true }));
  const env = await seedPatchWithEvidence(baseDir);

  const replacement = createTestReviewObservationFixtureV02({
    taskId: env.ctx.taskId,
    runId: env.ctx.runId,
    workspaceId: env.ctx.workspaceId,
    repositoryId: env.ctx.repositoryId,
    headRevisionDigest: REV_R0,
    reviewId: 'review-r0-replacement-same-binding',
  });
  assert.notEqual(replacement.idempotencyKey, env.oldReview.idempotencyKey);

  const targetDiscoveryKey = reviewCandidateKey(env.ctx.taskId, env.ctx.workspaceId, env.ctx.repositoryId, REV_R0, replacement.observation.binding.diffDigest);
  let resolveEnteredVerify!: () => void;
  const enteredVerify = new Promise<void>(resolve => {
    resolveEnteredVerify = resolve;
  });
  let resolveReleaseVerify!: () => void;
  const releaseVerify = new Promise<void>(resolve => {
    resolveReleaseVerify = resolve;
  });

  let targetDiscoveryReads = 0;
  const racingStore = new (class extends StatePortStore {
    override async readText(path: string): Promise<string | null> {
      const text = await super.readText(path);
      if (text !== null && path.includes('review-evidence') && path.includes('discovery') && path.endsWith(`${targetDiscoveryKey}.json`)) {
        targetDiscoveryReads += 1;
        if (targetDiscoveryReads === 2) {
          resolveEnteredVerify();
          await releaseVerify;
        }
      }
      return text;
    }
  })(env.store, env.ctx.taskId);

  const racingPort = new DurableStatePortV02({
    store: env.store,
    initialControl: { controlVersion: env.ctx.expectedControlVersion, epoch: env.ctx.expectedEpoch, activeAuthorityRef: env.ctx.policyAuthorityRef },
    evidenceStores: { baselineBaseDir: baseDir, reviewBaseDir: baseDir },
  });
  Object.defineProperty(racingPort, 'statePort', { value: racingStore, configurable: true });

  const claim = await racingPort.claim(env.ctx);
  const attempt = await racingPort.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: env.ctx.actionDigest }));
  const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, env.ctx);

  const recordPromise = racingPort.recordOutcome(outcome);
  await enteredVerify;

  // Concurrent replacement write for the same discovery key while verify-and-remove is paused after its read.
  // Without the shared lock it lands immediately and the resumed remove deletes it.
  const persistPromise = env.reviewStore.persistObservation({
    observation: replacement.observation,
    observationDigest: replacement.observationDigest,
    expectedAuthority: replacement.expectedAuthority,
    idempotencyKey: replacement.idempotencyKey,
  });
  resolveReleaseVerify();

  const [recordResult, persistResult] = await Promise.all([recordPromise, persistPromise]);
  assert.deepEqual(recordResult, { outcome: 'settled', receiptId: outcome.receiptId });
  assert.equal(persistResult.outcome, 'acknowledged');

  const recovered = await env.reviewStore.recoverObservation({
    taskId: env.ctx.taskId,
    workspaceId: env.ctx.workspaceId,
    repositoryId: env.ctx.repositoryId,
    headRevisionDigest: REV_R0,
    diffDigest: replacement.observation.binding.diffDigest,
    expectedAuthority: replacement.expectedAuthority,
  });
  assert.equal(recovered.outcome, 'found', 'replacement discovery index must survive concurrent invalidation');
  if (recovered.outcome === 'found') {
    assert.equal(recovered.ack.observationDigest, replacement.observationDigest);
  }
});
