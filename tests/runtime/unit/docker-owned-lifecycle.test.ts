/**
 * T032B lifecycle over the actual selected store and public A supplement, against a controlled
 * structured Docker substrate. These checks prove routing, journal ordering and conservative refusal only;
 * they make no real daemon, namespace-exclusion or volume-continuity claim.
 */
import assert from 'node:assert/strict';
import { basename } from 'node:path';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { DockerLifecycleController, type StructuredSpawn, type StructuredSpawnOptions, type StructuredSpawnResult } from '../../../src/foundation/docker-controller.ts';
import { runArguments } from '../../../src/foundation/docker-controller-argv.ts';
import { createDockerOwnedLifecycle, isDockerOwnedLifecycle, type DockerOwnedLifecycle } from '../../../src/foundation/docker-owned-lifecycle.ts';
import { structuredSpawn } from '../../../src/foundation/docker-spawn.ts';
import { createControlledDockerHost, issueIsolatedDockerHost, validateWorkspaceLifecycleHostConfig, type TrustedDockerHost } from '../../../src/foundation/docker-workspace-host.ts';
import type { DockerProfile, WorkspaceEffectScope } from '../../../src/foundation/docker-workspace-types.ts';
import { replayDockerLifecycleTerminal } from '../../../src/foundation/docker-workspace-activity.ts';
import { FileStateRecordStorage } from '../../../src/persistence/adapters/state-port-v02-file-store.ts';
import { StatePortStore } from '../../../src/persistence/adapters/state-port-v02-storage.ts';
import { checksum } from '../../../src/persistence/adapters/workspace-authority-records.ts';
import {
  beginWorkspaceOperation,
  freezeWorkspaceAuthority,
  initializeWorkspaceAuthority,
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
const OPTS: StructuredSpawnOptions = { timeoutMs: 5_000, maxOutputBytes: 4_096 };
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
}

