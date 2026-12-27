import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pipelineFixture } from './task-pipeline.fixture.ts';

test('Studio reopens an interrupted batch without dispatch and resumes only its checks once', async t => {
  const f = await pipelineFixture('interrupted');
  t.after(f.close);
  const before = f.state();
  const request = await f.start();
  assert.equal((await f.post('/progress', request)).status, 'held');
  assert.deepEqual(f.calls, ['reproduce', 'coder', 'grant']);
  const target = { selection: await f.restart(), taskId: request.taskId };
  const recovery = await f.post('/recover', target);
  assert.equal(recovery.status, 'recovered');
  assert.equal(recovery.next, 'checks');
  assert.deepEqual(f.calls, ['reproduce', 'coder', 'grant']);
  const resume = { ...target, revision: recovery.revision };
  assert.equal((await f.post('/resume', { ...target, revision: 'a'.repeat(64) })).status, 'held');
  assert.deepEqual(f.calls, ['reproduce', 'coder', 'grant']);
  const result = await f.post('/resume', resume);
  assert.equal(result.status, 'saved');
  assert.equal(result.verification?.status, 'approval');
  assert.equal(result.verification?.passed, 1);
  assert.equal((await f.post('/resume', resume)).status, 'held');
  assert.deepEqual(f.calls, ['reproduce', 'coder', 'grant', 'candidate']);
  assert.deepEqual(f.state(), before);
});

test('Studio rejects stale permission and exhausted authority without replay or claiming the edit', async t => {
  const f = await pipelineFixture('interrupted');
  t.after(f.close);
  const request = await f.start();
  assert.equal((await f.post('/progress', request)).status, 'held');
  for (const authority of ['stale', 'exhausted'] as const) {
    const target = { selection: await f.restart(authority), taskId: request.taskId };
    const recovery = await f.post('/recover', target);
    assert.equal(recovery.status, 'recovered');
    const result = await f.post('/resume', { ...target, revision: recovery.revision });
    assert.equal(result.status, 'held');
    assert.equal(result.reason, 'permission');
    assert.deepEqual(f.calls, ['reproduce', 'coder', 'grant']);
  }
});

test('Studio holds an interrupted coder step without a durable edit', async t => {
  const f = await pipelineFixture('denied');
  t.after(f.close);
  const request = await f.start();
  assert.equal((await f.post('/progress', request)).status, 'held');
  const target = { selection: await f.restart(), taskId: request.taskId };
  const recovery = await f.post('/recover', target);
  assert.equal(recovery.status, 'held');
  assert.equal(recovery.reason, 'verification');
  assert.equal((await f.post('/resume', { ...target, revision: recovery.revision })).status, 'held');
  assert.deepEqual(f.calls, ['reproduce', 'coder', 'grant']);
});
