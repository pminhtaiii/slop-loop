import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm, writeFile, symlink, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { runMergePair } from '../../scripts/agents/merge-pair.mjs';

test('missing or mismatched per-PR authorization refuses before commands', async () => {
  for (const args of [[], ['--pr', '42'], ['--pr', '42', '--authorized-pr', '43']]) {
    const calls = [];
    await assert.rejects(runMergePair(args, { execute: (...call) => calls.push(call) }), /authorization/i);
    assert.deepEqual(calls, []);
  }
});

const head = 'a'.repeat(40);
const mirrorHead = 'b'.repeat(40);
const publicMerge = 'c'.repeat(40);
const mirrorMerge = 'd'.repeat(40);
const branch = 'feat/example-command';

async function fixture(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'merge-pair-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '.agent-work/pr-workflow'), { recursive: true });
  await writeFile(join(root, 'publication-targets.json'), JSON.stringify({ schemaVersion: 1, submission: { remote: 'submission', base: 'development' } }));
  await writeFile(
    join(root, '.agent-work/pr-workflow/example-command.json'),
    JSON.stringify({ schemaVersion: 1, repository: 'sample/public', branch, base: 'development', pr: options.recordPr ?? 42 }),
  );
  const calls = [];
  const merged = [];
  let currentHead = head;
  let ready = options.initiallyReady ?? false;
  let mirrorReady = options.initiallyReady ?? false;
  let observations = 0;
  let publicViews = 0;
  let time = 0;
  const execute = (binary, args) => {
    calls.push([binary, ...args]);
    const command = args.join(' ');
    if (binary === 'git') {
      if (command === 'rev-parse --show-toplevel') return root;
      if (command === 'worktree list --porcelain -z') return `worktree ${root}\0HEAD ${head}\0branch refs/heads/${branch}\0\0`;
      if (command === 'symbolic-ref --quiet --short HEAD') return branch;
      if (command === 'remote get-url origin') return 'https://github.com/sample/public.git';
      if (command === 'remote get-url submission') {
        if (options.replaceRecord)
          writeFileSync(join(root, '.agent-work/pr-workflow/example-command.json'), JSON.stringify({ schemaVersion: 1, repository: 'sample/public', branch, base: 'development', pr: 43 }));
        return 'https://github.com/sample/mirror.git';
      }
      if (command === 'status --porcelain --untracked-files=all') return options.dirty ? ' M file' : '';
      if (command === 'rev-parse HEAD') return currentHead;
      if (args[0] === 'fetch') return '';
      if (args[0] === 'rev-list') return options.behind ? '1 2' : '0 2';
      if (command === 'merge --no-edit origin/development') {
        currentHead = 'e'.repeat(40);
        return '';
      }
    }
    if (binary === process.execPath) {
      if (args[1] === 'publish') return JSON.stringify({ status: 'PUBLISHED' });
      if (args[1] === 'status') {
        observations++;
        return JSON.stringify({
          schemaVersion: 1,
          repository: 'sample/public',
          branch,
          pr: 42,
          head: currentHead,
          status: (ready ? options.readyStatus : options.status) ?? (ready && observations <= (options.pending ?? 0) ? 'WAITING_CI' : ready ? 'AWAITING_HUMAN_MERGE' : 'READY_FOR_HUMAN'),
          reason: options.reason,
          failedChecks: ready ? (options.readyFailedChecks ?? options.failedChecks) : options.failedChecks,
          reviewPolicy: { decision: (ready ? options.readyDecision : options.decision) ?? 'MERGE_WITHOUT_REVIEW', reason: 'Policy explanation' },
          submission: { repository: 'sample/mirror', number: 7, head: mirrorHead, sourceHead: currentHead, isDraft: !mirrorReady },
        });
      }
    }
    if (binary === 'gh') {
      const mirror = args.some(arg => arg.includes('sample/mirror'));
      if (args[0] === 'api') {
        if (args.at(-1).includes('/annotations')) return JSON.stringify([[{ message: options.annotation }]]);
        const metadata = {
          id: ready && time >= (options.metadataDelay ?? 0) ? 2 : 1,
          name: 'pr-metadata',
          head_sha: currentHead,
          app: { slug: 'github-actions' },
          status: 'completed',
          conclusion: ready && options.metadataFailure ? 'failure' : 'success',
        };
        return JSON.stringify([
          {
            check_runs: mirror
              ? [
                  {
                    id: 88,
                    name: 'build',
                    status: 'completed',
                    conclusion: 'failure',
                    output: { summary: options.mirrorFailure ?? 'Account billing error: spending limit reached', annotations_count: options.annotation ? 1 : 0 },
                  },
                ]
              : [metadata],
          },
        ]);
      }
      if (args[1] === 'ready') {
        if (!mirror) ready = true;
        else mirrorReady = true;
        return '';
      }
      if (args[1] === 'merge') {
        if (mirror && options.mirrorMergeError) throw new Error('Mirror merge rejected');
        merged.push(mirror ? 'mirror' : 'public');
        return '';
      }
      if (args[1] === 'view') {
        if (!mirror) publicViews++;
        return JSON.stringify({
          number: mirror ? 7 : 42,
          headRefName: branch,
          baseRefName: 'development',
          headRefOid: mirror ? mirrorHead : currentHead,
          state: merged.includes(mirror ? 'mirror' : 'public') ? 'MERGED' : 'OPEN',
          isDraft: mirror ? !mirrorReady : !ready,
          mergeable: 'MERGEABLE',
          mergeStateStatus: 'CLEAN',
          title: `${branch}: implement example`,
          body: 'Existing PR description',
          mergeCommit: { oid: mirror ? mirrorMerge : publicMerge },
          ...(mirror && options.mirrorDrift ? { headRefOid: 'f'.repeat(40) } : {}),
          ...(!mirror && options.publicDrift && publicViews > 1 ? { headRefOid: 'f'.repeat(40) } : {}),
        });
      }
    }
    assert.fail(`Unexpected command: ${binary} ${command}`);
  };
  return {
    root,
    calls,
    merged,
    elapsed: () => time,
    run: (...args) =>
      runMergePair(['--pr', '42', '--authorized-pr', '42', '--root', root, ...args], {
        execute,
        now: () => time,
        sleep: async ms => {
          time += ms;
        },
      }),
  };
}