/** Controlled Docker substrate: structured state plus per-call overrides. Every call must carry the endpoint pin. */
function fakeDocker() {
  const volumes = new Set<string>();
  const containers = new Map<string, Container>();
  const calls: string[][] = [];
  const hosts: string[] = [];
  type Program = (container: Container, stdin: string | undefined) => Partial<StructuredSpawnResult> & { exit?: number };
  const state: { daemon: string; program: Program } = { daemon: DAEMON, program: () => ({ stdout: 'ran\n', exit: 0 }) };
  let override: ((args: readonly string[], options: StructuredSpawnOptions) => Reply | undefined | Promise<Reply | undefined>) | undefined;
  const done = (r: Partial<StructuredSpawnResult>): StructuredSpawnResult => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false, ...r });
  const spawn: StructuredSpawn = async (command, all, options) => {
    assert.equal(command, 'docker');
    const split = all.findIndex(arg => !arg.startsWith('--'));
    const args = all.slice(split);
    hosts.push(all.slice(0, split).join(' '));
    calls.push(args);
    const forced = await override?.(args, options);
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
      containers.set(id, { id, name, labels, mounts, status: 'created', startedAt: '0001-01-01T00:00:00Z', exit: -1, autoRemove: flags.includes('--rm') });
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
interface World {
  root: string;
  store: DurableStore;
  recipient: WorkspaceRecipientHandle;
  docker: Fake;
  host: TrustedDockerHost;
  lifecycle: DockerOwnedLifecycle;
  controller: DockerLifecycleController;
}

async function lifecycleOf(store: DurableStore, recipient: WorkspaceRecipientHandle, host: TrustedDockerHost): Promise<DockerOwnedLifecycle> {
  const made = await createDockerOwnedLifecycle({ store, binding: BOUND, recipient, host, profile: PROFILE });
  assert.ok(isDockerOwnedLifecycle(made), JSON.stringify(made));
  return made;
}

async function world(): Promise<World> {
  const root = await seedFixture();
  const store = openStore(root);
  const init = await initializeWorkspaceAuthority(store, BOUND);
  assert.equal(init.status, 'committed');
  const recipient = (init as { handle: WorkspaceRecipientHandle }).handle;
  const docker = fakeDocker();
  const host = createControlledDockerHost({ endpoint: ENDPOINT, daemonIdentity: DAEMON, namespace: 'uc03t', spawn: docker.spawn });
  const lifecycle = await lifecycleOf(store, recipient, host);
  const controller = new DockerLifecycleController({
    profile: PROFILE,
    platform: 'linux/amd64',
    spawn: docker.spawn,
    resolveWorkspace: () => ({ repoVolumeId: REPO, canonicalRevisionDigest: `sha256:${'1'.repeat(64)}` }),
  });
  controller.installWorkspaceLifecycle(lifecycle);
  return { root, store, recipient, docker, host, lifecycle, controller };
}

function lifecycleTest(name: string, body: (w: World) => Promise<void>): void {
  test(name, { timeout: 15000 }, async () => {
    const w = await world();
    try {
      await body(w);
    } finally {
      removeFixture(w.root);
    }
  });
}

async function authority(w: World) {
  const view = await readWorkspaceAuthority(w.store, BOUND);
  assert.equal(view.status, 'observed');
  return (view as { view: { pending: unknown; revision: number; mode: string } }).view;
}

function journal(w: World): { content: { containers: Record<string, { state: string; id: string | null; kind: string }>; volumes: Record<string, { state: string }>; anchor: string | null } } {
  return JSON.parse(readFileSync(new StatePortStore(w.store, BOUND.taskId).statePath(BOUND.taskId, 'docker-lifecycle.json'), 'utf8'));
}

/** Allocates both original volumes and the anchor through the controller in one operation. */
async function allocate(w: World): Promise<void> {
  await w.lifecycle.withOperation('workspace-create', async op => {
    await w.controller.createVolume(REPO, op);
    await w.controller.createVolume(SCRATCH, op);
    await w.controller.createAnchor(BOUND.workspaceId, op);
  });
}

const helper = (mounts = [{ source: REPO, target: '/workspace/repo', readOnly: true }], stdin = false) => ({
  user: '1000:1000',
  memoryBytes: 1024 * 1024 * 64,
  cpus: 1,
  pids: 16,
  mounts,
  tail: ['python3', '-c', 'pass'],
  ...(stdin ? { stdin: true } : {}),
});

// ---------------------------------------------------------------- B01 authority

lifecycleTest('T032B authority: an uninstalled real controller refuses every workspace effect before spawn', async w => {
  const bare = new DockerLifecycleController({ profile: PROFILE, platform: 'linux/amd64', spawn: w.docker.spawn, resolveWorkspace: () => undefined });
  const before = w.docker.calls.length;
  const hashes = durableHashes(w.root);
  await assert.rejects(bare.createVolume(REPO), /WORKSPACE_AUTHORITY_REQUIRED/u);
  await assert.rejects(bare.hasVolume(REPO), /WORKSPACE_AUTHORITY_REQUIRED/u);
  await assert.rejects(bare.removeVolume('view-ws-authority-0'), /WORKSPACE_AUTHORITY_REQUIRED/u);
  await assert.rejects(bare.mirrorRepository(REPO, {}), /WORKSPACE_AUTHORITY_REQUIRED/u);
  await assert.rejects(bare.measureRepositoryVolume(REPO), /WORKSPACE_AUTHORITY_REQUIRED/u);
  await assert.rejects(bare.getCanonicalSnapshot(BOUND.workspaceId), /WORKSPACE_AUTHORITY_REQUIRED/u);
  await assert.rejects(
    bare.operate(BOUND.workspaceId, 'command', undefined, async () => 'never'),
    /WORKSPACE_AUTHORITY_REQUIRED/u,
  );
  await bare.cleanup();
  assert.equal(w.docker.calls.length, before);
  assert.deepEqual(durableHashes(w.root), hashes);
});

lifecycleTest('T032B authority: copied, serialized, stale and foreign scopes refuse with zero effects; the valid scope launches once', async w => {
  await allocate(w);
  let stale: WorkspaceEffectScope | undefined;
  const effects = w.docker.effects();
  await w.lifecycle.withOperation('command', async op => {
    stale = op;
    const copies = [{ ...op }, JSON.parse(JSON.stringify(op)) as WorkspaceEffectScope, Object.freeze({ kind: 'workspace-effect-scope' as const, operationId: op.operationId })];
    for (const copy of copies) await assert.rejects(async () => w.lifecycle.run(copy, 'helper', helper(), OPTS), /WORKSPACE_AUTHORITY_REQUIRED/u);
    assert.equal(w.docker.effects(), effects);
    const result = await w.lifecycle.run(op, 'helper', helper(), OPTS);
    assert.equal(result.exitCode, 0);
  });
  assert.equal(w.docker.calls.filter(a => a[1] === 'start').length, 1);
  const after = w.docker.effects();
  await assert.rejects(async () => w.lifecycle.run(stale as WorkspaceEffectScope, 'helper', helper(), OPTS), /STALE_WORKSPACE_OPERATION/u);
  await assert.rejects(w.controller.createVolume('view-ws-authority-x', stale), /STALE_WORKSPACE_OPERATION/u);
  assert.equal(w.docker.effects(), after);
});

lifecycleTest('T032B authority: a scope of another selected store governs nothing here', async w => {
  const other = await world();
  try {
    await other.lifecycle.withOperation('command', async foreign => {
      await assert.rejects(w.controller.createVolume(REPO, foreign), /FOREIGN_WORKSPACE_OPERATION/u);
      await assert.rejects(async () => w.lifecycle.createVolume(foreign, REPO), /FOREIGN_WORKSPACE_OPERATION/u);
    });
  } finally {
    removeFixture(other.root);
  }
  assert.equal(w.docker.effects(), 0);
});

lifecycleTest('T032B authority: one committed A operation per lifecycle interval; terminal recorded and head cleared', async w => {
  const start = await authority(w);
  let pendingDuring: unknown;
  await w.lifecycle.withOperation('workspace-create', async op => {
    pendingDuring = (await authority(w)).pending;
    await w.controller.createVolume(REPO, op);
    await w.controller.createVolume(SCRATCH, op);
    await w.controller.createAnchor(BOUND.workspaceId, op);
  });
  const end = await authority(w);
  assert.equal((pendingDuring as { kind: string }).kind, 'workspace-create');
  assert.equal(end.pending, null);
  assert.equal(end.revision, start.revision + 2);
  await assert.rejects(
    w.lifecycle.withOperation('nested', async () => w.lifecycle.withOperation('inner', async () => undefined)),
    /WORKSPACE_OPERATION_PENDING/u,
  );
});

lifecycleTest('T032B authority: freeze before begin spawns no effect', async w => {
  assert.equal((await freezeWorkspaceAuthority(w.store, BOUND)).status, 'committed');
  await assert.rejects(
    w.lifecycle.withOperation('command', async () => 'never'),
    /WORKSPACE_AUTHORITY_REFUSED: frozen/u,
  );
  assert.equal(w.docker.effects(), 0);
});

lifecycleTest('T032B authority: freeze after begin holds the successor until the begun interval ends', async w => {
  await allocate(w);
  await w.lifecycle.withOperation('command', async op => {
    assert.equal((await freezeWorkspaceAuthority(w.store, BOUND)).status, 'committed');
    assert.notEqual((await authority(w)).pending, null);
    const result = await w.lifecycle.run(op, 'helper', helper(), OPTS);
    assert.equal(result.exitCode, 0);
  });
  const view = await authority(w);
  assert.equal(view.pending, null);
  assert.equal(view.mode, 'freezing');
  await assert.rejects(
    w.lifecycle.withOperation('command', async () => 'never'),
    /frozen/u,
  );
});

lifecycleTest('T032B authority: unauthentic host, daemon drift, foreign recipient and alternate ports refuse construction', async w => {
  const base = { store: w.store, binding: BOUND, recipient: w.recipient, profile: PROFILE };
  assert.deepEqual(await createDockerOwnedLifecycle({ ...base, host: { tier: 'controlled' } }), { status: 'refused', reason: 'unauthentic-host' });
  const elsewhere = createControlledDockerHost({ endpoint: 'unix:///run/other.sock', daemonIdentity: DAEMON, namespace: 'uc03t', spawn: w.docker.spawn });
  assert.deepEqual(await createDockerOwnedLifecycle({ ...base, host: elsewhere }), { status: 'refused', reason: 'daemon-binding-mismatch' });
  assert.deepEqual(await createDockerOwnedLifecycle({ ...base, host: w.host, recipient: { ...w.recipient, taskId: 'other-task' } }), { status: 'refused', reason: 'foreign-recipient' });
  w.docker.state.daemon = 'replaced-daemon-0002';
  assert.deepEqual(await createDockerOwnedLifecycle({ ...base, host: w.host }), { status: 'refused', reason: 'daemon-identity-unverified' });
  const effects = w.docker.effects();
  await assert.rejects(
    w.lifecycle.withOperation('command', async () => 'never'),
    /daemon-identity-unverified/u,
  );
  assert.equal(w.docker.effects(), effects);
  assert.throws(() => createControlledDockerHost({ endpoint: ENDPOINT, daemonIdentity: DAEMON, namespace: 'uc03t', spawn: structuredSpawn }), /CONTROLLED_HOST_REQUIRES_CONTROLLED_SPAWN/u);
  assert.throws(() => w.controller.installWorkspaceLifecycle({ ...w.lifecycle } as DockerOwnedLifecycle), /UNAUTHENTIC_LIFECYCLE/u);
  assert.throws(() => w.controller.installWorkspaceLifecycle(w.lifecycle), /LIFECYCLE_ALREADY_INSTALLED/u);
});

// ---------------------------------------------------------------- B02 launch

lifecycleTest('T032B launch: intent precedes create, the validated full ID is durable before start, and start/wait/remove address only that ID', async w => {
  await allocate(w);
  const observed: string[] = [];
  w.docker.setOverride(args => {
    if (args[0] !== 'container' || !['create', 'start'].includes(String(args[1]))) return undefined;
    const entry = Object.values(journal(w).content.containers).find(c => c.kind === 'helper');
    observed.push(`${args[1]}:${entry?.state}:${entry?.id === null ? 'no-id' : entry?.id === args.at(-1) ? 'same-id' : 'other'}`);
    return undefined;
  });
  const from = w.docker.calls.length;
  await w.lifecycle.withOperation('command', async op => {
    const result = await w.lifecycle.run(op, 'helper', helper(), OPTS);
    assert.equal(result.stdout, 'ran\n');
  });
  assert.deepEqual(observed, ['create:create-intent:no-id', 'start:start-intent:same-id']);
  const launch = w.docker.calls.slice(from).filter(a => a[0] === 'container');
  assert.deepEqual(
    launch.map(a => a[1]),
    ['inspect', 'create', 'inspect', 'start', 'wait', 'rm', 'inspect'],
  );
  const id = String(launch[3]?.at(-1));
  assert.match(id, /^[a-f0-9]{64}$/u);
  for (const call of launch.slice(3)) assert.equal(call.at(-1), id);
  const create = launch[1] ?? [];
  assert.ok(create.includes('--restart=no') && !create.includes('--rm') && !create.includes('run'));
  assert.deepEqual(launch[5], ['container', 'rm', '--force', id]);
  assert.ok(w.docker.hosts.every(h => h === `--host=${ENDPOINT}`));
  assert.ok(!w.docker.calls.some(a => a[0] === 'run' || a[0] === 'kill' || (a[0] === 'rm' && a[1] === '-f')));
});

for (const [label, reply] of [
  ['a short ID', { stdout: 'abc123\n' }],
  ['a truncated reply', { stdout: `${'a'.repeat(64)}\n`, truncated: true }],
  ['a lost reply', null],
] as const) {
  lifecycleTest(`T032B launch: ${label} to create starts nothing and holds the operation`, async w => {
    await allocate(w);
    w.docker.setOverride(args => (args[1] === 'create' ? reply : undefined));
    await assert.rejects(
      w.lifecycle.withOperation('command', op => w.lifecycle.run(op, 'helper', helper(), OPTS)),
      /WORKSPACE_EFFECT_UNRESOLVED/u,
    );
    assert.equal(w.docker.calls.filter(a => a[1] === 'start').length, 0);
    assert.notEqual((await authority(w)).pending, null);
  });
}

lifecycleTest('T032B launch: an inspect mismatch rejects and removes the exact container without starting it', async w => {
  await allocate(w);
  w.docker.setOverride(args => {
    if (args[1] === 'inspect' && args[0] === 'container') for (const ctr of w.docker.containers.values()) if (ctr.labels['uc03.role'] === 'helper') ctr.autoRemove = true;
    return undefined;
  });
  await assert.rejects(
    w.lifecycle.withOperation('command', op => w.lifecycle.run(op, 'helper', helper(), OPTS)),
    /LAUNCH_INSPECT_REJECTED/u,
  );
  assert.equal(w.docker.calls.filter(a => a[1] === 'start').length, 0);
  assert.equal([...w.docker.containers.values()].filter(c => c.labels['uc03.role'] === 'helper').length, 0);
  assert.equal((await authority(w)).pending, null);
});

lifecycleTest('T032B launch: a failed durable ID write starts nothing and keeps the operation pending', async w => {
  await allocate(w);
  const write = FileStateRecordStorage.prototype.writeJson;
  FileStateRecordStorage.prototype.writeJson = async function (path, value) {
    const containers = (value as { content?: { containers?: Record<string, { state: string; kind: string }> } }).content?.containers ?? {};
    if (Object.values(containers).some(c => c.kind === 'helper' && c.state === 'created')) throw new Error('disk lost');
    return write.call(this, path, value);
  };
  try {
    await assert.rejects(
      w.lifecycle.withOperation('command', op => w.lifecycle.run(op, 'helper', helper(), OPTS)),
      /WORKSPACE_EFFECT_UNRESOLVED/u,
    );
  } finally {
    FileStateRecordStorage.prototype.writeJson = write;
  }
  assert.equal(w.docker.calls.filter(a => a[1] === 'start').length, 0);
  assert.notEqual((await authority(w)).pending, null);
});

lifecycleTest('T032B launch: helpers keep bounded stdin, attached output and the independently waited exit status', async w => {
  await allocate(w);
  let seen: string | undefined;
  w.docker.state.program = (_c, stdin) => ((seen = stdin), { stdout: 'out', stderr: 'err', exit: 3 });
  w.docker.setOverride(args => (args[1] === 'start' ? undefined : args[1] === 'wait' ? { stdout: '7\n' } : undefined));
  const result = await w.lifecycle.withOperation('command', op =>
    w.lifecycle.run(op, 'helper', helper([{ source: SCRATCH, target: '/workspace/scratch', readOnly: false }], true), { ...OPTS, stdin: '{"x":1}' }),
  );
  assert.equal(seen, '{"x":1}');
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [7, 'out', 'err']);
  const start = w.docker.calls.find(a => a[1] === 'start') ?? [];
  assert.deepEqual(start.slice(0, 4), ['container', 'start', '--attach', '--interactive']);
  const create = w.docker.calls.find(a => a[1] === 'create' && a.includes('--label=uc03.role=helper')) ?? [];
  assert.ok(create.includes('-i'));
});

