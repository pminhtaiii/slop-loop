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
import { computeCanonicalSha256, type RepositoryAdmissionContextV02, type TaskState } from '../../../src/contracts/foundation/uc03.ts';
import { journalSnapshotV02 } from '../../../src/approvals/control-v02.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { DurableStatePortV02, NEUTRAL_CLAIM_RECEIPT_V02, NEUTRAL_OUTCOME_RECORD_RESULT_V02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import { fenceAttemptRecipient, fenceClaimRecipient } from '../../../src/persistence/adapters/state-port-v02-control.ts';
import { StatePortStore } from '../../../src/persistence/adapters/state-port-v02-storage.ts';
import { readOpenOutcome } from '../../../src/persistence/adapters/state-port-v02-journal.ts';
import { beginAttempt, claim as writeClaimOp, recordOutcome as writeOutcome } from '../../../src/persistence/adapters/state-port-v02-claims.ts';
import { closeUnattemptedClaim, reconcileObservedOutcome, reconcileUncertain } from '../../../src/persistence/adapters/state-port-v02-reconcile.ts';
import {
  createTestAdmissionTaskStateV02,
  createTestClaimClosureReceiptV02,
  createTestExecutorIdentityV02,
  createTestObservedReconciliationReceiptV02,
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

// Decision 2 (2026-11-30): a fresh receiver reloads the open claim, attempt and stored outcome.
// The lookup is read-only: it writes nothing and its absence is a typed result, never an error.
test('durable v0.2 state port: a fresh receiver reloads the open claim, its attempt and stored outcome', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-durable-read-open-outcome-'));
  try {
    await (await openPort(baseDir)).transition(seedTask(), 0);
    assert.deepEqual(await (await openPort(baseDir)).readOpenOutcome(context.taskId), { outcome: 'absent' }, 'an idle task has no open outcome');

    const first = await openPort(baseDir);
    const claim = await first.claim(context);
    assert.notDeepEqual(claim, NEUTRAL_CLAIM_RECEIPT_V02, 'the fixture must open a claim');
    const executor = createTestExecutorIdentityV02({ payloadDigest: context.actionDigest });
    const attempt = await first.beginAttempt(claim.claimId, executor);
    assert.notEqual(attempt.attemptId, '', 'the fixture must begin a real attempt');

    // A begun attempt with no recorded outcome reveals nothing recoverable.
    assert.deepEqual(await (await openPort(baseDir)).readOpenOutcome(context.taskId), { outcome: 'absent' });

    // An uncertain predecessor keeps the claim open and is recoverable from a fresh port.
    const uncertain = createTestRepositoryOutcomeReceiptV02(claim, attempt, context, { outcome: 'uncertain' });
    assert.deepEqual(await first.recordOutcome(uncertain), { outcome: 'uncertain', receiptId: uncertain.receiptId });
    const found = await (await openPort(baseDir)).readOpenOutcome(context.taskId);
    assert.equal(found.outcome, 'committed');
    if (found.outcome !== 'committed') return;
    // The durable write drops absent optional keys, so the expected admission is its persisted form.
    assert.deepEqual(found, { outcome: 'committed', admission: JSON.parse(JSON.stringify(context)), claim, attempt, outcomeReceipt: uncertain }, 'the lookup returns the exact stored records');
    assert.deepEqual(await (await openPort(baseDir)).readOpenOutcome(context.taskId), found, 'the lookup is read-only and replays identically');

    // A settled claim is no longer open, so there is nothing to recover.
    const settledDir = mkdtempSync(join(tmpdir(), 'uc03-durable-read-open-settled-'));
    try {
      await (await openPort(settledDir)).transition(seedTask(), 0);
      const port = await openPort(settledDir);
      const settledClaim = await port.claim(context);
      const settledAttempt = await port.beginAttempt(settledClaim.claimId, executor);
      const settledOutcome = createTestRepositoryOutcomeReceiptV02(settledClaim, settledAttempt, context);
      assert.deepEqual(await port.recordOutcome(settledOutcome), { outcome: 'settled', receiptId: settledOutcome.receiptId });
      assert.deepEqual(await (await openPort(settledDir)).readOpenOutcome(context.taskId), { outcome: 'absent' }, 'a settled claim is no longer open');
    } finally {
      rmSync(settledDir, { recursive: true, force: true });
    }
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('durable v0.2 state port: the open-outcome lookup retries when the control head moves between its reads', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-durable-read-open-retry-'));
  try {
    await (await openPort(baseDir)).transition(seedTask(), 0);
    const port = await openPort(baseDir);
    const claim = await port.claim(context);
    const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: context.actionDigest }));
    const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context, { outcome: 'uncertain' });
    await port.recordOutcome(outcome);

    // The second control read reports a newer head than the first, exactly as a concurrent writer's
    // version bump between the lookup's reads would: the first pass must be discarded and retried.
    const store = new StatePortStore(port.store);
    const readControl = store.readControl.bind(store);
    let controlReads = 0;
    store.readControl = async (taskId, fallback) => {
      controlReads += 1;
      const control = await readControl(taskId, fallback);
      return controlReads === 2 ? { ...control, controlVersion: control.controlVersion + 1 } : control;
    };
    const found = await readOpenOutcome(store, context.taskId);
    assert.equal(controlReads, 4, 'A moved head costs exactly one retry: two reads per attempt');
    assert.equal(found.outcome, 'committed', 'The retried read returns the consistent chain');
    if (found.outcome !== 'committed') return;
    assert.equal(found.outcomeReceipt.receiptId, outcome.receiptId, 'The retried read returns the stored outcome, not a rebuilt one');
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

async function raceHook(scenario: string, hook: Promise<void>, operation: Promise<unknown>): Promise<void> {
  let hookFired = false;
  const hooked = hook.then(() => {
    hookFired = true;
    return 'hooked' as const;
  });
  const settled = operation.then(
    result => ({ settled: 'resolved' as const, result }),
    (error: unknown) => ({ settled: 'rejected' as const, error }),
  );
  const winner = await Promise.race([hooked, settled]);
  if (winner !== 'hooked' && !hookFired) {
    const detail = winner.settled === 'resolved' ? `resolved with ${JSON.stringify(winner.result)}` : `rejected with ${winner.error instanceof Error ? winner.error.message : String(winner.error)}`;
    assert.fail(`${scenario}: operation settled before expected hook fired (${detail})`);
  }
}

test('durable v0.2 state port: a writer never fails as busy while the open-outcome lookup reads', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-durable-read-open-concurrent-writer-'));
  try {
    await (await openPort(baseDir)).transition(seedTask(), 0);
    const port = await openPort(baseDir);
    const claim = await port.claim(context);
    const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: context.actionDigest }));
    const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context, { outcome: 'uncertain' });

    // Park the lookup mid-chain, run a real settlement for the same task, then let the lookup go on.
    const store = new StatePortStore(port.store);
    const readClaim = store.readClaim.bind(store);
    let lookupStarted!: () => void;
    const started = new Promise<void>(resolve => (lookupStarted = resolve));
    let releaseLookup!: () => void;
    const parked = new Promise<void>(resolve => (releaseLookup = resolve));
    store.readClaim = async (taskId, claimId) => {
      lookupStarted();
      await parked;
      return readClaim(taskId, claimId);
    };
    const lookup = readOpenOutcome(store, context.taskId);
    try {
      await raceHook('concurrent-writer: started', started, lookup);
      // The old locked lookup held the per-task lock here and made this write throw busy.
      const recorded = await port.recordOutcome(outcome);
      assert.deepEqual(recorded, { outcome: 'uncertain', receiptId: outcome.receiptId }, 'A concurrent lookup never makes the writer fail as busy');
      releaseLookup();
      const found = await lookup;
      assert.equal(found.outcome, 'committed', 'The lookup retries past the settlement and reports the committed chain');
      if (found.outcome !== 'committed') return;
      assert.equal(found.outcomeReceipt.receiptId, outcome.receiptId, "The lookup returns the writer's exact stored outcome");
    } finally {
      releaseLookup();
      await Promise.allSettled([lookup]);
    }
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('durable v0.2 state port: a claim settled between the claim and control writes is not reported open', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-durable-read-open-settle-window-'));
  try {
    await (await openPort(baseDir)).transition(seedTask(), 0);
    const port = await openPort(baseDir);
    const claim = await port.claim(context);
    const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: context.actionDigest }));
    const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context);

    // recordOutcome writes the attempt `settled`, then the claim `settled`, and only then bumps the
    // control head. Park its control write so the lookup runs entirely inside that window: both of
    // its control reads see the same old version while the claim it points at is already settled.
    const store = new StatePortStore(port.store);
    const writeControl = store.writeControl.bind(store);
    let writerParked!: () => void;
    const parkedAtControl = new Promise<void>(resolve => (writerParked = resolve));
    let releaseWriter!: () => void;
    const settledWindow = new Promise<void>(resolve => (releaseWriter = resolve));
    store.writeControl = async (taskId, control) => {
      writerParked();
      await settledWindow;
      return writeControl(taskId, control);
    };

    const settlement = writeOutcome(store, outcome);
    try {
      await raceHook('settle-window: parkedAtControl', parkedAtControl, settlement);
      assert.equal((await store.readClaim(context.taskId, claim.claimId))?.status, 'settled', 'the claim is settled before the control head moves');
      assert.deepEqual(await readOpenOutcome(store, context.taskId), { outcome: 'absent' }, 'a claim whose own status is settled is never reported as a recoverable open outcome');
      releaseWriter();
      assert.deepEqual(await settlement, { outcome: 'settled', receiptId: outcome.receiptId }, 'the parked settlement still lands');
    } finally {
      releaseWriter();
      await Promise.allSettled([settlement]);
    }
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

