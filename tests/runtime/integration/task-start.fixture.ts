import assert from 'node:assert/strict';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { token } from './project-library.fixture.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import { captureFixture } from './project-capture.fixture.ts';

import type { TaskPipeline } from '../../../src/runtime/task-instruction.ts';
import { state } from './task-checkpoint.fixture.ts';

type Fixture = Omit<Awaited<ReturnType<typeof captureFixture>>, 'post'> & {
  readonly selection: unknown;
  readonly policy: { permitted(): boolean };
  post(suffix: string, body: unknown): Promise<Record<string, unknown>>;
  request(overrides?: Record<string, unknown>): Promise<Record<string, unknown>>;
};
export async function startFixture(admitted = false): Promise<Fixture> {
  const f = await captureFixture();
  f.git('branch', '-M', 'main');
  f.git('switch', '-qc', 'feature');
  f.save('main.py', 'branch');
  f.git('add', 'main.py');
  f.commit();
  const policy = { permitted: () => true };
  const calls: string[] = [];
  const taskPipeline: TaskPipeline = {
    bind: () => ({
      released: true,
      async admit() {
        return {
          scope: ['main.py'],
          state: () => state,
          authorize: () => true,
          async run() {
            calls.push('unexpected-edit');
          },
        };
      },
      verification: {
        released: true,
        policy: {
          id: 'local',
          target: 'count',
          checks: [{ recipe: 'pytest', environment: 'python312', dependencies: 'locked', selection: 'unit' }],
          allowUnrelated: false,
          retries: 0,
          timeoutMs: 15000,
        },
        async check({ identity, recipe, phase, files }) {
          calls.push(phase + ':' + files['main.py']);
          return { identity, recipe, passed: ['count'], failed: [], stable: true };
        },
        independent: () => true,
        assess: () => 'ordinary',
        permitted: () => true,
      },
    }),
  };
  const server = await startWorkspaceUiServer({
    port: 0,
    token,
    standalone: true,
    uc02TargetUrl: 'http://127.0.0.1:1',
    studio: { projects: { directory: f.directory, pick: async () => f.root, ...(admitted ? { taskPipeline } : {}), localDelivery: policy } },
  });
  async function post(suffix: string, body: unknown) {
    const response = await fetch(server.url + '/api/conversations/projects' + suffix, {
      method: 'POST',
      // Git mutations may outlive the server's idle keep-alive between requests.
      headers: { connection: 'close', 'x-studio-caller': 'test', 'x-operator-token': token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data: unknown = await response.json();
    assert.ok(isObj(data) && isObj(data.result), JSON.stringify(data));
    return data.result;
  }
  const { selection } = await post('', {});
  const preview = { selection, requestId: 'repair', instruction: 'Fix payment', source: 'unspecified' };
  const request = (overrides: Record<string, unknown> = {}) => post('/task', { ...preview, ...overrides });
  return {
    ...f,
    post,
    calls,
    policy,
    selection,
    request,
    url: server.url,
    async close() {
      await server.close();
      await f.close();
    },
  };
}
