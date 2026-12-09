/** Real owner-process death and durable succession; Docker execution is a controlled substrate. */
import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { resolveRealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { prepareRealTierTask } from '../../../src/runtime/real-tier-task-binding.ts';
import { seedTaskState, type SeededTaskIds } from '../../../src/runtime/real-tier-task-seed.ts';
import type { RealTierEnvironment } from '../../../src/runtime/real-tier-profile.ts';
import { bindRealTierWorkspace } from '../../../src/runtime/real-tier-workspace.ts';
import { recoverRealTierWorkspaceOwner, requireRealTierWorkspaceOwner } from '../../../src/runtime/real-tier-workspace-owner.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../../../src/uc03/graph-types-v02.ts';
import { sha256Text } from '../../../src/uc01/contracts.ts';
import { createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { createTestBugTask } from '../support/uc03/state-fixtures.ts';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';

function open(root: string, env: RealTierEnvironment) {
  const docker = createVolumeSpawn();
  const assembly = resolveRealTierAssembly({
    env,
    stateRoot: join(root, 'state'),
    revision: 'a'.repeat(40),
    spawn: docker.spawn,
    fetch: async () => {
      throw new Error('provider forbidden');
    },
  });
  assert.equal(assembly.status, 'assembly-ready');
  if (assembly.status !== 'assembly-ready') throw new Error('assembly unavailable');
  return { assembly, docker };
}
async function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'uc05-workspace-recovery-')));
  const profile = createScanFixture('uc05-recovery-profile-', 'recovery-profile');
  mkdirSync(join(root, 'repository'));
  writeFileSync(join(root, 'repository', 'calc.py'), 'value = 1\n');
  const revision = await new WorkspaceFilesystemPort({ root: join(root, 'repository') }).getCurrentRevisionDigest();
  const task = createTestBugTask({
    initialRevisionDigest: revision,
    requiredChecks: [{ checkId: 'repro', executable: 'pytest', argv: ['calc.py'], workingDirectory: '/workspace/repo', purpose: 'reproduction' }],
  });
  const fixturePath = join(root, 'case.json');
  const document = JSON.stringify({ task, repositoryRoot: 'repository' });
  writeFileSync(fixturePath, document);
  const catalogPath = join(root, 'catalog.json');
  writeFileSync(catalogPath, JSON.stringify({ catalog: [{ caseId: 'C01', fixturePath, fixtureDigest: sha256Text(document), initialRepositoryDigest: revision.slice(7) }] }));
  const env = profile.envOf({ catalog: { path: catalogPath } });
  const { assembly, docker } = open(root, env);
  const options: Parameters<typeof prepareRealTierTask>[1] = {
    caseId: 'C01',
    pins: { contractVersion: 'uc03-host-composition/2', revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(component => [component, assembly.revision])) },
    identity: { profileId: 'recovery-profile', profileDigest: assembly.metadata.profileDigest, configDigest: revision, pricingDigest: revision },
    workingCopyRoot: root,
    retainedRoot: join(root, 'retained'),
  };
  const children: ChildProcess[] = [];
  const start = (mode: 'initial' | 'initial-paused' | 'recover', ids?: SeededTaskIds) => {
    const child = fork(fileURLToPath(import.meta.url), ['--recovery-child', mode, root, JSON.stringify(env), JSON.stringify(options), JSON.stringify(ids ?? null)], {
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      windowsHide: true,
    });
    children.push(child);
    let stderr = '';
    child.stderr?.on('data', chunk => {
      stderr += String(chunk);
    });
    const observation = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        finish();
        reject(new Error('owner child IPC deadline: ' + stderr));
      }, 15000);
      const finish = (): void => {
        clearTimeout(timer);
        child.off('exit', exited);
      };
      const exited = (): void => {
        finish();
        reject(new Error('owner child exited: ' + stderr));
      };
      child.once('message', message => {
        finish();
        assert.ok(message && typeof message === 'object');
        resolve(message as Record<string, unknown>);
      });
      child.once('exit', exited);
    });
    return { child, observation };
  };
  const cleanup = async (): Promise<void> => {
    for (const child of children) await kill(child);
    for (const path of [root, profile.OUTSIDE, profile.REPO, profile.BASE]) {
      assert.equal(dirname(realpathSync(path)), realpathSync(tmpdir()));
      rmSync(path, { recursive: true, force: true });
    }
  };
  return { root, env, assembly, docker, start, cleanup };
}
async function kill(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  assert.equal(child.kill('SIGKILL'), true);
  await exited;
}
function stateBytes(root: string): Record<string, string> {
  const files: Record<string, string> = {};
  const visit = (path: string, prefix = ''): void => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (entry.name === 'locks') continue;
      const key = prefix + '/' + entry.name;
      if (entry.isDirectory()) visit(join(path, entry.name), key);
      else files[key] = computeCanonicalSha256(readFileSync(join(path, entry.name)).toString('base64'));
    }
  };
  visit(join(root, 'state'));
  return files;
}
function idsOf(value: Record<string, unknown>): SeededTaskIds {
  const ids = value['ids'];
  assert.ok(ids && typeof ids === 'object' && 'taskId' in ids && 'runId' in ids && 'workspaceId' in ids);
  assert.equal(typeof ids.taskId, 'string');
  assert.equal(typeof ids.runId, 'string');
  assert.equal(typeof ids.workspaceId, 'string');
  return ids as SeededTaskIds;
}

