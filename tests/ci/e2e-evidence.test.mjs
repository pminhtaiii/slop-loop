import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { select } from '../../scripts/e2e/journeys.mjs';

test('a successful run on another PR with the same SHA cannot authorize completion', async () => {
  const { currentRun } = await import('../../scripts/agents/e2e-completion.mjs');
  const pr = { number: 8, head: { ref: 'feature', sha: 'abc' }, base: { ref: 'main' } };
  const run = { path: '.github/workflows/end-to-end.yml', pull_requests: [pr] };
  assert.equal(currentRun([run], pr), run);
  for (const other of [
    { ...pr, number: 7 },
    { ...pr, base: { ref: 'development' } },
    { ...pr, head: { ref: 'other', sha: 'abc' } },
  ]) {
    assert.equal(currentRun([{ ...run, pull_requests: [other] }], pr), undefined);
  }
});

test('tier reports require each passing journey from that tier', async () => {
  const { assertReport } = await import('../../scripts/ci/e2e-evidence.mjs');
  const report = tier => {
    const results = select(['--tier', tier]).map(({ path, ids }) => ({ path, ids, code: 0, status: 'passed', elapsedMs: 5 }));
    return { planned: results.length, results };
  };
  assertReport('core', report('core'));
  for (const invalid of [undefined, report('smoke'), report('integration')]) assert.throws(() => assertReport('core', invalid));
  const partial = report('core');
  partial.results.pop();
  assert.throws(() => assertReport('core', partial));
  const failed = report('integration');
  failed.results[0].status = 'failed';
  assert.throws(() => assertReport('integration', failed));
});

test('staged package edits protect existing E2E commands but allow unrelated changes', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'e2e-scripts-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd });
  git('init', '-q');
  const stage = command => {
    writeFileSync(join(cwd, 'package.json'), JSON.stringify({ scripts: { 'test:e2e:core': command }, version: '2' }));
    git('add', 'package.json');
    return spawnSync(process.execPath, [resolve('scripts/ci/e2e-policy.mjs'), 'staged'], { cwd, encoding: 'utf8' });
  };
  assert.equal(stage('core').status, 0);
  git('-c', 'user.email=test@example.org', '-c', 'user.name=test', 'commit', '-qm', 'seed');
  assert.match(stage('smoke').stderr, /permission/);
  assert.match(stage(undefined).stderr, /permission/);
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ scripts: { 'test:e2e:core': 'core' }, version: '3' }));
  git('add', 'package.json');
  assert.equal(spawnSync(process.execPath, [resolve('scripts/ci/e2e-policy.mjs'), 'staged'], { cwd }).status, 0);
});
