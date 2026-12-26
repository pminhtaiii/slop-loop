import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, existsSync, unlinkSync, mkdirSync, symlinkSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { token } from './project-library.fixture.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import { captureFixture } from './project-capture.fixture.ts';

async function result(response: Response) {
  const value: unknown = await response.json();
  assert.ok(isObj(value) && isObj(value.result));
  return value.result;
}

test('isolated repair starts at the saved tree and leaves developer staging untouched', async t => {
  const f = await captureFixture();
  t.after(f.close);
  f.save('main.py', 'staged');
  f.git('add', 'main.py');
  f.save('main.py', 'saved');
  unlinkSync(join(f.root, 'a.py'));
  f.save('test_new.py', 'assert True');
  f.save('.env', 'EXCLUDED_CANARY');
  const forbidden = f.git('hash-object', '--no-filters', '.env');
  const selection = await f.select();
  const before = f.state();
  const response = await f.post('/task', { selection, requestId: 'start' });
  assert.equal(response.status, 200);
  const payload = await result(response);
  assert.equal(payload.status, 'isolated');
  assert.equal(payload.changedFiles, 0);
  const ref = 'refs/studio/' + payload.taskId + '/baseline';
  const baseline = f.git('rev-parse', ref);
  assert.equal(f.git('rev-list', '--parents', '-1', ref), baseline);
  assert.equal(f.git('show', ref + ':main.py'), 'saved');
  const worktree = f
    .git('worktree', 'list', '--porcelain')
    .split('\n')
    .filter(x => x.startsWith('worktree '))[1]
    ?.slice(9);
  assert.ok(worktree);
  assert.equal(readFileSync(join(worktree, 'main.py'), 'utf8'), 'saved');
  assert.equal(readFileSync(join(worktree, 'test_new.py'), 'utf8'), 'assert True');
  assert.equal(existsSync(join(worktree, 'a.py')), false);
  assert.equal(f.git('-C', worktree, 'status', '--porcelain'), '');
  assert.deepEqual(f.state(), before);
  assert.ok(!f.git('cat-file', '--batch-all-objects', '--batch-check=%(objectname)').split('\n').includes(forbidden));
});

