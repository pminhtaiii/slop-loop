import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import { token } from './project-library.fixture.ts';

async function shallow(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), 'studio-history-'));
  const root = join(base, 'Python');
  const mirror = join(base, 'source.git');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
  const save = (file: string, text: string) => writeFileSync(join(root, file), text);
  const commit = () => git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.org', 'commit', '-qam', 'saved');
  mkdirSync(root);
  git('init', '-q');
  save('main.py', 'initial');
  git('add', '.');
  commit();
  save('main.py', 'latest');
  commit();
  git('clone', '-q', '--bare', '.', mirror);
  renameSync(root, join(base, 'original'));
  execFileSync('git', ['clone', '-q', '--depth=1', pathToFileURL(mirror).href, root], { windowsHide: true });
  const server = await startWorkspaceUiServer({
    port: 0,
    token,
    standalone: true,
    studio: { projects: { directory: join(base, 'profiles'), pick: async () => root, historyMirror: mirror } },
  });
  t.after(async () => {
    await server.close();
    rmSync(base, { recursive: true, force: true });
  });
  async function post(path: string, body: unknown) {
    const response = await fetch(server.url + '/api/conversations/projects' + path, {
      method: 'POST',
      headers: { 'x-studio-caller': 'history', 'x-operator-token': token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const value: unknown = await response.json();
    assert.ok(isObj(value) && isObj(value.result));
    return value.result;
  }
  const { selection } = await post('', {});
  const start = () => post('/task', { selection, requestId: 'start' });
  const confirm = (history: unknown, confirm = true) => post('/task', { selection, history, confirm });
  const state = () => [git('show-ref'), git('symbolic-ref', 'HEAD'), ...['.git/index', 'main.py', 'new.py'].map(file => readFileSync(join(root, file)))];
  return { git, mirror, start, confirm, save, commit, state };
}

test('shallow onboarding and retry require explicit history confirmation before setup', async t => {
  const f = await shallow(t);
  const offer = await f.start();
  assert.equal(offer.status, 'shallow');
  assert.equal(typeof offer.history, 'string');
  assert.equal((await f.start()).status, 'shallow');
  assert.equal(f.git('rev-parse', '--is-shallow-repository'), 'true');
  assert.equal(f.git('for-each-ref', 'refs/studio'), '');
});

test('confirmed full history preserves developer refs, staged, working and untracked files and requires a fresh start', async t => {
  const f = await shallow(t);
  f.save('main.py', 'staged');
  f.git('add', 'main.py');
  f.save('main.py', 'unstaged');
  f.save('new.py', 'untracked');
  const before = f.state();
  const first = await f.start();
  assert.equal((await f.confirm(first.history, false)).status, 'history-unavailable');
  assert.equal((await f.confirm(first.history)).status, 'history-unavailable');
  assert.equal(f.git('rev-parse', '--is-shallow-repository'), 'true');
  const offer = await f.start();
  assert.equal((await f.confirm(offer.history)).status, 'fetched');
  assert.equal(f.git('rev-parse', '--is-shallow-repository'), 'false');
  assert.equal(f.git('rev-list', '--count', 'HEAD'), '2');
  assert.deepEqual(f.state(), before);
  assert.equal((await f.start()).status, 'isolated');
  assert.deepEqual(f.state().slice(1), before.slice(1));
});

test('a changed HEAD invalidates consent even when the selected directory is unchanged', async t => {
  const f = await shallow(t);
  const offer = await f.start();
  assert.ok(offer.history);
  f.save('main.py', 'later');
  f.commit();
  assert.equal((await f.confirm(offer.history)).status, 'history-unavailable');
  assert.equal(f.git('rev-parse', '--is-shallow-repository'), 'true');
});

test('offline, ambiguous, unsafe and changed origin fail closed without exposing paths', async t => {
  const f = await shallow(t);
  const offer = await f.start();
  assert.ok(offer.history);
  f.git('remote', 'add', 'backup', 'https://github.com/example/project');
  assert.deepEqual(await f.start(), { status: 'shallow' });
  f.git('remote', 'remove', 'backup');
  const second = await f.start();
  f.git('remote', 'set-url', 'origin', 'ext::touch sentinel');
  assert.equal((await f.confirm(second.history)).status, 'history-unavailable');
  assert.deepEqual(await f.start(), { status: 'shallow' });
  f.git('remote', 'set-url', 'origin', pathToFileURL(f.mirror).href);
  const offline = await f.start();
  assert.ok(offline.history);
  renameSync(f.mirror, f.mirror + '-offline');
  assert.deepEqual(await f.confirm(offline.history), { status: 'history-unavailable' });
  assert.equal(f.git('rev-parse', '--is-shallow-repository'), 'true');
  assert.equal(f.git('for-each-ref', 'refs/studio'), '');
});
