import { controlledDockerDependencies } from '../support/docker-volume-spawn.ts';
import { declareControlledWorkspaceSpawn } from '../../../src/foundation/docker-workspace-host.ts';
/** Real owner-process death and durable succession; Docker execution is a controlled substrate. */
import assert from 'node:assert/strict';
import { fork, spawnSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { resolveRealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { prepareRealTierTask, bindRealTierTask } from '../../../src/runtime/real-tier-task-binding.ts';
import { seedTaskState, type SeededTaskIds } from '../../../src/runtime/real-tier-task-seed.ts';
import type { RealTierEnvironment } from '../../../src/runtime/real-tier-profile.ts';
import { bindRealTierWorkspace } from '../../../src/runtime/real-tier-workspace.ts';
import { recoverRealTierWorkspaceOwner, requireRealTierWorkspaceOwner } from '../../../src/runtime/real-tier-workspace-owner.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../../../src/uc03/graph-types-v02.ts';
import { sha256Text } from '../../../src/uc01/contracts.ts';
import { createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { createTestBugTask } from '../support/uc03/state-fixtures.ts';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';
import { checksum, digest, isObject, opFile, validHead, validOperation, type Head, type Operation, type Stored } from '../../../src/persistence/adapters/workspace-authority-records.ts';

function open(root: string, env: RealTierEnvironment) {
  const docker = createVolumeSpawn();
  const assembly = resolveRealTierAssembly({
    env,
    stateRoot: join(root, 'state'),
    revision: 'a'.repeat(40),
    spawn: docker.spawn,
    host: docker.host,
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
  return { root, env, assembly, docker, start, cleanup, options };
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

function pendingTerminalRecord(root: string): { path: string; record: Stored<Operation> } {
  const files = Object.keys(stateBytes(root));
  const heads = files.filter(path => path.endsWith('/workspace-authority.json'));
  assert.equal(heads.length, 1, 'one exact workspace authority head');
  const headPath = join(root, 'state', heads[0]?.slice(1) ?? '');
  const rawHead: unknown = JSON.parse(readFileSync(headPath, 'utf8'));
  assert.ok(isObject(rawHead) && rawHead['protocol'] === 'selected-workspace-recovery/1' && digest(rawHead['binding']) && validHead(rawHead['content']));
  assert.equal(rawHead['checksum'], checksum(rawHead['binding'], rawHead['content']));
  // The envelope and head shape above establish the trusted fixture observation.
  const head = rawHead as Stored<Head>;
  assert.ok(head.content.pending, 'terminal challenge requires a pending operation');
  const path = join(dirname(headPath), opFile(head.content.pending.operationId));
  const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
  assert.ok(isObject(raw) && raw['protocol'] === head.protocol && raw['binding'] === head.binding && validOperation(raw['content']));
  assert.equal(raw['checksum'], checksum(raw['binding'], raw['content']));
  // Full operation and envelope checks bind this fixture record to the pending head.
  const record = raw as Stored<Operation>;
  assert.deepEqual(record.content.operation, head.content.pending);
  assert.equal(record.content.operation.generation, head.content.generation);
  return { path, record };
}

test('runtime-attachment-fixture: terminal corruption targets only the exact pending operation', () => {
  const root = mkdtempSync(join(tmpdir(), 'uc03-terminal-challenge-'));
  const state = join(root, 'state', 'task');
  mkdirSync(state, { recursive: true });
  const binding = computeCanonicalSha256('terminal-fixture-binding');
  const operation = { operationId: 'op-z-pending', generation: 1, kind: 'repository-read', payloadDigest: computeCanonicalSha256('read'), resources: ['repo-volume'] };
  const head: Head = { generation: 1, revision: 4, mode: 'active', recipient: 'recipient-initial', pending: operation, lastTransition: null };
  const content: Operation = { operation, terminal: { status: 'succeeded', evidenceDigest: computeCanonicalSha256('matching-b-closure') } };
  const envelope = (content: unknown, bound = binding) => ({ protocol: 'selected-workspace-recovery/1', binding: bound, content, checksum: checksum(bound, content) });
  const headPath = join(state, 'workspace-authority.json');
  const terminalPath = join(state, opFile(operation.operationId));
  try {
    writeFileSync(headPath, JSON.stringify(envelope(head)));
    writeFileSync(join(state, opFile('op-a-old')), JSON.stringify(envelope({ ...content, operation: { ...operation, operationId: 'op-a-old', kind: 'workspace-bind' } })));
    writeFileSync(terminalPath, JSON.stringify(envelope(content)));
    const before = stateBytes(root);
    assert.equal(pendingTerminalRecord(root).path, terminalPath, 'older settled history cannot absorb a pending-tail challenge');
    assert.deepEqual(stateBytes(root), before);
    for (const record of [
      envelope(content, computeCanonicalSha256('foreign-binding')),
      envelope({ ...content, operation: { ...operation, generation: 2 } }),
      { ...envelope(content), checksum: computeCanonicalSha256('torn-terminal') },
    ]) {
      writeFileSync(terminalPath, JSON.stringify(record));
      const beforeRefusal = stateBytes(root);
      assert.throws(() => pendingTerminalRecord(root));
      assert.deepEqual(stateBytes(root), beforeRefusal);
    }
    rmSync(terminalPath);
    assert.throws(() => pendingTerminalRecord(root), /ENOENT/u, 'missing pending terminal never falls back to old history');
  } finally {
    assert.equal(dirname(root), realpathSync(tmpdir()));
    rmSync(root, { recursive: true, force: true });
  }
});
function idsOf(value: Record<string, unknown>): SeededTaskIds {
  const ids = value['ids'];
  assert.ok(ids && typeof ids === 'object' && 'taskId' in ids && 'runId' in ids && 'workspaceId' in ids);
  assert.equal(typeof ids.taskId, 'string');
  assert.equal(typeof ids.runId, 'string');
  assert.equal(typeof ids.workspaceId, 'string');
  return ids as SeededTaskIds;
}

if (!process.argv.includes('--recovery-child')) {
  test('C02 an unverified initial fill stays held and a second bind cannot skip or repeat it', async () => {
    const h = await setup();
    try {
      const spawn = declareControlledWorkspaceSpawn(
        async (command, args, options) => {
          const result = await h.docker.spawn(command, args, options);
          return options.stdin === undefined ? result : { ...result, stdout: '{}' };
        },
        { endpoint: 'unix:///run/uc03-controlled-runtime.sock', daemonIdentity: 'controlled-runtime-daemon-01', namespace: 'uc03runtime' },
      );
      const assembly = resolveRealTierAssembly({
        env: h.env,
        stateRoot: join(h.root, 'state'),
        revision: 'a'.repeat(40),
        ...controlledDockerDependencies(spawn),
        fetch: async () => {
          throw new Error('provider forbidden');
        },
      });
      assert.equal(assembly.status, 'assembly-ready');
      if (assembly.status !== 'assembly-ready') throw new Error('assembly unavailable');
      const result = await bindRealTierTask(assembly, h.options);
      assert.equal(result.status, 'unavailable');
      const before = stateBytes(h.root);
      const pendingPath = Object.keys(before).find(path => path.endsWith('/workspace-authority.json'));
      assert.ok(pendingPath);
      const authority = JSON.parse(readFileSync(join(h.root, 'state', pendingPath.slice(1)), 'utf8')) as { content: { pending: unknown } };
      assert.ok(authority.content.pending);
      const calls = h.docker.calls.length;
      assert.equal((await bindRealTierTask(assembly, h.options)).status, 'unavailable');
      assert.equal(h.docker.calls.length, calls);
      assert.deepEqual(stateBytes(h.root), before);
    } finally {
      await h.cleanup();
    }
  });

  for (const cut of ['settled', 'pending'] as const) {
    test(`C04 ${cut} public facts survive kill/join and fresh binding stays held without replay`, async () => {
      const h = await setup();
      const children: ChildProcess[] = [];
      const launch = (mode: string) => {
        const extension = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
        const child = fork(fileURLToPath(new URL('../support/uc03/workspace-recovery-child' + extension, import.meta.url)), [mode, h.root, JSON.stringify(h.env), JSON.stringify(h.options)], {
          stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
          windowsHide: true,
        });
        children.push(child);
        const observation = new Promise<Record<string, unknown>>((resolve, reject) => {
          let stderr = '';
          child.stderr?.on('data', chunk => {
            stderr += String(chunk);
          });
          const timer = setTimeout(() => {
            reject(new Error('controlled workspace barrier deadline'));
          }, 15000);
          child.once('error', error => {
            clearTimeout(timer);
            reject(error);
          });
          child.once('exit', () => {
            clearTimeout(timer);
            reject(new Error('controlled workspace child exited: ' + stderr));
          });
          child.once('message', message => {
            clearTimeout(timer);
            assert.ok(message && typeof message === 'object');
            resolve(message as Record<string, unknown>);
          });
        });
        return { child, observation };
      };
      try {
        const first = launch(cut === 'settled' ? 'initial' : 'pending');
        const ready = await first.observation;
        assert.equal(ready['status'], 'barrier');
        assert.equal(ready['pid'], first.child.pid);
        assert.ok(first.child.pid);
        process.kill(first.child.pid, 0);
        const ids = idsOf(ready);
        const before = stateBytes(h.root);
        const substratePath = join(h.root, 'controlled-substrate.json');
        const substrate = readFileSync(substratePath, 'utf8');
        const initial = JSON.parse(substrate) as { volumes: unknown[]; containers: [string, { started: boolean }][] };
        assert.equal(initial.volumes.length, 2);
        assert.equal(initial.containers.length, 1);
        assert.equal(initial.containers[0]?.[1].started, false);
        const root = ready['repositoryRoot'];
        assert.equal(typeof root, 'string');
        if (typeof root !== 'string') throw new Error('missing copy');
        const copy = readFileSync(join(root, 'calc.py'), 'utf8');
        const baselinePath = join(h.options.retainedRoot as string, 'repository', ids.taskId, 'calc.py');
        const baseline = readFileSync(baselinePath, 'utf8');
        assert.equal(copy, 'value = 1\n');
        assert.equal(baseline, copy);
        await kill(first.child);
        const second = launch('restore');
        const restored = await second.observation;
        assert.equal(restored['status'], 'held');
        assert.equal(restored['pid'], second.child.pid);
        assert.notEqual(second.child.pid, first.child.pid);
        assert.deepEqual(restored['ids'], ids);
        assert.equal(restored['repositoryRoot'], root);
        assert.deepEqual(stateBytes(h.root), before);
        assert.equal(readFileSync(substratePath, 'utf8'), substrate);
        assert.equal(readFileSync(join(root, 'calc.py'), 'utf8'), copy);
        assert.equal(readFileSync(baselinePath, 'utf8'), baseline);
      } finally {
        for (const child of children) await kill(child);
        await h.cleanup();
      }
    });
  }

  test('C02 public initial binding installs authentic selected-store authority before allocating and reading', async () => {
    const h = await setup();
    try {
      const bound = await bindRealTierTask(h.assembly, h.options);
      assert.equal(bound.status, 'task-bound', JSON.stringify(bound));
      if (bound.status !== 'task-bound') throw new Error('binding unavailable');
      const files = stateBytes(h.root);
      assert.ok(Object.keys(files).some(path => path.endsWith('/workspace-authority.json')));
      assert.ok(Object.keys(files).some(path => path.endsWith('/docker-lifecycle.json')));
      assert.equal(h.docker.volumes.size, 2);
      assert.ok(h.docker.calls.some(call => call.args.includes('--label=uc03.role=anchor')));
      assert.ok(!h.docker.calls.some(call => call.args.includes('run')));
      const before = stateBytes(h.root);
      const evidence = await bound.ports.repositoryPort.readFile('calc.py');
      assert.equal(evidence.boundedExcerpt, 'value = 1\n');
      const after = stateBytes(h.root);
      for (const [path, bytes] of Object.entries(before)) {
        if (!path.endsWith('/workspace-authority.json') && !path.endsWith('/docker-lifecycle.json')) assert.equal(after[path], bytes, path);
      }
      const authorityPath = Object.keys(after).find(path => path.endsWith('/workspace-authority.json'));
      assert.ok(authorityPath);
      assert.notEqual(after[authorityPath], before[authorityPath]);
    } finally {
      await h.cleanup();
    }
  });

  test('dead-process evidence alone cannot grant fresh workspace authority or publish a successor', async () => {
    const h = await setup();
    try {
      const first = h.start('initial');
      const ready = await first.observation;
      const ids = idsOf(ready);
      const before = stateBytes(h.root);
      await assert.rejects(recoverRealTierWorkspaceOwner(h.assembly, ids), /WORKSPACE_OWNER_REQUIRED/u);
      assert.deepEqual(stateBytes(h.root), before);
      await kill(first.child);
      await assert.rejects(recoverRealTierWorkspaceOwner(h.assembly, ids), /WORKSPACE_OWNER_REQUIRED/u);
      await assert.rejects(requireRealTierWorkspaceOwner(h.assembly, ids), /WORKSPACE_OWNER_REQUIRED/u);
      assert.deepEqual(stateBytes(h.root), before);
      assert.equal(h.docker.calls.length, 0);
    } finally {
      await h.cleanup();
    }
  });
  test('concurrent fresh processes without A recipients both remain held and write no successor', async () => {
    const h = await setup();
    try {
      const first = h.start('initial-paused');
      const ids = idsOf(await first.observation);
      const before = stateBytes(h.root);
      await kill(first.child);
      const contenders = [h.start('recover', ids), h.start('recover', ids)];
      const observations = await Promise.all(contenders.map(contender => contender.observation));
      assert.ok(observations.every(observation => observation['status'] === 'refused'));
      assert.deepEqual(stateBytes(h.root), before);
      assert.equal(h.assembly.executor.getFencingGeneration(), 1);
      assert.throws(() => h.assembly.workspaceManager.getFencingGeneration(ids.workspaceId), /WORKSPACE_AUTHORITY_REQUIRED/u);
      assert.equal(h.docker.calls.length, 0);
    } finally {
      await h.cleanup();
    }
  });
  for (const corruption of ['foreign-run', 'foreign-workspace', 'initial-checksum', 'initial-null-content', 'legacy-pid', 'copy-root'] as const) {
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

if (!process.argv.includes('--recovery-child'))
  test('PR438 focused: authorized owner recovery updates both fences and retries idempotently', { timeout: 15000 }, async () => {
    const h = await setup();
    try {
      const { computeCheckSetDigest } = await import('../../../src/contracts/foundation/uc03.ts');
      const { computeWorkspaceVolumeIds } = await import('../../../src/foundation/docker-workspace-policy.ts');
      const { withWorkingCopyRecord } = await import('../../../src/runtime/real-tier-working-copy.ts');
      const { initializeWorkspaceAuthority } = await import('../../../src/persistence/adapters/workspace-operation-authority.ts');
      const { createControlledDockerHost } = await import('../../../src/foundation/docker-spawn.ts');
      const { createDockerOwnedLifecycle, isDockerOwnedLifecycle } = await import('../../../src/foundation/docker-owned-lifecycle.ts');
      const { dockerProfileOf } = await import('../../../src/runtime/real-tier-assembly.ts');
      const prepared = await prepareRealTierTask(h.assembly, {
        caseId: 'C01',
        pins: { contractVersion: 'uc03-host-composition/2', revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(component => [component, h.assembly.revision])) },
        identity: { profileId: 'recovery-profile', profileDigest: h.assembly.metadata.profileDigest, configDigest: 'sha256:' + 'a'.repeat(64), pricingDigest: 'sha256:' + 'b'.repeat(64) },
        workingCopyRoot: h.root,
        retainedRoot: join(h.root, 'retained'),
      });
      assert.equal(prepared.status, 'task-prepared');
      if (prepared.status !== 'task-prepared') throw new Error('fixture preparation failed');
      const { ids, task } = prepared;
      const owners = h.assembly.owners.taskOwners({ ...ids, repositoryId: task.repositoryId });
      await owners.statePort.transition(seedTaskState(task, ids), 0);
      await requireRealTierWorkspaceOwner(h.assembly, ids, true);
      // Issue a controlled predecessor fixture before A authority; no runtime owner record is rewritten during recovery.
      const dead = spawnSync(process.execPath, ['-e', ''], { windowsHide: true, timeout: 5000 });
      assert.equal(dead.status, 0);
      assert.ok(dead.pid > 0);
      assert.throws(
        () => process.kill(dead.pid, 0),
        (error: unknown) => (error as NodeJS.ErrnoException).code === 'ESRCH',
      );
      const ownerPath = join(h.assembly.owners.store.baseDir, 'workspace-owners', computeCanonicalSha256(ids.taskId).slice(7) + '.json');
      const original = JSON.parse(readFileSync(ownerPath, 'utf8'));
      original.content.executor.incarnation = 'controlled-confirmed-dead-predecessor';
      original.content.executor.pid = dead.pid;
      original.digest = computeCanonicalSha256(original.content);
      writeFileSync(ownerPath, JSON.stringify(original));
      const initialBytes = readFileSync(ownerPath);
      const binding = await withWorkingCopyRecord(h.assembly.owners.store, ids.taskId, async record => {
        assert.ok(record);
        return {
          ...ids,
          repositoryId: task.repositoryId,
          workingRoot: record.copy.path,
          w1: computeCanonicalSha256(record),
          criteria: computeCanonicalSha256(task.acceptanceCriteria),
          check: computeCheckSetDigest(task.requiredChecks),
          config: computeCanonicalSha256({ configId: task.configId, configVersion: task.configVersion }),
          limits: computeCanonicalSha256({ execution: task.limits, budget: task.budgetLimits }),
          profile: computeCanonicalSha256(h.assembly.profile),
          image: computeCanonicalSha256(h.assembly.profile.image),
          platform: h.assembly.profile.image.platform,
          daemon: { endpoint: 'unix:///run/uc03-controlled-runtime.sock', identity: 'controlled-runtime-daemon-01' },
          resources: computeWorkspaceVolumeIds(ids.taskId, ids.workspaceId),
        };
      });
      const initialized = await initializeWorkspaceAuthority(h.assembly.owners.store, binding);
      assert.equal(initialized.status, 'committed');
      if (initialized.status !== 'committed') throw new Error('fixture authority');
      const profile = dockerProfileOf(h.assembly.profile);
      if ('status' in profile) throw new Error('fixture profile');
      const host = createControlledDockerHost({ endpoint: binding.daemon.endpoint, daemonIdentity: binding.daemon.identity, namespace: 'recovery-fences', spawn: h.docker.spawn });
      const lifecycle = await createDockerOwnedLifecycle({ store: h.assembly.owners.store, binding, recipient: initialized.handle, host, profile });
      assert.ok(isDockerOwnedLifecycle(lifecycle));
      h.assembly.controller.installWorkspaceLifecycle(lifecycle);
      const managerGeneration = () => h.assembly.workspaceManager.within(ids.workspaceId, 'repository-read', undefined, async () => h.assembly.workspaceManager.getFencingGeneration(ids.workspaceId));
      assert.equal(await recoverRealTierWorkspaceOwner(h.assembly, ids), 2);
      assert.equal(h.assembly.executor.getFencingGeneration(), 2);
      assert.equal(await managerGeneration(), 2);
      const recoveryPath = join(h.assembly.owners.store.baseDir, 'workspace-recoveries', computeCanonicalSha256(ids.taskId).slice(7) + '.json');
      const recovered = readFileSync(recoveryPath);
      assert.equal(await recoverRealTierWorkspaceOwner(h.assembly, ids), 2);
      assert.equal(h.assembly.executor.getFencingGeneration(), 2);
      assert.equal(await managerGeneration(), 2);
      assert.deepEqual(readFileSync(ownerPath), initialBytes);
      assert.deepEqual(readFileSync(recoveryPath), recovered);
      assert.equal(
        h.docker.calls.some(call => call.args.includes('create') || call.args.includes('start')),
        false,
      );
    } finally {
      await h.cleanup();
    }
  });

function launchRuntimeChild(h: Awaited<ReturnType<typeof setup>>, children: ChildProcess[], mode: string) {
  const extension = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
  const child = fork(fileURLToPath(new URL('../support/uc03/workspace-recovery-child' + extension, import.meta.url)), [mode, h.root, JSON.stringify(h.env), JSON.stringify(h.options)], {
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    windowsHide: true,
  });
  children.push(child);
  const observation = new Promise<Record<string, unknown>>((resolve, reject) => {
    let stderr = '';
    child.stderr?.on('data', chunk => {
      stderr += String(chunk);
    });
    const timer = setTimeout(() => reject(new Error('attachment IPC deadline: ' + stderr)), 12000);
    child.once('exit', () => {
      clearTimeout(timer);
      reject(new Error('attachment child exited: ' + stderr));
    });
    child.once('message', message => {
      clearTimeout(timer);
      resolve(message as Record<string, unknown>);
    });
    child.once('error', error => {
      clearTimeout(timer);
      reject(error);
    });
  });
  return { child, observation };
}

if (!process.argv.includes('--recovery-child')) {
  test('runtime-attachment: settled original workspace reaches ordinary read after kill/join', { timeout: 25000 }, async () => {
    const h = await setup();
    const children: ChildProcess[] = [];
    const launch = (mode: string) => launchRuntimeChild(h, children, mode);
    try {
      const first = launch('initial-attach');
      const ready = await first.observation;
      const ids = idsOf(ready);
      const before = stateBytes(h.root);
      const taskPath = Object.keys(before).find(path => path.endsWith('/task.json'));
      assert.ok(taskPath);
      const taskRecord = JSON.parse(readFileSync(join(h.root, 'state', taskPath.slice(1)), 'utf8')) as { budgetLedgers: { consumed: number }[] };
      assert.ok(taskRecord.budgetLedgers.some(row => row.consumed > 0));
      const copyRoot = ready['repositoryRoot'];
      assert.equal(typeof copyRoot, 'string');
      if (typeof copyRoot !== 'string') throw new Error('missing copy');
      const baselinePath = join(h.options.retainedRoot as string, 'repository', ids.taskId, 'calc.py');
      const baseline = readFileSync(baselinePath, 'utf8');
      const substrate = JSON.parse(readFileSync(join(h.root, 'controlled-substrate.json'), 'utf8')) as { volumes: unknown; containers: unknown };
      await kill(first.child);
      assert.throws(() => process.kill(first.child.pid as number, 0), { code: 'ESRCH' });
      const next = launch('attach');
      const result = await next.observation;
      assert.equal(result['status'], 'attached');
      assert.notEqual(next.child.pid, first.child.pid);
      assert.deepEqual(result['ids'], ids);
      assert.equal(result['repositoryRoot'], copyRoot);
      assert.equal(result['generation'], 2);
      assert.equal(readFileSync(join(copyRoot, 'calc.py'), 'utf8'), 'value = 1\n');
      assert.equal(readFileSync(baselinePath, 'utf8'), baseline);
      const after = stateBytes(h.root);
      for (const [path, bytes] of Object.entries(before)) {
        if (!path.endsWith('/workspace-authority.json') && !path.endsWith('/docker-lifecycle.json')) assert.equal(after[path], bytes, path);
      }
      const restored = JSON.parse(readFileSync(join(h.root, 'controlled-substrate.json'), 'utf8')) as { volumes: unknown; containers: unknown };
      assert.deepEqual(restored.volumes, substrate.volumes);
      assert.deepEqual(restored.containers, substrate.containers);
      console.log(JSON.stringify({ killedPid: first.child.pid, freshPid: next.child.pid, ids }));
    } finally {
      for (const child of children) await kill(child);
      await h.cleanup();
    }
  });

  for (const challenge of ['terminal-valid', 'pending-operation', 'provider-pending', 'approval-pending', 'anchor', 'bytes', 'state-only', 'host', 'terminal-digest', 'terminal-foreign'] as const) {
    test(`runtime-attachment-control: ${challenge} stays held without business effects`, { timeout: 25000 }, async () => {
      const h = await setup();
      const children: ChildProcess[] = [];
      try {
        const initialMode =
          challenge === 'pending-operation'
            ? 'pending'
            : challenge === 'provider-pending'
              ? 'initial-provider-pending'
              : challenge === 'approval-pending'
                ? 'initial-approval-pending'
                : challenge.startsWith('terminal-')
                  ? 'initial-terminal'
                  : 'initial-attach';
        const first = launchRuntimeChild(h, children, initialMode);
        const ready = await first.observation;
        const ids = idsOf(ready);
        await kill(first.child);
        const substratePath = join(h.root, 'controlled-substrate.json');
        if (challenge === 'anchor' || challenge === 'bytes') {
          const substrate = JSON.parse(readFileSync(substratePath, 'utf8')) as { volumes: [string, [string, string][]][]; containers: [string, { started: boolean }][] };
          if (challenge === 'anchor') {
            assert.ok(substrate.containers[0]);
            substrate.containers[0][1].started = true;
          } else {
            const file = substrate.volumes.flatMap(([, files]) => files).find(([path]) => path === 'calc.py');
            assert.ok(file);
            file[1] = Buffer.from('value = 2\n').toString('base64');
          }
          writeFileSync(substratePath, JSON.stringify(substrate));
        }
        if (challenge === 'terminal-digest' || challenge === 'terminal-foreign') {
          const { path, record } = pendingTerminalRecord(h.root);
          const content =
            challenge === 'terminal-digest'
              ? { ...record.content, terminal: { ...record.content.terminal, evidenceDigest: computeCanonicalSha256('foreign digest') } }
              : { ...record.content, operation: { ...record.content.operation, kind: 'foreign-operation' } };
          writeFileSync(path, JSON.stringify({ ...record, content, checksum: checksum(record.binding, content) }, null, 2));
        }
        const before = stateBytes(h.root);
        const substrate = readFileSync(substratePath, 'utf8');
        const restoreMode = challenge === 'terminal-valid' ? 'attach' : challenge === 'host' ? 'attach-host-drift' : challenge === 'state-only' ? 'attach-state-only' : 'attach-refuse';
        const next = launchRuntimeChild(h, children, restoreMode);
        const result = await next.observation;
        assert.equal(result['status'], challenge === 'terminal-valid' ? 'attached' : 'held');
        assert.deepEqual(result['ids'], ids);
        if (challenge === 'terminal-valid') return;
        const after = stateBytes(h.root);
        for (const [path, bytes] of Object.entries(before)) {
          if (!path.endsWith('/workspace-authority.json') && !path.endsWith('/docker-lifecycle.json')) assert.equal(after[path], bytes, path);
        }
        assert.equal(readFileSync(substratePath, 'utf8'), substrate);
        await kill(next.child);
        const again = launchRuntimeChild(h, children, challenge === 'host' ? 'attach-host-drift' : 'attach-refuse');
        assert.equal((await again.observation)['status'], 'held');
        assert.deepEqual(stateBytes(h.root), after, 'fresh held repeats publish no successor or invented recipient');
        assert.equal(readFileSync(substratePath, 'utf8'), substrate);
      } finally {
        for (const child of children) await kill(child);
        await h.cleanup();
      }
    });
  }
}