// ---------------------------------------------------------------- B03 unknown

lifecycleTest('T032B unknown: a lost create reply stays pending with no retry, and empty inventory never settles it', async w => {
  await allocate(w);
  w.docker.setOverride(args => (args[1] === 'create' ? null : undefined));
  await assert.rejects(
    w.lifecycle.withOperation('command', op => w.lifecycle.run(op, 'helper', helper(), OPTS)),
    /WORKSPACE_EFFECT_UNRESOLVED/u,
  );
  w.docker.setOverride(undefined);
  assert.equal(w.docker.calls.filter(a => a[1] === 'create' && a.includes('--label=uc03.role=helper')).length, 1);
  assert.equal(w.docker.containers.size, 1);
  assert.equal(Object.values(journal(w).content.containers).find(c => c.kind === 'helper')?.state, 'create-intent');
  assert.notEqual((await authority(w)).pending, null);
  const effects = w.docker.effects();
  await assert.rejects(
    w.lifecycle.withOperation('command', async () => 'never'),
    /WORKSPACE_LIFECYCLE_HELD/u,
  );
  // A fresh process lifecycle over the same store sees the predecessor still pending.
  const successor = await lifecycleOf(w.store, w.recipient, w.host);
  await assert.rejects(
    successor.withOperation('command', async () => 'never'),
    /WORKSPACE_AUTHORITY_REFUSED: pending/u,
  );
  assert.equal(w.docker.effects(), effects);
});

