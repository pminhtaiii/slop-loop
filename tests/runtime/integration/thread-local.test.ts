import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import { token } from './project-library.fixture.ts';
import { recoveryFixture } from './task-recovery.fixture.ts';

test('Thread inspection reads saved progress without recapture or dispatch and Resume checks authority', async () => {
  const f = await recoveryFixture();
  try {
    const taskId = await f.start();
    assert.deepEqual(f.calls, ['admit', 'initial']);
    f.save('main.py', 'later developer change');
    let captures = 0;
    const server = await startWorkspaceUiServer({
      port: 0,
      token,
      standalone: true,
      studio: { projects: { directory: f.directory, pick: async () => f.root, taskHost: f.host, onCapture: () => captures++ } },
    });
    try {
      const post = async (route: string, body: unknown, thread = true) => {
        const response = await fetch(server.url + '/api/conversations/projects' + route, {
          method: 'POST',
          headers: { 'x-studio-caller': 'test', 'x-operator-token': token, 'content-type': 'application/json', ...(thread ? { 'x-studio-thread': '1' } : {}) },
          body: JSON.stringify(body),
        });
        const data: unknown = await response.json();
        assert.ok(isObj(data) && isObj(data.result));
        return data.result;
      };
      const { selection } = await post('', {});
      const saved = await post('/recover', { selection, taskId });
      assert.equal(saved.status, 'recovered');
      assert.equal(saved.next, 'verify');
      assert.equal(captures, 0);
      assert.equal(saved.diverged, undefined);
      assert.deepEqual(f.calls, ['admit', 'initial']);
      assert.equal((await post('/recover', { selection, taskId }, false)).diverged, true);
      assert.equal(captures, 1);
      Object.assign(f.run, { authorize: () => false });
      const held = await post('/resume', { selection, taskId, revision: saved.revision });
      assert.equal(held.reason, 'permission');
      assert.deepEqual(f.calls, ['admit', 'initial', 'resume']);
    } finally {
      await server.close();
    }
  } finally {
    await f.close();
  }
});
