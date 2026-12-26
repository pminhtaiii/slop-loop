import assert from 'node:assert/strict';
import test from 'node:test';
import { projectFixture } from './project-library.fixture.ts';

test('the operator picks a Python checkout once and reopens it after restart, separately from its linked worktree', async t => {
  const f = await projectFixture();
  t.after(f.close);
  const original = f.state(),
    env = { ...process.env };
  const open = (body = {}) => f.request('conversations/projects', body);
  const list = async () => ((await (await f.request('conversations/targets')).json()) as { result: { name: string; selection: string }[] }).result;
  f.picks.push(undefined, f.base, f.root, f.root, f.linked);
  assert.equal((await open({ root: f.root })).status, 400);
  assert.equal((await open()).status, 200);
  assert.equal((await open()).status, 400);
  assert.deepEqual(await list(), []);
  for (let i = 0; i < 3; i++) assert.equal((await open()).status, 200);
  await f.restart();
  const rows = await list();
  assert.deepEqual(rows.map(r => r.name).sort(), ['Payments', 'Sandbox']);
  assert.doesNotMatch(JSON.stringify(rows), /studio-library-|EXCLUDED_CANARY/);
  assert.deepEqual(f.requests, []);
  assert.deepEqual(f.state(), original);
  assert.deepEqual({ ...process.env }, env);
});
test('only the selecting caller can dispatch and moved, replaced and expired checkouts cannot start a question', async t => {
  const f = await projectFixture();
  t.after(f.close);
  f.picks.push(f.root);
  const {
    result: { selection },
  } = (await (await f.request('conversations/projects', {})).json()) as { result: { selection: string } };
  const ask = (extra = {}, caller = 'caller') => f.request('conversations/questions', { selection, question: 'Which limit?', ...extra }, caller);
  for (const refused of [await ask({ root: f.root }), await ask({}, 'other'), await ask({ selection: selection + 'x' })]) assert.equal(refused.status, 400);
  f.picks.push(f.linked);
  const {
    result: { selection: other },
  } = (await (await f.request('conversations/projects', {})).json()) as { result: { selection: string } };
  const { renameSync, cpSync } = await import('node:fs');
  renameSync(f.root, f.root + '-moved');
  assert.equal((await ask()).status, 400);
  cpSync(f.root + '-moved', f.root, { recursive: true });
  assert.equal((await ask()).status, 400);
  f.expire();
  assert.equal((await ask({ selection: other })).status, 400);
  assert.equal((await ask()).status, 400);
  assert.deepEqual(f.requests, []);
});

test('questions use only admitted current files and refuse stale owner bindings without citing the old revision', async t => {
  const f = await projectFixture();
  t.after(f.close);
  f.picks.push(f.root);
  const {
    result: { selection },
  } = (await (await f.request('conversations/projects', {})).json()) as { result: { selection: string } };
  const ask = async (session?: string) => {
    const path = 'conversations/questions';
    const response = await (session ? f.request(path + '/' + session + '/tasks/task/turns', { question: 'And now?' }) : f.request(path, { selection, question: 'Which limit?' }));
    assert.equal(response.status, 202);
    const {
      result: { activityId, sessionId },
    } = (await response.json()) as { result: { activityId: string; sessionId: string } };
    const stream = await (await f.request('activity/' + activityId)).text();
    const snapshot = await (await f.request(path + '/' + sessionId)).text();
    assert.doesNotMatch(stream + snapshot + JSON.stringify(f.requests), /EXCLUDED_CANARY|studio-library-/);
    return { snapshot, stream, sessionId };
  };
  const first = await ask();
  assert.match(first.snapshot, /limit = 7/);
  f.save('limit = 11');
  const second = await ask(first.sessionId);
  assert.match(second.snapshot, /limit = 11/);
  assert.doesNotMatch(second.snapshot, /limit = 7/);
  f.save('limit = 13');
  f.control.stale = true;
  const before = f.requests.length;
  const stale = await ask(first.sessionId);
  assert.match(stale.stream, /failed/);
  assert.doesNotMatch(stale.snapshot, /limit =|payments.py/);
  assert.ok(f.requests.slice(before).every(r => !r.includes('/turns')));
  assert.equal(f.state().at(-1), false);
});
test('a configured project can answer even if the repair catalog is offline', async t => {
  const { startWorkspaceUiServer } = await import('../../../src/cli/workspace-ui.ts');
  const { token } = await import('./project-library.fixture.ts');
  const f = await projectFixture();
  t.after(f.close);
  const server = await startWorkspaceUiServer({
    port: 0,
    token,
    targetUrl: 'http://127.0.0.1:1',
    studio: {
      targets: {
        current: () => [{ name: 'Existing', language: 'python', revision: 'v1', root: f.root, questionId: 'configured', repair: { profileId: 'python', repositoryId: 'repo', checkSetId: 'unit' } }],
        fetchForRoot: () => async url => {
          if (String(url).endsWith('/catalog')) throw Error('offline');
          return Response.json({ ok: true, result: { repositoryIds: ['configured'] } });
        },
      },
    },
  });
  t.after(server.close);
  const result = await fetch(server.url + '/api/conversations/targets', { headers: { 'x-operator-token': token } });
  assert.match(await result.text(), /"questions":true,"repair":false/u);
});