for (const [label, reply] of [
  ['a lost start reply', null],
  ['a thrown client', 'throw'],
  ['a cancellation', { exitCode: null, cancelled: true }],
] as const) {
  lifecycleTest(`T032B unknown: ${label} stays pending after exact-ID removal because its effects remain unknown`, async w => {
    await allocate(w);
    w.docker.setOverride(args => (args[1] === 'start' ? reply : undefined));
    await assert.rejects(
      w.lifecycle.withOperation('command', op => w.lifecycle.run(op, 'helper', helper(), OPTS)),
      /WORKSPACE_EFFECT_UNRESOLVED/u,
    );
    assert.notEqual((await authority(w)).pending, null);
    w.docker.setOverride(undefined);
    assert.equal([...w.docker.containers.values()].filter(c => c.labels['uc03.role'] === 'helper').length, 0);
    assert.equal(w.docker.calls.filter(a => a[1] === 'wait').length, 0);
    assert.equal(w.docker.calls.filter(a => a[1] === 'rm').length, 1);
  });
}

lifecycleTest('T032B unknown: removal errors and malformed absence keep the container and the operation pending', async w => {
  await allocate(w);
  w.docker.setOverride(args => (args[1] === 'rm' ? { exitCode: 1, stderr: 'daemon busy' } : undefined));
  await assert.rejects(
    w.lifecycle.withOperation('command', op => w.lifecycle.run(op, 'helper', helper(), OPTS)),
    /WORKSPACE_EFFECT_UNRESOLVED/u,
  );
  assert.equal(Object.values(journal(w).content.containers).find(c => c.kind === 'helper')?.state, 'remove-intent');
  assert.notEqual((await authority(w)).pending, null);
});

lifecycleTest('T032B unknown: an unavailable absence check after removal is not quiescence', async w => {
  await allocate(w);
  let removed = false;
  w.docker.setOverride(args => {
    if (args[1] === 'rm') removed = true;
    return removed && args[1] === 'inspect' ? { exitCode: 1, stderr: 'Cannot connect to the Docker daemon' } : undefined;
  });
  await assert.rejects(
    w.lifecycle.withOperation('command', op => w.lifecycle.run(op, 'helper', helper(), OPTS)),
    /WORKSPACE_EFFECT_UNRESOLVED/u,
  );
  assert.notEqual((await authority(w)).pending, null);
});

