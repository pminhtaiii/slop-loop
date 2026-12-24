import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { approved, relevant, protectedChanges } from '../../scripts/ci/e2e-policy.mjs';
import { assertEndToEnd } from '../../scripts/agents/e2e-completion.mjs';

test('staged additions pass, edits, deletion and rename require permission for this tree only', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'studio-policy-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const check = () => spawnSync(process.execPath, [resolve('scripts/ci/e2e-policy.mjs'), 'staged'], { cwd, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 'ci@example.invalid');
  git('config', 'user.name', 'CI');
  mkdirSync(join(cwd, 'tests/e2e'), { recursive: true });
  const file = 'tests/e2e/seed.browser.mjs';
  writeFileSync(join(cwd, file), 'seed');
  git('add', '.');
  assert.equal(check().status, 0);
  git('commit', '-qm', 'seed');
  writeFileSync(join(cwd, file), 'changed');
  git('add', '.');
  assert.match(check().stderr, /permission/);
  writeFileSync(join(cwd, '.git/e2e-approval'), git('rev-parse', 'HEAD') + ' ' + git('write-tree'));
  assert.equal(check().status, 0);
  writeFileSync(join(cwd, file), 'changed again');
  git('add', '.');
  assert.match(check().stderr, /permission/);
  git('mv', file, 'outside');
  assert.match(check().stderr, /permission/);
  git('rm', '-f', 'outside');
  assert.match(check().stderr, /permission/);
});
test('workflow scope handles documentation, additions and shared fixtures', () => {
  assert.equal(relevant(['docs/page.md', 'AGENTS.md']), false);
  for (const file of ['src/runtime/studio.ts', 'tests/e2e/new.mjs', 'package.json', '.github/workflows/end-to-end.yml']) assert.ok(relevant([file]));
  for (const path of [
    'scripts/e2e/run.mjs',
    'scripts/pilot/cases.json',
    'tests/runtime/integration/issue-answer-fixture.ts',
    'tests/runtime/integration/issue-answer.browser.mjs',
    'tests/runtime/integration/issue-question-owner.ts',
  ])
    assert.deepEqual(protectedChanges(['M', path]), [path]);
  assert.deepEqual(protectedChanges(['A', 'tests/e2e/fresh.mjs']), []);
});
test('only the trusted PR author can sign off on the current E2E diff', () => {
  const head = 'a'.repeat(40);
  const comment = { user: { login: 'Author', type: 'User' }, author_association: 'MEMBER', body: `/approve-e2e ${head}` };
  const allowed = (...rows) => approved(rows, head, 'author');
  assert.ok(allowed(comment));
  for (const change of [
    { user: { login: 'reviewer', type: 'User' } },
    { user: { login: 'Author', type: 'Bot' } },
    { author_association: 'NONE' },
    { body: '/approve-e2e' },
    { body: '> ' + comment.body },
    { body: '/approve-e2e ' + 'b'.repeat(40) },
  ])
    assert.equal(allowed({ ...comment, ...change }), false);
  const revoke = { ...comment, body: `/revoke-e2e ${head}` };
  assert.equal(allowed(comment, revoke), false);
  assert.ok(allowed(comment, revoke, comment));
  assert.equal(allowed(), false);
});
test('workflow completion refuses absent, skipped, stale, failed and partial results', () => {
  const run = { head_sha: 'abc', event: 'pull_request', status: 'completed', conclusion: 'success', path: '.github/workflows/end-to-end.yml' };
  const jobs = ['e2e-policy', 'e2e-core', 'e2e-integration'].map(name => ({ name, head_sha: 'abc', status: 'completed', conclusion: 'success' }));
  const verify = (r, j) => assertEndToEnd('abc', r, j);
  verify(run, jobs);
  for (const bad of [undefined, { ...run, head_sha: 'def' }, { ...run, event: 'workflow_dispatch' }, { ...run, status: 'queued' }]) assert.throws(() => verify(bad, jobs));
  for (const status of ['skipped', 'failure', null]) assert.throws(() => verify(run, [...jobs.slice(1), { ...jobs[0], conclusion: status }]));
  assert.throws(() => verify(run, jobs.slice(1)));
});
test('workflow runs both tiers on checked out PR head with read-only credentials', () => {
  const content = readFileSync('.github/workflows/end-to-end.yml', 'utf8');
  for (const text of [
    'name: End-to-end run',
    'pull_request:',
    'workflow_dispatch:',
    'github.event.pull_request.head.sha',
    'persist-credentials: false',
    'contents: read',
    'pnpm test:e2e:core',
    'pnpm test:e2e:integration',
    'node --test scripts/e2e/run.test.mjs',
  ])
    assert.ok(content.includes(text), text);
  assert.doesNotMatch(content, /pull_request_target|continue-on-error|: write/);
});
