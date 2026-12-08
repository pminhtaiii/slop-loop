/** Actual selected owner/process boundaries with declared synthetic admission and never-network fetch. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import test from 'node:test';
import { computeAttemptOutcomeDigest } from '../../../src/contracts/foundation/uc03.ts';
import { buildProviderOutcomeReceipt } from '../../../src/foundation/model-v02-dispatch.ts';
import { recoverDurableInterruptedPatchAttempt } from '../../../src/foundation/durable-recovery-handoffs.ts';
import type { InterruptedProviderRecoveryResultV02 } from '../../../src/foundation/durable-interrupted-provider-recovery.ts';
import { StatePortStore } from '../../../src/persistence/adapters/state-port-v02-storage.ts';
import { recoverDurableInterruptedProviderAttempt } from '../../../src/foundation/durable-interrupted-provider-recovery.ts';
import { DurableStatePortV02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import { authorityFor } from '../../../src/persistence/adapters/state-port-v02-admission.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { createTestExecutorIdentityV02 } from '../support/uc03/state-fixtures.ts';
import { fixture, openOwner, queryFor, USAGE, type Fixture } from '../support/uc03/provider-reservation-restart-child.ts';
import { assertRecoveryObservation, heldLedgers, killLiveProviderChild, launchProviderChild, terminateProviderChild, type ProviderChild } from '../support/uc03/interrupted-provider-recovery-child.ts';

function hashes(root: string): Record<string, string> {
  const result: Record<string, string> = {};
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === 'locks') continue;
      assert.equal(entry.isSymbolicLink(), false);
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else {
        assert.ok(entry.isFile());
        result[relative(root, path)] = createHash('sha256').update(readFileSync(path)).digest('hex');
      }
    }
  };
  visit(root);
  return result;
}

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
    // Both helpers overlap, but owner IO is ordered: the selected store rejects lock contention.
    const pending = recoverDurableInterruptedProviderAttempt(first, query);
    void pending.catch(() => undefined);
    let winner: InterruptedProviderRecoveryResultV02 | null;
    try {
      await waiting;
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
    const record = port.recordOutcome.bind(port);
    port.recordOutcome = async () => record(observed);
    assert.equal(await recoverDurableInterruptedProviderAttempt(port, query), null);
    const storage = new StatePortStore(port.store, facts.state.taskId);
    assert.deepEqual(await storage.readOutcome(query.taskId, observed.receiptId), observed);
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
        await storage.writeTask(query.taskId, { ...task, budgetLedgers: ledgers });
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
        const barrier = await caller.message;
        assert.equal(barrier.type, 'barrier', caller.output());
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
        const message = await restore.message;
        assert.equal(message.type, 'recovered', restore.output());
        assert.equal(message.pid, restore.child.pid);
        assert.notEqual(message.pid, barrier.pid);
        assert.deepEqual(await restore.closed, { code: 0, signal: null }, restore.output());
        assert.ok(message.result);
        assertRecoveryObservation(message.result, before, facts);
        assert.equal(message.result.status, cut === 'R' ? 'uncertain-held' : 'reconciliation-required');
        const storage = new StatePortStore(port.store, facts.state.taskId);
        const claim = await storage.readClaim(facts.state.taskId, queryFor(facts).claimId);
        const attempt = await storage.readAttempt(facts.state.taskId, queryFor(facts).attemptId);
        assert.equal(claim?.dispatchConfirmed === true, cut !== 'R');
        assert.equal(attempt?.dispatchConfirmed === true, cut !== 'R');
        assert.equal(claim?.possibleLaunch === true, cut === 'R');
        assert.equal(attempt?.possibleLaunch === true, cut === 'R');
        const complete = hashes(storeRoot);
        assert.deepEqual(await recoverDurableInterruptedProviderAttempt(openOwner(storeRoot, facts.state.taskId), queryFor(facts)), message.result);
        assert.deepEqual(hashes(storeRoot), complete, 'complete recovery and public ingress refusals add no write');
        // The exact fresh envelope refused in the child must work in a matched store without its open claim.
        const fresh = fixture(role, message.result.observation.task, message.result.observation.control.controlVersion, true);
        const controlRoot = join(root, 'matched');
        await seed(controlRoot, fresh);
        const control = launchProviderChild(controlRoot, role, 'control', true, fresh);
        children.push(control);
        const settled = await control.message;
        assert.equal(settled.type, 'settled', control.output());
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
        await Promise.all(children.map(terminateProviderChild));
        cleanup(root);
      }
    });
  }
}

for (const cut of ['receipt', 'attempt', 'claim', 'commit', 'link'] as const) {
  test(`${cut}: actual recovery write cut survives external kill and exact fresh-owner replay`, { timeout: 20000 }, async t => {
    const root = mkdtempSync(join(tmpdir(), 'uc03-provider-recovery-'));
    const children: ProviderChild[] = [];
    try {
      const { port, facts, query } = await begun(root);
      const initial = await port.readInterruptedAttempt(query);
      assert.ok(initial);
      const interrupted = launchProviderChild(root, 'coder', cut);
      children.push(interrupted);
      const barrier = await interrupted.message;
      assert.equal(barrier.type, 'barrier', interrupted.output());
      assert.equal(barrier.phase, cut);
      assert.equal(barrier.pid, interrupted.child.pid);
      const before = await port.readInterruptedAttempt(query); // IPC is outside the released owner lock.
      const storage = new StatePortStore(port.store, query.taskId);
      const prior = await storage.readOutcome(query.taskId, `prov-out-${query.attemptId}`);
      if (cut === 'link') assert.equal(before, null, 'link-only is a refusal, not recovery coverage');
      else {
        assert.ok(before?.outcome.status === 'recorded-outcome');
        assert.ok(prior);
        assert.equal(before.attemptStatus, cut === 'receipt' ? 'attempting' : 'uncertain');
        assert.equal(before.claimStatus, cut === 'receipt' || cut === 'attempt' ? 'attempting' : 'uncertain');
        assert.equal(before.control.controlVersion, initial.control.controlVersion + (cut === 'commit' ? 1 : 0));
      }
      await killLiveProviderChild(interrupted);
      const atDeath = hashes(root);
      if (cut === 'link') {
        assert.equal(await recoverDurableInterruptedProviderAttempt(openOwner(root, query.taskId), query), null);
        assert.deepEqual(hashes(root), atDeath);
      } else {
        const restore = launchProviderChild(root, 'coder', 'complete');
        children.push(restore);
        const message = await restore.message;
        assert.equal(message.type, 'recovered', restore.output());
        assert.notEqual(message.pid, barrier.pid);
        assert.deepEqual(await restore.closed, { code: 0, signal: null }, restore.output());
        assert.ok(message.result?.observation.outcome.status === 'recorded-outcome');
        assert.deepEqual(message.result.observation.outcome.receipt, prior, 'exact owner receipt replay, never regenerated');
        assertRecoveryObservation(message.result, initial, facts);
        const complete = hashes(root);
        if (cut === 'commit') assert.deepEqual(complete, atDeath, 'lost full-commit reply has no further writes');
        assert.deepEqual(await recoverDurableInterruptedProviderAttempt(openOwner(root, query.taskId), query), message.result);
        assert.deepEqual(hashes(root), complete);
        t.diagnostic(JSON.stringify({ cut, pidA: barrier.pid, pidB: message.pid, receipt: prior?.receiptDigest, hashes: complete }));
      }
    } finally {
      await Promise.all(children.map(terminateProviderChild));
      cleanup(root);
    }
  });
}
