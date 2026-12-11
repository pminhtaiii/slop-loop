import { RepositoryPatchReceiver } from '../../../src/foundation/repository-outcome.ts';
import { RepositoryCommandReceiver } from '../../../src/foundation/repository-receiver.ts';
import { ControlledRepositoryReader } from '../../../src/foundation/repository-read.ts';
/**
 * T032B manager/executor ingress over the actual selected store and public A supplement, with a controlled
 * structured Docker substrate. Proves routing and refusal only; no real daemon or continuity claim.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { ControlledRepositoryTools } from '../../../src/foundation/repository-tools.ts';
import { DockerLifecycleController, type StructuredSpawn, type StructuredSpawnOptions, type StructuredSpawnResult } from '../../../src/foundation/docker-controller.ts';
import { SNAPSHOT_SCRIPT, WRITE_SCRIPT } from '../../../src/foundation/docker-controller-argv.ts';
import { StructuredCommandExecutor } from '../../../src/foundation/docker-command-executor.ts';
import { createDockerOwnedLifecycle, isDockerOwnedLifecycle, type DockerOwnedLifecycle } from '../../../src/foundation/docker-owned-lifecycle.ts';
import { createControlledDockerHost } from '../../../src/foundation/docker-workspace-host.ts';
import { DockerWorkspaceManager } from '../../../src/foundation/docker-workspace-manager.ts';
import { computeFileDigest } from '../../../src/foundation/docker-workspace-policy.ts';
import type { DockerLifecycleController as LifecyclePort, DockerProfile, WorkspaceEffectScope } from '../../../src/foundation/docker-workspace-types.ts';
import {
  initializeWorkspaceAuthority,
  freezeWorkspaceAuthority,
  readWorkspaceAuthority,
  type WorkspaceAuthorityBinding,
  type WorkspaceRecipientHandle,
} from '../../../src/persistence/adapters/workspace-operation-authority.ts';
import type { DurableStore } from '../../../src/persistence/store.ts';
import { FIXTURE_IMAGE, BINDING, durableHashes, openStore, removeFixture, seedFixture } from '../support/uc03/workspace-operation-authority-child.ts';

const ENDPOINT = 'unix:///run/uc03-controlled/docker.sock';
const DAEMON = 'controlled-daemon-0001';
const IMAGE_DIGEST = FIXTURE_IMAGE.imageId;
const BOUND: WorkspaceAuthorityBinding = { ...BINDING, daemon: { endpoint: ENDPOINT, identity: DAEMON } };
const REPO = BINDING.resources['repoVolumeId'] as string;
const SCRATCH = BINDING.resources['scratchVolumeId'] as string;
const PROFILE: DockerProfile = {
  profileId: FIXTURE_IMAGE.label,
  image: FIXTURE_IMAGE.base,
  imageDigest: IMAGE_DIGEST,
  user: '1000:1000',
  readOnlyRootFilesystem: true,
  network: 'none',
  limits: { timeoutMs: 60_000, maxMemoryBytes: 536_870_912, maxCpuCores: 1, maxPids: 64, maxOutputBytes: 65_536 },
  mounts: [
    { source: REPO, target: '/workspace/repo', readOnly: true },
    { source: SCRATCH, target: '/workspace/scratch', readOnly: false },
  ],
};
const EFFECTS = new Set(['container create', 'container start', 'container rm', 'volume create', 'volume rm']);

type Reply = Partial<StructuredSpawnResult> | null | 'throw';
interface Container {
  id: string;
  name: string;
  labels: Record<string, string>;
  mounts: { Type: 'volume'; Source: string; Target: string; ReadOnly: boolean; VolumeOptions?: { NoCopy: boolean } }[];
  status: string;
  startedAt: string;
  exit: number;
  autoRemove: boolean;
  args: readonly string[];
}

/** Controlled Docker substrate: structured state plus per-call overrides. Every call must carry the endpoint pin. */
function fakeDocker() {
  const volumes = new Set<string>();
  const containers = new Map<string, Container>();
  const calls: string[][] = [];
  const hosts: string[] = [];
  type Program = (container: Container, stdin: string | undefined) => Partial<StructuredSpawnResult> & { exit?: number };
  const state: { daemon: string; program: Program } = { daemon: DAEMON, program: () => ({ stdout: 'ran\n', exit: 0 }) };
  let override: ((args: readonly string[], options: StructuredSpawnOptions) => Reply | undefined) | undefined;
  const done = (r: Partial<StructuredSpawnResult>): StructuredSpawnResult => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false, ...r });
  const spawn: StructuredSpawn = async (command, all, options) => {
    assert.equal(command, 'docker');
    const split = all.findIndex(arg => !arg.startsWith('--'));
    const args = all.slice(split);
    hosts.push(all.slice(0, split).join(' '));
    calls.push(args);
    const forced = override?.(args, options);
    if (forced === 'throw') throw new Error('client lost');
    if (forced !== undefined) return forced === null ? done({ exitCode: null, timedOut: true }) : done(forced);
    const [a, b, c] = args;
    const key = `${a} ${b}`;
    if (a === 'info') return done({ stdout: `${state.daemon}\n` });
    if (key === 'volume inspect')
      return volumes.has(String(c)) ? done({ stdout: JSON.stringify([{ Name: c }]) }) : done({ exitCode: 1, stderr: `Error response from daemon: get ${c}: no such volume` });
    if (key === 'volume create') return (volumes.add(String(args.at(-1))), done({ stdout: `${args.at(-1)}\n` }));
    if (key === 'volume rm') return (volumes.delete(String(c)), done({ stdout: `${c}\n` }));
    if (key === 'container create') {
      const id = randomBytes(32).toString('hex');
      const flags = args.slice(2);
      const labels: Record<string, string> = {};
      const mounts: Container['mounts'] = [];
      let name = '';
      for (const flag of flags) {
        if (flag.startsWith('--name=')) name = flag.slice(7);
        if (flag.startsWith('--label=')) labels[flag.slice(8, flag.indexOf('=', 8))] = flag.slice(flag.indexOf('=', 8) + 1);
        if (flag.startsWith('--mount=')) {
          const parts = flag.slice(8).split(',');
          const field = (k: string) => parts.find(p => p.startsWith(`${k}=`))?.slice(k.length + 1) ?? '';
          mounts.push({
            Type: 'volume',
            Source: field('source'),
            Target: field('target'),
            ReadOnly: parts.includes('readonly'),
            ...(parts.includes('volume-nocopy') ? { VolumeOptions: { NoCopy: true } } : {}),
          });
        }
      }
      containers.set(id, { id, name, labels, mounts, status: 'created', startedAt: '0001-01-01T00:00:00Z', exit: -1, autoRemove: flags.includes('--rm'), args: flags });
      return done({ stdout: `${id}\n` });
    }
    if (key === 'container inspect') {
      const ctr = containers.get(String(c));
      if (!ctr) return done({ exitCode: 1, stderr: `Error: No such object: ${c}` });
      return done({
        stdout: JSON.stringify([
          {
            Id: ctr.id,
            Name: `/${ctr.name}`,
            Image: IMAGE_DIGEST,
            Config: { Labels: ctr.labels },
            HostConfig: { AutoRemove: ctr.autoRemove, RestartPolicy: { Name: 'no' }, Mounts: ctr.mounts },
            State: { Status: ctr.status, StartedAt: ctr.startedAt },
          },
        ]),
      });
    }
    if (key === 'container start') {
      const ctr = containers.get(String(args.at(-1)));
      if (!ctr) return done({ exitCode: 1, stderr: 'no such container' });
      const out = state.program(ctr, options.stdin);
      ctr.status = 'exited';
      ctr.startedAt = '2026-12-09T00:00:00Z';
      ctr.exit = out.exit ?? 0;
      return done({ exitCode: ctr.exit, stdout: out.stdout ?? '', stderr: out.stderr ?? '' });
    }
    if (key === 'container wait') return done({ stdout: `${containers.get(String(c))?.exit ?? 0}\n` });
    if (key === 'container rm') {
      const id = String(args.at(-1));
      return containers.delete(id) ? done({ stdout: `${id}\n` }) : done({ exitCode: 1, stderr: `Error response from daemon: No such container: ${id}` });
    }
    return done({ exitCode: 125, stderr: 'unsupported' });
  };
  const effects = () => calls.filter(args => EFFECTS.has(`${args[0]} ${args[1]}`)).length;
  return {
    spawn,
    calls,
    hosts,
    volumes,
    containers,
    state,
    effects,
    setOverride: (fn: typeof override) => {
      override = fn;
    },
  };
}

