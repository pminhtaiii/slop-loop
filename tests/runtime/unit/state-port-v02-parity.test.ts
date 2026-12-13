import { seedStatePortV02 } from '../fixtures/state-port-v02-seed.ts';
/**
 * Differential harness: the durable UC-03 v0.2 state port must produce the same authoritative
 * results as the in-memory behavioural oracle for the same operation sequence.
 *
 * The memory port is exercised heavily elsewhere; the durable adapter is not. Each test below runs
 * one sequence against both ports and compares what each one reports, so a durable-only regression
 * (a record read from the wrong directory, a swapped identity field) fails here instead of shipping.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { journalSnapshotV02 } from '../../../src/approvals/control-v02.ts';
import { computeAttemptOutcomeDigest } from '../../../src/contracts/foundation/uc03/v02/attempt.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import type { AttemptReceiptV02, ClaimReceiptV02, RepositoryAdmissionContextV02, TaskState } from '../../../src/contracts/foundation/uc03.ts';
import { DurableStatePortV02, NEUTRAL_CLAIM_RECEIPT_V02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import { actorPayloadDigest, authorityFor } from '../../../src/persistence/adapters/state-port-v02-admission.ts';
import { StatePortStore } from '../../../src/persistence/adapters/state-port-v02-storage.ts';
import type { FenceProofV02, StoredAttemptV02, StoredClaimV02 } from '../../../src/persistence/adapters/state-port-v02-types.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import type { MemoryFenceProofV02, MemoryJournalSnapshotV02 } from '../support/uc03/memory-state.ts';
import { MemoryStatePortV02 } from '../support/uc03/memory-state.ts';
import {
  createTestAction,
  createTestAdmissionTaskStateV02,
  createTestExecutorIdentityV02,
  createTestObservedReconciliationReceiptV02,
  createTestProviderAdmissionContextV02,
  createTestProviderOutcomeReceiptV02,
  createTestProviderRequest,
  createTestRepositoryAdmissionContextV02,
  createTestRepositoryCommandAdmissionContextV02,
  createTestRepositoryOutcomeReceiptV02,
  createTestUncertainReconciliationReceiptV02,
} from '../support/uc03/state-fixtures.ts';

const context: RepositoryAdmissionContextV02 = createTestRepositoryCommandAdmissionContextV02();

// The command admission reserves one timeoutMs resource, so the task must carry that ledger.
function seedTask(): TaskState {
  const task = createTestAdmissionTaskStateV02(context);
  return {
    ...task,
    budgetLedgers: [...(task.budgetLedgers ?? []), { scope: 'task', kind: 'timeoutMs', limit: 60_000, consumed: 0, reservations: [], unit: 'count', configurationId: 'config-v1', version: 1 }],
  };
}

interface Pair {
  readonly memory: MemoryStatePortV02;
  readonly durable: DurableStatePortV02;
  readonly records: StatePortStore;
}

async function withBoth(body: (pair: Pair) => Promise<void>): Promise<void> {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-parity-'));
  try {
    const memory = new MemoryStatePortV02({
      initialTaskState: seedTask(),
      initialControlVersion: context.expectedControlVersion,
      initialEpoch: context.expectedEpoch,
      initialAuthorityRef: context.policyAuthorityRef,
    });
    const store = new DurableStore(baseDir);
    await store.init();
    const durable = new DurableStatePortV02({
      store,
      initialControl: { controlVersion: context.expectedControlVersion, epoch: context.expectedEpoch, activeAuthorityRef: context.policyAuthorityRef },
    });
    await durable.transition(seedTask(), 0);
    await body({ memory, durable, records: new StatePortStore(store) });
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
}

/**
 * Compares the fields both ports authoritatively report. `authorityPublications` and
 * `controlEventRefs` are excluded by design (the durable adapter persists neither log), and fence
 * digests are compared separately by `assertFenceParity`.
 */
function comparable(snapshot: MemoryJournalSnapshotV02) {
  return {
    controlVersion: snapshot.controlVersion,
    epoch: snapshot.epoch,
    mode: snapshot.mode,
    holdRef: snapshot.holdRef,
    holdEventDigest: snapshot.holdEventDigest,
    activeClaimId: snapshot.activeClaimId,
    claims: snapshot.claims,
    attempts: snapshot.attempts,
    outcomes: snapshot.outcomes,
    reconciliations: snapshot.reconciliations,
    closures: snapshot.closures,
    fenceProofs: snapshot.fenceProofs.map(row => ({ ...row, proofRef: row.proofRef.reference })),
    recoveryEvidencePredecessorReceiptIds: [...snapshot.recoveryEvidencePredecessorReceiptIds].sort(),
    fencedIncarnations: [...snapshot.fencedIncarnations].sort(),
  };
}

function snapshotOf(pair: Pair): MemoryJournalSnapshotV02 {
  const durable = journalSnapshotV02(pair.durable.getJournalSnapshot(context.taskId));
  assert.ok(durable, 'the durable journal must project a valid 17-key v0.2 snapshot');
  return durable as unknown as MemoryJournalSnapshotV02;
}

function assertParity(pair: Pair): void {
  assert.deepEqual(comparable(snapshotOf(pair)), comparable(pair.memory.getJournalSnapshot()), 'both ports must report the same journal facts');
}

function assertFenceParity(memory: MemoryFenceProofV02 | null, durable: FenceProofV02 | null): void {
  assert.ok(memory && durable, 'both ports must fence the same claim');
  const semantic = (proof: FenceProofV02) => ({
    claimId: proof.claimId,
    claimDigest: proof.claimDigest,
    taskId: proof.taskId,
    recipientIdentity: proof.recipientIdentity,
    fencedExecutorIdentity: proof.fencedExecutorIdentity,
    fencingGeneration: proof.fencingGeneration,
    holdRef: proof.holdRef,
    controlVersion: proof.controlVersion,
    epoch: proof.epoch,
    proofReference: proof.proofRef.reference,
    evidenceReferences: proof.adapterEvidenceRefs.map(ref => ref.reference),
  });
  assert.deepEqual(semantic(durable), semantic(memory), 'both ports must return the same fence semantics');
  // Both ports digest the same fence payload, `generation` included, so distinct fence generations
  // cannot collide on a reference digest.
  assert.equal(durable.proofRef.digest, memory.proofRef.digest);
  assert.equal(durable.adapterEvidenceRefs[0]?.digest, memory.adapterEvidenceRefs[0]?.digest);
}

// Interrupted fixtures replace records only; assertions below exercise the public port methods.
function memoryRecords(memory: MemoryStatePortV02): { readonly claims: Map<string, StoredClaimV02>; readonly attempts: Map<string, StoredAttemptV02> } {
  // The fake owns these maps, and this fixture changes only the shared stored-record fields.
  return memory as unknown as { readonly claims: Map<string, StoredClaimV02>; readonly attempts: Map<string, StoredAttemptV02> };
}

