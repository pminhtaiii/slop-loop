import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { journalSnapshotV02 } from '../../../src/approvals/control-v02.ts';
import type {
  AdmissionContextV02,
  AttemptOutcomeReceiptV02,
  AttemptReceiptV02,
  ClaimReceiptV02,
  DispatchConfirmationRequestV02,
  ProviderAdmissionContextV02,
  TaskState,
} from '../../../src/contracts/foundation/uc03.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { DurableStatePortV02, NEUTRAL_CLAIM_RECEIPT_V02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import { actorPayloadDigest, authorityFor } from '../../../src/persistence/adapters/state-port-v02-admission.ts';
import { confirmDispatch as durableConfirmDispatch } from '../../../src/persistence/adapters/state-port-v02-dispatch.ts';
import { readClaimState } from '../../../src/persistence/adapters/state-port-v02-journal.ts';
import { reconcileUncertain as durableReconcileUncertain } from '../../../src/persistence/adapters/state-port-v02-reconcile.ts';
import { CorruptRecordError, StatePortStore } from '../../../src/persistence/adapters/state-port-v02-storage.ts';
import { MemoryStatePortV02 } from '../support/uc03/memory-state.ts';
import {
  createTestAdmissionTaskStateV02,
  createTestDiagnosticPatchAdmissionContextV02,
  createTestExecutorIdentityV02,
  createTestProviderAdmissionContextV02,
  createTestProviderOutcomeReceiptV02,
  createTestProviderUsage,
  createTestRepositoryAdmissionContextV02,
  createTestRepositoryCommandAdmissionContextV02,
  createTestRepositoryOutcomeReceiptV02,
  createTestUncertainReconciliationReceiptV02,
} from '../support/uc03/state-fixtures.ts';

function seedTaskFor(admission: AdmissionContextV02): TaskState {
  const task = createTestAdmissionTaskStateV02(admission);
  if (admission.subjectKind === 'repository-action' && admission.action.kind === 'run_command') {
    return {
      ...task,
      budgetLedgers: [...(task.budgetLedgers ?? []), { scope: 'task', kind: 'timeoutMs', limit: 60_000, consumed: 0, reservations: [], unit: 'count', configurationId: 'config-v1', version: 1 }],
    };
  }
  return task;
}

function makeUncertainOutcome(claim: ClaimReceiptV02, attempt: AttemptReceiptV02, admission: AdmissionContextV02): AttemptOutcomeReceiptV02 {
  return admission.subjectKind === 'provider-request'
    ? createTestProviderOutcomeReceiptV02(claim, attempt, admission, { outcome: 'uncertain' })
    : createTestRepositoryOutcomeReceiptV02(claim, attempt, admission, { outcome: 'uncertain' });
}

interface TwinHarness {
  readonly baseDir: string;
  readonly store: DurableStore;
  readonly durable: DurableStatePortV02;
  readonly memory: MemoryStatePortV02;
}