type Fake = ReturnType<typeof fakeDocker>;
const REVISION = `sha256:${'1'.repeat(64)}`;
const FILES: Record<string, string> = { 'app.py': 'print(1)\n' };
const LIMITS = { timeoutMs: 30_000, maxOutputBytes: 4_096, maxCpuCores: 1, maxMemoryBytes: 536_870_912, maxPids: 64 };

interface World {
  root: string;
  store: DurableStore;
  docker: Fake;
  lifecycle: DockerOwnedLifecycle;
  controller: DockerLifecycleController;
  manager: DockerWorkspaceManager;
}

/** Answers each helper by its script, and commands with fixed output. */
function program(c: { args: readonly string[]; mounts: { Source: string; ReadOnly: boolean }[] }, stdin: string | undefined): Partial<StructuredSpawnResult> & { exit?: number } {
  const b64 = (text: string) => Buffer.from(text).toString('base64');
  if (c.args.includes(SNAPSHOT_SCRIPT)) return { stdout: JSON.stringify({ entries: Object.entries(FILES).map(([path, text]) => ({ path, content: b64(text) })) }) };
  if (c.args.includes(WRITE_SCRIPT)) return { stdout: '{"written":1}' };
  if (c.mounts.some(m => 'VolumeOptions' in m))
    return { stdout: JSON.stringify({ version: 1, complete: true, entries: Object.entries(FILES).map(([path, text]) => ({ path, kind: 'regular', content: b64(text) })) }) };
  if (stdin !== undefined) {
    const files = (JSON.parse(stdin) as { files: { path: string; b64: string }[] }).files;
    return { stdout: JSON.stringify({ entries: files.map(f => ({ path: f.path, digest: computeFileDigest(Buffer.from(f.b64, 'base64')) })) }) };
  }
  return { stdout: 'passed\n', exit: 0 };
}

