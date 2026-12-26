import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recoveryFixture } from './task-recovery.fixture.ts';

test('reopening recovers the next step locally and Resume advances once despite developer drift', async t => {
  const f = await recoveryFixture();
  t.after(f.close);
  const taskId = await f.start();
  f.save('main.py', 'developer changes');
  const selection = await f.restart();
  const task = { selection, taskId };
  const info = await f.post('/recover', task);
  assert.equal(info.status, 'recovered');
  assert.equal(info.next, 'verify');
  assert.equal(info.diverged, true);
  assert.equal(info.sequence, 2);
  assert.deepEqual(f.calls, ['admit', 'initial']);
  const resume = { ...task, revision: info.revision };
  assert.equal((await f.post('/resume', resume)).status, 'saved');
  assert.equal((await f.post('/resume', resume)).status, 'held');
  assert.deepEqual(f.calls, ['admit', 'initial', 'resume', 'continued-draft']);
  assert.equal(f.git('rev-list', '--count', 'refs/studio/' + taskId + '/checkpoint'), '2');
});
import { join } from 'node:path';
import { readFileSync, writeFileSync, unlinkSync, existsSync } from 'node:fs';

test('a vanished unchanged-tree approval transition cannot silently roll the journal back', async t => {
  const f = await recoveryFixture();
  t.after(f.close);
  Object.assign(f.run, {
    async run({ events }: Parameters<typeof f.run.run>[0]) {
      await events.batch({ 'main.py': 'draft' });
      Object.assign(f.state, { approval: { id: 'hold', binding: 'v1', status: 'pending' } });
      await events.before('approval');
      throw Error('crash');
    },
  });
  const taskId = await f.start();
  const folder = join(f.directory, 'tasks', taskId);
  unlinkSync(join(folder, '3.intent.json'));
  unlinkSync(join(folder, '3.saved.json'));
  const selection = await f.restart();
  assert.equal((await f.post('/recover', { taskId, selection })).status, 'held');
  assert.deepEqual(f.calls, ['admit']);
});

test('interrupted Git writes and unexplained workspace bytes remain untouched, exact effects reconcile once', async t => {
  const f = await recoveryFixture();
  t.after(f.close);
  const taskId = await f.start();
  const selection = await f.restart();
  const task = { taskId, selection };
  const folder = join(f.directory, 'tasks', taskId);
  const file = join(folder, 'work', 'main.py');
  const intent = join(folder, '2.intent.json');
  const receipt = join(folder, '2.saved.json');
  const ref = 'refs/studio/' + taskId + '/checkpoint';
  const commit = f.git('rev-parse', ref);
  const before = f.git('rev-parse', ref + '^');
  const expected = readFileSync(receipt);
  const original = readFileSync(intent, 'utf8');
  unlinkSync(receipt);
  f.git('update-ref', ref, before, commit);
  assert.equal((await f.post('/recover', task)).status, 'held');
  assert.equal(existsSync(receipt), false);
  assert.equal(f.git('rev-parse', ref), before);
  f.git('update-ref', ref, commit, before);
  writeFileSync(file, 'unexplained');
  assert.equal((await f.post('/recover', task)).status, 'held');
  assert.equal(readFileSync(file, 'utf8'), 'unexplained');
  assert.equal(existsSync(receipt), false);
  writeFileSync(file, 'draft');
  writeFileSync(intent, original.replace(taskId, '0'.repeat(64)));
  assert.equal((await f.post('/recover', task)).status, 'held');
  writeFileSync(intent, original);
  const first = await f.post('/recover', task);
  assert.equal(first.status, 'recovered');
  assert.deepEqual(readFileSync(receipt), expected);
  assert.deepEqual(await f.post('/recover', task), first);
  assert.equal(f.git('rev-parse', ref), commit);
  unlinkSync(join(folder, '1.saved.json'));
  assert.equal((await f.post('/recover', task)).status, 'held');
  assert.deepEqual(f.calls, ['admit', 'initial']);
});

test('pending, rejected and uncertain settlement preserve holds and never call the continuation', async t => {
  const f = await recoveryFixture();
  t.after(f.close);
  for (const reason of ['pending', 'rejected', 'settlement']) {
    const budget = { name: 'tokens', limit: 10, consumed: 2, reserved: reason === 'settlement' ? 3 : 0 };
    Object.assign(f.state, { approval: reason === 'settlement' ? null : { id: 'gate', binding: 'v1', status: reason }, budgets: [budget] });
    const taskId = await f.start();
    const selection = await f.restart();
    const info = await f.post('/recover', { taskId, selection });
    assert.equal(info.status, 'held');
    assert.equal(info.reason, reason);
    assert.deepEqual(info.budgets, [budget]);
    assert.equal((await f.post('/resume', { taskId, selection, revision: info.revision })).status, 'held');
  }
  assert.deepEqual(f.calls, ['admit', 'admit', 'admit', 'initial']);
});

test('changed approval binding requires fresh authorization and repeated continuation cannot dispatch twice', async t => {
  const f = await recoveryFixture();
  t.after(f.close);
  Object.assign(f.state, { approval: { id: 'gate', binding: 'v1', status: 'approved' } });
  const taskId = await f.start();
  const selection = await f.restart();
  const { revision } = await f.post('/recover', { taskId, selection });
  const request = { taskId, selection, revision };
  Object.assign(f.state, { approval: { id: 'gate', binding: 'v2', status: 'approved' } });
  assert.equal((await f.post('/resume', request)).reason, 'permission');
  assert.equal(f.calls.includes('continued-draft'), false);
  Object.assign(f.state, { approval: { id: 'gate', binding: 'v1', status: 'approved' } });
  const results = await Promise.all([f.post('/resume', request), f.post('/resume', request)]);
  assert.deepEqual(results.map(r => r.status).sort(), ['held', 'saved']);
  assert.equal(f.calls.filter(x => x === 'continued-draft').length, 1);
});
