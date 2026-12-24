import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { livePause } from './live-pause-fixture.ts';
interface Session {
  id: string;
  revision: number;
  state: string;
}
for (const mode of ['resume', 'expired', 'changed'])
  test('the assessed worker parks before ' + mode, async () => {
    const f = await livePause(mode === 'expired' ? 3000 : 20000);
    try {
      const headers = { 'x-operator-token': f.token, 'x-studio-thread': '1', 'x-studio-selection': '', 'content-type': 'application/json' };
      const post = (body: object, extra = {}) => fetch(f.ui.url + '/api/conversations/issues', { headers: { ...headers, ...extra }, method: 'POST', body: JSON.stringify(body) });
      const run = await post({ url: f.url, digest: f.digest, action: { kind: 'start', key: 'thread' } }, { 'x-studio-action': 'one' });
      assert.equal(run.status, 202);
      await f.started;
      const list = async (extra = {}) => ((await (await post({ recovery: 'list' }, extra)).json()) as { sessions: Session[] }).sessions;
      const [initial] = await list();
      assert.ok(initial);
      assert.equal(initial.state, 'running');
      assert.deepEqual(await list({ 'x-studio-caller': 'other' }), []);
      const control = (s: Session, recovery: string, extra = {}) => post({ id: s.id, revision: s.revision, recovery }, extra);
      assert.equal((await control(initial, 'pause')).status, 200);
      const [pending] = await list();
      assert.ok(pending);
      assert.equal(pending.state, 'pending');
      assert.equal((await control(pending, 'resume')).status, 409);
      f.release();
      let paused = pending;
      const until = Date.now() + 5000;
      while (paused.state === 'pending' && Date.now() < until) {
        await delay(20);
        const [current] = await list();
        assert.ok(current);
        paused = current;
      }
      assert.equal(paused.state, 'paused');
      assert.deepEqual(f.effects, ['classify', 'assess']);
      assert.equal((await control(pending, 'resume')).status, 409);
      assert.equal((await control(paused, 'resume', { 'x-studio-caller': 'other' })).status, 409);
      if (mode === 'changed') f.comments.push('Updated issue');
      if (mode !== 'expired') assert.equal((await control(paused, 'resume')).status, 200);

      const { activityId } = (await run.json()) as { activityId: string };
      const events = await (await fetch(f.ui.url + '/api/activity/' + activityId, { headers })).text();
      assert.equal((await control(paused, 'resume')).status, 409);
      if (mode !== 'resume') {
        assert.deepEqual(f.effects, ['classify', 'assess']);
        assert.ok(!(await list()).some(session => session.state === 'paused'));
        return;
      }
      assert.match(events, /approval_pending/);
      assert.deepEqual(f.effects, ['classify', 'assess', 'admit', 'start']);
    } finally {
      f.release();
      await f.close();
    }
  });
