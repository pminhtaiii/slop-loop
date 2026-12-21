import { realpathSync } from 'node:fs';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { token, clear } from './studio-auto-fixture.ts';

export function threadFixture(): ReturnType<typeof startFixture> {
  return startFixture();
}
async function startFixture() {
  const calls: string[] = [],
    posts: string[] = [];
  const targets = ['Billing', 'Ledger'].map(name => ({ name, root: realpathSync('.'), language: 'python', revision: '17dfa92', questionId: name }));
  const settings = { clarify: false };
  const owner: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    const send = (result: unknown) => Response.json({ ok: true, result });
    if (path === '/api/uc02/capabilities') return send({ repositoryIds: ['Billing', 'Ledger'] });
    if (init?.method === 'POST') posts.push(path);
    const sessionId = 's' + posts.filter(p => p === '/api/uc02/sessions').length;
    if (path === '/api/uc02/sessions') return send({ sessionId, sessionVersion: 1 });
    return send({
      sessionId,
      sessionVersion: 2,
      taskId: 'task',
      operationId: 'op',
      turnId: 'turn',
      status: settings.clarify ? 'waiting' : 'completed',
      result: settings.clarify
        ? { kind: 'awaiting-clarification', clarification: { question: 'Which operator?', clarificationId: 'clar' } }
        : {
            kind: 'answer',
            claims: [{ text: 'It adds.' }],
            citations: [
              { path: 'calculator.py', startLine: 3, endLine: 4, excerpt: 'return a + b' },
              { path: 'app.py', startLine: 21, endLine: 24 },
            ],
          },
    });
  };
  const ui = await startWorkspaceUiServer({
    port: 0,
    targetUrl: 'http://127.0.0.1:1',
    token,
    studio: {
      targets: { current: () => targets, fetchForRoot: () => owner },
      auto: {
        allowed: true,
        permitsText: () => true,
        maxCalls: 90,
        maxTokens: 1000000,
        maxConcurrent: 1,
        timeoutMs: 5000,
        complete: async body => {
          calls.push(body);
          return clear;
        },
      },
    },
  });
  return { ui, targets, calls, posts, settings };
}
