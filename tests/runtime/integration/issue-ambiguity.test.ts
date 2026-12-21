import assert from 'node:assert/strict';
import test from 'node:test';
import { answerFixture } from './issue-answer-fixture.ts';
test('withdrawn request stops before questions or repair', async t => {
  const f = await answerFixture();
  t.after(f.close);
  f.issue.body = 'Fix checkout applying SAVE10 twice.';
  f.comments.splice(0, 2, 'I withdraw this request. Please leave the code alone.');
  const { report } = (await (await f.post()).json()) as { report: { digest: string } };
  assert.match((await f.send('withdrawn', 'start', report.digest)).message, /withdrawn/i);
  assert.equal(f.stats.starts + f.stats.repair, 0);
});
import { ambiguityFixture } from './issue-ambiguity-fixture.ts';
test('checkout collects one partial answer and asks for missing behavior', async t => {
  const f = await ambiguityFixture();
  t.after(f.close);
  const r = await f.send('case');
  assert.equal(r.message, 'Partial findings', JSON.stringify(r));
  assert.match(r.details, /Inference/);
  assert.match(r.details, /Unknown/);
  assert.equal(r.sources.length, 3);
  assert.equal(f.stats.searches, 1);
  assert.equal(f.stats.starts, 1);
  assert.equal(f.stats.repair, 0);
});
test('stop after first empty, repeated or unavailable search without downstream work', async t => {
  for (const mode of ['empty', 'duplicate', 'lost']) {
    const f = await ambiguityFixture(mode);
    t.after(f.close);
    const r = await f.send('case');
    assert.equal(r.message, 'Assessment stopped');
    assert.match(r.details, /manual intake/);
    if (mode === 'duplicate') assert.match(r.details, /orders.py:9/);
    assert.match(r.details, /Unknown/);
    assert.equal(f.stats.searches, 1);
    assert.equal(f.stats.tasks.length, mode === 'duplicate' ? 2 : 1);
    assert.equal(f.stats.starts + f.stats.repair, 0);
  }
});
test('clarification resumes same assessment task once, ignoring foreign, stale and replayed answers', async t => {
  const f = await ambiguityFixture();
  t.after(f.close);
  const r = await f.send('case');
  const action = { kind: 'clarify', key: 'case', activityId: r.activityId, text: 'I saw 810 cents but expected 900.' };
  const body = { digest: f.digest, action };
  assert.equal((await f.post(body, 'foreign')).status, 401);
  const message = async (a: typeof action) => ((await (await f.post({ ...body, action: a })).json()) as { result: { message: string; activityId: string } }).result;
  assert.match((await message({ ...action, activityId: 'foreign' })).message, /Conflicting/);
  const [a, b] = await Promise.all([message(action), message(action)]);
  assert.deepEqual([a.message, b.message].sort(), ['Clarification received', 'Conflicting or stale request. Use manual intake.']);
  assert.match((await message(action)).message, /Conflicting/);
  assert.equal((await f.send('case')).activityId, r.activityId);
  assert.deepEqual(f.stats.tasks, [r.activityId, r.activityId, r.activityId]);
  assert.equal(f.stats.decisions, 1);
  assert.equal(f.stats.searches, 1);
  assert.equal(f.stats.starts, 1);
  assert.equal(f.stats.repair, 0);
  f.comments.push('Edited');
  assert.equal((await f.post(body)).status, 409);
});
test('lost partial answer keeps UC01 findings and stops pending reconciliation', async t => {
  const f = await ambiguityFixture();
  t.after(f.close);
  f.options.lostStart = true;
  const r = await f.send('case');
  assert.equal(r.message, 'Partial findings');
  assert.match(r.details, /Inference/);
  assert.match(r.details, /owner state/);
  assert.match((await f.send('different')).message, /Conflicting/);
  assert.equal(f.stats.starts, 1);
  assert.equal(f.stats.repair, 0);
});

test('quoted multiline checkout uses raw text before investigation', async t => {
  const f = await ambiguityFixture();
  t.after(f.close);
  f.issue.body = 'Checkout looks off.\nThe code is "SAVE10".';
  const { report } = (await (await f.post()).json()) as { report: { digest: string } };
  assert.equal((await f.send('quoted', 'start', report.digest)).message, 'Partial findings');
});
