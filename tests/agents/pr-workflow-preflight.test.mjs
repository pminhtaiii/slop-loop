import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runWorkflow } from '../../scripts/agents/pr-workflow.mjs';
import { checkout } from './support/pr-workflow-fixture.mjs';

const assertNoPublicationWrites = calls =>
  assert.equal(
    calls.some(call => (call[0] === 'git' && call[1] === 'push') || (call[0] === 'gh' && call[1] === 'pr' && ['create', 'edit', 'comment'].includes(call[2]))),
    false,
  );

test('preflight reports freshness, dirty paths, naming, and size without publishing', async t => {
  const f = await checkout(t);
  const first = await f.run('preflight');
  assert.equal(first.status, 'READY_TO_WORK');
  assert.equal(first.ahead, 1);
  assert.equal(first.behind, 0);
  assert.equal(first.size.reviewable, 1);
  assert.equal(
    f.calls.some(call => call[0] === 'gh' || call.includes('push') || call[0] === process.execPath),
    false,
  );
  await writeFile(join(f.root, 'unfinished.md'), 'retain this work\n');
  const dirty = await f.run('preflight');
  assert.equal(dirty.status, 'BLOCKED');
  assert.match(dirty.dirty, /unfinished\.md/);
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: f.root, encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const advanced = git('commit-tree', 'HEAD^{tree}', '-p', 'origin/main', '-m', 'base advances');
  git('update-ref', 'refs/remotes/origin/main', advanced);
  assert.equal((await f.run('preflight')).behind, 1);
  git('checkout', '-b', 'wrong-name');
  assert.equal((await f.run('preflight')).branchValid, false);
  assert.equal(await readFile(join(f.root, 'unfinished.md'), 'utf8'), 'retain this work\n');
  await assert.rejects(
    runWorkflow(['preflight', '--root', f.root], {
      execute(binary, args, cwd, timeout) {
        if (binary === 'git' && args[0] === 'fetch') throw new Error('Fetch unavailable');
        return f.execute(binary, args, cwd, timeout);
      },
    }),
    /Fetch unavailable/,
  );
});

test('preflight measures the fetched main tip even without a tracking refspec', async t => {
  const f = await checkout(t);
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: f.root, encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const remote = join(f.root, '.agent-work/remote.git');
  git('init', '--bare', '--quiet', remote);
  git('push', remote, 'refs/remotes/origin/main:refs/heads/main');
  const advanced = git('commit-tree', 'HEAD^{tree}', '-p', 'origin/main', '-m', 'remote base advances');
  git('push', remote, `${advanced}:refs/heads/main`);
  git('config', `url.${remote.split('\\').join('/')}.insteadOf`, 'https://github.com/example/project.git');
  git('config', '--unset-all', 'remote.origin.fetch');
  const report = await runWorkflow(['preflight', '--root', f.root], {
    execute(binary, args, cwd, timeout) {
      // Keep the origin identity seam GitHub-shaped while real Git fetches a local remote.
      if (binary === 'git' && args[0] === 'remote' && args[1] === 'get-url') return 'https://github.com/example/project.git';
      const result = spawnSync(binary, args, { cwd, timeout, encoding: 'utf8', windowsHide: true });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    },
  });
  assert.equal(report.base, advanced);
  assert.equal(report.behind, 1);
  assert.equal(report.status, 'BLOCKED');
});

test('a failed local gate never pushes or opens a PR', async t => {
  const f = await checkout(t);
  f.fail();
  await assert.rejects(f.run('publish', '--body-file', f.body), /Local gate failed/);
  assert.equal(
    f.calls.some(call => (call[0] === 'git' && call[1] === 'push') || (call[0] === 'gh' && call[2] === 'create')),
    false,
  );
});

test('legacy configuration cannot trigger a second target or change the public base', async t => {
  const f = await checkout(t);
  await writeFile(join(f.root, 'publication-targets.json'), JSON.stringify({ schemaVersion: 1, submission: { remote: 'submission', base: 'development' } }));
  const committed = spawnSync('git', ['add', 'publication-targets.json'], { cwd: f.root, windowsHide: true });
  assert.equal(committed.status, 0);
  const saved = spawnSync('git', ['commit', '--quiet', '-m', 'retain legacy configuration'], { cwd: f.root, windowsHide: true });
  assert.equal(saved.status, 0);
  f.calls.length = 0;
  const result = await f.run('publish', '--body-file', f.body);
  assert.equal(result.base, 'main');
  assert.equal('submission' in result, false);
  await f.run('status');
  const creates = f.calls.filter(call => call[0] === 'gh' && call[1] === 'pr' && call[2] === 'create');
  assert.equal(creates.length, 1);
  const [create] = creates;
  assert.equal(create[create.indexOf('--repo') + 1], 'example/project');
  assert.equal(create[create.indexOf('--base') + 1], 'main');
  assert.deepEqual(
    f.calls.filter(call => call[1] === 'push').map(call => call[3]),
    ['origin'],
  );
  assert.equal(
    f.calls.some(call => call.includes('submission')),
    false,
  );
});

