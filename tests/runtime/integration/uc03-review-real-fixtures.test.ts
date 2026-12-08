/** Exercises fixture preparation with real local Git only; retains disposable roots for diagnosis. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { REVIEW_FILES } from './uc03-review-real-diffs.ts';
import { applyReviewDiff, prepareReviewFixtures, REVIEW_ENTRIES } from './uc03-review-real-fixtures.ts';

interface Catalog {
  catalog: { caseId: string; fixturePath: string; fixtureDigest: string; initialRepositoryDigest: string }[];
}

test('long destinations preserve every short-path fixture byte and catalog binding', async t => {
  const root = mkdtempSync(join(tmpdir(), 'uc03-fixture-paths-'));
  t.diagnostic(`Retained disposable fixtures: ${root}`);
  const short = join(root, 'short');
  const shortCatalogPath = await prepareReviewFixtures(short);
  const shortCatalog = JSON.parse(readFileSync(shortCatalogPath, 'utf8')) as Catalog;
  assert.deepEqual(
    shortCatalog.catalog.map(entry => entry.caseId),
    REVIEW_ENTRIES.map(name => `C14-${name}`),
  );

  const long = join(root, 'x'.repeat(224 - join(root, 'good', 'repository').length - 1));
  const repository = join(long, 'good', 'repository');
  assert.equal(repository.length, 224);
  assert.ok(join(repository, '.git', 'hooks', 'fsmonitor-watchman.sample').length > 260);
  if (process.platform === 'win32') {
    const control = join(root, 'control', 'x'.repeat(224 - join(root, 'control').length - 1));
    mkdirSync(control, { recursive: true });
    const refused = spawnSync('git', ['-c', 'core.longpaths=false', 'init', '--quiet', control], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    assert.equal(refused.error, undefined);
    assert.equal(refused.status, 128, 'control crosses the observed Git template boundary');
    assert.match(refused.stderr, /Filename too long/);
    t.diagnostic(`Windows control repository length ${control.length}; init status ${refused.status}`);
  }

  const longCatalogPath = await prepareReviewFixtures(long);
  const longCatalog = JSON.parse(readFileSync(longCatalogPath, 'utf8')) as Catalog;
  assert.equal(longCatalog.catalog.length, shortCatalog.catalog.length);
  for (const [index, entry] of longCatalog.catalog.entries()) {
    const expected = shortCatalog.catalog[index];
    assert.ok(expected);
    const name = REVIEW_ENTRIES[index];
    assert.ok(name);
    assert.deepEqual(entry, { ...expected, fixturePath: join(long, name, 'fixture.json') });
    assert.deepEqual(readFileSync(entry.fixturePath), readFileSync(expected.fixturePath), 'task bytes and revision digest stay identical');
    for (const path of Object.keys(REVIEW_FILES)) {
      assert.deepEqual(readFileSync(join(long, name, 'repository', path)), readFileSync(join(short, name, 'repository', path)));
    }
    const config = readFileSync(join(long, name, 'repository', '.git', 'config'), 'utf8');
    assert.doesNotMatch(config, /longpaths|autocrlf/i, 'per-command options are not persisted');
  }
  assert.equal(readFileSync(join(long, 'good', 'repository', 'counter.py'), 'utf8'), 'def count_through(n):\n    return max(0, n)\n');
  const retained = readFileSync(longCatalogPath);
  await assert.rejects(prepareReviewFixtures(long), { code: 'EEXIST' });
  assert.deepEqual(readFileSync(longCatalogPath), retained, 'repeat preparation refuses without overwriting catalog');
});

test('Git init and apply failures expose only stable allowlisted errors', t => {
  const root = mkdtempSync(join(tmpdir(), 'uc03-fixture-refusal-'));
  t.diagnostic(`Retained disposable refusals: ${root}`);
  const blocked = join(root, 'private-endpoint-credential-sentinel');
  writeFileSync(blocked, 'do not overwrite\n', { flag: 'wx' });
  assert.throws(() => applyReviewDiff(blocked, ''), { message: 'REVIEW_REPOSITORY_INIT_FAILED' });
  assert.equal(readFileSync(blocked, 'utf8'), 'do not overwrite\n');

  const repository = join(root, 'repository');
  mkdirSync(repository);
  for (const [path, text] of Object.entries(REVIEW_FILES)) writeFileSync(join(repository, path), text, { flag: 'wx' });
  const invalid = '--- a/private-endpoint-credential-sentinel\n+++ b/private-endpoint-credential-sentinel\n@@ -1 +1 @@\n-absent\n+unexpected\n';
  assert.throws(() => applyReviewDiff(repository, invalid), { message: 'REVIEW_DIFF_NOT_APPLICABLE' });
  for (const [path, text] of Object.entries(REVIEW_FILES)) assert.equal(readFileSync(join(repository, path), 'utf8'), text);
});
