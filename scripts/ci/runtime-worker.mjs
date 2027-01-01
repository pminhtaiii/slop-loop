// Pilot only. Both workers and verifier reconstruct the plan from the downloaded build.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { globSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { verifyIdentity, IDENTITY_FILE } from './artifact-identity.mjs';
import { runtimeTestArgs } from './run-runtime-tests.mjs';
import { runtimeTestFiles } from './test-selection.mjs';
import { partitions } from './runtime-partitions.mjs';
import { runtimeRoute } from './runtime-route.mjs';

export async function verifiedPlan() {
  const identity = verifyIdentity({ root: process.cwd() });
  const manifest = createHash('sha256').update(readFileSync(IDENTITY_FILE)).digest('hex');
  const files = runtimeTestFiles(globSync('tests/runtime/**/*.test.*'), globSync('dist/tests/runtime/**/*.test.js'));
  const route = confirmRoute(files, runtimeRoute(files), process.env.SHADOW_BASE_MODE);
  return { identity, manifest, ...route };
}

/** A candidate can request smoke only when the independent event-base job agrees. */
export function confirmRoute(files, route, baseMode) {
  assert.deepEqual([...route.selected, ...route.omitted].sort(), files);
  if (route.mode === 'full') assert.deepEqual(route.selected, files);
  else {
    assert.equal(route.mode, 'smoke');
    assert.deepEqual(route.selected, ['dist/tests/runtime/bootstrap.test.js']);
    if (baseMode !== 'smoke') return { mode: 'full', selected: files, omitted: [], reason: 'No matching base authorization for smoke' };
  }
  return route;
}

// Node isolates files in separate child processes. Record their actual entry
// points on successful exit, including files that register tests via helpers.
if (process.env.RUNTIME_EXECUTIONS && process.env.NODE_TEST_CONTEXT && process.argv[1]) {
  const destination = process.env.RUNTIME_EXECUTIONS;
  delete process.env.RUNTIME_EXECUTIONS;
  const file = relative(process.cwd(), process.argv[1]).replaceAll('\\', '/');
  process.on('exit', code => {
    if (code === 0) appendFileSync(destination, JSON.stringify(file) + '\n');
  });
}

export function assignments(plan) {
  return plan.mode === 'smoke' ? [plan.selected] : partitions(plan.selected);
}

/** The build proposes the matrix. Every consumer must independently agree. */
export function workerMatrix(plan, declared) {
  const workers = assignments(plan).map((_, index) => index);
  if (declared !== undefined) assert.equal(declared, JSON.stringify(workers), 'worker matrix disagrees with verified plan');
  return workers;
}

export function runWorker(plan, index) {
  const files = assignments(plan)[index];
  assert(files, 'unknown worker');
  mkdirSync('shadow-output');
  const prefix = 'shadow-output/worker-' + index;
  const report = prefix + '.xml';
  const events = resolve(prefix + '.jsonl');
  let status = 0;
  let completed = [];
  if (files.length) {
    const args = runtimeTestArgs(files, report);
    args.unshift('--import=' + import.meta.url);
    const result = spawnSync(process.execPath, args, { env: { ...process.env, RUNTIME_EXECUTIONS: events }, stdio: 'inherit', windowsHide: true });
    status = result.status;
    if (status === 0)
      completed = readFileSync(events, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line))
        .sort();
  } else writeFileSync(report, '<testsuites/>');
  const reportHash = status === 0 ? createHash('sha256').update(readFileSync(report)).digest('hex') : null;
  writeFileSync(prefix + '.json', JSON.stringify({ ...plan, index, files, completed, status, reportHash }));
  assert.equal(status, 0, 'failed worker ' + index);
  assert.deepEqual(completed, files.toSorted());
}

if (import.meta.main) {
  const plan = await verifiedPlan();
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, plan.mode + ' — ' + plan.reason + '\n\nSelected ' + plan.selected.length + ', omitted ' + plan.omitted.length + '. Lists in worker receipt.\n');
  if (process.argv[2] === 'plan') {
    appendFileSync(process.env.GITHUB_OUTPUT, 'workers=' + JSON.stringify(workerMatrix(plan)) + '\n');
  } else {
    workerMatrix(plan, process.env.SHADOW_WORKERS ?? '');
    runWorker(plan, Number(process.argv[2]));
  }
}
