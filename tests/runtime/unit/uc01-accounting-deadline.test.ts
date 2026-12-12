/** Public durable accounting deadline/refusal and post-deadline settlement controls. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BudgetTracker } from '../../../src/persistence/accounting.ts';
import { UC01AccountingAdapter } from '../../../src/persistence/adapters/uc01-adapter.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { getJournalLockId } from '../../../src/persistence/lock.ts';
import { createUC01DurableAccountingAdapter } from '../../../src/uc01/real-adapters.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { fixtureLimits } from '../../../src/uc01/contracts.ts';
import type { OperationContext } from '../../../src/uc01/assessment-ports.ts';

const ceiling = { inputTokens: 100, outputTokens: 50, totalTokens: 150, costUnits: 1, pricingId: 'price-1' };
const ledgers = () => ['tokens', 'cost'].map(kind => ({ scope: 'task' as const, kind: kind as 'tokens' | 'cost', limit: 1000, consumed: 0, reservations: [], configurationId: 'cfg-1', version: 1 }));
const context = (deadlineEpochMs: number): OperationContext => ({
  taskId: 'task-deadline',
  runId: 'run-1',
  invocationId: 'invocation-1',
  repositoryId: 'repository-1',
  workspaceId: 'workspace-1',
  repositorySnapshotDigest: 'a'.repeat(64),
  configId: 'config-1',
  configVersion: '1',
  policyId: 'policy-1',
  policyVersion: '1',
  operationId: 'operation-1',
  requestId: 'request-1',
  accountingRef: 'account-1',
  deadlineEpochMs,
  limits: fixtureLimits,
});

test('deadline elapsed during journal restoration refuses without changing an existing reservation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'uc01-restore-deadline-'));
  let now = Date.now() + 1_000_000;
  let expireOnLoad = false;
  const deadline = now + 100;
  class DelayedStore extends DurableStore {
    override async loadBudgetJournal(taskId: string) {
      const journal = await super.loadBudgetJournal(taskId);
      if (expireOnLoad) now = deadline;
      return journal;
    }
  }
  const store = new DelayedStore(root);
  const tracker = new BudgetTracker(ledgers());
  const adapter = new UC01AccountingAdapter(tracker, store, undefined, () => now);
  try {
    assert.equal((await adapter.reserve({ ...context(deadline), requestId: 'held-1' }, ceiling)).ok, true);
    const before = await store.loadBudgetJournal('task-deadline');
    const available = tracker.getAvailable('task', 'tokens');
    expireOnLoad = true;
    const result = await adapter.reserve(context(deadline), ceiling);
    assert.equal(result.ok, false, 'restoration crossing the deadline must refuse the new reservation');
    assert.equal(result.reasonCode, 'deadline-exceeded');
    assert.deepEqual(await store.loadBudgetJournal('task-deadline'), before);
    assert.equal(tracker.getAvailable('task', 'tokens'), available);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('durable caller translates post-lock expiry to timeout and leaves no token or cost hold', async t => {
  const root = await mkdtemp(join(tmpdir(), 'uc01-caller-deadline-'));
  let now = Date.now() + 1_000_000;
  const operation = context(now + 100);
  const store = new DurableStore(root);
  let acquired!: () => void, release!: () => void, entered!: () => void;
  const held = new Promise<void>(resolve => {
    acquired = resolve;
  });
  const started = new Promise<void>(resolve => {
    entered = resolve;
  });
  const holder = store.withLockRetry(getJournalLockId(operation.taskId), async () => {
    acquired();
    await new Promise<void>(resolve => {
      release = resolve;
    });
  });
  const original = UC01AccountingAdapter.prototype.reserve;
  const observed = t.mock.method(UC01AccountingAdapter.prototype, 'reserve', function (this: UC01AccountingAdapter, ...args: Parameters<UC01AccountingAdapter['reserve']>) {
    entered();
    return original.apply(this, args);
  });
  try {
    await held;
    const caller = createUC01DurableAccountingAdapter({ storeRoot: root, now: () => now });
    const admission = { kind: 'admitted' as const, admissionRef: 'admission-1', requestId: operation.requestId, contextDigest: computeCanonicalSha256(operation).slice(7) };
    const pending = caller.reserve(operation, admission, ceiling);
    await started;
    now = operation.deadlineEpochMs;
    release();
    await holder;
    assert.deepEqual(await pending, { kind: 'failure', status: 'timeout', reasonCode: 'deadline-exceeded', eventRef: 'uc04-accounting' });
    assert.equal(await store.loadBudgetJournal(operation.taskId), null, 'expired reserve must leave no durable token or cost holds');
    const retry = { ...operation, deadlineEpochMs: now + 100 };
    const freshAdmission = { ...admission, contextDigest: computeCanonicalSha256(retry).slice(7) };
    assert.deepEqual(
      await caller.reserve(retry, freshAdmission, ceiling),
      { kind: 'reserved', reservationRef: operation.requestId, requestId: operation.requestId },
      'failed receipt must not strand a later freshly admitted attempt',
    );
    const journal = await store.loadBudgetJournal(operation.taskId);
    assert.equal(journal?.ledgers.find(ledger => ledger.kind === 'tokens')?.reservations[0]?.amount, 150);
  } finally {
    observed.mock.restore();
    release();
    await holder;
    await rm(root, { recursive: true, force: true });
  }
});

test('an ordinary reservation can still settle and reconcile after its deadline', async () => {
  const root = await mkdtemp(join(tmpdir(), 'uc01-settle-deadline-'));
  let now = Date.now() + 1_000_000;
  const operation = context(now + 100);
  const tracker = new BudgetTracker(ledgers()),
    store = new DurableStore(root);
  const adapter = new UC01AccountingAdapter(tracker, store, undefined, () => now);
  try {
    const held = await adapter.reserve(operation, ceiling);
    assert.equal(held.ok, true);
    assert.ok(held.reservationRef);
    assert.equal((await adapter.reserve({ ...operation, requestId: 'uncertain-2' }, ceiling)).ok, true);
    now = operation.deadlineEpochMs + 1;
    const settled = await adapter.settle(operation, held.reservationRef, { inputTokens: 60, outputTokens: 20, totalTokens: 80, costUnits: 1, state: 'settled', reservationRef: held.reservationRef });
    assert.equal(settled.kind, 'settled');
    assert.equal(settled.consumedTokens, 80);
    const reconciled = await adapter.reconcileAfterInterrupt(operation.taskId, operation.runId);
    assert.equal(reconciled.blindReplayPrevented, true);
    assert.equal(reconciled.preservedConsumedTokens, 230, 'uncertain reservation retains its ceiling after the deadline');
    const journal = await store.loadBudgetJournal(operation.taskId);
    assert.equal(journal?.ledgers.flatMap(ledger => ledger.reservations).length, 0);
    assert.equal(journal?.ledgers.find(ledger => ledger.kind === 'tokens')?.consumed, 230);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
