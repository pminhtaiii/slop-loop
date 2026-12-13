import { seedStatePortV02 } from '../fixtures/state-port-v02-seed.ts';
/** Actual selected owner/process boundaries with declared synthetic admission and never-network fetch. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import test from 'node:test';
import { computeAttemptOutcomeDigest } from '../../../src/contracts/foundation/uc03.ts';
import type { AttemptOutcomeReceiptV02 } from '../../../src/contracts/foundation/uc03.ts';
import { buildProviderOutcomeReceipt } from '../../../src/foundation/model-v02-dispatch.ts';
import { recoverDurableInterruptedPatchAttempt } from '../../../src/foundation/durable-recovery-handoffs.ts';
import type { InterruptedProviderRecoveryResultV02 } from '../../../src/foundation/durable-interrupted-provider-recovery.ts';
import { StatePortStore } from '../../../src/persistence/adapters/state-port-v02-storage.ts';
import { recoverDurableInterruptedProviderAttempt } from '../../../src/foundation/durable-interrupted-provider-recovery.ts';
import { DurableStatePortV02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import { authorityFor } from '../../../src/persistence/adapters/state-port-v02-admission.ts';
import type { InterruptedAttemptQueryV02 } from '../../../src/persistence/adapters/state-port-v02-interrupted-attempt.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { createTestExecutorIdentityV02 } from '../support/uc03/state-fixtures.ts';
import { fixture, openOwner, queryFor, USAGE, type Fixture } from '../support/uc03/provider-reservation-restart-child.ts';
import {
  assertRecoveryObservation,
  durableHashes as hashes,
  expectProviderMessage,
  heldLedgers,
  IN_LOCK_CUTS,
  killLiveProviderChild,
  launchProviderChild,
  parseProviderMessage,
  releaseProviderFixture,
  superviseProviderChild,
  type IngressHashes,
  type ProviderChild,
} from '../support/uc03/interrupted-provider-recovery-child.ts';

const OLD = new Date('2001-01-01T00:00:00Z');
type RecordReply = Awaited<ReturnType<DurableStatePortV02['recordOutcome']>>;

function cleanup(root: string): void {
  const target = realpathSync(root);
  const within = relative(realpathSync(tmpdir()), target);
  assert.ok(within && !within.startsWith('..') && !within.includes(':'));
  assert.ok(basename(target).startsWith('uc03-provider-recovery-'));
  rmSync(target, { recursive: true, force: true });
}

async function seed(root: string, facts: Fixture): Promise<DurableStatePortV02> {
  const store = new DurableStore(root);
  await store.init();
  const port = new DurableStatePortV02({
    store,
    taskId: facts.state.taskId,
    initialControl: { controlVersion: facts.admission.expectedControlVersion, epoch: facts.admission.expectedEpoch, activeAuthorityRef: authorityFor(facts.admission) },
  });
  await port.transition(facts.state, 0);
  return port;
}

async function begun(root: string, facts = fixture('coder')) {
  const port = await seed(root, facts);
  const claim = await port.claim(facts.admission);
  assert.equal(claim.claimId, queryFor(facts).claimId);
  const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: facts.admission.requestContentDigest }));
  assert.equal(attempt.attemptId, queryFor(facts).attemptId);
  return { port, facts, claim, attempt, query: queryFor(facts) };
}

function taskLockPath(port: DurableStatePortV02, taskId: string): string {
  return join(port.store.lockDir, `uc03v02-${taskId}.lock`);
}

function rawJson(path: string): Record<string, unknown> | null {
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>) : null;
}

/** Independent raw durable facts, read without the owner lock or E1 while a live owner holds it. */
function rawPrefix(port: DurableStatePortV02, query: InterruptedAttemptQueryV02) {
  const storage = new StatePortStore(port.store, query.taskId);
  return {
    link: existsSync(storage.statePath(query.taskId, `link-outcome-${query.attemptId}.json`)),
    outcome: rawJson(storage.statePath(query.taskId, `outcome-prov-out-${query.attemptId}.json`)),
    attempt: rawJson(storage.statePath(query.taskId, `attempt-${query.attemptId}.json`))?.['status'],
    claim: rawJson(port.store.getClaimPath(query.taskId, query.claimId))?.['status'],
    controlVersion: rawJson(storage.statePath(query.taskId, 'control.json'))?.['controlVersion'],
  };
}