async function world(): Promise<World> {
  const root = await seedFixture();
  const store = openStore(root);
  const init = await initializeWorkspaceAuthority(store, BOUND);
  const recipient = (init as { handle: WorkspaceRecipientHandle }).handle;
  const docker = fakeDocker();
  docker.state.program = program;
  const host = createControlledDockerHost({ endpoint: ENDPOINT, daemonIdentity: DAEMON, namespace: 'uc03t', spawn: docker.spawn });
  const lifecycle = await createDockerOwnedLifecycle({ store, binding: BOUND, recipient, host, profile: PROFILE });
  assert.ok(isDockerOwnedLifecycle(lifecycle));
  const wired: { manager?: DockerWorkspaceManager } = {};
  const controller = new DockerLifecycleController({
    profile: PROFILE,
    platform: 'linux/amd64',
    spawn: docker.spawn,
    resolveWorkspace: id => {
      const ws = wired.manager?.getWorkspace(id);
      const rev = wired.manager?.getCanonicalRevision(id);
      return ws && rev ? { repoVolumeId: ws.repoVolumeId, canonicalRevisionDigest: rev } : undefined;
    },
  });
  controller.installWorkspaceLifecycle(lifecycle);
  const manager = new DockerWorkspaceManager({ controller });
  wired.manager = manager;
  return { root, store, docker, lifecycle, controller, manager };
}

function ingressTest(name: string, body: (w: World) => Promise<void>): void {
  test(name, async () => {
    const w = await world();
    try {
      await body(w);
    } finally {
      removeFixture(w.root);
    }
  });
}

async function revision(w: World): Promise<{ revision: number; pending: unknown }> {
  const view = await readWorkspaceAuthority(w.store, BOUND);
  assert.equal(view.status, 'observed');
  return (view as { view: { revision: number; pending: unknown } }).view;
}

const create = (w: World) => w.manager.createWorkspace({ taskId: BOUND.taskId, workspaceId: BOUND.workspaceId, initialRevisionDigest: REVISION, profile: PROFILE });
const operationsOf = (w: World, from: number) =>
  new Set(
    w.docker.calls
      .slice(from)
      .filter(a => a[0] === 'container' && a[1] === 'create')
      .map(a => a.find(arg => arg.startsWith('--label=uc03.operation='))),
  );