async function withTwinHarness(admission: AdmissionContextV02, body: (harness: TwinHarness) => Promise<void>): Promise<void> {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-confirmed-release-'));
  try {
    const seeded = seedTaskFor(admission);
    const authority = authorityFor(admission);
    const memory = new MemoryStatePortV02({
      initialTaskState: seeded,
      initialControlVersion: admission.expectedControlVersion,
      initialEpoch: admission.expectedEpoch,
      initialAuthorityRef: authority,
    });
    const store = new DurableStore(baseDir);
    await store.init();
    const durable = new DurableStatePortV02({
      store,
      taskId: admission.taskId,
      initialControl: {
        controlVersion: admission.expectedControlVersion,
        epoch: admission.expectedEpoch,
        activeAuthorityRef: authority,
      },
    });
    await durable.transition(seeded, 0);
    await body({ baseDir, store, durable, memory });
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
}

test('CONFIRMED-RELEASE-REFUSAL: command, provider, and patch reject proven-not-dispatched with zero state/budget/claim/control writes, including after adapter reopen', async () => {
  const cases: readonly { readonly label: string; readonly admission: AdmissionContextV02; readonly ledgerKind?: string }[] = [
    { label: 'command', admission: createTestRepositoryCommandAdmissionContextV02(), ledgerKind: 'timeoutMs' },
    { label: 'provider', admission: createTestProviderAdmissionContextV02({}), ledgerKind: 'tokens' },
    { label: 'repair-patch', admission: createTestRepositoryAdmissionContextV02(), ledgerKind: 'repair' },
    { label: 'diagnostic-patch', admission: createTestDiagnosticPatchAdmissionContextV02() },
  ];

  for (const entry of cases) {
    await withTwinHarness(entry.admission, async ({ store, durable, memory }) => {
      const payloadDigest = actorPayloadDigest(entry.admission);
      const executor = createTestExecutorIdentityV02({ payloadDigest });

      const mClaim = await memory.claim(entry.admission);
      const dClaim = await durable.claim(entry.admission);
      assert.notDeepEqual(dClaim, NEUTRAL_CLAIM_RECEIPT_V02, `${entry.label}: claim must succeed`);
      assert.deepEqual(dClaim, mClaim);

      const mAtt = await memory.beginAttempt(mClaim.claimId, executor);
      const dAtt = await durable.beginAttempt(dClaim.claimId, executor);
      assert.deepEqual(dAtt, mAtt);

      const confirmReq: DispatchConfirmationRequestV02 = {
        claimId: dClaim.claimId,
        attemptId: dAtt.attemptId,
        payloadDigest,
        expectedControlVersion: dAtt.postBeginControlVersion,
        expectedEpoch: dAtt.epoch,
      };
      assert.equal((await memory.confirmDispatch(confirmReq)).outcome, 'dispatched');
      assert.equal((await durable.confirmDispatch(confirmReq)).outcome, 'dispatched');

      const mOutcome = makeUncertainOutcome(mClaim, mAtt, entry.admission);
      const dOutcome = makeUncertainOutcome(dClaim, dAtt, entry.admission);
      assert.deepEqual(await memory.recordOutcome(mOutcome), { outcome: 'uncertain', receiptId: mOutcome.receiptId });
      assert.deepEqual(await durable.recordOutcome(dOutcome), { outcome: 'uncertain', receiptId: dOutcome.receiptId });

      // Newer control pause + recipient fence still cannot authorize proven-not-dispatched.
      assert.equal(await memory.setTaskControl(entry.admission.taskId, 'paused', `pause-${entry.label}-001`), true);
      assert.equal(await durable.setTaskControl(entry.admission.taskId, 'paused', `pause-${entry.label}-001`), true);
      const mFence = await memory.fenceAttemptRecipient(mClaim.claimId, executor);
      const dFence = await durable.fenceAttemptRecipient(dClaim.claimId, executor);
      assert.ok(mFence && dFence);

      // Reopen a fresh durable adapter instance over the same store before attempting non-dispatch reconciliation.
      const reopened = new DurableStatePortV02({
        store: new DurableStore(store.baseDir),
        taskId: entry.admission.taskId,
      });

      const taskBefore = await reopened.loadTask(entry.admission.taskId);
      const memTaskBefore = await memory.loadTask(entry.admission.taskId);
      const snapBefore = journalSnapshotV02(reopened.getJournalSnapshot(entry.admission.taskId));
      const memSnapBefore = memory.getJournalSnapshot();
      assert.ok(taskBefore && memTaskBefore && snapBefore);

      const recon = createTestUncertainReconciliationReceiptV02(dOutcome, dClaim, dAtt, entry.admission, {
        disposition: 'proven-not-dispatched',
        fencedRecipientIdentity: dFence.recipientIdentity,
        fencingGeneration: dFence.fencingGeneration,
        fencingProof: dFence.proofRef,
        adapterEvidenceRefs: dFence.adapterEvidenceRefs,
        evidenceRefs: [...dFence.adapterEvidenceRefs, dFence.proofRef],
        expectedCurrentTaskStateVersion: taskBefore.stateVersion,
        expectedCurrentControlVersion: snapBefore.controlVersion,
      });

      assert.deepEqual(await reopened.reconcileUncertain(recon), { outcome: 'conflict', receiptId: recon.reconciliationId }, `${entry.label}: durable must refuse`);
      assert.deepEqual(await memory.reconcileUncertain(recon), { outcome: 'conflict', receiptId: recon.reconciliationId }, `${entry.label}: memory must refuse`);

      // Zero writes/charge changes/claim closure: task, ledgers, control head, journal snapshot, and open outcome remain identical.
      assert.deepEqual(await reopened.loadTask(entry.admission.taskId), taskBefore);
      assert.deepEqual(await memory.loadTask(entry.admission.taskId), memTaskBefore);
      assert.deepEqual(journalSnapshotV02(reopened.getJournalSnapshot(entry.admission.taskId)), snapBefore);
      assert.equal(memory.getJournalSnapshot().controlVersion, memSnapBefore.controlVersion);
      assert.equal(memory.getJournalSnapshot().activeClaimId, mClaim.claimId);
      assert.equal(snapBefore.activeClaimId, dClaim.claimId);
      assert.equal(reopened.readControlHead(entry.admission.taskId)?.holdRef, `pause-${entry.label}-001`);
      assert.ok(await reopened.readOpenOutcome(dAtt.attemptId));
      assert.ok(await memory.readOpenOutcome(mAtt.attemptId));

      if (entry.ledgerKind) {
        const dLedger = (await reopened.loadTask(entry.admission.taskId))?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === entry.ledgerKind);
        const mLedger = (await memory.loadTask(entry.admission.taskId))?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === entry.ledgerKind);
        assert.deepEqual(dLedger, mLedger);
        if (entry.ledgerKind === 'repair') {
          assert.equal(dLedger?.consumed, 1);
        } else {
          assert.equal(dLedger?.consumed, 0);
          assert.equal(dLedger?.reservations.length, 1);
        }
      }
    });
  }
});

