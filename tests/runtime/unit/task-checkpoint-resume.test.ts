/** Task/checkpoint consumers use the public port; only malformed fixtures use the test seed entry. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DurableStore } from '../../../src/persistence/store.ts';
import { DurableStatePortV02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import { seedStatePortV02, snapshotStatePortSeedV02 } from '../fixtures/state-port-v02-seed.ts';
import { createTestTaskState } from '../support/uc03/state-fixtures.ts';

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'task-checkpoint-resume-'));
  const store = new DurableStore(root);
  await store.init();
  const initial = createTestTaskState();
  const open = () => new DurableStatePortV02({ store: new DurableStore(root), taskId: initial.taskId });
  return { root, store, initial, open };
}

test('public creation, checkpoint read and resume preserve the saved task after reopen', async () => {
  const { root, store, initial, open } = await fixture();
  try {
    const port = open();
    const created = await port.transition(initial, 0);
    assert.deepEqual(created, initial);
    assert.deepEqual(await port.loadTask(initial.taskId), initial);
    await port.checkpoint(created);
    const before = await snapshotStatePortSeedV02(store);
    const resumed = await open().recover(initial.taskId);
    assert.deepEqual(resumed, initial);
    assert.deepEqual(await snapshotStatePortSeedV02(store), before, 'resume only reads saved state');
    assert.notEqual(resumed.evidenceRefs, initial.evidenceRefs, 'returned nested data is detached');
    assert.deepEqual(await open().recover(initial.taskId), initial, 'a returned snapshot is detached');
    assert.equal(open().readControlHead(initial.taskId), null, 'creation without explicit authority grants none');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('unknown tasks and missing checkpoints refuse recovery without replacement records or authority', async () => {
  const { root, store, initial, open } = await fixture();
  try {
    const before = await snapshotStatePortSeedV02(store);
    assert.equal(await open().loadTask('task-missing'), null);
    await assert.rejects(open().recover('task-missing'), /No checkpoint found/);
    await assert.rejects(open().checkpoint(initial), /Checkpoint requires an existing task/);
    assert.equal(open().readControlHead('task-missing'), null);
    assert.deepEqual(await snapshotStatePortSeedV02(store), before);
    await open().transition(initial, 0);
    await seedStatePortV02(store, initial.taskId, [{ record: { kind: 'checkpoint' }, missing: true }]);
    const missing = await snapshotStatePortSeedV02(store);
    await assert.rejects(open().recover(initial.taskId), /No checkpoint found/);
    assert.deepEqual(await open().loadTask(initial.taskId), initial);
    assert.deepEqual(await snapshotStatePortSeedV02(store), missing);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('corrupt checkpoint and task records refuse without overwriting bytes or creating authority', async () => {
  const { root, store, initial, open } = await fixture();
  try {
    await open().transition(initial, 0);
    for (const kind of ['checkpoint', 'task'] as const) {
      for (const text of ['{', 'null', JSON.stringify({ ...initial, stateVersion: 0 })]) {
        await seedStatePortV02(store, initial.taskId, [{ record: { kind }, text }]);
        const before = await snapshotStatePortSeedV02(store);
        await assert.rejects(open().recover(initial.taskId));
        if (kind === 'task') await assert.rejects(open().loadTask(initial.taskId));
        assert.equal(open().readControlHead(initial.taskId), null);
        assert.deepEqual(await snapshotStatePortSeedV02(store), before);
        await seedStatePortV02(store, initial.taskId, [{ record: { kind }, value: initial }]);
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('interrupted checkpoint resume cannot overwrite newer task progress or duplicate a committed transition', async () => {
  const { root, store, initial, open } = await fixture();
  try {
    const port = open();
    await port.transition(initial, 0);
    const next = { ...initial, stateVersion: 2, node: 'Investigate' as const, nextAction: 'investigate' };
    assert.deepEqual(await port.transition(next, 1), next);
    // The process stopped after committing task progress, before updating its checkpoint.
    const resumed = await open().recover(initial.taskId);
    assert.deepEqual(resumed, initial, 'recovery returns the last explicit checkpoint');
    const before = await snapshotStatePortSeedV02(store);
    await assert.rejects(open().checkpoint(resumed), /CAS conflict/);
    await assert.rejects(open().transition(next, 1), /CAS conflict/);
    assert.deepEqual(await open().loadTask(initial.taskId), next);
    assert.deepEqual(await snapshotStatePortSeedV02(store), before, 'stale replay changes no state or accounting');
    await open().checkpoint(next);
    const committed = await snapshotStatePortSeedV02(store);
    await open().checkpoint(next);
    assert.deepEqual(await open().recover(initial.taskId), next);
    assert.deepEqual(await snapshotStatePortSeedV02(store), committed, 'exact checkpoint replay has no duplicate effect');
    await assert.rejects(open().checkpoint({ ...next, nextAction: 'conflicting' }), /Conflicting same-version checkpoint/);
    assert.deepEqual(await snapshotStatePortSeedV02(store), committed);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