type GapTarget = 'outcome' | 'attempt' | 'closure' | 'recon' | 'claim' | 'control';
type MidExpectation = 'absent' | 'retry' | 'committed-at-rest';

interface GapCase {
  readonly name: string;
  readonly parkAt: GapTarget;
  readonly mid: MidExpectation;
  readonly after: 'absent' | 'committed';
  readonly setup: (port: DurableStatePortV02, store: StatePortStore) => Promise<(writerStore: StatePortStore) => Promise<unknown>>;
}

const executorIdentity = createTestExecutorIdentityV02({ payloadDigest: context.actionDigest });

async function buildClaimed(port: DurableStatePortV02) {
  await port.transition(seedTask(), 0);
  return port.claim(context);
}

async function buildAttempted(port: DurableStatePortV02) {
  const claim = await buildClaimed(port);
  const attempt = await port.beginAttempt(claim.claimId, executorIdentity);
  return { claim, attempt };
}

async function buildObservedUnsettled(port: DurableStatePortV02, store: StatePortStore) {
  const { claim, attempt } = await buildAttempted(port);
  const task = await store.readTask(context.taskId);
  assert.ok(task);
  await store.writeTask(context.taskId, { ...task, node: 'Verify' });
  const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context);
  assert.deepEqual(await port.recordOutcome(outcome), { outcome: 'recorded-unsettled', receiptId: outcome.receiptId });
  const afterRecord = await store.readTask(context.taskId);
  assert.ok(afterRecord);
  await store.writeTask(context.taskId, { ...afterRecord, node: task.node });
  const snapshot = journalSnapshotV02(port.getJournalSnapshot(context.taskId));
  assert.ok(snapshot);
  return { claim, attempt, outcome, taskStateVersion: afterRecord.stateVersion, controlVersion: snapshot.controlVersion };
}

