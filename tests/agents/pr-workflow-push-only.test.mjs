import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { assess, runWorkflow, workflowSummary } from '../../scripts/agents/pr-workflow.mjs';
import { packageScriptCommand } from '../../scripts/agents/workflow-gate.mjs';
import { checkout, evidence } from './support/pr-workflow-fixture.mjs';

const recordPath = root => join(root, '.agent-work/pr-workflow/010-tooling-example.json');
const git = (root, ...args) => {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
};
const gates = calls => calls.filter(call => call[0] === process.execPath || call[0] === packageScriptCommand('test:contributors').command);

test('observed Studio checks surface current failures for repair without blocking documentation skips', () => {
  for (const name of ['e2e-policy', 'e2e-core', 'e2e-integration']) {
    const e = evidence();
    const job = { ...e.checks[0], name, id: 101, conclusion: 'failure' };
    e.checks.push(job);
    assert.equal(assess(e).status, 'READY_FOR_HUMAN');
    e.studio = [job];
    assert.equal(assess(e).status, 'NEEDS_FIX');
    assert.ok(assess(e).failedChecks.some(check => check.name === name));
    e.studio = [{ ...job, id: 102, status: 'in_progress', conclusion: null }];
    assert.equal(assess(e).status, 'WAITING_CI');
    e.studio = [{ ...job, id: 103, conclusion: 'skipped' }];
    assert.equal(assess(e).status, 'NEEDS_FIX');
    e.studio = [undefined];
    assert.equal(assess(e).status, 'WAITING_CI');
    e.studio = [];
    assert.equal(assess(e).status, 'READY_FOR_HUMAN');
  }
});

test('push-only readiness waits for exact-head regressions and exposes failures for repair', () => {
  for (const name of ['build', 'contributor-tooling-tests', 'runtime-tests']) {
    const e = evidence();
    e.publicationMode = 'push-only';
    e.checks = e.checks.filter(check => check.name !== name);
    for (const regression of ['build', 'contributor-tooling-tests', 'runtime-tests'].filter(check => check !== name)) {
      if (!e.checks.some(check => check.name === regression)) e.checks.push({ ...e.checks[0], id: e.checks.length + 10, name: regression });
    }
    assert.equal(assess(e).status, 'WAITING_CI', `missing ${name}`);
    const check = { ...e.checks[0], id: 100, name, head_sha: 'b'.repeat(40) };
    e.checks.push(check);
    assert.equal(assess(e).status, 'WAITING_CI', `stale ${name}`);
    check.head_sha = e.head;
    check.status = 'in_progress';
    assert.equal(assess(e).status, 'WAITING_CI', `pending ${name}`);
    check.status = 'completed';
    check.conclusion = 'failure';
    assert.equal(assess(e).status, 'NEEDS_FIX', `failed ${name}`);
    assert.ok(assess(e).failedChecks.some(failure => failure.name === name));
    check.conclusion = 'success';
    assert.equal(assess(e).status, 'READY_FOR_HUMAN');
  }
});

test('push-only requires a non-empty reason before running commands', async t => {
  const f = await checkout(t);
  await assert.rejects(f.run('publish', '--body-file', f.body, '--mode', 'push-only'), /Push-only publication requires a non-empty --reason/);
  await assert.rejects(f.run('publish', '--body-file', f.body, '--mode', 'push-only', '--reason', '  '), /Push-only publication requires a non-empty --reason/);
  await assert.rejects(f.run('publish', '--body-file', f.body, '--mode', 'unknown', '--reason', 'rationale'), /Publish --mode must be full or push-only/);
  await assert.rejects(f.run('publish', '--body-file', f.body, '--mode', 'push-only', '--reason', 'r'.repeat(2001)), /at most 2000 characters/);
  await assert.rejects(f.run('publish', '--body-file', f.body, '--reason', 'rationale without a mode'), /only valid with --mode push-only/);
  assert.deepEqual(f.calls, []);
});

test('explicit full publication runs local gates and records its verified head', async t => {
  const f = await checkout(t);
  const published = await f.run('publish', '--body-file', f.body, '--mode', 'full', '--skip-review-request');
  const contributorTests = packageScriptCommand('test:contributors');

  assert.equal(published.publicationMode, 'full');
  assert.equal(published.localVerifiedHead, published.publishedHead);
  assert.equal(workflowSummary(published).localGateStatus, 'passed');
  assert.ok(f.calls.some(call => call[0] === process.execPath && call[1].endsWith('check-context.mjs')));
  assert.ok(f.calls.some(call => call[0] === process.execPath && call[1].endsWith('check-runtime.mjs')));
  assert.ok(f.calls.some(call => call[0] === contributorTests.command && JSON.stringify(call.slice(1)) === JSON.stringify(contributorTests.args)));
});

