import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { approved, reviewComments, relevant, protectedChanges } from '../../scripts/ci/e2e-policy.mjs';
import { assertEndToEnd } from '../../scripts/agents/e2e-completion.mjs';

test('the commit hook retains size and whitespace checks without requesting local E2E approval', () => {
  const hook = readFileSync('.githooks/pre-commit', 'utf8');
  assert.match(hook, /git diff --cached --check/);
  assert.match(hook, /check-staged-file-size/);
  assert.doesNotMatch(hook, /e2e-policy|approve/);
  for (const mode of ['staged', 'approve']) {
    const result = spawnSync(process.execPath, ['scripts/ci/e2e-policy.mjs', mode], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Review protected changes on GitHub/);
  }
});
test('PR comment decisions require complete history from the target repository', () => {
  const page = (hasNextPage, body) => ({ data: { repository: { pullRequest: { comments: { nodes: [{ body }], pageInfo: { hasNextPage } } } } } });
  const run = pages =>
    reviewComments('example/repo', 42, (cmd, args) => {
      assert.equal(cmd, 'gh');
      for (const arg of ['graphql', '--paginate', '--slurp', 'owner=example', 'name=repo', 'number=42']) assert.ok(args.includes(arg));
      return JSON.stringify(pages);
    });
  assert.deepEqual(run([page(true, 'first'), page(false, 'last')]), [{ body: 'first' }, { body: 'last' }]);
  assert.throws(() => run([page(true, 'first')]), /Incomplete/);
  assert.throws(() => run([{ errors: [{}] }]), /Incomplete/);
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
  const comment = { author: { login: 'Author', __typename: 'User' }, authorAssociation: 'MEMBER', lastEditedAt: null, body: `/approve-e2e ${head}` };
  const allowed = (...rows) => approved(rows, head, 'author');
  assert.ok(allowed(comment));
  for (const change of [
    { author: { login: 'reviewer', __typename: 'User' } },
    { author: { login: 'Author', __typename: 'Bot' } },
    { authorAssociation: 'NONE' },
    { lastEditedAt: '2026-12-24T01:00:00Z' },
    { lastEditedAt: undefined },
    { body: '/approve-e2e' },
    { body: '> ' + comment.body },
    { body: '/approve-e2e ' + 'b'.repeat(40) },
  ])
    assert.equal(allowed({ ...comment, ...change }), false);
  const revoke = { ...comment, body: `/revoke-e2e ${head}` };
  assert.equal(allowed(comment, revoke), false);
  assert.equal(allowed(comment, revoke, { ...comment, lastEditedAt: '2026-12-24T01:00:00Z' }), false);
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