function assertIngressUnchanged(ingress: readonly IngressHashes[], outcomePath: string): void {
  assert.equal(ingress.length, 2, 'old and fresh blocked ingress were each hashed');
  for (const { before, after } of ingress) {
    assert.deepEqual(after, before, 'blocked ingress adds no durable write');
    assert.ok(
      Object.keys(before).some(path => path.endsWith(outcomePath)),
      'the hashed set is the full durable tree',
    );
  }
}

test('unknown launch becomes deterministic held uncertainty with no usage, charges or identity changes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'uc03-provider-recovery-'));
  try {
    const { port, facts, query } = await begun(root);
    const before = await port.readInterruptedAttempt(query);
    assert.ok(before);
    const result = await recoverDurableInterruptedProviderAttempt(port, query);
    assert.ok(result, 'coherent provider attempt must recover');
    assert.equal(result.status, 'uncertain-held');
    const after = result.observation;
    assert.equal(after.claimStatus, 'uncertain');
    assert.equal(after.attemptStatus, 'uncertain');
    assert.equal(after.outcome.status, 'recorded-outcome');
    assert.deepEqual(after.task, before.task);
    assert.deepEqual(after.admission, facts.admission);
    assert.deepEqual(after.claim, before.claim);
    assert.deepEqual(after.attempt, before.attempt);
    if (after.outcome.status !== 'recorded-outcome') assert.fail();
    const receipt = after.outcome.receipt;
    assert.equal(receipt.receiptId, `prov-out-${query.attemptId}`);
    assert.equal(receipt.outcome, 'uncertain');
    assert.equal(receipt.subjectKind, 'provider-request');
    assert.equal(Object.hasOwn(receipt, 'observedUsage'), false);
    assert.deepEqual(receipt.proposedEffects, {
      taskTransition: { kind: 'none' },
      revision: { kind: 'not-applicable' },
      invalidatedEvidence: [],
      accounting: { disposition: 'hold', reservationRefs: [facts.admission.requestReservationReceipt, ...facts.admission.budgetRefs] },
    });
    assert.ok(receipt.evidenceRefs.some(ref => ref.reference === `provider-launch-attempted:${query.attemptId}`));
    const complete = hashes(root);
    const again = await recoverDurableInterruptedProviderAttempt(openOwner(root, facts.state.taskId), query);
    assert.deepEqual(again, result);
    assert.deepEqual(hashes(root), complete);
  } finally {
    cleanup(root);
  }
});

test('concurrent recovery and a lost committed reply converge to the exact single owner receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'uc03-provider-recovery-'));
  try {
    const { facts, query } = await begun(root);
    let release!: () => void;
    const ready = new Promise<void>(resolve => {
      release = resolve;
    });
    let entered!: () => void;
    const waiting = new Promise<void>(resolve => {
      entered = resolve;
    });
    const first = openOwner(root, facts.state.taskId);
    const firstRecord = first.recordOutcome.bind(first);
    first.recordOutcome = async receipt => {
      entered();
      await ready;
      return firstRecord(receipt);
    };
    // The first helper pauses outside the owner lock, so the second completes while it waits.
    const pending = recoverDurableInterruptedProviderAttempt(first, query);
    void pending.catch(() => undefined);
    let winner: InterruptedProviderRecoveryResultV02 | null;
    try {
      // Early completion or rejection surfaces here instead of stranding the barrier wait.
      await Promise.race([
        waiting,
        pending.then(early => {
          assert.fail(`recovery settled before its barrier: ${JSON.stringify(early)}`);
        }),
      ]);
      winner = await recoverDurableInterruptedProviderAttempt(openOwner(root, facts.state.taskId), query);
    } finally {
      release();
      await Promise.allSettled([pending]);
    }
    const result = await pending;
    assert.ok(winner);
    assert.deepEqual(result, winner);
    const before = hashes(root);
    const lost = openOwner(root, facts.state.taskId);
    const record = lost.recordOutcome.bind(lost);
    lost.recordOutcome = async receipt => {
      await record(receipt);
      throw new Error('CONTROLLED_LOST_REPLY');
    };
    await assert.rejects(recoverDurableInterruptedProviderAttempt(lost, query), /CONTROLLED_LOST_REPLY/);
    assert.deepEqual(await recoverDurableInterruptedProviderAttempt(openOwner(root, facts.state.taskId), query), winner);
    assert.deepEqual(hashes(root), before);
    assert.equal(Object.keys(before).filter(path => /[\\/]outcome-/u.test(path)).length, 1);
  } finally {
    cleanup(root);
  }
});

