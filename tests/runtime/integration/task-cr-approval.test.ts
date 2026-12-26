import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import { verificationFixture } from './task-verify.fixture.ts';

for (const cut of ['claim', 'approval', 'intent']) {
  test('explicit completion of the exact approved commit after interruption at ' + cut, async t => {
    const f = await verificationFixture('login(user)');
    t.after(f.close);
    const key = await f.start();
    const { verification } = await f.post('/progress', key);
    assert.ok(isObj(verification));
    const folder = join(f.directory, 'tasks', key.taskId);
    const ref = 'refs/studio/' + key.taskId + '/feature';
    const lock = join(f.root, '.git', ref + '.lock');
    const approve = { ...key, binding: verification.binding, decision: 'approve' };
    if (cut === 'intent') writeFileSync(lock, '');
    else f.verification.permitted = (_inputs, action) => action !== 'commit';
    assert.equal((await f.post('/verify', approve)).status, 'held');
    assert.equal(existsSync(join(folder, 'verified.intent.json')), cut === 'intent');
    if (cut === 'intent') unlinkSync(lock);
    if (cut === 'claim') unlinkSync(join(folder, 'decision.json'));
    f.verification.permitted = () => true;
    assert.equal((await f.post('/verify', key)).status, cut === 'claim' ? 'confirm' : 'approved');
    assert.equal((await f.post('/verify', { ...approve, binding: 'other' })).status, 'held');
    f.verification.permitted = () => false;
    assert.equal((await f.post('/verify', approve)).status, 'held');
    assert.equal(f.git('for-each-ref', ref), '');
    f.verification.permitted = () => true;
    assert.equal((await f.post('/verify', approve)).status, 'committed');
    const commit = f.git('rev-parse', ref);
    assert.equal((await f.post('/verify', approve)).status, 'committed');
    assert.equal(f.git('rev-parse', ref), commit);
    assert.deepEqual(f.events, ['reproduce', 'repair', 'candidate', 'compare']);
  });
}
for (const outcome of ['hold', 'retry']) {
  test('validated checks are durable before a mandatory hold or regression retry: ' + outcome, async t => {
    const f = await verificationFixture();
    t.after(f.close);
    Object.assign(f.policy.checks[0] ?? {}, { mandatory: outcome === 'hold' });
    const check = f.verification.check;
    f.verification.check = async request => {
      if (outcome === 'retry' && request.phase === 'compare')
        return { identity: request.identity, recipe: request.recipe, passed: ['legacy', 'other'], failed: [{ test: 'count', cause: 'off-by-one' }], stable: true };
      return check(request);
    };
    const key = await f.start();
    const folder = join(f.directory, 'tasks', key.taskId);
    const retained = () =>
      readdirSync(folder)
        .filter(file => file.endsWith('.check.json'))
        .map(file => readFileSync(join(folder, file), 'utf8'))
        .join('\n');
    let atRetry = '';
    f.verification.repair = async () => {
      atRetry = retained();
      return undefined;
    };
    assert.equal((await f.post('/progress', key)).status, 'held');
    const evidence = outcome === 'retry' ? atRetry : retained();
    assert.match(evidence, /"phase":"candidate"/);
    assert.match(evidence, /"phase":"compare"/);
    assert.match(evidence, /old-error/);
    assert.match(evidence, /pytest/);
    assert.ok(evidence.includes(key.taskId));
    assert.equal(f.git('for-each-ref', 'refs/studio/' + key.taskId + '/feature'), '');
  });
}
test('proposal binds compact verification artifacts and holds if any are damaged', async t => {
  const f = await verificationFixture('login(user)');
  t.after(f.close);
  const key = await f.start();
  const { verification } = await f.post('/progress', key);
  assert.ok(isObj(verification));
  const folder = join(f.directory, 'tasks', key.taskId);
  const proposal = readFileSync(join(folder, 'review.json'), 'utf8');
  assert.doesNotMatch(proposal, /old-error/);
  const check = readdirSync(folder).find(file => file.endsWith('.check.json'));
  assert.ok(check);
  const path = join(folder, check);
  const original = readFileSync(path);
  writeFileSync(path, '{}');
  const request = { ...key, decision: 'approve', binding: verification.binding };
  assert.equal((await f.post('/verify', request)).status, 'held');
  assert.equal(f.git('for-each-ref', 'refs/studio/' + key.taskId + '/feature'), '');
  writeFileSync(path, original);
  assert.equal((await f.post('/verify', request)).status, 'committed');
});
