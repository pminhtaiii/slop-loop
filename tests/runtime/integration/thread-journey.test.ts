import { test } from 'node:test';
import assert from 'node:assert/strict';
import { threadRepair } from './thread-issue-fixture.ts';
test('issue thread reserves an authenticated action stream before repair', async () => {
  const f = await threadRepair();
  try {
    const headers = { 'x-operator-token': f.token, 'x-studio-thread': '1', 'content-type': 'application/json', 'x-studio-action': 'one' };
    const start = () => fetch(f.ui.url + '/api/conversations/issues', { headers, method: 'POST', body: JSON.stringify({ url: f.url, digest: f.digest, action: { kind: 'start', key: 'thread' } }) });
    const badRead = await fetch(f.ui.url + '/api/conversations/issues', {
      headers: { 'x-operator-token': f.token, 'content-type': 'application/json', 'x-studio-read': '1' },
      method: 'POST',
      body: JSON.stringify({ url: f.url, digest: f.digest, action: { kind: 'start', key: 'thread' } }),
    });
    assert.equal(badRead.status, 400);
    assert.deepEqual(f.effects, []);
    const response = await start();
    assert.equal(response.status, 202);
    const { activityId } = (await response.json()) as { activityId: string };
    assert.ok(activityId);
    const stream = f.ui.url + '/api/activity/' + activityId;
    assert.ok(!(await fetch(stream)).ok);
    assert.match(await (await fetch(stream, { headers })).text(), /issue-triage.*\n[\s\S]*approval_pending/);
    assert.equal(((await (await start()).json()) as { activityId: string }).activityId, activityId);
    assert.deepEqual(f.effects, ['classify', 'assess', 'admit', 'start']);
  } finally {
    await f.close();
  }
});

import { journey } from './thread-journey-fixture.ts';
test('each action publishes one stream and only the latest receipt can authorize the next action', async () => {
  const f = await journey('live');
  try {
    const headers = { 'x-operator-token': f.token, 'x-studio-thread': '1', 'content-type': 'application/json' };
    const post = (key: string, action: object, read = false) =>
      fetch(f.ui.url + '/api/conversations/issues', {
        headers: { ...headers, 'x-studio-action': key, ...(read ? { 'x-studio-read': '1' } : {}) },
        method: 'POST',
        body: JSON.stringify({ url: f.url, digest: f.digest, action }),
      });
    const start = { kind: 'start', key: 'thread' };
    const ids = new Set<string>();
    async function perform(key: string, action: object) {
      const response = await post(key, action);
      assert.equal(response.status, 202);
      const { activityId } = (await response.json()) as { activityId: string };
      assert.ok(activityId && !ids.has(activityId));
      ids.add(activityId);
      const stream = await fetch(f.ui.url + '/api/activity/' + activityId, { headers });
      assert.ok(stream.body);
      const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
      let events = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        events += value;
        if (events.includes('Assigned to Investigator')) {
          f.release.resolve(undefined);
          f.finish.resolve(undefined);
        }
      }
      assert.match(events, /"experimentId":"experiment","taskId":"task","runId":"run"/);
      if (key === 'resume') assert.match(events, /Handed off to Reviewer/);
      const state = await post(key, action, true);
      assert.equal(state.status, 200);
      const receipt = (await state.json()) as { activityId: string; result: { actions?: { action: { choice: string } }[]; outcome?: string } };
      assert.equal(receipt.activityId, activityId);
      return receipt.result;
    }
    const plan = await perform('start', start);
    const approve = plan.actions?.find(x => x.action.choice === 'approve')?.action;
    assert.ok(approve);
    assert.equal((await post('start', { ...start, key: 'foreign' }, true)).status, 409);
    const approved = await perform('decision', approve);
    assert.equal((await post('start', start, true)).status, 409);
    const resume = approved.actions?.find(x => x.action.choice === 'resume')?.action;
    assert.ok(resume);
    assert.equal((await perform('resume', resume)).outcome, 'delivered');
    assert.equal(f.decisions[0]?.['expectedVersion'], 1);
    assert.equal(f.decisions[1]?.['decisionRef'], 'event-1');
    assert.equal(f.decisions[1]?.['expectedTaskVersion'], 2);
    assert.equal(ids.size, 3);
    assert.deepEqual(f.effects, ['classify', 'assess', 'admit', 'start', 'decision', 'resume']);
  } finally {
    await f.close();
  }
});
