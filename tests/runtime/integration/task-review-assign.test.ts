import assert from 'node:assert/strict';
import test from 'node:test';
import { assignmentFixture } from './task-review-assign.fixture.ts';

test('two reports produce one scoped repair assignment and a shared three-round budget', async t => {
  const f = await assignmentFixture();
  t.after(f.close);
  const before = f.state();
  const req = await f.start();
  const { verification } = await f.post('/progress', req);
  assert.equal(verification?.status, 'changes');
  assert.deepEqual(verification?.repair, { used: 0, limit: 3, actions: 2, excluded: 1, status: 'available' });
  assert.equal(f.attempts.length, 0);
  const body = { selection: req.selection, taskId: req.taskId, decision: 'repair', binding: verification?.binding };
  const result = await f.post('/verify', body);
  assert.equal(result.status, 'corrected');
  assert.deepEqual(result.repair, { used: 1, limit: 3, actions: 2, excluded: 1, status: 'checks' });
  assert.deepEqual(f.attempts, [req.taskId]);
  const [assignment] = f.assignments;
  assert.ok(assignment);
  const sources = assignment.actions[0]?.sources;
  assert.deepEqual(
    sources?.map(s => s.role),
    ['standards', 'spec'],
  );
  assert.equal(new Set(sources?.map(s => s.id)).size, 2);
  assert.equal(assignment.excluded[0]?.reason, 'advisory');
  assert.equal(f.git('show', 'refs/studio/' + req.taskId + '/checkpoint:main.py'), 'corrected');
  assert.equal((await f.post('/verify', body)).status, 'corrected');
  assert.equal(f.assignments.length, 1);
  assert.equal(f.attempts.length, 1);
  assert.equal(f.reviews.length, 2);
  assert.deepEqual(f.state(), before);
});
test('a denied patch grant spends the last allowed round and remains blocked after restart', async t => {
  const f = await assignmentFixture(1);
  t.after(f.close);
  const before = f.state();
  const req = await f.start();
  const { verification } = await f.post('/progress', req);
  const binding = verification?.binding;
  const body = { selection: req.selection, taskId: req.taskId, binding, decision: 'repair' };
  f.authority.allowed = false;
  const paused = await f.post('/verify', body);
  assert.deepEqual(paused.repair, { used: 0, limit: 1, actions: 2, excluded: 1, status: 'permission' });
  assert.equal(f.assignments.length, 0);
  f.authority.allowed = true;
  f.authority.grant = false;
  assert.equal((await f.post('/verify', body)).status, 'held');
  assert.equal(f.attempts.length, 1);
  const selection = await f.restart();
  const refused = await f.post('/verify', { ...body, selection });
  assert.equal(refused.status, 'changes');
  assert.deepEqual(refused.repair, { used: 1, limit: 1, actions: 2, excluded: 1, status: 'exhausted' });
  assert.deepEqual(refused.assessment, verification?.assessment);
  assert.equal(f.assignments.length, 1);
  assert.equal(f.attempts.length, 1);
  assert.equal(f.reviews.length, 2);
  assert.equal(f.git('show', 'refs/studio/' + req.taskId + '/checkpoint:main.py'), 'fixed');
  assert.equal(f.git('for-each-ref', '--format=%(refname)', 'refs/studio/' + req.taskId + '/feature'), '');
  assert.deepEqual(f.state(), before);
});

test('advisories cannot trigger a repair even with a current binding and explicit submission', async t => {
  const f = await assignmentFixture(3, true);
  t.after(f.close);
  const req = await f.start();
  const { verification } = await f.post('/progress', req);
  assert.equal(verification?.status, 'approval');
  assert.equal(verification?.repair, undefined);
  assert.equal((await f.post('/verify', { selection: req.selection, taskId: req.taskId, binding: verification?.binding, decision: 'repair' })).status, 'held');
  assert.equal(f.assignments.length, 0);
  assert.equal(f.attempts.length, 0);
});
