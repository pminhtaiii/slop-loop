import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, mkdirSync, existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { checkpointFixture, state } from './task-checkpoint.fixture.ts';

test('a failing repair checkpoint is durable before the host continues', async t => {
  let folder = '',
    acknowledged = false;
  const f = await checkpointFixture(async ({ files, events }) => {
    assert.deepEqual(files, { 'main.py': 'initial', 'a.py': 'initial', 'b.py': 'initial', 'notes.md': 'initial' });
    await events.batch({ 'main.py': 'incomplete' });
    const receipt = JSON.parse(readFileSync(join(folder, '2.saved.json'), 'utf8'));
    assert.deepEqual(receipt.state, state);
    assert.equal(receipt.event, 'batch');
    assert.equal(f.git('show', receipt.commit + ':main.py'), 'incomplete');
    acknowledged = true;
  });
  t.after(f.close);
  const target = await f.start();
  folder = join(f.directory, 'tasks', target.taskId);
  const response = await f.post('/progress', target);
  assert.equal(response.status, 'saved');
  assert.equal(acknowledged, true);
  assert.equal(f.git('rev-parse', 'refs/studio/' + target.taskId + '/checkpoint^'), f.git('rev-parse', 'refs/studio/' + target.taskId + '/baseline'));
  assert.equal(readFileSync(join(folder, 'work', 'main.py'), 'utf8'), 'incomplete');
  assert.equal(readFileSync(join(f.root, 'main.py'), 'utf8'), 'initial');
});
test('mandatory boundaries serialize concurrent requests and timer saves unfinished edits', async t => {
  let tick: (() => Promise<void>) | undefined;
  let count = 0;
  const f = await checkpointFixture(async ({ events }) => {
    await events.stage({ 'main.py': 'work' });
    await events.stage({ 'main.py': 'work in progress' });
    assert.equal(count, 1);
    assert.ok(tick);
    await tick();
    await Promise.all([events.batch({ 'main.py': 'complete' }), events.requestCheckpoint()]);
    await events.before('destructive');
    await events.before('retry');
    await events.verified();
    await events.before('approval');
  });
  t.after(f.close);
  Object.assign(f.host, {
    maxDirtyMs: 250,
    schedule: (ms: number, save: () => Promise<void>) => {
      assert.equal(ms, 250);
      count++;
      tick = save;
      return () => {
        tick = undefined;
      };
    },
  });
  const target = await f.start();
  const result = await f.post('/progress', target);
  assert.equal(result.status, 'saved');
  const expected = ['admitted', 'interval', 'batch', 'requested', 'destructive', 'retry', 'verification', 'approval', 'handoff'];
  const records = expected.map((_, i) => JSON.parse(readFileSync(join(f.directory, 'tasks', target.taskId, i + 1 + '.saved.json'), 'utf8')));
  assert.deepEqual(
    records.map(r => r.event),
    expected,
  );
  assert.equal(new Set(records.map(r => r.operationId)).size, 9);
  assert.equal(new Set(records.map(r => r.commit)).size, 3);
  const ref = 'refs/studio/' + target.taskId + '/checkpoint';
  assert.equal(f.git('show', ref + ':main.py'), 'complete');
  assert.equal(f.git('show', ref + '^:main.py'), 'work in progress');
  assert.equal(f.git('rev-parse', ref + '^^'), f.git('rev-parse', 'refs/studio/' + target.taskId + '/baseline'));
  assert.deepEqual(f.calls, ['admit']);
});
test('simultaneous starts admit once, replay cannot execute, and failed durable write blocks dependent actions', async t => {
  let runs = 0,
    dependent = 0,
    folder = '';
  const f = await checkpointFixture(async ({ events }) => {
    runs++;
    mkdirSync(join(folder, '2.saved.json'));
    await assert.rejects(events.batch({ 'main.py': 'preserve' }));
    await events.before('retry');
    dependent++;
  });
  t.after(f.close);
  const target = await f.start();
  folder = join(f.directory, 'tasks', target.taskId);
  const results = await Promise.all([f.post('/progress', target), f.post('/progress', target)]);
  assert.ok(results.every(r => r.status === 'held'));
  assert.equal((await f.post('/progress', target)).status, 'held');
  assert.deepEqual(f.calls, ['admit']);
  assert.equal(runs, 1);
  assert.equal(dependent, 0);
  const intent = JSON.parse(readFileSync(join(folder, '2.intent.json'), 'utf8'));
  assert.equal(intent.delta['main.py'], 'preserve');
  assert.equal(readFileSync(join(folder, 'work', 'main.py'), 'utf8'), 'preserve');
  assert.equal(f.git('rev-parse', intent.ref), intent.commit);
  assert.equal(f.git('rev-list', '--count', intent.ref), '2');
  assert.ok(!existsSync(join(folder, '3.intent.json')));
});
test('host release and scope are required, and HTTP cannot submit an edit', async t => {
  let proposal: Record<string, string> = {};
  const f = await checkpointFixture(async ({ events }) => {
    await events.batch(proposal);
  });
  t.after(f.close);
  const target = await f.start();
  Object.assign(f.host, { released: false });
  assert.equal((await f.post('/progress', target)).status, 'denied');
  Object.assign(f.host, { released: true });
  assert.equal((await f.post('/progress', { ...target, delta: { 'main.py': 'bypass' } })).status, 400);
  assert.deepEqual(f.calls, []);
  for (const [path, text] of [
    ['main.py', "password='SYNTHETIC'"],
    ['a.py', 'out of scope'],
  ] as const) {
    const current = await f.start();
    proposal = { [path]: text };
    const folder = join(f.directory, 'tasks', current.taskId);
    assert.equal((await f.post('/progress', current)).status, 'held');
    assert.ok(!existsSync(join(folder, '2.intent.json')));
    assert.equal(readFileSync(join(folder, 'work', path), 'utf8'), 'initial');
    f.save('sentinel', text);
    assert.ok(!f.git('cat-file', '--batch-all-objects', '--batch-check=%(objectname)').split('\n').includes(f.git('hash-object', 'sentinel')));
    unlinkSync(join(f.root, 'sentinel'));
  }
});
