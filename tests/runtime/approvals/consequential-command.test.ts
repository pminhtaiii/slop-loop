import test from 'node:test';
import assert from 'node:assert/strict';
import { DockerWorkspaceManager } from '../../../src/foundation/docker-workspace-manager.ts';
import type { BorrowedExclusiveLease, DockerLifecycleController, DockerProfile } from '../../../src/foundation/docker-workspace-types.ts';
import { finiteConsequentialAction } from '../../../src/foundation/consequential-command-scripts.ts';
import { issueConsequentialCapability } from '../../../src/foundation/consequential-command.ts';
import { DockerLifecycleController as EnforcingDockerController } from '../../../src/foundation/docker-controller.ts';
import { computeActionDigest } from '../../../src/contracts/foundation/uc03.ts';
import { isManagedPackageObservation } from '../../../src/persistence/adapters/consequential-operation-records.ts';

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

test('host finite capability factory refuses structural effect collaborators before any callback', () => {
  let effects = 0;
  const controller = new EnforcingDockerController({
    profile,
    platform: 'linux/amd64',
    spawn: async () => {
      effects++;
      throw new Error('must not spawn');
    },
    resolveWorkspace: () => undefined,
  });
  const managed = new DockerWorkspaceManager({ controller });
  const policy = { actualMainBranch: 'trunk', protectedBranches: [], remoteId: 'task-local' as const, packageId: 'uc05-demo' as const };
  const intent = { kind: 'git-commit' as const, message: 'Finite test' };
  const operationId = 'op-00000000-0000-0000-0000-000000000001';
  const finite = finiteConsequentialAction(intent, policy, operationId);
  assert.ok(finite);
  const structural = {
    spend: () => {
      effects++;
    },
    consequentialHelper: () => {
      effects++;
    },
    executeContainer: () => {
      effects++;
    },
    getController: () => {
      effects++;
    },
  };
  for (const forged of [
    { manager: structural, controller },
    { manager: managed, controller: structural },
    { manager: managed, controller },
  ]) {
    assert.throws(
      () =>
        issueConsequentialCapability(
          { ...forged, operation: { operationId, action: finite.action, actionDigest: computeActionDigest(finite.action) }, store: structural, data: {}, view: {}, onStage: undefined } as never,
          intent,
          policy,
        ),
      /CONSEQUENTIAL_AUTHENTIC_COLLABORATORS_REQUIRED/,
    );
  }
  assert.equal(effects, 0);
});

test('managed consumer boundary rejects a label without matching version, digest and closed shape', () => {
  const observed = { version: '2.0.0', value: 'managed-v2', environmentDigest: `sha256:${'d'.repeat(64)}`, pointerDigest: `sha256:${'e'.repeat(64)}` };
  assert.equal(isManagedPackageObservation(observed), true);
  for (const changed of [
    { ...observed, value: 'managed-v1' },
    { ...observed, version: '3.0.0' },
    { ...observed, environmentDigest: '' },
    { ...observed, pointerDigest: 'unverified' },
    { ...observed, PYTHONPATH: '/workspace/repo' },
  ])
    assert.equal(isManagedPackageObservation(changed), false);
  assert.equal(isManagedPackageObservation({ version: '', value: '', environmentDigest: '', pointerDigest: observed.pointerDigest }), true);
});
