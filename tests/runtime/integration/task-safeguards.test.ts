import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { checkpointFixture } from './task-checkpoint.fixture.ts';
import { recoveryFixture } from './task-recovery.fixture.ts';
import { verificationFixture } from './task-verify.fixture.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';

test('admission refusal allows retry and discard, uncertainty prevents replay', async t => {
  const f = await checkpointFixture(async ({ files }) => assert.equal(files['main.py'], 'initial'));
  t.after(f.close);
  const admit = f.host.admit;
  Object.assign(f.host, { admit: async () => undefined, retirement: { released: true } });
  const key = await f.start();
  assert.equal((await f.post('/progress', key)).status, 'denied');
  Object.assign(f.host, { admit });
  assert.equal((await f.post('/progress', key)).status, 'saved');
  const { revision } = await f.post('/retire', key);
  assert.equal((await f.post('/retire', { ...key, discard: revision })).outcome, 'discarded');
  const denied = await f.start();
  Object.assign(f.host, { admit: async () => undefined });
  assert.equal((await f.post('/progress', denied)).status, 'denied');
  const discard = (await f.post('/retire', denied)).revision;
  assert.equal((await f.post('/retire', { ...denied, discard })).outcome, 'discarded');
  const other = await f.start();
  Object.assign(f.host, {
    admit: async () => {
      throw Error('lost response');
    },
  });
  assert.equal((await f.post('/progress', other)).status, 'held');
  Object.assign(f.host, { admit });
  assert.equal((await f.post('/progress', other)).status, 'held');
  assert.deepEqual(f.calls, ['admit']);
});
for (const change of ['decreased', 'increased', 'dropped', 'refunded']) {
  test('budget change held: ' + change, async t => {
    const f = await recoveryFixture();
    t.after(f.close);
    const budget = { name: 'tokens', consumed: 2, reserved: 1, limit: 10 };
    const extra = { ...budget, name: 'cost' };
    Object.assign(f.state, { budgets: [budget, extra] });
    Object.assign(f.run, {
      async run({ events }: Parameters<typeof f.run.run>[0]) {
        if (change === 'decreased') budget.consumed--;
        if (change === 'increased') budget.limit++;
        if (change === 'dropped') Object.assign(f.state, { budgets: [budget] });
        if (change === 'refunded') budget.reserved--;
        await events.batch({ 'main.py': 'changed' });
      },
    });
    const id = await f.start();
    assert.equal(existsSync(join(f.directory, 'tasks', id, '2.claim')), false);
  });
}
test('budget exhaustion prevents initial execution and resumed execution', async t => {
  const f = await recoveryFixture();
  t.after(f.close);
  Object.assign(f.state, { budgets: [{ name: 'tokens', consumed: 10, limit: 10, reserved: 0 }] });
  const taskId = await f.start();
  const selection = await f.restart();
  const key = { selection, taskId };
  const info = await f.post('/recover', key);
  assert.equal(info.reason, 'exhausted');
  assert.equal((await f.post('/resume', { ...key, revision: info.revision })).status, 'held');
  assert.deepEqual(f.calls, ['admit']);
});
test('duplicate packed task refs defeat recovery even with a direct loose ref', async t => {
  const f = await recoveryFixture();
  t.after(f.close);
  const taskId = await f.start();
  const selection = await f.restart();
  const key = { selection, taskId };
  const ref = 'refs/studio/' + taskId + '/checkpoint';
  const row = f.git('rev-parse', ref) + ' ' + ref + '\n';
  const packed = join(f.root, '.git', 'packed-refs');
  writeFileSync(packed, row + row);
  assert.equal((await f.post('/recover', key)).status, 'held');
  writeFileSync(packed, row);
  assert.equal((await f.post('/recover', key)).status, 'recovered');
});
test('staged edit survives interruption before timer and blocks stale continuation', async t => {
  const f = await recoveryFixture();
  t.after(f.close);
  let acknowledged = false;
  Object.assign(f.run, {
    async run({ events }: Parameters<typeof f.run.run>[0]) {
      await events.stage({ 'main.py': 'incomplete' });
      acknowledged = true;
      throw Error('interrupted');
    },
  });
  const taskId = await f.start();
  const selection = await f.restart();
  const info = await f.post('/recover', { selection, taskId });
  assert.equal(acknowledged, true);
  assert.equal(info.status, 'held');
  const folder = join(f.directory, 'tasks', taskId);
  assert.match(readFileSync(join(folder, 'pending.json'), 'utf8'), /incomplete/);
  assert.equal(existsSync(join(folder, '2.claim')), false);
  assert.deepEqual(f.calls, ['admit']);
});
for (const event of ['verification', 'retry']) {
  test('ambiguous ' + event + ' pauses before Resume admission', async t => {
    const f = await recoveryFixture();
    t.after(f.close);
    Object.assign(f.run, {
      async run({ events }: Parameters<typeof f.run.run>[0]) {
        if (event === 'verification') await events.verified();
        else await events.before('retry');
        throw Error('interrupted');
      },
    });
    const taskId = await f.start();
    const selection = await f.restart();
    const key = { selection, taskId };
    const { revision } = await f.post('/recover', key);
    Object.assign(f.host, { verification: { released: true } });
    assert.equal((await f.post('/recover', key)).reason, 'verification');
    assert.equal((await f.post('/resume', { ...key, revision })).status, 'held');
    assert.deepEqual(f.calls, ['admit']);
  });
}
test('missing rejection cannot be replaced by approval', async t => {
  const services = await verificationFixture('login(user)');
  t.after(services.close);
  const f = await recoveryFixture();
  t.after(f.close);
  Object.assign(f.host, { admit: services.host.admit, verification: services.verification });
  const selection = await f.restart();
  const { taskId } = await f.post('/task', { selection, requestId: crypto.randomUUID() });
  assert.ok(typeof taskId === 'string');
  const key = { selection, taskId };
  const { verification } = await f.post('/progress', key);
  assert.ok(isObj(verification));
  const request = { ...key, binding: verification.binding };
  assert.equal((await f.post('/verify', { ...request, decision: 'reject' })).status, 'rejected');
  unlinkSync(join(f.directory, 'tasks', key.taskId, 'decision.json'));
  request.selection = await f.restart();
  assert.equal((await f.post('/verify', { ...request, decision: 'approve' })).status, 'held');
  assert.equal(f.git('for-each-ref', 'refs/studio/' + key.taskId + '/feature'), '');
});
