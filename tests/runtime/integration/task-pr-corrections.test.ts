import assert from 'node:assert/strict';
import test from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import { repairFixture } from './task-pr-repair.fixture.ts';
import { feedbackFixture } from './task-pr-feedback.fixture.ts';

test('a draft already passing the original target receives fresh candidate checks and both reviews', async t => {
  const f = await repairFixture();
  t.after(f.close);
  const act = await f.publish();
  const previous = f.reviews.length;
  assert.equal(f.bare('show', f.state.sha + ':main.py'), 'fixed');
  const preview = await act('repair-preview', (await act('watch')).binding);
  const checked = await act('repair-approve', preview.binding);
  assert.ok(isObj(checked.repair) && checked.repair.stage === 'commit');
  assert.ok(isObj(checked.repair.proof) && checked.repair.proof.passed === 1);
  assert.deepEqual(
    f.reviews.slice(previous).map(review => review.role),
    ['standards', 'spec'],
  );
  assert.equal(f.state.writes, 2);
});

async function corrected(f: Awaited<ReturnType<typeof feedbackFixture>>) {
  const act = await f.publish();
  let result = await act('watch');
  for (const intent of ['repair-preview', 'repair-approve', 'repair-commit', 'repair-push']) result = await act(intent, result.binding);
  assert.equal(result.operation, 'confirmed');
  f.state.green = true;
  return act;
}

test('manual resolution settles only the unchanged corrected thread without granting writes', async t => {
  const f = await feedbackFixture();
  t.after(f.close);
  f.state.authorized = false;
  const act = await corrected(f);
  f.state.resolved = true;
  await f.advance();
  assert.equal((await act('watch')).conversationStatus, 'settled');
  f.state.joined = true;
  await f.advance();
  assert.equal((await act('watch')).conversationStatus, 'held');
  assert.deepEqual(f.state.actions, []);
});

for (const activity of ['new comment', 'edited reply']) {
  test(activity + ' during resolution requires manual reconciliation without replay', async t => {
    const f = await feedbackFixture();
    t.after(f.close);
    const act = await corrected(f);
    await f.advance();
    f.state.onResolve = () => {
      if (activity === 'new comment') f.state.joined = true;
      else {
        const reply = f.state.replies[0];
        assert.ok(isObj(reply));
        reply.updatedAt = '2026-12-02T12:00:00Z';
      }
    };
    await f.advance();
    assert.equal(f.state.resolved, true);
    assert.equal((await act('watch')).status, 'ambiguous');
    await f.restart();
    const after = await act('watch');
    assert.equal(after.conversationStatus, 'ambiguous');
    await act('watch-resume', after.binding);
    assert.deepEqual(
      f.state.actions.map(action => action.kind),
      ['reply', 'resolve'],
    );
  });
}

for (const change of ['retarget', 'conflict']) {
  test(change + ' after recording intent stops an unsent push and permits fresh observation', async t => {
    const f = await repairFixture();
    t.after(f.close);
    const act = await f.publish();
    const original = f.state.sha;
    let current = await act('watch');
    for (const intent of ['repair-preview', 'repair-approve', 'repair-commit']) current = await act(intent, current.binding);
    assert.ok(isObj(current.repair) && current.repair.stage === 'push');
    const file = readdirSync(f.directory).find(name => /^pr-[a-f0-9]{64}\.json$/.test(name));
    assert.ok(file);
    const journal = () => {
      const record: unknown = JSON.parse(readFileSync(join(f.directory, file), 'utf8'));
      assert.ok(isObj(record));
      return record;
    };
    let interrupted = false;
    f.state.onPull = () => {
      const { operation } = journal();
      if (isObj(operation) && operation.status === 'pending') {
        interrupted = true;
        if (change === 'retarget') f.state.base = 'release';
        else f.state.conflict = true;
      }
    };
    const result = await act('repair-push', current.binding);
    assert.ok(interrupted);
    assert.equal(f.state.writes, 2);
    assert.equal(f.bare('rev-parse', 'refs/heads/' + f.state.head), original);
    assert.equal(result.status, 'stopped');
    assert.equal(journal().operation, undefined);
    assert.equal(journal().successor, undefined);
    f.state.base = 'main';
    f.state.conflict = false;
    await f.restart();
    const stopped = await act('watch');
    assert.equal(stopped.status, 'stopped');
    const resumed = await act('watch-resume', stopped.binding);
    assert.equal(resumed.head, original);
    assert.equal(f.state.writes, 2);
  });
}
