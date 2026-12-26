import assert from 'node:assert/strict';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import { captureFixture } from './project-capture.fixture.ts';
import { token } from './project-library.fixture.ts';
import type { TaskHost, TaskRun, Workflow } from '../../../src/runtime/task-host.ts';

export const state: Workflow = { next: 'repair', evidence: ['failed-assertion'], approval: null, budgets: [{ name: 'tokens', limit: 100, consumed: 20, reserved: 5 }] };
type Fixture = Omit<Awaited<ReturnType<typeof captureFixture>>, 'post' | 'select'> & {
  readonly host: TaskHost;
  post(suffix: string, body: unknown): Promise<Record<string, unknown>>;
  start(): Promise<{ selection: string; taskId: string }>;
};
export async function checkpointFixture(run: TaskRun['run']): Promise<Fixture> {
  const f = await captureFixture();
  const calls: string[] = [];
  const host: TaskHost = {
    released: true,
    async admit() {
      calls.push('admit');
      return { scope: ['main.py'], state: () => state, authorize: () => true, run };
    },
  };
  const server = await startWorkspaceUiServer({
    port: 0,
    token,
    standalone: true,
    uc02TargetUrl: 'http://127.0.0.1:1',
    studio: { projects: { directory: f.directory, pick: async () => f.root, taskHost: host } },
  });
  async function post(suffix: string, body: unknown): Promise<Record<string, unknown>> {
    const response = await fetch(server.url + '/api/conversations/projects' + suffix, {
      method: 'POST',
      headers: { 'x-studio-caller': 'test', 'x-operator-token': token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const value: unknown = await response.json();
    assert.ok(isObj(value));
    return isObj(value.result) ? value.result : { status: response.status };
  }
  async function start() {
    const { selection } = await post('', {});
    const { taskId } = await post('/task', { selection, requestId: crypto.randomUUID() });
    assert.ok(typeof taskId === 'string' && typeof selection === 'string');
    return { selection, taskId };
  }
  return {
    ...f,
    url: server.url,
    host,
    calls,
    post,
    start,
    close: async () => {
      await server.close();
      await f.close();
    },
  };
}
