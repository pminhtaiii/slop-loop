import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { join } from 'node:path';
import { unlinkSync, mkdirSync, writeFileSync, symlinkSync, linkSync, readdirSync, readFileSync } from 'node:fs';

import { captureFixture } from './project-capture.fixture.ts';

test('private layered capture preserves saved work and binds concurrent requests and later replays', async t => {
  const f = await captureFixture();
  t.after(f.close);
  const selection = await f.select();
  f.save('main.py', 'staged');
  f.git('add', 'main.py');
  f.git('rm', '-q', 'a.py');
  unlinkSync(join(f.root, 'b.py'));
  f.save('main.py', 'working');
  f.save('notes.md', 'unrelated');
  f.save('test_new.py', 'assert True');
  const original = f.state();
  const request = { selection, requestId: 'one' };
  const prepare = () => f.post('/prepare', request);
  const [a, b] = await Promise.all([prepare(), prepare()]);
  assert.equal(a.status, 200);
  assert.deepEqual(await a.json(), { ok: true, result: { status: 'prepared' } });
  assert.equal(b.status, 200);
  assert.deepEqual(f.state(), original);
  f.save('main.py', 'later');
  assert.equal((await prepare()).status, 200);
  assert.equal(f.snapshots.length, 1);
  const [s] = f.snapshots;
  assert.ok(s);
  assert.equal(s.head, original[0]);
  assert.equal(s.base['main.py'], 'initial');
  assert.deepEqual(s.staged, { 'a.py': null, 'main.py': 'staged' });
  assert.deepEqual(s.working, { 'b.py': null, 'main.py': 'working', 'notes.md': 'unrelated' });
  assert.deepEqual(s.untracked, { 'test_new.py': 'assert True' });
  assert.ok(Object.isFrozen(s) && Object.isFrozen(s.working));
  assert.equal((await f.post('/prepare', request, 'other')).status, 409);
  assert.equal((await f.post('/prepare', { ...request, path: 'main.py' })).status, 400);
  assert.deepEqual(f.calls, []);
});

test('excludes protected files in every layer and never dispatches incomplete or unsafe inputs', async t => {
  const f = await captureFixture();
  t.after(f.close);
  const marker = 'EXCLUDED_CANARY';
  mkdirSync(join(f.root, 'node_modules'));
  for (const path of ['.env', 'node_modules/dep.py', 'credentials.json']) f.save(path, marker);
  f.save('.gitignore', 'ignored.py\n');
  f.git('add', '.');
  f.commit();
  f.save('.env', marker + ' staged');
  f.git('add', '.env');
  f.save('.env', marker + ' working');
  f.save('.env.local', marker);
  f.save('ignored.py', marker);
  f.git('config', 'core.fsmonitor', 'touch sentinel');
  f.git('config', 'filter.trap.clean', 'touch sentinel');
  f.save('.gitattributes', '*.py filter=trap');
  const selection = await f.select();
  let n = 0;
  const prepare = async (status = 'held') => {
    const original = f.state();
    const response = await f.post('/prepare', { selection, requestId: String(++n) });
    assert.deepEqual(await response.json(), { ok: true, result: { status } });
    assert.deepEqual(f.state(), original);
    assert.equal(f.snapshots.length, 1);
    assert.doesNotMatch(JSON.stringify(f.snapshots), /EXCLUDED_CANARY|ignored.py|node_modules/);
    assert.deepEqual(f.calls, []);
  };
  await prepare('prepared');
  f.save('main.py', "api_key = 'EXCLUDED_CANARY'");
  await prepare();
  f.save('main.py', 'safe');
  writeFileSync(join(f.root, 'test.py'), Buffer.from([0xff]));
  await prepare();
  f.save('test.py', "token = 'EXCLUDED_CANARY'");
  await prepare();
  f.save('test.py', marker.repeat(50000));
  await prepare();
  unlinkSync(join(f.root, 'test.py'));
  const external = join(f.base, 'external');
  mkdirSync(external);
  writeFileSync(join(external, 'data.py'), marker);
  linkSync(join(external, 'data.py'), join(f.root, 'test.py'));
  await prepare();
  unlinkSync(join(f.root, 'test.py'));
  symlinkSync(external, join(f.root, 'outside'), 'junction');
  await prepare();
  unlinkSync(join(f.root, 'outside'));
  if (process.platform !== 'win32') {
    execFileSync('mkfifo', [join(f.root, 'pipe.py')]);
    await prepare();
    unlinkSync(join(f.root, 'pipe.py'));
  }
  f.git('config', 'core.fsmonitor', 'false');
  unlinkSync(join(f.root, '.gitattributes'));
  f.save('main.py', 'password=EXCLUDED_CANARY');
  f.git('add', 'main.py');
  f.save('main.py', 'safe');
  await prepare();
  f.commit();
  f.git('add', 'main.py');
  await prepare();
  f.commit();
  const oid = f.git('rev-parse', 'HEAD:main.py');
  f.git('update-index', '--add', '--cacheinfo', '120000,' + oid + ',link.py');
  await prepare();
  f.git('update-index', '--force-remove', 'link.py');
  execFileSync('git', ['update-index', '--index-info'], { cwd: f.root, input: '0 ' + '0'.repeat(oid.length) + '\tmain.py\n100644 ' + oid + ' 2\tmain.py\n' });
  await prepare();
  for (const file of readdirSync(f.directory)) assert.doesNotMatch(readFileSync(join(f.directory, file), 'utf8'), /EXCLUDED_CANARY/);
});

test('one retry handles changing membership, content and index, then repeated drift holds', async t => {
  const f = await captureFixture();
  t.after(f.close);
  const selection = await f.select();
  let count = 0;
  let expected = f.state();
  f.control.edit = () => {
    if (++count === 1) {
      f.save('main.py', 'updated');
      f.save('test.py', 'new');
      f.git('add', 'main.py');
      f.save('main.py', 'final');
      expected = f.state();
    }
  };
  const prepare = async (requestId: string) => (await f.post('/prepare', { selection, requestId })).json();
  assert.deepEqual(await prepare('one'), { ok: true, result: { status: 'prepared' } });
  assert.equal(count, 2);
  assert.deepEqual(f.state(), expected);
  assert.equal(f.snapshots[0]?.staged['main.py'], 'updated');
  assert.equal(f.snapshots[0]?.working['main.py'], 'final');
  assert.equal(f.snapshots[0]?.untracked['test.py'], 'new');
  for (const edit of [
    () => f.save('added' + count + '.py', ''),
    () => f.save('main.py', String(count)),
    () => {
      f.save('a.py', String(count));
      f.git('add', 'a.py');
      f.save('a.py', 'initial');
    },
    () => f.save('.gitignore', 'hidden' + count),
  ]) {
    const before: number = count;
    f.control.edit = () => {
      count++;
      edit();
      expected = f.state();
    };
    assert.deepEqual(await prepare('hold' + before), { ok: true, result: { status: 'changed' } });
    assert.equal(count, before + 2);
    assert.deepEqual(f.state(), expected);
    assert.equal(f.snapshots.length, 1);
  }
  assert.deepEqual(f.calls, []);
});