// ---------------------------------------------------------------- B05 anchor

lifecycleTest('T032B anchor: the original-volume anchor is read-only, no-copy, never started and never removed by cleanup', async w => {
  await allocate(w);
  const anchorCreate = w.docker.calls.find(a => a[1] === 'create' && a.includes('--label=uc03.role=anchor')) ?? [];
  assert.ok(anchorCreate.includes(`--mount=type=volume,source=${REPO},target=/workspace/repo,readonly,volume-nocopy`));
  assert.ok(anchorCreate.includes(`--mount=type=volume,source=${SCRATCH},target=/workspace/scratch,readonly,volume-nocopy`));
  const anchor = [...w.docker.containers.values()].find(c => c.labels['uc03.role'] === 'anchor');
  assert.ok(anchor);
  assert.ok(!w.docker.calls.some(a => a.at(-1) === anchor.id && a[1] !== 'inspect'));
  await w.lifecycle.withOperation('cleanup', async op => {
    await w.controller.cleanup(op);
    await assert.rejects(w.controller.removeVolume(REPO, op), /ORIGINAL_VOLUME_ANCHORED/u);
  });
  assert.equal(w.docker.containers.get(anchor.id)?.status, 'created');
  assert.equal(journal(w).content.anchor !== null, true);
});

lifecycleTest('T032B anchor: missing, replaced or started anchors and allocated volumes without one refuse before any effect', async w => {
  await allocate(w);
  const anchor = [...w.docker.containers.values()].find(c => c.labels['uc03.role'] === 'anchor');
  assert.ok(anchor);
  const effects = w.docker.effects();
  anchor.startedAt = '2026-12-09T00:00:00Z';
  await assert.rejects(
    w.lifecycle.withOperation('command', async () => 'never'),
    /ANCHOR_INVALID/u,
  );
  anchor.startedAt = '0001-01-01T00:00:00Z';
  anchor.mounts = anchor.mounts.slice(0, 1);
  await assert.rejects(
    w.lifecycle.withOperation('command', async () => 'never'),
    /ANCHOR_INVALID/u,
  );
  w.docker.containers.delete(anchor.id);
  await assert.rejects(
    w.lifecycle.withOperation('command', async () => 'never'),
    /ANCHOR_INVALID/u,
  );
  assert.equal(w.docker.effects(), effects);
  assert.equal((await authority(w)).pending, null);
});

lifecycleTest('T032B anchor: allocated original volumes without a journalled anchor refuse', async w => {
  await w.lifecycle.withOperation('workspace-create', op => w.controller.createVolume(REPO, op));
  const before = w.docker.effects();
  await assert.rejects(
    w.lifecycle.withOperation('command', async () => 'never'),
    /ANCHOR_MISSING/u,
  );
  assert.equal(w.docker.effects(), before);
});

lifecycleTest('T032B anchor: an unexplained pre-existing original volume refuses allocation', async w => {
  w.docker.volumes.add(REPO);
  await assert.rejects(
    w.lifecycle.withOperation('workspace-create', op => w.controller.createVolume(REPO, op)),
    /UNEXPLAINED_EXISTING_VOLUME/u,
  );
  assert.equal(w.docker.calls.filter(a => a[0] === 'volume' && a[1] === 'create').length, 0);
});

// ---------------------------------------------------------------- B06 host-config

test('T032B host-config: pinned inputs without isolated provisioning never issue a production host, and invalid inputs refuse', async () => {
  const config = { endpoint: ENDPOINT, daemonIdentity: DAEMON, namespace: 'uc03t', selectedStore: '/srv/uc03/state/store', provisioningReference: `sha256:${'a'.repeat(64)}` };
  assert.ok(validateWorkspaceLifecycleHostConfig(config));
  const store = { baseDir: '/srv/uc03/state/store' } as DurableStore;
  assert.deepEqual(await issueIsolatedDockerHost(config, store), { status: 'refused', reason: 'isolated-config-invalid' });
  for (const bad of [{ ...config, exclusive: true }, { ...config, endpoint: 'tcp://docker' }, { ...config, provisioningReference: 'trusted' }, { ...config, selectedStore: 'relative/store' }, null]) {
    assert.equal(validateWorkspaceLifecycleHostConfig(bad), null);
    assert.deepEqual(await issueIsolatedDockerHost(bad, store), { status: 'refused', reason: 'isolated-config-invalid' });
  }
});

lifecycleTest('T032B host-config: every lifecycle call carries the pinned endpoint, never an inherited default', async w => {
  await allocate(w);
  await w.lifecycle.withOperation('command', op => w.lifecycle.run(op, 'helper', helper(), OPTS));
  assert.ok(w.docker.hosts.length > 10);
  assert.ok(w.docker.hosts.every(h => h === `--host=${ENDPOINT}`));
});

