import assert from 'node:assert/strict';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import { verificationFixture } from './task-verify.fixture.ts';

test('an ordinary intent can finish only by explicit request after fresh checks', async t => {
  const f = await verificationFixture();
  t.after(f.close);
  const key = await f.start();
  const ref = 'refs/studio/' + key.taskId + '/feature';
  const lock = join(f.root, '.git', ref + '.lock');
  writeFileSync(lock, '');
  assert.equal((await f.post('/progress', key)).status, 'held');
  unlinkSync(lock);
  const saved = await f.post('/verify', key);
  assert.equal(saved.status, 'unfinished');
  const finish = { ...key, binding: saved.binding, decision: 'finish' };
  assert.equal((await f.post('/verify', { ...finish, binding: 'stale' })).status, 'held');
  f.verification.permitted = () => false;
  assert.equal((await f.post('/verify', finish)).status, 'held');
  assert.equal(f.git('for-each-ref', ref), '');
  f.verification.permitted = () => true;
  assert.equal((await f.post('/verify', finish)).status, 'committed');
  const result = f.git('rev-parse', ref);
  assert.equal((await f.post('/verify', finish)).status, 'committed');
  assert.equal(f.git('rev-parse', ref), result);
  assert.deepEqual(f.events, ['reproduce', 'repair', 'candidate', 'compare']);
});

test('an interrupted rejection can only be confirmed as the same rejection', async t => {
  const f = await verificationFixture('login(user)');
  t.after(f.close);
  const key = await f.start();
  const { verification } = await f.post('/progress', key);
  assert.ok(isObj(verification));
  const reject = { ...key, binding: verification.binding, decision: 'reject' };
  assert.equal((await f.post('/verify', reject)).status, 'rejected');
  const record = join(f.directory, 'tasks', key.taskId, 'decision.json');
  const original = readFileSync(record);
  unlinkSync(record);
  assert.equal((await f.post('/verify', { ...reject, decision: 'approve' })).status, 'held');
  assert.equal((await f.post('/verify', { ...reject, decision: 'finish' })).status, 'held');
  assert.equal((await f.post('/verify', key)).status, 'rejecting');
  assert.equal((await f.post('/verify', reject)).status, 'rejected');
  assert.deepEqual(readFileSync(record), original);
  assert.equal(f.git('for-each-ref', 'refs/studio/' + key.taskId + '/feature'), '');
  const { revision } = await f.post('/retire', key);
  assert.ok(revision);
  assert.equal((await f.post('/retire', { ...key, discard: revision })).status, 'retired');
});

test('a confirmed and journaled delivery survives provider outage during finalization', async t => {
  const f = await verificationFixture();
  t.after(f.close);
  const key = await f.start();
  const destination = { kind: 'pr', target: 'repo/main' };
  let receipts = 0;
  Object.assign(f.host, {
    retirement: {
      released: true,
      requested: () => destination,
      receipt: async () => {
        if (++receipts !== 1) throw Error('offline');
        return { taskId: key.taskId, commit: f.git('rev-parse', 'refs/studio/' + key.taskId + '/feature'), destination, status: 'confirmed', reference: 'pull/321' };
      },
    },
  });
  await f.post('/progress', key);
  const folder = join(f.directory, 'tasks', key.taskId);
  assert.equal(existsSync(join(folder, 'work')), false);
  const result = await f.post('/recover', key);
  assert.equal(result.status, 'retired');
  assert.equal(result.reference, 'pull/321');
  assert.equal(receipts, 1);
});
