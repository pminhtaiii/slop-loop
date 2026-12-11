import { disposeWorkspacePolicy } from '../../../src/foundation/docker-workspace-disposition.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { observeWorkspaceCleanup } from '../../../src/runtime/real-tier-workspace-cleanup.ts';
test('terminal cleanup reports exact retention and preserves failed or mismatched observations', async () => {
  const retained = { taskId: 'task', workspaceId: 'workspace', disposition: 'retained' as const, reason: 'anchored-originals' as const };
  assert.deepEqual(await observeWorkspaceCleanup({ disposeWorkspace: async () => retained }, 'task', 'workspace'), retained);
  const failed = { taskId: 'task', workspaceId: 'workspace', disposition: 'failed', reason: 'workspace-disposition-unavailable' };
  assert.deepEqual(
    await observeWorkspaceCleanup(
      {
        disposeWorkspace: async () => {
          throw new Error('failed');
        },
      },
      'task',
      'workspace',
    ),
    failed,
  );
  assert.deepEqual(await observeWorkspaceCleanup({ disposeWorkspace: async () => ({ ...retained, workspaceId: 'foreign' }) }, 'task', 'workspace'), failed);
});

test('real held prefixes and foreign tasks refuse a successful disposition without invoking release', async () => {
  let releases = 0;
  const release = async () => {
    releases++;
  };
  await assert.rejects(disposeWorkspacePolicy('task', 'workspace', undefined, true, true, release), /WORKSPACE_DISPOSITION_UNVERIFIED/u);
  await assert.rejects(disposeWorkspacePolicy('foreign', 'workspace', 'task', true, true, release), /WORKSPACE_TASK_MISMATCH/u);
  assert.equal(releases, 0);
  assert.equal((await disposeWorkspacePolicy('task', 'workspace', 'task', true, true, release)).disposition, 'retained');
  assert.equal(releases, 0);
  assert.equal((await disposeWorkspacePolicy('task', 'workspace', 'task', false, false, release)).disposition, 'released');
  assert.equal(releases, 1);
  await assert.rejects(
    disposeWorkspacePolicy('task', 'workspace', 'task', false, false, async () => {
      throw new Error('real mock cleanup failure');
    }),
    /real mock cleanup failure/u,
  );
});
