/** Real process/store boundaries; Docker is the declared in-memory structured-spawn substrate. */
import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, readdirSync, realpathSync, rmSync, renameSync, symlinkSync, appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { resolveRealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { prepareRealTierTask, bindRealTierTask } from '../../../src/runtime/real-tier-task-binding.ts';
import { bindRealTierWorkspace, mirrorRealTierWorkspace } from '../../../src/runtime/real-tier-workspace.ts';
import { seedTaskState } from '../../../src/runtime/real-tier-task-seed.ts';
import type { RealTierEnvironment } from '../../../src/runtime/real-tier-profile.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../../../src/uc03/graph-types-v02.ts';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';
import { createTestBugTask } from '../support/uc03/state-fixtures.ts';
import { controlledDockerHost, createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { sha256Text } from '../../../src/uc01/contracts.ts';

type Options = Parameters<typeof prepareRealTierTask>[1];
function open(root: string, env: RealTierEnvironment, mode = '') {
  const docker = createVolumeSpawn();
  const spawn: typeof docker.spawn = async (command, all, options) => {
    const args = all.slice(all.findIndex(arg => !arg.startsWith('--')));
    appendFileSync(join(root, `effects-${process.pid}.jsonl`), JSON.stringify({ args: args.slice(0, 2), fill: options.stdin !== undefined }) + '\n');
    if (mode === 'before-create' && args[0] === 'volume' && args[1] === 'create') await barrier('before-create');
    return docker.spawn(command, args, options);
  };
  const assembly = resolveRealTierAssembly({
    env,
    stateRoot: join(root, 'state'),
    revision: 'a'.repeat(40),
    spawn,
    host: controlledDockerHost(spawn),
    fetch: async () => {
      throw new Error('provider forbidden');
    },
  });
  assert.equal(assembly.status, 'assembly-ready');
  if (assembly.status !== 'assembly-ready') throw new Error('assembly unavailable');
  return { assembly, docker };
}
async function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'uc03-workspace-owner-')));
  const profile = createScanFixture('uc03-owner-profile-', 'owner-profile');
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
  const options: Options = {
    caseId: 'C01',
    pins: { contractVersion: 'uc03-host-composition/2', revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(c => [c, assembly.revision])) },
    identity: { profileId: 'owner-profile', profileDigest: assembly.metadata.profileDigest, configDigest: revision, pricingDigest: revision },
    workingCopyRoot: root,
    retainedRoot: join(root, 'retained'),
  };
  const prepared = await prepareRealTierTask(assembly, options);
  assert.equal(prepared.status, 'task-prepared', prepared.status === 'unavailable' ? prepared.reasonCode : '');
  if (prepared.status !== 'task-prepared') throw new Error('preparation unavailable');
  const owners = assembly.owners.taskOwners({
    ...prepared.ids,
    repositoryId: task.repositoryId,
    authorityRef: {
      policyId: task.configId,
      policyVersion: task.configVersion,
      configId: task.configId,
      configVersion: task.configVersion,
      issuerKeyRef: 'controlled-host',
      decisionAuthorityGeneration: 1,
    },
  });
  await owners.statePort.transition(seedTaskState(prepared.task, prepared.ids), 0);
  const ownerPath = join(assembly.owners.store.baseDir, 'workspace-owners', computeCanonicalSha256(task.taskId).slice(7) + '.json');
  const filesystem = new WorkspaceFilesystemPort({ root: prepared.repositoryRoot });
  const bind = () => bindRealTierWorkspace(assembly, prepared.ids, filesystem, revision, 1048576);
  const cleanup = () => {
    for (const path of [root, profile.OUTSIDE, profile.REPO, profile.BASE]) {
      assert.equal(dirname(realpathSync(path)), realpathSync(tmpdir()));
      rmSync(path, { recursive: true, force: true });
    }
  };
  return { root, env, assembly, docker, options, prepared, ownerPath, filesystem, bind, cleanup };
}
function hashes(root: string): Record<string, string> {
  const result: Record<string, string> = {};
  const visit = (path: string, relative = ''): void => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (entry.name === 'locks') continue;
      const name = relative + '/' + entry.name;
      if (entry.isDirectory()) visit(join(path, entry.name), name);
      else
        result[name] = createHash('sha256')
          .update(readFileSync(join(path, entry.name)))
          .digest('hex');
    }
  };
  visit(join(root, 'state'));
  return result;
}
function receive(child: ChildProcess): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      finish();
      reject(new Error('child IPC deadline'));
    }, 60000); // Concurrent process startup can exceed 15 seconds on the Windows controlled-test host.
    const finish = (): void => {
      clearTimeout(timer);
      child.off('message', message);
      child.off('exit', exited);
    };
    const message = (value: unknown): void => {
      finish();
      if (!value || typeof value !== 'object') reject(new Error('invalid IPC'));
      else resolve(value as Record<string, unknown>);
    };
    const exited = (): void => {
      finish();
      reject(new Error('child exited before observation'));
    };
    child.once('message', message);
    child.once('exit', exited);
  });
}
function start(h: Awaited<ReturnType<typeof setup>>, mode: string) {
  const child = fork(fileURLToPath(import.meta.url), ['--workspace-owner-child', mode, h.root, JSON.stringify(h.env), JSON.stringify(h.options)], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    windowsHide: true,
  });
  return { child, observation: receive(child) };
}
async function kill(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  assert.equal(child.kill('SIGKILL'), true);
  await exited;
  assert.equal(child.exitCode !== null || child.signalCode !== null, true);
}
async function barrier(stage: string): Promise<never> {
  process.send?.({ pid: process.pid, stage });
  return new Promise<never>(() => {
    setInterval(() => undefined, 1000);
  });
}