test('push-only skips local gates, retains prior verification, repair history, and its reason', async t => {
  const f = await checkout(t);
  const full = await f.run('publish', '--body-file', f.body, '--mode', 'full', '--skip-review-request');
  const reason = 'Explicit user request to publish this repair without rerunning local gates.';
  const path = recordPath(f.root);
  const prior = JSON.parse(await readFile(path, 'utf8'));
  prior.repairRounds = [{ head: full.publishedHead, reason: 'diagnosed first round', startedAt: '2026-10-25T00:00:00.000Z' }];
  await writeFile(path, JSON.stringify(prior));
  await f.advance();
  const from = f.calls.length;

  const published = await f.run('publish', '--body-file', f.body, '--mode', 'push-only', '--reason', reason, '--skip-review-request');
  const currentCalls = f.calls.slice(from);

  assert.equal(published.publicationMode, 'push-only');
  assert.equal(published.publicationReason, reason);
  assert.notEqual(published.publishedHead, full.publishedHead);
  assert.equal(published.localVerifiedHead, full.publishedHead);
  assert.equal(published.localVerification.head, full.publishedHead);
  assert.deepEqual(published.repairRounds, prior.repairRounds);
  assert.equal(gates(currentCalls).length, 0);
  assert.equal(workflowSummary(published).localGateStatus, 'skipped');
  const push = currentCalls.find(call => call[0] === 'git' && call[1] === 'push');
  assert.ok(push.includes('HEAD:refs/heads/feat/010-tooling-example'));
  assert.equal(
    push.some(arg => ['main', 'development'].includes(arg)),
    false,
  );
});

for (const priorVerification of [false, true]) {
  test(`full publication checks dependencies after push-only with prior verification ${priorVerification}`, async t => {
    const f = await checkout(t);
    if (priorVerification) await f.run('publish', '--body-file', f.body, '--mode', 'full', '--skip-review-request');
    await writeFile(join(f.root, 'package.json'), '{"private":true}\n');
    git(f.root, 'add', 'package.json');
    git(f.root, 'commit', '--quiet', '-m', 'change dependency inputs');
    await f.run('publish', '--body-file', f.body, '--mode', 'push-only', '--reason', 'User requested publication.', '--skip-review-request');
    await f.advance();
    const pushes = () => f.calls.filter(call => call[0] === 'git' && call[1] === 'push').length;
    const before = pushes();

    await assert.rejects(
      runWorkflow(['publish', '--body-file', f.body, '--summary', 'gate unverified dependencies', '--mode', 'full', '--root', f.root], {
        execute(binary, args, cwd, timeout) {
          if (binary === process.execPath && args[0].endsWith('check-dependency-install.mjs')) throw new Error('Release age rejected');
          return f.execute(binary, args, cwd, timeout);
        },
      }),
      /Release age rejected/,
    );
    assert.equal(pushes(), before);
  });
}

test('push-only keeps body and clean-checkout guards before writes', async t => {
  const f = await checkout(t);
  await writeFile(join(f.root, 'uncommitted.md'), 'dirty\n');
  await assert.rejects(f.run('publish', '--body-file', f.body, '--mode', 'push-only', '--reason', 'User requested publication.'), /checkout must be clean/);
  assert.equal(
    f.calls.some(call => (call[0] === 'git' && call[1] === 'push') || (call[0] === 'gh' && call[1] === 'pr' && ['create', 'edit'].includes(call[2]))),
    false,
  );
  assert.equal(gates(f.calls).length, 0);
});

test('push-only keeps the publication body validation before writes', async t => {
  const f = await checkout(t);
  await writeFile(f.body, '  \n');
  await assert.rejects(f.run('publish', '--body-file', f.body, '--mode', 'push-only', '--reason', 'User requested publication.'), /PR body must contain/);
  assert.equal(
    f.calls.some(call => (call[0] === 'git' && call[1] === 'push') || (call[0] === 'gh' && call[1] === 'pr' && ['create', 'edit'].includes(call[2]))),
    false,
  );
});

