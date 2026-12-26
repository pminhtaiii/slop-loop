import assert from 'node:assert/strict';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import type { TaskHost, TaskRun, Workflow } from '../../../src/runtime/task-host.ts';
import { captureFixture } from './project-capture.fixture.ts';
import { token } from './project-library.fixture.ts';

type Fixture = Omit<Awaited<ReturnType<typeof captureFixture>>, 'post' | 'state' | 'calls'> & {
  readonly host: TaskHost;
  readonly run: TaskRun;
  readonly state: Workflow;
  readonly calls: string[];
  post(suffix: string, body: unknown): Promise<Record<string, unknown>>;
  start(): Promise<string>;
  restart(): Promise<string>;
};
export async function recoveryFixture(): Promise<Fixture> {
  const f = await captureFixture();
  const state: Workflow = { next: 'verify', evidence: ['tests-red'], approval: null, budgets: [{ name: 'tokens', limit: 10, consumed: 2, reserved: 0 }] };
  const calls: string[] = [];
  const run: TaskRun = {
    scope: ['main.py'],
    state: () => state,
    authorize: () => true,
    async run({ events }) {
      calls.push('initial');
      await events.batch({ 'main.py': 'draft' });
      throw Error('interrupted');
    },
  };
  const host: TaskHost = {
    released: true,
    async admit() {
      calls.push('admit');
      return run;
    },
  };
  Object.assign(host, {
    async resume() {
      calls.push('resume');
      return {
        ...run,
        async run({ files, events }: Parameters<TaskRun['run']>[0]) {
          calls.push('continued-' + files['main.py']);
          await events.verified();
        },
      };
    },
  });
  const open = () =>
    startWorkspaceUiServer({ port: 0, token, standalone: true, uc02TargetUrl: 'http://127.0.0.1:1', studio: { projects: { directory: f.directory, pick: async () => f.root, taskHost: host } } });
  let server = await open();
  async function post(suffix: string, body: unknown) {
    const response = await fetch(server.url + '/api/conversations/projects' + suffix, {
      method: 'POST',
      headers: { 'x-studio-caller': 'test', 'x-operator-token': token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data: unknown = await response.json();
    assert.ok(isObj(data));
    return isObj(data.result) ? data.result : { status: response.status };
  }
  async function select() {
    const { selection } = await post('', {});
    assert.ok(typeof selection === 'string');
    return selection;
  }
  async function start() {
    const selection = await select();
    const { taskId } = await post('/task', { selection, requestId: crypto.randomUUID() });
    assert.ok(typeof taskId === 'string');
    assert.equal((await post('/progress', { selection, taskId })).status, 'held');
    return taskId;
  }
  async function restart() {
    await server.close();
    server = await open();
    return select();
  }
  return {
    ...f,
    get url() {
      return server.url;
    },
    post,
    start,
    restart,
    state,
    host,
    run,
    calls,
    async close() {
      await server.close();
      await f.close();
    },
  };
}
