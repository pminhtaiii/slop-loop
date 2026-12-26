import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { projectFixture, token } from './project-library.fixture.ts';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';

async function studio(directory: string, root: string) {
  const server = await startWorkspaceUiServer({
    port: 0,
    token,
    standalone: true,
    studio: { projects: { directory, pick: async () => root } },
  });
  const add = () =>
    fetch(server.url + '/api/conversations/projects', {
      method: 'POST',
      headers: { 'x-operator-token': token, 'x-studio-caller': 'test', 'content-type': 'application/json' },
      body: '{}',
    });
  return { add, close: server.close };
}

test('Studio permits profiles in the immediate parent but refuses the checkout and descendants', async t => {
  const f = await projectFixture();
  t.after(f.close);
  const original = f.state();
  for (const directory of [f.root, join(f.root, 'nested'), f.base]) {
    const host = await studio(directory, f.root);
    t.after(host.close);
    assert.equal((await host.add()).status, directory === f.base ? 200 : 400);
  }
  assert.deepEqual(f.state(), original);
});

import { cpSync } from 'node:fs';
test('concurrent additions by independent Studio hosts survive restart in one operator profile', async t => {
  const f = await projectFixture();
  t.after(f.close);
  const names = ['One', 'Two', 'Three', 'Four', 'Five', 'Six'];
  const hosts = [];
  for (const name of names) {
    const checkout = join(f.base, name);
    cpSync(f.root, checkout, { recursive: true });
    const host = await studio(f.directory, checkout);
    t.after(host.close);
    hosts.push(host);
  }
  const responses = await Promise.all(hosts.map(host => host.add()));
  for (const response of responses) assert.equal(response.status, 200);
  await f.restart();
  const { result } = (await (await f.request('conversations/targets')).json()) as { result: { name: string }[] };
  assert.deepEqual(result.map(row => row.name).sort(), names.sort());
});

import { syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs/promises';
import { mkdirSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';

for (const route of ['projects/checks', 'questions'])
  test(`${route} refuses an external file when a junction replaces its parent between path checks`, async t => {
    const f = await projectFixture();
    t.after(f.close);
    f.picks.push(f.root);
    const {
      result: { selection },
    } = (await (await f.request('conversations/projects', {})).json()) as { result: { selection: string } };
    const docs = join(f.root, 'docs');
    const outside = join(f.base, 'outside');
    const file = join(docs, 'test.md');
    mkdirSync(docs);
    mkdirSync(outside);
    writeFileSync(file, 'No checks');
    writeFileSync(join(outside, 'test.md'), 'pytest');
    // Schedule real directory swaps at the filesystem boundary. Only the path
    // lookups see the original tree. The file metadata and open see the junction.
    const { lstat, realpath } = fs;
    let swapped = false;
    function replace() {
      renameSync(docs, docs + '.old');
      symlinkSync(outside, docs, 'junction');
      swapped = true;
    }
    function restore() {
      unlinkSync(docs);
      renameSync(docs + '.old', docs);
      swapped = false;
    }
    t.mock.method(fs, 'lstat', async (path: string, ...args: []) => {
      if (path === file && !swapped) replace();
      return lstat(path, ...args);
    });
    t.mock.method(fs, 'realpath', async (path: string, ...args: []) => {
      if (path !== file || !swapped) return realpath(path, ...args);
      restore();
      const result = await realpath(path, ...args);
      replace();
      return result;
    });
    syncBuiltinESMExports();
    try {
      const response = await f.request('conversations/' + route, route === 'questions' ? { selection, question: 'Which checks?' } : { selection });
      const body = await response.text();
      if (route === 'questions') {
        assert.equal(response.status, 202);
        const {
          result: { activityId },
        } = JSON.parse(body) as { result: { activityId: string } };
        const activity = await f.request('activity/' + activityId);
        assert.doesNotMatch(await activity.text(), /pytest/);
        assert.deepEqual(f.requests, [], 'No question source reaches the refresh adapter');
      }
      assert.ok(swapped);
      assert.doesNotMatch(body, /pytest/);
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
      if (swapped) restore();
    }
  });