test('existing legacy uncertainty is replayed exactly with an honest unobservable launch limitation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'uc03-provider-recovery-'));
  try {
    const { port, facts, claim, attempt, query } = await begun(root);
    const legacy = buildProviderOutcomeReceipt(facts.admission, claim, attempt, 'uncertain', { legacy: 'unknown' });
    assert.equal((await port.recordOutcome(legacy)).outcome, 'uncertain');
    const before = hashes(root);
    let replayed = 0;
    const record = port.recordOutcome.bind(port);
    port.recordOutcome = async receipt => {
      replayed += 1;
      assert.deepEqual(receipt, legacy);
      return record(receipt);
    };
    const result = await recoverDurableInterruptedProviderAttempt(port, query);
    assert.equal(replayed, 1, 'uncertain/uncertain still replays the owner tail');
    assert.equal(result?.status, 'reconciliation-required');
    assert.equal(result?.limitation, 'launch-history-not-observable');
    assert.deepEqual(hashes(root), before);
  } finally {
    cleanup(root);
  }
});

test('an observed winner committed by a separate owner faces the original losing uncertainty receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'uc03-provider-recovery-'));
  try {
    const { port, facts, claim, attempt, query } = await begun(root);
    assert.equal(
      (
        await port.confirmDispatch({
          claimId: claim.claimId,
          attemptId: attempt.attemptId,
          payloadDigest: facts.admission.requestContentDigest,
          expectedControlVersion: attempt.postBeginControlVersion,
          expectedEpoch: attempt.epoch,
        })
      ).outcome,
      'dispatched',
    );
    const observed = buildProviderOutcomeReceipt(facts.admission, claim, attempt, 'observed', { authoritative: true }, USAGE);
    const record = port.recordOutcome.bind(port);
    const seen: { losing?: AttemptOutcomeReceiptV02; winnerReply?: RecordReply; afterWinner?: Record<string, string>; losingReply?: RecordReply } = {};
    port.recordOutcome = async receipt => {
      seen.losing = receipt;
      // The observed winner commits first through a separate actual owner instance.
      seen.winnerReply = await openOwner(root, query.taskId).recordOutcome(observed);
      seen.afterWinner = { ...hashes(root) };
      // The original losing receipt then reaches the real owner unchanged.
      seen.losingReply = await record(receipt);
      return seen.losingReply;
    };
    const settled = await recoverDurableInterruptedProviderAttempt(port, query).then(
      value => ({ value }),
      (error: unknown) => ({ error }),
    );
    const { losing, winnerReply, afterWinner, losingReply } = seen;
    assert.ok(losing && winnerReply && afterWinner);
    assert.equal(losing.outcome, 'uncertain', 'the helper proposed conservative uncertainty');
    assert.notEqual(losing.receiptDigest, observed.receiptDigest);
    assert.equal(winnerReply.outcome, 'settled');
    assert.deepEqual(losingReply, { outcome: 'uncertain', receiptId: '' }, 'the real owner refuses the losing receipt without recording it');
    assert.deepEqual(settled, { value: null }, 'the losing receipt yields no recovery result');
    const storage = new StatePortStore(port.store, facts.state.taskId);
    assert.deepEqual(await storage.readOutcome(query.taskId, observed.receiptId), observed, 'the observed receipt is never overwritten');
    assert.deepEqual(hashes(root), afterWinner, 'the losing receipt changes no receipt, accounting or control bytes');
    const before = hashes(root);
    assert.equal(await recoverDurableInterruptedProviderAttempt(openOwner(root, query.taskId), query), null);
    assert.deepEqual(hashes(root), before);
  } finally {
    cleanup(root);
  }
});

