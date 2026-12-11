import test from 'node:test';
import assert from 'node:assert/strict';
import { DockerWorkspaceManager } from '../../../src/foundation/docker-workspace-manager.ts';
import type { BorrowedExclusiveLease, DockerLifecycleController, DockerProfile } from '../../../src/foundation/docker-workspace-types.ts';
import { finiteConsequentialAction } from '../../../src/foundation/consequential-command-scripts.ts';

const revision = `sha256:${'a'.repeat(64)}`;
const digest = 'b'.repeat(64);
const profile: DockerProfile = {
  profileId: 'uc05-test',
  image: 'uc05:test',
  imageDigest: revision,
  user: '1000:1000',
  readOnlyRootFilesystem: true,
  network: 'none',
  limits: { timeoutMs: 1000, maxMemoryBytes: 134217728, maxCpuCores: 1, maxPids: 32 },
  mounts: [],
};
function manager(): DockerWorkspaceManager {
  const volumes = new Set<string>();
  const controller: DockerLifecycleController = {
    provenance: 'mock',
    createVolume: async id => {
      volumes.add(id);
    },
    hasVolume: async id => volumes.has(id),
    removeVolume: async id => {
      volumes.delete(id);
    },
  };
  return new DockerWorkspaceManager({ controller });
}

test('borrowed consequential writer is exact, non-releasable, manager-owned and closes without releasing custody', async () => {
  const owner = manager();
  await owner.createWorkspace({ taskId: 'task-borrow', workspaceId: 'ws-borrow', initialRevisionDigest: revision, profile });
  const lease = await owner.acquireWriteLease('ws-borrow', revision);
  const token = owner.borrowExclusiveLease(lease, digest, undefined);
  assert.equal('release' in token, false);
  assert.equal(owner.validateBorrowedExclusiveLease(token, 'ws-borrow', revision, digest, undefined), lease);
  assert.throws(() => owner.validateBorrowedExclusiveLease({ ...token } as BorrowedExclusiveLease, 'ws-borrow', revision, digest, undefined), /BORROWED_LEASE/);
  assert.throws(() => manager().validateBorrowedExclusiveLease(token, 'ws-borrow', revision, digest, undefined), /BORROWED_LEASE/);
  assert.throws(() => owner.validateBorrowedExclusiveLease(token, 'ws-other', revision, digest, undefined), /BORROWED_LEASE/);
  assert.throws(() => owner.validateBorrowedExclusiveLease(token, 'ws-borrow', revision, 'c'.repeat(64), undefined), /BORROWED_LEASE/);
  owner.bindBorrowedAttempt(token, 'attempt-one');
  assert.equal(owner.validateBorrowedExclusiveLease(token, 'ws-borrow', revision, digest, undefined, 'attempt-one'), lease);
  assert.throws(() => owner.validateBorrowedExclusiveLease(token, 'ws-borrow', revision, digest, undefined, 'attempt-two'), /BORROWED_LEASE/);
  owner.closeBorrowedExclusiveLease(token);
  assert.throws(() => owner.validateBorrowedExclusiveLease(token, 'ws-borrow', revision, digest, undefined), /BORROWED_LEASE/);
  assert.equal(owner.hasActiveWriterLease('ws-borrow'), true);
  await lease.release();
  assert.equal(owner.hasActiveWriterLease('ws-borrow'), false);
});

test('finite operation factory refuses protected custom main, injected authority and arbitrary package targets', () => {
  const policy = { actualMainBranch: 'trunk', protectedBranches: ['release'], remoteId: 'task-local' as const, packageId: 'uc05-demo' as const };
  const id = 'op-00000000-0000-0000-0000-000000000001';
  for (const branch of ['main', 'master', 'development', 'uc05-artifact', 'trunk', 'release', '-force', 'feature/../main', 'feature//x', 'feature.lock', 'feature:main', '@{main}']) {
    assert.equal(finiteConsequentialAction({ kind: 'git-push', remoteId: 'task-local', destinationBranch: branch }, policy, id), undefined, branch);
  }
  assert.equal(finiteConsequentialAction({ kind: 'install-package', packageId: '/tmp/source', version: '1.0.0' }, policy, id), undefined);
  assert.equal(finiteConsequentialAction({ kind: 'git-commit', message: 'safe', risk: 'LOW' } as never, policy, id), undefined);
  const commit = finiteConsequentialAction({ kind: 'git-commit', message: 'Export actual repair' }, policy, id);
  assert.deepEqual(commit?.action.argv, ['commit', '-m', 'Export actual repair']);
  const push = finiteConsequentialAction({ kind: 'git-push', remoteId: 'task-local', destinationBranch: 'feature/repair' }, policy, id);
  assert.deepEqual(push?.action.argv, ['push', 'task-local', 'HEAD:refs/heads/feature/repair']);
  const install = finiteConsequentialAction({ kind: 'install-package', packageId: 'uc05-demo', version: '2.0.0' }, policy, id);
  assert.deepEqual(install?.action.argv, [
    '-m',
    'pip',
    '--isolated',
    'install',
    '--disable-pip-version-check',
    '--no-index',
    '--no-deps',
    '--no-compile',
    '--target',
    `/workspace/scratch/uc05/packages/${id}`,
    '/opt/uc05/wheels/uc05_demo-2.0.0-py3-none-any.whl',
  ]);
});
