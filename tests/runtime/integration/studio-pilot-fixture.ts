import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import type { IntakeProvider } from '../../../src/runtime/studio-intake-provider.ts';
export const token = 'controlled-operator';
export const question = {
  choice: { answer: 'question', probabilities: { question: 0.9, repair: 0.05, other: 0.05 } },
  inScope: { answer: true, probability: 0.9 },
  complete: { answer: true, probability: 0.7 },
};
export function pilot(text = 'How is pricing calculated?', comments: string[] = [], override: Partial<IntakeProvider> = {}): ReturnType<typeof fixture> {
  return fixture(text, comments, override);
}
async function fixture(text: string, comments: string[], override: Partial<IntakeProvider>) {
  const calls: string[] = [],
    records: unknown[] = [],
    posts: string[] = [];
  const options = { reply: async (signal: AbortSignal): Promise<unknown> => (signal.aborted ? null : question) };
  const provider: IntakeProvider = {
    allowed: true,
    permitsText: () => true,
    maxCalls: 100,
    maxConcurrent: 1,
    timeoutMs: 2000,
    maxTokens: 500000,
    complete: async (body, signal) => {
      calls.push(body);
      return options.reply(signal);
    },
    record: event => records.push(event),
    ...override,
  };
  const ui = await startWorkspaceUiServer({
    port: 0,
    standalone: true,
    token,
    fetch: async url => {
      posts.push(String(url));
      throw Error('Unexpected dispatch');
    },
    studio: { pilot: { provider, report: { project: 'store', revision: 'abc', issueId: '123', text, comments } } },
  });
  const url = ui.url + '/api/conversations/preview';
  const headers = { 'x-operator-token': token, 'content-type': 'application/json' };
  const { binding } = (await (await fetch(url, { headers })).json()) as { binding: string };
  const post = (idempotencyKey = 'first', extras: Record<string, unknown> = {}) => fetch(url, { headers, method: 'POST', body: JSON.stringify({ binding, idempotencyKey, ...extras }) });
  return { ui, post, calls, options, records, posts, url, binding };
}
