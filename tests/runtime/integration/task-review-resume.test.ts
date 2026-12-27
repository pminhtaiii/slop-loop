import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pauseFixture } from './task-review-resume.fixture.ts';

for (const first of ['standards', 'spec'] as const) {
  test('reopen idle after ' + first + ' and resume only the other reviewer', async t => {
    const f = await pauseFixture(first);
    t.after(f.close);
    const before = f.state();
    const request = await f.start();
    assert.equal((await f.post('/progress', request)).status, 'held');
    f.control.paused = false;
    const selection = await f.restart();
    const check = { selection, taskId: request.taskId };
    const status = await f.post('/verify', check);
    assert.deepEqual(
      f.reviews.map(r => r.role),
      [first],
    );
    assert.equal(status.status, 'review-paused');
    assert.deepEqual(status.completed, [first]);
    const resume = { ...check, decision: 'resume-review', binding: status.binding };
    if (first === 'spec') {
      f.control.permitted = false;
      assert.equal((await f.post('/verify', resume)).status, 'held');
      f.control.permitted = true;
      f.control.changed = true;
      assert.equal((await f.post('/verify', resume)).status, 'held');
      f.control.changed = false;
      assert.equal((await f.post('/verify', { ...resume, taskId: '0'.repeat(64) })).status, 'held');
      const folder = join(f.directory, 'tasks', String(request.taskId));
      const file = readdirSync(folder).find(name => name.startsWith('review-') && name.endsWith('.start.json'));
      assert.ok(file);
      const path = join(folder, file);
      const original = readFileSync(path);
      unlinkSync(path);
      assert.equal((await f.post('/verify', resume)).status, 'held');
      writeFileSync(path, original);
      assert.equal(f.grants.length, 2);
    }
    const resumed = await f.post('/verify', resume);
    assert.equal(resumed.status, 'approval');
    assert.equal((await f.post('/verify', resume)).status, 'held');
    assert.deepEqual(
      f.reviews.map(r => r.role),
      [first, first === 'spec' ? 'standards' : 'spec'],
    );
    assert.equal(f.grants.length, 3);
    assert.deepEqual(f.grants[2], f.grants[1]);
    assert.deepEqual(f.grants[2]?.previousUsage, [{ inputTokens: 5, outputTokens: 2, costUsd: 0.001 }]);
    assert.equal(f.charged(), 14);
    assert.deepEqual(f.state(), before);
  });
}

test('recover two saved results without dispatch and hold on corrupt completed evidence', async t => {
  const f = await pauseFixture();
  t.after(f.close);
  f.control.paused = false;
  const request = await f.start();
  const initial = await f.post('/progress', request);
  assert.equal(initial.verification?.status, 'approval');
  const folder = join(f.directory, 'tasks', String(request.taskId));
  // Simulate a crash after the second durable result but before publishing the proposal.
  unlinkSync(join(folder, 'review.json'));
  const check = { selection: await f.restart(), taskId: request.taskId };
  const pending = await f.post('/verify', check);
  assert.deepEqual(pending.completed, ['standards', 'spec']);
  const recovered = await f.post('/verify', { ...check, decision: 'resume-review', binding: pending.binding });
  assert.equal(recovered.status, 'approval');
  assert.deepEqual(recovered.assessment, initial.verification.assessment);
  assert.equal(f.grants.length, 2);
  const file = readdirSync(folder).find(name => name.endsWith('-spec.result.json'));
  assert.ok(file);
  writeFileSync(join(folder, file), '{"report":"PRIVATE_CORRUPT"}');
  const held = await f.post('/verify', check);
  assert.equal(held.status, 'held');
  assert.doesNotMatch(JSON.stringify(held), /PRIVATE_CORRUPT/);
  assert.equal(f.reviews.length, 2);
});
test('an ambiguous second operation holds. No retry, leakage or loss of its peer', async t => {
  const f = await pauseFixture('standards', true);
  t.after(f.close);
  const request = await f.start();
  assert.equal((await f.post('/progress', request)).status, 'held');
  const check = { selection: await f.restart(), taskId: request.taskId };
  const held = await f.post('/verify', check);
  assert.equal(held.status, 'held');
  assert.equal(held.reason, 'review');
  assert.equal((await f.post('/verify', { ...check, decision: 'resume-review', binding: 'stale' })).status, 'held');
  assert.equal(f.grants.length, 2);
  assert.equal(f.charged(), 14);
  const folder = join(f.directory, 'tasks', String(request.taskId));
  const names = readdirSync(folder).filter(name => name.startsWith('review-'));
  assert.ok(names.some(n => n.endsWith('-standards.result.json')));
  assert.ok(names.some(n => n.endsWith('-spec.grant.json')));
  const logs = names.map(n => readFileSync(join(folder, n), 'utf8'));
  assert.doesNotMatch(JSON.stringify([logs, held]), /PRIVATE_TIMEOUT|caller\(\)|captured|hidden_reasoning|Repair captured line/);
});