test('CONFIRMATION-RETENTION: partial confirmDispatch writes, replay, and receipt digests preserve confirmed fact without mutation', async () => {
  const commandCtx = createTestRepositoryCommandAdmissionContextV02();
  for (const faultStage of ['after-attempt', 'after-claim'] as const) {
    const baseDir = mkdtempSync(join(tmpdir(), `uc03-partial-confirm-${faultStage}-`));
    try {
      const store = new DurableStore(baseDir);
      await store.init();
      const port = new DurableStatePortV02({
        store,
        taskId: commandCtx.taskId,
        initialControl: {
          controlVersion: commandCtx.expectedControlVersion,
          epoch: commandCtx.expectedEpoch,
          activeAuthorityRef: commandCtx.policyAuthorityRef,
        },
      });
      await port.transition(seedTaskFor(commandCtx), 0);
      const claim = await port.claim(commandCtx);
      const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: commandCtx.actionDigest }));
      const req: DispatchConfirmationRequestV02 = {
        claimId: claim.claimId,
        attemptId: attempt.attemptId,
        payloadDigest: commandCtx.actionDigest,
        expectedControlVersion: attempt.postBeginControlVersion,
        expectedEpoch: attempt.epoch,
      };

      const faultStore = new (class extends StatePortStore {
        override async writeClaim(taskId: string, storedClaim: Parameters<StatePortStore['writeClaim']>[1]): Promise<void> {
          if (faultStage === 'after-attempt') throw new Error('INJECTED_PARTIAL_CONFIRM_AFTER_ATTEMPT');
          await super.writeClaim(taskId, storedClaim);
        }
        override async writeControl(taskId: string, control: Parameters<StatePortStore['writeControl']>[1]): Promise<void> {
          if (faultStage === 'after-claim') throw new Error('INJECTED_PARTIAL_CONFIRM_AFTER_CLAIM');
          await super.writeControl(taskId, control);
        }
      })(store, commandCtx.taskId);

      await assert.rejects(() => durableConfirmDispatch(faultStore, req, port.controlSeed), /INJECTED_PARTIAL_CONFIRM_/);

      // Even directly recording uncertain after after-attempt partial write preserves the confirmed-launch fact.
      const executor = createTestExecutorIdentityV02({ payloadDigest: commandCtx.actionDigest });
      const uncertain = createTestRepositoryOutcomeReceiptV02(claim, attempt, commandCtx, { outcome: 'uncertain' });
      assert.deepEqual(await port.recordOutcome(uncertain), { outcome: 'uncertain', receiptId: uncertain.receiptId });

      // Newer control pause + fence + newer authority publication cannot clear confirmed-launch protection.
      assert.equal(await port.setTaskControl(commandCtx.taskId, 'paused', `hold-partial-${faultStage}`), true);
      const fence = await port.fenceAttemptRecipient(claim.claimId, executor);
      assert.ok(fence);
      await port.publishAuthority({
        authorityRef: { ...commandCtx.policyAuthorityRef, decisionAuthorityGeneration: commandCtx.policyAuthorityRef.decisionAuthorityGeneration + 1 },
      });

      const task = await port.loadTask(commandCtx.taskId);
      const snap = journalSnapshotV02(port.getJournalSnapshot(commandCtx.taskId));
      assert.ok(task && snap);
      const recon = createTestUncertainReconciliationReceiptV02(uncertain, claim, attempt, commandCtx, {
        disposition: 'proven-not-dispatched',
        fencedRecipientIdentity: fence.recipientIdentity,
        fencingGeneration: fence.fencingGeneration,
        fencingProof: fence.proofRef,
        adapterEvidenceRefs: fence.adapterEvidenceRefs,
        evidenceRefs: [...fence.adapterEvidenceRefs, fence.proofRef],
        expectedCurrentTaskStateVersion: task.stateVersion,
        expectedCurrentControlVersion: snap.controlVersion,
      });
      assert.deepEqual(await port.reconcileUncertain(recon), { outcome: 'conflict', receiptId: recon.reconciliationId });
      assert.deepEqual((await port.loadTask(commandCtx.taskId))?.budgetLedgers, task.budgetLedgers, 'first refusal preserves reservations');
      const rawState = new StatePortStore(store, commandCtx.taskId);
      await rawState.writeJson(rawState.statePath(commandCtx.taskId, `recon-${recon.reconciliationId}.json`), recon);
      assert.deepEqual(await port.reconcileUncertain(recon), { outcome: 'conflict', receiptId: recon.reconciliationId });
      const afterReplay = await port.loadTask(commandCtx.taskId);
      assert.deepEqual(afterReplay?.budgetLedgers, task.budgetLedgers, 'replay refusal preserves reservations');
      assert.equal(afterReplay?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'timeoutMs')?.reservations.length, 1);

      // Public receipt digests remain unchanged.
      assert.equal(claim.claimDigest, computeCanonicalSha256({ ...claim, claimDigest: undefined }));
      const claimView = await readClaimState(rawState, claim.claimId);
      assert.ok(claimView);
      assert.deepEqual(claimView.claim, claim);
      assert.deepEqual(claimView.attempt, attempt);
    } finally {
      rmSync(baseDir, { recursive: true, force: true });
    }
  }
});

