import assert from 'node:assert/strict';
import test from 'node:test';
import { observeHeldDockerWorkspace, recoveryCallAllowed, recoveryCallCurrent, verifyDockerLifecycleAnchor } from '../../../src/foundation/docker-workspace-recovery.ts';
import type { CreateLifecycleOptions } from '../../../src/foundation/docker-workspace-types.ts';
import type { WorkspaceRecoveryObservationHandle } from '../../../src/persistence/adapters/workspace-operation-authority.ts';
import type { PinnedDockerHost } from '../../../src/foundation/docker-workspace-host.ts';
test('held observation refuses fabricated host/handles before loading A or dispatching', async () => {
  assert.equal(
    (await observeHeldDockerWorkspace({ host: { tier: 'controlled' }, profile: null } as unknown as CreateLifecycleOptions & { observation: WorkspaceRecoveryObservationHandle })).status,
    'refused',
  );
  const host = {} as PinnedDockerHost;
  for (const scope of [undefined, {}, Object.freeze({ kind: 'workspace-effect-scope', operationId: 'op-copied' })]) {
    assert.equal(recoveryCallCurrent(scope, host, ['container', 'create']), false);
    assert.equal(await recoveryCallAllowed(scope, host, ['container', 'create']), false);
  }
});

import type { LifecycleJournal, DockerProfile } from '../../../src/foundation/docker-workspace-types.ts';
test('only initial bootstrap resumes confirmed partial volumes and prior anchor history blocks it', { timeout: 5000 }, async () => {
  const journal: LifecycleJournal = { volumes: { repo: { role: 'repo', state: 'created', operationId: 'op-initial' } }, containers: {}, anchor: null };
  let calls = 0;
  const inspect = async () => {
    calls++;
    return null;
  };
  const profile = {} as DockerProfile;
  await verifyDockerLifecycleAnchor(journal, profile, { repo: 'repo', scratch: 'scratch' }, 'bound', true, inspect);
  await assert.rejects(verifyDockerLifecycleAnchor(journal, profile, { repo: 'repo', scratch: 'scratch' }, 'bound', false, inspect), /ANCHOR_MISSING/u);
  journal.containers['anchor-original'] = { kind: 'anchor', state: 'removed', id: 'a'.repeat(64), intent: `sha256:${'b'.repeat(64)}`, operationId: 'op-initial', exitCode: null };
  await assert.rejects(verifyDockerLifecycleAnchor(journal, profile, { repo: 'repo', scratch: 'scratch' }, 'bound', true, inspect), /ANCHOR_MISSING/u);
  assert.equal(calls, 0);
});