test('push-only rejects a branch behind fetched main', async t => {
  const f = await checkout(t);
  const feature = git(f.root, 'rev-parse', 'HEAD');
  const base = git(f.root, 'rev-parse', 'origin/main');
  git(f.root, 'switch', '--detach', base);
  await writeFile(join(f.root, 'main-only.md'), 'new base change\n');
  git(f.root, 'add', 'main-only.md');
  git(f.root, 'commit', '--quiet', '-m', 'advance main');
  git(f.root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  git(f.root, 'switch', '--quiet', 'feat/010-tooling-example');
  assert.equal(git(f.root, 'rev-parse', 'HEAD'), feature);

  await assert.rejects(f.run('publish', '--body-file', f.body, '--mode', 'push-only', '--reason', 'User requested publication.'), /behind main/);
  assert.equal(
    f.calls.some(call => (call[0] === 'git' && call[1] === 'push') || (call[0] === 'gh' && call[1] === 'pr' && call[2] === 'create')),
    false,
  );
});

test('push-only checks the head again before pushing', async t => {
  const f = await checkout(t);
  let statuses = 0;
  const execute = (binary, args, cwd, timeout) => {
    if (binary === 'git' && args[0] === 'status' && ++statuses === 2) {
      writeFileSync(join(f.root, 'change.md'), 'raced head change\n');
      git(f.root, 'add', 'change.md');
      git(f.root, 'commit', '--quiet', '-m', 'race publish head');
    }
    return f.execute(binary, args, cwd, timeout);
  };

  await assert.rejects(
    runWorkflow(['publish', '--body-file', f.body, '--summary', 'add the example workflow', '--mode', 'push-only', '--reason', 'User requested publication.', '--root', f.root], { execute }),
    /changed before push/,
  );
  assert.equal(
    f.calls.some(call => (call[0] === 'git' && call[1] === 'push') || (call[0] === 'gh' && call[1] === 'pr' && call[2] === 'create')),
    false,
  );
});

test('push-only completion requires a matching published head and passing primary CI', async t => {
  const f = await checkout(t);
  const published = await f.run('publish', '--body-file', f.body, '--mode', 'push-only', '--reason', 'User requested publication.', '--skip-review-request');
  const path = recordPath(f.root);
  const saved = JSON.parse(await readFile(path, 'utf8'));
  saved.appLink = { url: saved.url, repository: 'example/project', number: saved.pr };
  await writeFile(path, JSON.stringify(saved));

  const complete = await f.run('complete');
  assert.equal(complete.status, 'READY_FOR_HUMAN');
  assert.equal(complete.completion.head, published.publishedHead);
  assert.equal(complete.completion.localGates, 'skipped');
  assert.equal(workflowSummary(complete).localGateStatus, 'skipped');

  const stale = JSON.parse(await readFile(path, 'utf8'));
  await f.advance();
  await writeFile(path, JSON.stringify(stale));
  await assert.rejects(f.run('complete'), /published current head/);
});

test('push-only cannot complete from a failed primary current-head check', async t => {
  const f = await checkout(t);
  await f.run('publish', '--body-file', f.body, '--mode', 'push-only', '--reason', 'User requested publication.', '--skip-review-request');
  const path = recordPath(f.root);
  const saved = JSON.parse(await readFile(path, 'utf8'));
  saved.appLink = { url: saved.url, repository: 'example/project', number: saved.pr };
  await writeFile(path, JSON.stringify(saved));
  f.e.checks[0].conclusion = 'failure';

  await assert.rejects(f.run('complete'), /Completion blocked: NEEDS_FIX/);
});

test('push-only CLI blocks completion and allows repair for a failed regression without review threads', async t => {
  const f = await checkout(t);
  await f.run('publish', '--body-file', f.body, '--mode', 'push-only', '--reason', 'CI runs the regression suites.', '--skip-review-request');
  const path = recordPath(f.root);
  const saved = JSON.parse(await readFile(path, 'utf8'));
  saved.appLink = { url: saved.url, repository: 'example/project', number: saved.pr };
  await writeFile(path, JSON.stringify(saved));
  assert.deepEqual(f.e.pr.reviewThreads.nodes, []);
  for (const name of ['build', 'contributor-tooling-tests', 'runtime-tests']) {
    const check = f.e.checks.find(check => check.name === name);
    check.status = 'in_progress';
    await assert.rejects(f.run('complete'), /Completion blocked: WAITING_CI/);
    check.status = 'completed';
    check.conclusion = 'failure';
    await assert.rejects(f.run('complete'), /Completion blocked: NEEDS_FIX/);
    assert.ok((await f.run('status')).observation.failedChecks.some(check => check.name === name));
    check.conclusion = 'success';
  }
  f.e.checks.find(check => check.name === 'runtime-tests').conclusion = 'failure';
  const repair = await f.run('repair', '--reason', 'Runtime regression failed.');
  assert.equal(repair.status, 'REPAIR_RESERVED');
  assert.equal(repair.repairRounds.length, 1);
});
