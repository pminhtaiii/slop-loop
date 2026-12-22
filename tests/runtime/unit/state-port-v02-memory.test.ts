import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { MemoryStateRecords } from '../support/memory-state-records.ts';
import { DEFAULT_CONTROL } from '../../../src/persistence/adapters/state-port-test-support.ts';
import { journalSnapshotV02 } from '../../../src/approvals/control-v02.ts';
import { MemoryStatePortV02 } from '../support/uc03/memory-state.ts';
import { createTestTaskState, createTestProviderUsage, createTestLedgers } from '../support/uc03/state-fixtures.ts';

test('first creation retains a pause and refuses switching the bound task', async () => {
  const port = new MemoryStatePortV02({ initialMode: 'paused' });
  const state = createTestTaskState();
  await port.transition(state, 0);
  const snapshot = port.getJournalSnapshot();
  assert.equal(snapshot.mode, 'paused');
  assert.ok(journalSnapshotV02(snapshot));
  const seeded = new MemoryStatePortV02({ initialMode: 'paused', initialTaskState: state });
  assert.deepEqual(seeded.getJournalSnapshot(), snapshot);
  assert.ok(state.taskContext);
  const other = { ...state, taskId: 'other', taskContext: { ...state.taskContext, taskId: 'other' } };
  await assert.rejects(port.transition(other, 0), /configured task/u);
  assert.equal(await port.loadTask(other.taskId), null);
  assert.deepEqual(port.getJournalSnapshot(), snapshot);
});

test('delayed creation preserves the configured runnable control counters', async () => {
  const port = new MemoryStatePortV02({ initialControlVersion: 7, initialEpoch: 3 });
  const before = port.getJournalSnapshot();
  await port.transition(createTestTaskState(), 0);
  assert.deepEqual(port.getJournalSnapshot(), before);
  assert.ok(journalSnapshotV02(before));
});

test('published maximum-length policy IDs remain readable without widening ordinary identifiers', async () => {
  const port = new MemoryStatePortV02({ initialTaskState: createTestTaskState() });
  const authorityRef = { policyId: 'p'.repeat(127), policyVersion: 'v1', configId: 'c', configVersion: 'v1', issuerKeyRef: 'key', decisionAuthorityGeneration: 1 };
  const receipt = await port.publishAuthority({ authorityRef });
  assert.equal(receipt.status, 'published');
  const journal = port.getJournalSnapshot();
  assert.ok(journalSnapshotV02(journal));
  assert.equal(journal.authorityPublications[0]?.publicationId, receipt.publicationId);
  assert.equal(journalSnapshotV02({ ...journal, authorityPublications: [{ ...journal.authorityPublications[0], generation: 2 }] }), null);
});

test('legacy accounting retains pre-task ledgers and commits bundles and reconciled usage exactly once', async () => {
  const initialTaskState = createTestTaskState();
  const { taskId, runId } = initialTaskState;
  const empty = new MemoryStatePortV02({ currentTaskId: taskId, currentRunId: runId, initialLedgers: createTestLedgers() });
  await empty.getUnderlying().reserve('task', 'tokens', 500, 'pre');
  assert.ok(empty.getLedgers().some(ledger => ledger.reservations.some(row => row.keyedId === 'pre')));
  await assert.rejects(empty.transition(initialTaskState, 0), /Stale creation accounting/u);
  assert.equal(await empty.loadTask(taskId), null);
  const current = empty.getLedgers();
  const created = await empty.transition({ ...initialTaskState, budgetLedgers: current }, 0);
  assert.deepEqual(created.budgetLedgers, current);
  const usage = createTestProviderUsage();
  const port = new MemoryStatePortV02({ initialTaskState, reconciliationUsage: { bundle: usage } });
  const legacy = port.getUnderlying();
  const items = [{ scope: 'task', kind: 'tokens', amount: 500 }] as const;
  const receipt = await legacy.reserveMany(items, 'bundle');
  assert.deepEqual(await legacy.reserveMany(items, 'bundle'), receipt);
  await assert.rejects(legacy.reserveMany([{ ...items[0], amount: 501 }], 'bundle'));
  const tokens = async () => (await port.loadTask(taskId))?.budgetLedgers?.find(item => item.scope === 'task' && item.kind === 'tokens');
  const reserved = await tokens();
  assert.equal(reserved?.reservations[0]?.keyedId, 'bundle');
  assert.ok(reserved);
  await legacy.reconcileUncertain('bundle', { reason: 'observed', observedUsage: usage });
  const settled = await tokens();
  assert.deepEqual(settled?.reservations, []);
  assert.equal(settled?.consumed, reserved.consumed + (usage.billableTokens ?? usage.inputTokens + usage.outputTokens));
  await legacy.settle('bundle', usage);
  assert.deepEqual(await tokens(), settled);
});

test('memory control records are isolated, reject malformed values and never create task files', async () => {
  const first = new MemoryStateRecords();
  const second = new MemoryStateRecords();
  const taskId = `isolated-${process.pid}`;
  const record = { kind: 'control' } as const;
  const value = { ...DEFAULT_CONTROL };
  first.seed(taskId, [{ record, value }]);
  value.controlVersion++;
  assert.deepEqual(await first.store.readPersistedControl(taskId), DEFAULT_CONTROL);
  assert.equal(await second.store.readPersistedControl(taskId), null);
  first.seed(taskId, [{ record, value: null }]);
  await assert.rejects(first.store.readPersistedControl(taskId), /Corrupted UC-03 control record/u);
  assert.equal(existsSync(first.storage.taskDir(taskId)), false);
});

test('memory task writes remain serialized after an operation rejects', async () => {
  const { store } = new MemoryStateRecords();
  const events: string[] = [];
  const failed = store.locked('task-1', async () => {
    events.push('start');
    await Promise.resolve();
    events.push('failed');
    throw new Error('interrupted');
  });
  const next = store.locked('task-1', async () => events.push('next'));
  await Promise.all([assert.rejects(failed, /interrupted/u), next]);
  assert.deepEqual(events, ['start', 'failed', 'next']);
});