test('authorization replaced while resolving the pair refuses under the lock before effects', async t => {
  const f = await fixture(t, { replaceRecord: true });
  await assert.rejects(f.run(), /authorization/);
  assert.deepEqual(f.merged, []);
  assert.equal(
    f.calls.some(call => call[0] === 'gh' || call[1] === 'fetch' || call[0] === process.execPath),
    false,
  );
});

test('linked or non-regular authorization records refuse before remote IO', async t => {
  for (const linked of [false, true]) {
    await t.test(linked ? 'file symlink' : 'directory', async t => {
      const f = await fixture(t);
      const path = join(f.root, '.agent-work/pr-workflow/example-command.json');
      await rename(path, `${path}.original`);
      if (linked) {
        try {
          await symlink(`${path}.original`, path, 'file');
        } catch (error) {
          if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
          t.skip('Windows does not permit creating file symlinks');
          return;
        }
      } else await mkdir(path);
      await assert.rejects(f.run(), /regular file/);
      assert.equal(
        f.calls.some(call => call[0] === 'gh' || call[1] === 'fetch'),
        false,
      );
    });
  }
});

test('non-billing mirror failures block before either merge', async t => {
  const f = await fixture(t, { mirrorFailure: 'Tests failed: assertion mismatch' });
  await assert.rejects(f.run(), /Failed mirror checks: build/);
  assert.deepEqual(f.merged, []);
});

test('a mirror account-locked annotation permits the merge and is reported', async t => {
  const f = await fixture(t, { mirrorFailure: 'Workflow could not start', annotation: 'Account locked; contact support' });
  const result = await f.run();
  assert.equal(result.status, 'MERGED');
  assert.match(result.mirror.ci[0].reason, /Account locked/);
});

test('merges public before mirror with full reviewed heads and reports billing failures and merge commits', async t => {
  const f = await fixture(t);
  const result = await f.run();
  assert.equal(result.status, 'MERGED');
  assert.deepEqual(f.merged, ['public', 'mirror']);
  assert.deepEqual(
    f.calls.filter(call => call[0] === 'gh' && call[2] === 'merge'),
    [
      ['gh', 'pr', 'merge', '42', '--repo', 'sample/public', '--merge', '--match-head-commit', head],
      ['gh', 'pr', 'merge', '7', '--repo', 'sample/mirror', '--merge', '--match-head-commit', mirrorHead],
    ],
  );
  assert.equal(result.public.mergeCommit, publicMerge);
  assert.equal(result.mirror.mergeCommit, mirrorMerge);
  assert.match(JSON.stringify(result.mirror.ci), /billing/);
  assert.equal(f.calls.filter(call => call[0] === 'gh' && call[2] === 'ready').length, 2);
});

