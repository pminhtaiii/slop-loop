import assert from 'node:assert/strict';
import test from 'node:test';
import { handoffFixture } from './task-pr-handoff.fixture.ts';
test('one verified draft becomes ready only with fresh proof and no developer hold', async t => {
  const f = await handoffFixture();
  t.after(f.close);
  const { state } = f;
  const read = await f.publish();
  assert.equal((await read()).status, 'unknown-ci');
  const before = f.charged();
  const run = { name: 'build', id: 1, app: { id: 2 }, head_sha: state.sha, status: 'completed', conclusion: 'success' };
  for (const conclusion of [null, 'failure', 'action_required']) {
    state.checks = [{ ...run, status: conclusion ? 'completed' : 'in_progress', conclusion }];
    await f.advance();
    assert.equal(state.ready, 0);
  }
  state.checks = [run];
  for (const mergeable of [null, false]) {
    state.mergeable = mergeable;
    await f.advance();
    assert.equal(state.ready, 0);
  }
  state.mergeable = true;
  state.onProof = () => {
    state.comments = ['Late request'];
    delete state.onProof;
  };
  await f.advance();
  assert.equal(state.ready, 0);
  assert.equal((await read()).investigation, 'uncertain');
  state.comments = [];
  state.stale = true;
  await f.advance();
  assert.equal(state.ready, 0);
  state.stale = false;
  state.approved = false;
  await f.advance();
  assert.equal(state.ready, 0);
  state.approved = true;
  await f.advance();
  const result = await read();
  assert.equal(state.ready, 1);
  assert.equal(result.status, 'handoff');
  assert.equal(result.promotion, 'confirmed');
  assert.equal(result.rounds, 0);
  assert.equal(f.scheduled(), false);
  assert.equal(f.charged(), before);
  assert.equal(state.writes, 2);
  assert.equal(f.bare('rev-parse', 'refs/heads/' + state.head), state.sha);
});

test('owner declaration is rechecked before handoff and a lost response reconciles exactly once', async t => {
  const f = await handoffFixture();
  t.after(f.close);
  const { state, baseTip } = f;
  const read = await f.publish();
  assert.equal((await read()).status, 'unknown-ci');
  const declaration = { owner: 'ada', version: 3, repositoryId: 42, base: 'main', baseTip, noCI: true };
  state.policy = { ...declaration, baseTip: '3'.repeat(40) };
  await f.advance();
  state.policy = declaration;
  state.workflows = [42];
  await f.advance();
  state.workflows = [];
  state.denied = true;
  await f.advance();
  state.denied = false;
  state.onProof = () => {
    state.policy = undefined;
    delete state.onProof;
  };
  await f.advance();
  assert.equal(state.ready, 0);
  state.policy = declaration;
  state.losesAck = true;
  await f.advance();
  const ready = await read();
  assert.equal(ready.status, 'handoff');
  assert.equal(ready.promotion, 'confirmed');
  assert.equal(ready.localOnly, true);
  assert.equal(ready.source, 'ada');
  assert.equal(ready.version, 3);
  assert.equal(ready.head, state.sha);
  const count = state.reads.length;
  await f.restart();
  const restored = await read();
  assert.equal(restored.promotion, 'confirmed');
  assert.equal(f.scheduled(), false);
  assert.equal(state.reads.length, count);
  state.comments = ['New review request'];
  const follow = await read(restored.binding);
  assert.equal(follow.investigation, 'uncertain');
  assert.equal(follow.rounds, 0);
  assert.equal(follow.followUp, true);
  assert.equal(follow.promotion, undefined);
  assert.equal(state.ready, 1);
  state.comments = [];
  await f.advance();
  assert.equal((await read()).status, 'handoff');
  assert.equal(f.scheduled(), false);
  assert.equal(state.ready, 1);
  assert.equal(state.draft, false);
});

test('monitor-only reports eligibility and external promotion stops without certification', async t => {
  const f = await handoffFixture(true);
  t.after(f.close);
  const { state, baseTip } = f;
  state.policy = { owner: 'ada', version: 1, repositoryId: 42, base: 'main', baseTip, noCI: true };
  const read = await f.publish();
  assert.equal((await read()).eligible, true);
  assert.equal(state.ready, 0);
  state.draft = false;
  await f.advance();
  const external = await read();
  assert.equal(external.status, 'handoff');
  assert.equal(external.promotion, 'external');
  assert.equal(external.eligible, undefined);
  assert.equal(f.scheduled(), false);
  assert.equal(state.ready, 0);
});

for (const race of ['moved', 'unattributed']) {
  test('one unconfirmed ready transition after ' + race + ' outcome holds without replay', async t => {
    const f = await handoffFixture();
    t.after(f.close);
    const { state, baseTip } = f;
    state.policy = { owner: 'ada', version: 1, repositoryId: 42, base: 'main', baseTip, noCI: true };
    state.onReady = () => {
      if (race === 'moved') state.sha = baseTip;
      else state.confirmed = false;
    };
    const read = await f.publish();
    const result = await read();
    assert.equal(result.status, 'ambiguous');
    assert.equal(result.promotion, 'ambiguous');
    assert.equal(result.head, state.sha);
    assert.equal(result.draft, false);
    assert.equal(f.scheduled(), false);
    await f.restart();
    assert.equal((await read()).promotion, 'ambiguous');
    assert.equal(state.ready, 1);
  });
}