if (!process.argv.includes('--workspace-owner-child')) {
  test('exact issuing assembly resumes without refill; fresh same-PID assembly and changed generation cannot mirror or clean up', async () => {
    const h = await setup();
    try {
      assert.equal(await h.bind(), true);
      const initial = hashes(h.root);
      assert.equal(await h.bind(), false);
      assert.equal(h.docker.calls.filter(c => c.options.stdin !== undefined).length, 1);
      const before = hashes(h.root);
      // Internal remeasurement journals A/B observation terminals; owner, W1 and canonical task facts stay exact.
      const businessBytes = (snapshot: Record<string, string>) =>
        Object.fromEntries(
          Object.entries(snapshot).filter(([path]) => !path.endsWith('/workspace-authority.json') && !path.endsWith('/docker-lifecycle.json') && !/\/workspace-operation-[^/]+\.json$/u.test(path)),
        );
      assert.deepEqual(businessBytes(before), businessBytes(initial));
      const calls = h.docker.calls.length;
      const other = open(h.root, h.env);
      await assert.rejects(bindRealTierWorkspace(other.assembly, h.prepared.ids, h.filesystem, h.prepared.task.initialRevisionDigest, 1048576), /WORKSPACE_OWNER_REQUIRED/u);
      assert.deepEqual(hashes(h.root), before);
      await assert.rejects(mirrorRealTierWorkspace(other.assembly, h.prepared.ids, h.filesystem, h.prepared.task.initialRevisionDigest, 1048576), /WORKSPACE_OWNER_REQUIRED/u);
      assert.equal(other.docker.calls.length, 0);
      assert.deepEqual(hashes(h.root), before);
      h.assembly.executor.setFencingGeneration(2);
      await assert.rejects(h.bind(), /WORKSPACE_OWNER_REQUIRED/u);
      assert.deepEqual(hashes(h.root), before);
      await assert.rejects(mirrorRealTierWorkspace(h.assembly, h.prepared.ids, h.filesystem, h.prepared.task.initialRevisionDigest, 1048576), /WORKSPACE_OWNER_REQUIRED/u);
      assert.equal(
        h.docker.calls.slice(calls).some(c => c.args[0] === 'run' || c.args[1] === 'rm' || c.args[1] === 'create'),
        false,
      );
      assert.equal(h.docker.calls.length, calls);
      assert.deepEqual(hashes(h.root), before);
      assert.equal((await bindRealTierTask(other.assembly, h.options)).status, 'unavailable');
      assert.equal(other.docker.calls.length, 0);
    } finally {
      h.cleanup();
    }
  });

  for (const mutation of ['null', 'checksum', 'foreign', 'linked', 'task', 'control'] as const)
    test(`corrupt/foreign ${mutation} state refuses before all substrate effects and preserves durable bytes`, async () => {
      const h = await setup();
      try {
        await h.bind();
        if (mutation === 'linked') {
          renameSync(h.ownerPath, h.ownerPath + '.saved');
          symlinkSync(h.ownerPath + '.saved', h.ownerPath);
        } else if (mutation === 'task' || mutation === 'control') {
          const directory = join(h.assembly.owners.store.baseDir, 'claims', h.prepared.ids.taskId, 'v02');
          writeFileSync(join(directory, mutation + '.json'), 'null');
        } else {
          const record = JSON.parse(readFileSync(h.ownerPath, 'utf8')) as { content: Record<string, unknown>; digest: string };
          if (mutation === 'null') writeFileSync(h.ownerPath, 'null');
          if (mutation === 'checksum') writeFileSync(h.ownerPath, JSON.stringify({ ...record, digest: 'sha256:' + '0'.repeat(64) }));
          if (mutation === 'foreign') {
            record.content['repositoryId'] = 'foreign-repository';
            record.digest = computeCanonicalSha256(record.content);
            writeFileSync(h.ownerPath, JSON.stringify(record));
          }
        }
        const before = hashes(h.root);
        const calls = h.docker.calls.length;
        await assert.rejects(h.bind(), /WORKSPACE_OWNER_REQUIRED/u);
        await assert.rejects(mirrorRealTierWorkspace(h.assembly, h.prepared.ids, h.filesystem, h.prepared.task.initialRevisionDigest, 1048576), /WORKSPACE_OWNER_REQUIRED/u);
        assert.equal(h.docker.calls.length, calls);
        assert.deepEqual(hashes(h.root), before);
      } finally {
        h.cleanup();
      }
    });

  test('parent-confirmed process boundaries preserve the immutable recipient', { concurrency: 3 }, async t => {
    await Promise.all(
      (['before-create', 'committed-before-reply', 'initialized'] as const).map(stage =>
        t.test(`distinct live processes contend at ${stage}; death never transfers the recipient`, async () => {
          const h = await setup();
          const children: ChildProcess[] = [];
          try {
            const first = start(h, stage);
            children.push(first.child);
            const ready = await first.observation;
            assert.equal(ready['stage'], stage);
            assert.notEqual(ready['pid'], process.pid);
            const owner = readFileSync(h.ownerPath, 'utf8');
            const before = hashes(h.root);
            // At the committed-withheld-reply barrier the task lock is deliberately still held.
            if (stage !== 'committed-before-reply') {
              const live = start(h, 'contender');
              children.push(live.child);
              const rejected = await live.observation;
              assert.equal(rejected['status'], 'refused');
              assert.equal(rejected['effects'], 0);
              assert.notEqual(rejected['pid'], ready['pid']);
              assert.equal(first.child.exitCode, null);
              assert.deepEqual(hashes(h.root), before);
            }
            await kill(first.child);
            const fresh = start(h, 'contender');
            children.push(fresh.child);
            const rejected = await fresh.observation;
            assert.equal(rejected['status'], 'refused');
            assert.equal(rejected['effects'], 0);
            assert.notEqual(rejected['pid'], ready['pid']);
            assert.equal(readFileSync(h.ownerPath, 'utf8'), owner);
            assert.deepEqual(hashes(h.root), before);
          } finally {
            for (const child of children) await kill(child);
            h.cleanup();
          }
        }),
      ),
    );
  });
} else {
  const [mode, root, envText, optionsText] = process.argv.slice(3);
  if (!mode || !root || !envText || !optionsText) throw new Error('child arguments');
  const { assembly, docker } = open(root, JSON.parse(envText) as RealTierEnvironment, mode);
  const prepared = await prepareRealTierTask(assembly, JSON.parse(optionsText) as Options);
  if (prepared.status !== 'task-prepared') throw new Error('preparation unavailable');
  if (mode === 'committed-before-reply') {
    const locked = assembly.owners.store.withLock.bind(assembly.owners.store);
    assembly.owners.store.withLock = <T>(id: string, operation: () => Promise<T>): Promise<T> =>
      locked(id, async () => {
        const result = await operation();
        if (id === `uc03v02-${prepared.ids.taskId}`) await barrier(mode);
        return result;
      });
  }
  try {
    await bindRealTierWorkspace(assembly, prepared.ids, new WorkspaceFilesystemPort({ root: prepared.repositoryRoot }), prepared.task.initialRevisionDigest, 1048576);
    if (mode === 'initialized') await barrier(mode);
    process.send?.({ pid: process.pid, status: 'allocated', effects: docker.calls.length });
  } catch {
    process.send?.({ pid: process.pid, status: 'refused', effects: docker.calls.length });
  }
  process.disconnect();
}
