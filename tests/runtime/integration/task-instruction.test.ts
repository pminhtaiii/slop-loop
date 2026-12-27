import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import type { TaskInstruction } from '../../../src/runtime/task-instruction.ts';
import { captureFixture } from './project-capture.fixture.ts';
import { token } from './project-library.fixture.ts';
import { checkpointFixture, state } from './task-checkpoint.fixture.ts';

async function fixture() {
  const f = await captureFixture();
  const admissions: TaskInstruction[] = [];
  const bindings: string[] = [];
  const files: string[] = [];
  let now = Date.now();
  const server = await startWorkspaceUiServer({
    port: 0,
    token,
    standalone: true,
    uc02TargetUrl: 'http://127.0.0.1:1',
    studio: {
      projects: {
        directory: f.directory,
        pick: async () => f.root,
        now: () => now,
        taskPipeline: {
          bind(request: TaskInstruction) {
            bindings.push(request.taskId);
            return {
              released: true,
              async admit() {
                admissions.push(request);
                return {
                  scope: ['main.py'],
                  state: () => state,
                  authorize: () => true,
                  async run(task) {
                    files.push(task.files['main.py'] ?? '');
                  },
                };
              },
            };
          },
        },
      },
    },
  });
  async function post(suffix: string, body: unknown, caller = 'test') {
    const response = await fetch(server.url + '/api/conversations/projects' + suffix, {
      method: 'POST',
      headers: { 'x-studio-caller': caller, 'x-operator-token': token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data: unknown = await response.json();
    assert.ok(isObj(data));
    return isObj(data.result) ? data.result : { status: response.status };
  }
  return {
    ...f,
    url: server.url,
    admissions,
    bindings,
    files,
    post,
    expire: () => {
      now += 900001;
    },
    async start() {
      const { selection } = await post('', {});
      const requestId = crypto.randomUUID();
      const task = await post('/task', { selection, requestId });
      assert.equal(task.status, 'isolated');
      const { taskId, receipt } = task;
      assert.ok(typeof taskId === 'string' && typeof selection === 'string' && typeof receipt === 'string');
      return { taskId, selection, receipt };
    },
    async close() {
      await server.close();
      await f.close();
    },
  };
}

test('the trusted pipeline receives the exact instruction once for the captured task', async t => {
  const f = await fixture();
  t.after(f.close);
  f.save('main.py', 'captured');
  const target = await f.start();
  f.save('main.py', 'later edit');
  const instruction = '  Fix the first assertion.\n' + 'x'.repeat(4096 - 27);
  assert.equal(instruction.length, 4096);
  const request = { ...target, instruction };
  assert.equal((await f.post('/progress', request)).status, 'saved');
  assert.equal((await f.post('/progress', request)).status, 'held');
  assert.equal(f.admissions.length, 1);
  assert.deepEqual(f.bindings, [target.taskId]);
  assert.equal(f.admissions[0]?.instruction, instruction);
  assert.equal(f.admissions[0]?.taskId, target.taskId);
  assert.match(f.admissions[0]?.binding ?? '', /^[a-f0-9]{64}$/u);
  assert.deepEqual(f.files, ['captured']);
});

test('invalid instructions, stale selection and another task’s receipt never reach the pipeline', async t => {
  const f = await fixture();
  t.after(f.close);
  const first = await f.start();
  const second = await f.start();
  const request = { ...second, instruction: 'Fix the second assertion' };
  for (const instruction of [undefined, ' \n', 'x'.repeat(4097), 'é'.repeat(2049), 'token=private', 'x\0y', '\ud800']) {
    assert.equal((await f.post('/progress', { ...request, instruction })).status, 'denied');
  }
  assert.equal((await f.post('/progress', { ...request, scope: ['main.py'] })).status, 400);
  assert.equal((await f.post('/progress', { ...request, receipt: first.receipt })).status, 'denied');
  assert.equal((await f.post('/progress', request, 'other')).status, 409);
  f.expire();
  assert.equal((await f.post('/progress', request)).status, 409);
  assert.deepEqual(f.bindings, []);
  assert.deepEqual(f.admissions, []);
  assert.deepEqual(f.files, []);
});

test('unconfigured Studio refuses a run and an existing injected host keeps its original protocol', async t => {
  const unconfigured = await captureFixture();
  t.after(unconfigured.close);
  const selection = await unconfigured.select();
  const response = await unconfigured.post('/progress', { selection, taskId: 'a'.repeat(64) });
  assert.deepEqual(await response.json(), { ok: true, result: { status: 'denied' } });
  const legacy = await checkpointFixture(async () => undefined);
  t.after(legacy.close);
  const task = await legacy.start();
  assert.equal((await legacy.post('/progress', task)).status, 'saved');
  assert.deepEqual(legacy.calls, ['admit']);
});