if (!process.argv.includes('--recovery-child')) {
  test('explicit dead-process recovery preserves initial ownership and task state, and is idempotent', async () => {
    const h = await setup();
    try {
      const first = h.start('initial');
      const ready = await first.observation;
      const ids = idsOf(ready);
      const before = stateBytes(h.root);
      await assert.rejects(recoverRealTierWorkspaceOwner(h.assembly, ids), /WORKSPACE_OWNER_REQUIRED/u);
      assert.deepEqual(stateBytes(h.root), before, 'live predecessor grants no ownership');
      await kill(first.child);
      await assert.rejects(requireRealTierWorkspaceOwner(h.assembly, ids), /WORKSPACE_OWNER_REQUIRED/u);
      const generation = await recoverRealTierWorkspaceOwner(h.assembly, ids);
      assert.equal(generation, 2);
      await requireRealTierWorkspaceOwner(h.assembly, ids);
      const after = stateBytes(h.root);
      for (const [path, bytes] of Object.entries(before)) assert.equal(after[path], bytes, `preserve ${path}`);
      assert.equal(h.docker.calls.length, 0, 'ownership recovery does not allocate, execute or mirror');
      assert.equal(await recoverRealTierWorkspaceOwner(h.assembly, ids), 2);
      assert.deepEqual(stateBytes(h.root), after);
      const contender = open(h.root, h.env);
      await assert.rejects(recoverRealTierWorkspaceOwner(contender.assembly, ids), /WORKSPACE_OWNER_REQUIRED/u);
      await assert.rejects(requireRealTierWorkspaceOwner(contender.assembly, ids), /WORKSPACE_OWNER_REQUIRED/u);
      assert.deepEqual(stateBytes(h.root), after);
    } finally {
      await h.cleanup();
    }
  });
  test('concurrent fresh processes elect one successor and a later killed successor advances the fence again', async () => {
    const h = await setup();
    try {
      const first = h.start('initial-paused');
      const ready = await first.observation;
      const ids = idsOf(ready);
      const before = stateBytes(h.root);
      await kill(first.child);
      const contenders = [h.start('recover', ids), h.start('recover', ids)];
      const observations = await Promise.all(contenders.map(contender => contender.observation));
      assert.equal(observations.filter(observation => observation['status'] === 'recovered').length, 1);
      assert.equal(observations.filter(observation => observation['status'] === 'refused').length, 1);
      const winner = observations.findIndex(observation => observation['status'] === 'recovered');
      assert.equal(observations[winner]?.['generation'], 2);
      const second = contenders[winner];
      assert.ok(second);
      await assert.rejects(recoverRealTierWorkspaceOwner(h.assembly, ids), /WORKSPACE_OWNER_REQUIRED/u);
      await kill(second.child);
      assert.equal(await recoverRealTierWorkspaceOwner(h.assembly, ids), 3);
      await requireRealTierWorkspaceOwner(h.assembly, ids);
      assert.equal(h.assembly.executor.getFencingGeneration(), 3);
      assert.equal(h.assembly.workspaceManager.getFencingGeneration(ids.workspaceId), 3);
      const after = stateBytes(h.root);
      for (const [path, bytes] of Object.entries(before)) assert.equal(after[path], bytes, `preserve paused owner state ${path}`);
      assert.equal(h.docker.calls.length, 0);
    } finally {
      await h.cleanup();
    }
  });
  for (const corruption of ['foreign-run', 'foreign-workspace', 'initial-checksum', 'initial-null-content', 'legacy-pid', 'copy-root', 'successor-chain'] as const) {
    test(`recovery refuses ${corruption} without changing owner/task bytes or substrate effects`, async () => {
      const h = await setup();
      try {
        const first = h.start('initial');
        const ready = await first.observation;
        const ids = idsOf(ready);
        await kill(first.child);
        let submitted = ids;
        const hash = computeCanonicalSha256(ids.taskId).slice(7);
        const initialPath = join(h.assembly.owners.store.baseDir, 'workspace-owners', hash + '.json');
        if (corruption === 'foreign-run') submitted = { ...ids, runId: ids.runId + '-foreign' };
        if (corruption === 'foreign-workspace') submitted = { ...ids, workspaceId: ids.workspaceId + '-foreign' };
        if (corruption === 'initial-checksum') writeFileSync(initialPath, '{"content":{},"digest":"sha256:' + '0'.repeat(64) + '"}');
        if (corruption === 'initial-null-content') writeFileSync(initialPath, JSON.stringify({ content: null, digest: computeCanonicalSha256(null) }));
        if (corruption === 'legacy-pid') {
          const record = JSON.parse(readFileSync(initialPath, 'utf8')) as { content: { executor: Record<string, unknown> }; digest: string };
          delete record.content.executor['pid'];
          record.digest = computeCanonicalSha256(record.content);
          writeFileSync(initialPath, JSON.stringify(record));
        }
        if (corruption === 'copy-root') {
          const copy = ready['repositoryRoot'];
          assert.equal(typeof copy, 'string');
          if (typeof copy !== 'string') throw new Error('missing copy');
          renameSync(copy, copy + '-old');
          mkdirSync(copy);
        }
        if (corruption === 'successor-chain') {
          assert.equal(await recoverRealTierWorkspaceOwner(h.assembly, ids), 2);
          const path = join(h.assembly.owners.store.baseDir, 'workspace-recoveries', hash + '.json');
          const record = JSON.parse(readFileSync(path, 'utf8')) as { content: { chain: { predecessorDigest: string }[] }; digest: string };
          assert.ok(record.content.chain[0]);
          record.content.chain[0].predecessorDigest = 'sha256:' + '0'.repeat(64);
          record.digest = computeCanonicalSha256(record.content);
          writeFileSync(path, JSON.stringify(record));
        }
        const before = stateBytes(h.root);
        await assert.rejects(recoverRealTierWorkspaceOwner(h.assembly, submitted), /WORKSPACE_OWNER_REQUIRED/u);
        await assert.rejects(requireRealTierWorkspaceOwner(h.assembly, submitted), /WORKSPACE_OWNER_REQUIRED/u);
        await assert.rejects(requireRealTierWorkspaceOwner(h.assembly, submitted, true), /WORKSPACE_OWNER_REQUIRED/u);
        assert.deepEqual(stateBytes(h.root), before);
        assert.equal(h.docker.calls.length, 0);
      } finally {
        await h.cleanup();
      }
    });
  }
} else {
  const [mode, root, envText, optionsText, idsText] = process.argv.slice(3);
  assert.ok(root && envText && optionsText && idsText);
  const { assembly } = open(root, JSON.parse(envText) as RealTierEnvironment);
  let ids: SeededTaskIds;
  if (mode?.startsWith('initial')) {
    const prepared = await prepareRealTierTask(assembly, JSON.parse(optionsText) as Parameters<typeof prepareRealTierTask>[1]);
    assert.equal(prepared.status, 'task-prepared');
    if (prepared.status !== 'task-prepared') throw new Error('preparation unavailable');
    ids = prepared.ids;
    const owners = assembly.owners.taskOwners({ ...ids, repositoryId: prepared.task.repositoryId });
    await owners.statePort.transition(seedTaskState(prepared.task, ids), 0);
    await bindRealTierWorkspace(assembly, ids, new WorkspaceFilesystemPort({ root: prepared.repositoryRoot }), prepared.task.initialRevisionDigest, 1048576);
    if (mode === 'initial-paused') assert.equal(await owners.statePort.setTaskControl(ids.taskId, 'paused', 'retained-recovery-hold'), true);
    process.send?.({ pid: process.pid, ids, repositoryRoot: prepared.repositoryRoot, status: 'initial' });
  } else {
    ids = JSON.parse(idsText) as SeededTaskIds;
    try {
      const generation = await recoverRealTierWorkspaceOwner(assembly, ids);
      await requireRealTierWorkspaceOwner(assembly, ids);
      process.send?.({ pid: process.pid, ids, status: 'recovered', generation });
    } catch {
      process.send?.({ pid: process.pid, ids, status: 'refused' });
    }
  }
  process.channel?.ref();
  setInterval(() => undefined, 1000);
}