test('T032B host-config: loopback TLS endpoints pass verified client material as explicit arguments only', async () => {
  const tls = { caCert: '/srv/uc03-daemon/ca.pem', clientCert: '/srv/uc03-daemon/cert.pem', clientKey: '/srv/uc03-daemon/key.pem' };
  const config = { endpoint: 'tcp://127.0.0.1:2376', daemonIdentity: DAEMON, namespace: 'uc03t', selectedStore: '/srv/uc03/state/store', provisioningReference: `sha256:${'b'.repeat(64)}`, tls };
  assert.ok(validateWorkspaceLifecycleHostConfig(config));
  for (const bad of [
    { ...config, endpoint: ENDPOINT },
    { ...config, tls: { ...tls, clientKey: 'key.pem' } },
    { ...config, tls: { ...tls, verify: false } },
    { ...config, tls: { ...tls, caCert: '/srv/a,b.pem' } },
  ]) {
    assert.equal(validateWorkspaceLifecycleHostConfig(bad), null);
  }
  const seen: string[][] = [];
  const spawn: StructuredSpawn = async (_command, args) => (
    seen.push([...args]),
    {
      exitCode: 0,
      stdout: `${DAEMON}\n`,
      stderr: '',
      timedOut: false,
    }
  );
  const host = createControlledDockerHost({ endpoint: config.endpoint, daemonIdentity: DAEMON, namespace: 'uc03t', spawn, tls });
  const root = await seedFixture();
  try {
    const store = openStore(root);
    const binding = { ...BINDING, daemon: { endpoint: config.endpoint, identity: DAEMON } };
    const init = await initializeWorkspaceAuthority(store, binding);
    const made = await createDockerOwnedLifecycle({ store, binding, recipient: (init as { handle: WorkspaceRecipientHandle }).handle, host, profile: PROFILE });
    assert.ok(isDockerOwnedLifecycle(made));
  } finally {
    removeFixture(root);
  }
  assert.deepEqual(seen[0], ['--host=tcp://127.0.0.1:2376', '--tlsverify', `--tlscacert=${tls.caCert}`, `--tlscert=${tls.clientCert}`, `--tlskey=${tls.clientKey}`, 'info', '--format', '{{.ID}}']);
  assert.throws(() => createControlledDockerHost({ endpoint: ENDPOINT, daemonIdentity: DAEMON, namespace: 'uc03t', spawn, tls }), /INVALID_HOST_CONFIG/u);
});

// ---------------------------------------------------------------- B07 compatibility

test('T032B compatibility: the controller stays below 20,000 LF bytes and the legacy run builder is unchanged', () => {
  const source = readFileSync(new URL('../../../src/foundation/docker-controller.ts', import.meta.url.replace('/dist/tests/', '/tests/')), 'utf8').replaceAll('\r\n', '\n');
  assert.ok(Buffer.byteLength(source, 'utf8') < 20_000);
  const args = runArguments({ user: 'u', memoryBytes: 1, cpus: 1, pids: 1, name: 'n', mounts: [], tail: ['true'] }, 'linux/amd64', '', IMAGE_DIGEST);
  assert.deepEqual(args.slice(0, 2), ['run', '--rm']);
});

lifecycleTest('immutable owner image binding refuses alternate cached images and detaches launch facts before construction awaits', async w => {
  const before = w.docker.effects();
  const alternate = { ...PROFILE, imageDigest: `sha256:${'f'.repeat(64)}` };
  const denied = await createDockerOwnedLifecycle({ store: w.store, binding: BOUND, recipient: w.recipient, host: w.host, profile: alternate });
  assert.equal(isDockerOwnedLifecycle(denied), false);
  assert.equal(w.docker.effects(), before);
  const caller = structuredClone(PROFILE);
  const pending = createDockerOwnedLifecycle({ store: w.store, binding: BOUND, recipient: w.recipient, host: w.host, profile: caller });
  Object.assign(caller, { image: 'alternate/base', imageDigest: alternate.imageDigest });
  Object.assign(caller.limits, { maxMemoryBytes: 999999999 });
  const captured = await pending;
  assert.ok(isDockerOwnedLifecycle(captured));
  assert.ok(captured.matchesProfile(PROFILE));
  assert.equal(captured.matchesProfile(caller), false);
  const foreign = new DockerLifecycleController({ profile: alternate, platform: 'linux/amd64', spawn: w.docker.spawn, resolveWorkspace: () => undefined });
  assert.throws(() => foreign.installWorkspaceLifecycle(captured), /PROFILE_MISMATCH/u);
  assert.equal(w.docker.effects(), before);
});

lifecycleTest('PR437 detached concurrent volume inspection drains before terminal and late calls refuse', async w => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  let inspected!: () => void;
  const ready = new Promise<void>(resolve => {
    inspected = resolve;
  });
  w.docker.setOverride(async args => {
    if (args[0] === 'volume' && args[1] === 'inspect') {
      inspected();
      await gate;
    }
    return undefined;
  });
  let scope: WorkspaceEffectScope | undefined;
  let ended = false;
  const operation = w.lifecycle
    .withOperation('workspace-create', async op => {
      scope = op;
      void w.lifecycle.createVolume(op, REPO);
      void w.lifecycle.createVolume(op, SCRATCH);
    })
    .then(() => {
      ended = true;
    });
  await ready;
  assert.equal(ended, false);
  assert.notEqual((await authority(w)).pending, null);
  assert.ok(scope);
  const before = w.docker.effects();
  await assert.rejects(() => w.lifecycle.createVolume(scope as WorkspaceEffectScope, `view-${BOUND.workspaceId}-late`), /STALE_WORKSPACE_OPERATION/u);
  assert.equal(w.docker.effects(), before);
  release();
  await operation;
  assert.equal((await authority(w)).pending, null);
  assert.ok(w.docker.volumes.has(REPO) && w.docker.volumes.has(SCRATCH));
});

lifecycleTest('PR437 concurrent anchors retain one and genuine initial partial allocation resumes only for bootstrap', async w => {
  await w.lifecycle.withOperation('workspace-create', op => w.lifecycle.createVolume(op, REPO));
  const before = w.docker.effects();
  await assert.rejects(
    w.lifecycle.withOperation('command', async () => undefined),
    /ANCHOR_MISSING/u,
  );
  assert.equal(w.docker.effects(), before);
  await assert.rejects(
    w.lifecycle.withOperation('workspace-create', async op => {
      await w.lifecycle.createVolume(op, SCRATCH);
      await Promise.all([w.lifecycle.createAnchor(op), w.lifecycle.createAnchor(op)]);
    }),
    /ANCHOR_EXISTS/u,
  );
  assert.equal([...w.docker.containers.values()].filter(c => c.labels['uc03.role'] === 'anchor').length, 1);
  assert.equal((await authority(w)).pending, null);
});

