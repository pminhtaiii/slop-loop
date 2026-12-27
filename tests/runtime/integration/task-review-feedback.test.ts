import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { reviewFixture } from './task-review.fixture.ts';
import { assignmentFixture } from './task-review-assign.fixture.ts';
import { recheckFixture } from './task-review-recheck.fixture.ts';
import { squashFixture } from './task-review-squash.fixture.ts';

test('enabling review preserves an already issued legacy approval', async t => {
  const f = await reviewFixture();
  t.after(f.close);
  const resolve = f.repairOwners.resolve;
  f.repairOwners.resolve = id => {
    const owner = resolve(id);
    if (!owner) return;
    const legacy = { ...owner };
    delete legacy.review;
    return legacy;
  };
  const req = await f.start();
  const { verification } = await f.post('/progress', req);
  assert.equal(verification?.status, 'approval');
  f.repairOwners.resolve = resolve;
  const target = { taskId: req.taskId, selection: await f.restart() };
  const read = await f.post('/verify', target);
  assert.equal(read.status, 'approval');
  assert.equal(read.binding, verification.binding);
  assert.equal(f.reviews.length, 0);
});

for (const stop of ['claimed', 'declined', 'validated']) {
  test('continue a ' + stop + ' correction in the same final round', async t => {
    const f = await assignmentFixture(1);
    t.after(f.close);
    const resolve = f.repairOwners.resolve;
    f.repairOwners.resolve = id => {
      const owner = resolve(id);
      if (!owner?.correction) return;
      const correction = owner.correction;
      return {
        ...owner,
        correction: {
          ...correction,
          permitted(assignment) {
            const folder = join(f.directory, 'tasks', id.taskId);
            return correction.permitted(assignment) && !(stop === 'declined' && readdirSync(folder).some(file => file.endsWith('.coder-started')));
          },
          async admit(assignment) {
            const plan = await correction.admit(assignment);
            assert.ok(plan);
            let claimed = false;
            return {
              ...plan,
              state() {
                if (claimed && stop === 'claimed') throw Error('interrupted before turn');
                return plan.state();
              },
              authorize(event, delta) {
                if (event === 'retry') claimed = true;
                return event !== 'batch' && plan.authorize(event, delta);
              },
            };
          },
        },
      };
    };
    const req = await f.start();
    const { verification } = await f.post('/progress', req);
    const body = { taskId: req.taskId, decision: 'repair', binding: verification?.binding };
    assert.equal((await f.post('/verify', { ...body, selection: req.selection })).status, 'held');
    assert.equal(f.attempts.length, stop === 'validated' ? 1 : 0);
    f.repairOwners.resolve = resolve;
    const target = { taskId: req.taskId, selection: await f.restart() };
    const idle = await f.post('/verify', target);
    assert.deepEqual(idle.repair, { used: 1, limit: 1, actions: 2, excluded: 1, status: 'available' });
    assert.equal((await f.post('/verify', { ...body, ...target })).status, 'corrected');
    assert.equal(f.attempts.length, 1);
  });
}

test('correction comparisons remain bound to their recipe and clear transient progress', async t => {
  const f = await recheckFixture();
  t.after(f.close);
  const resolve = f.repairOwners.resolve;
  const phases: string[] = [];
  f.repairOwners.resolve = id => {
    const owner = resolve(id);
    if (!owner) return;
    const checks = owner.verification;
    return {
      ...owner,
      verification: {
        ...checks,
        policy: { ...checks.policy, allowUnrelated: true },
        independent: () => true,
        async check(req) {
          if (req.phase !== 'compare' && req.files['main.py'] !== 'corrected\n') return checks.check(req);
          // Let the runner register the correction so the fixture issues fresh review request IDs.
          if (req.phase === 'candidate') await checks.check(req);
          phases.push(req.phase);
          return { identity: req.identity, recipe: req.recipe, stable: true, passed: ['line'], failed: [{ test: 'other', cause: 'unchanged' }] };
        },
      },
    };
  };
  const req = await f.start();
  const target = { selection: req.selection, taskId: req.taskId };
  const { verification } = await f.post('/progress', req);
  const repaired = await f.post('/verify', { ...target, decision: 'repair', binding: verification?.binding });
  const result = await f.post('/verify', { ...target, decision: 'recheck', binding: repaired.binding });
  assert.deepEqual(phases, ['candidate', 'compare']);
  assert.equal(result.status, 'approval');
  assert.deepEqual(result.unrelated, ['other']);
  assert.equal((await f.post('/verify', target)).status, 'approval');
  assert.equal(f.turns.length, 2);
  const folder = join(f.directory, 'tasks', req.taskId);
  const file = readdirSync(folder).find(name => name.endsWith('.proposal.json'));
  assert.ok(file);
  const { details } = JSON.parse(readFileSync(join(folder, file), 'utf8'));
  assert.deepEqual(details.comparisons, ['pytest']);
  assert.deepEqual(
    details.evidence.slice(1).map((id: string) => JSON.parse(readFileSync(join(folder, id + '.check.json'), 'utf8')).result.phase),
    phases,
  );
});

