import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { withProfileLock } from '../../../src/runtime/project-profile-lock.ts';
import { initialization } from './task-initialize.fixture.ts';

for (const stop of ['', 'refs']) {
  test('an explicit retry resumes unchanged Git setup interrupted before ' + (stop || '.git'), async t => {
    const f = await initialization();
    t.after(f.close);
    f.save('main.py', 'original');
    const { selection } = await f.post('', {});
    const marker = join(f.root, '.git');
    const mkdir = fs.mkdir;
    const fail = t.mock.method(fs, 'mkdir', async (...args: Parameters<typeof mkdir>) => {
      if (args[0] === join(marker, stop)) throw Error('interrupted');
      return mkdir(...args);
    });
    syncBuiltinESMExports();
    try {
      assert.equal((await f.post('/task', { selection, requestId: 'start' })).status, 'held');
    } finally {
      fail.mock.restore();
      syncBuiltinESMExports();
    }
    assert.equal(existsSync(marker), !!stop);
    const retry = { selection: await f.reload(), requestId: 'retry' };
    await f.request('projects/prepare', retry);
    assert.equal(existsSync(join(marker, 'HEAD')), false);
    f.save('main.py', 'different');
    assert.doesNotMatch(await (await f.request('projects/task', retry)).text(), /isolated/u);
    assert.equal(existsSync(join(marker, 'HEAD')), false);
    f.save('main.py', 'original');
    if (stop) {
      f.save('.git/objects/foreign', 'untouched');
      assert.doesNotMatch(await (await f.request('projects/task', retry)).text(), /isolated/u);
      assert.equal(readFileSync(join(marker, 'objects', 'foreign'), 'utf8'), 'untouched');
      assert.equal(existsSync(join(marker, 'refs')), false);
      await fs.unlink(join(marker, 'objects', 'foreign'));
    }
    assert.equal((await f.post('/task', retry)).status, 'isolated');
    assert.equal(f.git('symbolic-ref', 'HEAD'), 'refs/heads/main');
    assert.deepEqual(f.calls, []);
  });
}

test('process exit releases the profile and initialization writer lock', async t => {
  const f = await initialization();
  t.after(f.close);
  f.save('main.py', 'original');
  await f.post('', {});
  const profile = (await fs.readdir(f.directory)).find(file => file.endsWith('.json'));
  assert.ok(profile);
  await withProfileLock(join(f.directory, profile), async () => {
    assert.equal((await f.request('projects', {})).status, 400);
  });
  const module = new URL('../../../src/runtime/project-profile-lock.' + (import.meta.url.endsWith('.ts') ? 'ts' : 'js'), import.meta.url);
  execFileSync(
    process.execPath,
    ['--input-type=module', '-e', 'const {withProfileLock}=await import(process.argv[1]); await withProfileLock(process.argv[2],async()=>process.exit(0))', module.href, join(f.directory, profile)],
    { windowsHide: true },
  );
  assert.ok((await f.post('', {})).selection);
});
