import assert from 'node:assert/strict';
import test from 'node:test';
import { assignmentFixture } from './task-review-assign.fixture.ts';

test('restart after a saved correction requires explicit fresh checks, with no duplicate assignment or reviews after failure', async t => {
  const f = await assignmentFixture();
  t.after(f.close);
  const resolve = f.repairOwners.resolve;
  let checks = 0;
  f.repairOwners.resolve = id => {
    const owner = resolve(id);
    assert.ok(owner);
    return {
      ...owner,
      async resumeChecks(checkpoint) {
        const grant = await owner.resumeChecks?.(checkpoint);
        assert.ok(grant);
        return { ...grant, state: () => checkpoint.state };
      },
      verification: {
        ...owner.verification,
        async check(req) {
          if (req.files['main.py'] !== 'corrected\n') return owner.verification.check(req);
          checks++;
          return { identity: req.identity, recipe: req.recipe, passed: [], failed: [{ test: 'line', cause: 'wrong' }], stable: true };
        },
      },
    };
  };
  const req = await f.start();
  const { verification } = await f.post('/progress', req);
  const repaired = await f.post('/verify', { taskId: req.taskId, selection: req.selection, binding: verification?.binding, decision: 'repair' });
  assert.equal(repaired.status, 'corrected');
  const target = { selection: await f.restart(), taskId: req.taskId };
  const idle = await f.post('/verify', target);
  assert.equal(idle.status, 'corrected');
  assert.equal(checks, 0);
  const result = await f.post('/verify', { ...target, decision: 'recheck', binding: idle.binding });
  assert.equal(checks, 1);
  assert.equal(result.reason, 'checks-failed');
  assert.equal(f.attempts.length, 1);
  assert.equal(f.reviews.length, 2);
});
import { recheckFixture } from './task-review-recheck.fixture.ts';

test('return each correction to the original sessions and approve only after explicit resolution', async t => {
  const f = await recheckFixture();
  t.after(f.close);
  const req = await f.start();
  const target = { selection: req.selection, taskId: req.taskId };
  const { verification } = await f.post('/progress', req);
  assert.equal(verification?.status, 'changes');
  const repaired = await f.post('/verify', { ...target, decision: 'repair', binding: verification?.binding });
  assert.equal(repaired.status, 'corrected');
  const checked = await f.post('/verify', { ...target, decision: 'recheck', binding: repaired.binding });
  assert.equal(checked.status, 'approval');
  assert.deepEqual(f.corrections, ['corrected\n']);
  assert.deepEqual(
    f.turns.map(turn => turn.role),
    ['standards', 'spec'],
  );
  assert.equal(f.diffs.length, 2);
  for (const diff of f.diffs) {
    assert.match(diff, /-fixed\n\+corrected/);
    assert.doesNotMatch(diff, /captured/);
  }
  for (const turn of f.turns) {
    assert.match(turn.fullDiff, /-captured\n\+corrected/);
    assert.equal(turn.findings.filter(item => item.severity === 'error').length, turn.role === 'spec' ? 2 : 1);
  }
  assert.equal((await f.post('/verify', target)).status, 'approval');
  assert.equal(f.attempts.length, 1);
});
import type { Assessment } from '../../../src/runtime/task-review-host.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';

for (const limit of [3, 1]) {
  test('recheck preserves an untouched blocker and stops after ' + limit + ' shared correction rounds', async t => {
    const f = await recheckFixture('cycles', limit);
    t.after(f.close);
    const before = f.state();
    const req = await f.start();
    const target = { selection: req.selection, taskId: req.taskId };
    const { verification } = await f.post('/progress', req);
    assert.ok(verification);
    const initial = verification.assessment as Assessment;
    assert.equal(initial.reports[1]?.status, 'pass');
    let result: Record<string, unknown> = verification;
    let untouched: Assessment['reports'][number]['findings'][number] | undefined;
    for (let round = 1; round <= limit; round++) {
      const repaired = await f.post('/verify', { ...target, decision: 'repair', binding: result.binding });
      assert.equal(repaired.status, 'corrected');
      if (round === 1) {
        target.selection = await f.restart();
        const repeat = await f.post('/verify', { ...target, decision: 'repair', binding: result.binding });
        assert.equal(repeat.status, 'corrected');
        assert.equal(f.attempts.length, 1);
        assert.equal(f.turns.length, 0);
      }
      result = await f.post('/verify', { ...target, decision: 'recheck', binding: repaired.binding });
      assert.equal(result.status, 'changes');
      assert.ok(isObj(result.repair));
      assert.equal(result.repair.used, round);
      const assessment = result.assessment as Assessment;
      const [standards, spec] = assessment.reports;
      assert.equal(standards?.status, 'pass');
      assert.equal(spec?.status, 'blocked');
      if (round === 1) {
        assert.equal(standards?.dispositions?.[0]?.id, initial.reports[0]?.findings[0]?.id);
        assert.equal(spec?.findings.length, 2);
        untouched = spec?.findings[1];
        assert.equal(untouched?.line, 2);
      } else {
        assert.deepEqual(spec?.findings, [untouched]);
        assert.doesNotMatch(f.diffs.at(-1) ?? '', /untouched/);
        assert.match(f.turns.at(-1)?.fullDiff ?? '', /untouched/);
        if (round === 2) {
          assert.equal(spec?.dispositions?.length, 1);
          assert.equal(spec?.dispositions?.[0]?.id, f.turns.at(-1)?.findings[0]?.id);
          assert.equal(spec?.dispositions?.[0]?.evidenceRef, 'history');
        }
      }
    }
    assert.ok(isObj(result.repair));
    assert.equal(result.repair.status, 'exhausted');
    const held = await f.post('/verify', { ...target, decision: 'repair', binding: result.binding });
    assert.equal(held.status, 'changes');
    assert.deepEqual(held.assessment, result.assessment);
    assert.equal(f.attempts.length, limit);
    assert.equal(f.reviews.length + f.turns.length, 2 + 2 * limit);
    assert.equal(f.corrections.length, limit);
    assert.deepEqual(f.state(), before);
  });
}

for (const scenario of ['lost', 'stale', 'invalid-id', 'unavailable', 'invalid-line'] as const) {
  test('no new verdict on ' + scenario, async t => {
    const f = await recheckFixture(scenario);
    t.after(f.close);
    const req = await f.start();
    const target = { selection: req.selection, taskId: req.taskId };
    const { verification } = await f.post('/progress', req);
    let binding = verification?.binding;
    if (scenario === 'invalid-line') {
      const first = await f.post('/verify', { ...target, decision: 'repair', binding });
      const reviewed = await f.post('/verify', { ...target, decision: 'recheck', binding: first.binding });
      assert.equal(reviewed.status, 'changes');
      binding = reviewed.binding;
    }
    const repaired = await f.post('/verify', { ...target, decision: 'repair', binding });
    assert.equal(repaired.status, 'corrected');
    const checked = await f.post('/verify', { ...target, decision: 'recheck', binding: repaired.binding });
    assert.equal(checked.status, 'held');
    if (scenario === 'lost') assert.equal(checked.reason, 'continuity');
    if (scenario === 'unavailable') assert.equal(checked.reason, 'runner-unavailable');
    assert.equal(f.turns.length, scenario === 'lost' || scenario === 'unavailable' ? 0 : scenario === 'invalid-line' ? 4 : 1);
    assert.equal(f.git('for-each-ref', '--format=%(refname)', 'refs/studio/' + req.taskId + '/feature'), '');
  });
}
