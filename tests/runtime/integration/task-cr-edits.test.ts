import type { TaskRun } from '../../../src/runtime/task-host.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { projectFixture } from './project-library.fixture.ts';
import { checkpointFixture } from './task-checkpoint.fixture.ts';
import { recoveryFixture } from './task-recovery.fixture.ts';
import { verificationFixture } from './task-verify.fixture.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';

test('questions read eligible Python without initializing Git', async t => {
  const f = await projectFixture();
  t.after(f.close);
  const dir = join(f.base, 'plain');
  mkdirSync(dir);
  writeFileSync(join(dir, 'payments.py'), 'limit = 12');
  writeFileSync(join(dir, '.gitignore'), 'ignored.py\n');
  writeFileSync(join(dir, 'ignored.py'), 'EXCLUDED_CANARY');
  f.picks.push(dir);
  const {
    result: { selection },
  } = (await (await f.request('conversations/projects', {})).json()) as { result: { selection: string } };
  const res = await f.request('conversations/questions', { selection, question: 'Which limit?' });
  assert.equal(res.status, 202);
  const {
    result: { activityId, sessionId },
  } = (await res.json()) as { result: { activityId: string; sessionId: string } };
  await (await f.request('activity/' + activityId)).text();
  assert.match(await (await f.request('conversations/questions/' + sessionId)).text(), /limit = 12/);
  assert.doesNotMatch(f.requests.join(''), /EXCLUDED_CANARY/);
  assert.equal(existsSync(join(dir, '.git')), false);
});

for (const boundary of ['stage', 'batch'] as const)
  test('cancel a buffered creation at ' + boundary, async t => {
    const f = await checkpointFixture(async ({ events }) => {
      await events.stage({ 'new.py': 'temporary' });
      await events[boundary]({ 'new.py': null });
      await events.batch({ 'main.py': 'fixed' });
    });
    t.after(f.close);
    const admit = f.host.admit;
    Object.assign(f.host, { admit: async () => ({ ...(await admit('task', 'project')), scope: ['new.py', 'main.py'] }) });
    const key = await f.start();
    assert.equal((await f.post('/progress', key)).status, 'saved');
    const work = join(f.directory, 'tasks', key.taskId, 'work');
    assert.equal(existsSync(join(work, 'new.py')), false);
  });

test('replace an empty task directory after its last file was removed', async t => {
  const f = await checkpointFixture(async ({ events }) => {
    await events.batch({ 'pkg/a.py': 'file' });
    await events.batch({ 'pkg/a.py': null });
    await events.batch({ pkg: 'replacement' });
  });
  t.after(f.close);
  const admit = f.host.admit;
  Object.assign(f.host, { admit: async () => ({ ...(await admit('task', 'project')), scope: ['pkg/a.py', 'pkg'] }) });
  const key = await f.start();
  assert.equal((await f.post('/progress', key)).status, 'saved');
});

test('restored workflow property order does not change authority', async t => {
  const f = await recoveryFixture();
  t.after(f.close);
  const taskId = await f.start();
  const selection = await f.restart();
  const key = { taskId, selection };
  const { revision } = await f.post('/recover', key);
  const { approval, budgets, evidence, next } = f.state;
  Object.assign(f.run, { state: () => ({ budgets, approval, evidence, next }) });
  assert.equal((await f.post('/resume', { ...key, revision })).status, 'saved');
});

test('untracked and added files with inherited names reach verification', async t => {
  const f = await verificationFixture();
  t.after(f.close);
  writeFileSync(join(f.root, 'constructor'), 'untracked');
  const admit = f.host.admit;
  Object.assign(f.host, {
    admit: async () => ({
      ...(await admit('task', 'project')),
      scope: ['toString', 'main.py'],
      async run({ events }: Parameters<TaskRun['run']>[0]) {
        await events.batch({ 'main.py': 'fixed', toString: 'new' });
      },
    }),
  });
  const key = await f.start();
  const { verification } = await f.post('/progress', key);
  assert.ok(isObj(verification));
  assert.equal(verification.status, 'committed');
});
