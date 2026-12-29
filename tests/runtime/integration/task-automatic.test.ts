import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { automaticFixture } from './task-automatic.fixture.ts';

import { deliveryFixture } from './task-local-delivery.fixture.ts';
const instruction = 'Repair captured line';
async function begin(f: Awaited<ReturnType<typeof automaticFixture>>) {
  const { selection } = await f.request('', {});
  const setup = { selection, instruction, source: 'unspecified', requestId: crypto.randomUUID() };
  const preview = await f.request('/task', setup);
  assert.equal(preview.status, 'preview');
  assert.equal(typeof preview.policy, 'string');
  assert.equal(preview.approval, undefined);
  const fields = { ...setup, source: preview.source, policy: preview.policy };
  assert.equal((await f.request('/task', { ...fields, instruction: 'Other' })).status, 'changed');
  const { branch, taskId, receipt } = await f.request('/task', fields);
  assert.ok(typeof taskId === 'string' && typeof branch === 'string');
  const key = { selection, taskId };
  const result = await f.request('/progress', { ...key, receipt, instruction });
  return { key, branch, folder: join(f.directory, 'tasks', taskId), result };
}

test('automatic local setup and delivery bind policy separately and reopen only the exact receipt', async t => {
  const f = await automaticFixture();
  t.after(f.close);
  const before = f.state();
  const { key, branch, folder, result } = await begin(f);
  assert.match(JSON.stringify(result), /"status":"committed"/);
  const delivered = await f.request('/deliver', key);
  assert.equal(delivered.status, 'delivered');
  assert.equal(f.git('for-each-ref', '--format=%(refname)', 'refs/heads/studio/'), branch);
  assert.equal(f.git('rev-parse', branch), delivered.commit);
  assert.equal(f.git('rev-parse', branch + '^'), before[0]);
  assert.equal(f.git('show', branch + ':main.py'), 'fixed');
  assert.deepEqual(f.state(), before);
  assert.equal(f.git('--git-dir=' + join(f.base, 'origin.git'), 'for-each-ref'), '');
  const record = (name: string) => readFileSync(join(folder, name + '.json'), 'utf8');
  assert.match(record('intent'), /"authority":"local-policy-v1"/);
  assert.match(record('delivery'), /"policy":/);
  assert.doesNotMatch(record('delivery'), /"approval":/);
  assert.equal((await f.request('/deliver', key)).commit, delivered.commit);
  const reopened = { ...key, selection: await f.restore() };
  assert.equal((await f.request('/recover', reopened)).commit, delivered.commit);
  writeFileSync(join(folder, 'delivery.intent.json'), record('delivery.intent').replace('"decision":"local-policy-v1"', '"decision":"approve"'));
  assert.equal((await f.request('/recover', reopened)).status, 'held');
});

test('dirty selection and elevated risk retain explicit decisions', async t => {
  const f = await automaticFixture('clean', true);
  t.after(f.close);
  f.save('a.py', 'unfinished\n');
  const { selection } = await f.request('', {});
  const setup = { selection, requestId: crypto.randomUUID(), source: 'unspecified', instruction };
  assert.equal((await f.request('/task', setup)).status, 'choose');
  assert.equal(f.git('for-each-ref', '--format=%(refname)', 'refs/heads/studio/'), '');
  const preview = await f.request('/task', { ...setup, source: 'working' });
  const { taskId, branch, receipt } = await f.request('/task', { ...setup, source: 'working', policy: preview.policy });
  assert.ok(typeof branch === 'string');
  const key = { selection, taskId };
  await f.request('/progress', { ...key, receipt, instruction });
  const review = await f.request('/verify', key);
  assert.equal(review.status, 'approval');
  assert.equal((await f.request('/deliver', key)).status, 'held');
  assert.equal((await f.request('/verify', { ...key, binding: review.binding, decision: 'approve' })).status, 'committed');
  const offer = await f.request('/deliver', key);
  assert.equal(offer.status, 'delivery-approval');
  assert.equal((await f.request('/deliver', { ...key, binding: offer.binding, decision: 'reject' })).status, 'rejected');
  assert.equal((await f.request('/deliver', key)).status, 'rejected');
  assert.equal(f.git('rev-parse', branch), f.git('rev-parse', 'HEAD'));
});
for (const mode of ['blocked', 'failed'] as const) {
  test(mode + ' verification or review cannot authorize delivery', async t => {
    const f = await automaticFixture(mode);
    t.after(f.close);
    const { key, branch, result } = await begin(f);
    assert.doesNotMatch(JSON.stringify(result), /"status":"committed"/);
    assert.equal((await f.request('/deliver', key)).status, 'held');
    assert.equal(f.git('rev-parse', branch), f.git('rev-parse', 'HEAD'));
  });
}
test('lost authority, occupied and moved destinations prevent local delivery', async t => {
  const f = await automaticFixture();
  t.after(f.close);
  const { key, branch, result } = await begin(f);
  assert.match(JSON.stringify(result), /"status":"committed"/);
  const initial = f.git('rev-parse', 'HEAD');
  const held = async () => assert.equal((await f.request('/deliver', key)).status, 'held');
  f.policy.permitted = () => false;
  await held();
  f.policy.permitted = () => true;
  Object.assign(f.policy, { automatic: false });
  await held();
  Object.assign(f.policy, { automatic: true });
  const parked = join(f.base, 'occupied');
  f.git('worktree', 'add', '-q', parked, branch.slice('refs/heads/'.length));
  await held();
  assert.equal(f.git('rev-parse', branch), initial);
  f.git('worktree', 'remove', parked);
  const moved = f.git('rev-parse', 'HEAD^');
  f.git('update-ref', branch, moved, initial);
  await held();
  assert.equal(f.git('rev-parse', branch), moved);
});
test('a human-approved Phase 4 receipt remains readable after enabling the policy', async t => {
  const f = await deliveryFixture();
  t.after(f.close);
  const { selection, taskId, verification } = await f.repair();
  const key = { selection, taskId };
  await f.request('/verify', { ...key, binding: verification.binding, decision: 'approve' });
  const offer = await f.request('/deliver', key);
  const legacy = await f.request('/deliver', { ...key, binding: offer.binding, decision: 'approve' });
  assert.equal(legacy.status, 'delivered');
  Object.assign(f.policy, { automatic: true });
  const restored = await f.request('/recover', { taskId, selection: await f.restore() });
  assert.equal(restored.commit, legacy.commit);
  const record = readFileSync(join(f.directory, 'tasks', taskId, 'delivery.json'), 'utf8');
  assert.match(record, /"approval":/);
  assert.doesNotMatch(record, /"policy":/);
});
