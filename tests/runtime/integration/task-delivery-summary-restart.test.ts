import assert from 'node:assert/strict';
import { renameSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { deliveryFixture } from './task-local-delivery.fixture.ts';

type Local = Awaited<ReturnType<typeof deliveryFixture>>;
async function finish(f: Local) {
  const { selection, taskId, branch, verification } = await f.repair();
  const key = { selection, taskId };
  const verified = await f.request('/verify', { ...key, decision: 'approve', binding: verification.binding });
  assert.equal(verified.status, 'committed');
  const proposal = await f.request('/deliver', key);
  assert.equal(proposal.status, 'delivery-approval');
  const result = await f.request('/deliver', { ...key, decision: 'approve', binding: proposal.binding });
  assert.equal(result.status, 'delivered');
  return { key, branch, result };
}

test('reopen a local delivery from the authenticated receipt after scratch removal without rerunning a repair', async t => {
  const f = await deliveryFixture();
  t.after(f.close);
  const { key, branch, result } = await finish(f);
  const calls = f.reviews.length;
  const scratch = f
    .git('worktree', 'list', '--porcelain')
    .split('\n')
    .filter(row => row.startsWith('worktree '))[1];
  assert.ok(scratch);
  renameSync(join(f.directory, 'tasks', key.taskId, 'work'), join(f.base, 'scratch'));
  const selection = await f.restore();
  const read = () => f.request('/recover', { selection, taskId: key.taskId });
  const saved = await read();
  assert.equal(saved.status, 'delivered');
  assert.equal(saved.branch, branch);
  assert.equal(saved.commit, f.git('rev-parse', branch));
  assert.match(String(saved.diff), /\+fixed/);
  assert.match(String(saved.inherited), /\+captured/);
  for (const field of ['assessment', 'checks', 'changes', 'passed', 'failed', 'corrections']) assert.deepEqual(saved[field], result[field]);
  assert.deepEqual(await read(), saved);
  assert.equal(f.reviews.length, calls);
  f.policy.permitted = () => false;
  assert.equal((await read()).status, 'held');
});