ingressTest('C02 public repository read keeps one actual-store operation through returned evidence and freeze', async w => {
  await create(w);
  const root = join(w.root, 'source');
  mkdirSync(root);
  writeFileSync(join(root, 'app.py'), 'print(1)\n');
  const filesystem = new WorkspaceFilesystemPort({ root });
  const revisionDigest = await filesystem.getCurrentRevisionDigest();
  let release: (() => void) | undefined;
  let reached: (() => void) | undefined;
  const barrier = new Promise<void>(resolve => {
    reached = resolve;
  });
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  let reads = 0;
  let firstPending: unknown;
  const read = filesystem.readTextFile.bind(filesystem);
  filesystem.readTextFile = async (...args) => {
    reads++;
    const state = await revision(w);
    firstPending = state.pending;
    reached?.();
    await gate;
    return read(...args);
  };
  const repository = new ControlledRepositoryTools({
    fsPort: filesystem,
    guardCapability: { provenance: 'mock', capabilityId: 'controlled-read', workspaceId: BOUND.workspaceId, taskId: BOUND.taskId, mediateRead: async operation => operation.execute() },
    limits: { maxExcerptBytes: 1024, maxResultCount: 10 },
    expectedRevisionDigest: revisionDigest,
    workspaceRoot: root,
    workspaceManager: w.manager,
  });
  // The receiver binds its workspace through the manager's selected operation, not a task-supplied handle.
  const before = (await revision(w)).revision;
  const pending = repository.readFile('app.py');
  const observed = pending.then(
    value => ({ value }),
    error => ({ error }),
  );
  try {
    await barrier;
    assert.ok(firstPending, 'first source byte read must already have durable A exclusion');
    assert.equal((await revision(w)).revision, before + 1);
    const frozen = await freezeWorkspaceAuthority(w.store, BOUND);
    assert.ok(frozen.status === 'committed');
    const snapshot = durableHashes(w.root);
    const count = reads;
    await assert.rejects(repository.readFile('app.py'), /frozen|pending/iu);
    assert.equal(reads, count);
    assert.deepEqual(durableHashes(w.root), snapshot);
  } finally {
    release?.();
    await observed;
  }
  const result = await observed;
  if ('error' in result) throw result.error;
  assert.equal(result.value.boundedExcerpt, 'print(1)\n');
  assert.equal((await revision(w)).pending, null);
});

ingressTest('T032B ingress: allocation, view admission and command execution are each one selected-store operation', async w => {
  const r0 = (await revision(w)).revision;
  await create(w);
  assert.equal((await revision(w)).revision, r0 + 2);
  assert.equal(w.docker.calls.filter(a => a[1] === 'create' && a.includes('--label=uc03.role=anchor')).length, 1);

  const from = w.docker.calls.length;
  const view = await w.manager.admitCommandView({ workspaceId: BOUND.workspaceId });
  assert.equal((await revision(w)).revision, r0 + 4);
  assert.equal(operationsOf(w, from).size, 1, 'snapshot and materialization share one operation');
  assert.ok(w.docker.volumes.has(view.viewId));

  const executor = w.manager.createCommandExecutor(PROFILE);
  const started: string[] = [];
  const result = await executor.execute({ workspaceId: BOUND.workspaceId, executable: 'pytest', argv: ['-q'], limits: LIMITS, onExecutionStarted: name => started.push(name) });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, 'passed\n');
  assert.equal((await revision(w)).revision, r0 + 6);
  assert.equal((await revision(w)).pending, null);
  assert.match(started[0] ?? '', /^uc03t-execution-/u);
  const execCreate = w.docker.calls.find(a => a[1] === 'create' && a.includes('--label=uc03.role=execution')) ?? [];
  assert.ok(execCreate.includes(`--mount=type=volume,source=${view.viewId},target=/workspace/repo,readonly`));
  assert.ok(!w.docker.calls.some(a => a[0] === 'run' || a[0] === 'kill'));
});