const WRITER_GAP_CASES: readonly GapCase[] = [
  {
    name: 'claim: gap task -> claim',
    parkAt: 'claim',
    mid: 'absent',
    after: 'absent',
    setup: async port => {
      await port.transition(seedTask(), 0);
      return writerStore => writeClaimOp({ store: writerStore, initialControl: port.controlSeed }, context);
    },
  },
  {
    name: 'claim: gap claim -> control',
    parkAt: 'control',
    mid: 'absent',
    after: 'absent',
    setup: async port => {
      await port.transition(seedTask(), 0);
      return writerStore => writeClaimOp({ store: writerStore, initialControl: port.controlSeed }, context);
    },
  },
  {
    name: 'beginAttempt: gap task -> attempt',
    parkAt: 'attempt',
    mid: 'absent',
    after: 'absent',
    setup: async port => {
      const claim = await buildClaimed(port);
      return writerStore => beginAttempt(writerStore, claim.claimId, executorIdentity);
    },
  },
  {
    name: 'beginAttempt: gap attempt -> claim',
    parkAt: 'claim',
    mid: 'absent',
    after: 'absent',
    setup: async port => {
      const claim = await buildClaimed(port);
      return writerStore => beginAttempt(writerStore, claim.claimId, executorIdentity);
    },
  },
  {
    name: 'beginAttempt: gap claim -> control',
    parkAt: 'control',
    mid: 'absent',
    after: 'absent',
    setup: async port => {
      const claim = await buildClaimed(port);
      return writerStore => beginAttempt(writerStore, claim.claimId, executorIdentity);
    },
  },
  {
    name: 'recordOutcome (settled): gap task -> outcome',
    parkAt: 'outcome',
    mid: 'absent',
    after: 'absent',
    setup: async port => {
      const { claim, attempt } = await buildAttempted(port);
      const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context);
      return writerStore => writeOutcome(writerStore, outcome);
    },
  },
  {
    name: 'recordOutcome (settled): gap outcome -> attempt',
    parkAt: 'attempt',
    mid: 'absent',
    after: 'absent',
    setup: async port => {
      const { claim, attempt } = await buildAttempted(port);
      const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context);
      return writerStore => writeOutcome(writerStore, outcome);
    },
  },
  {
    name: 'recordOutcome (settled): gap attempt -> claim',
    parkAt: 'claim',
    mid: 'retry',
    after: 'absent',
    setup: async port => {
      const { claim, attempt } = await buildAttempted(port);
      const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context);
      return writerStore => writeOutcome(writerStore, outcome);
    },
  },
  {
    name: 'recordOutcome (settled): gap claim -> control',
    parkAt: 'control',
    mid: 'absent',
    after: 'absent',
    setup: async port => {
      const { claim, attempt } = await buildAttempted(port);
      const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context);
      return writerStore => writeOutcome(writerStore, outcome);
    },
  },
  {
    name: 'recordOutcome (uncertain): gap outcome -> attempt',
    parkAt: 'attempt',
    mid: 'absent',
    after: 'committed',
    setup: async port => {
      const { claim, attempt } = await buildAttempted(port);
      const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context, { outcome: 'uncertain' });
      return writerStore => writeOutcome(writerStore, outcome);
    },
  },
  {
    name: 'recordOutcome (uncertain): gap attempt -> claim',
    parkAt: 'claim',
    mid: 'retry',
    after: 'committed',
    setup: async port => {
      const { claim, attempt } = await buildAttempted(port);
      const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context, { outcome: 'uncertain' });
      return writerStore => writeOutcome(writerStore, outcome);
    },
  },
  {
    name: 'recordOutcome (uncertain): gap claim -> control',
    parkAt: 'control',
    mid: 'committed-at-rest',
    after: 'committed',
    setup: async port => {
      const { claim, attempt } = await buildAttempted(port);
      const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context, { outcome: 'uncertain' });
      return writerStore => writeOutcome(writerStore, outcome);
    },
  },
  {
    name: 'recordOutcome (observed-unsettled): gap task -> outcome',
    parkAt: 'outcome',
    mid: 'absent',
    after: 'absent',
    setup: async (port, store) => {
      const { claim, attempt } = await buildAttempted(port);
      const task = await store.readTask(context.taskId);
      assert.ok(task);
      await store.writeTask(context.taskId, { ...task, node: 'Verify' });
      const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context);
      return writerStore => writeOutcome(writerStore, outcome);
    },
  },
  {
    name: 'recordOutcome (observed-unsettled): gap outcome -> attempt',
    parkAt: 'attempt',
    mid: 'absent',
    after: 'absent',
    setup: async (port, store) => {
      const { claim, attempt } = await buildAttempted(port);
      const task = await store.readTask(context.taskId);
      assert.ok(task);
      await store.writeTask(context.taskId, { ...task, node: 'Verify' });
      const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context);
      return writerStore => writeOutcome(writerStore, outcome);
    },
  },
  {
    name: 'recordOutcome (observed-unsettled): gap attempt -> claim',
    parkAt: 'claim',
    mid: 'retry',
    after: 'absent',
    setup: async (port, store) => {
      const { claim, attempt } = await buildAttempted(port);
      const task = await store.readTask(context.taskId);
      assert.ok(task);
      await store.writeTask(context.taskId, { ...task, node: 'Verify' });
      const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context);
      return writerStore => writeOutcome(writerStore, outcome);
    },
  },
  {
    name: 'recordOutcome (observed-unsettled): gap claim -> control',
    parkAt: 'control',
    mid: 'absent',
    after: 'absent',
    setup: async (port, store) => {
      const { claim, attempt } = await buildAttempted(port);
      const task = await store.readTask(context.taskId);
      assert.ok(task);
      await store.writeTask(context.taskId, { ...task, node: 'Verify' });
      const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context);
      return writerStore => writeOutcome(writerStore, outcome);
    },
  },
  {
    name: 'reconcileObservedOutcome: gap recon -> attempt',
    parkAt: 'attempt',
    mid: 'committed-at-rest',
    after: 'absent',
    setup: async (port, store) => {
      const { claim, attempt, outcome, taskStateVersion, controlVersion } = await buildObservedUnsettled(port, store);
      const recon = createTestObservedReconciliationReceiptV02(outcome, claim, attempt, context, {
        expectedCurrentTaskStateVersion: taskStateVersion,
        expectedCurrentControlVersion: controlVersion,
      });
      return writerStore => reconcileObservedOutcome(writerStore, recon);
    },
  },
  {
    name: 'reconcileObservedOutcome: gap attempt -> claim (F-PR341-04)',
    parkAt: 'claim',
    mid: 'retry',
    after: 'absent',
    setup: async (port, store) => {
      const { claim, attempt, outcome, taskStateVersion, controlVersion } = await buildObservedUnsettled(port, store);
      const recon = createTestObservedReconciliationReceiptV02(outcome, claim, attempt, context, {
        expectedCurrentTaskStateVersion: taskStateVersion,
        expectedCurrentControlVersion: controlVersion,
      });
      return writerStore => reconcileObservedOutcome(writerStore, recon);
    },
  },
  {
    name: 'reconcileObservedOutcome: gap claim -> control',
    parkAt: 'control',
    mid: 'absent',
    after: 'absent',
    setup: async (port, store) => {
      const { claim, attempt, outcome, taskStateVersion, controlVersion } = await buildObservedUnsettled(port, store);
      const recon = createTestObservedReconciliationReceiptV02(outcome, claim, attempt, context, {
        expectedCurrentTaskStateVersion: taskStateVersion,
        expectedCurrentControlVersion: controlVersion,
      });
      return writerStore => reconcileObservedOutcome(writerStore, recon);
    },
  },
  {
    name: 'reconcileUncertain: gap task -> recon',
    parkAt: 'recon',
    mid: 'committed-at-rest',
    after: 'absent',
    setup: async port => {
      const { claim, attempt } = await buildAttempted(port);
      const uncertain = createTestRepositoryOutcomeReceiptV02(claim, attempt, context, { outcome: 'uncertain' });
      assert.deepEqual(await port.recordOutcome(uncertain), { outcome: 'uncertain', receiptId: uncertain.receiptId });
      assert.equal(await port.setTaskControl(context.taskId, 'paused', 'pause-gap-uncertain-000'), true);
      const fence = await fenceAttemptRecipient(new StatePortStore(port.store), claim.claimId, executorIdentity);
      assert.ok(fence);
      const snapshot = journalSnapshotV02(port.getJournalSnapshot(context.taskId));
      const task = await port.loadTask(context.taskId);
      assert.ok(snapshot && task);
      const recon = createTestUncertainReconciliationReceiptV02(uncertain, claim, attempt, context, {
        disposition: 'proven-not-dispatched',
        fencedRecipientIdentity: fence.recipientIdentity,
        fencingGeneration: fence.fencingGeneration,
        fencingProof: fence.proofRef,
        adapterEvidenceRefs: fence.adapterEvidenceRefs,
        evidenceRefs: [...fence.adapterEvidenceRefs, fence.proofRef],
        expectedCurrentTaskStateVersion: task.stateVersion,
        expectedCurrentControlVersion: snapshot.controlVersion,
      });
      return writerStore => reconcileUncertain(writerStore, recon);
    },
  },
  {
    name: 'reconcileUncertain: gap recon -> attempt',
    parkAt: 'attempt',
    mid: 'committed-at-rest',
    after: 'absent',
    setup: async port => {
      const { claim, attempt } = await buildAttempted(port);
      const uncertain = createTestRepositoryOutcomeReceiptV02(claim, attempt, context, { outcome: 'uncertain' });
      assert.deepEqual(await port.recordOutcome(uncertain), { outcome: 'uncertain', receiptId: uncertain.receiptId });
      assert.equal(await port.setTaskControl(context.taskId, 'paused', 'pause-gap-uncertain-003'), true);
      const fence = await fenceAttemptRecipient(new StatePortStore(port.store), claim.claimId, executorIdentity);
      assert.ok(fence);
      const snapshot = journalSnapshotV02(port.getJournalSnapshot(context.taskId));
      const task = await port.loadTask(context.taskId);
      assert.ok(snapshot && task);
      const recon = createTestUncertainReconciliationReceiptV02(uncertain, claim, attempt, context, {
        disposition: 'proven-not-dispatched',
        fencedRecipientIdentity: fence.recipientIdentity,
        fencingGeneration: fence.fencingGeneration,
        fencingProof: fence.proofRef,
        adapterEvidenceRefs: fence.adapterEvidenceRefs,
        evidenceRefs: [...fence.adapterEvidenceRefs, fence.proofRef],
        expectedCurrentTaskStateVersion: task.stateVersion,
        expectedCurrentControlVersion: snapshot.controlVersion,
      });
      return writerStore => reconcileUncertain(writerStore, recon);
    },
  },
  {
    name: 'reconcileUncertain: gap attempt -> claim (F-PR341-04)',
    parkAt: 'claim',
    mid: 'retry',
    after: 'absent',
    setup: async port => {
      const { claim, attempt } = await buildAttempted(port);
      const uncertain = createTestRepositoryOutcomeReceiptV02(claim, attempt, context, { outcome: 'uncertain' });
      assert.deepEqual(await port.recordOutcome(uncertain), { outcome: 'uncertain', receiptId: uncertain.receiptId });
      assert.equal(await port.setTaskControl(context.taskId, 'paused', 'pause-gap-uncertain-001'), true);
      const fence = await fenceAttemptRecipient(new StatePortStore(port.store), claim.claimId, executorIdentity);
      assert.ok(fence);
      const snapshot = journalSnapshotV02(port.getJournalSnapshot(context.taskId));
      const task = await port.loadTask(context.taskId);
      assert.ok(snapshot && task);
      const recon = createTestUncertainReconciliationReceiptV02(uncertain, claim, attempt, context, {
        disposition: 'proven-not-dispatched',
        fencedRecipientIdentity: fence.recipientIdentity,
        fencingGeneration: fence.fencingGeneration,
        fencingProof: fence.proofRef,
        adapterEvidenceRefs: fence.adapterEvidenceRefs,
        evidenceRefs: [...fence.adapterEvidenceRefs, fence.proofRef],
        expectedCurrentTaskStateVersion: task.stateVersion,
        expectedCurrentControlVersion: snapshot.controlVersion,
      });
      return writerStore => reconcileUncertain(writerStore, recon);
    },
  },
  {
    name: 'reconcileUncertain: gap claim -> control',
    parkAt: 'control',
    mid: 'absent',
    after: 'absent',
    setup: async port => {
      const { claim, attempt } = await buildAttempted(port);
      const uncertain = createTestRepositoryOutcomeReceiptV02(claim, attempt, context, { outcome: 'uncertain' });
      assert.deepEqual(await port.recordOutcome(uncertain), { outcome: 'uncertain', receiptId: uncertain.receiptId });
      assert.equal(await port.setTaskControl(context.taskId, 'paused', 'pause-gap-uncertain-002'), true);
      const fence = await fenceAttemptRecipient(new StatePortStore(port.store), claim.claimId, executorIdentity);
      assert.ok(fence);
      const snapshot = journalSnapshotV02(port.getJournalSnapshot(context.taskId));
      const task = await port.loadTask(context.taskId);
      assert.ok(snapshot && task);
      const recon = createTestUncertainReconciliationReceiptV02(uncertain, claim, attempt, context, {
        disposition: 'proven-not-dispatched',
        fencedRecipientIdentity: fence.recipientIdentity,
        fencingGeneration: fence.fencingGeneration,
        fencingProof: fence.proofRef,
        adapterEvidenceRefs: fence.adapterEvidenceRefs,
        evidenceRefs: [...fence.adapterEvidenceRefs, fence.proofRef],
        expectedCurrentTaskStateVersion: task.stateVersion,
        expectedCurrentControlVersion: snapshot.controlVersion,
      });
      return writerStore => reconcileUncertain(writerStore, recon);
    },
  },
  {
    name: 'closeUnattemptedClaim: gap task -> closure',
    parkAt: 'closure',
    mid: 'absent',
    after: 'absent',
    setup: async port => {
      const claim = await buildClaimed(port);
      assert.equal(await port.setTaskControl(context.taskId, 'paused', 'pause-gap-close-001'), true);
      const fence = await port.fenceClaimRecipient(claim.claimId, executorIdentity);
      assert.ok(fence);
      const closure = createTestClaimClosureReceiptV02(claim, fence.fencedExecutorIdentity, { reason: fence.holdRef });
      return writerStore => closeUnattemptedClaim(writerStore, closure);
    },
  },
  {
    name: 'closeUnattemptedClaim: gap closure -> claim',
    parkAt: 'claim',
    mid: 'absent',
    after: 'absent',
    setup: async port => {
      const claim = await buildClaimed(port);
      assert.equal(await port.setTaskControl(context.taskId, 'paused', 'pause-gap-close-002'), true);
      const fence = await port.fenceClaimRecipient(claim.claimId, executorIdentity);
      assert.ok(fence);
      const closure = createTestClaimClosureReceiptV02(claim, fence.fencedExecutorIdentity, { reason: fence.holdRef });
      return writerStore => closeUnattemptedClaim(writerStore, closure);
    },
  },
  {
    name: 'closeUnattemptedClaim: gap claim -> control',
    parkAt: 'control',
    mid: 'absent',
    after: 'absent',
    setup: async port => {
      const claim = await buildClaimed(port);
      assert.equal(await port.setTaskControl(context.taskId, 'paused', 'pause-gap-close-003'), true);
      const fence = await port.fenceClaimRecipient(claim.claimId, executorIdentity);
      assert.ok(fence);
      const closure = createTestClaimClosureReceiptV02(claim, fence.fencedExecutorIdentity, { reason: fence.holdRef });
      return writerStore => closeUnattemptedClaim(writerStore, closure);
    },
  },
];

