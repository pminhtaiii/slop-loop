import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { MemoryStateRecords } from '../support/uc03/memory-state-records.ts';
import { DEFAULT_CONTROL } from '../../../src/persistence/adapters/state-port-v02-types.ts';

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
