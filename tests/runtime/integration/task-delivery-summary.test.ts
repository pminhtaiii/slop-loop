import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { deliveryFixture } from './task-local-delivery.fixture.ts';
import { seedCorrection } from './task-delivery-summary.fixture.ts';
test('recovery opens only the authorized local receipt without scratch, execution or duplicate results', async t => {
  const f = await deliveryFixture();
  t.after(f.close);
  const { taskId, branch, commit, parent } = await seedCorrection(f);
  const before = f.state();
  const selection = await f.restore();
  const read = () => f.request('/recover', { selection, taskId });
  const recovered = await read();
  assert.equal(recovered.status, 'delivered');
  assert.equal(recovered.commit, commit);
  assert.equal(recovered.parent, parent);
  assert.equal(recovered.branch, branch);
  assert.equal(f.git('rev-parse', branch), commit);
  assert.match(String(recovered.diff), /\+fixed/);
  assert.match(String(recovered.inherited), /\+captured/);
  assert.deepEqual(recovered.changes, [
    { path: 'main.py', kind: 'modified' },
    { path: 'other.py', kind: 'added' },
  ]);
  assert.equal(recovered.corrections, 1);
  assert.equal(recovered.passed, 6);
  assert.equal(recovered.failed, 1);
  assert.ok(!JSON.stringify(recovered).includes('.env'));
  assert.deepEqual(await read(), recovered);
  assert.deepEqual(f.state(), before);
  assert.equal(f.reviews.length, 0);
  f.policy.permitted = () => false;
  assert.deepEqual(await read(), { status: 'held', reason: 'permission' });
});
import { mkdirSync, writeFileSync } from 'node:fs';

test('an unconfirmed saved receipt never establishes local delivery', async t => {
  const f = await deliveryFixture();
  t.after(f.close);
  const { selection } = await f.request('', {});
  const taskId = '1'.repeat(64);
  const folder = join(f.directory, 'tasks', taskId);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(join(folder, 'delivery.json'), JSON.stringify({ status: 'delivered', message: 'Everything passed, published!' }));
  const result = await f.request('/recover', { selection, taskId });
  assert.deepEqual(result, { status: 'held', reason: 'delivery' });
});
