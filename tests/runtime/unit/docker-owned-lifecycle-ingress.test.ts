/** Focused public lifecycle regressions for PR437; controlled transport, actual selected A store. */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createDockerOwnedLifecycle, isDockerOwnedLifecycle } from '../../../src/foundation/docker-owned-lifecycle.ts';
import { createControlledDockerHost, startAndWaitPinned, pinnedHostOf } from '../../../src/foundation/docker-spawn.ts';
import type { StructuredSpawn, StructuredSpawnResult, StructuredSpawnOptions } from '../../../src/foundation/docker-controller.ts';
import { openLifecycleJournal, sealLifecycleJournal, type DockerProfile, type LifecycleJournal } from '../../../src/foundation/docker-workspace-types.ts';
import { StatePortStore } from '../../../src/persistence/adapters/state-port-test-support.ts';
import { initializeWorkspaceAuthority, readWorkspaceAuthority, type WorkspaceAuthorityBinding } from '../../../src/persistence/adapters/workspace-operation-authority.ts';
import { FIXTURE_IMAGE, BINDING, openStore, seedFixture, removeFixture } from '../support/uc03/workspace-operation-authority-child.ts';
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

async function world() {
  const root = await seedFixture();
  const store = openStore(root);
  const initialized = await initializeWorkspaceAuthority(store, BOUND);
  assert.equal(initialized.status, 'committed');
  if (initialized.status !== 'committed') throw Error('fixture initialization');
  const docker = fakeDocker();
  let intercept: ((args: readonly string[]) => Promise<void>) | undefined;
  const spawn: StructuredSpawn = async (command, args, options) => {
    await intercept?.(args);
    return docker.spawn(command, args, options);
  };
  const host = createControlledDockerHost({ endpoint: ENDPOINT, daemonIdentity: DAEMON, namespace: 'uc03t', spawn });
  const lifecycle = await createDockerOwnedLifecycle({ store, binding: BOUND, recipient: initialized.handle, host, profile: PROFILE });
  assert.ok(isDockerOwnedLifecycle(lifecycle));
  const journal = () => JSON.parse(readFileSync(new StatePortStore(store, BOUND.taskId).statePath(BOUND.taskId, 'docker-lifecycle.json'), 'utf8')) as { content: LifecycleJournal };
  return {
    root,
    store,
    docker,
    lifecycle,
    journal,
    setIntercept: (fn: typeof intercept) => {
      intercept = fn;
    },
  };
}
type World = Awaited<ReturnType<typeof world>>;
function focused(name: string, use: (w: World) => Promise<void>) {
  test('PR437 focused: ' + name, { timeout: 10000 }, async () => {
    const w = await world();
    try {
      await use(w);
    } finally {
      removeFixture(w.root);
    }
  });
}
const helper = () => ({ user: '1000:1000', memoryBytes: 67108864, cpus: 1, pids: 16, mounts: [{ source: REPO, target: '/workspace/repo', readOnly: true }], tail: ['python3', '-c', 'pass'] });
async function allocate(w: World) {
  await w.lifecycle.withOperation('workspace-create', async scope => {
    await w.lifecycle.createVolume(scope, REPO);
    await w.lifecycle.createVolume(scope, SCRATCH);
    await w.lifecycle.createAnchor(scope);
  });
}
focused('drains detached admitted volume inspection before terminal', async w => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {
    entered = resolve;
  });
  w.setIntercept(async args => {
    if (args.includes('volume') && args.includes('inspect') && args.at(-1) === REPO) {
      entered();
      await gate;
    }
    if (args.includes('volume') && args.includes('create')) {
      const state = await readWorkspaceAuthority(w.store, BOUND);
      assert.equal(state.status, 'observed');
      if (state.status === 'observed') assert.ok(state.view.pending);
    }
  });
  let done = false;
  const operation = w.lifecycle
    .withOperation('workspace-create', async scope => {
      void w.lifecycle.createVolume(scope, REPO);
    })
    .then(() => {
      done = true;
    });
  await ready;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(done, false);
  release();
  await operation;
  assert.ok(w.docker.volumes.has(REPO));
});
focused('retains resolved B history when A terminal persistence fails', async w => {
  await allocate(w);
  const original = StatePortStore.prototype.writeJson;
  let terminalSeen = false;
  StatePortStore.prototype.writeJson = async function (file, value) {
    if (file.includes('workspace-operation-')) {
      terminalSeen = true;
      assert.ok(Object.values(w.journal().content.containers).some(c => c.kind === 'helper' && c.state === 'removed'));
      throw Error('injected terminal failure');
    }
    return original.call(this, file, value);
  };
  try {
    await assert.rejects(w.lifecycle.withOperation('command', scope => w.lifecycle.run(scope, 'helper', helper(), OPTS)));
  } finally {
    StatePortStore.prototype.writeJson = original;
  }
  assert.equal(terminalSeen, true);
  assert.ok(Object.values(w.journal().content.containers).some(c => c.kind === 'helper' && c.state === 'removed'));
  const state = await readWorkspaceAuthority(w.store, BOUND);
  assert.equal(state.status, 'observed');
  if (state.status === 'observed') assert.ok(state.view.pending);
});
focused('callback failure removes exact owned container before returning original error', async w => {
  await allocate(w);
  const failure = new Error('diagnostic failure');
  await assert.rejects(
    w.lifecycle.withOperation('command', scope =>
      w.lifecycle.run(scope, 'helper', helper(), OPTS, () => {
        throw failure;
      }),
    ),
    error => error === failure,
  );
  assert.equal([...w.docker.containers.values()].filter(c => c.labels['uc03.role'] !== 'anchor').length, 0);
});
focused('concurrent anchors reserve once and retain no duplicate', async w => {
  await w.lifecycle.withOperation('workspace-create', async scope => {
    await w.lifecycle.createVolume(scope, REPO);
    await w.lifecycle.createVolume(scope, SCRATCH);
    const results = await Promise.allSettled([w.lifecycle.createAnchor(scope), w.lifecycle.createAnchor(scope)]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    const rejected = results.filter(r => r.status === 'rejected');
    assert.equal(rejected.length, 1);
    assert.match(String(rejected[0]?.reason), /ANCHOR_EXISTS/u);
  });
  assert.equal([...w.docker.containers.values()].filter(c => c.labels['uc03.role'] === 'anchor').length, 1);
});
focused('only initial bootstrap resumes partial allocation while commands remain closed', async w => {
  await w.lifecycle.withOperation('workspace-create', scope => w.lifecycle.createVolume(scope, REPO));
  await assert.rejects(
    w.lifecycle.withOperation('command', async () => true),
    /ANCHOR_MISSING/,
  );
  await w.lifecycle.withOperation('workspace-create', async scope => {
    await w.lifecycle.createVolume(scope, SCRATCH);
    await w.lifecycle.createAnchor(scope);
  });
  assert.notEqual(w.journal().content.anchor, null);
});
test('PR437 focused: failed start cannot become a successful zero wait', { timeout: 5000 }, async () => {
  const host = createControlledDockerHost({
    endpoint: ENDPOINT,
    daemonIdentity: DAEMON,
    namespace: 'uc03t',
    spawn: async (_command, args) => ({ exitCode: args.includes('start') ? 1 : 0, stdout: args.includes('wait') ? '0\n' : '', stderr: '', timedOut: false }),
  });
  const pinned = pinnedHostOf(host);
  assert.ok(pinned);
  const result = await startAndWaitPinned(pinned, 'a'.repeat(64), false, OPTS);
  assert.equal(result.exitCode, null);
});
test('PR437 focused: checksum-valid malformed entries and incoherent anchor refuse', () => {
  const bound = 'sha256:' + 'a'.repeat(64);
  const operationId = 'op-00000000-0000-0000-0000-000000000000';
  const valid: LifecycleJournal = { volumes: {}, containers: {}, anchor: null };
  assert.ok(openLifecycleJournal(JSON.stringify(sealLifecycleJournal(bound, 'controlled', valid)), bound, 'controlled'));
  const foreign = { ...valid, volumes: { foreign: { role: 'repo' as const, state: 'created' as const, operationId } } };
  assert.equal(openLifecycleJournal(JSON.stringify(sealLifecycleJournal(bound, 'controlled', foreign)), bound, 'controlled', { repo: REPO, scratch: SCRATCH, workspaceId: BOUND.workspaceId }), null);
  for (const content of [
    { ...valid, volumes: { repo: null } },
    { ...valid, containers: { helper: { kind: 'helper', operationId, intent: bound, id: null, state: 'created', exitCode: null } } },
    { ...valid, anchor: 'missing' },
    { ...valid, containers: { anchor: { kind: 'anchor', operationId, intent: bound, id: 'a'.repeat(64), state: 'created', exitCode: null } }, anchor: 'anchor' },
  ])
    assert.equal(openLifecycleJournal(JSON.stringify(sealLifecycleJournal(bound, 'controlled', content as LifecycleJournal)), bound, 'controlled'), null);
});
