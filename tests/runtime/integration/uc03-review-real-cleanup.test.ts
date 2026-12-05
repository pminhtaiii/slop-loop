/** Controlled fixture isolation and workspace cleanup regressions; no provider calls. */
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { releaseReviewWorkspaces } from './uc03-review-real-stage.ts';
import { applyReviewDiff } from './uc03-review-real-fixtures.ts';
import { REVIEW_FILES, REVIEW_DIFFS, writeReviewRepository } from './uc03-review-real-diffs.ts';

test('fixture application is isolated from an enclosing Git checkout and verifies content', () => {
  const root = writeReviewRepository();
  try {
    assert.equal(spawnSync('git', ['init', '--quiet', root]).status, 0);
    const nested = join(root, 'nested');
    mkdirSync(nested);
    for (const [path, content] of Object.entries(REVIEW_FILES)) writeFileSync(join(nested, path), content);
    applyReviewDiff(nested, REVIEW_DIFFS.logic);
    assert.equal(readFileSync(join(nested, 'counter.py'), 'utf8'), 'def count_through(n):\n    return max(0, n - 1)\n');
    assert.equal(readFileSync(join(root, 'counter.py'), 'utf8'), REVIEW_FILES['counter.py']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('workspace release continues after failures and preserves the original stage error', async () => {
  const released: string[] = [];
  const failure = new Error('release failed');
  const inputs = ['first', 'second'].map(taskId => ({
    state: { taskId, workspaceId: 'workspace' },
    assembly: {
      workspaceManager: {
        releaseWorkspace: async (id: string) => {
          released.push(id);
          if (id === 'first') throw failure;
        },
      },
    },
  }));
  await assert.rejects(releaseReviewWorkspaces(inputs), error => error instanceof AggregateError && error.errors[0] === failure);
  assert.deepEqual(released, ['first', 'second']);
  const original = new Error('original stage failure');
  const earlier = new Error('prepare release failed');
  await releaseReviewWorkspaces(
    [
      {
        state: { taskId: 'preparation', workspaceId: 'workspace' },
        assembly: {
          workspaceManager: {
            releaseWorkspace: async () => {
              throw earlier;
            },
          },
        },
      },
    ],
    { error: original },
  );
  await assert.rejects(
    async () => {
      try {
        throw original;
      } finally {
        await releaseReviewWorkspaces(inputs, { error: original });
      }
    },
    error => error === original,
  );
  assert.deepEqual(Object.getOwnPropertyDescriptor(original, 'workspaceReleaseFailures')?.value, [earlier, failure]);
  assert.deepEqual(released, ['first', 'second', 'first', 'second']);
});

test('fixture write failure removes its temporary repository and rethrows the original error', t => {
  const original = new Error('fixture write failed');
  const write = fs.writeFileSync;
  let root = '';
  let writes = 0;
  t.mock.method(fs, 'writeFileSync', (...args: Parameters<typeof write>) => {
    root = String(args[0]).replace(/[\\/][^\\/]+$/, '');
    if (++writes === 2) throw original;
    return write(...args);
  });
  syncBuiltinESMExports();
  try {
    assert.throws(
      () => writeReviewRepository(),
      error => error === original,
    );
    assert.equal(writes, 2);
    assert.equal(fs.existsSync(root), false);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});