test('restart preserves the same staging layers and reports checkout drift without refreshing the task', async t => {
  const f = await captureFixture();
  t.after(f.close);
  const selection = await f.select();
  f.save('main.py', 'stage');
  f.git('add', 'main.py');
  f.save('main.py', 'saved');
  const start = await result(await f.post('/task', { selection, requestId: 'one' }));
  const taskId = start.taskId;
  assert.ok(typeof taskId === 'string');
  f.git('pack-refs', '--all');
  const server = await startWorkspaceUiServer({ port: 0, token, standalone: true, uc02TargetUrl: 'http://127.0.0.1:1', studio: { projects: { directory: f.directory, pick: async () => f.root } } });
  t.after(() => server.close());
  async function post(suffix: string, body: unknown) {
    const r = await fetch(server.url + '/api/conversations/projects' + suffix, {
      method: 'POST',
      headers: { 'x-studio-caller': 'test', 'x-operator-token': token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return result(r);
  }
  const next = (await post('', {})).selection;
  const status = () => post('/task', { selection: next, taskId });
  const after = await status();
  assert.equal(after.diverged, false);
  assert.equal(after.taskId, taskId);
  const record = JSON.parse(readFileSync(join(f.directory, 'tasks', taskId, 'intent.json'), 'utf8'));
  assert.equal(record.input.base['main.py'], 'initial');
  assert.equal(record.input.staged['main.py'], 'stage');
  assert.equal(record.input.working['main.py'], 'saved');
  f.save('main.py', 'later');
  assert.equal((await status()).diverged, true);
  const other = await post('/task', { selection: next, requestId: 'two' });
  assert.notEqual(other.taskId, taskId);
  assert.equal(f.git('show', 'refs/studio/' + taskId + '/baseline:main.py'), 'saved');
  assert.equal(f.git('show', 'refs/studio/' + other.taskId + '/baseline:main.py'), 'later');
  assert.doesNotMatch(JSON.stringify([start, after, other]), /studio-capture|initial|saved|\.git|later/);
  const foreign = await result(await f.post('', {}, 'foreign'));
  assert.equal((await result(await f.post('/task', { selection: foreign.selection, taskId }, 'foreign'))).status, 'held');
  assert.deepEqual(f.calls, []);
});

test('unsafe setup refuses forged, conflicted, unstable and helper-directed inputs before any Git write', async t => {
  const f = await captureFixture();
  t.after(f.close);
  const selection = await f.select();
  const start = async (requestId: string) => result(await f.post('/task', { selection, requestId }));
  assert.equal((await f.post('/task', { selection, requestId: 'x', branch: 'main' })).status, 400);
  assert.equal((await f.post('/task', { selection: selection + 'x', requestId: 'x' })).status, 409);
  const objects = f.git('count-objects', '-v');
  f.save('main.py', 'uncommitted');
  f.git('config', 'filter.attack.clean', 'touch sentinel');
  f.save('.gitattributes', '*.py filter=attack');
  assert.equal((await start('filter')).status, 'held');
  f.git('config', '--unset', 'filter.attack.clean');
  f.git('config', 'include.path', 'helper');
  assert.equal((await start('include')).status, 'held');
  f.git('config', '--unset', 'include.path');
  f.save('.git/MERGE_HEAD', f.git('rev-parse', 'HEAD'));
  assert.equal((await start('merge')).status, 'held');
  unlinkSync(join(f.root, '.git/MERGE_HEAD'));
  f.save('main.py', "password='EXCLUDED_CANARY'");
  assert.equal((await start('secret')).status, 'held');
  let n = 0;
  f.save('main.py', 'clean');
  f.control.edit = () => f.save('main.py', 'editing' + ++n);
  assert.equal((await start('unstable')).status, 'changed');
  assert.equal(f.git('count-objects', '-v'), objects);
  assert.equal(f.git('for-each-ref', 'refs/studio'), '');
  assert.equal(existsSync(join(f.root, 'sentinel')), false);
  assert.deepEqual(f.calls, []);
  renameSync(f.root, join(f.base, 'moved'));
  mkdirSync(f.root);
  assert.equal((await f.post('/task', { selection, requestId: 'root' })).status, 409);
});

test('redirected worktree storage and alternates never receive a task', async t => {
  const f = await captureFixture();
  t.after(f.close);
  const selection = await f.select();
  const outside = join(f.base, 'outside');
  mkdirSync(outside);
  symlinkSync(outside, join(f.root, '.git/worktrees'), 'junction');
  const response = await f.post('/task', { selection, requestId: 'redirect' });
  assert.equal((await result(response)).status, 'held');
  assert.equal(f.git('for-each-ref', 'refs/studio'), '');
  assert.equal(existsSync(join(outside, 'work')), false);
  unlinkSync(join(f.root, '.git/worktrees'));
  writeFileSync(join(f.root, '.git/objects/info/alternates'), outside + '\n');
  assert.equal((await result(await f.post('/task', { selection, requestId: 'alternates' }))).status, 'held');
});

test('interrupted setup reconciles only exact effects and refuses a replaced workspace', async t => {
  const f = await captureFixture();
  t.after(f.close);
  const selection = await f.select();
  const retry = async () => result(await f.post('/task', { selection, requestId: 'same' }));
  const ok = await retry();
  assert.equal(ok.status, 'isolated');
  assert.ok(typeof ok.taskId === 'string');
  const folder = join(f.directory, 'tasks', ok.taskId);
  unlinkSync(join(folder, 'ready.json'));
  const before = f.git('worktree', 'list', '--porcelain');
  assert.deepEqual(await retry(), ok);
  assert.equal(f.git('worktree', 'list', '--porcelain'), before);
  assert.ok(existsSync(join(folder, 'ready.json')));
  renameSync(join(folder, 'work'), join(folder, 'moved'));
  mkdirSync(join(folder, 'work'));
  const replaced = f.git('worktree', 'list', '--porcelain');
  assert.equal((await retry()).status, 'held');
  assert.equal(f.git('worktree', 'list', '--porcelain'), replaced);
  assert.equal(existsSync(join(folder, 'work', '.git')), false);
});

test('host denial prevents setup and refuses the Studio store as a project', async t => {
  const f = await captureFixture();
  t.after(f.close);
  let chosen = f.root;
  const host = await startWorkspaceUiServer({
    port: 0,
    token,
    standalone: true,
    uc02TargetUrl: 'http://127.0.0.1:1',
    studio: { projects: { taskSetup: false, directory: f.directory, pick: async () => chosen } },
  });
  t.after(() => host.close());
  const post = (suffix: string, body: unknown) =>
    fetch(host.url + '/api/conversations/projects' + suffix, { method: 'POST', headers: { 'x-operator-token': token, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const selection = (await result(await post('', {}))).selection;
  const denied = await result(await post('/task', { selection, requestId: 'disabled' }));
  assert.equal(denied.status, 'denied');
  assert.equal(f.git('for-each-ref', 'refs/studio'), '');
  assert.equal(existsSync(join(f.directory, 'tasks')), false);
  chosen = join(f.directory, 'agent');
  f.git('worktree', 'add', '--detach', chosen);
  assert.equal((await post('', {})).status, 400);
});
