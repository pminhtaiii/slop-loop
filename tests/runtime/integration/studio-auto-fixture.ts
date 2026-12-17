import { realpathSync } from 'node:fs';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import type { IntakeProvider } from '../../../src/runtime/studio-intake-provider.ts';
export const token = 'controlled-operator';
export const question = 'Why does subtraction return 8?';
export const clear = {
  choice: { answer: 'question', probabilities: { question: 0.9, repair: 0.05, other: 0.05 } },
  inScope: { answer: true, probability: 0.9 },
  complete: { answer: true, probability: 0.9 },
};
export function autoFixture(): ReturnType<typeof startFixture> {
  return startFixture();
}
async function startFixture() {
  const target = { name: 'Billing', root: realpathSync('.'), language: 'python', revision: 'one', questionId: 'billing', repair: { profileId: 'python', repositoryId: 'calc', checkSetId: 'unit' } };
  const calls: string[] = [],
    records: unknown[] = [],
    posts: { path: string; body: unknown; key: string | null }[] = [];
  const options = { decide: async (signal: AbortSignal): Promise<unknown> => (signal.aborted ? null : clear), revoke: false, lose: false, groq: 0 };
  const provider: IntakeProvider & { allowed: boolean; maxCalls: number; timeoutMs: number; maxTokens: number } = {
    allowed: true,
    permitsText: () => true,
    maxCalls: 100,
    maxTokens: 500000,
    maxConcurrent: 1,
    timeoutMs: 5000,
    complete: async (body, signal) => {
      calls.push(body);
      return options.decide(signal);
    },
    record: event => records.push(event),
  };
  const owner: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    const send = (result: unknown) => Response.json({ ok: true, result });
    if (path === '/api/catalog') return send({ profileId: 'python', repositoryIds: ['calc'], checkSetIds: ['unit'] });
    if (path === '/api/uc02/capabilities') return send({ repositoryIds: options.revoke && posts.at(-1)?.path === '/api/uc02/sessions' ? [] : ['wrong', 'billing'] });
    if (init?.method === 'POST') posts.push({ path, body: JSON.parse(String(init.body)) as unknown, key: new Headers(init.headers).get('idempotency-key') });
    const sessionId = 's' + posts.filter(p => p.path === '/api/uc02/sessions').length;
    if (path === '/api/uc02/sessions') return send({ sessionId, sessionVersion: 1 });
    if (path.endsWith('/tasks') && options.lose) throw Error('lost');
    const follow = posts.at(-1)?.path.endsWith('/turns');
    return send({
      sessionId,
      sessionVersion: follow ? 3 : 2,
      taskId: 't',
      operationId: follow ? 'op2' : 'op',
      turnId: 'turn',
      status: 'completed',
      result: follow ? { kind: 'insufficient-evidence' } : { kind: 'answer', claims: [{ text: 'It adds.' }], citations: [{ path: 'calculator.py', startLine: 3 }] },
    });
  };
  const ui = await startWorkspaceUiServer({
    port: 0,
    targetUrl: 'http://127.0.0.1:1',
    token,
    studio: { targets: { current: () => [target], fetchForRoot: () => owner }, auto: provider, intake: { ...provider, complete: async () => options.groq++ } },
  });
  const request = (path: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(ui.url + '/api/' + path, { headers: { 'x-operator-token': token, 'content-type': 'application/json', ...headers }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
  const { result } = (await (await request('conversations/targets')).json()) as { result: [{ selection: string }] };
  const input = { selection: result[0].selection, text: question, mode: 'auto', version: 1, idempotencyKey: 'first' };
  const submit = (body: unknown = input, headers?: Record<string, string>) => request('conversations/intake', body, headers);
  return { ui, target, calls, posts, records, options, provider, request, input, submit };
}
