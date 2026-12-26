import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { verificationFixture } from './task-verify.fixture.ts';
import type { TaskRun } from '../../../src/runtime/task-host.ts';

const budget = (consumed: number) => ({ next: 'edit', approval: null, evidence: ['target'], budgets: [{ name: 'tokens', limit: 10, consumed, reserved: 0 }] });

test('Resume requires the admitted verification host and bound evidence before claiming work', async t => {
  const f = await verificationFixture();
  t.after(f.close);
  let calls = 0;
  const run = {
    scope: ['main.py'],
    state: () => budget(1),
    authorize: () => true,
    async run({ events }: Parameters<TaskRun['run']>[0]) {
      await events.batch({ 'main.py': 'draft' });
      throw Error('interrupted');
    },
  };
  Object.assign(f.host, {
    admit: async () => run,
    resume: async () => {
      calls++;
      return run;
    },
  });
  const key = await f.start();
  assert.equal((await f.post('/progress', key)).status, 'held');
  const { revision } = await f.post('/recover', key);
  assert.ok(revision);
  async function blocked() {
    assert.equal((await f.post('/recover', key)).status, 'held');
    assert.equal((await f.post('/resume', { ...key, revision })).status, 'held');
    assert.equal(calls, 0);
  }
  Object.assign(f.host, { verification: undefined });
  await blocked();
  Object.assign(f.host, { verification: f.verification });
  const file = join(f.directory, 'tasks', key.taskId, 'reproduction.json');
  const bytes = readFileSync(file);
  unlinkSync(file);
  await blocked();
  writeFileSync(file, bytes);
  f.policy.id = 'changed';
  await blocked();
  f.policy.id = 'local-v1';
  assert.equal((await f.post('/recover', key)).status, 'recovered');
});

test('an exhausted handoff prevents candidate checks even when the next budget projection drops', async t => {
  const f = await verificationFixture();
  t.after(f.close);
  let reads = 0;
  let handoff = false;
  Object.assign(f.host, {
    admit: async () => ({
      scope: ['main.py'],
      state: () => budget(handoff ? (++reads <= 2 ? 10 : 9) : 1),
      authorize: () => true,
      async run({ events }: Parameters<TaskRun['run']>[0]) {
        await events.batch({ 'main.py': 'edit' });
        handoff = true;
      },
    }),
  });
  const key = await f.start();
  assert.equal((await f.post('/progress', key)).status, 'held');
  assert.ok(reads >= 2);
  assert.deepEqual(f.events, ['reproduce']);
});