ingressTest('T032B ingress: metadata setters, leases and invalidation require the exact open operation; stale ones mutate nothing', async w => {
  await create(w);
  assert.throws(() => w.manager.setCanonicalRevision(BOUND.workspaceId, `sha256:${'2'.repeat(64)}`), /WORKSPACE_AUTHORITY_REQUIRED/u);
  assert.throws(() => w.manager.setFencingGeneration(BOUND.workspaceId, 2), /WORKSPACE_AUTHORITY_REQUIRED/u);
  assert.throws(() => w.manager.invalidateViews(BOUND.workspaceId), /WORKSPACE_AUTHORITY_REQUIRED/u);
  await assert.rejects(w.manager.acquireWriteLease(BOUND.workspaceId), /WORKSPACE_AUTHORITY_REQUIRED/u);
  let stale: WorkspaceEffectScope | undefined;
  await w.manager.within(BOUND.workspaceId, 'patch', undefined, async op => {
    stale = op;
    w.manager.setCanonicalRevision(BOUND.workspaceId, `sha256:${'3'.repeat(64)}`, op);
    w.manager.setFencingGeneration(BOUND.workspaceId, 2, op);
    const lease = await w.manager.acquireWriteLease(BOUND.workspaceId, undefined, op);
    await lease.release();
  });
  await w.manager.within(BOUND.workspaceId, 'metadata-check', undefined, async () => {
    assert.equal(w.manager.getCanonicalRevision(BOUND.workspaceId), `sha256:${'3'.repeat(64)}`);
  });
  assert.throws(() => w.manager.setCanonicalRevision(BOUND.workspaceId, `sha256:${'4'.repeat(64)}`, stale), /STALE_WORKSPACE_OPERATION/u);
  assert.throws(() => w.manager.setFencingGeneration(BOUND.workspaceId, 3, stale), /STALE_WORKSPACE_OPERATION/u);
  await w.manager.within(BOUND.workspaceId, 'metadata-check', undefined, async () => {
    assert.equal(w.manager.getCanonicalRevision(BOUND.workspaceId), `sha256:${'3'.repeat(64)}`);
  });
  await w.manager.within(BOUND.workspaceId, 'metadata-check', undefined, async () => assert.equal(w.manager.getFencingGeneration(BOUND.workspaceId), 2));
});

ingressTest('T032B ingress: an already released lease cannot clear a successor in the same operation', async w => {
  await create(w);
  await w.manager.within(BOUND.workspaceId, 'patch', undefined, async op => {
    const a = await w.manager.acquireWriteLease(BOUND.workspaceId, undefined, op);
    await a.release();
    const b = await w.manager.acquireWriteLease(BOUND.workspaceId, undefined, op);
    await a.release();
    assert.equal(w.manager.hasActiveWriterLease(BOUND.workspaceId), true);
    await b.release();
  });
  await w.manager.observeApprovalActivity(BOUND.workspaceId, facts => {
    assert.ok(facts);
    assert.equal(facts.writer, false);
  });
});

ingressTest('T032B ingress: mirror and measurement run through the lifecycle with the endpoint-pinned inspect closure', async w => {
  await create(w);
  const from = w.docker.calls.length;
  await w.manager.within(BOUND.workspaceId, 'mirror', undefined, async op => {
    const revisionDigest = await w.controller.mirrorRepository(REPO, { 'app.py': Buffer.from(FILES['app.py'] as string) }, op);
    assert.match(revisionDigest, /^sha256:[a-f0-9]{64}$/u);
    const measured = await w.controller.measureRepositoryVolume(REPO, op);
    assert.deepEqual(
      measured.entries.map(e => e.path),
      ['app.py'],
    );
  });
  const calls = w.docker.calls.slice(from);
  assert.equal(calls.filter(a => a[1] === 'create').length, 2);
  assert.equal(operationsOf(w, from).size, 1);
  assert.ok(calls.some(a => a[0] === 'volume' && a[1] === 'inspect' && a[2] === REPO));
  assert.ok(w.docker.hosts.every(h => h === `--host=${ENDPOINT}`));
  await w.lifecycle.withOperation('measure', async op => {
    await assert.rejects(w.controller.measureRepositoryVolume('foreign-volume', op), /VOLUME_MEASUREMENT_INSPECT_REFUSED|FOREIGN_VOLUME/u);
  });
});

