import assert from 'node:assert/strict';
import test from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pipelineFixture } from './task-pipeline.fixture.ts';

test('Studio checks the saved coder edit and leaves developer layers unchanged', async t => {
  const f = await pipelineFixture();
  t.after(f.close);
  const before = f.state();
  const request = await f.start();
  const result = await f.post('/progress', request);
  assert.deepEqual(f.calls, ['reproduce', 'coder', 'grant', 'candidate']);
  assert.equal(result.status, 'saved');
  assert.equal(result.verification?.status, 'approval');
  assert.equal(result.verification?.passed, 1);
  assert.equal(f.git('show', 'refs/studio/' + request.taskId + '/checkpoint:main.py'), 'fixed');
  const folder = join(f.directory, 'tasks', String(request.taskId));
  const receipts = readdirSync(folder).filter(name => name.endsWith('.check.json'));
  assert.equal(receipts.length, 1);
  const [name] = receipts;
  assert.ok(name);
  const receipt = JSON.parse(readFileSync(join(folder, name), 'utf8'));
  assert.equal(receipt.tree, f.git('rev-parse', 'refs/studio/' + request.taskId + '/checkpoint^{tree}'));
  assert.equal(receipt.result.phase, 'candidate');
  assert.equal((await f.post('/verify', { selection: request.selection, taskId: request.taskId })).status, 'approval');
  assert.deepEqual(f.state(), before);
});

for (const mode of ['failed', 'unavailable'] as const) {
  test('Studio preserves the edit when the candidate check is ' + mode, async t => {
    const f = await pipelineFixture(mode);
    t.after(f.close);
    const request = await f.start();
    const result = await f.post('/progress', request);
    assert.deepEqual(f.calls, ['reproduce', 'coder', 'grant', 'candidate']);
    assert.equal(result.status, 'held');
    assert.equal(result.reason, mode === 'failed' ? 'checks-failed' : 'runner-unavailable');
    assert.equal(result.verification, undefined);
    assert.equal(f.git('show', 'refs/studio/' + request.taskId + '/checkpoint:main.py'), 'fixed');
    assert.equal(f.git('for-each-ref', 'refs/studio/' + request.taskId + '/feature'), '');
  });
}

test('Studio keeps the start claim when an admitted plan has a pending reservation', async t => {
  const f = await pipelineFixture('reserved');
  t.after(f.close);
  const request = await f.start();
  const first = await f.post('/progress', request);
  const duplicate = await f.post('/progress', request);
  assert.deepEqual(f.calls, ['admit']);
  assert.equal(first.status, 'held');
  assert.equal(duplicate.status, 'held');
});

for (const mode of ['exhausted', 'denied', 'stale'] as const) {
  test('Studio refuses a repair with ' + mode + ' authority', async t => {
    const f = await pipelineFixture(mode);
    t.after(f.close);
    const before = f.state();
    const request = await f.start();
    const result = await f.post('/progress', request);
    assert.equal(result.status, 'held');
    assert.deepEqual(f.calls, mode === 'exhausted' ? [] : mode === 'stale' ? ['reproduce'] : ['reproduce', 'coder', 'grant']);
    if (mode !== 'exhausted') assert.equal(f.git('show', 'refs/studio/' + request.taskId + '/checkpoint:main.py'), 'captured');
    assert.deepEqual(f.state(), before);
  });
}