test('multiple or redirected origin push URLs stop publication before any remote write', async t => {
  const f = await checkout(t);
  for (const url of ['https://github.com/example/other.git', 'https://github.com/example/project.git']) {
    const config = spawnSync('git', ['config', '--add', 'remote.origin.pushurl', url], { cwd: f.root, windowsHide: true });
    assert.equal(config.status, 0);
    await assert.rejects(f.run('publish', '--body-file', f.body), /exactly one push URL/);
  }
  assert.equal(
    f.calls.some(call => call[1] === 'push' || call[2] === 'create'),
    false,
  );
});

test('closed PRs skip expensive gates and PR changes during gates prevent push', async t => {
  const f = await checkout(t);
  await f.run('publish', '--body-file', f.body);
  f.e.pr.state = 'MERGED';
  f.calls.length = 0;
  await assert.rejects(f.run('publish', '--body-file', f.body), { message: 'Recorded PR is closed or replaced; start a new feature branch instead of resetting its budget.' });
  assertNoPublicationWrites(f.calls);
  assert.equal(
    f.calls.some(call => call[0] === process.execPath),
    false,
  );
  f.e.pr.state = 'OPEN';
  for (const change of ['closed', 'head']) {
    f.calls.length = 0;
    const oldHead = f.e.pr.headRefOid;
    await assert.rejects(
      runWorkflow(['publish', '--body-file', f.body, '--summary', 'fix lifecycle race', '--root', f.root], {
        execute(binary, args, cwd, timeout) {
          const output = f.execute(binary, args, cwd, timeout);
          if (binary === process.execPath && args[0].endsWith('check-runtime.mjs')) {
            if (change === 'closed') f.e.pr.state = 'MERGED';
            else f.e.pr.headRefOid = 'external-commit';
          }
          return output;
        },
      }),
      { message: change === 'closed' ? 'Recorded PR is closed or replaced; start a new feature branch instead of resetting its budget.' : 'PR changed before publishing; inspect its current head.' },
    );
    assertNoPublicationWrites(f.calls);
    f.e.pr.state = 'OPEN';
    f.e.pr.headRefOid = oldHead;
  }
});

test('push-only rechecks closed and changed PR identity before publication writes', async t => {
  const f = await checkout(t);
  await f.run('publish', '--body-file', f.body);
  f.e.pr.state = 'MERGED';
  f.calls.length = 0;
  await assert.rejects(f.run('publish', '--body-file', f.body, '--mode', 'push-only', '--reason', 'User requested push-only publication.'), {
    message: 'Recorded PR is closed or replaced; start a new feature branch instead of resetting its budget.',
  });
  assertNoPublicationWrites(f.calls);
  assert.equal(
    f.calls.some(call => call[0] === process.execPath),
    false,
  );

  f.e.pr.state = 'OPEN';
  const oldHead = f.e.pr.headRefOid;
  for (const change of ['closed', 'head']) {
    f.calls.length = 0;
    let cleanStatusCalls = 0;
    const rejection = runWorkflow(
      ['publish', '--body-file', f.body, '--summary', 'add the example workflow', '--mode', 'push-only', '--reason', 'User requested push-only publication.', '--root', f.root],
      {
        execute(binary, args, cwd, timeout) {
          const output = f.execute(binary, args, cwd, timeout);
          // With local gates skipped, the second clean check is the pre-push identity boundary.
          if (binary === 'git' && args[0] === 'status' && args.includes('--porcelain') && ++cleanStatusCalls === 2) {
            if (change === 'closed') f.e.pr.state = 'MERGED';
            else f.e.pr.headRefOid = 'external-commit';
          }
          return output;
        },
      },
    );
    await assert.rejects(rejection, {
      message: change === 'closed' ? 'Recorded PR is closed or replaced; start a new feature branch instead of resetting its budget.' : 'PR changed before publishing; inspect its current head.',
    });
    assertNoPublicationWrites(f.calls);
    assert.equal(
      f.calls.some(call => call[0] === process.execPath),
      false,
    );
    f.e.pr.state = 'OPEN';
    f.e.pr.headRefOid = oldHead;
  }
});