for (const [label, reply] of [
  ['timeout', null],
  ['cancellation', { exitCode: null, cancelled: true }],
] as const) {
  ingressTest(`T032B ingress: ${label} removes the exact container but keeps unknown effects pending`, async w => {
    await create(w);
    await w.manager.admitCommandView({ workspaceId: BOUND.workspaceId });
    const executor = w.manager.createCommandExecutor(PROFILE);
    const from = w.docker.calls.length;
    w.docker.setOverride(args => (args[1] === 'start' && args.length === 4 ? reply : undefined));
    // The executor preserves its callback error; A closure still retains the unknown launch.
    const expected = label === 'timeout' ? /^Error: WORKSPACE_LIFECYCLE_HELD$/u : /^Error: COMMAND_CANCELLED: execution container removed on cancellation$/u;
    await assert.rejects(executor.execute({ workspaceId: BOUND.workspaceId, executable: 'pytest', argv: ['-q'], limits: LIMITS }), expected);
    const launched = w.docker.calls.slice(from).find(args => args[1] === 'start');
    assert.ok(launched);
    assert.match(launched.at(-1) ?? '', /^[a-f0-9]{64}$/u);
    assert.ok(w.docker.calls.slice(from).some(args => args[1] === 'rm' && args.at(-1) === launched.at(-1)));
    const effects = w.docker.effects();
    await assert.rejects(w.manager.admitCommandView({ workspaceId: BOUND.workspaceId }), /^Error: WORKSPACE_LIFECYCLE_HELD: unresolved-effects$/u);
    assert.equal(w.docker.effects(), effects);
    assert.equal([...w.docker.containers.values()].filter(c => c.labels['uc03.role'] === 'execution').length, 0);
    assert.notEqual((await revision(w)).pending, null);
  });
}

ingressTest('T032B ingress: anchored release refuses before any effect or map change', async w => {
  await create(w);
  await w.manager.within(BOUND.workspaceId, 'retention-check', undefined, async () => {
    const effects = w.docker.effects();
    const hashes = durableHashes(w.root);
    const workspace = w.manager.getWorkspace(BOUND.workspaceId);
    const disposition = await w.manager.disposeWorkspace(BOUND.taskId, BOUND.workspaceId);
    assert.deepEqual(disposition, { disposition: 'retained', reason: 'anchored-originals', taskId: BOUND.taskId, workspaceId: BOUND.workspaceId });
    assert.deepEqual(w.manager.getWorkspace(BOUND.workspaceId), workspace);
    await assert.rejects(w.manager.disposeWorkspace('foreign-task', BOUND.workspaceId), /WORKSPACE_TASK_MISMATCH/u);
    await assert.rejects(w.manager.releaseWorkspace(BOUND.taskId, BOUND.workspaceId), /WORKSPACE_RELEASE_ANCHORED/u);
    assert.equal(w.docker.effects(), effects);
    assert.deepEqual(durableHashes(w.root), hashes);
    assert.ok(w.manager.getWorkspace(BOUND.workspaceId));
  });
});

ingressTest('T032B ingress: resuming an unjournalled legacy workspace refuses and publishes nothing', async w => {
  w.docker.volumes.add(REPO).add(SCRATCH);
  const workspace = { taskId: BOUND.taskId, workspaceId: BOUND.workspaceId, containerImageDigest: PROFILE.imageDigest, repoVolumeId: REPO, scratchVolumeId: SCRATCH, expectedRepoState: REVISION };
  await assert.rejects(w.manager.resumeWorkspace({ workspace, profile: PROFILE }), /LEGACY_UNJOURNALLED_WORKSPACE/u);
  assert.equal(w.docker.effects(), 0);
  await w.manager.observeApprovalActivity(BOUND.workspaceId, facts => assert.equal(facts, null));
});