test('authority published between E1 and recording may persist uncertainty, then null grants nothing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'uc03-provider-recovery-'));
  try {
    const { port, facts, attempt, query } = await begun(root);
    const storage = new StatePortStore(port.store, facts.state.taskId);
    const charged = (await port.loadTask(query.taskId))?.budgetLedgers;
    assert.ok(charged);
    const current = authorityFor(facts.admission);
    const next = { ...current, decisionAuthorityGeneration: current.decisionAuthorityGeneration + 1 };
    const record = port.recordOutcome.bind(port);
    const seen: { recorded?: AttemptOutcomeReceiptV02; reply?: RecordReply } = {};
    port.recordOutcome = async receipt => {
      // Authority changes through the real owner API after the first, separately locked E1 read.
      assert.equal((await openOwner(root, query.taskId).publishAuthority({ authorityRef: next })).status, 'published');
      seen.recorded = receipt;
      seen.reply = await record(receipt);
      return seen.reply;
    };
    assert.equal(await recoverDurableInterruptedProviderAttempt(port, query), null);
    const { recorded, reply } = seen;
    assert.ok(recorded && reply);
    assert.equal(recorded.outcome, 'uncertain');
    assert.deepEqual(reply, { outcome: 'uncertain', receiptId: recorded.receiptId }, 'recording had begun, so null is not a no-write claim');
    assert.deepEqual((await port.loadTask(query.taskId))?.budgetLedgers, charged, 'charges are never refunded');
    // Existing owner semantics persist the conservative receipt after recording began; it stays an uncertain hold.
    const persisted = await storage.readOutcome(query.taskId, recorded.receiptId);
    assert.deepEqual(persisted, recorded);
    assert.equal(persisted?.proposedEffects.accounting.disposition, 'hold');
    assert.deepEqual(persisted?.executorIdentity, attempt.executorIdentity);
    const control = rawJson(storage.statePath(query.taskId, 'control.json'));
    assert.deepEqual(control?.['activeAuthorityRef'], next);
    const before = hashes(root);
    assert.equal(await recoverDurableInterruptedProviderAttempt(openOwner(root, query.taskId), query), null, 'null grants no continuation');
    assert.deepEqual(hashes(root), before);
  } finally {
    cleanup(root);
  }
});

test('a concurrent authoritative observed outcome wins and closed recovery never overwrites it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'uc03-provider-recovery-'));
  try {
    const { port, facts, claim, attempt, query } = await begun(root);
    assert.equal(
      (
        await port.confirmDispatch({
          claimId: claim.claimId,
          attemptId: attempt.attemptId,
          payloadDigest: facts.admission.requestContentDigest,
          expectedControlVersion: attempt.postBeginControlVersion,
          expectedEpoch: attempt.epoch,
        })
      ).outcome,
      'dispatched',
    );
    const observed = buildProviderOutcomeReceipt(facts.admission, claim, attempt, 'observed', { authoritative: true }, USAGE);
    assert.equal((await port.recordOutcome(observed)).outcome, 'settled');
    const before = hashes(root);
    assert.equal(await recoverDurableInterruptedProviderAttempt(openOwner(root, query.taskId), query), null);
    assert.deepEqual(hashes(root), before);
  } finally {
    cleanup(root);
  }
});

