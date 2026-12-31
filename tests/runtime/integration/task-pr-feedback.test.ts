import assert from 'node:assert/strict';
import test from 'node:test';
import { feedbackFixture } from './task-pr-feedback.fixture.ts';
async function correct(f: Awaited<ReturnType<typeof feedbackFixture>>) {
  const act = await f.publish();
  let result = await act('watch');
  for (const intent of ['repair-preview', 'repair-approve', 'repair-commit', 'repair-push']) result = await act(intent, result.binding);
  assert.equal(result.operation, 'confirmed');
  assert.equal(result.status, 'pending');
  assert.equal(f.state.actions.length, 0);
  f.state.green = true;
  return act;
}
test('authorized reply includes the verified successor and resumes before resolving only that thread', async t => {
  const f = await feedbackFixture();
  t.after(f.close);
  const act = await correct(f);
  const { actions, sha } = f.state;
  const cost = f.charged();
  await f.advance();
  assert.deepEqual(
    actions.map(a => a.kind),
    ['reply'],
  );
  assert.equal(actions[0]?.thread, 'thread1');
  assert.ok(actions[0]?.body?.includes('https://github.com/team/demo/commit/' + sha));
  assert.match(actions[0]?.body ?? '', /main\.py.*checks passed/s);
  await f.restart();
  const initial = await act('watch');
  assert.equal(initial.readOnly, true, JSON.stringify(initial));
  await f.advance();
  assert.equal(actions.length, 1);
  await act('watch-resume', (await act('watch')).binding);
  await f.advance();
  await f.advance();
  assert.deepEqual(
    actions.map(a => a.kind),
    ['reply', 'resolve'],
  );
  assert.equal(actions[1]?.thread, 'thread1');
  assert.equal(f.charged(), cost);
  assert.equal(f.bare('rev-parse', 'refs/heads/' + f.state.head), sha);
  assert.equal(f.state.writes, 3);
});

test('a confirmed general response settles only the current finding and keeps new feedback visible', async t => {
  const f = await feedbackFixture();
  t.after(f.close);
  f.state.general = true;
  const act = await correct(f);
  f.state.extra = true;
  f.state.mode = 'lost';
  await f.advance();
  await f.advance();
  const result = await act('watch');
  assert.equal(f.state.actions.length, 1);
  assert.equal(f.state.actions[0]?.thread, undefined);
  assert.equal(result.conversationStatus, 'settled');
  assert.match(JSON.stringify(result.findings), /Follow-up question/);
  assert.doesNotMatch(JSON.stringify(result.proposal ?? {}), /review1/);
  f.state.comment = 'Amended request';
  await f.advance();
  const updated = await act('watch');
  assert.equal(updated.conversationStatus, 'held');
  assert.match(JSON.stringify(updated.proposal), /review1/);
  assert.equal(f.state.actions.length, 1);
});

for (const mode of ['failed-resolution', 'denied', 'drift', 'ambiguous'] as const) {
  test(mode + ' records the partial outcome and cannot dispatch the same intent again', async t => {
    const f = await feedbackFixture();
    t.after(f.close);
    const act = await correct(f);
    f.state.mode = mode;
    await f.advance();
    const partial = mode === 'failed-resolution';
    if (partial) await f.advance();
    const result = await act('watch');
    assert.equal(result.status, 'ambiguous');
    const expected = partial ? ['reply', 'resolve'] : ['reply'];
    assert.deepEqual(
      f.state.actions.map(a => a.kind),
      expected,
    );
    assert.deepEqual(
      result.conversations,
      partial
        ? [
            { kind: 'reply', finding: 'review1', status: 'confirmed' },
            { kind: 'resolve', finding: 'review1', status: 'ambiguous' },
          ]
        : [{ kind: 'reply', finding: 'review1', status: 'ambiguous' }],
    );
    await f.restart();
    const restarted = await act('watch');
    assert.equal(restarted.status, 'ambiguous');
    await act('watch-resume', restarted.binding);
    assert.deepEqual(
      f.state.actions.map(a => a.kind),
      expected,
    );
  });
}
for (const change of ['joined', 'outdated', 'comment', 'monitor'] as const) {
  test(change + ' withdraws the approval even after the original state returns', async t => {
    const f = await feedbackFixture();
    t.after(f.close);
    const act = await correct(f);
    if (change === 'comment') f.state.comment = 'Edited';
    else f.state[change] = true;
    await f.advance();
    if (change === 'joined') assert.match(JSON.stringify((await act('watch')).findings), /New request/);
    assert.deepEqual(f.state.actions, []);
    if (change === 'comment') f.state.comment = 'Correct fallback';
    else f.state[change] = false;
    await f.advance();
    assert.deepEqual(f.state.actions, []);
  });
}
test('a correction without reply permission stays visible for manual follow-up', async t => {
  const f = await feedbackFixture();
  t.after(f.close);
  f.state.authorized = false;
  const act = await correct(f);
  await f.advance();
  const visible = await act('watch');
  assert.equal(visible.conversationStatus, 'held');
  assert.deepEqual(f.state.actions, []);
});

test('a dispute on the new revision needs a developer decision even after a correction', async t => {
  const f = await feedbackFixture();
  t.after(f.close);
  const act = await correct(f);
  f.state.disputed = true;
  await f.advance();
  const result = await act('watch');
  assert.match(JSON.stringify(result.findings), /disputed/);
  assert.equal(result.conversationStatus, 'held');
  assert.equal(f.state.actions.length, 0);
});