ingressTest('T032B ingress: structural real controllers and alternate executor ports refuse; an uninstalled manager publishes nothing', async w => {
  const structural = { provenance: 'real', createVolume: async () => undefined, hasVolume: async () => true, removeVolume: async () => undefined } as LifecyclePort;
  assert.throws(() => new DockerWorkspaceManager({ controller: structural }), /STRUCTURAL_REAL_CONTROLLER_REFUSED/u);
  const mock = {
    provenance: 'mock',
    createVolume: async () => undefined,
    hasVolume: async () => true,
    removeVolume: async () => undefined,
    executeContainer: async () => ({ exitCode: 0, stdout: '', stderr: '', durationMs: 0, timedOut: false }),
  } as LifecyclePort;
  assert.throws(() => new StructuredCommandExecutor({ manager: w.manager, controller: mock, profile: PROFILE }), /ALTERNATE_REAL_PORT_REFUSED/u);
  assert.throws(() => new StructuredCommandExecutor({ manager: new DockerWorkspaceManager({ controller: mock }), controller: w.controller, profile: PROFILE }), /ALTERNATE_REAL_PORT_REFUSED/u);

  const bare = new DockerLifecycleController({ profile: PROFILE, platform: 'linux/amd64', spawn: w.docker.spawn, resolveWorkspace: () => undefined });
  const unarmed = new DockerWorkspaceManager({ controller: bare });
  await assert.rejects(unarmed.createWorkspace({ taskId: BOUND.taskId, workspaceId: BOUND.workspaceId, initialRevisionDigest: REVISION, profile: PROFILE }), /WORKSPACE_AUTHORITY_REQUIRED/u);
  assert.throws(() => unarmed.getWorkspace(BOUND.workspaceId), /WORKSPACE_AUTHORITY_REQUIRED/u);
  await unarmed.observeApprovalActivity(BOUND.workspaceId, facts => assert.equal(facts, null));
  assert.equal(w.docker.calls.length, 1, 'only the lifecycle construction daemon check ran');
});

test('T032B compatibility: controlled mock managers keep their existing allocation, lease and execution behaviour', async () => {
  const calls: string[] = [];
  const mock: LifecyclePort = {
    provenance: 'mock',
    createVolume: async (id, op) => void calls.push(`create:${id}:${String(op)}`),
    hasVolume: async () => true,
    removeVolume: async id => void calls.push(`rm:${id}`),
  };
  const manager = new DockerWorkspaceManager({ controller: mock });
  const ws = await manager.createWorkspace({ taskId: 'task-mock', workspaceId: 'ws-mock', initialRevisionDigest: REVISION, profile: PROFILE });
  assert.deepEqual(calls, [`create:${ws.repoVolumeId}:undefined`, `create:${ws.scratchVolumeId}:undefined`]);
  manager.setCanonicalRevision('ws-mock', `sha256:${'5'.repeat(64)}`);
  manager.setFencingGeneration('ws-mock', 3);
  const lease = await manager.acquireWriteLease('ws-mock');
  await lease.release();
  await manager.releaseWorkspace('task-mock', 'ws-mock');
  assert.ok(calls.includes(`rm:${ws.repoVolumeId}`));
});

ingressTest('C02 an abandoned lease keeps its actual-store operation pending; stale scope refuses and only original release settles it', async w => {
  await create(w);
  let lease: Awaited<ReturnType<DockerWorkspaceManager['acquireWriteLease']>> | undefined;
  let stale: WorkspaceEffectScope | undefined;
  await assert.rejects(
    w.manager.within(BOUND.workspaceId, 'repository-patch', undefined, async scope => {
      stale = scope;
      lease = await w.manager.acquireWriteLease(BOUND.workspaceId, undefined, scope);
    }),
    /WORKSPACE_EFFECT_UNRESOLVED/u,
  );
  assert.ok((await revision(w)).pending);
  const before = durableHashes(w.root);
  assert.ok(lease);
  const retained = lease;
  assert.throws(() => w.manager.setCanonicalRevision(BOUND.workspaceId, REVISION, stale), /STALE_WORKSPACE_OPERATION/u);
  await w.manager.observeApprovalActivity(BOUND.workspaceId, facts => assert.equal(facts, null));
  assert.deepEqual(durableHashes(w.root), before);
  await retained.release();
  assert.equal((await revision(w)).pending, null);
  const settled = durableHashes(w.root);
  await retained.release();
  assert.deepEqual(durableHashes(w.root), settled);
  await w.manager.observeApprovalActivity(BOUND.workspaceId, facts => {
    assert.ok(facts);
    assert.equal(facts.writer, false);
  });
});