test('trusted context: confirmation before claim status persistence permits outcome and reconciliation without another attempt', async () => {
  for (const early of [false, true]) {
    await withBoth(async pair => {
      const claim = await pair.memory.claim(context);
      assert.deepEqual(await pair.durable.claim(context), claim);
      const executor = createTestExecutorIdentityV02({ payloadDigest: context.actionDigest });
      const attempt = await pair.memory.beginAttempt(claim.claimId, executor);
      assert.deepEqual(await pair.durable.beginAttempt(claim.claimId, executor), attempt);
      if (early) {
        const stored = await pair.records.readAttempt(context.taskId, attempt.attemptId);
        assert.ok(stored);
        const confirmed = { ...stored, status: 'dispatched' as const, dispatchConfirmed: true as const };
        memoryRecords(pair.memory).attempts.set(attempt.attemptId, structuredClone(confirmed));
        await pair.records.writeJson(pair.records.statePath(context.taskId, `attempt-${attempt.attemptId}.json`), confirmed);
      } else {
        const request = {
          claimId: claim.claimId,
          attemptId: attempt.attemptId,
          payloadDigest: context.actionDigest,
          expectedControlVersion: attempt.postBeginControlVersion,
          expectedEpoch: attempt.epoch,
        };
        assert.equal((await pair.memory.confirmDispatch(request)).outcome, 'dispatched');
        assert.equal((await pair.durable.confirmDispatch(request)).outcome, 'dispatched');
      }
      const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context, { outcome: 'uncertain' });
      assert.deepEqual(await pair.memory.recordOutcome(outcome), { outcome: 'uncertain', receiptId: outcome.receiptId });
      assert.deepEqual(await pair.durable.recordOutcome(outcome), { outcome: 'uncertain', receiptId: outcome.receiptId });
      assert.deepEqual(await pair.memory.recordOutcome(outcome), { outcome: 'already-recorded', receiptId: outcome.receiptId });
      assert.deepEqual(await pair.durable.recordOutcome(outcome), { outcome: 'already-recorded', receiptId: outcome.receiptId });
      assert.equal(await pair.memory.setTaskControl(context.taskId, 'paused', 'trusted-context-hold'), true);
      assert.equal(await pair.durable.setTaskControl(context.taskId, 'paused', 'trusted-context-hold'), true);
      const memoryFence = await pair.memory.fenceAttemptRecipient(claim.claimId, executor);
      const durableFence = await pair.durable.fenceAttemptRecipient(claim.claimId, executor);
      assert.ok(memoryFence && durableFence);
      const effect = { reference: 'trusted-context-effect', digest: computeCanonicalSha256('trusted-context-effect') };
      const accounting = [{ reference: 'trusted-context-accounting', digest: computeCanonicalSha256('trusted-context-accounting') }];
      const evidence = { predecessorReceiptId: outcome.receiptId, effectEvidenceRef: effect, accountingEvidenceRefs: accounting };
      assert.equal(await pair.memory.publishRecoveryEvidence(evidence), true);
      assert.equal(await pair.durable.publishRecoveryEvidence(context.taskId, evidence), true);
      for (const [port, fence, controlVersion] of [
        [pair.memory, memoryFence, pair.memory.getJournalSnapshot().controlVersion],
        [pair.durable, durableFence, snapshotOf(pair).controlVersion],
      ] as const) {
        const task = await port.loadTask(context.taskId);
        assert.ok(task);
        const receipt = createTestUncertainReconciliationReceiptV02(outcome, claim, attempt, context, {
          disposition: 'observed-and-accounted',
          effectEvidenceRef: effect,
          accountingEvidenceRefs: accounting,
          evidenceRefs: [effect, ...accounting],
          expectedCurrentTaskStateVersion: task.stateVersion,
          expectedCurrentControlVersion: controlVersion,
        });
        assert.deepEqual(await port.reconcileUncertain(receipt), { outcome: 'settled', receiptId: receipt.reconciliationId });
        assert.equal(await port.readOpenOutcome(attempt.attemptId), null);
        assert.equal(fence.recipientIdentity.processIncarnation, executor.processIncarnation);
      }
      assert.deepEqual(await pair.memory.loadTask(context.taskId), await pair.durable.loadTask(context.taskId));
      assert.equal(pair.memory.getJournalSnapshot().attempts.length, 1);
      assert.equal(snapshotOf(pair).attempts.length, 1);
    });
  }
});

test('trusted context: missing, unrelated and stale attempts supply no confirmation or mutation', async () => {
  for (const kind of ['missing', 'unrelated', 'stale'] as const) {
    await withBoth(async pair => {
      const claim = await pair.memory.claim(context);
      assert.deepEqual(await pair.durable.claim(context), claim);
      const executor = createTestExecutorIdentityV02({ payloadDigest: context.actionDigest });
      const attempt = await pair.memory.beginAttempt(claim.claimId, executor);
      assert.deepEqual(await pair.durable.beginAttempt(claim.claimId, executor), attempt);
      const changed = kind === 'stale' ? attempt : { ...attempt, attemptId: `${kind}-attempt` };
      if (kind === 'unrelated') {
        const unbound: StoredAttemptV02 = { receipt: changed, claimId: claim.claimId, status: 'dispatched', dispatchConfirmed: true };
        memoryRecords(pair.memory).attempts.set(changed.attemptId, structuredClone(unbound));
        await pair.records.writeJson(pair.records.statePath(context.taskId, `attempt-${changed.attemptId}.json`), unbound);
      }
      const initial = createTestRepositoryOutcomeReceiptV02(claim, changed, context, { outcome: 'uncertain' });
      const outcome =
        kind === 'stale' ? createTestRepositoryOutcomeReceiptV02(claim, changed, context, { outcome: 'uncertain', versions: { ...initial.versions, epoch: attempt.epoch + 1 } }) : initial;
      for (const port of [pair.memory, pair.durable]) {
        const before = port === pair.memory ? pair.memory.getJournalSnapshot() : snapshotOf(pair);
        const task = await port.loadTask(context.taskId);
        assert.deepEqual(await port.recordOutcome(outcome), { outcome: 'uncertain', receiptId: '' });
        assert.deepEqual(port === pair.memory ? pair.memory.getJournalSnapshot() : snapshotOf(pair), before);
        assert.deepEqual(await port.loadTask(context.taskId), task);
      }
      const validOutcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context, { outcome: 'uncertain' });
      assert.deepEqual(await pair.memory.recordOutcome(validOutcome), { outcome: 'uncertain', receiptId: validOutcome.receiptId });
      assert.deepEqual(await pair.durable.recordOutcome(validOutcome), { outcome: 'uncertain', receiptId: validOutcome.receiptId });
      assert.equal(await pair.memory.setTaskControl(context.taskId, 'paused', 'unconfirmed-hold'), true);
      assert.equal(await pair.durable.setTaskControl(context.taskId, 'paused', 'unconfirmed-hold'), true);
      const memoryFence = await pair.memory.fenceAttemptRecipient(claim.claimId, executor);
      const durableFence = await pair.durable.fenceAttemptRecipient(claim.claimId, executor);
      assertFenceParity(memoryFence, durableFence);
      assert.ok(memoryFence && durableFence);
      const task = await pair.memory.loadTask(context.taskId);
      assert.ok(task);
      const valid = createTestUncertainReconciliationReceiptV02(validOutcome, claim, attempt, context, {
        disposition: 'proven-not-dispatched',
        fencedRecipientIdentity: memoryFence.recipientIdentity,
        fencingGeneration: memoryFence.fencingGeneration,
        fencingProof: memoryFence.proofRef,
        adapterEvidenceRefs: memoryFence.adapterEvidenceRefs,
        evidenceRefs: [...memoryFence.adapterEvidenceRefs, memoryFence.proofRef],
        expectedCurrentTaskStateVersion: task.stateVersion,
        expectedCurrentControlVersion: pair.memory.getJournalSnapshot().controlVersion,
      });
      const invalid = createTestUncertainReconciliationReceiptV02(validOutcome, claim, attempt, context, {
        ...valid,
        ...(kind === 'stale' ? { expectedCurrentEpoch: attempt.epoch + 1 } : { attemptId: changed.attemptId }),
      });
      for (const port of [pair.memory, pair.durable]) {
        const before = port === pair.memory ? pair.memory.getJournalSnapshot() : snapshotOf(pair);
        assert.deepEqual(await port.reconcileUncertain(invalid), { outcome: 'conflict', receiptId: invalid.reconciliationId });
        assert.deepEqual(port === pair.memory ? pair.memory.getJournalSnapshot() : snapshotOf(pair), before);
        assert.deepEqual(await port.loadTask(context.taskId), task);
        assert.deepEqual(await port.reconcileUncertain(valid), { outcome: 'settled', receiptId: valid.reconciliationId });
      }
      assertParity(pair);
    });
  }
});

