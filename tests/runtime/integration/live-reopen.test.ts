import { test } from 'node:test';
import assert from 'node:assert/strict';
import { livePause } from './live-pause-fixture.ts';

test('reopen reads only the matching current repair receipt', async () => {
  const f = await livePause();
  const headers = { 'x-operator-token': f.token, 'x-studio-thread': '1', 'x-studio-selection': '', 'content-type': 'application/json' };
  const post = (body: object, extra = {}) => fetch(f.ui.url + '/api/conversations/issues', { headers: { ...headers, ...extra }, method: 'POST', body: JSON.stringify(body) });
  try {
    const run = await post({ url: f.url, digest: f.digest, action: { kind: 'start', key: 'thread' } }, { 'x-studio-action': 'one' });
    assert.equal(run.status, 202);
    await f.started;
    const { activityId } = (await run.json()) as { activityId: string };
    const body = { recovery: 'open', id: activityId, url: f.url };
    const read = { 'x-studio-read': '1' };
    assert.equal((await post(body)).status, 409);
    assert.equal((await post(body, { ...read, 'x-studio-caller': 'other' })).status, 409);
    assert.equal((await post(body, { ...read, 'x-studio-selection': 'other' })).status, 409);
    assert.equal((await post({ ...body, id: 'missing' }, read)).status, 409);
    const response = await post(body, read);
    assert.equal(response.status, 200);
    const view = (await response.json()) as { activityId: string; key: string };
    assert.equal(view.activityId, activityId);
    assert.equal(view.key, 'thread');
    const reply = f.options.reply;
    f.options.reply = () => {
      throw Error('unavailable');
    };
    const unavailable = await post(body, read);
    assert.equal(unavailable.status, 409);
    assert.deepEqual(await unavailable.json(), { status: 'blocked', recoveryError: 'read-unavailable' });
    f.options.reply = reply;
    assert.equal((await post(body, read)).status, 200);
    f.comments.push('changed');
    const changed = await post(body, read);
    assert.equal(changed.status, 409);
    assert.deepEqual(await changed.json(), { status: 'blocked', recoveryError: 'issue-changed' });
    assert.deepEqual(f.effects, ['classify', 'assess']);
  } finally {
    f.release();
    await f.close();
  }
});
