import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';

const headers = { 'x-operator-token': 'controlled-token', 'content-type': 'application/json' };
const inspect = { workflow: 'UC-04', taskId: 'task-a', action: 'inspect' };
test('Studio detaches and replays completion without repeating the task operation', async t => {
  const gate = Promise.withResolvers<undefined>();
  let calls = 0;
  const server = await startWorkspaceUiServer({
    port: 0,
    token: headers['x-operator-token'],
    standalone: true,
    studio: {
      recovery: async input => {
        calls++;
        await gate.promise;
        return { summary: 'Paused', details: [input.taskId], actions: ['resume'], version: '1' };
      },
    },
  });
  t.after(() => server.close());
  const start = await fetch(new URL('/api/studio', server.url), { method: 'POST', headers, body: JSON.stringify(inspect) });
  assert.equal(start.status, 202);
  const { activityId } = (await start.json()) as { activityId: string };
  const url = new URL('/api/activity/' + activityId, server.url);
  for (const bad of [{}, { ...headers, origin: 'https://example.org' }]) assert.ok((await fetch(url, { headers: bad })).status >= 400);
  const response = await fetch(url, { headers });
  assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
  assert.ok(response.body);
  const reader = response.body.getReader();
  let text = '';
  while (!text.includes('progress')) text += new TextDecoder().decode((await reader.read()).value);
  assert.match(text, /id: 1/);
  assert.ok(!text.includes('task-a'));
  await reader.cancel();
  gate.resolve(undefined);
  const replay = await fetch(url, { headers: { ...headers, 'Last-Event-ID': '2' } });
  const last = await replay.text();
  assert.match(last, /id: 3/);
  assert.doesNotMatch(last, /id: [12]/);
  assert.equal((await fetch(url, { headers: { ...headers, 'Last-Event-ID': '4' } })).status, 400);
  assert.equal(((await (await fetch(url + '/result', { headers })).json()) as { summary: string; failed?: boolean }).summary, 'Paused');
  assert.equal(calls, 2, 'one admitted inspection and one authorized result read');
});
test('the opt-in conversation keeps credentials out of the document and reports the absent host', async t => {
  const server = await startWorkspaceUiServer({ port: 0, token: headers['x-operator-token'], standalone: true });
  t.after(() => server.close());
  const doc = await fetch(new URL('/conversation', server.url));
  assert.equal(doc.status, 200);
  const html = await doc.text();
  assert.match(html, /Verified review/);
  assert.ok(!html.includes(headers['x-operator-token']));
  const start = await fetch(new URL('/api/studio', server.url), { method: 'POST', headers, body: JSON.stringify({ workflow: 'UC-06', taskId: 'task-a', version: 'v1', action: 'review' }) });
  const { activityId } = (await start.json()) as { activityId: string };
  const url = new URL('/api/activity/' + activityId, server.url);
  assert.match(await (await fetch(url, { headers })).text(), /failed/);
  assert.equal(((await (await fetch(url + '/result', { headers })).json()) as { summary: string; failed?: boolean }).summary, 'Review unavailable');
});
test('review result rechecks current authority after replay and withholds revoked evidence', async t => {
  const held = Promise.withResolvers<undefined>();
  let verified = true,
    access = true,
    version = 'v1';
  const server = await startWorkspaceUiServer({
    port: 0,
    standalone: true,
    token: headers['x-operator-token'],
    studio: {
      reviewHost: {
        async current(taskId) {
          await held.promise;
          if (taskId !== 'task-a') return null;
          return { taskId, version, verified, authorizedRefs: access ? ['evidence-9'] : [], review: { taskId, version, status: 'accepted', findings: [], evidenceRefs: ['evidence-9'] } };
        },
      },
    },
  });
  t.after(() => server.close());
  const operation = async (taskId: string) => {
    const start = await fetch(new URL('/api/studio', server.url), { method: 'POST', headers, body: JSON.stringify({ workflow: 'UC-06', taskId, version: 'v1', action: 'review' }) });
    const { activityId } = (await start.json()) as { activityId: string };
    const url = new URL('/api/activity/' + activityId, server.url);
    const stream = await fetch(url, { headers });
    assert.ok(stream.body);
    const reader = stream.body.getReader();
    let first = '';
    while (!first.includes('progress')) {
      const chunk = await reader.read();
      assert.equal(chunk.done, false);
      first += new TextDecoder().decode(chunk.value);
    }
    await reader.cancel();
    held.resolve(undefined);
    const history = await (await fetch(url, { headers: { ...headers, 'last-event-id': '2' } })).text();
    assert.match(history, /id: 3/);
    assert.doesNotMatch(history, /id: [12]/);
    assert.doesNotMatch(history, /evidence-9|accepted/);
    return async () => (await (await fetch(url + '/result', { headers })).json()) as { summary: string; failed?: boolean };
  };
  const result = await operation('task-a');
  assert.equal((await result()).summary, 'Review accepted');
  access = false;
  assert.equal((await result()).summary, 'Review evidence unavailable');
  access = true;
  version = 'v2';
  assert.equal((await result()).summary, 'Review unavailable');
  version = 'v1';
  verified = false;
  assert.equal((await (await operation('task-a'))()).failed, true);
  assert.equal((await (await operation('foreign'))()).failed, true);
});