test('trusted context: terminal claims refuse a new outcome and reconciliation without mutation', async () => {
  await withBoth(async pair => {
    const claim = await pair.memory.claim(context);
    assert.deepEqual(await pair.durable.claim(context), claim);
    const executor = createTestExecutorIdentityV02({ payloadDigest: context.actionDigest });
    const attempt = await pair.memory.beginAttempt(claim.claimId, executor);
    assert.deepEqual(await pair.durable.beginAttempt(claim.claimId, executor), attempt);
    const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context);
    assert.equal((await pair.memory.recordOutcome(outcome)).outcome, 'settled');
    assert.equal((await pair.durable.recordOutcome(outcome)).outcome, 'settled');
    const another = createTestRepositoryOutcomeReceiptV02(claim, attempt, context, { receiptId: 'different-terminal-outcome', outcome: 'uncertain' });
    const reconciliation = createTestUncertainReconciliationReceiptV02(another, claim, attempt, context);
    for (const port of [pair.memory, pair.durable]) {
      const before = port === pair.memory ? pair.memory.getJournalSnapshot() : snapshotOf(pair);
      const task = await port.loadTask(context.taskId);
      assert.deepEqual(await port.recordOutcome(another), { outcome: 'uncertain', receiptId: '' });
      assert.deepEqual(await port.reconcileUncertain(reconciliation), { outcome: 'conflict', receiptId: reconciliation.reconciliationId });
      assert.deepEqual(port === pair.memory ? pair.memory.getJournalSnapshot() : snapshotOf(pair), before);
      assert.deepEqual(await port.loadTask(context.taskId), task);
    }
    assertParity(pair);
  });
});

test('parity: a claim replays identically and a second admission is refused while one is held', async () => {
  await withBoth(async pair => {
    const memoryClaim = await pair.memory.claim(context);
    const durableClaim = await pair.durable.claim(context);
    assert.notDeepEqual(memoryClaim, NEUTRAL_CLAIM_RECEIPT_V02, 'the fixture must open a claim');
    assert.deepEqual(durableClaim, memoryClaim, 'both ports must mint the same claim receipt');
    assert.equal(durableClaim.postClaimControlVersion, context.expectedControlVersion + 1);
    assert.deepEqual(await pair.memory.claim(context), memoryClaim, 'the memory port must replay the open claim');
    assert.deepEqual(await pair.durable.claim(context), durableClaim, 'the durable port must replay the open claim');
    assertParity(pair);

    const other = createTestRepositoryCommandAdmissionContextV02({
      action: createTestAction({ actionId: 'act-command-admission-002', purpose: 'Run another admitted verification' }),
      reservationRefs: ['res-command-admission-002'],
      expectedControlVersion: context.expectedControlVersion + 1,
    });
    assert.deepEqual(await pair.memory.claim(other), NEUTRAL_CLAIM_RECEIPT_V02, 'the memory port must refuse a second held claim');
    assert.deepEqual(await pair.durable.claim(other), NEUTRAL_CLAIM_RECEIPT_V02, 'the durable port must refuse a second held claim');
    assertParity(pair);
  });
});

test('parity: attempt then a settled outcome leave the same authoritative records', async () => {
  await withBoth(async pair => {
    const memoryClaim = await pair.memory.claim(context);
    const durableClaim = await pair.durable.claim(context);
    const executor = createTestExecutorIdentityV02({ payloadDigest: context.actionDigest });

    const memoryAttempt = await pair.memory.beginAttempt(memoryClaim.claimId, executor);
    const durableAttempt = await pair.durable.beginAttempt(durableClaim.claimId, executor);
    assert.deepEqual(durableAttempt, memoryAttempt, 'both ports must mint the same attempt receipt');
    assert.equal(memoryAttempt.postBeginControlVersion, memoryClaim.postClaimControlVersion + 1);

    const memoryOutcome = createTestRepositoryOutcomeReceiptV02(memoryClaim, memoryAttempt, context);
    const durableOutcome = createTestRepositoryOutcomeReceiptV02(durableClaim, durableAttempt, context);
    assert.deepEqual(durableOutcome, memoryOutcome, 'the fixtures must build the same outcome receipt');

    const settled = { outcome: 'settled', receiptId: memoryOutcome.receiptId };
    assert.deepEqual(await pair.memory.recordOutcome(memoryOutcome), settled);
    assert.deepEqual(await pair.durable.recordOutcome(durableOutcome), settled);
    const replayed = { outcome: 'already-recorded', receiptId: memoryOutcome.receiptId };
    assert.deepEqual(await pair.memory.recordOutcome(memoryOutcome), replayed);
    assert.deepEqual(await pair.durable.recordOutcome(durableOutcome), replayed);
    assertParity(pair);
  });
});

