import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { reviewFixture, multiCheckpoint } from './task-review.fixture.ts';

describe('checked Studio reviews', () => {
  test('both reviewers see the complete checked change with separate instructions before approval', async t => {
    const f = await reviewFixture();
    t.after(f.close);
    const before = f.state();
    const request = await f.start();
    const result = await f.post('/progress', request);
    assert.deepEqual(
      f.reviews.map(r => r.role),
      ['standards', 'spec'],
    );
    for (const review of f.reviews) {
      assert.match(review.diff, /-captured\n\+fixed/);
      assert.doesNotMatch(review.diff, /staged|initial/);
      assert.match(review.criteria, review.role === 'spec' ? /requirements/ : /architecture/);
    }
    assert.equal(result.verification?.status, 'approval');
    assert.deepEqual(f.state(), before);
  });
  test('Standards and Spec keep their blockers distinct at the approval boundary', async t => {
    const f = await reviewFixture('blocked');
    t.after(f.close);
    const request = await f.start();
    const before = f.state();
    const result = await f.post('/progress', request);
    assert.equal(result.verification?.status, 'changes');
    const { selection, taskId } = request;
    const saved = await f.post('/verify', { selection, taskId });
    assert.equal(saved.status, 'changes');
    assert.deepEqual(saved.assessment, result.verification.assessment);
    assert.match(JSON.stringify(saved.assessment), /API/);
    assert.match(JSON.stringify(saved.assessment), /requirement/);
    assert.equal((await f.post('/verify', { selection, taskId, binding: saved.binding, decision: 'approve' })).status, 'changes');
    assert.equal(f.git('for-each-ref', 'refs/studio/' + taskId + '/feature'), '');
    assert.equal(f.reviews.length, 2);
    assert.deepEqual(f.state(), before);
  });
  test('whole diff uses immutable starting files through multiple checkpoints and host-selected reads', async t => {
    const f = await multiCheckpoint();
    t.after(f.close);
    const before = f.state();
    const result = await f.exercise();
    assert.equal(result.status, 'saved');
    assert.equal(f.reviews.length, 2);
    for (const { diff, source } of f.reviews) {
      assert.match(diff, /-captured\n\+fixed/);
      assert.match(diff, /\+\+\+ b\/add.py\n[\s\S]*\+added/);
      assert.match(diff, /--- a\/remove.py\n[\s\S]*-obsolete/);
      assert.match(diff, /--- a\/before.py\n[\s\S]*-to_move/);
      assert.match(diff, /\+\+\+ b\/after.py\n[\s\S]*\+to_move/);
      assert.doesNotMatch(diff, /temporary|initial|staged/);
      assert.match(source, /assert handler/);
      assert.match(source, /caller\(\)/);
      assert.match(source, /review\/history.json/);
      assert.doesNotMatch(source, /excluded/);
    }
    assert.deepEqual(f.state(), before);
  });
  for (const mode of ['missing', 'failed', 'oversized', 'escape', 'stale', 'invalid', 'malformed', 'empty-impact', 'missing-usage'] as const) {
    test('review holds when ' + mode, async t => {
      const f = await reviewFixture(mode);
      t.after(f.close);
      const before = f.state();
      const request = await f.start();
      const result = await f.post('/progress', request);
      assert.equal(result.status, 'held');
      const attempted = ['invalid', 'malformed', 'empty-impact', 'missing-usage', 'stale'].includes(mode);
      assert.equal(f.reviews.length, attempted ? 1 : 0);
      assert.equal(f.charged(), attempted ? 7 : 0);
      assert.equal(f.git('for-each-ref', 'refs/studio/' + request.taskId + '/feature'), '');
      assert.deepEqual(f.state(), before);
    });
  }
  test('warning-only reviews advise without blocking approval', async t => {
    const f = await reviewFixture('warning');
    t.after(f.close);
    const result = await f.post('/progress', await f.start());
    assert.equal(result.verification?.status, 'approval');
    assert.match(JSON.stringify(result.verification.assessment), /Naming preference/);
  });
});