test('an interrupted task command stays unknown and a later inspection never repeats it', async t => {
  const calls: string[] = [];
  const server = await startWorkspaceUiServer({
    port: 0,
    standalone: true,
    token: headers['x-operator-token'],
    studio: {
      recovery: async input => {
        calls.push(input.action);
        if (input.action === 'resume') throw Error('SECRET');
        return { summary: 'Mapping unavailable', failed: true, details: [], version: '', actions: [] };
      },
    },
  });
  t.after(() => server.close());
  const post = (body: unknown) => fetch(new URL('/api/studio', server.url), { method: 'POST', headers, body: JSON.stringify(body) });
  assert.equal((await post({ ...inspect, action: 'resume' })).status, 400);
  for (const body of [{ ...inspect, action: 'resume', version: 'v1' }, inspect]) {
    const { activityId } = (await (await post(body)).json()) as { activityId: string };
    const url = new URL('/api/activity/' + activityId, server.url);
    assert.match(await (await fetch(url, { headers })).text(), /failed/);
    for (let i = 0; i < 2; i++) {
      const result = await (await fetch(url + '/result', { headers })).text();
      assert.doesNotMatch(result, /SECRET/);
      assert.match(result, /Outcome unknown|Mapping unavailable/);
    }
  }
  assert.deepEqual(calls, ['resume', 'inspect']);
});

test('a stalled owner ends observation with unknown outcome, permitting a fresh inspection only on request', async t => {
  const calls: string[] = [];
  const server = await startWorkspaceUiServer({
    port: 0,
    standalone: true,
    token: headers['x-operator-token'],
    proxyTimeoutMs: 50,
    studio: {
      recovery: async input => {
        calls.push(input.action);
        if (input.action === 'pause') await Promise.withResolvers<undefined>().promise;
        return { summary: 'Current state', details: [], actions: [], version: '2' };
      },
    },
  });
  t.after(() => server.close());
  for (const command of [{ ...inspect, action: 'pause', version: '1' }, inspect]) {
    const start = await fetch(new URL('/api/studio', server.url), { method: 'POST', headers, body: JSON.stringify(command) });
    assert.equal(start.status, 202);
    const { activityId } = (await start.json()) as { activityId: string };
    const url = new URL('/api/activity/' + activityId, server.url);
    const stream = await fetch(url, { headers, signal: AbortSignal.timeout(3000) });
    assert.match(await stream.text(), command.action === 'pause' ? /failed/ : /completed/);
    const result = await fetch(url + '/result', { headers });
    assert.match(await result.text(), command.action === 'pause' ? /Outcome unknown/ : /Current state/);
  }
  assert.deepEqual(calls, ['pause', 'inspect', 'inspect']);
});
