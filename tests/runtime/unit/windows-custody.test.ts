import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { custody } from '../../../src/foundation/docker-workspace-provisioning-records.ts';

test('Windows custody rereads each child ACL across overlapping checks and refuses new broad access', { skip: process.platform !== 'win32' }, async () => {
  const parent = await mkdtemp(join(tmpdir(), 'custody-'));
  try {
    const root = await mkdtemp(join(parent, 'private-'));
    // Protect the disposable parent before checking its child.
    const user = execFileSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' }).match(/S-1-[0-9-]+/u)?.[0];
    assert.ok(user);
    const acl = (...args: string[]) => execFileSync('icacls.exe', args, { windowsHide: true });
    acl(parent, '/inheritance:r', '/grant:r', '*' + user + ':(OI)(CI)F');
    await custody(root, true);
    const file = join(root, 'check.txt');
    await writeFile(file, 'fixture');
    await Promise.all([custody(root), custody(root)]);
    acl(file, '/grant', '*S-1-1-0:R');
    await assert.rejects(custody(root), /private-custody-unverified/);
    acl(file, '/remove:g', '*S-1-1-0');
    await custody(root);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});
