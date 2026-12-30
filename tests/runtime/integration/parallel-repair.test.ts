import assert from 'node:assert/strict';
import test from 'node:test';
import { scheduleFixture, change, source } from './parallel-schedule.fixture.ts';
import { repairFixture, combinedCheck } from './parallel-repair.fixture.ts';
test('material revision waits for fresh approval and rejects stale or repeated decisions', async t => {
  const f = await repairFixture('material');
  t.after(f.close);
  const plan = await f.start();
  const next = await f.decide(plan.binding);
  assert.equal(next.status, 'plan-approval', JSON.stringify({ next, events: f.events }));
  assert.notEqual(next.binding, plan.binding);
  assert.ok(!('executionPlan' in next));
  assert.equal((await f.decide(plan.binding)).reason, 'stale-plan');
  assert.deepEqual(f.events, ['investigator', 'a', 'investigator']);
  assert.equal((await f.decide(next.binding)).status, 'saved');
  assert.deepEqual(f.events, ['investigator', 'a', 'investigator', 'a', 'b', 'standards', 'spec']);
});
test('rejected material revision waits for direction', async t => {
  const f = await repairFixture('material');
  t.after(f.close);
  const next = await f.decide((await f.start()).binding);
  assert.equal((await f.decide(next.binding, 'reject')).reason, 'awaiting-direction');
  assert.equal((await f.decide(next.binding)).reason, 'stale-plan');
  assert.deepEqual(f.events, ['investigator', 'a', 'investigator']);
});
test('three material revisions survive reopen, further demand stops incomplete', async t => {
  const f = await repairFixture('limit');
  t.after(f.close);
  let next = await f.start();
  for (let i = 1; i <= 3; i++) {
    next = await f.decide(next.binding);
    assert.equal(next.status, 'plan-approval', JSON.stringify({ next, events: f.events }));
    assert.match(JSON.stringify(next.fixPlan), new RegExp('Updated diagnosis ' + i));
    assert.ok(JSON.stringify(await f.reopen()).includes(String(next.binding)));
  }
  assert.equal((await f.decide(next.binding)).reason, 'replan-exhausted');
  assert.equal(f.events.filter(role => role === 'a').length, 4);
  assert.equal(f.events.filter(role => role === 'investigator').length, 4);
  assert.ok(!f.events.includes('standards'));
});
test('invalid cyclic revision fences all dispatched leases', async t => {
  const f = await repairFixture('invalid');
  t.after(f.close);
  assert.equal((await f.decide((await f.start()).binding)).reason, 'invalid-revision');
  assert.deepEqual(f.events, ['investigator', 'a', 'c', 'b', 'investigator']);
});
test('repair exhaustion stops incomplete without review', async t => {
  const f = await repairFixture('exhausted');
  t.after(f.close);
  assert.equal((await f.decide((await f.start()).binding)).reason, 'repair-exhausted');
  assert.equal(f.conflicts().length, 4);
  assert.ok(!f.events.includes('standards'));
});
test('combined failure leaves evidence and verifies the coder correction', async t => {
  const f = await repairFixture('combined');
  t.after(f.close);
  const plan = await f.start();
  const result = await f.decide(plan.binding);
  assert.equal(result.status, 'saved', JSON.stringify({ result, events: f.events }));
  const [failure] = f.conflicts();
  assert.ok(failure);
  assert.equal(failure.expected, 'passing');
  assert.equal(failure.observed.failed[0]?.test, 'pytest');
  const refs = f
    .git('for-each-ref', '--format=%(refname)', 'refs/studio/' + String(plan.taskId) + '/')
    .split('\n')
    .filter(ref => ref.includes('/assignment-'));
  const submitted = refs.map(ref => f.git('show', ref + ':main.py') + '\n');
  for (const id of ['a', 'b'] as const) {
    const text = change(id, source);
    assert.ok(submitted.includes(text) && combinedCheck(text));
  }
  assert.ok(f.checks.some(text => text !== source && !combinedCheck(text)));
  assert.deepEqual(f.events, ['investigator', 'a', 'b', 'b', 'standards', 'spec']);
  assert.ok(f.checks.includes(change('d', change('b', change('a', source)))));
});
test('an invalidated integrated assignment is rebuilt from the last compatible verified tip', async t => {
  const f = await repairFixture('rebuild');
  t.after(f.close);
  const result = await f.decide((await f.start()).binding);
  assert.equal(result.status, 'saved', JSON.stringify({ result, events: f.events }));
  assert.deepEqual(f.events, ['investigator', 'a', 'd', 'c', 'b', 'investigator', 'b', 'd', 'c', 'standards', 'spec']);
  assert.ok(f.checks.every(text => !text.includes('superseded')));
  assert.ok(f.checks.includes(change('d', change('a', source))));
  assert.ok(f.checks.includes(change('d', change('b', change('a', source)))));
});
test('dependency supersedes stale work, preserves verified progress and rechecks successors', async t => {
  const f = await repairFixture('dependency');
  t.after(f.close);
  const plan = await f.start();
  const result = await f.decide(plan.binding);
  assert.equal(result.status, 'saved', JSON.stringify({ result, events: f.events }));
  assert.deepEqual(f.events, ['investigator', 'a', 'c', 'b', 'investigator', 'b', 'c', 'standards', 'spec']);
  assert.ok(f.checks.every(text => !text.includes('last(): return True')));
  assert.equal(f.git('show', 'refs/studio/' + String(plan.taskId) + '/checkpoint:main.py'), change('c', change('b', change('a', source))).trim());
});
test('a same-hunk conflict preserves both submissions and dispatches one repair on the verified tip', async t => {
  const calls: string[] = [];
  const f = await scheduleFixture({
    ids: ['a', 'b'],
    async coder(id, text) {
      if (id === 'a') return change(id, text);
      calls.push(text);
      if (calls.length === 1) return text.replace('< 30', '< 31');
      return change('b', text);
    },
  });
  t.after(f.close);
  const before = f.state();
  const plan = await f.start();
  const result = await f.approve();
  assert.equal(result.status, 'saved', JSON.stringify({ result, events: f.events }));
  assert.deepEqual(calls, [source, change('a', source)]);
  assert.deepEqual(f.events, ['investigator', 'a', 'b', 'b', 'standards', 'spec']);
  const prefix = 'refs/studio/' + String(plan.taskId) + '/';
  const refs = f
    .git('for-each-ref', '--format=%(refname)', prefix)
    .split('\n')
    .filter(x => x.includes('/assignment-'));
  assert.equal(refs.length, 3);
  assert.ok(refs.some(r => f.git('show', r + ':main.py').includes('< 31')));
  assert.equal(f.git('show', prefix + 'checkpoint:main.py'), change('b', change('a', source)).trim());
  assert.deepEqual(f.state(), before);
});
