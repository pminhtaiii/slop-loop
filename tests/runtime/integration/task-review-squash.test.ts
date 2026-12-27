import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { squashFixture } from './task-review-squash.fixture.ts';

test('Studio retains the original reviews across a squash without transferring approval or reacting to unrelated workspace edits', async t => {
  const f = await squashFixture();
  t.after(f.close);
  const before = f.state();
  const request = await f.start();
  const { selection, taskId } = request;
  const result = await f.post('/progress', request);
  assert.equal(result.verification?.status, 'equivalent');
  const { reviewed, target, start, result: tree } = f.proposal;
  assert.notEqual(reviewed, target);
  assert.deepEqual(result.verification.equivalence, { reviewed, target, start, tree });
  assert.deepEqual(f.state(), before);
  const folder = join(f.directory, 'tasks', taskId);
  const review = readFileSync(join(folder, 'review.json'), 'utf8');
  const record = readdirSync(folder).find(name => name.startsWith('equivalence-'));
  assert.ok(record);
  const proof = JSON.parse(readFileSync(join(folder, record), 'utf8'));
  assert.deepEqual(proof, { assessmentBinding: JSON.parse(review).review.assessment.binding, reviewed, target, start, tree });
  f.save('main.py', 'developer edit\n');
  const after = f.state();
  const verify = (data: Record<string, unknown> = {}) => f.post('/verify', { selection, taskId, ...data });
  const again = await verify();
  assert.equal(again.status, 'equivalent');
  assert.deepEqual(again.equivalence, result.verification.equivalence);
  assert.deepEqual(again.assessment, result.verification.assessment);
  assert.equal((await verify({ decision: 'approve', binding: result.verification.binding })).status, 'held');
  f.external.requirementsChanged = true;
  assert.equal((await verify()).status, 'held');
  f.external.requirementsChanged = false;
  f.external.allowed = false;
  assert.equal((await verify()).status, 'held');
  assert.equal(f.git('for-each-ref', 'refs/studio/' + taskId + '/feature'), '');
  assert.equal(f.git('rev-parse', 'refs/studio/' + taskId + '/checkpoint'), reviewed);
  assert.equal(readFileSync(join(folder, 'review.json'), 'utf8'), review);
  assert.equal(f.reviews.length, 2);
  assert.deepEqual(f.state(), after);
});

for (const mode of ['base', 'character', 'history', 'revision', 'missing', 'drift'] as const) {
  test('Studio holds an inapplicable squash without extra review or delivery: ' + mode, async t => {
    const f = await squashFixture(mode);
    t.after(f.close);
    const before = f.state();
    const request = await f.start();
    const result = await f.post('/progress', request);
    assert.equal(result.status, 'held');
    assert.equal(f.reviews.length, 2);
    assert.ok(f.proposal.target);
    const names = readdirSync(join(f.directory, 'tasks', request.taskId));
    assert.ok(names.includes('review.json'));
    assert.ok(!names.some(name => name.startsWith('equivalence-') || name.startsWith('verified.')));
    assert.equal(f.git('for-each-ref', 'refs/studio/' + request.taskId + '/feature'), '');
    assert.deepEqual(f.state(), before);
  });
}