test('unbound, foreign, extra and drifted queries refuse without changing persistent bytes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'uc03-provider-recovery-'));
  try {
    const { port, facts, query } = await begun(root);
    const before = hashes(root);
    const unbound = new DurableStatePortV02({ store: port.store });
    assert.equal(await recoverDurableInterruptedProviderAttempt(unbound, query), null);
    assert.equal(await recoverDurableInterruptedProviderAttempt(openOwner(root, 'foreign-task'), query), null);
    for (const invalid of [
      { ...query, observation: {} },
      { ...query, observedUsage: USAGE },
      { ...query, path: root },
      { ...query, runId: 'foreign-run' },
      { ...query, workspaceId: 'foreign-workspace' },
      { ...query, claimId: 'foreign-claim' },
      { ...query, attemptId: 'foreign-attempt' },
      { ...query, admission: { ...facts.admission, providerIdentity: { ...facts.admission.providerIdentity, configVersion: 'foreign' } } },
      { ...query, admission: { ...facts.admission, providerIdentity: { ...facts.admission.providerIdentity, pricingPolicyVersion: 'foreign' } } },
    ]) {
      assert.equal(await recoverDurableInterruptedProviderAttempt(port, invalid), null);
      assert.deepEqual(hashes(root), before);
    }
    assert.equal(await recoverDurableInterruptedPatchAttempt(port, query), null);
    assert.deepEqual(hashes(root), before);
    assert.ok(await recoverDurableInterruptedProviderAttempt(port, query), 'matched valid query recovers');
  } finally {
    cleanup(root);
  }
});

test('mixed dispatch, absent/mutated accounting and corrupt/ambiguous receipts are zero-write refusals', async () => {
  const root = mkdtempSync(join(tmpdir(), 'uc03-provider-recovery-'));
  try {
    const base = join(root, 'base');
    const { facts, query } = await begun(base);
    for (const fault of ['mixed', 'missing-ledger', 'mutated-ledger', 'corrupt', 'ambiguous'] as const) {
      const copy = join(root, fault);
      cpSync(base, copy, { recursive: true });
      const owner = openOwner(copy, query.taskId);
      const storage = new StatePortStore(owner.store, query.taskId);
      if (fault === 'mixed') {
        const attempt = await storage.readAttempt(query.taskId, query.attemptId);
        assert.ok(attempt);
        // Deliberately unsupported journal prefix; this is a refusal fixture, not a recovered commit.
        await storage.writeJson(storage.statePath(query.taskId, `attempt-${query.attemptId}.json`), { ...attempt, status: 'dispatched', dispatchConfirmed: true });
      } else if (fault === 'missing-ledger' || fault === 'mutated-ledger') {
        const task = await owner.loadTask(query.taskId);
        assert.ok(task?.budgetLedgers?.length);
        const ledgers = fault === 'missing-ledger' ? task.budgetLedgers.slice(1) : task.budgetLedgers.map((row, i) => (i === 0 ? { ...row, consumed: row.consumed + 1 } : row));
        await seedStatePortV02(owner.store, query.taskId, [{ record: { kind: 'task' }, value: { ...task, budgetLedgers: ledgers } }]);
      } else {
        const recovered = await recoverDurableInterruptedProviderAttempt(owner, query);
        assert.ok(recovered?.observation.outcome.status === 'recorded-outcome');
        const receipt = recovered.observation.outcome.receipt;
        if (fault === 'corrupt') writeFileSync(storage.statePath(query.taskId, `outcome-${receipt.receiptId}.json`), '{');
        else {
          const unsigned = { ...receipt, receiptId: 'ambiguous-receipt', receiptDigest: undefined };
          await storage.writeJson(storage.statePath(query.taskId, 'outcome-ambiguous-receipt.json'), { ...unsigned, receiptDigest: computeAttemptOutcomeDigest(unsigned) });
        }
      }
      const before = hashes(copy);
      assert.equal(await recoverDurableInterruptedProviderAttempt(owner, query), null, fault);
      assert.deepEqual(hashes(copy), before, fault);
    }
    assert.ok(await recoverDurableInterruptedProviderAttempt(openOwner(base, facts.state.taskId), query));
  } finally {
    cleanup(root);
  }
});

