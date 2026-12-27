import assert from 'node:assert/strict';
import test from 'node:test';
import { assuranceChecks } from '../../scripts/agents/e2e-completion.mjs';
import { relevant, protectedChanges } from '../../scripts/ci/e2e-policy.mjs';

const pr = { number: 1, head: { sha: 'h', ref: 'feature' }, base: { sha: 'b', ref: 'main' } };
const run = { event: 'pull_request', path: '.github/workflows/end-to-end.yml', id: 42, run_attempt: 2, status: 'completed', conclusion: 'success', head_sha: 'h', pull_requests: [pr] };
const jobs = ['e2e-policy', 'e2e-core', 'e2e-integration', 'e2e-additional', 'e2e-skips'].map(name => ({
  name,
  run_attempt: 2,
  run_id: 42,
  head_sha: 'h',
  status: 'completed',
  conclusion: 'success',
  steps: [{ name: 'Verify coverage', conclusion: 'success' }],
}));
const fixture =
  (entries = jobs, runs = [run]) =>
  path =>
    path.startsWith('actions/runs?') ? { workflow_runs: runs } : { jobs: entries };
const complete = api => assuranceChecks(api, pr, []).every(check => check?.status === 'completed' && check.conclusion === 'success');
test('completion requires current successful jobs for every expected Studio report', () => {
  assert.equal(complete(fixture()), true);
  for (const delta of [{ status: 'queued' }, { conclusion: 'skipped' }, { head_sha: 'other' }, { run_attempt: 1 }, { steps: [] }])
    assert.equal(complete(fixture([...jobs.slice(0, -1), { ...jobs.at(-1), ...delta }])), false);
  assert.equal(complete(fixture(jobs.slice(0, -1))), false);
  assert.equal(complete(fixture([...jobs, jobs.at(-1)])), false);
  assert.equal(complete(fixture(jobs, [{ ...run, pull_requests: [] }])), false);
});
test('inventory, reporting, and conditional workflow changes require human approval, ordinary docs remain exempt', () => {
  for (const path of [
    'config/assurance-inventory.json',
    'scripts/ci/assurance-collect.mjs',
    '.github/workflows/studio-intake.yml',
    '.github/workflows/assurance-answers.yml',
    'tests/assurance/repair.mjs',
  ]) {
    assert.deepEqual(protectedChanges(['M', path]), [path]);
    assert.ok(relevant([path]));
  }
  assert.equal(relevant(['docs/guide.md']), false);
  assert.equal(relevant(['outside/new.browser.mjs']), true);
});
import { skipReport } from '../../scripts/ci/assurance-skips.mjs';
test('compare actual skip reasons with the base without exposing test details', () => {
  const row = { name: 'private@example.invalid', message: 'true' };
  const known = { name: 'docker', message: 'Docker required' };
  const text = skipReport([row, row, known], [row]);
  assert.match(text, /1 new unexplained/);
  assert.match(text, /Docker required/);
  assert.doesNotMatch(text, /private@example/);
  assert.match(skipReport([row], null), /base unavailable/);
});
test('an applicable Studio workflow and an independent journey need their own successful checks', () => {
  const intake = { job: 'additional', when: 'intake' };
  const repair = { job: 'assurance-repair', ids: ['SAVE10'] };
  const changes = ['src/runtime/thread-activity.ts'];
  const selected = (extra, entries) =>
    assuranceChecks(p => (p.startsWith('actions/runs?') ? { workflow_runs: [run, ...extra] } : p.includes('/42/') ? { jobs } : { jobs: entries }), pr, [intake, repair], changes);
  const success = checks => checks.every(c => c?.status === 'completed' && c.conclusion === 'success');
  const external = [
    { ...run, id: 43, path: '.github/workflows/studio-intake.yml' },
    { ...run, id: 44, path: '.github/workflows/assurance-repair.yml' },
  ];
  const entries = [
    { ...jobs[0], name: 'studio-auto-repair', run_id: 43 },
    { ...jobs[0], name: 'assurance-repair', run_id: 44, steps: [{ name: 'Verify SAVE10', conclusion: 'success' }] },
  ];
  assert.ok(success(selected(external, entries)));
  assert.ok(!success(selected(external.slice(1), entries)));
  assert.ok(!success(selected(external, entries.slice(0, 1))));
  assert.ok(!success(selected(external, [entries[0], { ...entries[1], steps: [] }])));
});
