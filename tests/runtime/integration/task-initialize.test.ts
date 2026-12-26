import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync, renameSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { initialization } from './task-initialize.fixture.ts';

test('opening and preparing saved code leave Git absent until authorized repair, then restart reuses the unborn repository', async t => {
  const f = await initialization();
  t.after(f.close);
  f.save('main.py', 'original');
  f.save('.gitignore', 'ignored.py\n');
  f.save('ignored.py', 'EXCLUDED');
  f.save('.env', 'EXCLUDED');
  const marker = join(f.root, '.git');
  await f.post('', {});
  assert.equal(existsSync(marker), false);
  const selection = await f.reload();
  assert.equal((await f.post('/prepare', { selection, requestId: 'prepare' })).status, 'prepared');
  assert.equal(existsSync(marker), false);
  const first = await f.post('/task', { selection, requestId: 'repair' });
  assert.equal(first.status, 'isolated');
  assert.equal(first.changedFiles, 0);
  assert.match(f.git('symbolic-ref', 'HEAD'), /^refs\/heads\//);
  assert.equal(f.git('for-each-ref', 'refs/heads'), '');
  assert.equal(f.git('ls-files', '--stage'), '');
  assert.equal(readFileSync(join(f.root, 'main.py'), 'utf8'), 'original');
  const ref = 'refs/studio/' + first.taskId + '/baseline';
  assert.equal(f.git('ls-tree', '--name-only', ref), 'main.py');
  assert.equal(f.git('show', ref + ':main.py'), 'original');
  const resumed = await f.post('/task', { selection: await f.reload(), requestId: 'repair' });
  assert.deepEqual(resumed, first);
  assert.equal(f.git('worktree', 'list', '--porcelain').match(/^worktree /gmu)?.length, 2);
  assert.deepEqual(f.calls, []);
});

test('a pre-existing unborn branch retains its name, config and staged work', async t => {
  const f = await initialization();
  t.after(f.close);
  f.git('init', '-q', '-b', 'work');
  f.save('main.py', 'staged');
  f.git('add', 'main.py');
  f.save('main.py', 'saved');
  const state = () => ['config', 'HEAD', 'index'].map(name => readFileSync(join(f.root, '.git', name)));
  const before = state();
  const { selection } = await f.post('', {});
  const result = await f.post('/task', { selection, requestId: 'existing' });
  assert.equal(result.status, 'isolated');
  assert.equal(f.git('show', 'refs/studio/' + result.taskId + '/baseline:main.py'), 'saved');
  assert.equal(f.git('show', ':main.py'), 'staged');
  assert.equal(f.git('symbolic-ref', 'HEAD'), 'refs/heads/work');
  assert.deepEqual(state(), before);
});
test('empty, enclosing, broken and inaccessible Git metadata never invite setup', async t => {
  const f = await initialization();
  t.after(f.close);
  const refused = async () => assert.equal((await f.request('projects', {})).status, 400);
  const marker = join(f.root, '.git');
  await refused();
  f.save('main.py', 'existing');
  f.git('init', '-q', f.base);
  await refused();
  assert.equal(existsSync(marker), false);
  f.save('.git', 'gitdir: ../missing\n');
  await refused();
  assert.equal(readFileSync(marker, 'utf8'), 'gitdir: ../missing\n');
  renameSync(marker, join(f.root, '.marker'));
  f.git('init', '-q', '-b', 'work');
  f.save('.git/refs/heads/work', 'f'.repeat(40) + '\n');
  await refused();
  f.save('.git/HEAD', 'broken');
  await refused();
  assert.equal(readFileSync(join(marker, 'HEAD'), 'utf8'), 'broken');
  assert.deepEqual(f.calls, []);
});
test('competition preserves a single initialized repository and rejects replacement', async t => {
  const f = await initialization();
  t.after(f.close);
  f.save('main.py', 'existing');
  const { selection } = await f.post('', {});
  const start = () => f.request('projects/task', { selection, requestId: 'same' });
  const results = await Promise.all([start(), start()]);
  const bodies = await Promise.all(results.map(async r => r.text()));
  assert.ok(bodies.some(s => s.includes('"isolated"')));
  const config = readFileSync(join(f.root, '.git', 'config'));
  assert.equal(f.git('worktree', 'list', '--porcelain').match(/^worktree /gmu)?.length, 2);
  assert.equal((await f.post('/task', { selection, requestId: 'same' })).status, 'isolated');
  assert.deepEqual(readFileSync(join(f.root, '.git', 'config')), config);
  renameSync(join(f.root, '.git'), join(f.base, 'saved-git'));
  assert.equal((await start()).status, 409);
  assert.equal(existsSync(join(f.root, '.git')), false);
  f.git('init', '-q', '-b', 'manual');
  assert.equal((await start()).status, 409);
  assert.equal(f.git('symbolic-ref', 'HEAD'), 'refs/heads/manual');
  assert.deepEqual(f.calls, []);
});
test('foreign metadata introduced during capture cannot be claimed or initialized', async t => {
  const f = await initialization();
  t.after(f.close);
  f.save('main.py', 'existing');
  const { selection } = await f.post('', {});
  const marker = join(f.root, '.git');
  f.control.beforeCompare = () => symlinkSync(f.directory, marker, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal((await f.post('/task', { selection, requestId: 'intercepted' })).status, 'held');
  assert.equal(existsSync(join(f.directory, 'HEAD')), false);
  assert.equal(existsSync(join(f.directory, 'objects')), false);
  assert.equal((await f.request('projects', {})).status, 400);
  assert.deepEqual(f.calls, []);
});
test('a restart after repository initialization reuses the original metadata without a duplicate worktree', async t => {
  const f = await initialization();
  t.after(f.close);
  f.save('main.py', 'existing');
  const marker = join(f.root, '.git');
  const { selection } = await f.post('', {});
  f.control.beforeCompare = () => {
    if (existsSync(marker)) throw Error('interrupt');
  };
  assert.equal((await f.post('/task', { selection, requestId: 'retry' })).status, 'held');
  const prior = readFileSync(join(marker, 'config'));
  assert.equal(f.git('for-each-ref'), '');
  f.control.beforeCompare = () => undefined;
  const resumed = await f.post('/task', { selection: await f.reload(), requestId: 'retry' });
  assert.equal(resumed.status, 'isolated');
  assert.deepEqual(readFileSync(join(marker, 'config')), prior);
  assert.equal(f.git('worktree', 'list', '--porcelain').match(/^worktree /gmu)?.length, 2);
  assert.deepEqual(f.calls, []);
});
test('policy denial, protected input and empty source never initialize Git', async t => {
  for (const allowed of [false, true]) {
    const f = await initialization(allowed);
    t.after(f.close);
    f.save('main.py', allowed ? 'password="CREDENTIAL"' : 'ordinary');
    const { selection } = await f.post('', {});
    assert.equal((await f.post('/task', { selection, requestId: 'one' })).status, allowed ? 'held' : 'denied');
    if (allowed) {
      f.save('main.py', '');
      assert.equal((await f.post('/task', { selection, requestId: 'two' })).status, 'held');
    }
    assert.equal(existsSync(join(f.root, '.git')), false);
    assert.deepEqual(f.calls, []);
  }
});
