import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, writeFileSync, renameSync, symlinkSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { isolationFixture } from './parallel-isolation.fixture.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import type { AssignmentOwnership } from '../../../src/runtime/task-host.ts';

test('Studio runs the approved coder in a clean, detached assignment checkout and retains a scoped private submission', async t => {
  const f = await isolationFixture();
  t.after(f.close);
  const before = f.state();
  const task = await f.start();
  const prefix = 'refs/studio/' + task.taskId + '/';
  const baseline = f.git('rev-parse', prefix + 'baseline');
  const result = await task.approve();
  assert.ok(f.observed.writer, JSON.stringify(result));
  assert.equal(f.observed.base, baseline);
  assert.equal(f.observed.dirty, '');
  assert.equal(f.git('rev-parse', baseline + '^{tree}'), f.tree);
  assert.equal(f.worktrees().length, 3);
  const ref = f
    .git('for-each-ref', '--format=%(refname)', prefix)
    .split('\n')
    .filter(r => r.startsWith(prefix + 'assignment-'));
  assert.equal(ref.length, 1);
  const commit = f.git('rev-parse', String(ref[0]));
  assert.equal(f.git('rev-parse', commit + '^'), baseline);
  assert.equal(f.git('diff', '--name-only', baseline, commit), 'main.py');
  assert.equal(f.git('show', commit + ':main.py'), 'def valid(day): return day <= 30');
  assert.equal(f.git('rev-parse', commit + '^{tree}'), f.git('rev-parse', prefix + 'checkpoint^{tree}'));
  assert.equal(f.git('rev-parse', task.branch), before[0]);
  assert.deepEqual(f.state(), before);
  assert.ok(isObj(result.verification) && result.verification.status === 'approval', JSON.stringify(result));
  const { revision } = await task.retire();
  assert.equal(typeof revision, 'string');
  const writer = f.observed.writer;
  f.git('worktree', 'lock', writer);
  assert.equal((await task.retire(String(revision))).status, 'held');
  assert.equal(f.worktrees().length, 3);
  f.git('worktree', 'unlock', writer);
  const file = join(writer, 'added.py');
  const clean = readFileSync(file);
  writeFileSync(file, 'changed');
  assert.equal((await task.retire(String(revision))).status, 'held');
  assert.equal(readFileSync(file, 'utf8'), 'changed');
  writeFileSync(file, clean);
  f.git('update-ref', String(ref[0]), baseline, commit);
  assert.equal((await task.retire(String(revision))).status, 'held');
  assert.equal(f.git('rev-parse', String(ref[0])), baseline);
  f.git('update-ref', String(ref[0]), commit, baseline);
  assert.equal((await task.retire(String(revision))).status, 'retired');
  assert.equal(f.worktrees().length, 1);
  assert.equal(f.git('for-each-ref', '--format=%(refname)', prefix), '');
  assert.equal(f.git('rev-parse', task.branch), before[0]);
  assert.deepEqual(f.state(), before);
});

test('only a current, active assignment may extend its initial write reservation within the approved scope', async t => {
  let retained: AssignmentOwnership | undefined;
  const results: boolean[] = [];
  const f = await isolationFixture(true, true, owner => ({
    ...owner,
    assignment: { permitted: () => true, initial: () => [], permitExtension: paths => paths.every(path => path === 'main.py') },
    async admit(request, approved) {
      const plan = await owner.admit(request, approved);
      if (!plan || !approved) return plan;
      return {
        ...plan,
        async takeOwnership(lease: AssignmentOwnership) {
          retained = lease;
          const rev = lease.revision;
          const reason = 'Implement the approved change';
          results.push(await lease.extend(rev, ['main.py', 'added.py'], reason), await lease.extend(rev, ['MAIN.py'], reason), await lease.extend(rev, ['main.py'], ' '));
          results.push(...(await Promise.all([lease.extend(rev, ['main.py'], reason), lease.extend(rev, ['main.py'], reason)])));
          results.push(await lease.extend(rev, ['main.py'], reason));
        },
      };
    },
  }));
  t.after(f.close);
  const task = await f.start();
  const result = await task.approve();
  assert.deepEqual(results, [false, false, false, true, false, false]);
  assert.ok(retained);
  assert.equal(retained.extensions.length, 1);
  assert.equal(retained.extensions[0]?.reason, 'Implement the approved change');
  assert.ok(Number.isFinite(Date.parse(retained.extensions[0]?.at ?? '')));
  assert.deepEqual(retained.extensions[0]?.paths, ['main.py']);
  assert.notEqual(retained.extensions[0]?.prior, retained.revision);
  assert.equal(await retained.extend(retained.revision, ['main.py'], 'After handoff'), false);
  assert.ok(isObj(result.verification) && result.verification.status === 'approval', JSON.stringify(result));
  assert.equal(f.observed.runnerWrite, false);
});

