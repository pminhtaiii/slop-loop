import assert from 'node:assert/strict';
import test from 'node:test';
import { repairFixture } from './task-pr-repair.fixture.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';

test('a changed request invalidates approval before a round or a remote effect', async t => {
  const f = await repairFixture();
  t.after(f.close);
  const act = await f.publish();
  const watch = await act('watch');
  assert.ok(isObj(watch.proposal));
  const approval = await act('repair-preview', watch.binding);
  assert.equal(approval.status, 'approval');
  assert.ok(isObj(approval.repair));
  assert.deepEqual(approval.repair.files, ['main.py']);
  assert.equal(approval.repair.account, 'ada');
  assert.equal(approval.repair.head, f.state.sha);
  f.state.comment = 'A changed request';
  const stale = await act('repair-approve', approval.binding);
  assert.equal(stale.rounds, 0);
  const resumed = await act('watch-resume', stale.binding);
  const second = await act('repair-preview', resumed.binding);
  assert.equal(second.status, 'approval');
  const ref = 'refs/heads/' + f.state.head;
  f.bare('update-ref', ref, f.baseTip, f.state.sha);
  f.state.sha = f.baseTip;
  const drift = await act('repair-approve', second.binding);
  assert.equal(drift.status, 'stopped');
  assert.equal(drift.rounds, 0);
  assert.equal(f.bare('rev-parse', ref), f.baseTip);
  assert.equal(f.state.attempts, 0);
  assert.equal(f.state.writes, 2);
});

test('exact commit and existing branch approvals verify one successor and recover a lost acknowledgement', async t => {
  const f = await repairFixture();
  t.after(f.close);
  const act = await f.publish();
  const first = await act('watch');
  const old = f.state.sha,
    head = f.git('rev-parse', 'HEAD'),
    bytes = f.git('status', '--porcelain'),
    reviews = f.reviews.length;
  const approval = await act('repair-preview', first.binding);
  const result = await act('repair-approve', approval.binding);
  assert.equal(result.rounds, 1, JSON.stringify(result));
  assert.ok(isObj(result.repair));
  assert.equal(result.repair.stage, 'commit');
  assert.match(String(result.repair.diff), /corrected/);
  assert.deepEqual(
    f.reviews.slice(reviews).map(r => r.role),
    ['standards', 'spec'],
  );
  assert.equal(f.state.writes, 2);
  const pushed = await act('repair-commit', result.binding);
  assert.ok(isObj(pushed.repair));
  assert.equal(pushed.repair.stage, 'push');
  assert.equal(f.state.sha, old);
  f.state.lost = true;
  const after = await act('repair-push', pushed.binding);
  assert.equal(after.operation, 'confirmed', JSON.stringify(after));
  assert.equal(after.head, pushed.repair.commit);
  assert.equal(f.state.writes, 3);
  assert.equal(f.bare('show', '-s', '--format=%P', f.state.sha), old);
  assert.equal(f.bare('show', f.state.sha + ':main.py'), 'corrected');
  assert.equal(f.git('rev-parse', 'HEAD'), head);
  assert.equal(f.git('status', '--porcelain'), bytes);
  await f.restart();
  assert.equal((await act('watch')).rounds, 1);
  await act('repair-push', pushed.binding);
  assert.equal(f.state.writes, 3);
});

test('decline, hold, protected head, conflicts and a three-round limit survive concurrent approvals and restart', async t => {
  const f = await repairFixture();
  t.after(f.close);
  const act = await f.publish();
  let current = await act('watch');
  const preview = () => act('repair-preview', current.binding);
  const resume = async () => {
    current = await act('watch-resume', (await act('watch')).binding);
  };
  const denied = await act('repair-decline', (await preview()).binding);
  assert.equal(denied.status, 'rejected');
  assert.equal(f.state.attempts, 0);
  await resume();
  for (const key of ['protected', 'conflict', 'monitor'] as const) {
    f.state[key] = true;
    assert.equal((await preview()).status, 'stopped');
    f.state[key] = false;
    await resume();
  }
  const held = await preview();
  f.state.hold = 'approval';
  await act('repair-approve', held.binding);
  assert.equal(f.state.attempts, 0);
  f.state.hold = undefined;
  await resume();
  for (const [i, reason] of ['workflow', 'body', ''].entries()) {
    const approval = await preview();
    f.state.deviation = reason;
    f.state.fail = !reason;
    const apply = () => act('repair-approve', approval.binding);
    const outcomes = await Promise.all([apply(), apply()]);
    assert.ok(
      outcomes.some(v => v.status === 'stopped'),
      JSON.stringify(outcomes),
    );
    assert.equal(f.state.attempts, i + 1);
    if (i === 1) await f.restart();
    await resume();
    assert.equal(current.rounds, i + 1);
  }
  assert.equal(current.canRepair, false);
  assert.ok(Array.isArray(current.history));
  assert.equal(current.history.filter(r => isObj(r) && String(r.event).startsWith('reserved repair')).length, 3);
  assert.notEqual((await preview()).status, 'approval');
  assert.equal(f.state.attempts, 3);
  assert.equal(f.state.writes, 2);
});

/** Test-only authority simulates one supervised choice while production always requires exact approvals. */
test('controlled combined policy rejects changed message or destination and publishes only its approved correction', async t => {
  const f = await repairFixture();
  t.after(f.close);
  const act = await f.publish();
  const original = f.git('rev-parse', 'HEAD');
  const parent = f.state.sha;
  async function simulate() {
    const proposal = await act('repair-preview', (await act('watch')).binding);
    const scope = proposal.repair;
    assert.ok(isObj(scope));
    let current = await act('repair-approve', proposal.binding);
    for (const stage of ['commit', 'push']) {
      const candidate = current.repair;
      if (!isObj(candidate)) return current;
      assert.equal(candidate.stage, stage);
      for (const key of ['account', 'repository', 'remote', 'branch', 'base', 'head', 'baseTip', 'files', 'message', 'groups', 'correction', 'token', 'evidence'])
        assert.deepEqual(candidate[key], scope[key]);
      assert.match(String(candidate.diff), /\+corrected/);
      current = await act('repair-' + stage, current.binding);
    }
    return current;
  }
  for (const key of ['message', 'repository']) {
    f.state.deviation = key;
    const stale = await simulate();
    assert.equal(stale.status, 'stopped');
    assert.equal(f.state.writes, 2);
    await act('watch-resume', stale.binding);
  }
  f.state.deviation = '';
  const result = await simulate();
  assert.equal(result.operation, 'confirmed');
  assert.equal(result.rounds, 3);
  assert.equal(f.bare('show', '-s', '--format=%P', f.state.sha), parent);
  assert.equal(f.git('rev-parse', 'HEAD'), original);
  await f.restart();
  assert.equal((await act('watch')).rounds, 3);
  assert.equal(f.state.writes, 3);
});
