import assert from 'node:assert/strict';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import type { IntakeProvider } from '../../../src/runtime/studio-intake-provider.ts';
import { captureFixture } from './project-capture.fixture.ts';
import { token } from './project-library.fixture.ts';

export const instruction = 'Fix payment validation from main. It accepts invalid cards but should reject them.';
export function scores(answer: string, probability = 0.9): Record<string, unknown> {
  return {
    choice: { answer: 'repair', probabilities: { repair: 0.9, question: 0.1, other: 0 } },
    inScope: { answer: true, probability: 0.9 },
    complete: { answer: true, probability: 0.9 },
    source: { answer, probabilities: { main: 0, current: 0, working: 0, unspecified: 0, [answer === 'main' ? 'current' : 'main']: 1 - probability, [answer]: probability } },
  };
}
type Fixture = Omit<Awaited<ReturnType<typeof captureFixture>>, 'post' | 'calls'> & {
  readonly calls: string[];
  readonly selection: string;
  post(suffix: string, body: unknown): Promise<Record<string, unknown>>;
  route(text?: string, key?: string): Promise<Record<string, unknown>>;
};
export async function routingFixture(overrides: Partial<IntakeProvider> = {}, inspected?: () => Promise<void>): Promise<Fixture> {
  const f = await captureFixture();
  f.git('branch', '-M', 'main');
  f.git('switch', '-qc', 'feature');
  f.save('main.py', 'branch-specific');
  f.git('add', 'main.py');
  f.commit();
  const calls: string[] = [];
  const auto: IntakeProvider = {
    allowed: true,
    permitsText: () => true,
    maxCalls: 40,
    maxTokens: 300000,
    maxConcurrent: 3,
    timeoutMs: 30000,
    ...overrides,
    async complete(body, signal) {
      calls.push(body);
      return overrides.complete ? overrides.complete(body, signal) : scores('main');
    },
  };
  const server = await startWorkspaceUiServer({
    port: 0,
    token,
    standalone: true,
    uc02TargetUrl: 'http://127.0.0.1:1',
    studio: { auto, projects: { directory: f.directory, pick: async () => f.root, localDelivery: { permitted: () => true, ...(inspected ? { inspected } : {}) } } },
  });
  async function post(suffix: string, body: unknown) {
    const response = await fetch(server.url + '/api/conversations/' + suffix, {
      method: 'POST',
      headers: { connection: 'close', 'x-studio-caller': 'operator', 'x-operator-token': token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data: unknown = await response.json();
    assert.ok(isObj(data) && isObj(data.result), JSON.stringify(data));
    return data.result;
  }
  const { selection } = await post('projects', {});
  assert.ok(typeof selection === 'string');
  const route = (text = instruction, idempotencyKey = 'check') => post('intake', { selection, mode: 'auto', version: 1, text, idempotencyKey });
  return {
    ...f,
    calls,
    selection,
    route,
    post,
    url: server.url,
    async close() {
      await server.close();
      await f.close();
    },
  };
}
