import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChildProcess } from 'node:child_process';
import { channel } from 'node:diagnostics_channel';
import { join } from 'node:path';
import { overflowFixture } from './task-review-guards.fixture.ts';
import { readdirSync } from 'node:fs';
import { recheckFixture } from './task-review-recheck.fixture.ts';
import { reviewFixture } from './task-review.fixture.ts';

for (const mode of ['count', 'bytes'] as const) {
  test('review preserves both reports when combined ' + mode + ' exceeds coder limits', async t => {
    const f = await overflowFixture(mode);
    t.after(f.close);
    const req = await f.start();
    const { verification } = await f.post('/progress', req);
    assert.equal(verification?.status, 'changes');
    assert.deepEqual(verification?.repair, { used: 0, limit: 3, actions: mode === 'count' ? 18 : 16, excluded: 0, status: 'oversized' });
    const selection = await f.restart();
    const body = { selection, taskId: req.taskId };
    const reopened = await f.post('/verify', body);
    assert.deepEqual(reopened.assessment, verification?.assessment);
    const refused = await f.post('/verify', { ...body, decision: 'repair', binding: verification?.binding });
    assert.deepEqual(refused.repair, verification?.repair);
    assert.deepEqual(refused.assessment, verification?.assessment);
    assert.equal(f.reviews.length, 2);
    assert.equal(f.assignments.length, 0);
    assert.equal(f.attempts.length, 0);
  });
}

test('definite pre-admission permission loss leaves the unfinished reviewer resumable', async t => {
  const f = await reviewFixture();
  t.after(f.close);
  const req = await f.start();
  const folder = join(f.directory, 'tasks', req.taskId);
  const resolve = f.repairOwners.resolve;
  let revoked = false;
  const admissions: string[] = [];
  f.repairOwners.resolve = id => {
    const owner = resolve(id);
    assert.ok(owner?.review);
    const review = owner.review;
    return {
      ...owner,
      review: {
        ...review,
        permitted(candidate, policy) {
          if (!revoked && readdirSync(folder).some(name => name.endsWith('-spec.claim.json'))) {
            revoked = true;
            return false;
          }
          return review.permitted(candidate, policy);
        },
        admit(input) {
          admissions.push(input.role);
          return review.admit(input);
        },
      },
    };
  };
  assert.equal((await f.post('/progress', req)).status, 'held');
  assert.equal(revoked, true);
  assert.deepEqual(admissions, ['standards']);
  const target = { selection: await f.restart(), taskId: req.taskId };
  const paused = await f.post('/verify', target);
  assert.equal(paused.status, 'review-paused');
  assert.deepEqual(paused.completed, ['standards']);
  const result = await f.post('/verify', { ...target, decision: 'resume-review', binding: paused.binding });
  assert.equal(result.status, 'approval');
  assert.deepEqual(admissions, ['standards', 'spec']);
  assert.equal(f.reviews.length, 2);
});

test('an uncertain admission stays held after restart', async t => {
  const f = await reviewFixture();
  t.after(f.close);
  const req = await f.start();
  const resolve = f.repairOwners.resolve;
  let calls = 0;
  f.repairOwners.resolve = id => {
    const owner = resolve(id);
    assert.ok(owner?.review);
    return {
      ...owner,
      review: {
        ...owner.review,
        async admit() {
          calls++;
          throw Error('Unknown reservation outcome');
        },
      },
    };
  };
  assert.equal((await f.post('/progress', req)).status, 'held');
  const target = { selection: await f.restart(), taskId: req.taskId };
  assert.equal((await f.post('/verify', target)).status, 'held');
  assert.equal(calls, 1);
  assert.equal(f.reviews.length, 0);
});

test('a direct recheck without continuation capability preserves the unused check handoff', async t => {
  const f = await recheckFixture();
  t.after(f.close);
  const resolve = f.repairOwners.resolve;
  let resumes = 0;
  f.repairOwners.resolve = id => {
    const owner = resolve(id);
    assert.ok(owner?.review);
    const review = { ...owner.review };
    delete review.restoreSession;
    return {
      ...owner,
      review,
      async resumeChecks(checkpoint) {
        resumes++;
        return owner.resumeChecks?.(checkpoint);
      },
    };
  };
  const req = await f.start();
  const target = { selection: req.selection, taskId: req.taskId };
  const { verification } = await f.post('/progress', req);
  const repaired = await f.post('/verify', { ...target, decision: 'repair', binding: verification?.binding });
  assert.equal(repaired.status, 'corrected');
  assert.equal(repaired.canRecheck, false);
  const saved = await f.post('/verify', target);
  assert.equal(saved.canRecheck, false);
  const folder = join(f.directory, 'tasks', req.taskId);
  const records = readdirSync(folder);
  const result = await f.post('/verify', { ...target, decision: 'recheck', binding: saved.binding });
  assert.equal(result.status, 'held');
  assert.equal(resumes, 0);
  assert.deepEqual(f.corrections, []);
  assert.deepEqual(readdirSync(folder), records);
  assert.equal(f.attempts.length, 1);
  assert.equal(f.reviews.length, 2);
});

for (const mode of ['oversized', 'slow'] as const) {
  test('review terminates Git diff (' + mode + ') before the default process limit', async t => {
    const f = await reviewFixture(mode === 'oversized' ? mode : 'clean');
    t.after(f.close);
    const req = await f.start();
    const resolve = f.repairOwners.resolve;
    f.repairOwners.resolve = id => {
      const owner = resolve(id);
      assert.ok(owner?.review);
      const review = owner.review;
      return {
        ...owner,
        review: {
          ...review,
          policy(candidate) {
            const policy = review.policy(candidate);
            assert.ok(policy);
            return { ...policy, readMs: mode === 'slow' ? 300 : policy.readMs };
          },
        },
      };
    };
    // Only the diff command is controlled. Keep the producer alive so a post-read refusal cannot pass.
    const children = channel('child_process');
    const producers: ChildProcess[] = [];
    function control(message: unknown) {
      const child = (message as { process: ChildProcess & { spawn(options: { file: string; args: string[] }): number } }).process;
      const spawn = child.spawn.bind(child);
      child.spawn = options => {
        if (options.file === 'git' && options.args.includes('--unified=0')) {
          producers.push(child);
          const output = mode === 'oversized' ? "process.stdout.write('x'.repeat(9));" : '';
          return spawn({ ...options, file: process.execPath, args: [process.execPath, '-e', output + 'setTimeout(()=>{},2000)'] });
        }
        return spawn(options);
      };
    }
    children.subscribe(control);
    t.after(() => {
      children.unsubscribe(control);
    });
    assert.equal((await f.post('/progress', req)).status, 'held');
    assert.deepEqual(
      producers.map(p => p.killed),
      [true],
    );
    assert.equal(f.reviews.length, 0);
    assert.equal(f.charged(), 0);
  });
}
