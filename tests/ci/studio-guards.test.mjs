import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { protectedChanges, relevant } from '../../scripts/ci/e2e-policy.mjs';
import { execute } from '../../scripts/e2e/run.mjs';
import { baseScope, policyChecks, scopedChecks } from '../../scripts/agents/e2e-completion.mjs';

test('enforcement entry points require permission and trigger hosted coverage', () => {
  for (const file of ['.githooks/pre-commit', 'scripts/agents/verification-receipt.mjs', 'scripts/agents/pr-workflow-status.mjs', 'scripts/agents/pr-workflow.mjs', 'scripts/agents/merge-pr.mjs']) {
    assert.deepEqual(protectedChanges(['M', file]), [file]);
    assert.ok(relevant([file]));
  }
});

test('direct commands fail closed on bad inputs without import.meta.main', () => {
  for (const file of ['scripts/e2e/run.mjs', 'scripts/ci/e2e-policy.mjs', 'scripts/ci/e2e-evidence.mjs']) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /import\.meta\.main/);
    assert.equal(spawnSync(process.execPath, [file, 'invalid']).status, 1);
  }
});

test('timed-out test worker has stopped when the runner returns', t => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-tree-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'stalled.test.mjs'),
    pid = join(dir, 'worker');
  writeFileSync(file, `import {writeFileSync} from 'node:fs';writeFileSync(${JSON.stringify(pid)},String(process.pid));setInterval(()=>{},1000);`);
  const result = execute(['--test', file], 3500);
  assert.equal(result.status, 'timeout');
  const worker = Number(readFileSync(pid, 'utf8'));
  assert.ok(Number.isSafeInteger(worker) && worker > 0);
  try {
    process.kill(worker, 0);
  } catch (error) {
    assert.equal(error.code, 'ESRCH');
    return;
  }
  process.kill(worker, 'SIGKILL');
  assert.fail('Timed-out worker still running');
});

test('PR checks ignore manual and foreign runs and fail closed on missing tiers', () => {
  const pr = { number: 617, head: { ref: 'feature', sha: 'abc' }, base: { ref: 'main' } };
  const run = { id: 9, head_sha: 'abc', path: '.github/workflows/end-to-end.yml', event: 'pull_request', status: 'completed', conclusion: 'success', pull_requests: [pr] };
  const jobs = ['e2e-core', 'e2e-integration', 'e2e-policy'].map(name => ({ name, head_sha: 'abc', run_id: 9, status: 'completed', conclusion: 'success' }));
  const unrelated = [
    { ...run, id: 11, event: 'workflow_dispatch' },
    { ...run, id: 10, pull_requests: [{ ...pr, number: 42 }] },
  ];
  const read = (runs, entries = jobs) =>
    scopedChecks(path => {
      if (path.startsWith('actions/runs?')) return { workflow_runs: runs };
      assert.match(path, /^actions\/runs\/9\/jobs/);
      return { jobs: entries };
    }, pr);
  assert.deepEqual(read(unrelated), [undefined]);
  assert.equal(read([...unrelated, run]).filter(j => j.conclusion === 'success').length, 3);
  assert.equal(read([run], jobs.slice(1)).at(-1).conclusion, 'incomplete');
  assert.equal(
    read(
      [run],
      jobs.map(j => ({ ...j, run_id: 10 })),
    ).at(-1).conclusion,
    'incomplete',
  );
  assert.deepEqual(read([{ ...run, status: 'in_progress' }]), [undefined]);
});

test('readiness independently enforces the policy from the PR base', () => {
  const pr = { number: 617, base: { sha: 'def' } };
  const check = source =>
    baseScope(
      process.cwd(),
      (...args) => {
        assert.deepEqual(args, ['show', 'def:scripts/ci/e2e-policy.mjs']);
        return source;
      },
      'owner/repo',
      pr,
    );
  const emit = "import {writeFileSync} from 'node:fs';writeFileSync(process.env.GITHUB_OUTPUT,";
  assert.equal(check(emit + "'relevant=true')"), true);
  assert.equal(check(emit + "'relevant=false')"), false);
  assert.throws(() => check(emit + "'other=true')"), /scope/);
  assert.throws(() => check('process.exit(1)'), /Command failed/);
});

test('a rejected trusted policy yields a failing check without crashing the repair workflow', () => {
  const pr = { html_url: 'https://github.com/example/project/pull/42', base: { sha: 'abc' } };
  const checks = policyChecks(
    process.cwd(),
    () => 'process.exit(1)',
    'example/project',
    pr,
    () => assert.fail('must not use candidate checks'),
  );
  assert.deepEqual(checks, [{ name: 'E2E base policy', status: 'completed', conclusion: 'failure', details_url: pr.html_url + '/checks' }]);
});
