import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import { token } from './project-library.fixture.ts';

test('divergent shallow tips require manual history recovery before any fetch or workspace writes', async t => {
  const base = mkdtempSync(join(tmpdir(), 'multiple-tips-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const source = join(base, 'source');
  const root = join(base, 'checkout');
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=test@example.org', ...args], { cwd: base, windowsHide: true });
  git('init', '-q', '-b', 'main', source);
  writeFileSync(join(source, 'main.py'), 'pass');
  git('-C', source, 'add', '.');
  git('-C', source, 'commit', '-qm', 'initial');
  git('-C', source, 'checkout', '-qb', 'other');
  git('-C', source, 'commit', '--allow-empty', '-qm', 'other');
  git('-C', source, 'checkout', '-q', 'main');
  git('-C', source, 'commit', '--allow-empty', '-qm', 'main');
  git('clone', '-q', '--bare', source, 'mirror.git');
  const mirror = join(base, 'mirror.git');
  git('clone', '-q', '--depth=1', '--no-single-branch', pathToFileURL(mirror).href, root);
  const boundary = () => readFileSync(join(root, '.git', 'shallow'), 'utf8');
  const before = boundary();
  assert.equal(before.trim().split('\n').length, 2);
  const server = await startWorkspaceUiServer({ port: 0, token, standalone: true, studio: { projects: { directory: join(base, 'profiles'), pick: async () => root, historyMirror: mirror } } });
  try {
    async function post(route: string, body: unknown) {
      const response = await fetch(server.url + '/api/conversations/projects' + route, {
        method: 'POST',
        headers: { 'x-studio-caller': 'history', 'x-operator-token': token, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const value: unknown = await response.json();
      assert.ok(isObj(value) && isObj(value.result));
      return value.result;
    }
    const { selection } = await post('', {});
    assert.deepEqual(await post('/task', { selection, requestId: 'start' }), { status: 'shallow' });
    assert.equal(boundary(), before);
    assert.equal(git('-C', root, 'for-each-ref', 'refs/studio').length, 0);
  } finally {
    await server.close();
  }
});
