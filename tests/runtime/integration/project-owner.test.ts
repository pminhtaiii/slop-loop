import test from 'node:test';
import assert from 'node:assert/strict';
import { projectFixture, token } from './project-library.fixture.ts';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';

test('local transport alone handles selected questions, reads and follow-ups', async t => {
  const f = await projectFixture();
  t.after(f.close);
  const calls: string[] = [];
  const server = await startWorkspaceUiServer({
    port: 0,
    standalone: true,
    token,
    studio: {
      projects: {
        directory: f.directory,
        pick: async () => f.root,
        refresh: async source => ({
          revision: source.revision,
          fetch: async url => {
            const path = new URL(String(url)).pathname;
            calls.push(path);
            const result = path.endsWith('/sessions')
              ? { sessionId: 'local', sessionVersion: 1 }
              : { sessionId: 'local', taskId: 'task', operationId: 'op', sessionVersion: 2, status: 'completed', result: { kind: 'answered', answer: 'limit' } };
            return Response.json({ ok: true, result });
          },
        }),
      },
    },
  });
  t.after(() => server.close());
  const request = (path: string, body?: unknown) =>
    fetch(server.url + '/api/' + path, {
      headers: { 'x-studio-caller': 'caller', 'x-operator-token': token, 'content-type': 'application/json' },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    });
  const {
    result: { selection },
  } = (await (await request('conversations/projects', {})).json()) as { result: { selection: string } };
  const path = 'conversations/questions';
  const question = 'Which limit?';
  assert.equal((await request(path, { question })).status, 503);
  assert.equal(calls.length, 0);
  async function submit(route: string, body: unknown) {
    const response = await request(route, body);
    assert.equal(response.status, 202);
    const {
      result: { sessionId, activityId },
    } = (await response.json()) as { result: { sessionId: string; activityId: string } };
    await (await request('activity/' + activityId)).text();
    return path + '/' + sessionId;
  }
  const session = await submit(path, { selection, question });
  assert.equal((await request(session)).status, 200);
  assert.equal(calls.at(-1), '/api/uc02/operations/op');
  await submit(session + '/tasks/task/turns', { question: 'And now?' });
  assert.ok(calls.includes('/api/uc02/sessions/local/tasks/task/turns'));
});
import { liveProjectQuestions, projectQuestions } from '../../../src/runtime/project-questions.ts';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createLiveUc02Upstream } from '../../../src/runtime/workspace-ui-live-questions.ts';
const source = { projectId: 'p', revision: 'a', files: [{ path: 'main.py', text: 'x=2' }] };
test('local owner index and session store disappear with the private workspace', async t => {
  let directory = '';
  const hosts = liveProjectQuestions(
    {
      operatorToken: token,
      env: { GEMINI_API_KEY: 'controlled' },
      fetch: async () => {
        throw Error('offline');
      },
    },
    async options => {
      if (!options.disposableState) throw Error('persistent');
      directory = options.storeRoot;
      return createLiveUc02Upstream(options);
    },
  );
  t.after(() => hosts.close());
  assert.ok(await hosts.session()(source));
  assert.ok(existsSync(join(directory, 'index')));
  await hosts.close();
  assert.ok(!existsSync(directory));
});
import { reserveAutoQuestion } from '../../../src/runtime/studio-question-sessions.ts';
import { createWorkspaceActivityRegistry } from '../../../src/runtime/workspace-ui-activity.ts';
test('at 64 owners the next intake retires only an idle, resolved conversation', async t => {
  const paths: string[] = [];
  const closed: string[] = [];
  const hosts = liveProjectQuestions({ operatorToken: token, env: {} }, async ({ repoRoot }) => {
    paths.push(repoRoot);
    return {
      url: 'http://127.0.0.1:1',
      openOwner: async () => undefined,
      close: async () => {
        closed.push(repoRoot);
      },
    };
  });
  t.after(() => hosts.close());
  const activity = createWorkspaceActivityRegistry();
  for (let i = 0; i <= 64; i++) {
    const key = 'ask' + i;
    const slot = activity.allocate({ ownerScope: 'caller', bindingKey: key, workflow: 'default' });
    assert.ok(slot.ok);
    const refresh = hosts.session();
    const reservation = reserveAutoQuestion(
      activity,
      'caller',
      slot.activityId,
      key,
      projectQuestions(async () => undefined, refresh),
      key,
    );
    assert.ok(reservation);
    assert.ok(await refresh(source), key);
    if (i === 1 || i === 2) {
      reservation.t.active = false;
      reservation.t.unknown = i === 1;
      activity.emit(slot.activityId, { kind: 'completed', stage: 'answered', summary: 'Done' });
    }
  }
  assert.deepEqual(closed, [paths[2]]);
  await hosts.close();
  assert.equal(closed.length, 65);
  assert.ok(paths.every(path => !existsSync(path)));
});
