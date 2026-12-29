import assert from 'node:assert/strict';
import { existsSync, linkSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { freshRun } from './task-continue.fixture.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import { startFixture } from './task-start.fixture.ts';
import { deliveryFixture } from './task-local-delivery.fixture.ts';

test('committed sources survive a deleted last working Python file', async t => {
  const f = await startFixture();
  t.after(f.close);
  for (const name of ['a.py', 'b.py', 'main.py']) unlinkSync(join(f.root, name));
  for (const source of ['main', 'current']) {
    const preview = await f.request({ source });
    assert.equal(preview.status, 'preview');
    assert.equal(preview.commit, f.git('rev-parse', source === 'main' ? 'main' : 'HEAD'));
  }
  assert.equal((await f.request({ source: 'working' })).status, 'held');
  const preview = await f.request({ source: 'main' });
  const setup = await f.request({ source: 'main', approval: preview.approval });
  assert.equal(setup.status, 'isolated');
  const refreshed = await f.post('/task', { selection: f.selection, taskId: setup.taskId });
  assert.equal(refreshed.diverged, false);
  assert.equal(existsSync(join(f.root, 'main.py')), false);
});

test('reject a linked delivery reflog and leave the integration branch untouched', async t => {
  const f = await deliveryFixture();
  t.after(f.close);
  const { selection, taskId, branch, verification } = await f.repair();
  const key = { selection, taskId };
  await f.request('/verify', { ...key, decision: 'approve', binding: verification.binding });
  const tip = f.git('rev-parse', branch);
  const log = join(f.root, '.git', 'logs', branch);
  linkSync(log, join(f.base, 'second-link'));
  assert.equal((await f.request('/deliver', key)).status, 'held');
  assert.equal(f.git('rev-parse', branch), tip);
});

test('parent cleanup accepts only a proven successor delivery and preserves its branch', async t => {
  const f = await deliveryFixture();
  t.after(f.close);
  const { selection, taskId, branch, verification } = await f.repair();
  const key = { selection, taskId };
  await f.request('/verify', { ...key, decision: 'approve', binding: verification.binding });
  const proposal = await f.request('/deliver', key);
  const receipt = await f.request('/deliver', { ...key, decision: 'approve', binding: proposal.binding });
  assert.equal(receipt.status, 'delivered');
  const second = await freshRun(f);
  t.after(second.close);
  const selected = (await second.request('', {})).selection;
  const instruction = 'Repair captured line';
  for (const name of ['a.py', 'b.py', 'main.py']) unlinkSync(join(f.root, name));
  const child = await second.request('/continue', { selection: selected, taskId, binding: receipt.binding, instruction });
  assert.equal(child.status, 'isolated');
  const next = { selection: selected, taskId: child.taskId };
  const run = (text: string) => second.request('/progress', { ...next, receipt: child.receipt, instruction: text });
  assert.equal((await run('Changed')).reason, 'instruction-changed');
  const progress = await run(instruction);
  assert.ok(isObj(progress.verification));
  await second.request('/verify', { ...next, decision: 'approve', binding: progress.verification.binding });
  const offer = await second.request('/deliver', next);
  assert.equal(offer.diverged, false);
  const result = await second.request('/deliver', { ...next, decision: 'approve', binding: offer.binding });
  assert.equal(result.status, 'delivered');
  Object.assign(f.policy, { cleanup: () => true });
  const scratch = join(f.directory, 'tasks', taskId, 'work');
  f.git('update-ref', branch, 'HEAD');
  assert.equal((await f.request('/retire', key)).status, 'held');
  assert.ok(existsSync(scratch));
  f.git('update-ref', branch, String(result.commit));
  assert.equal((await f.request('/retire', key)).status, 'retired');
  assert.equal(existsSync(scratch), false);
  assert.equal(f.git('rev-parse', branch), result.commit);
});
