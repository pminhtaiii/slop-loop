import assert from 'node:assert/strict';
import { test } from 'node:test';
import { syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { checkpointFixture } from './task-checkpoint.fixture.ts';

for (const record of ['retire.intent.json', 'retired.json']) {
  test('a short write never publishes partial ' + record, async t => {
    const f = await checkpointFixture(async () => undefined);
    t.after(f.close);
    const key = await f.start();
    const folder = join(f.directory, 'tasks', key.taskId);
    const { revision } = await f.post('/retire', key);
    const request = { ...key, discard: revision };
    const original = fs.writeFile;
    const fault = t.mock.method(fs, 'writeFile', async (...args: Parameters<typeof original>) => {
      const [file, data, options] = args;
      if (typeof data === 'string' && data.startsWith(record === 'retire.intent.json' ? '{"plan":' : '{"summary":')) {
        await original(file, '{', options);
        throw Error('simulated short write');
      }
      return original(...args);
    });
    syncBuiltinESMExports();
    try {
      assert.equal((await f.post('/retire', request)).status, 'held');
      assert.equal(existsSync(join(folder, record)), false);
    } finally {
      fault.mock.restore();
      syncBuiltinESMExports();
    }
    assert.equal((await f.post('/retire', request)).status, 'retired');
  });
}
for (const missing of ['file', 'workspace']) {
  test('retry after losing a ' + missing + ' removes only unchanged owned remnants', async t => {
    const f = await checkpointFixture(async () => undefined);
    t.after(f.close);
    const key = await f.start();
    const folder = join(f.directory, 'tasks', key.taskId);
    const work = join(folder, 'work');
    const admin = join(f.root, '.git', 'worktrees', 'work');
    const { revision } = await f.post('/retire', key);
    const original = fs.rename;
    const interrupted = t.mock.method(fs, 'rename', async (...args: Parameters<typeof original>) => {
      await original(...args);
      if (args[1] === join(folder, 'retire.intent.json')) throw Error('interrupted after cleanup journal');
    });
    syncBuiltinESMExports();
    try {
      assert.equal((await f.post('/retire', { ...key, discard: revision })).status, 'held');
      assert.ok(existsSync(join(folder, 'retire.intent.json')));
    } finally {
      interrupted.mock.restore();
      syncBuiltinESMExports();
    }
    if (missing === 'file') await fs.unlink(join(work, 'main.py'));
    else await fs.rename(work, join(folder, 'removed'));
    const root = missing === 'file' ? work : admin;
    const extra = join(root, 'foreign');
    await fs.writeFile(extra, 'preserve');
    assert.equal((await f.post('/retire', key)).status, 'held');
    assert.equal(await fs.readFile(extra, 'utf8'), 'preserve');
    await fs.unlink(extra);
    const path = join(root, missing === 'file' ? 'notes.md' : 'HEAD');
    const originalBytes = await fs.readFile(path);
    await fs.writeFile(path, 'changed');
    assert.equal((await f.post('/retire', key)).status, 'held');
    assert.equal(await fs.readFile(path, 'utf8'), 'changed');
    await fs.writeFile(path, originalBytes);
    const result = await f.post('/retire', key);
    assert.equal(result.outcome, 'discarded');
    assert.equal(existsSync(work), false);
    assert.equal(existsSync(admin), false);
    assert.equal(f.git('for-each-ref', 'refs/studio'), '');
    assert.deepEqual(await f.post('/recover', key), result);
  });
}

test('initial cleanup holds when an unrecorded file appears during journal publication', async t => {
  const f = await checkpointFixture(async () => undefined);
  t.after(f.close);
  const key = await f.start();
  const folder = join(f.directory, 'tasks', key.taskId);
  const foreign = join(folder, 'work', 'extra.py');
  const { revision } = await f.post('/retire', key);
  const rename = fs.rename;
  const fault = t.mock.method(fs, 'rename', async (...args: Parameters<typeof rename>) => {
    await rename(...args);
    if (args[1] === join(folder, 'retire.intent.json')) await fs.writeFile(foreign, 'keep this');
  });
  syncBuiltinESMExports();
  try {
    const result = await f.post('/retire', { ...key, discard: revision });
    assert.equal(existsSync(foreign), true);
    assert.equal(result.status, 'held');
    assert.equal(await fs.readFile(foreign, 'utf8'), 'keep this');
  } finally {
    fault.mock.restore();
    syncBuiltinESMExports();
  }
});
