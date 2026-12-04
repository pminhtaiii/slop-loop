/** Opt-in real Docker proof: actual unified diffs apply and preserve the fixture's Python tests. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import test from 'node:test';
import { REVIEW_DIFFS, writeReviewRepository } from './uc03-review-real-diffs.ts';
import { applyReviewDiff } from './uc03-review-real-fixtures.ts';
for (const candidate of ['initial', 'good', 'repaired'] as const)
  test(`real Docker reviewer fixture: ${candidate}`, { skip: process.env['UC03_BASELINE_REAL_DOCKER'] !== '1' }, () => {
    const root = writeReviewRepository();
    try {
      if (candidate !== 'initial') applyReviewDiff(root, REVIEW_DIFFS[candidate]);
      const result = spawnSync(
        'docker',
        [
          'run',
          '--rm',
          '--network',
          'none',
          '--read-only',
          '--tmpfs',
          '/tmp',
          '--env',
          'PYTHONDONTWRITEBYTECODE=1',
          '--env',
          'PYTHONPATH=/workspace/repo',
          '--mount',
          `type=bind,source=${root},target=/workspace/repo,readonly`,
          '--workdir',
          '/workspace/repo',
          '--entrypoint',
          'pytest',
          'uc03-pytest:real-tier',
          '-q',
          '-p',
          'no:cacheprovider',
          'test_counter.py',
        ],
        { encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 65536 },
      );
      assert.equal(result.status, 0, `${result.error?.message ?? ''}\n${result.stdout}\n${result.stderr}`);
      assert.match(result.stdout, new RegExp(`${candidate === 'initial' ? 1 : candidate === 'good' ? 2 : 3} passed`));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