test('without an additional host grant the approved single coder uses the existing checkpoint only', async t => {
  const f = await isolationFixture(true, false);
  t.after(f.close);
  const before = f.state();
  const task = await f.start();
  const result = await task.approve();
  assert.ok(isObj(result.verification) && result.verification.status === 'approval', JSON.stringify(result));
  assert.equal(f.observed.writer, undefined);
  assert.equal(f.worktrees().length, 2);
  assert.doesNotMatch(f.git('for-each-ref', '--format=%(refname)', 'refs/studio/'), /assignment-/);
  assert.deepEqual(f.state(), before);
});

for (const failure of ['rename', 'deletion', 'mode change', 'changed base', 'directory link', 'unknown ownership', 'permission loss'] as const) {
  test('submission is held after a tool grant when the checkout shows ' + failure, async t => {
    let granted = false;
    let contention: unknown;
    const f = await isolationFixture(true, true, owner => ({
      ...owner,
      async admit(request, approved) {
        const plan = await owner.admit(request, approved);
        if (!plan || !approved) return plan;
        return {
          ...plan,
          async grant(input, patch) {
            const grant = await plan.grant(input, patch);
            assert.ok(grant);
            const writer = f.observed.writer;
            assert.ok(writer);
            const file = join(writer, 'added.py');
            switch (failure) {
              case 'rename':
                contention = (await task.approve()).status;
                renameSync(file, join(writer, 'other.py'));
                break;
              case 'deletion':
                unlinkSync(file);
                break;
              case 'mode change':
                f.git('-C', writer, 'update-index', '--chmod=+x', 'added.py');
                break;
              case 'changed base':
                f.git('-C', writer, 'update-ref', '--no-deref', 'HEAD', f.git('rev-parse', 'HEAD'));
                break;
              case 'directory link':
                symlinkSync(join(writer, 'tests'), join(writer, 'linked'), 'junction');
                break;
              case 'unknown ownership':
                // Open the existing hidden marker without the create flag on Windows.
                writeFileSync(join(writer, '.git'), 'missing', { flag: 'r+' });
                break;
              case 'permission loss':
                f.env.STUDIO_ASSIGNMENT_WORKTREES = '0';
                break;
            }
            granted = true;
            return grant;
          },
        };
      },
    }));
    t.after(f.close);
    const before = f.state();
    const task = await f.start();
    const result = await task.approve();
    assert.equal(granted, true, failure);
    assert.equal(result.status, 'held');
    if (failure === 'rename') {
      assert.equal(contention, 'held');
      assert.equal((await task.approve()).status, 'held');
      assert.equal((await task.retire()).status, 'held');
    }
    assert.deepEqual(f.events, ['reproduce', 'investigator', 'coder']);
    const prefix = 'refs/studio/' + task.taskId + '/';
    assert.equal(f.git('rev-parse', prefix + 'checkpoint'), f.git('rev-parse', prefix + 'baseline'));
    assert.doesNotMatch(f.git('for-each-ref', '--format=%(refname)', prefix), /assignment-/);
    assert.equal(f.git('rev-parse', task.branch), before[0]);
    assert.deepEqual(f.state(), before);
  });
}
