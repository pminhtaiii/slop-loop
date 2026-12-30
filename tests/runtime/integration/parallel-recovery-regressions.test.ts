import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, linkSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { currentActivity, planActivity, type ActivityEvent } from '../../../src/runtime/task-activity.ts';
import { resumeFixture } from './parallel-resume.fixture.ts';
import { isolationFixture } from './parallel-isolation.fixture.ts';

test('scheduler and host progress advance separately through rollback recovery', t => {
  const folder = mkdtempSync(join(tmpdir(), 'studio-activity-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const location = { folder, workspace: join(folder, 'work'), taskId: 'task', owner: 'owner' };
  let publish: ((event: ActivityEvent) => void) | undefined;
  const activity = planActivity(
    location,
    'capture',
    {
      onPlan: send => {
        publish = send;
      },
    },
    'en',
  );
  const finish = activity.approved('Fix discount validation', 'plan');
  assert.ok(publish);
  const read = () => currentActivity(location, 'capture', 'en')?.text;
  activity.update({ sequence: 1, rows: [{ role: 'coder', action: 'edit' }] });
  const rollback = join(folder, 'activity.sqlite-journal');
  writeFileSync(rollback, '');
  publish({ sequence: 1, rows: [{ role: 'coder', action: 'test' }] });
  assert.match(String(read()), /Testing discount/);
  activity.update({ sequence: 1, rows: [{ role: 'coder', action: 'repair' }] });
  assert.match(String(read()), /Testing discount/);
  activity.update({ sequence: 2, rows: [{ role: 'coder', action: 'repair' }] });
  assert.match(String(read()), /Correcting discount/);
  writeFileSync(rollback, '');
  linkSync(rollback, join(folder, 'alias'));
  assert.equal(read(), undefined);
  finish();
});

test('simultaneous thread inspections recover the same saved plan without dispatch', async t => {
  const f = await resumeFixture({ pause: 'scheduled' });
  t.after(f.close);
  await f.start();
  assert.equal((await f.approve()).status, 'held');
  await f.restart();
  const [first, second] = await Promise.all([f.recover(), f.recover()]);
  assert.equal(first.status, 'recovered');
  assert.deepEqual(second, first);
  assert.deepEqual(f.events, ['investigator']);
});

test('retirement resumes after the assignment inventory is saved with reflogs enabled', async t => {
  let interrupt = false;
  let marker = '';
  const f = await isolationFixture(true, true, owner => ({
    ...owner,
    assignment: { ...owner.assignment, permitted: () => !(interrupt && existsSync(marker)) && owner.assignment?.permitted() === true },
  }));
  t.after(f.close);
  f.git('config', 'core.logAllRefUpdates', 'always');
  const task = await f.start();
  await task.approve();
  assert.ok(f.observed.writer);
  marker = f.observed.writer + '.removal.json';
  const { revision } = await task.retire();
  assert.equal(typeof revision, 'string');
  interrupt = true;
  assert.equal((await task.retire(String(revision))).status, 'held');
  assert.ok(existsSync(marker));
  interrupt = false;
  const extra = join(f.observed.writer, 'unexpected.py');
  writeFileSync(extra, 'preserve');
  assert.equal((await task.retire(String(revision))).status, 'held');
  assert.ok(existsSync(extra));
  rmSync(extra);
  assert.equal((await task.retire(String(revision))).status, 'retired');
  assert.equal(f.worktrees().length, 1);
});