for (const unknown of [false, true]) {
  lifecycleTest(`PR437 diagnostic callback exact cleanup preserves original error; unknown=${unknown}`, async w => {
    await allocate(w);
    const original = new Error('diagnostic');
    if (unknown) w.docker.setOverride(args => (args[1] === 'rm' ? { exitCode: 1 } : undefined));
    await assert.rejects(
      w.lifecycle.withOperation('command', op =>
        w.lifecycle.run(op, 'helper', helper(), OPTS, () => {
          throw original;
        }),
      ),
      error => error === original,
    );
    assert.equal(w.docker.calls.filter(a => a[1] === 'start').length, 0);
    assert.equal([...w.docker.containers.values()].filter(c => c.labels['uc03.role'] === 'helper').length, unknown ? 1 : 0);
    assert.equal((await authority(w)).pending === null, !unknown);
  });
}

lifecycleTest('terminal-first-source: A commit precedes B prune and replay of pruned history writes nothing', async w => {
  await allocate(w);
  const write = FileStateRecordStorage.prototype.writeJson;
  const order: string[] = [];
  let id = '';
  FileStateRecordStorage.prototype.writeJson = async function (path, value) {
    const name = basename(path);
    if (name === `workspace-operation-${id}.json`) {
      assert.ok(Object.values(journal(w).content.containers).some(c => c.kind === 'helper' && c.state === 'removed'));
      order.push('A-terminal');
    }
    if (name === 'docker-lifecycle.json' && order.includes('A-terminal')) {
      const current = JSON.parse(readFileSync(new StatePortStore(w.store, BOUND.taskId).statePath(BOUND.taskId, 'workspace-authority.json'), 'utf8')) as { content: { pending: unknown } };
      assert.equal(current.content.pending, null);
      order.push('B-prune');
    }
    return write.call(this, path, value);
  };
  try {
    await w.lifecycle.withOperation('command', async op => {
      id = op.operationId;
      await w.lifecycle.run(op, 'helper', helper(), OPTS);
    });
  } finally {
    FileStateRecordStorage.prototype.writeJson = write;
  }
  assert.deepEqual(order, ['A-terminal', 'B-prune']);
  const hashes = durableHashes(w.root);
  const calls = w.docker.calls.length;
  const replay = await replayDockerLifecycleTerminal({ store: w.store, binding: BOUND, host: w.host, operation: { operationId: id, kind: 'command', generation: 1 } });
  assert.equal(replay.status, 'replayed');
  if (replay.status === 'replayed') assert.equal(replay.pruned, false);
  assert.equal(w.docker.calls.length, calls);
  assert.deepEqual(durableHashes(w.root), hashes);
});

lifecycleTest('terminal-first-source: uncertain A end preserves B history and exact retained lease retries prune once', async w => {
  await allocate(w);
  let release!: () => Promise<void>;
  let id = '';
  await assert.rejects(
    w.lifecycle.withOperation('command', async op => {
      id = op.operationId;
      await w.lifecycle.run(op, 'helper', helper(), OPTS);
      release = w.lifecycle.retain(op);
    }),
    /WORKSPACE_EFFECT_UNRESOLVED/u,
  );
  const write = FileStateRecordStorage.prototype.writeJson;
  let refuse = true;
  let terminals = 0;
  FileStateRecordStorage.prototype.writeJson = async function (path, value) {
    if (basename(path) === `workspace-operation-${id}.json`) {
      terminals++;
      if (refuse) throw new Error('controlled terminal write refused');
    }
    return write.call(this, path, value);
  };
  try {
    await assert.rejects(release(), /original-operation-closure-unknown/u);
    const before = journal(w);
    assert.ok(Object.values(before.content.containers).some(c => c.kind === 'helper' && c.state === 'removed'));
    refuse = false;
    await release();
    const hashes = durableHashes(w.root);
    await release();
    assert.deepEqual(durableHashes(w.root), hashes);
    assert.equal(Object.values(journal(w).content.containers).filter(c => c.kind === 'helper').length, 0);
    assert.equal((await authority(w)).pending, null);
    assert.equal(terminals, 2);
  } finally {
    FileStateRecordStorage.prototype.writeJson = write;
  }
});

lifecycleTest('PR437 public failed settled start preserves failure despite wait zero', async w => {
  await allocate(w);
  w.docker.setOverride(args => (args[1] === 'start' ? { exitCode: 125, stderr: 'rejected' } : args[1] === 'wait' ? { stdout: '0\n' } : undefined));
  const result = await w.lifecycle.withOperation('command', op => w.lifecycle.run(op, 'execution', helper(), OPTS));
  assert.equal(result.exitCode, 125);
  assert.equal(result.stderr, 'rejected');
  assert.equal((await authority(w)).pending, null);
});

lifecycleTest('terminal-first-source: unknown B pruning holds new effects and fresh acknowledgement prunes only retained history', async w => {
  await allocate(w);
  const write = FileStateRecordStorage.prototype.writeJson;
  let terminal = false;
  let id = '';
  FileStateRecordStorage.prototype.writeJson = async function (path, value) {
    const name = basename(path);
    if (name === `workspace-operation-${id}.json`) terminal = true;
    if (terminal && name === 'docker-lifecycle.json') throw new Error('controlled prune uncertainty');
    return write.call(this, path, value);
  };
  try {
    await assert.rejects(
      w.lifecycle.withOperation('command', async op => {
        id = op.operationId;
        await w.lifecycle.run(op, 'helper', helper(), OPTS);
      }),
      /controlled prune uncertainty/u,
    );
  } finally {
    FileStateRecordStorage.prototype.writeJson = write;
  }
  const effects = w.docker.effects();
  await assert.rejects(
    w.lifecycle.withOperation('command', async () => undefined),
    /WORKSPACE_LIFECYCLE_HELD/u,
  );
  assert.equal(w.docker.effects(), effects);
  assert.ok(Object.values(journal(w).content.containers).some(c => c.kind === 'helper'));
  const calls = w.docker.calls.length;
  const replay = await replayDockerLifecycleTerminal({ store: w.store, binding: BOUND, host: w.host, operation: { operationId: id, kind: 'command', generation: 1 } });
  assert.equal(replay.status, 'replayed');
  if (replay.status === 'replayed') assert.equal(replay.pruned, true);
  assert.equal(w.docker.calls.length, calls);
});