test('parity: an over-cap observed provider outcome settles to the same capped ledgers, keeps the full receipt, and exhausts the task', async () => {
  const providerContext = createTestProviderAdmissionContextV02({});
  const overCap = { inputTokens: 100, outputTokens: 20, billableTokens: 9_999_999, costUsd: 0.003 };
  const outcomeFor = (claim: ClaimReceiptV02, attempt: AttemptReceiptV02) => {
    const base = createTestProviderOutcomeReceiptV02(claim, attempt, providerContext);
    const raw = {
      ...base,
      observedUsage: overCap,
      proposedEffects: { ...base.proposedEffects, accounting: { ...base.proposedEffects.accounting, observedUsage: overCap } },
      receiptDigest: 'sha256:placeholder',
    };
    return { ...raw, receiptDigest: computeAttemptOutcomeDigest(raw) } as typeof base;
  };
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-parity-overcap-'));
  try {
    const seed = createTestAdmissionTaskStateV02(providerContext);
    const initialControl = { controlVersion: providerContext.expectedControlVersion, epoch: providerContext.expectedEpoch, activeAuthorityRef: authorityFor(providerContext) };
    const memory = new MemoryStatePortV02({
      initialTaskState: seed,
      initialControlVersion: providerContext.expectedControlVersion,
      initialEpoch: providerContext.expectedEpoch,
      initialAuthorityRef: authorityFor(providerContext),
    });
    const store = new DurableStore(baseDir);
    await store.init();
    const durable = new DurableStatePortV02({ store, initialControl });
    await durable.transition(seed, 0);
    await new StatePortStore(store).writeControl(providerContext.taskId, durable.controlSeed);

    const executor = createTestExecutorIdentityV02({ payloadDigest: actorPayloadDigest(providerContext) });
    const memoryClaim = await memory.claim(providerContext);
    const durableClaim = await durable.claim(providerContext);
    assert.deepEqual(durableClaim, memoryClaim, 'both ports must open the same provider claim');
    const memoryOutcome = outcomeFor(memoryClaim, await memory.beginAttempt(memoryClaim.claimId, executor));
    const durableOutcome = outcomeFor(durableClaim, await durable.beginAttempt(durableClaim.claimId, executor));
    assert.equal(durableOutcome.receiptDigest, memoryOutcome.receiptDigest, 'both ports must be handed the same receipt');
    assert.equal(memoryOutcome.subjectKind === 'provider-request' ? memoryOutcome.observedUsage?.billableTokens : undefined, overCap.billableTokens, 'the receipt keeps the full observed usage');

    const settled = { outcome: 'settled', receiptId: memoryOutcome.receiptId };
    assert.deepEqual(await memory.recordOutcome(memoryOutcome), settled);
    assert.deepEqual(await durable.recordOutcome(durableOutcome), settled);

    const memoryTask = await memory.loadTask(providerContext.taskId);
    const durableTask = await durable.loadTask(providerContext.taskId);
    assert.deepEqual(durableTask, memoryTask, 'both ports must persist the same capped ledgers');
    for (const scope of ['task', 'run'] as const) {
      const limit = scope === 'task' ? 100_000 : 50_000;
      const tokens = durableTask?.budgetLedgers?.find(ledger => ledger.scope === scope && ledger.kind === 'tokens');
      assert.equal(tokens?.consumed, limit, `${scope} tokens settle at the ledger limit, never above it`);
      assert.equal(tokens?.reservations.length, 0);
    }
    const stored = await new StatePortStore(store).readOutcome(providerContext.taskId, memoryOutcome.receiptId);
    assert.deepEqual(stored?.subjectKind === 'provider-request' ? stored.observedUsage : undefined, overCap, 'the durable journal keeps the full observed usage');

    // The exhausted ledger refuses the next reservation identically on both ports.
    const next = createTestProviderAdmissionContextV02({
      taskId: providerContext.taskId,
      runId: providerContext.runId,
      providerRequest: createTestProviderRequest({ providerRequestId: 'req-prov-overcap-next', taskId: providerContext.taskId, runId: providerContext.runId }),
      expectedControlVersion: memory.getJournalSnapshot().controlVersion,
    });
    assert.deepEqual(await memory.claim(next), NEUTRAL_CLAIM_RECEIPT_V02, 'the memory port must refuse the next reservation');
    assert.deepEqual(await durable.claim(next), NEUTRAL_CLAIM_RECEIPT_V02, 'the durable port must refuse the next reservation');
    assert.equal(memory.getLedgers().find(ledger => ledger.scope === 'task' && ledger.kind === 'tokens')?.consumed, 100_000);
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('parity: fenceClaimRecipient proves the same unattempted fence on both ports', async () => {
  await withBoth(async pair => {
    const memoryClaim = await pair.memory.claim(context);
    const durableClaim = await pair.durable.claim(context);
    const recipient = createTestExecutorIdentityV02({ payloadDigest: context.actionDigest });
    assert.equal(await pair.memory.setTaskControl(context.taskId, 'paused', 'pause-parity-fence-001'), true);
    assert.equal(await pair.durable.setTaskControl(context.taskId, 'paused', 'pause-parity-fence-001'), true);

    const memoryFence = await pair.memory.fenceClaimRecipient(memoryClaim.claimId, recipient);
    const durableFence = await pair.durable.fenceClaimRecipient(durableClaim.claimId, recipient);
    assertFenceParity(memoryFence, durableFence);
    assertParity(pair);

    assert.deepEqual(await pair.memory.fenceClaimRecipient(memoryClaim.claimId, recipient), memoryFence, 'a replayed fence must return the stored proof');
    assert.deepEqual(await pair.durable.fenceClaimRecipient(durableClaim.claimId, recipient), durableFence, 'a replayed fence must return the stored proof');

    const other = createTestExecutorIdentityV02({ processIncarnation: 'proc-200', payloadDigest: context.actionDigest });
    assert.equal(await pair.memory.fenceClaimRecipient(memoryClaim.claimId, other), null, 'a different incarnation must be refused');
    assert.equal(await pair.durable.fenceClaimRecipient(durableClaim.claimId, other), null, 'a different incarnation must be refused');
  });
});

test('parity: fenceAttemptRecipient fences an uncertain attempt with the same proof', async () => {
  await withBoth(async pair => {
    const memoryClaim = await pair.memory.claim(context);
    const durableClaim = await pair.durable.claim(context);
    const executor = createTestExecutorIdentityV02({ payloadDigest: context.actionDigest });
    const memoryAttempt = await pair.memory.beginAttempt(memoryClaim.claimId, executor);
    const durableAttempt = await pair.durable.beginAttempt(durableClaim.claimId, executor);
    const memoryOutcome = createTestRepositoryOutcomeReceiptV02(memoryClaim, memoryAttempt, context, { outcome: 'uncertain' });
    const durableOutcome = createTestRepositoryOutcomeReceiptV02(durableClaim, durableAttempt, context, { outcome: 'uncertain' });

    const recorded = { outcome: 'uncertain', receiptId: memoryOutcome.receiptId };
    assert.deepEqual(await pair.memory.recordOutcome(memoryOutcome), recorded);
    assert.deepEqual(await pair.durable.recordOutcome(durableOutcome), recorded);
    assert.equal(await pair.memory.setTaskControl(context.taskId, 'paused', 'pause-parity-fence-002'), true);
    assert.equal(await pair.durable.setTaskControl(context.taskId, 'paused', 'pause-parity-fence-002'), true);

    assert.equal(await pair.memory.fenceClaimRecipient(memoryClaim.claimId, executor), null, 'an attempted claim must not be fenced as unattempted');
    assert.equal(await pair.durable.fenceClaimRecipient(durableClaim.claimId, executor), null, 'an attempted claim must not be fenced as unattempted');

    const memoryFence = await pair.memory.fenceAttemptRecipient(memoryClaim.claimId, executor);
    const durableFence = await pair.durable.fenceAttemptRecipient(durableClaim.claimId, executor);
    assertFenceParity(memoryFence, durableFence);
    assertParity(pair);
  });
});

test('parity: R3 L47 patch settlement via recordOutcome, reconcileObservedOutcome, and reconcileUncertain invalidates identical evidence sets', async () => {
  const { computeCanonicalSha256 } = await import('../../../src/contracts/foundation/uc03.ts');
  const { createBaselineEvidenceStore } = await import('../../../src/persistence/adapters/baseline-evidence-store.ts');
  const { DurableReviewEvidenceStore } = await import('../../../src/persistence/adapters/review-evidence-store.ts');
  const { reviewSafeReference } = await import('../../../src/persistence/adapters/state-port-v02-evidence-revisions.ts');
  const {
    createTestBaselineEvidenceCandidateV02,
    createTestObservedReconciliationReceiptV02,
    createTestRepositoryAdmissionContextV02,
    createTestReviewObservationFixtureV02,
    createTestUncertainReconciliationReceiptV02,
  } = await import('../support/uc03/state-fixtures.ts');

  const patchCtx = createTestRepositoryAdmissionContextV02();
  const baseCandidate = createTestBaselineEvidenceCandidateV02({
    taskId: patchCtx.taskId,
    workspaceId: patchCtx.workspaceId,
    repositoryId: patchCtx.repositoryId,
    repositorySnapshotDigest: patchCtx.canonicalRevision,
  });
  const reviewR0 = createTestReviewObservationFixtureV02({
    taskId: patchCtx.taskId,
    runId: patchCtx.runId,
    workspaceId: patchCtx.workspaceId,
    repositoryId: patchCtx.repositoryId,
    headRevisionDigest: patchCtx.canonicalRevision,
  });

  // 1. Direct recordOutcome patch settlement parity
  const baseDir1 = mkdtempSync(join(tmpdir(), 'uc03-parity-ev-1-'));
  try {
    const store = new DurableStore(baseDir1);
    await store.init();
    const baselineStore = createBaselineEvidenceStore({ store });
    const reviewStore = new DurableReviewEvidenceStore(baseDir1);
    await baselineStore.persist({ content: baseCandidate, contentDigest: computeCanonicalSha256(baseCandidate) });
    await reviewStore.persistObservation(reviewR0);

    const memory = new MemoryStatePortV02({
      initialTaskState: createTestAdmissionTaskStateV02(patchCtx),
      initialControlVersion: patchCtx.expectedControlVersion,
      initialEpoch: patchCtx.expectedEpoch,
      initialAuthorityRef: patchCtx.policyAuthorityRef,
      initialBaselineEvidence: [baseCandidate],
      initialReviewObservations: [reviewR0],
    });
    const durable = new DurableStatePortV02({
      store,
      initialControl: { controlVersion: patchCtx.expectedControlVersion, epoch: patchCtx.expectedEpoch, activeAuthorityRef: patchCtx.policyAuthorityRef },
      evidenceStores: { baselineBaseDir: baseDir1, reviewBaseDir: baseDir1 },
    });
    await durable.transition(createTestAdmissionTaskStateV02(patchCtx), 0);

    const mClaim = await memory.claim(patchCtx);
    const dClaim = await durable.claim(patchCtx);
    const exec = createTestExecutorIdentityV02({ payloadDigest: patchCtx.actionDigest });
    const mOut = createTestRepositoryOutcomeReceiptV02(mClaim, await memory.beginAttempt(mClaim.claimId, exec), patchCtx);
    const dOut = createTestRepositoryOutcomeReceiptV02(dClaim, await durable.beginAttempt(dClaim.claimId, exec), patchCtx);

    assert.deepEqual(await memory.recordOutcome(mOut), await durable.recordOutcome(dOut));
    assert.deepEqual(await durable.loadTask(patchCtx.taskId), await memory.loadTask(patchCtx.taskId));
    assert.deepEqual(await durable.readInvalidatedEvidence(dClaim.claimId), await memory.readInvalidatedEvidence(mClaim.claimId));
    assert.deepEqual(await durable.readSettlementInvalidation(dClaim.claimId), await memory.readSettlementInvalidation(mClaim.claimId));
    assert.deepEqual(await memory.readInvalidatedEvidence(mClaim.claimId), await durable.readInvalidatedEvidence(dClaim.claimId));
    assert.ok((await durable.readInvalidatedEvidence(dClaim.claimId)).length === 2);

    // Replay yields zero changes on both ports.
    assert.deepEqual(await memory.recordOutcome(mOut), await durable.recordOutcome(dOut));
    assert.deepEqual(await durable.readInvalidatedEvidence(dClaim.claimId), await memory.readInvalidatedEvidence(mClaim.claimId));
  } finally {
    rmSync(baseDir1, { recursive: true, force: true });
  }

  // 2. reconcileObservedOutcome & reconcileUncertain parity
  const baseDir2 = mkdtempSync(join(tmpdir(), 'uc03-parity-ev-2-'));
  try {
    const store = new DurableStore(baseDir2);
    await store.init();
    const reviewStore = new DurableReviewEvidenceStore(baseDir2);
    await reviewStore.persistObservation(reviewR0);
    const r0Ref = reviewSafeReference(reviewR0.observationDigest);
    assert.ok(r0Ref);

    const initial = createTestAdmissionTaskStateV02(patchCtx);
    const seeded: TaskState = { ...initial, evidenceRefs: [...initial.evidenceRefs, r0Ref.reference] };
    const memory = new MemoryStatePortV02({
      initialTaskState: seeded,
      initialControlVersion: patchCtx.expectedControlVersion,
      initialEpoch: patchCtx.expectedEpoch,
      initialAuthorityRef: patchCtx.policyAuthorityRef,
      initialReviewObservations: [reviewR0],
    });
    const durable = new DurableStatePortV02({
      store,
      initialControl: { controlVersion: patchCtx.expectedControlVersion, epoch: patchCtx.expectedEpoch, activeAuthorityRef: patchCtx.policyAuthorityRef },
      evidenceStores: { baselineBaseDir: baseDir2, reviewBaseDir: baseDir2 },
    });
    await durable.transition(seeded, 0);

    const mClaim = await memory.claim(patchCtx);
    const dClaim = await durable.claim(patchCtx);
    const exec = createTestExecutorIdentityV02({ payloadDigest: patchCtx.actionDigest });
    const mAtt = await memory.beginAttempt(mClaim.claimId, exec);
    const dAtt = await durable.beginAttempt(dClaim.claimId, exec);
    const mUnc = createTestRepositoryOutcomeReceiptV02(mClaim, mAtt, patchCtx, { outcome: 'uncertain' });
    const dUnc = createTestRepositoryOutcomeReceiptV02(dClaim, dAtt, patchCtx, { outcome: 'uncertain' });
    assert.deepEqual(await memory.recordOutcome(mUnc), await durable.recordOutcome(dUnc));
    assert.deepEqual(await memory.readInvalidatedEvidence(mClaim.claimId), []);
    assert.deepEqual(await durable.readInvalidatedEvidence(dClaim.claimId), []);

    assert.equal(await memory.setTaskControl(patchCtx.taskId, 'paused', 'hold-parity-ev'), true);
    assert.equal(await durable.setTaskControl(patchCtx.taskId, 'paused', 'hold-parity-ev'), true);
    await memory.fenceAttemptRecipient(mClaim.claimId, exec);
    await durable.fenceAttemptRecipient(dClaim.claimId, exec);

    const targetRev = 'sha256:4444444444444444444444444444444444444444444444444444444444444444';
    const acct = [{ reference: 'acct-parity-ev', digest: computeCanonicalSha256('acct-parity-ev') }];
    const mEv = {
      predecessorReceiptId: mUnc.receiptId,
      effectEvidenceRef: {
        reference: 'eff-parity-ev',
        digest: computeCanonicalSha256({
          schemaVersion: 'uc03-observed-patch-recovery/0.2-draft',
          predecessorReceiptId: mUnc.receiptId,
          observedRevisionDigest: targetRev,
          invalidatedEvidence: [],
          accountingEvidenceRefs: acct,
        }),
      },
      accountingEvidenceRefs: acct,
      observedRevisionDigest: targetRev,
      invalidatedEvidence: [],
    };
    const dEv = {
      predecessorReceiptId: dUnc.receiptId,
      effectEvidenceRef: {
        reference: 'eff-parity-ev',
        digest: computeCanonicalSha256({
          schemaVersion: 'uc03-observed-patch-recovery/0.2-draft',
          predecessorReceiptId: dUnc.receiptId,
          effectConfirmation: true,
          observedRevisionDigest: targetRev,
          invalidatedEvidence: [],
          accountingEvidenceRefs: acct,
        }),
      },
      accountingEvidenceRefs: acct,
      observedRevisionDigest: targetRev,
      invalidatedEvidence: [],
    };
    assert.equal(await memory.publishRecoveryEvidence(mEv), true);
    assert.equal(await durable.publishRecoveryEvidence(patchCtx.taskId, dEv), true);
    const mTask = await memory.loadTask(patchCtx.taskId);
    const dTask = await durable.loadTask(patchCtx.taskId);
    assert.ok(mTask && dTask);
    const mRec = createTestUncertainReconciliationReceiptV02(mUnc, mClaim, mAtt, patchCtx, {
      disposition: 'observed-and-accounted',
      effectEvidenceRef: mEv.effectEvidenceRef,
      accountingEvidenceRefs: mEv.accountingEvidenceRefs,
      evidenceRefs: [mEv.effectEvidenceRef, ...mEv.accountingEvidenceRefs],
      expectedCurrentTaskStateVersion: mTask.stateVersion,
      expectedCurrentControlVersion: memory.getJournalSnapshot().controlVersion,
    });
    const dRec = createTestUncertainReconciliationReceiptV02(dUnc, dClaim, dAtt, patchCtx, {
      disposition: 'observed-and-accounted',
      effectEvidenceRef: dEv.effectEvidenceRef,
      accountingEvidenceRefs: dEv.accountingEvidenceRefs,
      evidenceRefs: [dEv.effectEvidenceRef, ...dEv.accountingEvidenceRefs],
      expectedCurrentTaskStateVersion: dTask.stateVersion,
      expectedCurrentControlVersion: durable.readControlHead(patchCtx.taskId)?.controlVersion ?? 0,
    });
    assert.deepEqual(await memory.reconcileUncertain(mRec, true), await durable.reconcileUncertain(dRec, true));
    assert.deepEqual(await durable.loadTask(patchCtx.taskId), await memory.loadTask(patchCtx.taskId));
    assert.deepEqual(await durable.readInvalidatedEvidence(dClaim.claimId), await memory.readInvalidatedEvidence(mClaim.claimId));
    assert.deepEqual(await memory.readInvalidatedEvidence(mClaim.claimId), [r0Ref]);
  } finally {
    rmSync(baseDir2, { recursive: true, force: true });
  }

  // 3. reconcileObservedOutcome parity
  const baseDir3 = mkdtempSync(join(tmpdir(), 'uc03-parity-ev-3-'));
  try {
    const store = new DurableStore(baseDir3);
    await store.init();
    const reviewStore = new DurableReviewEvidenceStore(baseDir3);
    await reviewStore.persistObservation(reviewR0);
    const r0Ref = reviewSafeReference(reviewR0.observationDigest);
    assert.ok(r0Ref);

    const initial = createTestAdmissionTaskStateV02(patchCtx);
    const seeded: TaskState = { ...initial, evidenceRefs: [...initial.evidenceRefs, r0Ref.reference] };
    const memory = new MemoryStatePortV02({
      initialTaskState: seeded,
      initialControlVersion: patchCtx.expectedControlVersion,
      initialEpoch: patchCtx.expectedEpoch,
      initialAuthorityRef: patchCtx.policyAuthorityRef,
      initialReviewObservations: [reviewR0],
    });
    const durable = new DurableStatePortV02({
      store,
      initialControl: { controlVersion: patchCtx.expectedControlVersion, epoch: patchCtx.expectedEpoch, activeAuthorityRef: patchCtx.policyAuthorityRef },
      evidenceStores: { baselineBaseDir: baseDir3, reviewBaseDir: baseDir3 },
    });
    await durable.transition(seeded, 0);

    const mClaim = await memory.claim(patchCtx);
    const dClaim = await durable.claim(patchCtx);
    const exec = createTestExecutorIdentityV02({ payloadDigest: patchCtx.actionDigest });
    const mAtt = await memory.beginAttempt(mClaim.claimId, exec);
    const dAtt = await durable.beginAttempt(dClaim.claimId, exec);

    const mPrior = await memory.loadTask(patchCtx.taskId);
    const dPrior = await durable.loadTask(patchCtx.taskId);
    assert.ok(mPrior && dPrior);
    memory.getUnderlying().internalSetTask({ ...mPrior, node: 'Repair' });
    await seedStatePortV02(store, patchCtx.taskId, [{ record: { kind: 'task' }, value: { ...dPrior, node: 'Repair' } }]);

    const mOut = createTestRepositoryOutcomeReceiptV02(mClaim, mAtt, patchCtx);
    const dOut = createTestRepositoryOutcomeReceiptV02(dClaim, dAtt, patchCtx);
    assert.deepEqual(await memory.recordOutcome(mOut), { outcome: 'recorded-unsettled', receiptId: mOut.receiptId });
    assert.deepEqual(await durable.recordOutcome(dOut), { outcome: 'recorded-unsettled', receiptId: dOut.receiptId });

    const observedRev = mOut.observedResultRevisionDigest;
    assert.ok(observedRev);
    memory.getUnderlying().internalSetTask({ ...mPrior, repositoryRevisionDigest: observedRev });
    await seedStatePortV02(store, patchCtx.taskId, [{ record: { kind: 'task' }, value: { ...dPrior, repositoryRevisionDigest: observedRev } }]);

    const mRecon = createTestObservedReconciliationReceiptV02(mOut, mClaim, mAtt, patchCtx, {
      expectedCurrentTaskStateVersion: mPrior.stateVersion,
      expectedCurrentControlVersion: memory.getJournalSnapshot().controlVersion,
    });
    const dRecon = createTestObservedReconciliationReceiptV02(dOut, dClaim, dAtt, patchCtx, {
      expectedCurrentTaskStateVersion: dPrior.stateVersion,
      expectedCurrentControlVersion: durable.readControlHead(patchCtx.taskId)?.controlVersion ?? 0,
    });
    assert.deepEqual(await memory.reconcileObservedOutcome(mRecon), await durable.reconcileObservedOutcome(dRecon));
    assert.deepEqual(await durable.loadTask(patchCtx.taskId), await memory.loadTask(patchCtx.taskId));
    assert.deepEqual(await durable.readInvalidatedEvidence(dClaim.claimId), await memory.readInvalidatedEvidence(mClaim.claimId));
    assert.deepEqual(await memory.readInvalidatedEvidence(mClaim.claimId), [r0Ref]);
  } finally {
    rmSync(baseDir3, { recursive: true, force: true });
  }
});

test('parity: readOpenOutcome matches across attempting, uncertain, settled, absent, and unsafe states', async () => {
  await withBoth(async pair => {
    assert.equal(await pair.memory.readOpenOutcome('missing-attempt'), null);
    assert.equal(await pair.durable.readOpenOutcome('missing-attempt'), null);
    assert.equal(await pair.memory.readOpenOutcome('../bad'), null);
    assert.equal(await pair.durable.readOpenOutcome('../bad'), null);

    const memoryClaim = await pair.memory.claim(context);
    const durableClaim = await pair.durable.claim(context);
    const executor = createTestExecutorIdentityV02({ payloadDigest: context.actionDigest });
    const memoryAttempt = await pair.memory.beginAttempt(memoryClaim.claimId, executor);
    const durableAttempt = await pair.durable.beginAttempt(durableClaim.claimId, executor);

    assert.equal(await pair.memory.readOpenOutcome(memoryAttempt.attemptId), null);
    assert.equal(await pair.durable.readOpenOutcome(durableAttempt.attemptId), null);

    const memoryOutcome = createTestRepositoryOutcomeReceiptV02(memoryClaim, memoryAttempt, context, { outcome: 'uncertain' });
    const durableOutcome = createTestRepositoryOutcomeReceiptV02(durableClaim, durableAttempt, context, { outcome: 'uncertain' });
    assert.equal((await pair.memory.recordOutcome(memoryOutcome)).outcome, 'uncertain');
    assert.equal((await pair.durable.recordOutcome(durableOutcome)).outcome, 'uncertain');

    const memoryLookup = await pair.memory.readOpenOutcome(memoryAttempt.attemptId);
    const durableLookup = await pair.durable.readOpenOutcome(durableAttempt.attemptId);
    assert.ok(memoryLookup && durableLookup, 'both ports must return the uncertain open outcome lookup');
    assert.deepEqual(durableLookup, memoryLookup, 'both ports must return identical uncertain open outcome lookups');

    assert.equal(await pair.memory.setTaskControl(context.taskId, 'paused', 'pause-parity-open-001'), true);
    assert.equal(await pair.durable.setTaskControl(context.taskId, 'paused', 'pause-parity-open-001'), true);
    const memoryFence = await pair.memory.fenceAttemptRecipient(memoryClaim.claimId, executor);
    const durableFence = await pair.durable.fenceAttemptRecipient(durableClaim.claimId, executor);
    assertFenceParity(memoryFence, durableFence);

    const task = await pair.durable.loadTask(context.taskId);
    assert.ok(task && memoryFence && durableFence);
    const snap = snapshotOf(pair);
    const makeRecon = (outcome: typeof memoryOutcome, claim: typeof memoryClaim, attempt: typeof memoryAttempt, fence: typeof memoryFence) =>
      createTestUncertainReconciliationReceiptV02(outcome, claim, attempt, context, {
        disposition: 'proven-not-dispatched',
        fencedRecipientIdentity: fence.recipientIdentity,
        fencingGeneration: fence.fencingGeneration,
        fencingProof: fence.proofRef,
        adapterEvidenceRefs: fence.adapterEvidenceRefs,
        evidenceRefs: [...fence.adapterEvidenceRefs, fence.proofRef],
        expectedCurrentTaskStateVersion: task.stateVersion,
        expectedCurrentControlVersion: snap.controlVersion,
      });
    assert.equal((await pair.memory.reconcileUncertain(makeRecon(memoryOutcome, memoryClaim, memoryAttempt, memoryFence))).outcome, 'settled');
    assert.equal((await pair.durable.reconcileUncertain(makeRecon(durableOutcome, durableClaim, durableAttempt, durableFence))).outcome, 'settled');
    assert.equal(await pair.memory.readOpenOutcome(memoryAttempt.attemptId), null);
    assert.equal(await pair.durable.readOpenOutcome(durableAttempt.attemptId), null);
    assertParity(pair);
  });
});

test('parity: readOpenOutcome returns identical observed-unsettled lookups until reconciled to settled', async () => {
  const patchCtx = createTestRepositoryAdmissionContextV02();
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-parity-open-unsettled-'));
  try {
    const seed = createTestAdmissionTaskStateV02(patchCtx);
    const memory = new MemoryStatePortV02({
      initialTaskState: seed,
      initialControlVersion: patchCtx.expectedControlVersion,
      initialEpoch: patchCtx.expectedEpoch,
      initialAuthorityRef: patchCtx.policyAuthorityRef,
    });
    const store = new DurableStore(baseDir);
    await store.init();
    const durable = new DurableStatePortV02({
      store,
      taskId: patchCtx.taskId,
      initialControl: { controlVersion: patchCtx.expectedControlVersion, epoch: patchCtx.expectedEpoch, activeAuthorityRef: patchCtx.policyAuthorityRef },
    });
    await durable.transition(seed, 0);

    const executor = createTestExecutorIdentityV02({ payloadDigest: patchCtx.actionDigest });
    const memoryClaim = await memory.claim(patchCtx);
    const durableClaim = await durable.claim(patchCtx);
    const memoryAttempt = await memory.beginAttempt(memoryClaim.claimId, executor);
    const durableAttempt = await durable.beginAttempt(durableClaim.claimId, executor);

    const postBeginTask = await durable.loadTask(patchCtx.taskId);
    assert.ok(postBeginTask);
    memory.getUnderlying().internalSetTask({ ...postBeginTask, node: 'Repair' });
    await seedStatePortV02(durable.store, patchCtx.taskId, [{ record: { kind: 'task' }, value: { ...postBeginTask, node: 'Repair' } }]);

    const memoryOutcome = createTestRepositoryOutcomeReceiptV02(memoryClaim, memoryAttempt, patchCtx, { outcome: 'observed' });
    const durableOutcome = createTestRepositoryOutcomeReceiptV02(durableClaim, durableAttempt, patchCtx, { outcome: 'observed' });
    const observedRev = memoryOutcome.observedResultRevisionDigest;
    assert.ok(observedRev);
    assert.deepEqual(await memory.recordOutcome(memoryOutcome), { outcome: 'recorded-unsettled', receiptId: memoryOutcome.receiptId });
    assert.deepEqual(await durable.recordOutcome(durableOutcome), { outcome: 'recorded-unsettled', receiptId: durableOutcome.receiptId });

    const memoryLookup = await memory.readOpenOutcome(memoryAttempt.attemptId);
    const durableLookup = await durable.readOpenOutcome(durableAttempt.attemptId);
    assert.ok(memoryLookup && durableLookup);
    assert.equal(memoryLookup.status, 'observed-unsettled');
    assert.deepEqual(durableLookup, memoryLookup, 'both ports must return identical observed-unsettled lookups');

    memory.getUnderlying().internalSetTask({ ...postBeginTask, node: 'Patch', repositoryRevisionDigest: observedRev });
    await seedStatePortV02(durable.store, patchCtx.taskId, [{ record: { kind: 'task' }, value: { ...postBeginTask, node: 'Patch', repositoryRevisionDigest: observedRev } }]);
    const controlVersion = memory.getJournalSnapshot().controlVersion;
    assert.equal(
      (
        await memory.reconcileObservedOutcome(
          createTestObservedReconciliationReceiptV02(memoryOutcome, memoryClaim, memoryAttempt, patchCtx, {
            expectedCurrentTaskStateVersion: postBeginTask.stateVersion,
            expectedCurrentControlVersion: controlVersion,
          }),
        )
      ).outcome,
      'settled',
    );
    assert.equal(
      (
        await durable.reconcileObservedOutcome(
          createTestObservedReconciliationReceiptV02(durableOutcome, durableClaim, durableAttempt, patchCtx, {
            expectedCurrentTaskStateVersion: postBeginTask.stateVersion,
            expectedCurrentControlVersion: controlVersion,
          }),
        )
      ).outcome,
      'settled',
    );
    assert.equal(await memory.readOpenOutcome(memoryAttempt.attemptId), null);
    assert.equal(await durable.readOpenOutcome(durableAttempt.attemptId), null);
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('parity: confirmDispatch transitions attempting -> dispatched identically, blocks concurrent admission, and replays cleanly under hold', async () => {
  await withBoth(async pair => {
    const memoryClaim = await pair.memory.claim(context);
    const durableClaim = await pair.durable.claim(context);
    const executor = createTestExecutorIdentityV02({ payloadDigest: context.actionDigest });
    const memoryAttempt = await pair.memory.beginAttempt(memoryClaim.claimId, executor);
    const durableAttempt = await pair.durable.beginAttempt(durableClaim.claimId, executor);
    assert.deepEqual(durableAttempt, memoryAttempt);

    const request = {
      claimId: durableClaim.claimId,
      attemptId: durableAttempt.attemptId,
      payloadDigest: context.actionDigest,
      expectedControlVersion: durableAttempt.postBeginControlVersion,
      expectedEpoch: durableAttempt.epoch,
    } as const;
    const durableFirst = await pair.durable.confirmDispatch(request);
    const memoryFirst = await pair.memory.confirmDispatch(request);
    assert.equal(durableFirst.outcome, 'dispatched');
    assert.equal(memoryFirst.outcome, 'dispatched');
    assert.deepEqual(durableFirst, memoryFirst);
    assertParity(pair);

    // Concurrent admission is blocked by dispatched state on both ports.
    const next = createTestRepositoryCommandAdmissionContextV02({
      action: createTestAction({ actionId: 'act-parity-dispatched-next' }),
      reservationRefs: ['res-parity-dispatched-next'],
      expectedControlVersion: snapshotOf(pair).controlVersion,
    });
    assert.deepEqual(await pair.memory.claim(next), NEUTRAL_CLAIM_RECEIPT_V02);
    assert.deepEqual(await pair.durable.claim(next), NEUTRAL_CLAIM_RECEIPT_V02);

    // Post-dispatch pause preserves hold on idempotent replay.
    assert.equal(await pair.memory.setTaskControl(context.taskId, 'paused', 'pause-parity-dispatch-001'), true);
    assert.equal(await pair.durable.setTaskControl(context.taskId, 'paused', 'pause-parity-dispatch-001'), true);
    const durableReplay = await pair.durable.confirmDispatch(request);
    const memoryReplay = await pair.memory.confirmDispatch(request);
    assert.equal(durableReplay.outcome, 'already-dispatched');
    assert.equal(memoryReplay.outcome, 'already-dispatched');
    assert.deepEqual(durableReplay, memoryReplay);
    assertParity(pair);
  });
});

test('parity: dispatched attempt supports uncertain recordOutcome, readOpenOutcome, fenceAttemptRecipient, and reconcileUncertain identically', async () => {
  await withBoth(async pair => {
    const memoryClaim = await pair.memory.claim(context);
    const durableClaim = await pair.durable.claim(context);
    const executor = createTestExecutorIdentityV02({ payloadDigest: context.actionDigest });
    const memoryAttempt = await pair.memory.beginAttempt(memoryClaim.claimId, executor);
    const durableAttempt = await pair.durable.beginAttempt(durableClaim.claimId, executor);

    const request = {
      claimId: durableClaim.claimId,
      attemptId: durableAttempt.attemptId,
      payloadDigest: context.actionDigest,
      expectedControlVersion: durableAttempt.postBeginControlVersion,
      expectedEpoch: durableAttempt.epoch,
    } as const;
    assert.equal((await pair.memory.confirmDispatch(request)).outcome, 'dispatched');
    assert.equal((await pair.durable.confirmDispatch(request)).outcome, 'dispatched');
    assert.equal(await pair.memory.readOpenOutcome(memoryAttempt.attemptId), null);
    assert.equal(await pair.durable.readOpenOutcome(durableAttempt.attemptId), null);

    const memoryOutcome = createTestRepositoryOutcomeReceiptV02(memoryClaim, memoryAttempt, context, { outcome: 'uncertain' });
    const durableOutcome = createTestRepositoryOutcomeReceiptV02(durableClaim, durableAttempt, context, { outcome: 'uncertain' });
    assert.deepEqual(await pair.durable.recordOutcome(durableOutcome), await pair.memory.recordOutcome(memoryOutcome));
    assert.deepEqual(await pair.durable.readOpenOutcome(durableAttempt.attemptId), await pair.memory.readOpenOutcome(memoryAttempt.attemptId));

    assert.equal(await pair.memory.setTaskControl(context.taskId, 'paused', 'pause-parity-dispatch-recon-001'), true);
    assert.equal(await pair.durable.setTaskControl(context.taskId, 'paused', 'pause-parity-dispatch-recon-001'), true);
    const memoryFence = await pair.memory.fenceAttemptRecipient(memoryClaim.claimId, executor);
    const durableFence = await pair.durable.fenceAttemptRecipient(durableClaim.claimId, executor);
    assertFenceParity(memoryFence, durableFence);

    const task = await pair.durable.loadTask(context.taskId);
    assert.ok(task && memoryFence && durableFence);
    const snap = snapshotOf(pair);
    const recon = createTestUncertainReconciliationReceiptV02(durableOutcome, durableClaim, durableAttempt, context, {
      disposition: 'proven-not-dispatched',
      fencedRecipientIdentity: durableFence.recipientIdentity,
      fencingGeneration: durableFence.fencingGeneration,
      fencingProof: durableFence.proofRef,
      adapterEvidenceRefs: durableFence.adapterEvidenceRefs,
      evidenceRefs: [...durableFence.adapterEvidenceRefs, durableFence.proofRef],
      expectedCurrentTaskStateVersion: task.stateVersion,
      expectedCurrentControlVersion: snap.controlVersion,
    });
    assert.deepEqual(await pair.durable.reconcileUncertain(recon), { outcome: 'conflict', receiptId: recon.reconciliationId }, 'confirmed dispatch must refuse proven-not-dispatched');
    assert.deepEqual(await pair.memory.reconcileUncertain(recon), { outcome: 'conflict', receiptId: recon.reconciliationId }, 'memory oracle must refuse proven-not-dispatched');
    assertParity(pair);

    // Reservations, active claim, hold, and open outcome remain intact on both ports.
    const durableTimeout = (await pair.durable.loadTask(context.taskId))?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'timeoutMs');
    const memoryTimeout = (await pair.memory.loadTask(context.taskId))?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'timeoutMs');
    assert.equal(durableTimeout?.consumed, 0);
    assert.equal(durableTimeout?.reservations.length, 1);
    assert.deepEqual(durableTimeout, memoryTimeout);
    assert.equal(snapshotOf(pair).activeClaimId, durableClaim.claimId);
    assert.equal(snapshotOf(pair).holdRef, 'pause-parity-dispatch-recon-001');
    assert.ok(await pair.durable.readOpenOutcome(durableAttempt.attemptId));
    assert.ok(await pair.memory.readOpenOutcome(memoryAttempt.attemptId));
  });

  // Never-confirmed control: beginAttempt without confirmDispatch still releases valid proven-not-dispatched.
  await withBoth(async pair => {
    const memoryClaim = await pair.memory.claim(context);
    const durableClaim = await pair.durable.claim(context);
    const executor = createTestExecutorIdentityV02({ payloadDigest: context.actionDigest });
    const memoryAttempt = await pair.memory.beginAttempt(memoryClaim.claimId, executor);
    const durableAttempt = await pair.durable.beginAttempt(durableClaim.claimId, executor);

    const memoryOutcome = createTestRepositoryOutcomeReceiptV02(memoryClaim, memoryAttempt, context, { outcome: 'uncertain' });
    const durableOutcome = createTestRepositoryOutcomeReceiptV02(durableClaim, durableAttempt, context, { outcome: 'uncertain' });
    assert.deepEqual(await pair.durable.recordOutcome(durableOutcome), await pair.memory.recordOutcome(memoryOutcome));

    assert.equal(await pair.memory.setTaskControl(context.taskId, 'paused', 'pause-parity-never-confirmed-001'), true);
    assert.equal(await pair.durable.setTaskControl(context.taskId, 'paused', 'pause-parity-never-confirmed-001'), true);
    const memoryFence = await pair.memory.fenceAttemptRecipient(memoryClaim.claimId, executor);
    const durableFence = await pair.durable.fenceAttemptRecipient(durableClaim.claimId, executor);
    assertFenceParity(memoryFence, durableFence);

    const task = await pair.durable.loadTask(context.taskId);
    assert.ok(task && memoryFence && durableFence);
    const snap = snapshotOf(pair);
    const recon = createTestUncertainReconciliationReceiptV02(durableOutcome, durableClaim, durableAttempt, context, {
      disposition: 'proven-not-dispatched',
      fencedRecipientIdentity: durableFence.recipientIdentity,
      fencingGeneration: durableFence.fencingGeneration,
      fencingProof: durableFence.proofRef,
      adapterEvidenceRefs: durableFence.adapterEvidenceRefs,
      evidenceRefs: [...durableFence.adapterEvidenceRefs, durableFence.proofRef],
      expectedCurrentTaskStateVersion: task.stateVersion,
      expectedCurrentControlVersion: snap.controlVersion,
    });
    assert.deepEqual(await pair.durable.reconcileUncertain(recon), { outcome: 'settled', receiptId: recon.reconciliationId });
    assert.deepEqual(await pair.memory.reconcileUncertain(recon), { outcome: 'settled', receiptId: recon.reconciliationId });
    assertParity(pair);

    const durableTimeout = (await pair.durable.loadTask(context.taskId))?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'timeoutMs');
    const memoryTimeout = (await pair.memory.loadTask(context.taskId))?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'timeoutMs');
    assert.equal(durableTimeout?.consumed, 0);
    assert.equal(durableTimeout?.reservations.length, 0);
    assert.deepEqual(durableTimeout, memoryTimeout);
    assert.equal(snapshotOf(pair).activeClaimId, null);
  });
});
