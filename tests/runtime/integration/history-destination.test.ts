import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { directoryId } from '../../../src/runtime/task-state.ts';
import { withHistoryDestination } from '../../../src/runtime/task-history-destination.ts';

test('Git cannot write to a replacement repository after the destination identity check', async t => {
  const base = mkdtempSync(join(tmpdir(), 'history-anchor-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'checkout');
  const admin = join(root, '.git');
  const displaced = join(root, 'old');
  mkdirSync(root);
  const init = () => execFileSync('git', ['init', '--bare', '-q', admin], { windowsHide: true });
  init();
  const identity = [await directoryId(root), await directoryId(admin)].join(':');
  const destination = { root, admin, identity };
  await withHistoryDestination(destination, async directory => {
    if (process.platform === 'win32') {
      assert.throws(() => renameSync(admin, displaced), { code: /^(EPERM|EBUSY|EACCES)$/ });
    } else {
      renameSync(admin, displaced);
      init();
    }
    execFileSync('git', ['--git-dir=' + directory, 'symbolic-ref', 'refs/heads/import-probe', 'refs/heads/main'], { windowsHide: true });
  });
  if (process.platform === 'win32') {
    renameSync(admin, displaced);
    init();
  }
  assert.equal(existsSync(join(displaced, 'refs/heads/import-probe')), true);
  assert.equal(existsSync(join(admin, 'refs/heads/import-probe')), false);
  let opened = false;
  await assert.rejects(
    withHistoryDestination(destination, async () => {
      opened = true;
    }),
  );
  assert.equal(opened, false);
});
