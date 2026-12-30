import assert from 'node:assert/strict';
import test from 'node:test';
import { assignment, investigatorFixture, proposal } from './investigator.fixture.ts';

test('a reproduced failure yields only the developer view and no write before approval', async t => {
  const f = await investigatorFixture();
  t.after(f.close);
  const before = f.state();
  const result = await f.start();
  assert.equal(result.status, 'plan-approval', JSON.stringify(result));
  assert.deepEqual(result.fixPlan, proposal.fixPlan);
  assert.deepEqual(result.checks, ['tests/test_main.py']);
  assert.equal(result.failed, 'pytest');
  assert.doesNotMatch(JSON.stringify(result), /discount-private|executionPlan|CONTROL_KEY|excluded/);
  assert.deepEqual(f.events, ['reproduce', 'investigator']);
  assert.match(f.prompts[0] ?? '', /valid\(30\)/);
  assert.doesNotMatch(f.prompts[0] ?? '', /excluded|CONTROL_KEY|\.git|studio-capture-/);
  assert.deepEqual(f.state(), before);
});
test('a stale decision holds and a current approval runs the verified single-coder path once', async t => {
  const f = await investigatorFixture();
  t.after(f.close);
  const before = f.state();
  const result = await f.start();
  assert.equal(result.status, 'plan-approval', JSON.stringify(result));
  assert.equal((await f.decide('approve', '0'.repeat(64))).reason, 'stale-plan');
  assert.deepEqual(f.events, ['reproduce', 'investigator']);
  const reopened = await f.reopen();
  assert.equal(reopened.binding, result.binding);
  const saved = await f.decide('approve', result.binding);
  assert.equal(saved.verification?.status, 'approval', JSON.stringify(saved));
  assert.deepEqual(f.events, ['reproduce', 'investigator', 'coder', 'candidate', 'standards', 'spec']);
  assert.match(f.prompts[1] ?? '', /inclusive comparison/);
  assert.equal((await f.decide('approve', result.binding)).reason, 'stale-plan');
  assert.equal(f.events.length, 6);
  assert.deepEqual(f.state(), before);
});
for (const action of ['reject', 'clarify']) {
  test(action + ' does not trigger a new proposal or an edit', async t => {
    const f = await investigatorFixture();
    t.after(f.close);
    const before = f.state();
    const result = await f.start();
    assert.equal(result.status, 'plan-approval');
    const stopped = await f.decide(action, result.binding);
    assert.equal(stopped.reason, 'awaiting-direction');
    assert.equal((await f.decide('approve', result.binding)).reason, 'stale-plan');
    assert.deepEqual(f.events, ['reproduce', 'investigator']);
    assert.deepEqual(f.state(), before);
  });
}
const after = { ...assignment, id: 'follow-up', predecessors: [assignment.id] };
const invalid: Record<string, unknown> = {
  'duplicate ID': [assignment, assignment],
  'missing predecessor': [after],
  cycle: [{ ...assignment, predecessors: [after.id] }, after],
  'uncovered path': [{ ...assignment, paths: [] }],
  'uncovered check': [{ ...assignment, checks: [] }],
  'scope expansion': [{ ...assignment, paths: ['a.py'] }],
  'protected test': [{ ...assignment, paths: ['tests/test_main.py'] }],
  'malformed assignment': [{ ...assignment, objective: 0 }],
  'empty plan': [],
};
const cases: [string, unknown, string][] = [
  ['valid dependent graph', [assignment, after], 'parallel-unavailable'],
  ...Object.entries(invalid).map(([name, graph]): [string, unknown, string] => [name, graph, 'invalid-plan']),
];
for (const [name, executionPlan, reason] of cases) {
  test('Studio holds ' + name + ' before dispatch', async t => {
    const f = await investigatorFixture({ ...proposal, executionPlan });
    t.after(f.close);
    const before = f.state();
    const result = await f.start();
    assert.equal(result.status, 'held');
    assert.equal(result.reason, reason);
    assert.deepEqual(f.events, ['reproduce', 'investigator']);
    assert.deepEqual(f.state(), before);
  });
}
for (const [name, answer, reason] of [
  ['provider declined', null, 'investigator-unavailable'],
  ['incomplete response', {}, 'invalid-plan'],
  ['more evidence requested', { clarify: true }, 'insufficient-evidence'],
  ['invalid fix scope', { ...proposal, fixPlan: { ...proposal.fixPlan, scopedChanges: ['../main.py'] } }, 'invalid-plan'],
] as const) {
  test('Studio makes no edits when ' + name, async t => {
    const f = await investigatorFixture(answer);
    t.after(f.close);
    const before = f.state();
    const result = await f.start();
    assert.equal(result.status, 'held');
    assert.equal(result.reason, reason);
    assert.deepEqual(f.events, ['reproduce', 'investigator']);
    assert.deepEqual(f.state(), before);
  });
}
test('a passing baseline cannot authorize a provider request', async t => {
  const f = await investigatorFixture(proposal, false);
  t.after(f.close);
  const before = f.state();
  const result = await f.start();
  assert.equal(result.status, 'held');
  assert.equal(result.reason, 'prerequisite');
  assert.deepEqual(f.events, ['reproduce']);
  assert.deepEqual(f.state(), before);
});