ingressTest('C02 fresh real repository facades and direct readers without selected authority read nothing', async w => {
  const root = join(w.root, 'unarmed-source');
  mkdirSync(root);
  writeFileSync(join(root, 'app.py'), 'print(1)\n');
  const fsPort = new WorkspaceFilesystemPort({ root });
  let reads = 0;
  fsPort.readTextFile = async () => {
    reads++;
    throw new Error('unarmed read');
  };
  const { createGuardedReadCapability } = await import('../../../src/foundation/guarded-read-capability.ts');
  const guardCapability = createGuardedReadCapability({
    provenance: 'real',
    capabilityId: 'fresh-real-read',
    workspaceId: BOUND.workspaceId,
    taskId: BOUND.taskId,
    repositoryId: 'repository-fresh-real',
    expectedRevisionDigest: REVISION,
    policyDigest: REVISION,
    bounds: { maxPathLength: 256, maxQueryLength: 256 },
    owner: {
      observeReadControl: () => {
        throw new Error('unarmed guard observation');
      },
      fenceReadControl: () => {
        throw new Error('unarmed guard fence');
      },
    },
  });
  const options = { fsPort, guardCapability, limits: { maxExcerptBytes: 1024, maxResultCount: 10 } };
  const before = durableHashes(w.root);
  await assert.rejects(new ControlledRepositoryTools(options).readFile('app.py'), /WORKSPACE_AUTHORITY_REQUIRED/u);
  await assert.rejects(new ControlledRepositoryReader(options).readFile('app.py'), /WORKSPACE_AUTHORITY_REQUIRED/u);
  await assert.rejects(new ControlledRepositoryTools({ ...options, provenance: 'mock' }).readFile('app.py'), /WORKSPACE_AUTHORITY_REQUIRED/u);
  await assert.rejects(new RepositoryPatchReceiver(options).recoverPatchOutcome('missing-attempt'), /WORKSPACE_AUTHORITY_REQUIRED/u);
  await assert.rejects(new RepositoryCommandReceiver(options).recoverCommandOutcome('missing-attempt'), /WORKSPACE_AUTHORITY_REQUIRED/u);
  assert.equal(reads, 0);
  assert.deepEqual(durableHashes(w.root), before);
});

// G3 integrated checks: intentionally deferred locally while selected-store G2 source is mutable.
ingressTest('G3 live observation lends metadata synchronously without another A begin or effect scope', async w => {
  await create(w);
  let opened: (() => void) | undefined;
  const ready = new Promise<void>(resolve => {
    opened = resolve;
  });
  let release: (() => void) | undefined;
  const waiting = new Promise<void>(resolve => {
    release = resolve;
  });
  let liveScope: WorkspaceEffectScope | undefined;
  const operation = w.manager.within(BOUND.workspaceId, 'g3-live', undefined, async scope => {
    liveScope = scope;
    const lease = await w.manager.acquireReadLease(BOUND.workspaceId, undefined, scope);
    opened?.();
    await waiting;
    await lease.release();
  });
  await ready;
  const before = await revision(w);
  try {
    const calls = w.docker.calls.length;
    await w.manager.observeApprovalActivity(BOUND.workspaceId, facts => {
      assert.ok(facts?.reader);
      const currentScope = liveScope;
      assert.ok(currentScope);
      assert.throws(() => w.controller.assertScope(BOUND.workspaceId, { ...currentScope }), /WORKSPACE_AUTHORITY_REQUIRED/u);
      assert.throws(() => w.controller.assertScope('foreign', currentScope), /FOREIGN_WORKSPACE_OPERATION/u);
      assert.equal(facts.workspace.taskId, BOUND.taskId);
      assert.throws(() => w.manager.getWorkspace(BOUND.workspaceId), /WORKSPACE_AUTHORITY_REQUIRED/u);
      assert.throws(() => w.manager.setCanonicalRevision(BOUND.workspaceId, REVISION), /WORKSPACE_AUTHORITY_REQUIRED/u);
      Object.assign(facts.workspace, { taskId: 'detached' });
    });
    assert.deepEqual(await revision(w), before);
    assert.equal(w.docker.calls.length, calls);
  } finally {
    release?.();
  }
  await operation;
  assert.throws(() => w.controller.assertScope(BOUND.workspaceId, liveScope), /STALE_WORKSPACE_OPERATION/u);
  const idle = await revision(w);
  await w.manager.observeApprovalActivity(BOUND.workspaceId, facts => {
    assert.ok(facts);
    assert.equal(facts.workspace.taskId, BOUND.taskId);
    assert.equal(facts.reader, false);
  });
  const after = await revision(w);
  assert.equal(after.revision, idle.revision + 2);
  assert.equal(after.pending, null);
  w.lifecycle.hold('g3-unknown');
  await w.manager.observeApprovalActivity(BOUND.workspaceId, facts => assert.equal(facts, null));
  assert.deepEqual(await revision(w), after);
});