test('malformed IPC variants are rejected before typed use', () => {
  for (const malformed of [
    null,
    [],
    { type: 'unknown', pid: 1 },
    { type: 'barrier', pid: 0, phase: 'receipt' },
    { type: 'barrier', pid: 1, phase: 7 },
    { type: 'barrier', pid: 1, phase: 'R', fetches: -1 },
    { type: 'recovered', pid: 1, records: 1, ingress: [] },
    { type: 'recovered', pid: 1, records: 1, ingress: [], result: { status: 'uncertain-held' } },
    { type: 'recovered', pid: 1, records: 1, ingress: [], result: { status: 'resumed', observation: {} } },
    { type: 'recovered', pid: 1, records: 1, ingress: [{ before: { a: 'x' }, after: {} }], result: null },
    { type: 'settled', pid: 1, fetches: '1', outcomes: 1 },
  ]) {
    assert.throws(() => parseProviderMessage(malformed), /invalid IPC/, JSON.stringify(malformed));
  }
  assert.deepEqual(parseProviderMessage({ type: 'barrier', pid: 7, phase: 'R', fetches: 0, extra: 'ignored' }), { type: 'barrier', pid: 7, phase: 'R', fetches: 0 });
});

test('a reported spawn failure still cleans the fixture after awaiting every started child', async () => {
  const root = mkdtempSync(join(tmpdir(), 'uc03-provider-recovery-'));
  const started = superviseProviderChild(spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }), 'started');
  const failed = superviseProviderChild(spawn(join(root, 'missing-executable'), [], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }), 'failed');
  await assert.rejects(failed.message, /ENOENT/, 'the spawn failure is reported to the test');
  assert.ok(started.child.pid);
  await releaseProviderFixture([failed, started], () => cleanup(root));
  assert.equal(existsSync(root), false, 'cleanup ran despite the failed spawn');
  assert.ok(started.child.exitCode !== null || started.child.signalCode !== null, 'the started child was awaited before deletion');
});

for (const role of ['coder', 'reviewer'] as const) {
  for (const cut of ['R', 'D', 'U'] as const) {
    test(`${role}/${cut}: external death then fresh process records only conservative uncertainty`, { timeout: 20000 }, async t => {
      const root = mkdtempSync(join(tmpdir(), 'uc03-provider-recovery-'));
      const children: ProviderChild[] = [];
      try {
        const storeRoot = join(root, 'interrupted');
        const facts = fixture(role);
        const port = await seed(storeRoot, facts);
        const caller = launchProviderChild(storeRoot, role, cut, true);
        children.push(caller);
        const barrier = await expectProviderMessage(caller, 'barrier');
        assert.equal(barrier.phase, cut);
        assert.equal(barrier.pid, caller.child.pid);
        assert.equal(barrier.begins, 1);
        assert.equal(barrier.fetches, cut === 'R' ? 0 : 1);
        assert.equal(barrier.confirmations, cut === 'R' ? 0 : 1);
        assert.equal(barrier.outcomes, cut === 'U' ? 1 : 0);
        if (cut === 'U') assert.deepEqual(barrier.usage, USAGE, 'usage is only a dying-process observation');
        const before = await port.readInterruptedAttempt(queryFor(facts));
        assert.ok(before?.outcome.status === 'no-outcome');
        assert.equal(before.claimStatus, cut === 'R' ? 'attempting' : 'dispatched');
        assert.equal(before.attemptStatus, before.claimStatus);
        assert.deepEqual(before.task.budgetLedgers, heldLedgers(facts));
        await killLiveProviderChild(caller);
        // No IPC usage/observation is passed as recovery authority, only root, role and closed fixture query.
        const restore = launchProviderChild(storeRoot, role, 'complete');
        children.push(restore);
        const message = await expectProviderMessage(restore, 'recovered');
        assert.equal(message.pid, restore.child.pid);
        assert.notEqual(message.pid, barrier.pid);
        assert.deepEqual(await restore.closed, { code: 0, signal: null }, restore.output());
        assertRecoveryObservation(message.result, before, facts);
        assert.equal(message.result.status, cut === 'R' ? 'uncertain-held' : 'reconciliation-required');
        assertIngressUnchanged(message.ingress, `outcome-prov-out-${queryFor(facts).attemptId}.json`);
        const storage = new StatePortStore(port.store, facts.state.taskId);
        const claim = await storage.readClaim(facts.state.taskId, queryFor(facts).claimId);
        const attempt = await storage.readAttempt(facts.state.taskId, queryFor(facts).attemptId);
        assert.equal(claim?.dispatchConfirmed === true, cut !== 'R');
        assert.equal(attempt?.dispatchConfirmed === true, cut !== 'R');
        assert.equal(claim?.possibleLaunch === true, cut === 'R');
        assert.equal(attempt?.possibleLaunch === true, cut === 'R');
        const complete = hashes(storeRoot);
        assert.deepEqual(complete, message.ingress[1]?.after, 'no write after the hashed ingress calls');
        assert.deepEqual(await recoverDurableInterruptedProviderAttempt(openOwner(storeRoot, facts.state.taskId), queryFor(facts)), message.result);
        assert.deepEqual(hashes(storeRoot), complete, 'complete recovery replay adds no write');
        // The exact fresh envelope refused in the child must work in a matched store without its open claim.
        const fresh = fixture(role, message.result.observation.task, message.result.observation.control.controlVersion, true);
        const controlRoot = join(root, 'matched');
        await seed(controlRoot, fresh);
        const control = launchProviderChild(controlRoot, role, 'control', true, fresh);
        children.push(control);
        const settled = await expectProviderMessage(control, 'settled');
        assert.equal(settled.fetches, 1);
        assert.equal(settled.outcomes, 1);
        assert.deepEqual(await control.closed, { code: 0, signal: null }, control.output());
        t.diagnostic(
          JSON.stringify({
            role,
            cut,
            pidA: barrier.pid,
            pidB: message.pid,
            receipt: message.result.observation.outcome,
            hashes: complete,
            tier: 'controlled admission/fetch; actual selected store and OS kill',
          }),
        );
      } finally {
        await releaseProviderFixture(children, () => cleanup(root));
      }
    });
  }
}

