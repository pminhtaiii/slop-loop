import assert from 'node:assert/strict';
import { test } from 'node:test';
import { partitions } from '../../scripts/ci/runtime-partitions.mjs';

test('longest first with median for new files, path and worker tie breaks', () => {
  const table = { version: 1, weights: { a: 20, b: 4, c: 4, d: 6 } };
  assert.deepEqual(partitions(['c', 'd', 'a', 'new', 'b'], table), [['a'], ['d', 'c'], ['new', 'b']]);
});

import { verifyReports } from '../../scripts/ci/runtime-receipts.mjs';

test('swapping valid XML and hashes across workers cannot preserve per-worker coverage', () => {
  const selected = ['a', 'b', 'c'].map(name => 'dist/tests/runtime/unit/' + name + '.test.js');
  const plan = { mode: 'full', selected };
  const reports = partitions(selected).map((files, index) => {
    const xml = '<testsuites><testcase file="/runner/' + files[0] + '" name="ok"/></testsuites>';
    const reportHash = createHash('sha256').update(xml).digest('hex');
    return { xml, receipt: { ...plan, index, files, completed: files, status: 0, reportHash } };
  });
  assert.equal(verifyReports(plan, reports, 'success').cases.length, 3);
  const [a, b] = reports;
  [a.xml, b.xml] = [b.xml, a.xml];
  [a.receipt.reportHash, b.receipt.reportHash] = [b.receipt.reportHash, a.receipt.reportHash];
  assert.throws(() => verifyReports(plan, reports, 'success'), /worker 0/);
});

test('empty inventory fails, missing or corrupt timings distribute by path and index', () => {
  assert.throws(() => partitions([]));
  assert.throws(() => partitions(['x', 'x']));
  assert.deepEqual(partitions(['x']), [['x'], [], []]);
  assert.deepEqual(partitions(['y', 'x']), [['x'], ['y'], []]);
  for (const table of [undefined, { version: 1, weights: { b: 999, c: -1 } }, { version: 2, weights: { b: 999 } }]) {
    const files = Array.from({ length: 538 }, (_, i) => String(i)).sort();
    assert.deepEqual(
      partitions([...files].reverse(), table)
        .flat()
        .sort(),
      files,
    );
    assert.deepEqual(partitions(['d', 'b', 'c', 'a'], table), [['a', 'd'], ['b'], ['c']]);
  }
});

test('all workers including empty assignments must have matching terminal evidence', () => {
  const plan = { identity: { head: 'abc', runAttempt: 2 }, mode: 'full', selected: ['x'] };
  const report = '<testsuites><testcase file="x" name="one"/><testcase file="x" name="two"><skipped/></testcase></testsuites>';
  const hash = xml => createHash('sha256').update(xml).digest('hex');
  const reports = [['x'], [], []].map((files, index) => ({
    receipt: { ...plan, index, files, completed: files, status: 0, reportHash: hash(index === 0 ? report : '<testsuites/>') },
    xml: index === 0 ? report : '<testsuites/>',
  }));
  const verify = () => verifyReports(plan, reports, 'success');
  assert.deepEqual(verify().skips, ['x :: two']);
  for (const change of [
    { status: 1 },
    { status: null },
    { mode: 'smoke' },
    { identity: { head: 'wrong', runAttempt: 2 } },
    { identity: { head: 'abc', runAttempt: 1 } },
    { files: [] },
    { completed: ['x', 'x'] },
    { index: 1 },
  ]) {
    const invalid = structuredClone(reports);
    Object.assign(invalid[0].receipt, change);
    assert.throws(() => verifyReports(plan, invalid, 'success'), /worker 0/);
  }
  for (const status of ['failure', 'cancelled', 'timed_out', 'skipped']) assert.throws(() => verifyReports(plan, reports, status));
  for (const invalid of [reports.slice(1), [...reports, reports[1]]]) assert.throws(() => verifyReports(plan, invalid, 'success'));
  for (const xml of ['', '<testsuites>', '<testsuites/>', '<testsuites><testcase file="x" name="bad"><failure/></testcase></testsuites>']) {
    assert.throws(() => verifyReports(plan, [{ receipt: { ...reports[0].receipt, reportHash: hash(xml) }, xml }, ...reports.slice(1)], 'success'), /worker 0/);
  }
  assert.deepEqual(verify().cases, ['x :: one', 'x :: two']);
});

