/** Manual CI experiment. Only inject changes into disposable copies of the public verifier. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inventory } from '../e2e/journeys.mjs';
import { compare, digest } from './assurance-compare.mjs';

const target = 'scripts/ci/e2e-evidence.mjs';
const baseline = 'tests/ci/e2e-evidence.test.mjs';
const enhanced = 'tests/ci/assurance-verifier.test.mjs';
const read = path => readFileSync(path, 'utf8');
const range = target + ':8-18';
const config = {
  mutate: [range],
  ignorePatterns: [],
  testRunner: 'command',
  commandRunner: { command: 'node --test --test-name-pattern="^tier reports" tests/ci/*.test.mjs' },
  coverageAnalysis: 'off',
  concurrency: 1,
  timeoutMS: 10000,
  timeoutFactor: 3,
  incremental: false,
  reporters: ['json'],
  thresholds: { high: 80, low: 60, break: 0 },
};

// The mutation-testing-elements report uses one-based positions and exclusive ends.
export function replaceRange(source, { location, replacement }) {
  assert.equal(typeof replacement, 'string');
  const lines = source.split('\n');
  function offset({ line, column }) {
    assert.ok(Number.isSafeInteger(line) && line >= 1 && line <= lines.length);
    assert.ok(Number.isSafeInteger(column) && column >= 1 && column <= lines[line - 1].length + 1);
    return lines.slice(0, line - 1).reduce((n, s) => n + s.length + 1, 0) + column - 1;
  }
  const start = offset(location.start),
    end = offset(location.end);
  assert.ok(end > start);
  return { original: source.slice(start, end), changed: source.slice(0, start) + replacement + source.slice(end) };
}

function experiment(root, checks, calibrateOnly) {
  const source = read(target);
  const paths = [target, 'scripts/e2e/journeys.mjs', ...inventory.map(entry => entry.path)];
  const scope = { source: digest(source), range, config: digest(JSON.stringify(config)), node: process.version, fixtures: digest(JSON.stringify(paths.map(p => [p, digest(read(p))]))) };
  const tests = { baseline: digest(read(baseline)), enhanced: digest(read(enhanced)) };
  const project = join(root, 'project');
  const copy = path => {
    const to = join(project, path);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(path, to);
  };
  for (const file of [...paths, baseline]) copy(file);
  const verifier = join(project, target);
  function invoke(label, command, args, timeout = 60000) {
    const start = Date.now();
    const result = spawnSync(command, args, { cwd: project, timeout, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
    checks.push({ label, exit: result.status, elapsedMs: Date.now() - start });
    return result;
  }
  function check(file, label) {
    const r = invoke(label, process.execPath, ['--test', '--test-reporter=tap', '--test-name-pattern=^tier reports', file]);
    if (r.error || r.signal) return 'invalid';
    if (r.status === 0 && /^ok \d+ - tier reports /m.test(r.stdout)) return 'pass';
    const failures = r.stdout.split(/^not ok \d+ - /m).slice(1);
    if (r.status === 1 && failures.length && failures.every(s => s.startsWith('tier reports ') && s.includes("code: 'ERR_ASSERTION'"))) return 'assertion';
    return 'invalid';
  }
  function inject(changed, test, label) {
    assert.notEqual(changed, source);
    writeFileSync(verifier, changed);
    try {
      return check(test, label);
    } finally {
      writeFileSync(verifier, source);
    }
  }
  assert.equal(check(baseline, 'baseline-original'), 'pass');
  writeFileSync(join(project, 'stryker.config.json'), JSON.stringify(config));
  function stryker(label, dry = false) {
    const args = ['run', 'stryker.config.json', ...(dry ? ['--dryRunOnly'] : [])];
    const r = invoke(label, join(process.env.STRYKER_HOME, 'node_modules/.bin/stryker'), args, 600000);
    assert.equal(r.status, 0);
    assert.equal(digest(read(verifier)), scope.source);
  }
  if (!calibrateOnly) {
    const tools = process.env.STRYKER_HOME;
    scope.tool = JSON.parse(read(join(tools, 'node_modules/@stryker-mutator/core/package.json'))).version;
    scope.dependencies = digest(read(join(tools, 'pnpm-lock.yaml')));
    stryker('dry-run', true);
  }
  const calibration = source.replace("result.status, 'passed'", "result.status, 'failed'");
  assert.equal(inject(calibration, baseline, 'calibration'), 'assertion');
  assert.equal(check(baseline, 'restored'), 'pass');
  if (calibrateOnly) return { scope, tests, calibration: 'assertion' };
  function run(label) {
    const report = join(project, 'reports/mutation/mutation.json');
    rmSync(report, { force: true });
    stryker(label);
    const { files } = JSON.parse(read(report));
    assert.deepEqual(Object.keys(files), [target]);
    assert.equal(digest(files[target].source), scope.source);
    assert.equal(digest(read(join(project, 'stryker.config.json'))), scope.config);
    const mutants = files[target].mutants.map(m => ({ ...m, original: replaceRange(source, m).original }));
    return { scope: { ...scope }, mutants };
  }
  const before = run('baseline');
  copy(enhanced);
  assert.equal(check(enhanced, 'new-original'), 'pass');
  const after = run('enhanced');
  const comparison = compare(before, after, m => {
    const { changed } = replaceRange(source, m);
    if (inject(changed, baseline, 'original-survival') !== 'pass') return 'invalid';
    return inject(changed, enhanced, 'new-assertion');
  });
  for (const file of [...paths, baseline, enhanced]) assert.equal(digest(read(join(project, file))), digest(read(file)));
  assert.equal(check(baseline, 'final-baseline'), 'pass');
  assert.equal(check(enhanced, 'final-enhanced'), 'pass');
  return { scope, tests, ...comparison };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = mkdtempSync(join(tmpdir(), 'verifier-study-'));
  const checks = [];
  try {
    const calibration = process.argv[2] === '--calibrate';
    const result = experiment(root, checks, calibration);
    if (calibration) console.log(JSON.stringify({ ...result, checks }));
    else {
      const revision = process.env.HEAD_SHA;
      assert.match(revision, /^[a-f0-9]{40}$/);
      writeFileSync(process.env.REPORT_PATH, JSON.stringify({ revision, ...result, checks }, null, 2));
      const { baseline, current, survivors, assertionKills, ratio, unresolved, regressions, newSurvivors, complete } = result;
      console.log(JSON.stringify({ revision, baseline, current, survivors, assertionKills, ratio, unresolved, regressions, newSurvivors, complete }));
    }
  } catch {
    console.error(JSON.stringify({ status: 'inconclusive', checks }));
    process.exitCode = 1;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
