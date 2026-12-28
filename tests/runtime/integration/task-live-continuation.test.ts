import assert from 'node:assert/strict';
import test from 'node:test';
import { continuationFixture } from './task-live-continuation.fixture.ts';

test('one repair combines both reviewers and reopens idle on the saved correction', async t => {
  const f = await continuationFixture();
  t.after(f.close);
  const before = f.state();
  const initial = await f.run();
  assert.ok(initial.verification, JSON.stringify([initial, f.events]));
  const verification = initial.verification;
  assert.equal(verification.status, 'changes');
  const saved = await f.verify('repair', verification.binding);
  assert.equal(saved.status, 'corrected');
  assert.match(f.prompts[3] ?? '', /Lost API/);
  assert.match(f.prompts[3] ?? '', /Lost behavior/);
  await f.restart();
  const idle = await f.verify();
  assert.equal(idle.status, 'corrected');
  assert.deepEqual(idle.repair, { status: 'checks', used: 1, limit: 3, actions: 2, excluded: 0 });
  assert.deepEqual(f.events, ['reproduce', 'coder', 'candidate', 'standards', 'spec', 'coder']);
  assert.equal(idle.canRecheck, true);
  const checked = await f.verify('recheck', idle.binding);
  assert.equal(checked.status, 'approval', JSON.stringify([checked, f.events]));
  assert.deepEqual(f.events.slice(6), ['candidate', 'standards', 'spec']);
  for (const prompt of f.prompts.slice(4)) {
    const { role, files, session } = JSON.parse(prompt);
    const delta = files.find((file: { path: string }) => file.path === 'review/diff.patch').text;
    assert.match(delta, /-fixed\n\+corrected/);
    assert.doesNotMatch(delta, /broken/);
    assert.match(session.fullDiff, /-broken\n\+corrected/);
    assert.match(session.history[0].diff, /-broken\n\+fixed/);
    assert.match(prompt, role === 'spec' ? /Lost behavior/ : /Lost API/);
    assert.doesNotMatch(prompt, role === 'spec' ? /Lost API/ : /Lost behavior/);
  }
  assert.deepEqual(f.state(), before);
});

test('missing private history prevents a new coder turn after restart', async t => {
  const f = await continuationFixture();
  t.after(f.close);
  const { verification } = await f.run();
  assert.equal(verification?.status, 'changes');
  f.loseHistory();
  await f.restart();
  const result = await f.verify('repair', verification.binding);
  assert.equal(result.status, 'changes');
  assert.deepEqual(result.repair, { used: 0, limit: 3, actions: 2, excluded: 0, status: 'permission' });
  assert.deepEqual(f.events, ['reproduce', 'coder', 'candidate', 'standards', 'spec']);
});

test('reopening an unfinished review preserves the first result and never exceeds a tighter call ceiling', async t => {
  const f = await continuationFixture('limited');
  t.after(f.close);
  assert.equal((await f.run()).status, 'held');
  await f.restart();
  const paused = await f.verify();
  assert.equal(paused.status, 'review-paused');
  assert.deepEqual(paused.completed, ['standards']);
  assert.equal((await f.verify('resume-review', 'stale')).status, 'held');
  assert.equal((await f.verify('resume-review', paused.binding)).status, 'held');
  assert.deepEqual(f.events, ['reproduce', 'coder', 'candidate', 'standards']);
});

test('an uncertain correction consumes its round and cannot dispatch again on restart', async t => {
  const f = await continuationFixture('uncertain');
  t.after(f.close);
  const { verification } = await f.run();
  assert.equal(verification?.status, 'changes');
  assert.equal((await f.verify('repair', verification.binding)).status, 'held');
  await f.restart();
  const idle = await f.verify();
  assert.deepEqual(idle.repair, { used: 1, limit: 3, actions: 2, excluded: 0, status: 'uncertain' });
  assert.deepEqual((await f.verify('repair', idle.binding)).repair, idle.repair);
  assert.deepEqual(f.events, ['reproduce', 'coder', 'candidate', 'standards', 'spec', 'coder']);
});

for (const limit of [1, 3]) {
  test('keep undisposed blockers across ' + limit + ' shared rounds and stop', async t => {
    const f = await continuationFixture(limit === 3 ? 'cycles' : 'lower');
    t.after(f.close);
    const { verification } = await f.run();
    assert.equal(verification?.status, 'changes');
    let current: Record<string, unknown> = verification;
    for (let i = 1; i <= limit; i++) {
      const saved = await f.verify('repair', current.binding);
      assert.equal(saved.status, 'corrected');
      current = await f.verify('recheck', saved.binding);
      assert.equal(current.status, 'changes');
      assert.match(JSON.stringify(current.assessment), /Lost API/);
      assert.match(JSON.stringify(current.assessment), /Lost behavior/);
      for (const prompt of f.prompts.slice(-2)) assert.equal(JSON.parse(prompt).session.history.length, i);
    }
    assert.deepEqual(current.repair, { used: limit, limit, actions: 2, excluded: 0, status: 'exhausted' });
    await f.restart();
    assert.deepEqual((await f.verify('repair', current.binding)).repair, current.repair);
    assert.equal(f.prompts.length, 3 * (limit + 1));
  });
}

test('a changed grant or lost history cannot dispatch a corrected recheck', async t => {
  const f = await continuationFixture();
  t.after(f.close);
  const { verification } = await f.run();
  assert.equal(verification?.status, 'changes');
  const saved = await f.verify('repair', verification.binding);
  assert.equal(saved.status, 'corrected');
  await f.restart();
  f.changeGrant(true);
  assert.equal((await f.verify('recheck', saved.binding)).status, 'held');
  assert.deepEqual(f.events, ['reproduce', 'coder', 'candidate', 'standards', 'spec', 'coder']);
  f.changeGrant(false);
  f.loseHistory();
  assert.equal((await f.verify('recheck', saved.binding)).status, 'held');
  assert.deepEqual(f.events, ['reproduce', 'coder', 'candidate', 'standards', 'spec', 'coder']);
});
