import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { journey } from './thread-journey-fixture.ts';

const start = { kind: 'start', key: 'thread' };
async function begin(t: TestContext, mode: string) {
  const f = await journey(mode);
  t.after(f.close);
  const headers = { 'x-operator-token': f.token, 'x-studio-thread': '1', 'content-type': 'application/json' };
  const post = (key: string, action: object, read = false) =>
    fetch(f.ui.url + '/api/conversations/issues', {
      headers: { ...headers, 'x-studio-action': key, ...(read ? { 'x-studio-read': '1' } : {}) },
      method: 'POST',
      body: JSON.stringify({ url: f.url, digest: f.digest, action }),
    });
  const first = await post('plan', start);
  assert.equal(first.status, 202);
  const { activityId } = (await first.json()) as { activityId: string };
  const replay = async () => (await fetch(f.ui.url + '/api/activity/' + activityId, { headers })).text();
  const events = await replay();
  const read = () => post('plan', start, true);
  return { post, read, events, replay, effects: f.effects };
}

test('a forged choice cannot displace or consume the original plan', async t => {
  const f = await begin(t, 'buffered');
  const plan = (await (await f.read()).json()) as { result: { actions: { action: { choice: string } }[] } };
  const approve = plan.result.actions.find(x => x.action.choice === 'approve')?.action;
  assert.ok(approve);
  const refused = await f.post('forged', { ...approve, token: 'forged' });
  const original = await f.read();
  assert.equal(original.status, 200);
  assert.deepEqual(await original.json(), plan);
  assert.equal(refused.status, 409);
  assert.deepEqual(f.effects, ['classify', 'assess', 'admit', 'start']);
  assert.equal((await f.post('real', approve)).status, 202);
});

test('a changed comment during admission blocks execution', async t => {
  const f = await begin(t, 'during-admission');
  assert.deepEqual(f.effects, ['classify', 'assess', 'admit']);
  assert.doesNotMatch(f.events, /approval_pending/);
  assert.equal((await f.read()).status, 409);
});

test('only the registered run publishes assignments in live and replayed history', async t => {
  const f = await begin(t, 'foreign-first');
  for (const history of [f.events, await f.replay()]) {
    assert.doesNotMatch(history, /foreign-/);
    assert.match(history, /Assigned to Investigator/);
    assert.match(history, /approval_pending/);
  }
});

for (const mode of ['incomplete', 'wrong-digest', 'missing-checks']) {
  test('withhold approval for ' + mode + ' presentation', async t => {
    const f = await begin(t, mode);
    const result = await (await f.read()).text();
    assert.doesNotMatch(result, /"choice":"approve"/);
    assert.match(result, /"uncertain":true/);
    assert.deepEqual(f.effects, ['classify', 'assess', 'admit', 'start']);
  });
}