for (const cut of IN_LOCK_CUTS) {
  test(`${cut}: owner killed inside its held task lock is excluded while live, then a fresh owner reclaims only its dead lock`, { timeout: 20000 }, async t => {
    const root = mkdtempSync(join(tmpdir(), 'uc03-provider-recovery-'));
    const children: ProviderChild[] = [];
    try {
      const { port, facts, query } = await begun(root);
      const initial = await port.readInterruptedAttempt(query);
      assert.ok(initial);
      const interrupted = launchProviderChild(root, 'coder', cut);
      children.push(interrupted);
      const barrier = await expectProviderMessage(interrupted, 'barrier');
      assert.equal(barrier.phase, cut);
      assert.equal(barrier.pid, interrupted.child.pid);
      // Parent-confirmed: the live child still holds the actual task lock after its committed write.
      process.kill(barrier.pid, 0);
      const lockFile = taskLockPath(port, query.taskId);
      const held = JSON.parse(readFileSync(lockFile, 'utf8')) as { pid: unknown; token: unknown };
      assert.equal(held.pid, barrier.pid);
      assert.equal(typeof held.token, 'string');
      const prefix = rawPrefix(port, query);
      assert.equal(prefix.link, true);
      assert.equal(prefix.controlVersion, initial.control.controlVersion, 'the control tail has not run');
      assert.equal(prefix.outcome === null, cut === 'link', 'link-only precedes the receipt write');
      assert.equal(prefix.attempt, cut === 'attempt' || cut === 'claim' ? 'uncertain' : 'attempting');
      assert.equal(prefix.claim, cut === 'claim' ? 'uncertain' : 'attempting');
      // An old timestamp never displaces a live owner; a contender waits its bound and writes nothing.
      utimesSync(lockFile, OLD, OLD);
      const lockBytes = readFileSync(lockFile);
      const atBarrier = hashes(root);
      await assert.rejects(recoverDurableInterruptedProviderAttempt(openOwner(root, query.taskId), query), /busy \/ already locked/);
      assert.deepEqual(hashes(root), atBarrier);
      assert.deepEqual(readFileSync(lockFile), lockBytes);
      await killLiveProviderChild(interrupted);
      assert.deepEqual(readFileSync(lockFile), lockBytes, 'death leaves the owner lock behind');
      const atDeath = hashes(root);
      assert.deepEqual(atDeath, atBarrier);
      if (cut === 'link') {
        // Dead-lock recovery alone never repairs the unsupported link-only prefix.
        assert.equal(await recoverDurableInterruptedProviderAttempt(openOwner(root, query.taskId), query), null);
        assert.deepEqual(hashes(root), atDeath);
        assert.equal(rawPrefix(port, query).outcome, null, 'no uncertainty receipt is fabricated');
        assert.equal(existsSync(lockFile), false);
        return;
      }
      const restore = launchProviderChild(root, 'coder', 'complete');
      children.push(restore);
      const message = await expectProviderMessage(restore, 'recovered');
      assert.notEqual(message.pid, barrier.pid);
      assert.deepEqual(await restore.closed, { code: 0, signal: null }, restore.output());
      assert.equal(message.records, 1);
      assert.ok(message.result.observation.outcome.status === 'recorded-outcome');
      assert.deepEqual(message.result.observation.outcome.receipt, prefix.outcome, 'exact committed receipt replay, never regenerated');
      assertRecoveryObservation(message.result, initial, facts);
      assertIngressUnchanged(message.ingress, `outcome-prov-out-${query.attemptId}.json`);
      assert.equal(existsSync(lockFile), false, 'the dead lock was reclaimed and the new owner released its own');
      const complete = hashes(root);
      assert.deepEqual(await recoverDurableInterruptedProviderAttempt(openOwner(root, query.taskId), query), message.result);
      assert.deepEqual(hashes(root), complete);
      t.diagnostic(
        JSON.stringify({ cut, pidA: barrier.pid, pidB: message.pid, lockPid: held.pid, written: barrier.written, receipt: message.result.observation.outcome.receipt.receiptDigest, hashes: complete }),
      );
    } finally {
      await releaseProviderFixture(children, () => cleanup(root));
    }
  });
}

