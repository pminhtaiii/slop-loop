import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { freshRun } from './task-continue.fixture.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import { join } from 'node:path';
import { deliveryFixture } from './task-local-delivery.fixture.ts';

test('approved cleanup after restart reclaims only the delivered scratch and retains local proof', async t => {
  const f = await deliveryFixture();
  t.after(f.close);
  const before = f.state();
  const { selection, taskId, branch, verification } = await f.repair();
  assert.equal(verification.status, 'approval', JSON.stringify(verification));
  const key = { selection, taskId };
  assert.equal((await f.request('/verify', { ...key, decision: 'approve', binding: verification.binding })).status, 'committed');
  const proposal = await f.request('/deliver', key);
  const receipt = await f.request('/deliver', { ...key, decision: 'approve', binding: proposal.binding });
  assert.equal(receipt.status, 'delivered');
  const folder = join(f.directory, 'tasks', taskId);
  const work = join(folder, 'work');
  const evidence = readFileSync(join(folder, 'delivery.json'));
  assert.ok(existsSync(work));
  key.selection = await f.restore();
  Object.assign(f.policy, { cleanup: () => false });
  assert.equal((await f.request('/retire', key)).status, 'held');
  Object.assign(f.policy, { cleanup: () => true });
  const file = join(work, 'main.py');
  const bytes = readFileSync(file);
  writeFileSync(file, 'unsaved external changes');
  assert.equal((await f.request('/retire', key)).status, 'held');
  assert.equal(readFileSync(file, 'utf8'), 'unsaved external changes');
  writeFileSync(file, bytes);
  f.policy.checkpoint = phase => {
    if (phase === 'cleanup') throw Error('interrupt');
  };
  assert.equal((await f.request('/retire', key)).status, 'held');
  assert.ok(existsSync(join(folder, 'retire.intent.json')));
  delete f.policy.checkpoint;
  const parked = join(folder, 'parked');
  renameSync(file, parked);
  writeFileSync(file, bytes);
  assert.equal((await f.request('/retire', key)).status, 'held');
  assert.deepEqual(readFileSync(file), bytes);
  renameSync(file, join(folder, 'replacement'));
  renameSync(parked, file);
  const result = await f.request('/retire', key);
  assert.equal(result.status, 'retired');
  assert.equal(result.outcome, 'delivered');
  assert.equal(result.reference, receipt.commit);
  assert.equal(existsSync(work), false);
  assert.equal(f.git('for-each-ref', 'refs/studio/' + taskId), '');
  assert.equal(f.git('rev-parse', branch), receipt.commit);
  assert.deepEqual(f.state(), before);
  assert.deepEqual(readFileSync(join(folder, 'delivery.json')), evidence);
  assert.ok(existsSync(join(folder, 'verified.json')));
  const second = await freshRun(f);
  t.after(second.close);
  const { selection: nextSelection } = await second.request('', {});
  const request = { selection: nextSelection, taskId, binding: receipt.binding, instruction: 'Repair captured line' };
  const held = async () => assert.equal((await second.request('/continue', request)).status, 'held');
  f.policy.permitted = () => false;
  await held();
  f.policy.permitted = () => true;
  f.git('update-ref', '-d', branch);
  await held();
  f.git('update-ref', branch, 'HEAD');
  await held();
  assert.equal(f.git('rev-parse', branch), f.git('rev-parse', 'HEAD'));
  f.git('update-ref', branch, String(receipt.commit));
  const other = join(f.base, 'occupied');
  f.git('worktree', 'add', '-q', other, branch.slice('refs/heads/'.length));
  await held();
  f.git('worktree', 'remove', other);
  const child = await second.request('/continue', request);
  assert.equal(child.status, 'isolated');
  assert.notEqual(child.taskId, taskId);
  assert.equal(child.branch, branch);
  assert.equal(f.git('show', 'refs/studio/' + child.taskId + '/baseline:main.py'), 'fixed');
  await held();
  const continuing = { selection: nextSelection, taskId: child.taskId };
  const progress = await second.request('/progress', { ...continuing, receipt: child.receipt, instruction: request.instruction });
  assert.ok(isObj(progress.verification) && progress.verification.status === 'approval', JSON.stringify(progress));
  assert.deepEqual(second.phases, ['reproduce', 'candidate']);
  assert.deepEqual(
    f.reviews
      .slice(2)
      .map(r => r.role)
      .sort(),
    ['spec', 'standards'],
  );
  assert.equal((await second.request('/verify', { ...continuing, decision: 'approve', binding: progress.verification.binding })).status, 'committed');
  const next = await second.request('/deliver', continuing);
  assert.equal(next.parent, receipt.commit);
  assert.equal(next.branch, branch);
  assert.equal(next.inherited, '');
  assert.equal((await second.request('/deliver', { ...continuing, decision: 'approve', binding: receipt.binding })).status, 'held');
  assert.equal(f.git('rev-parse', branch), receipt.commit);
  assert.equal((await second.request('/deliver', { ...continuing, decision: 'approve', binding: next.binding })).status, 'delivered');
  assert.equal(f.git('show', branch + ':main.py'), 'continued');
  assert.equal(f.git('rev-parse', branch + '^'), receipt.commit);
  assert.deepEqual(readFileSync(join(folder, 'delivery.json')), evidence);
  assert.deepEqual(f.state(), before);
});

test('continuation with no authorized receipt cannot select a target or create any refs', async t => {
  const f = await deliveryFixture();
  t.after(f.close);
  const selection = await f.restore();
  const before = f.git('for-each-ref');
  assert.equal((await f.request('/continue', { selection, taskId: '0'.repeat(64), instruction: 'Repair captured line', binding: '0'.repeat(64) })).status, 'held');
  assert.equal(f.git('for-each-ref'), before);
});