for (const gap of WRITER_GAP_CASES) {
  test(`durable v0.2 state port: ${gap.name}`, async () => {
    const baseDir = mkdtempSync(join(tmpdir(), 'uc03-durable-gap-'));
    try {
      const port = await openPort(baseDir);
      const setupStore = new StatePortStore(port.store);
      const runWriter = await gap.setup(port, setupStore);

      const writerStore = new StatePortStore(port.store);
      let writerParked!: () => void;
      const parked = new Promise<void>(resolve => (writerParked = resolve));
      let releaseWriter!: () => void;
      const gate = new Promise<void>(resolve => (releaseWriter = resolve));
      const park = async <T>(fn: () => Promise<T>): Promise<T> => {
        writerParked();
        await gate;
        return fn();
      };

      if (gap.parkAt === 'claim') {
        const orig = writerStore.writeClaim.bind(writerStore);
        writerStore.writeClaim = (taskId, claim) => park(() => orig(taskId, claim));
      } else if (gap.parkAt === 'control') {
        const orig = writerStore.writeControl.bind(writerStore);
        writerStore.writeControl = (taskId, control) => park(() => orig(taskId, control));
      } else {
        const orig = writerStore.writeJson.bind(writerStore);
        const marker = `${gap.parkAt}-`;
        writerStore.writeJson = (path, value) => (path.includes(marker) ? park(() => orig(path, value)) : orig(path, value));
      }

      const writerPromise = runWriter(writerStore);
      const startedOps: Promise<unknown>[] = [writerPromise];
      try {
        await raceHook(`${gap.name}: parked`, parked, writerPromise);

        if (gap.mid === 'retry') {
          const readerStore = new StatePortStore(port.store);
          const readControl = readerStore.readControl.bind(readerStore);
          let controlReads = 0;
          let firstPassDone!: () => void;
          const pass1Observed = new Promise<void>(resolve => (firstPassDone = resolve));
          readerStore.readControl = async (taskId, fallback) => {
            controlReads += 1;
            const head = await readControl(taskId, fallback);
            if (controlReads === 2) firstPassDone();
            return head;
          };
          let earlyResult: Awaited<ReturnType<typeof readOpenOutcome>> | undefined;
          const lookup = readOpenOutcome(readerStore, context.taskId).then(result => {
            earlyResult = result;
            return result;
          });
          startedOps.push(lookup);
          await raceHook(`${gap.name}: pass1Observed`, pass1Observed, lookup);
          await new Promise<void>(resolve => setImmediate(resolve));
          assert.equal(earlyResult, undefined, `${gap.name}: lookup must retry instead of returning mid-write`);
          releaseWriter();
          await writerPromise;
          const finalResult = await lookup;
          assert.ok(controlReads >= 4, `${gap.name}: lookup must retry after the in-flight pass`);
          assert.equal(finalResult.outcome, gap.after, `${gap.name}: retried lookup must return the at-rest answer`);
        } else {
          const midResult = await readOpenOutcome(new StatePortStore(port.store), context.taskId);
          assert.equal(midResult.outcome, gap.mid === 'committed-at-rest' ? 'committed' : 'absent', `${gap.name}: unexpected mid-write outcome`);
          releaseWriter();
          await writerPromise;
          const afterResult = await readOpenOutcome(new StatePortStore(port.store), context.taskId);
          assert.equal(afterResult.outcome, gap.after, `${gap.name}: unexpected post-write outcome`);
        }
      } finally {
        releaseWriter();
        await Promise.allSettled(startedOps);
      }
    } finally {
      rmSync(baseDir, { recursive: true, force: true });
    }
  });
}