test('historical development accounting permits only merged observations and a fresh main-based branch', async t => {
  const f = await checkout(t);
  const path = join(f.root, '.agent-work/pr-workflow/010-tooling-example.json');
  const original = JSON.parse(await readFile(path, 'utf8'));
  const retained = JSON.stringify({ ...original, base: 'development', pr: 1, repairRounds: [{ head: f.e.head }], submission: { number: 9 } });
  await writeFile(path, retained);
  f.e.pr.baseRefName = 'development';
  const next = () => f.run('prepare-next', '--branch', 'feat/tooling-next-work');
  await assert.rejects(next(), /merged/);
  f.e.pr.state = 'MERGED';
  f.e.pr.number = 2;
  await assert.rejects(next(), /merged/);
  f.e.pr.number = 1;
  const status = await f.run('status');
  assert.equal(status.status, 'MERGED');
  assert.equal(status.pr, 1);
  assert.equal(status.repairRounds, 1);
  assert.equal('submission' in status, false);
  await assert.rejects(f.run('publish', '--body-file', f.body), /mismatched/);
  await assert.rejects(f.run('ready'), /mismatched/);
  const result = await next();
  assert.equal(result.head, f.execute('git', ['rev-parse', 'origin/main']));
  assert.equal(await readFile(path, 'utf8'), retained);
  assert.equal(
    f.calls.some(call => call.includes('submission') || call[1] === 'push'),
    false,
  );
});

test('prepare-next preserves the merged feature and refuses dirty, unmerged or existing targets', async t => {
  const f = await checkout(t);
  await f.run('publish', '--body-file', f.body);
  const target = 'feat/tooling-next-work';
  await assert.rejects(f.run('prepare-next', '--branch', target), /merged/);
  f.e.pr.state = 'MERGED';
  await writeFile(join(f.root, 'dirty.md'), 'keep me');
  await assert.rejects(f.run('prepare-next', '--branch', target), /clean/);
  assert.equal(await readFile(join(f.root, 'dirty.md'), 'utf8'), 'keep me');
  await rm(join(f.root, 'dirty.md'));
  await assert.rejects(f.run('prepare-next', '--branch', 'feat/010-tooling-example'), /scope/);
  const source = f.e.head;
  const result = await f.run('prepare-next', '--branch', target);
  assert.equal(result.branch, target);
  assert.equal(result.status, 'READY_TO_WORK');
  const git = (...args) => spawnSync('git', args, { cwd: f.root, encoding: 'utf8', windowsHide: true });
  assert.equal(git('rev-parse', 'feat/010-tooling-example').stdout.trim(), source);
  assert.equal(git('rev-parse', 'HEAD').stdout.trim(), git('rev-parse', 'origin/main').stdout.trim());
  assert.notEqual(git('rev-parse', '--abbrev-ref', '@{upstream}').status, 0, 'new branch must not track main');
  assert.equal(
    f.calls.some(call => ['reset', 'clean'].includes(call[1]) || call.includes('--force')),
    false,
  );
});

test('publication tracks the remote feature and post-squash preparation survives its remote deletion', async t => {
  const f = await checkout(t);
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: f.root, encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const remote = join(f.root, '.agent-work/remote.git');
  git('init', '--bare', '--quiet', remote);
  git('push', remote, 'refs/remotes/origin/main:refs/heads/main');
  git('config', `url.${remote.split('\\').join('/')}.insteadOf`, 'https://github.com/example/project.git');
  const execute = (binary, args, cwd, timeout) => {
    if (binary !== 'git') return f.execute(binary, args, cwd, timeout);
    if (args[0] === 'remote' && args[1] === 'get-url') return 'https://github.com/example/project.git';
    return git(...args);
  };
  await runWorkflow(['publish', '--root', f.root, '--body-file', f.body, '--summary', 'configure remote tracking'], { execute });
  assert.equal(git('rev-parse', '--abbrev-ref', '@{upstream}'), 'origin/feat/010-tooling-example');
  const source = git('rev-parse', 'HEAD');
  const squash = git('commit-tree', 'HEAD^{tree}', '-p', 'origin/main', '-m', 'squash merge');
  git('push', remote, `${squash}:refs/heads/main`);
  git('push', remote, '--delete', 'feat/010-tooling-example');
  f.e.pr.state = 'MERGED';
  const result = await runWorkflow(['prepare-next', '--root', f.root, '--branch', 'feat/tooling-fresh'], { execute });
  assert.equal(result.head, squash);
  assert.equal(git('rev-parse', 'feat/010-tooling-example'), source);
  assert.equal(git('status', '--porcelain'), '');
});
