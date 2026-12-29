import assert from 'node:assert/strict';
import test from 'node:test';
import { scheduleFixture, source, change } from './parallel-schedule.fixture.ts';
test('independent writers overlap on the same file and release a successor before the slow sibling', async t => {
  const started = Promise.withResolvers<boolean>(),
    release = Promise.withResolvers<boolean>();
  const timeout = setTimeout(() => {
    started.resolve(false);
    release.resolve(false);
  }, 240000);
  t.after(() => clearTimeout(timeout));
  const f = await scheduleFixture({
    ids: ['a', 'b', 'c', 'd'],
    async coder(id, text) {
      if (id === 'a') assert.ok(await started.promise);
      if (id === 'b') {
        started.resolve(true);
        assert.ok(await release.promise);
      }
      if (id === 'c') release.resolve(true);
      return change(id, text);
    },
  });
  t.after(f.close);
  const before = f.state();
  const plan = await f.start();
  assert.equal(plan.status, 'plan-approval', JSON.stringify(plan));
  const result = await f.approve();
  assert.equal(result.status, 'saved', JSON.stringify(result));
  assert.deepEqual(f.events, ['investigator', 'a', 'b', 'c', 'd', 'standards', 'spec']);
  assert.equal(f.inputs.get('a'), source);
  assert.equal(f.inputs.get('b'), source);
  assert.equal(f.inputs.get('c'), change('a', source));
  assert.match(f.inputs.get('d') ?? '', /<= 30/);
  assert.equal(
    f
      .git('for-each-ref', '--format=%(refname)', 'refs/studio')
      .split('\n')
      .filter(name => name.includes('/assignment-')).length,
    4,
  );
  assert.equal(
    f
      .git('worktree', 'list', '--porcelain')
      .split('\n')
      .filter(line => line === 'detached').length,
    5,
  );
  const expected = change('d', change('c', change('b', change('a', source))));
  const tip = 'refs/studio/' + String(plan.taskId) + '/checkpoint';
  assert.equal(f.git('show', tip + ':main.py'), expected.trim());
  assert.equal(f.git('rev-list', '--count', tip), '5');
  assert.deepEqual(f.state(), before);
});
test('no checkout permission holds a multi-assignment plan before dispatch', async t => {
  const f = await scheduleFixture({ ids: ['a', 'c'], permitted: false });
  t.after(f.close);
  assert.deepEqual(await f.start(), { status: 'held', reason: 'parallel-unavailable' });
  assert.deepEqual(f.events, ['investigator']);
  assert.doesNotMatch(f.git('for-each-ref', 'refs/studio'), /assignment-/);
});
test('a smaller shared call limit does not overbook the second slot', async t => {
  const f = await scheduleFixture({ ids: ['a', 'b'], calls: 4 });
  t.after(f.close);
  const plan = await f.start();
  assert.equal(plan.status, 'plan-approval');
  const result = await f.approve();
  assert.notEqual(result.status, 'saved');
  assert.deepEqual(f.events, ['investigator', 'a']);
  assert.equal(f.git('show', 'refs/studio/' + String(plan.taskId) + '/checkpoint:main.py'), change('a', source).trim());
});
test('no independence proof serializes work against the latest checked input', async t => {
  const f = await scheduleFixture({
    ids: ['a', 'b'],
    uncertain: true,
  });
  t.after(f.close);
  assert.equal((await f.start()).status, 'plan-approval');
  assert.equal((await f.approve()).status, 'saved');
  assert.equal(f.inputs.get('b'), change('a', source));
});

for (const variant of ['expected', 'different', 'extra', 'missing', 'drift'] as const) {
  test('intermediate runner evidence ' + variant + ' controls prerequisite release', async t => {
    const failure = { test: 'pytest', cause: 'failure' };
    let first = true;
    const f = await scheduleFixture({
      ids: ['a', 'c'],
      customize(owner) {
        assert.ok(owner.assignment);
        return {
          ...owner,
          assignment: { ...owner.assignment, parallel: { maxCalls: 2, outstanding: item => (item.id === 'a' ? { failure, passing: ['boundary'] } : undefined) } },
          verification: {
            ...owner.verification,
            async check(request) {
              if (request.phase !== 'candidate' || !first) return owner.verification.check(request);
              first = false;
              if (variant === 'drift') {
                const ref = f
                  .git('for-each-ref', '--format=%(refname)', 'refs/studio')
                  .split('\n')
                  .find(line => line.includes('/assignment-'));
                assert.ok(ref);
                f.git('update-ref', ref, 'HEAD');
              }
              const failed = variant === 'different' ? [{ ...failure, cause: 'other' }] : variant === 'extra' ? [failure, { test: 'other', cause: 'failure' }] : [failure];
              return { identity: request.identity, recipe: request.recipe, passed: variant === 'missing' ? [] : ['boundary'], failed, stable: true };
            },
          },
        };
      },
    });
    t.after(f.close);
    const before = f.state();
    const plan = await f.start();
    const tip = 'refs/studio/' + String(plan.taskId) + '/checkpoint';
    const original = f.git('rev-parse', tip);
    const result = await f.approve();
    if (variant === 'expected') {
      assert.equal(result.status, 'saved', JSON.stringify(result));
      assert.equal(f.inputs.get('c'), change('a', source));
    } else {
      assert.notEqual(result.status, 'saved');
      assert.deepEqual(f.events, ['investigator', 'a']);
      assert.equal(f.git('rev-parse', tip), original);
      assert.match(f.git('for-each-ref', 'refs/studio'), /assignment-/);
    }
    assert.equal(first, false);
    assert.deepEqual(f.state(), before);
  });
}
