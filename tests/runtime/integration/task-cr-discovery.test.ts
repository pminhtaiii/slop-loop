import assert from 'node:assert/strict';
import test from 'node:test';
import { join, relative } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { captureFixture } from './project-capture.fixture.ts';
import { token } from './project-library.fixture.ts';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';

test('retained repairs survive shared-store growth and damaged siblings across a relative-path restart', async t => {
  const f = await captureFixture();
  t.after(f.close);
  const selection = await f.select();
  const started: unknown = await (await f.post('/task', { selection, requestId: crypto.randomUUID() })).json();
  assert.ok(isObj(started) && isObj(started.result) && typeof started.result.taskId === 'string');
  const { taskId } = started.result;
  const root = join(f.directory, 'tasks');
  const setup: unknown = JSON.parse(readFileSync(join(root, taskId, 'intent.json'), 'utf8'));
  assert.ok(isObj(setup));
  const expected = [taskId];
  for (let i = 0; i < 36; i++) {
    const id = i.toString(16).padStart(64, '0');
    const dir = join(root, id);
    mkdirSync(dir, { mode: 0o700 });
    writeFileSync(join(dir, 'retired.json'), '{}');
    const owner = i === 1 ? 'a'.repeat(64) : setup.owner;
    writeFileSync(join(dir, 'intent.json'), i === 0 ? '{' : JSON.stringify({ ...setup, taskId: id, owner }));
    if (i > 1) expected.push(id);
  }
  for (let i = 0; i < 4096; i++) writeFileSync(join(root, i + '.writer'), '');
  const server = await startWorkspaceUiServer({
    port: 0,
    token,
    standalone: true,
    uc02TargetUrl: 'http://127.0.0.1:1',
    studio: { projects: { directory: relative(process.cwd(), f.directory), pick: async () => f.root } },
  });
  t.after(server.close);
  async function post(suffix: string, body: unknown) {
    const response = await fetch(server.url + '/api/conversations/projects' + suffix, {
      method: 'POST',
      headers: { 'x-studio-caller': 'test', 'x-operator-token': token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data: unknown = await response.json();
    assert.ok(isObj(data) && isObj(data.result));
    return data.result;
  }
  const reopened = await post('', {});
  const key = { selection: reopened.selection };
  const first = await post('/recover', key);
  assert.ok(Array.isArray(first.tasks) && first.tasks.length <= 32 && typeof first.cursor === 'string');
  const second = await post('/recover', { ...key, cursor: first.cursor });
  assert.ok(Array.isArray(second.tasks));
  assert.deepEqual([...first.tasks, ...second.tasks], expected.sort());
  assert.equal(second.cursor, undefined);
  assert.equal((await post('/recover', { ...key, taskId })).status, 'isolated');
});
