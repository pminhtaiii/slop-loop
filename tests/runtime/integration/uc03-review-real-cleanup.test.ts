/** Controlled fixture isolation and workspace cleanup regressions; no provider calls. */
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { prepareReviewTask, releaseReviewWorkspaces } from './uc03-review-real-stage.ts';
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { resolveRealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { bindRealTierTask, restoreRealTierTask } from '../../../src/runtime/real-tier-task-binding.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../../../src/uc03/graph-types-v02.ts';
import { sha256Text } from '../../../src/uc01/contracts.ts';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';
import { createTestBugTask } from '../support/uc03/state-fixtures.ts';
import { createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { applyReviewDiff } from './uc03-review-real-fixtures.ts';
import { REVIEW_FILES, REVIEW_DIFFS, writeReviewRepository } from './uc03-review-real-diffs.ts';

test('fixture application is isolated from an enclosing Git checkout and verifies content', () => {
  const root = writeReviewRepository();
  try {
    assert.equal(spawnSync('git', ['init', '--quiet', root]).status, 0);
    const nested = join(root, 'nested');
    mkdirSync(nested);
    for (const [path, content] of Object.entries(REVIEW_FILES)) writeFileSync(join(nested, path), content);
    applyReviewDiff(nested, REVIEW_DIFFS.logic);
    assert.equal(readFileSync(join(nested, 'counter.py'), 'utf8'), 'def count_through(n):\n    return max(0, n - 1)\n');
    assert.equal(readFileSync(join(root, 'counter.py'), 'utf8'), REVIEW_FILES['counter.py']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('workspace release continues after failures and preserves the original stage error', async () => {
  const released: string[] = [];
  const failure = new Error('release failed');
  const inputs = ['first', 'second'].map(taskId => ({
    state: { taskId, workspaceId: 'workspace' },
    assembly: {
      workspaceManager: {
        disposeWorkspace: async (id: string) => {
          released.push(id);
          if (id === 'first') throw failure;
          return { disposition: 'released' as const, reason: 'unallocated-or-mock' as const, taskId: id, workspaceId: 'workspace' };
        },
      },
    },
  }));
  await assert.rejects(releaseReviewWorkspaces(inputs), error => error instanceof AggregateError && error.errors[0] === failure);
  assert.deepEqual(released, ['first', 'second']);
  const original = new Error('original stage failure');
  const earlier = new Error('prepare release failed');
  await releaseReviewWorkspaces(
    [
      {
        state: { taskId: 'preparation', workspaceId: 'workspace' },
        assembly: {
          workspaceManager: {
            disposeWorkspace: async () => {
              throw earlier;
            },
          },
        },
      },
    ],
    { error: original },
  );
  await assert.rejects(
    async () => {
      try {
        throw original;
      } finally {
        await releaseReviewWorkspaces(inputs, { error: original });
      }
    },
    error => error === original,
  );
  assert.deepEqual(Object.getOwnPropertyDescriptor(original, 'workspaceReleaseFailures')?.value, [earlier, failure]);
  assert.deepEqual(released, ['first', 'second', 'first', 'second']);
});

test('failed release preserves the actual prepared copy and durable mapping until terminal release', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'review-retention-')));
  const profile = createScanFixture('review-retention-profile-', 'retention-profile');
  try {
    const repositoryRoot = join(root, 'repository');
    mkdirSync(repositoryRoot);
    writeFileSync(join(repositoryRoot, 'calc.py'), 'value = 1\n');
    writeFileSync(join(repositoryRoot, 'test_calc.py'), 'from calc import value\n\ndef test_value():\n    assert value == 1\n');
    const revision = await new WorkspaceFilesystemPort({ root: repositoryRoot }).getCurrentRevisionDigest();
    const task = createTestBugTask({
      initialRevisionDigest: revision,
      requiredChecks: [{ checkId: 'check-value', executable: 'pytest', argv: ['test_calc.py'], purpose: 'reproduction', workingDirectory: '/workspace/repo' }],
    });
    const fixturePath = join(root, 'case.json');
    const document = JSON.stringify({ task, repositoryRoot: 'repository' });
    writeFileSync(fixturePath, document);
    const catalogPath = join(root, 'catalog.json');
    writeFileSync(catalogPath, JSON.stringify({ catalog: [{ caseId: 'C01', fixturePath, fixtureDigest: sha256Text(document), initialRepositoryDigest: revision.slice(7) }] }));
    const docker = createVolumeSpawn(); // Controlled volume controller; no Docker subprocess.
    const assembly = resolveRealTierAssembly({
      env: profile.envOf({ catalog: { path: catalogPath } }),
      stateRoot: join(root, 'state'),
      revision: 'a'.repeat(40),
      spawn: docker.spawn,
      host: docker.host,
      fetch: async () => {
        throw new Error('provider forbidden');
      },
    });
    assert.equal(assembly.status, 'assembly-ready');
    if (assembly.status !== 'assembly-ready') return;
    const options = {
      caseId: 'C01',
      pins: { contractVersion: 'uc03-host-composition/2', revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(component => [component, assembly.revision])) },
      identity: { profileId: 'retention-profile', profileDigest: assembly.metadata.profileDigest, configDigest: revision, pricingDigest: revision },
      workingCopyRoot: root,
      retainedRoot: join(root, 'retained'),
    };
    const prepared = await prepareReviewTask(assembly, options);
    assert.equal(prepared.status, 'task-prepared', JSON.stringify(prepared));
    if (prepared.status !== 'task-prepared') return;
    const bound = await bindRealTierTask(assembly, { ...options, workingCopyRoot: dirname(prepared.repositoryRoot) });
    assert.equal(bound.status, 'task-bound', JSON.stringify(bound));
    const mapDir = join(assembly.owners.store.baseDir, 'working-copies');
    const mapPath = join(mapDir, readdirSync(mapDir)[0] ?? 'missing');
    const mapping = readFileSync(mapPath);
    const original = new Error('original stage failure');
    const failure = new Error('release uncertain');
    t.mock.method(assembly.workspaceManager, 'disposeWorkspace', async () => {
      throw failure;
    });
    await releaseReviewWorkspaces([{ assembly, state: prepared.ids }], { error: original });
    assert.deepEqual(Object.getOwnPropertyDescriptor(original, 'workspaceReleaseFailures')?.value, [failure]);
    assert.equal(readFileSync(join(prepared.repositoryRoot, 'calc.py'), 'utf8'), 'value = 1\n');
    assert.deepEqual(readFileSync(mapPath), mapping);
    const restoreOptions = { ...options, workingCopyRoot: undefined };
    assert.equal((await restoreRealTierTask(assembly, restoreOptions)).status, 'host-restored');
    assert.deepEqual(await prepareReviewTask(assembly, options), prepared, 'the harness retains its exact issued mapping');
    t.mock.restoreAll();
    const workspace = await assembly.workspaceManager.observeApprovalActivity(prepared.ids.workspaceId, facts => facts?.workspace);
    const volumeBytes = () => [...docker.volumes].map(([id, files]) => [id, [...files].map(([path, bytes]) => [path, bytes.toString('hex')]).sort()]).sort();
    const volumes = volumeBytes();
    const result = await releaseReviewWorkspaces([{ assembly, state: prepared.ids }]);
    assert.equal(result[0]?.disposition, 'retained');
    assert.equal(result[0]?.reason, 'anchored-originals');
    assert.equal(existsSync(prepared.repositoryRoot), true);
    assert.deepEqual(readFileSync(mapPath), mapping);
    assert.deepEqual(await assembly.workspaceManager.observeApprovalActivity(prepared.ids.workspaceId, facts => facts?.workspace), workspace);
    assert.deepEqual(volumeBytes(), volumes);
    assert.deepEqual(await prepareReviewTask(assembly, options), prepared);
    await assert.rejects(assembly.workspaceManager.releaseWorkspace(prepared.ids.taskId, prepared.ids.workspaceId), /WORKSPACE_RELEASE_ANCHORED/u);
  } finally {
    t.mock.restoreAll();
    for (const path of [root, profile.OUTSIDE, profile.REPO, profile.BASE]) {
      assert.equal(dirname(realpathSync(path)), realpathSync(tmpdir()));
      rmSync(path, { recursive: true, force: true });
    }
  }
});

test('fixture write failure removes its temporary repository and rethrows the original error', t => {
  const original = new Error('fixture write failed');
  const write = fs.writeFileSync;
  let root = '';
  let writes = 0;
  t.mock.method(fs, 'writeFileSync', (...args: Parameters<typeof write>) => {
    root = String(args[0]).replace(/[\\/][^\\/]+$/, '');
    if (++writes === 2) throw original;
    return write(...args);
  });
  syncBuiltinESMExports();
  try {
    assert.throws(
      () => writeReviewRepository(),
      error => error === original,
    );
    assert.equal(writes, 2);
    assert.equal(fs.existsSync(root), false);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});