test('waits for pending final-head checks and a new pr-metadata run after ready', async t => {
  const f = await fixture(t, { pending: 3, metadataDelay: 45_000 });
  assert.equal((await f.run()).status, 'MERGED');
  assert.equal(f.elapsed(), 45_000);
  const ready = f.calls.findIndex(call => call[0] === 'gh' && call[2] === 'ready');
  const merge = f.calls.findIndex(call => call[0] === 'gh' && call[2] === 'merge');
  assert.ok(f.calls.slice(ready + 1, merge).filter(call => call[0] === process.execPath && call[2] === 'status').length >= 4);
});

test('refreshes a behind branch and republishes through push-only workflow before ready and merge', async t => {
  const f = await fixture(t, { behind: true });
  assert.equal((await f.run()).public.head, 'e'.repeat(40));
  const publish = f.calls.findIndex(call => call[0] === process.execPath && call[2] === 'publish');
  const ready = f.calls.findIndex(call => call[0] === 'gh' && call[2] === 'ready');
  assert.ok(publish > 0 && publish < ready);
  assert.ok(f.calls[publish].includes('push-only'));
  assert.ok(f.calls.some(call => call.join(' ') === 'git merge --no-edit origin/development'));
});

test('failed required checks and blocking review decisions stop with named reasons', async t => {
  for (const options of [
    { status: 'NEEDS_FIX', failedChecks: [{ name: 'static-lint', conclusion: 'failure' }] },
    { decision: 'SECOND_REVIEW' },
    { decision: 'WAIT_FOR_REVIEW' },
    { status: 'BLOCKED', reason: 'GitHub reports an unmet merge requirement.' },
  ]) {
    const f = await fixture(t, options);
    await assert.rejects(f.run(), new RegExp(options.failedChecks?.[0].name ?? options.decision ?? options.reason));
    assert.deepEqual(f.merged, []);
  }
});

test('retained PR authorization mismatch and dirty checkout refuse before remote IO', async t => {
  for (const options of [{ recordPr: 43 }, { dirty: true }]) {
    const f = await fixture(t, options);
    await assert.rejects(f.run(), /authorization|clean checkout/);
    assert.equal(
      f.calls.some(call => call[0] !== 'git' || call[1] === 'fetch'),
      false,
    );
  }
});

test('rechecks required checks and review policy after ready and bounds pending waits', async t => {
  for (const [options, reason] of [
    [{ readyStatus: 'NEEDS_FIX', readyFailedChecks: [{ name: 'pr-metadata', conclusion: 'failure' }] }, /pr-metadata/],
    [{ readyDecision: 'SECOND_REVIEW' }, /SECOND_REVIEW: Policy explanation/],
    [{ status: 'WAITING_CI', readyStatus: 'WAITING_CI' }, /Timed out/],
    [{ metadataDelay: Infinity }, /pr-metadata after ready/],
  ]) {
    const f = await fixture(t, options);
    await assert.rejects(f.run(), reason);
    assert.deepEqual(f.merged, []);
    assert.ok(f.elapsed() <= 2_700_000);
  }
});

test('MERGE_AFTER_FIXES permits the merge', async t => {
  const f = await fixture(t, { decision: 'MERGE_AFTER_FIXES', readyDecision: 'MERGE_AFTER_FIXES' });
  assert.equal((await f.run()).status, 'MERGED');
});

test('changed public or mirror heads refuse before either merge', async t => {
  for (const options of [{ mirrorDrift: true }, { publicDrift: true }]) {
    const f = await fixture(t, options);
    await assert.rejects(f.run(), /changed|identity/);
    assert.deepEqual(f.merged, []);
  }
});

test('mirror merge failure reports the completed public merge without retrying', async t => {
  const f = await fixture(t, { mirrorMergeError: true });
  await assert.rejects(f.run(), new RegExp(`Public PR 42 merged as ${publicMerge}; mirror merge failed: Mirror merge rejected`));
  assert.deepEqual(f.merged, ['public']);
  assert.equal(f.calls.filter(call => call[0] === 'gh' && call[2] === 'merge').length, 2);
});

test('a pr-metadata failure observed after status stops immediately with its name', async t => {
  const f = await fixture(t, { metadataFailure: true });
  await assert.rejects(f.run(), /Failed required checks: pr-metadata \(failure\)/);
  assert.equal(f.elapsed(), 0);
  assert.deepEqual(f.merged, []);
});

test('already-ready pairs do not require another ready transition', async t => {
  const f = await fixture(t, { initiallyReady: true });
  assert.equal((await f.run()).status, 'MERGED');
  assert.equal(
    f.calls.some(call => call[0] === 'gh' && call[2] === 'ready'),
    false,
  );
});
