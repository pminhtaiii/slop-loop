/**
 * Durable UC-03 v0.2 StatePortV02: claim -> attempt -> outcome survives a restart.
 *
 * The in-memory reference port (tests/runtime/support/uc03/memory-state.ts) is the behavioural oracle
 * for these semantics; this file only proves the on-disk adapter produces the same authoritative
 * results when reconstructed from the durable store.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { computeCanonicalSha256, validateOpenOutcomeLookupV02, type OpenOutcomeLookupV02, type RepositoryAdmissionContextV02, type TaskState } from '../../../src/contracts/foundation/uc03.ts';
import { journalSnapshotV02 } from '../../../src/approvals/control-v02.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { DurableStatePortV02, NEUTRAL_CLAIM_RECEIPT_V02, NEUTRAL_OUTCOME_RECORD_RESULT_V02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import { fenceClaimRecipient } from '../../../src/persistence/adapters/state-port-v02-control.ts';
import { readOpenOutcome } from '../../../src/persistence/adapters/state-port-v02-journal.ts';
import { CorruptRecordError, StatePortStore } from '../../../src/persistence/adapters/state-port-v02-storage.ts';
import {
  createTestAdmissionTaskStateV02,
  createTestExecutorIdentityV02,
  createTestObservedReconciliationReceiptV02,
  createTestRepositoryAdmissionContextV02,
  createTestRepositoryCommandAdmissionContextV02,
  createTestRepositoryOutcomeReceiptV02,
  createTestUncertainReconciliationReceiptV02,
} from '../support/uc03/state-fixtures.ts';
import { seedStatePortV02 } from '../fixtures/state-port-v02-seed.ts';
const context: RepositoryAdmissionContextV02 = createTestRepositoryCommandAdmissionContextV02();

// The command admission reserves one timeoutMs resource, so the task must carry that ledger.
function seedTask(): TaskState {
  const task = createTestAdmissionTaskStateV02(context);
  return {
    ...task,
    budgetLedgers: [...(task.budgetLedgers ?? []), { scope: 'task', kind: 'timeoutMs', limit: 60_000, consumed: 0, reservations: [], unit: 'count', configurationId: 'config-v1', version: 1 }],
  };
}

async function openPort(baseDir: string): Promise<DurableStatePortV02> {
  const store = new DurableStore(baseDir);
  await store.init();
  return new DurableStatePortV02({
    store,
    initialControl: {
      controlVersion: context.expectedControlVersion,
      epoch: context.expectedEpoch,
      activeAuthorityRef: context.policyAuthorityRef,
    },
  });
}

test('durable v0.2 state port: claim, attempt and outcome settle across a port restart', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-durable-state-'));
  try {
    const seeded = seedTask();
    await (await openPort(baseDir)).transition(seeded, 0);

    const first = await openPort(baseDir);
    assert.equal(Object.getOwnPropertyDescriptor(first, 'executionGuardApiVersion')?.value, '0.2.0', 'the guard must recognise this port as v0.2');
    assert.equal(first.provenance, 'real');
    const claim = await first.claim(context);
    assert.notDeepEqual(claim, NEUTRAL_CLAIM_RECEIPT_V02, 'a valid admission must open a claim');
    assert.equal(claim.postClaimControlVersion, context.expectedControlVersion + 1);
    assert.equal(claim.claimDigest, computeCanonicalSha256({ ...claim, claimDigest: undefined }));

    // A fresh port over the same store proves the claim and control head are durable.
    const afterRestart = await openPort(baseDir);
    const replayClaim = await afterRestart.claim(context);
    assert.deepEqual(replayClaim, claim, 'an identical admission must replay the open claim, not open a second one');

    const attempt = await afterRestart.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: context.actionDigest }));
    assert.equal(attempt.postBeginControlVersion, claim.postClaimControlVersion + 1);
    assert.equal(attempt.epoch, claim.epoch);
    assert.deepEqual(await afterRestart.claim(context), NEUTRAL_CLAIM_RECEIPT_V02, 'a claim already in flight must not be replayed as open');

    const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context);
    const recorded = await afterRestart.recordOutcome(outcome);
    assert.deepEqual(recorded, { outcome: 'settled', receiptId: outcome.receiptId });
    assert.deepEqual(await afterRestart.recordOutcome(outcome), { outcome: 'already-recorded', receiptId: outcome.receiptId });
    assert.deepEqual(await afterRestart.claim(context), NEUTRAL_CLAIM_RECEIPT_V02, 'a settled admission must not be claimable under its stale control version');
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('durable v0.2 state port: mismatched control expectations fail closed without effect', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-durable-state-deny-'));
  try {
    const seeded = seedTask();
    const port = await openPort(baseDir);
    await port.transition(seeded, 0);

    const stale = await port.claim({ ...context, expectedEpoch: context.expectedEpoch + 1 });
    assert.deepEqual(stale, NEUTRAL_CLAIM_RECEIPT_V02, 'a stale epoch must not open a claim');
    assert.deepEqual(await port.loadTask(context.taskId), seeded, 'a refused claim must leave the task unchanged');

    const claim = await port.claim(context);
    assert.notDeepEqual(claim, NEUTRAL_CLAIM_RECEIPT_V02);
    const badActor = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: computeCanonicalSha256('wrong-payload') }));
    assert.equal(badActor.attemptId, '', 'an executor bound to other content must not begin an attempt');

    const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: context.actionDigest }));
    const denied = await port.recordOutcome({ ...createTestRepositoryOutcomeReceiptV02(claim, attempt, context), receiptId: '' });
    assert.deepEqual(denied, NEUTRAL_OUTCOME_RECORD_RESULT_V02, 'an unaddressable receipt id must be refused');
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('durable v0.2 state port: its journal snapshot validates and tracks the open claim', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-durable-snapshot-'));
  try {
    const seeded = seedTask();
    const port = await openPort(baseDir);
    await port.transition(seeded, 0);

    const idle = journalSnapshotV02(port.getJournalSnapshot(context.taskId));
    assert.ok(idle, 'the durable task must project a valid 17-key v0.2 snapshot');
    assert.equal(idle.controlVersion, context.expectedControlVersion);
    assert.equal(idle.epoch, context.expectedEpoch);
    assert.equal(idle.mode, 'runnable');
    assert.equal(idle.activeClaimId, null);

    const claim = await port.claim(context);
    const claimed = journalSnapshotV02(port.getJournalSnapshot(context.taskId));
    assert.ok(claimed, 'an open claim must still project a valid snapshot');
    assert.equal(claimed.activeClaimId, claim.claimId, 'a reader must see the open claim and refuse reads');
    assert.deepEqual(claimed.claims, [{ claimId: claim.claimId, status: 'claimed', attemptId: null }]);

    assert.equal(port.getJournalSnapshot('not a task id'), null, 'an unsafe id must not be read');
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('durable v0.2 state port: the journal snapshot reports a begun attempt', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-durable-snapshot-attempt-'));
  try {
    const port = await openPort(baseDir);
    await port.transition(seedTask(), 0);
    const claim = await port.claim(context);
    const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: context.actionDigest }));
    assert.notEqual(attempt.attemptId, '', 'the fixture must begin a real attempt');

    const snapshot = journalSnapshotV02(port.getJournalSnapshot(context.taskId));
    assert.ok(snapshot, 'a begun attempt must still project a valid snapshot');
    assert.deepEqual(snapshot.attempts, [{ attemptId: attempt.attemptId, claimId: claim.claimId, status: 'attempting', outcomeReceiptId: null }]);
    assert.deepEqual(snapshot.claims, [{ claimId: claim.claimId, status: 'attempting', attemptId: attempt.attemptId }]);
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('durable v0.2 state port: a persisted fence appears in the journal snapshot and blocks its incarnation', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-durable-snapshot-fence-'));
  try {
    const port = await openPort(baseDir);
    await port.transition(seedTask(), 0);
    const claim = await port.claim(context);
    const recipient = createTestExecutorIdentityV02({ payloadDigest: context.actionDigest });
    assert.equal(await port.setTaskControl(context.taskId, 'paused', 'pause-fence-snapshot-001'), true);

    const fence = await port.fenceClaimRecipient(claim.claimId, recipient);
    assert.ok(fence, 'a paused, unattempted claim must be fenceable');
    assert.ok(fence.fencingGeneration > recipient.fencingGeneration, 'the fence must raise the recipient generation');

    const snapshot = journalSnapshotV02(port.getJournalSnapshot(context.taskId));
    assert.ok(snapshot, 'a fenced task must still project a valid snapshot');
    assert.deepEqual(snapshot.fenceProofs, [
      { claimId: claim.claimId, proofRef: fence.proofRef, fencingGeneration: fence.fencingGeneration, holdRef: fence.holdRef, controlVersion: fence.controlVersion, epoch: fence.epoch },
    ]);
    assert.deepEqual(snapshot.fencedIncarnations, [`${recipient.adapterIdentity}\u0000${recipient.processIncarnation}`]);
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('durable v0.2 state port: fenceAttemptRecipient fences an uncertain attempt and refuses a fenced incarnation', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-durable-fence-attempt-'));
  try {
    const port = await openPort(baseDir);
    await port.transition(seedTask(), 0);
    const claim = await port.claim(context);
    const executor = createTestExecutorIdentityV02({ payloadDigest: context.actionDigest });
    const attempt = await port.beginAttempt(claim.claimId, executor);
    assert.notEqual(attempt.attemptId, '', 'the fixture must begin a real attempt');
    assert.deepEqual(await port.recordOutcome(createTestRepositoryOutcomeReceiptV02(claim, attempt, context, { outcome: 'uncertain' })), {
      outcome: 'uncertain',
      receiptId: 'repo-out-001',
    });
    assert.equal(await port.setTaskControl(context.taskId, 'paused', 'pause-fence-attempt-001'), true);

    assert.equal(await port.fenceClaimRecipient(claim.claimId, executor), null, 'an attempted claim must not be fenced as unattempted');
    const fence = await port.fenceAttemptRecipient(claim.claimId, executor);
    assert.ok(fence, 'an uncertain attempted claim must be fenceable');
    assert.ok(fence.fencingGeneration > executor.fencingGeneration, 'the fence must supersede the dispatched recipient');

    const snapshot = journalSnapshotV02(port.getJournalSnapshot(context.taskId));
    assert.ok(snapshot);
    assert.equal(snapshot.fenceProofs.length, 1, 'the fence must be visible in the snapshot');
    assert.deepEqual(snapshot.fencedIncarnations, [`${executor.adapterIdentity}\u0000${executor.processIncarnation}`], 'the fenced incarnation must be recorded');

    // A second fence for the same adapter/incarnation at a higher generation is still refused.
    const higher = { ...executor, fencingGeneration: fence.fencingGeneration + 1 };
    assert.equal(await port.fenceAttemptRecipient(claim.claimId, higher), null, 'a prior fence raises the generation and refuses a repeated incarnation');

    // The fence is usable: proven-not-dispatched settles the uncertain attempt through it.
    const task = await port.loadTask(context.taskId);
    assert.ok(task);
    const reconciliation = createTestUncertainReconciliationReceiptV02(createTestRepositoryOutcomeReceiptV02(claim, attempt, context, { outcome: 'uncertain' }), claim, attempt, context, {
      disposition: 'proven-not-dispatched',
      fencedRecipientIdentity: fence.recipientIdentity,
      fencingGeneration: fence.fencingGeneration,
      fencingProof: fence.proofRef,
      adapterEvidenceRefs: fence.adapterEvidenceRefs,
      evidenceRefs: [...fence.adapterEvidenceRefs, fence.proofRef],
      expectedCurrentTaskStateVersion: task.stateVersion,
      expectedCurrentControlVersion: snapshot.controlVersion,
    });
    assert.deepEqual(await port.reconcileUncertain(reconciliation), { outcome: 'settled', receiptId: reconciliation.reconciliationId });
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('durable v0.2 state port: a non-ENOENT fence scan failure aborts instead of fencing at generation 1', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-durable-fence-scan-error-'));
  try {
    const port = await openPort(baseDir);
    await port.transition(seedTask(), 0);
    const claim = await port.claim(context);
    const executor = createTestExecutorIdentityV02({ payloadDigest: context.actionDigest });
    assert.equal(await port.setTaskControl(context.taskId, 'paused', 'pause-fence-scan-error-001'), true);

    // A regular file where the scan's state directory is makes readdir fail with ENOTDIR (not ENOENT) on Windows and Linux.
    writeFileSync(join(baseDir, 'claims', context.taskId, 'blocked'), '');
    const blocked = new (class extends StatePortStore {
      override statePath(taskId: string, name: string): string {
        return name === 'x' ? join(this.taskDir(taskId), 'blocked', 'x') : super.statePath(taskId, name);
      }
    })(port.store);

    await assert.rejects(fenceClaimRecipient(blocked, claim.claimId, executor), { code: 'ENOTDIR' }, 'an unreadable state directory must abort the fence, not fence at generation 1');
    assert.ok(await port.fenceClaimRecipient(claim.claimId, executor), 'the aborted fence must leave no persisted proof behind');
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('durable v0.2 state port: caller-supplied trustedTransitions retains subsequent mutations', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-durable-trusted-transitions-'));
  try {
    const store = new DurableStore(baseDir);
    await store.init();
    const trustedTransitions: Record<number, unknown> = {};
    const port = new DurableStatePortV02({
      store,
      initialControl: {
        controlVersion: context.expectedControlVersion,
        epoch: context.expectedEpoch,
        activeAuthorityRef: context.policyAuthorityRef,
      },
      trustedTransitions: trustedTransitions as never,
    });
    const seeded = seedTask();
    await port.transition(seeded, 0);

    // Caller adds a trusted transition for the next state version after port construction.
    const sentinel = { replanReservation: undefined };
    trustedTransitions[seeded.stateVersion + 1] = sentinel;

    const internalTransitions = (port as unknown as { taskOptions: { trustedTransitions: Record<number, unknown> } }).taskOptions.trustedTransitions;
    assert.equal(internalTransitions[seeded.stateVersion + 1], sentinel, 'the port must share the caller-supplied trustedTransitions record rather than shallow-cloning it');
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('durable v0.2 state port: derived patch settlement invalidation persists across port restart and real-tier-owners wires store.baseDir cleanly', async () => {
  const { existsSync } = await import('node:fs');
  const { createRealTierOwners } = await import('../../../src/runtime/real-tier-owners.ts');
  const { DurableReviewEvidenceStore } = await import('../../../src/persistence/adapters/review-evidence-store.ts');
  const { reviewSafeReference } = await import('../../../src/persistence/adapters/state-port-v02-evidence-revisions.ts');
  const { createTestRepositoryAdmissionContextV02, createTestReviewObservationFixtureV02 } = await import('../support/uc03/state-fixtures.ts');

  const stateRoot = mkdtempSync(join(tmpdir(), 'uc03-real-tier-ev-rev-'));
  try {
    // 1. Constructing real-tier-owners touches nothing on disk while wiring evidenceStores cleanly.
    const patchCtx = createTestRepositoryAdmissionContextV02();
    const owners = createRealTierOwners({ stateRoot, revision: patchCtx.canonicalRevision, approvalProfileVersion: '1.0.0' });
    assert.equal(existsSync(join(stateRoot, 'store')), false, 'createRealTierOwners must touch nothing on disk at construction');

    await owners.store.init();
    const reviewStore = new DurableReviewEvidenceStore(owners.store.baseDir);
    const reviewR0 = createTestReviewObservationFixtureV02({
      taskId: patchCtx.taskId,
      runId: patchCtx.runId,
      workspaceId: patchCtx.workspaceId,
      repositoryId: patchCtx.repositoryId,
      headRevisionDigest: patchCtx.canonicalRevision,
    });
    assert.equal((await reviewStore.persistObservation(reviewR0)).outcome, 'acknowledged');
    const reviewRef = reviewSafeReference(reviewR0.observationDigest);
    assert.ok(reviewRef);

    const bound = owners.taskOwners({
      taskId: patchCtx.taskId,
      workspaceId: patchCtx.workspaceId,
      repositoryId: patchCtx.repositoryId,
      authorityRef: patchCtx.policyAuthorityRef,
    });
    const seeded = createTestAdmissionTaskStateV02(patchCtx);
    await bound.statePort.transition({ ...seeded, evidenceRefs: [...seeded.evidenceRefs, reviewRef.reference] }, 0);
    const snap = await bound.statePort.readVerificationAuthoritySnapshot(patchCtx.taskId);
    assert.ok(snap);
    const adjCtx = { ...patchCtx, expectedControlVersion: snap.controlVersion, expectedEpoch: snap.epoch };
    const claim = await bound.statePort.claim(adjCtx);
    const attempt = await bound.statePort.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: adjCtx.actionDigest }));
    const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, adjCtx);
    assert.deepEqual(await bound.statePort.recordOutcome(outcome), { outcome: 'settled', receiptId: outcome.receiptId });

    // Reopen a fresh DurableStatePortV02 over the same store root: invalidation record survives restart.
    const reopened = new DurableStatePortV02({ store: new DurableStore(owners.store.baseDir), taskId: patchCtx.taskId });
    assert.deepEqual(await reopened.readInvalidatedEvidence(claim.claimId), [reviewRef]);
    const record = await reopened.readSettlementInvalidation(claim.claimId);
    assert.equal(record?.supersededRevisionDigest, patchCtx.canonicalRevision);
    assert.equal(record?.newRevisionDigest, outcome.observedResultRevisionDigest);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});

test('durable v0.2 state port: readOpenOutcome recovers uncertain and observed-unsettled lookups lock-free and fails closed once settled', async () => {
  const uncertainDir = mkdtempSync(join(tmpdir(), 'uc03-durable-open-uncertain-'));
  try {
    const port = await openPort(uncertainDir);
    await port.transition(seedTask(), 0);
    const claim = await port.claim(context);
    const executor = createTestExecutorIdentityV02({ payloadDigest: context.actionDigest });
    const attempt = await port.beginAttempt(claim.claimId, executor);

    assert.equal(await port.readOpenOutcome(attempt.attemptId), null, 'attempting without a recorded outcome is not an open outcome');
    assert.equal(await port.readOpenOutcome('missing-attempt'), null, 'missing attemptId returns null');
    assert.equal(await port.readOpenOutcome('../escape'), null, 'unsafe attemptId returns null');
    assert.equal(await port.readOpenOutcome(''), null, 'empty attemptId returns null');

    const uncertainOutcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context, { outcome: 'uncertain' });
    assert.deepEqual(await port.recordOutcome(uncertainOutcome), { outcome: 'uncertain', receiptId: uncertainOutcome.receiptId });

    // Lock-free guarantee: holding the per-task writer lock must not block readOpenOutcome on a fresh port.
    const restarted = await openPort(uncertainDir);
    let releaseLock: () => void = (): void => undefined;
    let resolveLockHeld!: () => void;
    const lockHeld = new Promise<undefined>(resolve => {
      resolveLockHeld = () => resolve(undefined);
    });
    const blocker = new StatePortStore(restarted.store, context.taskId).locked(context.taskId, async () => {
      const released = new Promise<undefined>(resolve => {
        releaseLock = () => resolve(undefined);
      });
      resolveLockHeld();
      await released;
    });
    let lookup: OpenOutcomeLookupV02 | null = null;
    try {
      await Promise.race([lockHeld, blocker]);
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      try {
        lookup = await Promise.race([
          restarted.readOpenOutcome(attempt.attemptId),
          new Promise<never>((_, reject) => {
            timeoutId = setTimeout(() => reject(new Error('readOpenOutcome blocked on writer lock')), 2000);
          }),
        ]);
      } finally {
        clearTimeout(timeoutId);
      }
    } finally {
      releaseLock();
      await blocker;
    }
    assert.ok(lookup, 'fresh port readOpenOutcome must resolve while the writer lock is held');

    assert.equal(lookup.status, 'uncertain');
    assert.deepEqual(lookup.admission, JSON.parse(JSON.stringify(context)));
    assert.deepEqual(lookup.claim, claim);
    assert.deepEqual(lookup.attempt, attempt);
    assert.deepEqual(lookup.outcome, uncertainOutcome);
    const validated = validateOpenOutcomeLookupV02(lookup, { expectedAttemptId: attempt.attemptId, expectedSubjectKind: 'repository-action', expectedRepositoryOperation: 'run-command' });
    assert.equal(validated.ok, true);

    // Once settled, readOpenOutcome returns null.
    assert.equal(await restarted.setTaskControl(context.taskId, 'paused', 'pause-open-lookup-001'), true);
    const fence = await restarted.fenceAttemptRecipient(claim.claimId, executor);
    assert.ok(fence);
    const task = await restarted.loadTask(context.taskId);
    assert.ok(task);
    const snap = journalSnapshotV02(restarted.getJournalSnapshot(context.taskId));
    assert.ok(snap);
    const recon = createTestUncertainReconciliationReceiptV02(uncertainOutcome, claim, attempt, context, {
      disposition: 'proven-not-dispatched',
      fencedRecipientIdentity: fence.recipientIdentity,
      fencingGeneration: fence.fencingGeneration,
      fencingProof: fence.proofRef,
      adapterEvidenceRefs: fence.adapterEvidenceRefs,
      evidenceRefs: [...fence.adapterEvidenceRefs, fence.proofRef],
      expectedCurrentTaskStateVersion: task.stateVersion,
      expectedCurrentControlVersion: snap.controlVersion,
    });
    assert.deepEqual(await restarted.reconcileUncertain(recon), { outcome: 'settled', receiptId: recon.reconciliationId });
    assert.equal(await restarted.readOpenOutcome(attempt.attemptId), null, 'settled uncertain outcome returns null');
  } finally {
    rmSync(uncertainDir, { recursive: true, force: true });
  }

  const unsettledDir = mkdtempSync(join(tmpdir(), 'uc03-durable-open-unsettled-'));
  try {
    const patchCtx = createTestRepositoryAdmissionContextV02();
    const store = new DurableStore(unsettledDir);
    await store.init();
    const port = new DurableStatePortV02({
      store,
      taskId: patchCtx.taskId,
      initialControl: { controlVersion: patchCtx.expectedControlVersion, epoch: patchCtx.expectedEpoch, activeAuthorityRef: patchCtx.policyAuthorityRef },
    });
    const baseTask = createTestAdmissionTaskStateV02(patchCtx);
    await port.transition(baseTask, 0);
    const claim = await port.claim(patchCtx);
    const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: patchCtx.actionDigest }));
    const rawStore = new StatePortStore(store, patchCtx.taskId);
    const postBeginTask = await rawStore.readTask(patchCtx.taskId);
    assert.ok(postBeginTask);
    // Stage a mismatched task node so recordOutcome persists observed-unsettled.
    await seedStatePortV02(store, patchCtx.taskId, [{ record: { kind: 'task' }, value: { ...postBeginTask, node: 'Repair' } }]);
    const observed = createTestRepositoryOutcomeReceiptV02(claim, attempt, patchCtx, {
      outcome: 'observed',
    });
    assert.deepEqual(await port.recordOutcome(observed), { outcome: 'recorded-unsettled', receiptId: observed.receiptId });

    const fresh = new DurableStatePortV02({
      store,
      taskId: patchCtx.taskId,
      initialControl: { controlVersion: patchCtx.expectedControlVersion, epoch: patchCtx.expectedEpoch, activeAuthorityRef: patchCtx.policyAuthorityRef },
    });
    const lookup = await fresh.readOpenOutcome(attempt.attemptId);
    assert.ok(lookup);
    assert.equal(lookup.status, 'observed-unsettled');
    assert.deepEqual(lookup.claim, claim);
    assert.deepEqual(lookup.attempt, attempt);
    assert.deepEqual(lookup.outcome, observed);

    // Restore matching node so observed reconciliation settles.
    assert.ok(observed.observedResultRevisionDigest);
    await seedStatePortV02(store, patchCtx.taskId, [{ record: { kind: 'task' }, value: { ...postBeginTask, node: 'Patch', repositoryRevisionDigest: observed.observedResultRevisionDigest } }]);
    const ctrl = await rawStore.readControl(patchCtx.taskId, fresh.controlSeed);
    const recon = createTestObservedReconciliationReceiptV02(observed, claim, attempt, patchCtx, {
      expectedCurrentTaskStateVersion: postBeginTask.stateVersion,
      expectedCurrentControlVersion: ctrl.controlVersion,
    });
    assert.deepEqual(await fresh.reconcileObservedOutcome(recon), { outcome: 'settled', receiptId: recon.reconciliationId });
    assert.equal(await fresh.readOpenOutcome(attempt.attemptId), null, 'settled observed-unsettled outcome returns null');
  } finally {
    rmSync(unsettledDir, { recursive: true, force: true });
  }
});

test('durable v0.2 state port: readOpenOutcome retries optimistically across torn reads and rejects durable corruption', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-durable-open-retry-'));
  try {
    const port = await openPort(baseDir);
    await port.transition(seedTask(), 0);
    const claim = await port.claim(context);
    const executor = createTestExecutorIdentityV02({ payloadDigest: context.actionDigest });
    const attempt = await port.beginAttempt(claim.claimId, executor);
    const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context, { outcome: 'uncertain' });
    assert.deepEqual(await port.recordOutcome(outcome), { outcome: 'uncertain', receiptId: outcome.receiptId });

    // Inject 'attempting' only at readOpenOutcome's explicit readClaim call (not readAttempt's internal readClaim) while keeping control reads stable.
    let inReadAttempt = 0;
    let attemptReads = 0;
    let explicitClaimReads = 0;
    let mismatchInjected = 0;
    let outcomeReads = 0;
    const tearingStore = new (class extends StatePortStore {
      override async readAttempt(taskId: string, attemptId: string) {
        inReadAttempt += 1;
        attemptReads += 1;
        try {
          return await super.readAttempt(taskId, attemptId);
        } finally {
          inReadAttempt -= 1;
        }
      }
      override async readClaim(taskId: string, claimId: string) {
        const loaded = await super.readClaim(taskId, claimId);
        if (inReadAttempt === 0 && loaded) {
          explicitClaimReads += 1;
          if (attemptReads === 1) {
            mismatchInjected += 1;
            return { ...loaded, status: 'attempting' as const };
          }
        }
        return loaded;
      }
      override async readOutcome(taskId: string, receiptId: string) {
        outcomeReads += 1;
        return await super.readOutcome(taskId, receiptId);
      }
    })(port.store, context.taskId);

    const lookup = await readOpenOutcome(tearingStore, port.controlSeed, attempt.attemptId);
    assert.ok(lookup, 'optimistic retry must recover once the mid-write torn window stabilizes');
    assert.equal(lookup.status, 'uncertain');
    assert.equal(mismatchInjected, 1, 'readOpenOutcome must observe the injected mismatch on pass 1 claimBefore');
    assert.equal(attemptReads, 3, 'pass 1 mismatch must retry before stability verification, yielding 3 total attempt reads');
    assert.equal(explicitClaimReads, 3, 'pass 1 reads claimBefore once, pass 2 reads claimBefore and claimAfter');
    assert.equal(outcomeReads, 1, 'pass 1 mismatch retry must not read the outcome prematurely');

    // Persistent claim/attempt status mismatch (explicit claimBefore stays 'attempting' while readAttempt sees 'uncertain' and control stays stable) must fail closed.
    let persistentInReadAttempt = 0;
    const persistentMismatchStore = new (class extends StatePortStore {
      override async readAttempt(taskId: string, attemptId: string) {
        persistentInReadAttempt += 1;
        try {
          return await super.readAttempt(taskId, attemptId);
        } finally {
          persistentInReadAttempt -= 1;
        }
      }
      override async readClaim(taskId: string, claimId: string) {
        const loaded = await super.readClaim(taskId, claimId);
        if (persistentInReadAttempt === 0 && loaded) return { ...loaded, status: 'attempting' as const };
        return loaded;
      }
    })(port.store, context.taskId);
    await assert.rejects(() => readOpenOutcome(persistentMismatchStore, port.controlSeed, attempt.attemptId), CorruptRecordError);

    // Durable corruption: overwrite the referenced outcome file while control/claim/attempt remain stable.
    await seedStatePortV02(port.store, context.taskId, [{ record: { kind: 'outcome', id: outcome.receiptId }, value: { corrupt: true } }]);
    await assert.rejects(() => port.readOpenOutcome(attempt.attemptId), CorruptRecordError);
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('R2-LOCK-TEST: lock setup rejection propagates promptly inside cleanup scope without triggering lookup timeout', async () => {
  const setupDir = mkdtempSync(join(tmpdir(), 'uc03-r2-lock-setup-'));
  let releaseCalled = false;
  let releaseLock: () => void = () => {
    releaseCalled = true;
  };
  let resolveLockHeld!: () => void;
  const lockHeld = new Promise<undefined>(resolve => {
    resolveLockHeld = () => resolve(undefined);
  });
  const failingStore = new (class extends StatePortStore {
    override async locked<T>(taskId: string, fn: () => Promise<T>): Promise<T> {
      void taskId;
      void fn;
      throw new Error('LOCK_SETUP_FAILED');
    }
  })(new DurableStore(setupDir), 'task-lock-setup');
  let lookupAttempted = false;
  try {
    const blocker = failingStore.locked('task-lock-setup', async () => {
      releaseLock = () => {
        releaseCalled = true;
      };
      resolveLockHeld();
    });
    await assert.rejects(async () => {
      try {
        await Promise.race([lockHeld, blocker]);
        lookupAttempted = true;
      } finally {
        releaseLock();
        await blocker;
      }
    }, /LOCK_SETUP_FAILED/);
    assert.equal(lookupAttempted, false, 'lookup race must not start if lock setup fails');
    assert.equal(releaseCalled, true, 'cleanup finally block must always run on lock setup failure');
  } finally {
    rmSync(setupDir, { recursive: true, force: true });
  }
});

test('D4-COMPAT durable: adapter reopen preserves confirmation, replay, patch settlement, receipt binding, and unconfirmed non-proof semantics', async () => {
  const { createRealTierOwners } = await import('../../../src/runtime/real-tier-owners.ts');
  const { DurableReviewEvidenceStore } = await import('../../../src/persistence/adapters/review-evidence-store.ts');
  const { reviewSafeReference } = await import('../../../src/persistence/adapters/state-port-v02-evidence-revisions.ts');
  const { validateRepositoryExecutionReceiptV02 } = await import('../../../src/contracts/foundation/uc03.ts');
  const { createTestReviewObservationFixtureV02 } = await import('../support/uc03/state-fixtures.ts');

  const stateRoot = mkdtempSync(join(tmpdir(), 'uc03-d4-durable-compat-'));
  try {
    const patchCtx = createTestRepositoryAdmissionContextV02();
    const owners = createRealTierOwners({ stateRoot, revision: patchCtx.canonicalRevision, approvalProfileVersion: '1.0.0' });
    await owners.store.init();
    const reviewStore = new DurableReviewEvidenceStore(owners.store.baseDir);
    const review = createTestReviewObservationFixtureV02({
      taskId: patchCtx.taskId,
      runId: patchCtx.runId,
      workspaceId: patchCtx.workspaceId,
      repositoryId: patchCtx.repositoryId,
      headRevisionDigest: patchCtx.canonicalRevision,
    });
    assert.equal((await reviewStore.persistObservation(review)).outcome, 'acknowledged');
    const reviewRef = reviewSafeReference(review.observationDigest);
    assert.ok(reviewRef);

    const bound = owners.taskOwners({
      taskId: patchCtx.taskId,
      workspaceId: patchCtx.workspaceId,
      repositoryId: patchCtx.repositoryId,
      authorityRef: patchCtx.policyAuthorityRef,
    });
    const seeded = createTestAdmissionTaskStateV02(patchCtx);
    await bound.statePort.transition({ ...seeded, evidenceRefs: [...seeded.evidenceRefs, reviewRef.reference] }, 0);
    const snap = await bound.statePort.readVerificationAuthoritySnapshot(patchCtx.taskId);
    assert.ok(snap);
    const adjCtx = { ...patchCtx, expectedControlVersion: snap.controlVersion, expectedEpoch: snap.epoch };
    const claim = await bound.statePort.claim(adjCtx);
    const attempt = await bound.statePort.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: adjCtx.actionDigest }));
    const confirmed = await bound.statePort.confirmDispatch({
      claimId: claim.claimId,
      attemptId: attempt.attemptId,
      payloadDigest: adjCtx.actionDigest,
      expectedControlVersion: attempt.postBeginControlVersion,
      expectedEpoch: attempt.epoch,
    });
    assert.equal(confirmed.outcome, 'dispatched');

    // Reopen fresh DurableStatePortV02 over the same durable store; dispatched state and replay persist across adapter reopen.
    const reopened = new DurableStatePortV02({
      store: new DurableStore(owners.store.baseDir),
      taskId: patchCtx.taskId,
      evidenceStores: { baselineBaseDir: owners.store.baseDir, reviewBaseDir: owners.store.baseDir },
    });
    assert.equal(journalSnapshotV02(reopened.getJournalSnapshot(patchCtx.taskId))?.claims[0]?.status, 'dispatched');
    assert.equal(await reopened.readOpenOutcome(attempt.attemptId), null);
    assert.deepEqual(
      await reopened.confirmDispatch({
        claimId: claim.claimId,
        attemptId: attempt.attemptId,
        payloadDigest: adjCtx.actionDigest,
        expectedControlVersion: attempt.postBeginControlVersion,
        expectedEpoch: attempt.epoch,
      }),
      { outcome: 'already-dispatched', claimId: claim.claimId, attemptId: attempt.attemptId, controlVersion: attempt.postBeginControlVersion + 1 },
    );

    const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, adjCtx);
    assert.ok(outcome.observedResultRevisionDigest);
    assert.deepEqual(await reopened.recordOutcome(outcome), { outcome: 'settled', receiptId: outcome.receiptId });
    assert.equal(validateRepositoryExecutionReceiptV02({ claim, attempt, outcome, settlement: { outcome: 'settled', receiptId: outcome.receiptId } }, adjCtx).ok, true);
    assert.deepEqual(await reopened.readInvalidatedEvidence(claim.claimId), [reviewRef]);
    const ancestry = await reopened.readSettledPatchAncestry({
      taskId: patchCtx.taskId,
      runId: patchCtx.runId,
      resultingRepositoryRevisionDigest: outcome.observedResultRevisionDigest,
    });
    assert.ok(ancestry);
    assert.equal(ancestry.claim.claimId, claim.claimId);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