test('commit: lost reply after the released full commit replays exactly with no further writes', { timeout: 20000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'uc03-provider-recovery-'));
  const children: ProviderChild[] = [];
  try {
    const { port, facts, query } = await begun(root);
    const initial = await port.readInterruptedAttempt(query);
    assert.ok(initial);
    const interrupted = launchProviderChild(root, 'coder', 'commit');
    children.push(interrupted);
    const barrier = await expectProviderMessage(interrupted, 'barrier');
    assert.equal(barrier.phase, 'commit');
    assert.equal(barrier.pid, interrupted.child.pid);
    assert.equal(existsSync(taskLockPath(port, query.taskId)), false, 'this window is outside the released lock');
    const before = await port.readInterruptedAttempt(query);
    const prior = await new StatePortStore(port.store, query.taskId).readOutcome(query.taskId, `prov-out-${query.attemptId}`);
    assert.ok(before?.outcome.status === 'recorded-outcome');
    assert.ok(prior);
    assert.equal(before.attemptStatus, 'uncertain');
    assert.equal(before.claimStatus, 'uncertain');
    assert.equal(before.control.controlVersion, initial.control.controlVersion + 1);
    await killLiveProviderChild(interrupted);
    const atDeath = hashes(root);
    const restore = launchProviderChild(root, 'coder', 'complete');
    children.push(restore);
    const message = await expectProviderMessage(restore, 'recovered');
    assert.notEqual(message.pid, barrier.pid);
    assert.deepEqual(await restore.closed, { code: 0, signal: null }, restore.output());
    assert.ok(message.result.observation.outcome.status === 'recorded-outcome');
    assert.deepEqual(message.result.observation.outcome.receipt, prior, 'exact owner receipt replay, never regenerated');
    assertRecoveryObservation(message.result, initial, facts);
    assertIngressUnchanged(message.ingress, `outcome-prov-out-${query.attemptId}.json`);
    const complete = hashes(root);
    assert.deepEqual(complete, atDeath, 'lost full-commit reply has no further writes');
    assert.deepEqual(await recoverDurableInterruptedProviderAttempt(openOwner(root, query.taskId), query), message.result);
    assert.deepEqual(hashes(root), complete);
    t.diagnostic(JSON.stringify({ cut: 'commit', pidA: barrier.pid, pidB: message.pid, receipt: prior.receiptDigest, hashes: complete }));
  } finally {
    await releaseProviderFixture(children, () => cleanup(root));
  }
});