test('durable v0.2 state port: interrupted recordOutcome (uncertain) recovers on fresh readOpenOutcome and reconcileUncertain', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-durable-crash-uncertain-'));
  try {
    const port = await openPort(baseDir);
    const { claim, attempt } = await buildAttempted(port);
    const uncertain = createTestRepositoryOutcomeReceiptV02(claim, attempt, context, { outcome: 'uncertain' });

    const crashingStore = new StatePortStore(port.store);
    crashingStore.writeClaim = async () => {
      throw new Error('simulated crash before claim update');
    };
    await assert.rejects(() => writeOutcome(crashingStore, uncertain), /simulated crash before claim update/);

    const store = new StatePortStore(port.store);
    assert.equal((await store.readClaim(context.taskId, claim.claimId))?.status, 'attempting');
    assert.equal((await store.readAttempt(context.taskId, attempt.attemptId))?.status, 'uncertain');

    const freshPort = await openPort(baseDir);
    const found = await freshPort.readOpenOutcome(context.taskId);
    assert.equal(found.outcome, 'committed', 'interrupted uncertain outcome write must be recoverable from a fresh port');
    if (found.outcome !== 'committed') return;
    assert.equal(found.outcomeReceipt.receiptId, uncertain.receiptId);

    const holdRef = 'pause-interrupted-uncertain-001';
    assert.equal(await freshPort.setTaskControl(context.taskId, 'paused', holdRef), true);
    const control = await store.readControl(context.taskId, freshPort.controlSeed);
    const generation = executorIdentity.fencingGeneration + 1;
    await store.writeJson(store.statePath(context.taskId, `fence-${claim.claimId}.json`), {
      claimId: claim.claimId,
      claimDigest: claim.claimDigest,
      taskId: claim.taskId,
      recipientIdentity: executorIdentity,
      fencedExecutorIdentity: { ...executorIdentity, fencingGeneration: generation },
      fencingGeneration: generation,
      proofRef: { reference: `fence-${claim.claimId}`, digest: computeCanonicalSha256({ claimId: claim.claimId, executorIdentity, generation, holdRef }) },
      adapterEvidenceRefs: [{ reference: `adapter-fence-${claim.claimId}`, digest: computeCanonicalSha256({ executorIdentity, generation, holdRef }) }],
      holdRef,
      controlVersion: control.controlVersion,
      epoch: control.epoch,
    });
    const fence = await store.readFence(context.taskId, claim.claimId);
    const task = await freshPort.loadTask(context.taskId);
    assert.ok(fence && task);

    const recon = createTestUncertainReconciliationReceiptV02(uncertain, claim, attempt, context, {
      disposition: 'proven-not-dispatched',
      fencedRecipientIdentity: fence.recipientIdentity,
      fencingGeneration: fence.fencingGeneration,
      fencingProof: fence.proofRef,
      adapterEvidenceRefs: fence.adapterEvidenceRefs,
      evidenceRefs: [...fence.adapterEvidenceRefs, fence.proofRef],
      expectedCurrentTaskStateVersion: task.stateVersion,
      expectedCurrentControlVersion: control.controlVersion,
    });
    assert.deepEqual(await freshPort.reconcileUncertain(recon), { outcome: 'settled', receiptId: recon.reconciliationId });
    assert.deepEqual(await freshPort.readOpenOutcome(context.taskId), { outcome: 'absent' });
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('durable v0.2 state port: interrupted recordOutcome (observed-unsettled) recovers on fresh readOpenOutcome and reconcileObservedOutcome', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-durable-crash-observed-unsettled-'));
  try {
    const port = await openPort(baseDir);
    const { claim, attempt } = await buildAttempted(port);
    const store = new StatePortStore(port.store);
    const beforeTask = await store.readTask(context.taskId);
    assert.ok(beforeTask);
    await store.writeTask(context.taskId, { ...beforeTask, node: 'Verify' });
    const observed = createTestRepositoryOutcomeReceiptV02(claim, attempt, context);

    const crashingStore = new StatePortStore(port.store);
    crashingStore.writeClaim = async () => {
      throw new Error('simulated crash before claim update');
    };
    await assert.rejects(() => writeOutcome(crashingStore, observed), /simulated crash before claim update/);

    assert.equal((await store.readClaim(context.taskId, claim.claimId))?.status, 'attempting');
    assert.equal((await store.readAttempt(context.taskId, attempt.attemptId))?.status, 'observed-unsettled');
    // Restore node to match claim.taskSnapshot while preserving the settled ledgers writeOutcome already wrote.
    const afterRecord = await store.readTask(context.taskId);
    assert.ok(afterRecord);
    await store.writeTask(context.taskId, { ...afterRecord, node: beforeTask.node });

    const freshPort = await openPort(baseDir);
    const found = await freshPort.readOpenOutcome(context.taskId);
    assert.equal(found.outcome, 'committed', 'interrupted observed-unsettled outcome write must be recoverable from a fresh port');
    if (found.outcome !== 'committed') return;
    assert.equal(found.outcomeReceipt.receiptId, observed.receiptId);

    const snapshot = journalSnapshotV02(freshPort.getJournalSnapshot(context.taskId));
    assert.ok(snapshot);
    const recon = createTestObservedReconciliationReceiptV02(observed, claim, attempt, context, {
      expectedCurrentTaskStateVersion: afterRecord.stateVersion,
      expectedCurrentControlVersion: snapshot.controlVersion,
    });
    assert.deepEqual(await freshPort.reconcileObservedOutcome(recon), { outcome: 'settled', receiptId: recon.reconciliationId });
    assert.deepEqual(await freshPort.readOpenOutcome(context.taskId), { outcome: 'absent' });
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('durable v0.2 state port: interrupted recordOutcome (settled) reports absent instead of throwing', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-durable-crash-settled-'));
  try {
    const port = await openPort(baseDir);
    const { claim, attempt } = await buildAttempted(port);
    const settledOutcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context);

    const crashingStore = new StatePortStore(port.store);
    crashingStore.writeClaim = async () => {
      throw new Error('simulated crash before claim update');
    };
    await assert.rejects(() => writeOutcome(crashingStore, settledOutcome), /simulated crash before claim update/);

    const store = new StatePortStore(port.store);
    assert.equal((await store.readClaim(context.taskId, claim.claimId))?.status, 'attempting');
    assert.equal((await store.readAttempt(context.taskId, attempt.attemptId))?.status, 'settled');
    assert.deepEqual(await (await openPort(baseDir)).readOpenOutcome(context.taskId), { outcome: 'absent' });
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('durable v0.2 state port: readOpenOutcome returns absent when stored outcome receiptId mismatches attempt.outcomeReceiptId', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-durable-mismatched-receipt-id-'));
  try {
    const port = await openPort(baseDir);
    const { claim, attempt } = await buildAttempted(port);
    const uncertain = createTestRepositoryOutcomeReceiptV02(claim, attempt, context, { outcome: 'uncertain' });
    assert.deepEqual(await port.recordOutcome(uncertain), { outcome: 'uncertain', receiptId: uncertain.receiptId });

    // Overwrite outcome-${uncertain.receiptId}.json with a valid receipt carrying a different receiptId.
    const store = new StatePortStore(port.store);
    const otherReceipt = createTestRepositoryOutcomeReceiptV02(claim, attempt, context, { outcome: 'uncertain', receiptId: 'repo-out-other-001' });
    await store.writeJson(store.statePath(context.taskId, `outcome-${uncertain.receiptId}.json`), otherReceipt);

    assert.deepEqual(await (await openPort(baseDir)).readOpenOutcome(context.taskId), { outcome: 'absent' });
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});
