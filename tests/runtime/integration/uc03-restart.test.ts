/** Terminal-first B/A process cuts only; controlled transport is not Docker continuity proof. */
import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { computeCanonicalSha256 as hash } from '../../../src/contracts/foundation/uc03.ts';
import { createDockerOwnedLifecycle, isDockerOwnedLifecycle } from '../../../src/foundation/docker-owned-lifecycle.ts';
import { replayDockerLifecycleTerminal } from '../../../src/foundation/docker-workspace-activity.ts';
import { createControlledDockerHost } from '../../../src/foundation/docker-workspace-host.ts';
import { LIFECYCLE_PROTOCOL, openLifecycleJournal, prepareLifecycleClosure, sealLifecycleJournal } from '../../../src/foundation/docker-lifecycle-records.ts';
import type { DockerProfile, LifecycleJournal } from '../../../src/foundation/docker-workspace-types.ts';
import { FileStateRecordStorage } from '../../../src/persistence/adapters/state-port-v02-file-store.ts';
import { StatePortStore } from '../../../src/persistence/adapters/state-port-v02-storage.ts';
import {
  beginWorkspaceOperation,
  endWorkspaceOperation,
  beginWorkspaceRecoveryObservation,
  endWorkspaceRecoveryObservation,
  initializeWorkspaceAuthority,
  freezeWorkspaceAuthority,
  issueWorkspaceSuccessor,
  type WorkspacePendingOperation,
} from '../../../src/persistence/adapters/workspace-operation-authority.ts';
import { BINDING, FIXTURE_IMAGE, openStore, seedFixture, removeFixture, durableHashes } from '../support/uc03/workspace-operation-authority-child.ts';
import { createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { seedStatePortV02 } from '../fixtures/state-port-v02-seed.ts';
const ENDPOINT = 'unix:///run/uc03-controlled-runtime.sock';
const DAEMON = 'controlled-runtime-daemon-01';
const binding = { ...BINDING, daemon: { endpoint: ENDPOINT, identity: DAEMON } };
const profile: DockerProfile = {
  profileId: FIXTURE_IMAGE.label,
  image: FIXTURE_IMAGE.base,
  imageDigest: FIXTURE_IMAGE.imageId,
  user: FIXTURE_IMAGE.user,
  network: 'none',
  readOnlyRootFilesystem: true,
  limits: { timeoutMs: 5000, maxMemoryBytes: 67108864, maxCpuCores: 1, maxPids: 16, maxOutputBytes: 4096 },
  mounts: [],
};
type Expected = Pick<WorkspacePendingOperation, 'operationId' | 'kind' | 'generation'>;
function ports(root: string) {
  const store = openStore(root);
  const docker = createVolumeSpawn(join(root, 'substrate.json'));
  const host = createControlledDockerHost({ endpoint: ENDPOINT, daemonIdentity: DAEMON, namespace: 'uc03runtime', spawn: docker.spawn });
  const storage = new StatePortStore(store, binding.taskId);
  const path = storage.statePath(binding.taskId, 'docker-lifecycle.json');
  const bound = hash({
    protocol: LIFECYCLE_PROTOCOL,
    store: root,
    binding,
    host: { endpoint: ENDPOINT, daemon: DAEMON, namespace: 'uc03runtime', tier: 'controlled', lifetime: `controlled:${DAEMON}` },
  });
  const read = (): LifecycleJournal => {
    const journal = openLifecycleJournal(readFileSync(path, 'utf8'), bound, 'controlled');
    assert.ok(journal);
    return journal;
  };
  const replay = (operation: Expected) => replayDockerLifecycleTerminal({ store, binding, host, operation });
  return { store, docker, host, storage, path, bound, read, replay };
}
const paused = async (message: object): Promise<never> => {
  await new Promise<void>((resolve, reject) => process.send?.(message, error => (error ? reject(error) : resolve())));
  process.channel?.ref();
  return new Promise<never>(() => undefined);
};
async function cut(root: string, point: string, held: boolean) {
  const p = ports(root);
  const initial = await initializeWorkspaceAuthority(p.store, binding);
  assert.equal(initial.status, 'committed');
  if (initial.status !== 'committed') throw new Error('initial refused');
  const lifecycle = await createDockerOwnedLifecycle({ store: p.store, binding, host: p.host, recipient: initial.handle, profile });
  assert.ok(isDockerOwnedLifecycle(lifecycle));
  const repo = binding.resources['repoVolumeId'] as string;
  const scratch = binding.resources['scratchVolumeId'] as string;
  await lifecycle.withOperation('workspace-create', async scope => {
    await lifecycle.createVolume(scope, repo);
    await lifecycle.createVolume(scope, scratch);
    await lifecycle.createAnchor(scope);
  });
  let operation: Expected;
  const write = FileStateRecordStorage.prototype.writeJson;
  const barrier = () => paused({ type: 'barrier', pid: process.pid, operation, point, held });
  FileStateRecordStorage.prototype.writeJson = async function (path, value) {
    await write.call(this, path, value);
    const name = basename(path);
    if (point === 'before-terminal' && name === 'docker-lifecycle.json' && Object.values(p.read().containers).some(c => c.kind !== 'anchor' && c.state === 'removed')) await barrier();
    if (point === 'terminal-before-head' && name === `workspace-operation-${operation?.operationId}.json`) await barrier();
    if (point === 'end-before-prune' && name === 'workspace-authority.json' && operation && (value as { content: { pending: unknown } }).content.pending === null) await barrier();
  };
  if (held) {
    // Held-purpose replay fixture: real A observation; retained closed B history is supplied, not a runnable held observation proof.
    assert.equal((await freezeWorkspaceAuthority(p.store, binding)).status, 'committed');
    const successor = await issueWorkspaceSuccessor(p.store, binding, { expected: 1, evidenceDigest: hash('fixture continuity') });
    assert.equal(successor.status, 'committed');
    if (successor.status !== 'committed') throw new Error('successor refused');
    const begun = await beginWorkspaceRecoveryObservation(successor.handle);
    assert.equal(begun.status, 'committed');
    if (begun.status !== 'committed') throw new Error('observation refused');
    operation = { operationId: begun.observation.operationId, generation: 2, kind: 'recovery-observation' };
    const journal = p.read();
    journal.containers['closed-observation'] = { operationId: operation.operationId, kind: 'helper', state: 'removed', id: 'a'.repeat(64), intent: hash('observation'), exitCode: 0 };
    await p.storage.locked(binding.taskId, () => p.storage.writeJson(p.path, sealLifecycleJournal(p.bound, 'controlled', journal)));
    const prepared = prepareLifecycleClosure(journal, p.bound, operation.operationId);
    assert.ok(prepared);
    await endWorkspaceRecoveryObservation(begun.observation, { status: 'failed', evidenceDigest: prepared.evidenceDigest });
    throw new Error('cut not reached');
  }
  await lifecycle.withOperation('command', async scope => {
    operation = { operationId: scope.operationId, generation: 1, kind: 'command' };
    await lifecycle.run(
      scope,
      'helper',
      { user: profile.user, memoryBytes: 67108864, cpus: 1, pids: 16, mounts: [{ source: repo, target: '/workspace/repo', readOnly: true }], tail: ['python3', '-c', 'pass'] },
      { timeoutMs: 5000, maxOutputBytes: 4096 },
    );
  });
  throw new Error('cut not reached');
}
async function restore(root: string, operation: Expected) {
  const p = ports(root);
  const first = await p.replay(operation);
  const afterFirst = durableHashes(root);
  const second = await p.replay(operation);
  assert.deepEqual(durableHashes(root), afterFirst, 'repeated restoration writes nothing');
  assert.equal(p.docker.calls.length, 0, 'no spawn or effect during restoration');
  process.send?.({ type: 'restored', pid: process.pid, first, second });
}
interface Message {
  type: string;
  pid: number;
  operation: Expected;
  first: Awaited<ReturnType<typeof replayDockerLifecycleTerminal>>;
  second: Awaited<ReturnType<typeof replayDockerLifecycleTerminal>>;
}
function child(args: string[]) {
  const child = fork(fileURLToPath(import.meta.url), ['--terminal-first-child', ...args], { execArgv: [], windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let output = '';
  child.stdout?.on('data', b => {
    output += String(b);
  });
  child.stderr?.on('data', b => {
    output += String(b);
  });
  const closed = new Promise<void>((resolve, reject) => {
    child.once('close', () => resolve());
    child.once('error', reject);
  });
  const message = new Promise<Message>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('IPC deadline: ' + output)), 12000);
    child.once('message', value => {
      clearTimeout(timer);
      resolve(value as Message);
    });
    void closed.then(() => {
      clearTimeout(timer);
      reject(new Error('child closed: ' + output));
    });
  });
  return { child, closed, message, output: () => output };
}
async function stop(child: ChildProcess) {
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
}
if (process.argv[2] === '--terminal-first-child') {
  const [, , , mode, root, point, held] = process.argv;
  assert.ok(root && point);
  if (mode === 'cut') await cut(root, point, held === 'true');
  else await restore(root, JSON.parse(point) as Expected);
} else {
  for (const held of [false, true])
    for (const point of ['before-terminal', 'terminal-before-head', 'end-before-prune']) {
      test(`terminal-first-process: ${point} held=${held}`, { timeout: 25000 }, async () => {
        const root = await seedFixture();
        const children: ReturnType<typeof child>[] = [];
        try {
          // Byte-preservation sentinels; these do not establish canonical eligibility or budget acceptance.
          const p = ports(root);
          await seedStatePortV02(p.store, binding.taskId, [
            { record: { kind: 'task' }, text: JSON.stringify({ budgetLedgers: [{ consumed: 1, reserved: 2 }] }) },
            { record: { kind: 'control' }, text: JSON.stringify({ version: 9, epoch: 4, mode: 'paused' }) },
          ]);
          writeFileSync(join(root, 'approval-preservation.json'), JSON.stringify({ decision: 'rejected', id: 'original' }));
          const first = child(['cut', root, point, String(held)]);
          children.push(first);
          const barrier = await first.message;
          assert.equal(barrier.type, 'barrier', first.output());
          assert.equal(barrier.pid, first.child.pid);
          assert.equal(process.kill(barrier.pid, 0), true);
          assert.equal(first.child.kill('SIGKILL'), true);
          await first.closed;
          assert.throws(() => process.kill(barrier.pid, 0), { code: 'ESRCH' });
          const before = durableHashes(root);
          const fresh = child(['restore', root, JSON.stringify(barrier.operation)]);
          children.push(fresh);
          const restored = await fresh.message;
          assert.equal(restored.type, 'restored', fresh.output());
          assert.notEqual(restored.pid, barrier.pid);
          await fresh.closed;
          assert.equal(fresh.child.exitCode, 0, fresh.output());
          if (point === 'before-terminal') {
            assert.equal(restored.first.status, 'refused');
            assert.deepEqual(durableHashes(root), before);
          } else {
            assert.equal(restored.first.status, 'replayed', JSON.stringify(restored));
            if (restored.first.status === 'replayed') {
              assert.equal(restored.first.pruned, true);
              assert.equal(restored.first.terminal.status, held ? 'failed' : 'succeeded');
              assert.equal('snapshot' in restored.first, false);
            }
            assert.equal(restored.second.status, 'replayed');
            if (restored.second.status === 'replayed') assert.equal(restored.second.pruned, false);
            const preserved = (files: Readonly<Record<string, string>>) =>
              Object.fromEntries(Object.entries(files).filter(([path]) => !path.endsWith('docker-lifecycle.json') && !path.endsWith('workspace-authority.json')));
            assert.deepEqual(preserved(durableHashes(root)), preserved(before));
            const head = JSON.parse(readFileSync(p.storage.statePath(binding.taskId, 'workspace-authority.json'), 'utf8')) as { content: { mode: string; pending: unknown; generation: number } };
            assert.equal(head.content.pending, null);
            assert.equal(head.content.mode, held ? 'attached-held' : 'active');
            assert.equal(head.content.generation, held ? 2 : 1);
          }
          console.log('B-PROCESS-PROOF ' + JSON.stringify({ point, held, killedPid: barrier.pid, freshPid: restored.pid }));
        } finally {
          await Promise.all(
            children.map(async c => {
              await stop(c.child);
              await c.closed;
            }),
          );
          removeFixture(root);
        }
      });
    }
  test('terminal-first-source: fresh replay refuses unknown, malformed, foreign, wrong-purpose and digest mismatch without effects', { timeout: 15000 }, async () => {
    const root = await seedFixture();
    try {
      const p = ports(root);
      const init = await initializeWorkspaceAuthority(p.store, binding);
      assert.equal(init.status, 'committed');
      if (init.status !== 'committed') throw new Error('init refused');
      const begun = await beginWorkspaceOperation(init.handle, { kind: 'command', payloadDigest: hash('payload'), resources: Object.values(binding.resources) });
      assert.equal(begun.status, 'committed');
      if (begun.status !== 'committed') throw new Error('begin refused');
      const operation = { operationId: begun.operation.operationId, generation: 1, kind: 'command' };
      const journal: LifecycleJournal = {
        volumes: {},
        anchor: null,
        containers: { closed: { operationId: operation.operationId, kind: 'helper', state: 'removed', id: 'a'.repeat(64), intent: hash('closed'), exitCode: 0 } },
      };
      await p.storage.writeJson(p.path, sealLifecycleJournal(p.bound, 'controlled', journal));
      let before = durableHashes(root);
      assert.equal((await p.replay(operation)).status, 'refused');
      assert.deepEqual(durableHashes(root), before, 'complete B inventory cannot create A terminal');
      const prepared = prepareLifecycleClosure(journal, p.bound, operation.operationId);
      assert.ok(prepared);
      assert.equal((await endWorkspaceOperation(begun.operation, { status: 'failed', evidenceDigest: prepared.evidenceDigest })).status, 'committed');
      const denied = async (use: () => ReturnType<typeof p.replay>) => {
        before = durableHashes(root);
        assert.equal((await use()).status, 'refused');
        assert.deepEqual(durableHashes(root), before);
      };
      await denied(() => p.replay({ ...operation, operationId: 'op-foreign' }));
      await denied(() => p.replay({ ...operation, kind: 'recovery-observation' }));
      await denied(() => p.replay({ ...operation, generation: 2 }));
      await denied(() => replayDockerLifecycleTerminal({ store: p.store, binding: { ...binding, repositoryId: 'foreign' }, host: p.host, operation }));
      const original = readFileSync(p.path);
      for (const change of ['digest', 'unresolved', 'malformed'] as const) {
        const changed = structuredClone(journal);
        const entry = changed.containers['closed'];
        assert.ok(entry);
        if (change === 'digest') entry.exitCode = 1;
        if (change === 'unresolved') entry.state = 'remove-intent';
        if (change === 'malformed') entry.id = 'invalid';
        await p.storage.writeJson(p.path, sealLifecycleJournal(p.bound, 'controlled', changed));
        await denied(() => p.replay(operation));
      }
      writeFileSync(p.path, original);
      const replay = await p.replay(operation);
      assert.equal(replay.status, 'replayed');
      if (replay.status === 'replayed') {
        assert.equal(replay.pruned, true);
        assert.equal(replay.terminal.status, 'failed');
      }
      before = durableHashes(root);
      await p.replay(operation);
      assert.deepEqual(durableHashes(root), before);
      assert.equal(p.docker.calls.length, 0);
    } finally {
      removeFixture(root);
    }
  });
  test('terminal-first-source: default material revision reader under selected lock never initializes control', { timeout: 5000 }, async () => {
    const { DurableApprovalStore } = await import('../../../src/persistence/adapters/approval-store-adapter.ts');
    const { verifyMaterialRevisionDirection } = await import('../../../src/runtime/real-tier-approval-control.ts');
    const { createTestTaskState } = await import('../support/uc03/state-fixtures.ts');
    const root = await seedFixture();
    try {
      const p = ports(root);
      const approvals = new DurableApprovalStore({ storageDir: join(root, 'approvals'), durableStore: p.store });
      const state = createTestTaskState({ taskId: binding.taskId });
      const direction = {
        directive: 'revise' as const,
        taskId: state.taskId,
        workspaceId: state.workspaceId,
        repositoryRevisionDigest: state.repositoryRevisionDigest,
        stateVersion: state.stateVersion,
        planVersion: state.planVersion,
        rejectedDecisionId: 'rejected',
        strategyDigest: hash('strategy'),
      };
      const read = approvals.readTaskControl.bind(approvals);
      let reads = 0;
      approvals.readTaskControl = task => {
        reads++;
        return read(task);
      };
      const before = durableHashes(root);
      await p.storage.locked(binding.taskId, async () => {
        assert.equal(verifyMaterialRevisionDirection(state, direction, approvals), false);
      });
      assert.equal(reads, 1);
      assert.deepEqual(durableHashes(root), before, 'missing control is never initialized under the replan lock');
      assert.equal(approvals.loadTaskControl(binding.taskId).safe.outcome, 'ok', 'ordinary outside-lock initialization remains available');
    } finally {
      removeFixture(root);
    }
  });
}