test('a consumed check attempt remains held on reopen', async t => {
  const f = await recheckFixture('unavailable');
  t.after(f.close);
  const req = await f.start();
  const target = { selection: req.selection, taskId: req.taskId };
  const { verification } = await f.post('/progress', req);
  const repaired = await f.post('/verify', { ...target, decision: 'repair', binding: verification?.binding });
  const check = { decision: 'recheck', binding: repaired.binding };
  assert.equal((await f.post('/verify', { ...target, ...check })).reason, 'runner-unavailable');
  target.selection = await f.restart();
  assert.equal((await f.post('/verify', target)).status, 'held');
  assert.equal((await f.post('/verify', { ...target, ...check })).status, 'held');
  assert.equal(f.corrections.length, 1);
  assert.equal(f.turns.length, 0);
});

test('resume review after interruption before the first review start', async t => {
  const f = await reviewFixture();
  t.after(f.close);
  const resolve = f.repairOwners.resolve;
  let interrupted = true;
  f.repairOwners.resolve = id => {
    const owner = resolve(id);
    if (!owner?.review) return;
    return { ...owner, review: { ...owner.review, permitted: () => !interrupted } };
  };
  const req = await f.start();
  assert.equal((await f.post('/progress', req)).status, 'held');
  interrupted = false;
  const target = { selection: await f.restart(), taskId: req.taskId };
  const idle = await f.post('/verify', target);
  assert.equal(idle.status, 'review-paused');
  assert.deepEqual(idle.completed, []);
  assert.equal(f.reviews.length, 0);
  const resume = { ...target, decision: 'resume-review', binding: idle.binding };
  assert.equal((await f.post('/verify', resume)).status, 'approval');
  assert.equal((await f.post('/verify', resume)).status, 'held');
  assert.equal(f.reviews.length, 2);
});

test('squash readback requires current comparison permission', async t => {
  const f = await squashFixture();
  t.after(f.close);
  const resolve = f.repairOwners.resolve;
  let allowed = true;
  f.repairOwners.resolve = id => {
    const owner = resolve(id);
    if (!owner) return;
    const checks = owner.verification;
    return {
      ...owner,
      verification: {
        ...checks,
        policy: { ...checks.policy, allowUnrelated: true },
        independent: () => true,
        permitted: (inputs, phase, binding) => (phase !== 'compare' || allowed) && checks.permitted(inputs, phase, binding),
        async check(req) {
          if (req.phase === 'reproduce') return checks.check(req);
          return { identity: req.identity, recipe: req.recipe, stable: true, passed: ['line'], failed: [{ test: 'other', cause: 'unchanged' }] };
        },
      },
    };
  };
  const req = await f.start();
  assert.equal((await f.post('/progress', req)).verification?.status, 'equivalent');
  allowed = false;
  assert.equal((await f.post('/verify', { selection: req.selection, taskId: req.taskId })).status, 'held');
  assert.equal(f.reviews.length, 2);
});

test('a second equivalent target holds and preserves the first proof', async t => {
  const f = await squashFixture();
  t.after(f.close);
  const req = await f.start();
  assert.equal((await f.post('/progress', req)).verification?.status, 'equivalent');
  const folder = join(f.directory, 'tasks', req.taskId);
  const proof = readdirSync(folder).find(name => name.startsWith('equivalence-'));
  assert.ok(proof);
  const before = readFileSync(join(folder, proof));
  f.external.target = f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.org', 'commit-tree', f.proposal.result, '-p', 'refs/studio/' + req.taskId + '/baseline', '-m', 'Alternate');
  assert.notEqual(f.external.target, f.proposal.target);
  assert.equal((await f.post('/verify', { selection: req.selection, taskId: req.taskId })).status, 'held');
  assert.deepEqual(readFileSync(join(folder, proof)), before);
  assert.equal(f.reviews.length, 2);
});