import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { renameSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { assess } from '../../scripts/agents/pr-workflow.mjs';
import { evidence } from '../agents/support/pr-workflow-fixture.mjs';
import { evaluateRequired, POLICIES } from '../../scripts/ci/required-checks.mjs';
import { writeIdentity } from '../../scripts/ci/artifact-identity.mjs';

test('neither historical consumers nor push-only completion accept a shadow substitute', () => {
  for (const extra of [[], ['shadow-build', 'shadow-worker (0)', 'shadow-worker (1)', 'shadow-worker (2)', 'shadow-result']]) {
    const e = evidence();
    e.publicationMode = 'push-only';
    const check = (name, id) => ({ ...e.checks[0], name, id });
    for (const policy of Object.values(POLICIES)) {
      const checks = [...extra, ...policy.required].map(check);
      assert.equal(evaluateRequired({ policy, head: e.head, checks }).status, 'READY');
      checks.pop();
      assert.equal(evaluateRequired({ policy, head: e.head, checks }).status, 'WAITING');
    }
    e.checks = [...extra, ...POLICIES['ci-v4'].required].map(check);
    assert.equal(assess(e).status, 'READY_FOR_HUMAN');
    e.checks.pop();
    assert.equal(assess(e).status, 'WAITING_CI');
  }
});

test('an emitted file runs in an isolated child and records its individual skip', t => {
  const root = mkdtempSync(join(tmpdir(), 'runtime-shadow-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const path of ['tests/runtime', 'dist/tests/runtime']) mkdirSync(join(root, path), { recursive: true });
  writeFileSync(join(root, 'tests/runtime/sample.test.ts'), '');
  writeFileSync(join(root, 'dist/tests/runtime/sample.test.js'), "const test=require('node:test');test('one',()=>process.chdir('dist'));test.skip('two',()=>{});");
  const env = {
    ...process.env,
    GITHUB_EVENT_NAME: 'local',
    REPOSITORY_ID: '1',
    RUN_ID: '5',
    RUN_ATTEMPT: '1',
    RUNNER_OS_LABEL: 'ubuntu-latest',
    HEAD_SHA: 'a'.repeat(40),
    BASE_SHA: 'b'.repeat(40),
    MERGE_SHA: 'c'.repeat(40),
  };
  delete env.NODE_TEST_CONTEXT;
  delete env.GITHUB_STEP_SUMMARY;
  env.BUILD_RESULT = env.WORKERS_RESULT = 'success';
  const cli = (...args) => spawnSync(process.execPath, args, { cwd: root, env, encoding: 'utf8', windowsHide: true });
  const succeeds = (...args) => {
    const run = cli(...args);
    assert.equal(run.status, 0, run.stderr + run.stdout);
  };
  const worker = resolve('scripts/ci/runtime-worker.mjs');
  const verifier = resolve('scripts/ci/runtime-receipts.mjs');
  writeIdentity({ root, env });
  env.RUN_ATTEMPT = '2';
  assert.match(cli(worker, '0').stderr, /does not match this run/);
  writeIdentity({ root, env });
  env.GITHUB_OUTPUT = join(root, 'build-output');
  succeeds(worker, 'plan');
  assert.equal(readFileSync(env.GITHUB_OUTPUT, 'utf8').trim(), 'workers=[0,1,2]');
  env.SHADOW_WORKERS = '[0,1,2]';
  mkdirSync(join(root, 'shadow-input'));
  for (const index of ['0', '1', '2']) {
    succeeds(worker, index);
    renameSync(join(root, 'shadow-output'), join(root, 'shadow-input', 'shadow-report-2-' + index));
  }
  succeeds(verifier);
  const summary = JSON.parse(readFileSync(join(root, 'shadow-summary.json'), 'utf8'));
  assert.deepEqual(summary.selected, ['dist/tests/runtime/sample.test.js']);
  assert.deepEqual(summary.skips, ['sample.test.js :: two']);
  succeeds('--test', '--test-reporter=junit', '--test-reporter-destination=reference.xml', ...summary.selected);
  succeeds(verifier, 'compare', 'shadow-summary.json', 'reference.xml', env.HEAD_SHA, 'artifact-identity.json');
});

import { workerMatrix } from '../../scripts/ci/runtime-worker.mjs';

test('verified full plans schedule three jobs and smoke schedules exactly one', () => {
  const plan = { identity: { head: 'h', runAttempt: 2 }, mode: 'smoke', selected: ['bootstrap'], omitted: ['rest'] };
  const xml = '<testsuites><testcase file="bootstrap" name="ready"/></testsuites>';
  const reportHash = createHash('sha256').update(xml).digest('hex');
  const reports = [{ xml, receipt: { ...plan, index: 0, files: plan.selected, completed: plan.selected, status: 0, reportHash } }];
  assert.deepEqual(workerMatrix(plan), [0]);
  assert.deepEqual(workerMatrix({ ...plan, mode: 'full', selected: ['bootstrap', 'rest'], omitted: [] }), [0, 1, 2]);
  assert.deepEqual(verifyReports(plan, reports, 'success').cases, ['bootstrap :: ready']);
  assert.throws(() => verifyReports(plan, [...reports, ...reports], 'success'));
  assert.throws(() => workerMatrix(plan, '[0,1,2]'), /matrix/);
  assert.throws(() => workerMatrix({ ...plan, mode: 'full' }, '[0]'), /matrix/);
  assert.throws(() => workerMatrix(plan, ''), /matrix/);
});
