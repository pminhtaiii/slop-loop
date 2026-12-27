import assert from 'node:assert/strict';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import { token } from './project-library.fixture.ts';
import { pipelineFixture } from './task-pipeline.fixture.ts';
import { recoveryFixture } from './task-recovery.fixture.ts';

async function inspect(url: string, task: { selection: string; taskId: string }) {
  const response = await fetch(url + '/api/conversations/projects/recover', {
    method: 'POST',
    headers: { 'x-studio-caller': 'test', 'x-operator-token': token, 'content-type': 'application/json', 'x-studio-thread': '1' },
    body: JSON.stringify(task),
  });
  const data: unknown = await response.json();
  assert.ok(isObj(data) && isObj(data.result));
  return data.result;
}
test('thread inspection reconstructs a proven checkpoint, but only authorized Resume publishes its receipt', async t => {
  const f = await recoveryFixture();
  t.after(f.close);
  const taskId = await f.start();
  const folder = join(f.directory, 'tasks', taskId);
  const receipt = join(folder, '2.saved.json');
  const expected = readFileSync(receipt);
  unlinkSync(receipt);
  const selection = await f.restart();
  const task = { selection, taskId };
  const info = await inspect(f.url, task);
  assert.equal(info.status, 'recovered');
  assert.equal(info.sequence, 2);
  assert.equal(info.next, 'verify');
  assert.equal(info.diverged, undefined);
  assert.equal(typeof info.revision, 'string');
  assert.equal(existsSync(receipt), false);
  assert.deepEqual(f.calls, ['admit', 'initial']);
  const request = { ...task, revision: info.revision };
  const file = join(folder, 'work', 'main.py');
  writeFileSync(file, 'unexplained');
  assert.equal((await inspect(f.url, task)).status, 'held');
  assert.equal((await f.post('/resume', request)).status, 'held');
  assert.equal(existsSync(receipt), false);
  assert.deepEqual(f.calls, ['admit', 'initial']);
  writeFileSync(file, 'draft');
  const authorize = f.run.authorize;
  Object.assign(f.run, { authorize: () => false });
  assert.equal((await f.post('/resume', request)).reason, 'permission');
  assert.equal(existsSync(receipt), false);
  Object.assign(f.run, { authorize });
  assert.equal((await f.post('/resume', request)).status, 'saved');
  assert.deepEqual(readFileSync(receipt), expected);
  assert.equal((await f.post('/resume', request)).status, 'held');
  assert.deepEqual(f.calls, ['admit', 'initial', 'resume', 'resume', 'continued-draft']);
  assert.equal(f.git('rev-list', '--count', 'refs/studio/' + taskId + '/checkpoint'), '2');
});

test('isolated checks reuse the proven batch after restart without dispatching the edit again', async t => {
  const f = await pipelineFixture('interrupted');
  t.after(f.close);
  const before = f.state();
  const request = await f.start();
  assert.equal((await f.post('/progress', request)).status, 'held');
  const receipt = join(f.directory, 'tasks', request.taskId, '2.saved.json');
  const expected = readFileSync(receipt);
  unlinkSync(receipt);
  const task = { selection: await f.restart(), taskId: request.taskId };
  const info = await inspect(f.url, task);
  assert.equal(info.status, 'recovered');
  assert.equal(info.next, 'checks');
  assert.equal(existsSync(receipt), false);
  assert.deepEqual(f.calls, ['reproduce', 'coder', 'grant']);
  const resume = { ...task, revision: info.revision };
  assert.equal((await f.post('/resume', resume)).verification?.status, 'approval');
  assert.deepEqual(readFileSync(receipt), expected);
  assert.equal((await f.post('/resume', resume)).status, 'held');
  assert.deepEqual(f.calls, ['reproduce', 'coder', 'grant', 'candidate']);
  assert.deepEqual(f.state(), before);
});