lifecycleTest('terminal-first-source: original retained release survives acknowledged prune with lost reply using cached evidence', async w => {
  await allocate(w);
  let release!: () => Promise<void>;
  let id = '';
  await assert.rejects(
    w.lifecycle.withOperation('command', async op => {
      id = op.operationId;
      await w.lifecycle.run(op, 'helper', helper(), OPTS);
      release = w.lifecycle.retain(op);
    }),
    /WORKSPACE_EFFECT_UNRESOLVED/u,
  );
  const write = FileStateRecordStorage.prototype.writeJson;
  let terminal = false;
  let prunes = 0;
  FileStateRecordStorage.prototype.writeJson = async function (path, value) {
    await write.call(this, path, value);
    if (basename(path) === `workspace-operation-${id}.json`) terminal = true;
    if (terminal && basename(path) === 'docker-lifecycle.json' && ++prunes === 1) throw new Error('controlled lost prune reply');
  };
  try {
    await assert.rejects(release(), /controlled lost prune reply/u);
    assert.equal((await authority(w)).pending, null);
    assert.equal(Object.values(journal(w).content.containers).filter(c => c.kind === 'helper').length, 0);
    const hashes = durableHashes(w.root);
    const calls = w.docker.calls.length;
    await release();
    await release();
    assert.deepEqual(durableHashes(w.root), hashes);
    assert.equal(w.docker.calls.length, calls);
    assert.equal(prunes, 1);
  } finally {
    FileStateRecordStorage.prototype.writeJson = write;
  }
});

lifecycleTest('pending-metadata-terminal: rehashed evidence drift refuses before acknowledgement without retained B entries', async w => {
  await allocate(w);
  const storage = new StatePortStore(w.store, BOUND.taskId);
  const bPath = storage.statePath(BOUND.taskId, 'docker-lifecycle.json');
  const bBytes = readFileSync(bPath);
  const write = FileStateRecordStorage.prototype.writeJson;
  let id = '';
  FileStateRecordStorage.prototype.writeJson = async function (path, value) {
    if (id && basename(path) === 'workspace-authority.json') throw new Error('controlled head acknowledgement lost');
    return write.call(this, path, value);
  };
  try {
    await assert.rejects(
      w.lifecycle.withOperation('repository-read', async scope => {
        id = scope.operationId;
      }),
      /WORKSPACE_EFFECT_UNRESOLVED/u,
    );
  } finally {
    FileStateRecordStorage.prototype.writeJson = write;
  }
  const pending = await readWorkspaceAuthority(w.store, BOUND);
  assert.equal(pending.status, 'observed');
  if (pending.status !== 'observed') throw new Error('pending metadata fixture unavailable');
  assert.equal(pending.view.pending?.operationId, id);
  assert.equal(pending.view.tail, 'operation-terminal');
  assert.deepEqual(readFileSync(bPath), bBytes, 'metadata terminal has no B effect history to prune');
  assert.equal(Object.values(journal(w).content.containers).filter(entry => entry.kind !== 'anchor').length, 0);
  const terminalPath = storage.statePath(BOUND.taskId, `workspace-operation-${id}.json`);
  const original = readFileSync(terminalPath);
  const record = JSON.parse(original.toString('utf8')) as { binding: string; content: { terminal: { evidenceDigest: string } }; checksum: string };
  record.content.terminal.evidenceDigest = computeCanonicalSha256('foreign metadata terminal evidence');
  record.checksum = checksum(record.binding, record.content);
  writeFileSync(terminalPath, JSON.stringify(record));
  const before = durableHashes(w.root);
  const calls = w.docker.calls.length;
  const operation = { operationId: id, kind: 'repository-read', generation: 1 };
  assert.deepEqual(await replayDockerLifecycleTerminal({ store: w.store, binding: BOUND, host: w.host, operation }), {
    status: 'refused',
    reason: 'terminal-evidence-mismatch',
  });
  assert.deepEqual(durableHashes(w.root), before);
  assert.equal(w.docker.calls.length, calls);
  writeFileSync(terminalPath, original);
  const valid = await replayDockerLifecycleTerminal({ store: w.store, binding: BOUND, host: w.host, operation });
  assert.equal(valid.status, 'replayed');
  if (valid.status === 'replayed') assert.equal(valid.pruned, false);
  assert.equal((await authority(w)).pending, null);
  const settled = durableHashes(w.root);
  assert.equal((await replayDockerLifecycleTerminal({ store: w.store, binding: BOUND, host: w.host, operation })).status, 'replayed');
  assert.deepEqual(durableHashes(w.root), settled);
  assert.deepEqual(readFileSync(bPath), bBytes);
  assert.equal(w.docker.calls.length, calls);
  const next = await beginWorkspaceOperation(w.recipient, { kind: 'repository-read', payloadDigest: computeCanonicalSha256('next metadata'), resources: Object.values(BOUND.resources) });
  assert.equal(next.status, 'committed');
  const differentPending = durableHashes(w.root);
  assert.equal((await replayDockerLifecycleTerminal({ store: w.store, binding: BOUND, host: w.host, operation })).status, 'refused');
  assert.deepEqual(durableHashes(w.root), differentPending, 'an old terminal cannot clear a different pending operation');
  assert.equal(w.docker.calls.length, calls);
});
