/** Validate the reviewed inventory against tracked paths, independently of runner selection. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { matchesGlob } from 'node:path';

const config = 'config/assurance-inventory.json';
const triggers = {
  intake: ['.github/workflows/studio-intake.yml', 'src/cli/workspace-ui.ts', 'src/runtime/{studio,thread,issue,workspace-ui}-*.ts', 'tests/runtime/integration/{live-pause,live-reopen,studio-}*'],
  review: ['.github/workflows/studio-review.yml', 'src/runtime/{task,project}-*.ts', 'src/foundation/review*.ts', 'src/uc06/**', 'tests/runtime/integration/task-review*'],
  thread: [
    'scripts/ci/**',
    'tests/assurance/**',
    'docker/**',
    'tsconfig*.json',
    '.github/workflows/**',
    'src/**',
    'tests/runtime/**',
    'tests/e2e/**',
    'scripts/e2e/**',
    'package.json',
    'pnpm-*.yaml',
    'config/**',
  ],
};

export function audit(rows, base, files) {
  const paths = new Set(rows.map(row => row.path));
  const tracked = new Set(files);
  assert.equal(paths.size, rows.length, 'Duplicate inventory entry');
  for (const path of files) {
    if (/browser(?:[-._][\w.-]+)?\.[cm]?[jt]sx?$/i.test(path) || /^tests\/assurance\/(?:repair|answers)\.mjs$/.test(path)) {
      assert.ok(paths.has(path), 'Unclassified browser script');
    }
  }
  for (const { path, job, ids, when, owner, reason } of rows) {
    assert.ok(tracked.has(path) && /^tests\/[\w./-]+$/.test(path), 'Stale or invalid inventory entry');
    if (job === 'excluded') {
      assert.ok(
        [owner, reason].every(s => typeof s === 'string' && /^[\w .-]{2,120}$/.test(s) && s.trim()),
        'Missing exclusion justification',
      );
      continue;
    }
    assert.ok(['core', 'integration', 'additional', 'assurance-repair', 'assurance-answers'].includes(job), 'Unknown job');
    assert.ok(Array.isArray(ids) && ids.length && ids.every(id => typeof id === 'string' && /^[\w-]+$/.test(id)) && new Set(ids).size === ids.length, 'Invalid scenario IDs');
    assert.ok(when === undefined || (job === 'additional' && Object.hasOwn(triggers, when)), 'Invalid conditional trigger');
  }
  for (const entry of base)
    assert.deepEqual(
      rows.find(row => row.path === entry.path),
      entry,
      'Removed or changed base coverage',
    );
}

export function matchesTrigger(name, changes) {
  return changes.some(path => triggers[name].some(pattern => matchesGlob(path, pattern)));
}

export function applies(row, changes) {
  return (
    row.job !== 'excluded' &&
    (!row.when ||
      changes.some(
        path =>
          path === row.path ||
          /^(?:config\/assurance-|scripts\/ci\/assurance-|\.github\/workflows\/(?:end-to-end|assurance-))/.test(path) ||
          triggers[row.when].some(pattern => matchesGlob(path, pattern)),
      ))
  );
}

export const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trimEnd();

export function readPlan(base, head) {
  const files = git('ls-files', '-z').split('\0').filter(Boolean);
  const rows = JSON.parse(readFileSync(config, 'utf8'));
  const previous = base && git('ls-tree', '--name-only', base, '--', config) ? JSON.parse(git('show', base + ':' + config)) : [];
  audit(rows, previous, files);
  const changes = base ? git('diff', '--no-renames', '--name-only', '-z', base + '...' + head, '--').split('\0') : [config];
  return { rows, changes };
}
