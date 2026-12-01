/**
 * Differential harness: the durable UC-03 v0.2 state port must produce the same authoritative
 * results as the in-memory behavioural oracle for the same operation sequence.
 *
 * The memory port is exercised heavily elsewhere; the durable adapter is not. Each test below runs
 * one sequence against both ports and compares what each one reports, so a durable-only regression
 * (a record read from the wrong directory, a swapped identity field) fails here instead of shipping.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { journalSnapshotV02 } from '../../../src/approvals/control-v02.ts';
import { computeAttemptOutcomeDigest } from '../../../src/contracts/foundation/uc03/v02/attempt.ts';
import type { AttemptReceiptV02, ClaimReceiptV02, RepositoryAdmissionContextV02, TaskState } from '../../../src/contracts/foundation/uc03.ts';
import { DurableStatePortV02, NEUTRAL_CLAIM_RECEIPT_V02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import { actorPayloadDigest, authorityFor } from '../../../src/persistence/adapters/state-port-v02-admission.ts';
import { StatePortStore } from '../../../src/persistence/adapters/state-port-v02-storage.ts';
import type { FenceProofV02 } from '../../../src/persistence/adapters/state-port-v02-types.ts';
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
    await body({ memory, durable });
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

test('parity: both ports reload the same open claim, attempt and stored outcome', async () => {
  await withBoth(async pair => {
    assert.deepEqual(await pair.durable.readOpenOutcome(context.taskId), { outcome: 'absent' }, 'an idle task reports absence on the durable port');
    assert.deepEqual(await pair.memory.readOpenOutcome(context.taskId), { outcome: 'absent' }, 'an idle task reports absence on the memory port');

    const memoryClaim = await pair.memory.claim(context);
    const durableClaim = await pair.durable.claim(context);
    assert.notDeepEqual(memoryClaim, NEUTRAL_CLAIM_RECEIPT_V02, 'the fixture must open a claim');
    const executor = createTestExecutorIdentityV02({ payloadDigest: context.actionDigest });
    const memoryAttempt = await pair.memory.beginAttempt(memoryClaim.claimId, executor);
    const durableAttempt = await pair.durable.beginAttempt(durableClaim.claimId, executor);
    assert.deepEqual(await pair.durable.readOpenOutcome(context.taskId), { outcome: 'absent' }, 'an unattempted outcome reports absence on the durable port');
    assert.deepEqual(await pair.memory.readOpenOutcome(context.taskId), { outcome: 'absent' }, 'an unattempted outcome reports absence on the memory port');

    const memoryOutcome = createTestRepositoryOutcomeReceiptV02(memoryClaim, memoryAttempt, context, { outcome: 'uncertain' });
    const durableOutcome = createTestRepositoryOutcomeReceiptV02(durableClaim, durableAttempt, context, { outcome: 'uncertain' });
    assert.deepEqual(await pair.memory.recordOutcome(memoryOutcome), { outcome: 'uncertain', receiptId: memoryOutcome.receiptId });
    assert.deepEqual(await pair.durable.recordOutcome(durableOutcome), { outcome: 'uncertain', receiptId: durableOutcome.receiptId });

    const found = await pair.durable.readOpenOutcome(context.taskId);
    assert.equal(found.outcome, 'committed', 'an open uncertain claim is recoverable on the durable port');
    if (found.outcome !== 'committed') return;
    // The durable journal drops absent optional keys on write; the memory journal does not.
    const persisted = (value: unknown): unknown => JSON.parse(JSON.stringify(value));
    assert.deepEqual(
      found,
      { outcome: 'committed', admission: persisted(context), claim: durableClaim, attempt: durableAttempt, outcomeReceipt: durableOutcome },
      'the durable port returns its own exact records',
    );
    const memoryFound = await pair.memory.readOpenOutcome(context.taskId);
    assert.equal(memoryFound.outcome, 'committed', 'an open uncertain claim is recoverable on the memory port');
    if (memoryFound.outcome !== 'committed') return;
    assert.deepEqual(
      persisted(memoryFound),
      persisted({ outcome: 'committed', admission: context, claim: memoryClaim, attempt: memoryAttempt, outcomeReceipt: memoryOutcome }),
      'both ports report the same open-outcome shape',
    );
    assert.deepEqual(persisted(memoryFound), persisted(found), 'both ports return the identical persisted open outcome');
  });
});

test('parity: observed-unsettled repair patch at observedResultRevisionDigest is recoverable and settles on both ports', async () => {
  const patchContext = createTestRepositoryAdmissionContextV02();
  const patchSeed = createTestAdmissionTaskStateV02(patchContext);
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-parity-observed-patch-'));
  try {
    const memory = new MemoryStatePortV02({
      initialTaskState: patchSeed,
      initialControlVersion: patchContext.expectedControlVersion,
      initialEpoch: patchContext.expectedEpoch,
      initialAuthorityRef: patchContext.policyAuthorityRef,
    });
    const store = new DurableStore(baseDir);
    await store.init();
    const durable = new DurableStatePortV02({
      store,
      initialControl: { controlVersion: patchContext.expectedControlVersion, epoch: patchContext.expectedEpoch, activeAuthorityRef: patchContext.policyAuthorityRef },
    });
    await durable.transition(patchSeed, 0);

    const memoryClaim = await memory.claim(patchContext);
    const durableClaim = await durable.claim(patchContext);
    const executor = createTestExecutorIdentityV02({ payloadDigest: patchContext.actionDigest });
    const memoryAttempt = await memory.beginAttempt(memoryClaim.claimId, executor);
    const durableAttempt = await durable.beginAttempt(durableClaim.claimId, executor);
    const memoryAtAttempt = await memory.loadTask(patchContext.taskId);
    const durableAtAttempt = await durable.loadTask(patchContext.taskId);
    assert.ok(memoryAtAttempt && durableAtAttempt);

    const durableStore = new StatePortStore(store);
    memory.getUnderlying().internalSetTask({ ...memoryAtAttempt, node: 'Verify' });
    await durableStore.writeTask(patchContext.taskId, { ...durableAtAttempt, node: 'Verify' });

    const memoryOutcome = createTestRepositoryOutcomeReceiptV02(memoryClaim, memoryAttempt, patchContext);
    const durableOutcome = createTestRepositoryOutcomeReceiptV02(durableClaim, durableAttempt, patchContext);
    assert.deepEqual(await memory.recordOutcome(memoryOutcome), { outcome: 'recorded-unsettled', receiptId: memoryOutcome.receiptId });
    assert.deepEqual(await durable.recordOutcome(durableOutcome), { outcome: 'recorded-unsettled', receiptId: durableOutcome.receiptId });
    assert.ok(durableOutcome.observedResultRevisionDigest && memoryOutcome.observedResultRevisionDigest);

    // The task already sits at observedResultRevisionDigest (before Patch -> Verify settlement).
    memory.getUnderlying().internalSetTask({ ...memoryAtAttempt, repositoryRevisionDigest: memoryOutcome.observedResultRevisionDigest });
    await durableStore.writeTask(patchContext.taskId, { ...durableAtAttempt, repositoryRevisionDigest: durableOutcome.observedResultRevisionDigest });

    const durableFound = await durable.readOpenOutcome(patchContext.taskId);
    const memoryFound = await memory.readOpenOutcome(patchContext.taskId);
    assert.equal(durableFound.outcome, 'committed', 'durable readOpenOutcome must recover an observed-unsettled repair patch at observedResultRevisionDigest');
    assert.equal(memoryFound.outcome, 'committed', 'memory readOpenOutcome must recover an observed-unsettled repair patch at observedResultRevisionDigest');
    const persisted = (value: unknown): unknown => JSON.parse(JSON.stringify(value));
    assert.deepEqual(persisted(memoryFound), persisted(durableFound), 'both ports return the identical open outcome for an observed-unsettled repair patch');

    const memoryRecon = createTestObservedReconciliationReceiptV02(memoryOutcome, memoryClaim, memoryAttempt, patchContext, {
      expectedCurrentTaskStateVersion: memoryAtAttempt.stateVersion,
      expectedCurrentControlVersion: memory.getJournalSnapshot().controlVersion,
    });
    const durableControl = durable.getJournalSnapshot(patchContext.taskId) as { controlVersion: number };
    const durableRecon = createTestObservedReconciliationReceiptV02(durableOutcome, durableClaim, durableAttempt, patchContext, {
      expectedCurrentTaskStateVersion: durableAtAttempt.stateVersion,
      expectedCurrentControlVersion: durableControl.controlVersion,
    });
    assert.deepEqual(await memory.reconcileObservedOutcome(memoryRecon), { outcome: 'settled', receiptId: memoryRecon.reconciliationId });
    assert.deepEqual(await durable.reconcileObservedOutcome(durableRecon), { outcome: 'settled', receiptId: durableRecon.reconciliationId });
    assert.equal((await memory.loadTask(patchContext.taskId))?.node, 'Verify');
    assert.equal((await durable.loadTask(patchContext.taskId))?.node, 'Verify');
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('parity: a malformed task record rejects only the durable open-outcome lookup', async () => {
  await withBoth(async pair => {
    const executor = createTestExecutorIdentityV02({ payloadDigest: context.actionDigest });
    const memoryClaim = await pair.memory.claim(context);
    const memoryAttempt = await pair.memory.beginAttempt(memoryClaim.claimId, executor);
    await pair.memory.recordOutcome(createTestRepositoryOutcomeReceiptV02(memoryClaim, memoryAttempt, context, { outcome: 'uncertain' }));
    const durableClaim = await pair.durable.claim(context);
    const durableAttempt = await pair.durable.beginAttempt(durableClaim.claimId, executor);
    await pair.durable.recordOutcome(createTestRepositoryOutcomeReceiptV02(durableClaim, durableAttempt, context, { outcome: 'uncertain' }));

    assert.equal((await pair.durable.readOpenOutcome(context.taskId)).outcome, 'committed');
    assert.equal((await pair.memory.readOpenOutcome(context.taskId)).outcome, 'committed');

    // The durable store's task file is now malformed; the twin has no such file to damage.
    writeFileSync(join(dirname(pair.durable.store.getClaimPath(context.taskId, 'task')), 'v02', 'task.json'), '{"taskId":');
    await assert.rejects(pair.durable.readOpenOutcome(context.taskId), SyntaxError, 'A corrupt task record rejects rather than reporting absence');
    assert.equal((await pair.memory.readOpenOutcome(context.taskId)).outcome, 'committed', 'The twin keeps its valid journal');
  });
});
