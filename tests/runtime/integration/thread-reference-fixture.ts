import { realpathSync } from 'node:fs';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { clear } from './studio-auto-fixture.ts';
import { high } from './studio-auto-repair-fixture.ts';
import { token } from './studio-intake-fixture.ts';

export const followup = 'Why does subtraction fail? Five minus three gives eight instead of two.';
export function referenceFixture(): ReturnType<typeof setup> {
  return setup();
}
async function setup() {
  let turn = 0;
  const starts: unknown[] = [];
  const owner: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    const send = (result: unknown) => Response.json({ ok: true, result });
    if (path.endsWith('/capabilities')) return send({ repositoryIds: ['calc'] });
    if (path.endsWith('/sessions')) return send({ sessionId: 's', sessionVersion: 1 });
    if (path.startsWith('/api/uc02/')) {
      if (init?.method === 'POST') turn++;
      return send({
        sessionId: 's',
        sessionVersion: turn + 1,
        turnId: 'turn' + turn,
        taskId: 'task',
        operationId: 'op' + turn,
        status: 'completed',
        result: { kind: 'answer', claims: [{ text: turn === 1 ? 'It doubles.' : 'It adds.' }], citations: [{ path: 'calculator.py', startLine: 3 }] },
      });
    }
    if (path === '/api/catalog') return Response.json({ profileId: 'python', repositoryIds: ['calc'], checkSetIds: ['unit'] });
    if (path === '/api/experiments') {
      starts.push(init?.body);
      return Response.json({ id: 'exp', status: 'completed', version: 1 });
    }
    throw Error(path);
  };
  const target = { name: 'Calculator', root: realpathSync('.'), revision: 'one', language: 'python', questionId: 'calc', repair: { profileId: 'python', repositoryId: 'calc', checkSetId: 'unit' } };
  const auto = { allowed: true, permitsText: () => true, maxCalls: 20, maxTokens: 400000, maxConcurrent: 1, timeoutMs: 5000, complete: async () => (turn ? high : clear) };
  const intake = {
    ...auto,
    complete: async () => ({
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ goal: 'fix it', observedBehavior: 'Five minus three gives eight', expectedBehavior: 'two' }) } }],
    }),
  };
  const ui = await startWorkspaceUiServer({ port: 0, targetUrl: 'http://127.0.0.1:1', token, studio: { auto, intake, targets: { current: () => [target], fetchForRoot: () => owner } } });
  const api = (path: string, body?: unknown) =>
    fetch(ui.url + '/api/' + path, {
      headers: { 'x-operator-token': token, 'content-type': 'application/json', 'x-studio-thread': '1' },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    });
  return { ui, starts, api };
}
