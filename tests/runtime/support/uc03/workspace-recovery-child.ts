/** Controlled public-route process barrier; substrate state persists independently of IPC and handles. */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { resolveRealTierAssembly } from '../../../../src/runtime/real-tier-assembly.ts';
import { bindRealTierTask, restoreRealTierTask, type RealTierBindingOptions } from '../../../../src/runtime/real-tier-task-binding.ts';
import type { RealTierEnvironment } from '../../../../src/runtime/real-tier-profile.ts';
import { recoverRealTierWorkspaceOwner } from '../../../../src/runtime/real-tier-workspace-owner.ts';
import { createVolumeSpawn } from '../docker-volume-spawn.ts';

const [mode, root, envText, optionsText] = process.argv.slice(2);
assert.ok(root && envText && optionsText);
const docker = createVolumeSpawn(join(root, 'controlled-substrate.json'));
const assembly = resolveRealTierAssembly({
  env: JSON.parse(envText) as RealTierEnvironment,
  stateRoot: join(root, 'state'),
  revision: 'a'.repeat(40),
  spawn: docker.spawn,
  fetch: async () => {
    throw new Error('provider forbidden');
  },
});
assert.equal(assembly.status, 'assembly-ready');
if (assembly.status !== 'assembly-ready') throw new Error('assembly unavailable');
const options = JSON.parse(optionsText) as RealTierBindingOptions;
if (mode === 'initial' || mode === 'pending') {
  const bound = await bindRealTierTask(assembly, options);
  assert.equal(bound.status, 'task-bound');
  if (bound.status !== 'task-bound') throw new Error('binding unavailable');
  if (mode === 'pending') {
    await assert.rejects(
      assembly.workspaceManager.within(bound.ids.workspaceId, 'repository-patch', undefined, async () => {
        await assembly.workspaceManager.acquireWriteLease(bound.ids.workspaceId);
      }),
      /WORKSPACE_EFFECT_UNRESOLVED/u,
    );
  }
  process.send?.({ status: 'barrier', pid: process.pid, ids: bound.ids, repositoryRoot: bound.repositoryRoot });
} else {
  const restored = await restoreRealTierTask(assembly, options);
  assert.equal(restored.status, 'host-restored');
  if (restored.status !== 'host-restored') throw new Error('host facts unavailable');
  await assert.rejects(recoverRealTierWorkspaceOwner(assembly, restored.ids), /WORKSPACE_OWNER_REQUIRED/u);
  const binding = await bindRealTierTask(assembly, options);
  assert.deepEqual(binding, { status: 'unavailable', reasonCode: 'workspace-reattachment-required', path: '$' });
  assert.equal(docker.calls.length, 0);
  process.send?.({ status: 'held', pid: process.pid, ids: restored.ids, repositoryRoot: restored.repositoryRoot });
}
process.channel?.ref();
setInterval(() => undefined, 1000);