test('CONFIRMATION-RETENTION: malformed persisted dispatchConfirmed fact fails closed', async () => {
  const commandCtx = createTestRepositoryCommandAdmissionContextV02();
  for (const target of ['claim-bad-bool', 'claim-bad-status', 'attempt-bad-bool', 'attempt-bad-status'] as const) {
    const baseDir = mkdtempSync(join(tmpdir(), `uc03-malformed-marker-${target}-`));
    try {
      const store = new DurableStore(baseDir);
      await store.init();
      const port = new DurableStatePortV02({
        store,
        taskId: commandCtx.taskId,
        initialControl: {
          controlVersion: commandCtx.expectedControlVersion,
          epoch: commandCtx.expectedEpoch,
          activeAuthorityRef: commandCtx.policyAuthorityRef,
        },
      });
      await port.transition(seedTaskFor(commandCtx), 0);
      const claim = await port.claim(commandCtx);
      const rawStore = new StatePortStore(store, commandCtx.taskId);

      if (target === 'claim-bad-status') {
        const rawClaim = await rawStore.readClaim(commandCtx.taskId, claim.claimId);
        assert.ok(rawClaim);
        await rawStore.writeJson(store.getClaimPath(commandCtx.taskId, claim.claimId), { ...rawClaim, dispatchConfirmed: true });
        await assert.rejects(() => rawStore.readClaim(commandCtx.taskId, claim.claimId), CorruptRecordError);
        continue;
      }

      const executor = createTestExecutorIdentityV02({ payloadDigest: commandCtx.actionDigest });
      const attempt = await port.beginAttempt(claim.claimId, executor);

      if (target === 'attempt-bad-status') {
        const rawAttempt = await rawStore.readAttempt(commandCtx.taskId, attempt.attemptId);
        assert.ok(rawAttempt);
        await rawStore.writeJson(rawStore.statePath(commandCtx.taskId, `attempt-${attempt.attemptId}.json`), { ...rawAttempt, dispatchConfirmed: true });
        await assert.rejects(() => rawStore.readAttempt(commandCtx.taskId, attempt.attemptId), CorruptRecordError);
        continue;
      }

      await port.confirmDispatch({
        claimId: claim.claimId,
        attemptId: attempt.attemptId,
        payloadDigest: commandCtx.actionDigest,
        expectedControlVersion: attempt.postBeginControlVersion,
        expectedEpoch: attempt.epoch,
      });
      const uncertain = createTestRepositoryOutcomeReceiptV02(claim, attempt, commandCtx, { outcome: 'uncertain' });
      assert.equal((await port.recordOutcome(uncertain)).outcome, 'uncertain');
      assert.equal(await port.setTaskControl(commandCtx.taskId, 'paused', 'pause-malformed-001'), true);
      const fence = await port.fenceAttemptRecipient(claim.claimId, executor);
      assert.ok(fence);

      if (target === 'claim-bad-bool') {
        const rawClaim = await rawStore.readClaim(commandCtx.taskId, claim.claimId);
        assert.ok(rawClaim);
        await rawStore.writeJson(store.getClaimPath(commandCtx.taskId, claim.claimId), { ...rawClaim, dispatchConfirmed: false });
      } else {
        const rawAttempt = await rawStore.readAttempt(commandCtx.taskId, attempt.attemptId);
        assert.ok(rawAttempt);
        await rawStore.writeJson(rawStore.statePath(commandCtx.taskId, `attempt-${attempt.attemptId}.json`), { ...rawAttempt, dispatchConfirmed: 'yes' });
      }

      const task = await port.loadTask(commandCtx.taskId);
      const snap = journalSnapshotV02(port.getJournalSnapshot(commandCtx.taskId));
      assert.ok(task && snap);
      const recon = createTestUncertainReconciliationReceiptV02(uncertain, claim, attempt, commandCtx, {
        disposition: 'proven-not-dispatched',
        fencedRecipientIdentity: fence.recipientIdentity,
        fencingGeneration: fence.fencingGeneration,
        fencingProof: fence.proofRef,
        adapterEvidenceRefs: fence.adapterEvidenceRefs,
        evidenceRefs: [...fence.adapterEvidenceRefs, fence.proofRef],
        expectedCurrentTaskStateVersion: task.stateVersion,
        expectedCurrentControlVersion: snap.controlVersion,
      });
      await assert.rejects(() => port.reconcileUncertain(recon), CorruptRecordError);
      await assert.rejects(() => port.readOpenOutcome(attempt.attemptId), CorruptRecordError);
    } finally {
      rmSync(baseDir, { recursive: true, force: true });
    }
  }
});

