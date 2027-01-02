import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runtimeRoute } from '../../scripts/ci/runtime-route.mjs';
import { runtimeTestFiles } from '../../scripts/ci/test-selection.mjs';
import { relevant, protectedChanges } from '../../scripts/ci/e2e-policy.mjs';
import { runtimeTestArgs } from '../../scripts/ci/run-runtime-tests.mjs';
import * as worker from '../../scripts/ci/runtime-worker.mjs';

const prose = 'docs/studio-docker-performance.md';
const policy = 'scripts/ci/runtime-route.mjs';
const smoke = 'dist/tests/runtime/bootstrap.test.js';
const other = 'dist/tests/runtime/unit/other.test.js';
const files = [smoke, other];

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'runtime-route-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  mkdirSync(join(cwd, 'scripts/ci'), { recursive: true });
  mkdirSync(join(cwd, 'docs'));
  copyFileSync(policy, join(cwd, policy));
  const write = (path, content) => writeFileSync(join(cwd, path), content);
  function commit(staged = false) {
    if (!staged) git('add', '.');
    git('-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-qm', 'revision');
    return git('rev-parse', 'HEAD');
  }
  write(prose, 'Original');
  const base = commit();
  write(prose, 'Revised');
  const env = { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'pull_request', BASE_SHA: base, HEAD_SHA: commit(), RUNTIME_SHADOW_SELECTION: 'true' };
  const route = (changes = {}, inventory = files) => runtimeRoute(inventory, { cwd, env: { ...env, ...changes } });
  return { git, commit, route, write, cwd, env };
}

test('base selector vetoes a candidate that always requests smoke', t => {
  const { write, commit, cwd, env, route } = fixture(t);
  const directory = mkdtempSync(join(tmpdir(), 'base-selector-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const trusted = join(directory, 'base.mjs');
  writeFileSync(trusted, execFileSync('git', ['show', env.BASE_SHA + ':' + policy], { cwd }));
  const classify = () => execFileSync(process.execPath, [trusted], { cwd, env: { ...process.env, ...env }, encoding: 'utf8' }).trim();
  const reduced = route();
  assert.equal(classify(), 'smoke');
  assert.equal(worker.confirmRoute(files, reduced, 'smoke').mode, 'smoke');
  write(policy, 'export function runtimeRoute(){return ' + JSON.stringify(reduced) + '}');
  env.HEAD_SHA = commit();
  assert.equal(classify(), 'full');
  for (const decision of [classify(), undefined, 'invalid']) {
    assert.deepEqual(worker.confirmRoute(files, reduced, decision).selected, files);
  }
  assert.equal(worker.confirmRoute(files, route(), 'smoke').mode, 'full');
});

test('only the opted-in prose PR selects bootstrap and discloses all omissions', t => {
  const { route } = fixture(t);
  const plan = route();
  assert.equal(plan.mode, 'smoke');
  assert.deepEqual(plan.selected, [smoke]);
  assert.deepEqual(plan.omitted, [other]);
  assert.match(plan.reason, /studio-docker-performance/);
  for (const changes of [
    { GITHUB_ACTIONS: undefined },
    { GITHUB_EVENT_NAME: 'push' },
    { GITHUB_EVENT_NAME: 'workflow_dispatch' },
    { RUNTIME_SHADOW_SELECTION: undefined },
    { BASE_SHA: '0'.repeat(40) },
    { BASE_SHA: undefined },
  ]) {
    const reference = route(changes);
    assert.equal(reference.mode, 'full');
    assert.deepEqual(reference.selected, files);
    assert.deepEqual(reference.omitted, []);
    assert.notDeepEqual(plan.selected, reference.selected);
  }
  assert.throws(() => route({ HEAD_SHA: '1'.repeat(40) }), /candidate/);
  assert.throws(() => route({}, [other]), /bootstrap/);
  assert.throws(() => runtimeTestFiles(['tests/runtime/bootstrap.test.ts', 'tests/runtime/unit/other.test.ts'], [smoke]), /missing emitted.*other/);
});

test('mixed paths, changes to policy and moves outside the allowlist keep the full inventory', t => {
  const { git, route, commit, env } = fixture(t);
  assert.equal(route({ BASE_SHA: env.HEAD_SHA }).mode, 'full');
  const blob = git('rev-parse', 'HEAD:' + prose);
  for (const [path, studio, approval] of [
    ['src/example.ts', true, false],
    ['tests/e2e/journey.ts', true, true],
    [policy, false, false],
    ['docs/other.md', false, false],
  ]) {
    git('read-tree', env.HEAD_SHA);
    git('update-index', '--add', '--cacheinfo', '100644,' + blob + ',' + path);
    if (path === 'docs/other.md') git('update-index', '--force-remove', prose);
    const head = commit(true);
    assert.equal(route({ HEAD_SHA: head }).mode, 'full');
    assert.equal(relevant([prose, path]), studio);
    assert.equal(protectedChanges(['M', path]).length > 0, approval);
  }
});

test('mode changes, symlinks and non-text blobs cannot select smoke', t => {
  const { git, route, write, commit, env } = fixture(t);
  const blob = git('rev-parse', 'HEAD:' + prose);
  for (const mode of ['100755', '120000']) {
    git('update-index', '--cacheinfo', [mode, blob, prose].join(','));
    assert.equal(route({ HEAD_SHA: commit(true) }).mode, 'full');
  }
  write(prose, Buffer.from([255, 0]));
  assert.equal(route({ HEAD_SHA: commit() }).mode, 'full');
  assert.throws(() => route({ HEAD_SHA: env.BASE_SHA }), /candidate/);
});

test('a failing selected bootstrap exits nonzero and identifies the failing case', t => {
  const { route, cwd, write } = fixture(t);
  mkdirSync(join(cwd, 'dist/tests/runtime'), { recursive: true });
  write(smoke, "require('node:test')('bootstrap failure',()=>{throw Error('fixture failure')})");
  const result = spawnSync(process.execPath, runtimeTestArgs(route().selected, 'smoke.xml'), { cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /bootstrap failure/);
});