test('RECOVERY-COMPAT: never-confirmed uncertain provider & command release cleanly, while confirmed observed-and-accounted settles once across partial write and replay', async () => {
  // 1. Never-confirmed provider attempt with valid fence releases tokens & cost reservations cleanly.
  const providerCtx: ProviderAdmissionContextV02 = createTestProviderAdmissionContextV02({});
  await withTwinHarness(providerCtx, async ({ durable, memory }) => {
    const payloadDigest = actorPayloadDigest(providerCtx);
    const executor = createTestExecutorIdentityV02({ payloadDigest });

    const mClaim = await memory.claim(providerCtx);
    const dClaim = await durable.claim(providerCtx);
    const mAtt = await memory.beginAttempt(mClaim.claimId, executor);
    const dAtt = await durable.beginAttempt(dClaim.claimId, executor);

    const mOut = createTestProviderOutcomeReceiptV02(mClaim, mAtt, providerCtx, { outcome: 'uncertain' });
    const dOut = createTestProviderOutcomeReceiptV02(dClaim, dAtt, providerCtx, { outcome: 'uncertain' });
    assert.deepEqual(await memory.recordOutcome(mOut), { outcome: 'uncertain', receiptId: mOut.receiptId });
    assert.deepEqual(await durable.recordOutcome(dOut), { outcome: 'uncertain', receiptId: dOut.receiptId });

    assert.equal(await memory.setTaskControl(providerCtx.taskId, 'paused', 'pause-never-confirmed-prov'), true);
    assert.equal(await durable.setTaskControl(providerCtx.taskId, 'paused', 'pause-never-confirmed-prov'), true);
    const mFence = await memory.fenceAttemptRecipient(mClaim.claimId, executor);
    const dFence = await durable.fenceAttemptRecipient(dClaim.claimId, executor);
    assert.ok(mFence && dFence);

    const task = await durable.loadTask(providerCtx.taskId);
    const snap = journalSnapshotV02(durable.getJournalSnapshot(providerCtx.taskId));
    assert.ok(task && snap);
    const recon = createTestUncertainReconciliationReceiptV02(dOut, dClaim, dAtt, providerCtx, {
      disposition: 'proven-not-dispatched',
      fencedRecipientIdentity: dFence.recipientIdentity,
      fencingGeneration: dFence.fencingGeneration,
      fencingProof: dFence.proofRef,
      adapterEvidenceRefs: dFence.adapterEvidenceRefs,
      evidenceRefs: [...dFence.adapterEvidenceRefs, dFence.proofRef],
      expectedCurrentTaskStateVersion: task.stateVersion,
      expectedCurrentControlVersion: snap.controlVersion,
    });
    assert.deepEqual(await durable.reconcileUncertain(recon), { outcome: 'settled', receiptId: recon.reconciliationId });
    assert.deepEqual(await memory.reconcileUncertain(recon), { outcome: 'settled', receiptId: recon.reconciliationId });

    const dTokens = (await durable.loadTask(providerCtx.taskId))?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'tokens');
    const mTokens = (await memory.loadTask(providerCtx.taskId))?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'tokens');
    assert.equal(dTokens?.consumed, 0);
    assert.equal(dTokens?.reservations.length, 0);
    assert.deepEqual(dTokens, mTokens);
    const dCost = (await durable.loadTask(providerCtx.taskId))?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'cost');
    const mCost = (await memory.loadTask(providerCtx.taskId))?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'cost');
    assert.equal(dCost?.consumed, 0);
    assert.equal(dCost?.reservations.length, 0);
    assert.deepEqual(dCost, mCost);
  });

  // 2. Confirmed provider attempt recovers via observed-and-accounted across partial settlement write + replay, settling once.
  await withTwinHarness(providerCtx, async ({ store, durable, memory }) => {
    const payloadDigest = actorPayloadDigest(providerCtx);
    const executor = createTestExecutorIdentityV02({ payloadDigest });

    const mClaim = await memory.claim(providerCtx);
    const dClaim = await durable.claim(providerCtx);
    const mAtt = await memory.beginAttempt(mClaim.claimId, executor);
    const dAtt = await durable.beginAttempt(dClaim.claimId, executor);

    const req: DispatchConfirmationRequestV02 = {
      claimId: dClaim.claimId,
      attemptId: dAtt.attemptId,
      payloadDigest,
      expectedControlVersion: dAtt.postBeginControlVersion,
      expectedEpoch: dAtt.epoch,
    };
    assert.equal((await memory.confirmDispatch(req)).outcome, 'dispatched');
    assert.equal((await durable.confirmDispatch(req)).outcome, 'dispatched');

    const mOut = createTestProviderOutcomeReceiptV02(mClaim, mAtt, providerCtx, { outcome: 'uncertain' });
    const dOut = createTestProviderOutcomeReceiptV02(dClaim, dAtt, providerCtx, { outcome: 'uncertain' });
    assert.equal((await memory.recordOutcome(mOut)).outcome, 'uncertain');
    assert.equal((await durable.recordOutcome(dOut)).outcome, 'uncertain');

    assert.equal(await memory.setTaskControl(providerCtx.taskId, 'paused', 'pause-confirmed-observed'), true);
    assert.equal(await durable.setTaskControl(providerCtx.taskId, 'paused', 'pause-confirmed-observed'), true);
    await memory.fenceAttemptRecipient(mClaim.claimId, executor);
    await durable.fenceAttemptRecipient(dClaim.claimId, executor);

    const observedUsage = createTestProviderUsage({ inputTokens: 300, outputTokens: 50, billableTokens: 350, costUsd: 0.01 });
    const ev = {
      predecessorReceiptId: dOut.receiptId,
      effectEvidenceRef: { reference: 'eff-prov-observed-001', digest: computeCanonicalSha256('eff-prov-observed-001') },
      accountingEvidenceRefs: [{ reference: 'acct-prov-observed-001', digest: computeCanonicalSha256('acct-prov-observed-001') }],
      observedUsage,
    };
    assert.equal(await memory.publishRecoveryEvidence(ev), true);
    assert.equal(await durable.publishRecoveryEvidence(providerCtx.taskId, ev), true);

    const task = await durable.loadTask(providerCtx.taskId);
    const dVer = durable.readControlHead(providerCtx.taskId)?.controlVersion ?? 0;
    const mVer = memory.getJournalSnapshot().controlVersion;
    assert.ok(task);
    const dRecon = createTestUncertainReconciliationReceiptV02(dOut, dClaim, dAtt, providerCtx, {
      disposition: 'observed-and-accounted',
      effectEvidenceRef: ev.effectEvidenceRef,
      accountingEvidenceRefs: ev.accountingEvidenceRefs,
      observedUsage,
      evidenceRefs: [ev.effectEvidenceRef, ...ev.accountingEvidenceRefs],
      expectedCurrentTaskStateVersion: task.stateVersion,
      expectedCurrentControlVersion: dVer,
    });
    const mRecon = createTestUncertainReconciliationReceiptV02(mOut, mClaim, mAtt, providerCtx, {
      disposition: 'observed-and-accounted',
      effectEvidenceRef: ev.effectEvidenceRef,
      accountingEvidenceRefs: ev.accountingEvidenceRefs,
      observedUsage,
      evidenceRefs: [ev.effectEvidenceRef, ...ev.accountingEvidenceRefs],
      expectedCurrentTaskStateVersion: task.stateVersion,
      expectedCurrentControlVersion: mVer,
    });

    // Inject partial failure during durable reconciliation after writing attempt='settled', before claim='settled'.
    const faultStore = new (class extends StatePortStore {
      override async writeClaim(taskId: string, storedClaim: Parameters<StatePortStore['writeClaim']>[1]): Promise<void> {
        if (storedClaim.status === 'settled') throw new Error('INJECTED_PARTIAL_RECON_BEFORE_CLAIM_SETTLED');
        await super.writeClaim(taskId, storedClaim);
      }
    })(store, providerCtx.taskId);
    await assert.rejects(() => durableReconcileUncertain(faultStore, dRecon), /INJECTED_PARTIAL_RECON/);

    // Replay converges to settled once without charging usage twice.
    assert.deepEqual(await durable.reconcileUncertain(dRecon), { outcome: 'settled', receiptId: dRecon.reconciliationId });
    assert.deepEqual(await memory.reconcileUncertain(mRecon), { outcome: 'settled', receiptId: mRecon.reconciliationId });
    assert.deepEqual(await durable.reconcileUncertain(dRecon), { outcome: 'settled', receiptId: dRecon.reconciliationId });

    const dTokens = (await durable.loadTask(providerCtx.taskId))?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'tokens');
    const mTokens = (await memory.loadTask(providerCtx.taskId))?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'tokens');
    assert.equal(dTokens?.consumed, 350);
    assert.equal(dTokens?.reservations.length, 0);
    assert.deepEqual(dTokens, mTokens);
    const dCost = (await durable.loadTask(providerCtx.taskId))?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'cost');
    const mCost = (await memory.loadTask(providerCtx.taskId))?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'cost');
    assert.equal(dCost?.consumed, observedUsage.costUsd);
    assert.equal(dCost?.reservations.length, 0);
    assert.deepEqual(dCost, mCost);
    assert.equal(durable.readControlHead(providerCtx.taskId)?.activeClaimId, null);
    assert.equal(durable.readControlHead(providerCtx.taskId)?.holdRef, 'pause-confirmed-observed');
  });
});
