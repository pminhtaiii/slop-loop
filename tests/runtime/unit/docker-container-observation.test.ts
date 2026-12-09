import test from 'node:test';
import assert from 'node:assert/strict';
import { DockerLifecycleController, type StructuredSpawn, type StructuredSpawnOptions, type StructuredSpawnResult } from '../../../src/foundation/docker-controller.ts';
import type { ContainerObservation } from '../../../src/foundation/docker-container-observation.ts';
import type { DockerProfile } from '../../../src/foundation/docker-workspace-types.ts';

const IMAGE_DIGEST = 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const ID = 'a'.repeat(63) + 'b';
const IMAGE_ID = `sha256:${'c'.repeat(64)}`;
const CANARY = 'PRIVATE-CANARY-7f3e';

// Same valid profile as docker-controller.test.ts; integer CPU cores are required.
const PROFILE: DockerProfile = {
  profileId: 'profile-uc03-t004',
  image: 'ghcr.io/pminhtaiii/slop-loop-runtime',
  imageDigest: IMAGE_DIGEST,
  user: '1000:1000',
  readOnlyRootFilesystem: true,
  network: 'none',
  limits: { timeoutMs: 60_000, maxMemoryBytes: 2_147_483_648, maxCpuCores: 2, maxPids: 256, maxOutputBytes: 1_048_576 },
  mounts: [
    { source: 'vol-repo-aaa', target: '/workspace/repo', readOnly: true },
    { source: 'vol-scratch-bbb', target: '/workspace/scratch', readOnly: false },
  ],
};

interface SpawnCall {
  readonly command: string;
  readonly args: readonly string[];
  readonly options: StructuredSpawnOptions;
}

function harness(respond: () => Partial<StructuredSpawnResult> | Promise<Partial<StructuredSpawnResult>>) {
  const calls: SpawnCall[] = [];
  const spawn: StructuredSpawn = async (command, args, options) => {
    calls.push({ command, args: [...args], options: { ...options } });
    return { exitCode: 0, stdout: '', stderr: '', timedOut: false, ...(await respond()) };
  };
  const controller = new DockerLifecycleController({ profile: PROFILE, platform: 'linux/amd64', spawn, resolveWorkspace: () => undefined });
  return { calls, controller };
}

function inspectRecord(overrides: Record<string, unknown> = {}, state: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    Id: ID,
    Image: IMAGE_ID,
    Name: `/ctr-${CANARY}`,
    Path: `/bin/${CANARY}`,
    Args: [CANARY],
    Config: { Env: [`SECRET=${CANARY}`], Cmd: ['python3', '-c', CANARY], Labels: { canary: CANARY } },
    HostConfig: { Binds: [`/home/${CANARY}:/x`] },
    State: { Status: 'running', Running: true, Paused: false, Restarting: false, OOMKilled: false, Dead: false, Pid: 4242, ExitCode: 0, Error: CANARY, ...state },
    Mounts: [
      { Type: 'volume', Name: 'vol-repo-aaa', Source: `/var/lib/docker/volumes/${CANARY}/_data`, Destination: '/workspace/repo', Driver: 'local', Mode: 'ro', RW: false, Propagation: '' },
      { Type: 'tmpfs', Source: '', Destination: '/tmp', Mode: '', RW: true, Propagation: '' },
    ],
    ExtraUnknownField: { nested: CANARY },
    ...overrides,
  };
}

function ok(records: unknown): Partial<StructuredSpawnResult> {
  return { stdout: JSON.stringify(records), stderr: `warning ${CANARY}` };
}

async function observe(respond: () => Partial<StructuredSpawnResult> | Promise<Partial<StructuredSpawnResult>>) {
  const h = harness(respond);
  const result: ContainerObservation = await h.controller.observeContainer(ID);
  return { ...h, result };
}

function assertUnavailable(result: ContainerObservation, reason: string): void {
  assert.deepEqual(result, { outcome: 'unavailable', reason });
  assert.ok(Object.isFrozen(result));
  assert.ok(!JSON.stringify(result).includes(CANARY));
}

test('a running container yields its exact sanitized identity, lifecycle flags and volume/tmpfs mounts', async () => {
  const { result, calls } = await observe(() => ok([inspectRecord()]));
  assert.deepEqual(result, {
    outcome: 'observed',
    containerId: ID,
    imageId: IMAGE_ID,
    state: { status: 'running', running: true, paused: false, restarting: false, oomKilled: false, dead: false },
    mounts: [
      { type: 'volume', volumeName: 'vol-repo-aaa', destination: '/workspace/repo', readWrite: false },
      { type: 'tmpfs', destination: '/tmp', readWrite: true },
    ],
  });
  assert.equal(calls.length, 1);
});

test('an exited container is observed as a stopped snapshot only, without absence or quiescence claims', async () => {
  const record = inspectRecord(
    { Mounts: [{ Type: 'volume', Name: 'vol-scratch-bbb', Source: '/private', Destination: '/workspace/scratch', RW: true }] },
    { Status: 'exited', Running: false, Pid: 0, ExitCode: 137, OOMKilled: true },
  );
  const { result } = await observe(() => ok([record]));
  assert.deepEqual(result, {
    outcome: 'observed',
    containerId: ID,
    imageId: IMAGE_ID,
    state: { status: 'exited', running: false, paused: false, restarting: false, oomKilled: true, dead: false },
    mounts: [{ type: 'volume', volumeName: 'vol-scratch-bbb', destination: '/workspace/scratch', readWrite: true }],
  });
  const keys = JSON.stringify(result);
  for (const forbidden of ['absent', 'quiescent', 'safeToResume', 'takeover', 'owner', 'exitCode', 'pid']) assert.ok(!keys.includes(forbidden), forbidden);
});

test('paused, restarting, created, removing and dead states are accepted only with coherent flags', async () => {
  const coherent: [string, Record<string, unknown>][] = [
    ['paused', { Running: true, Paused: true }],
    ['restarting', { Running: true, Restarting: true }],
    ['created', { Running: false }],
    ['removing', { Running: false }],
    ['dead', { Running: false, Dead: true }],
  ];
  for (const [status, flags] of coherent) {
    const { result } = await observe(() => ok([inspectRecord({}, { Status: status, ...flags })]));
    assert.equal(result.outcome, 'observed', status);
    if (result.outcome === 'observed') assert.equal(result.state.status, status);
  }
});

test('the exact read-only structured inspect argv and the existing 30s/64KiB budget are used, never a shell, stdin or mutation', async () => {
  const { calls } = await observe(() => ok([inspectRecord()]));
  assert.deepEqual(calls, [{ command: 'docker', args: ['container', 'inspect', ID], options: { timeoutMs: 30_000, maxOutputBytes: 65_536 } }]);
});

test('invalid identifiers are refused with zero process calls', async () => {
  const invalid: unknown[] = [
    'ctr-name',
    'a'.repeat(12),
    'a'.repeat(63),
    'a'.repeat(65),
    'A'.repeat(64),
    `${'a'.repeat(64)}\n`,
    ` ${'a'.repeat(63)}`,
    `sha256:${'a'.repeat(64)}`,
    '--format={{json .}}',
    'g'.repeat(64),
    '',
    undefined,
    null,
    42,
    { toString: () => ID },
  ];
  for (const id of invalid) {
    const { controller, calls } = harness(() => ok([inspectRecord()]));
    assertUnavailable(await controller.observeContainer(id as string), 'invalid-id');
    assert.equal(calls.length, 0, String(id));
  }
});

test('process failures, including not-found, return fixed unavailable reasons and never absence', async () => {
  const cases: [string, () => Partial<StructuredSpawnResult> | Promise<Partial<StructuredSpawnResult>>][] = [
    ['inspect-failed', () => ({ exitCode: 1, stdout: '[]', stderr: `Error: No such container: ${ID} ${CANARY}` })],
    ['inspect-failed', () => ({ exitCode: null, stdout: JSON.stringify([inspectRecord()]) })],
    ['timeout', () => ({ ...ok([inspectRecord()]), timedOut: true })],
    ['cancelled', () => ({ ...ok([inspectRecord()]), cancelled: true })],
    ['output-too-large', () => ({ ...ok([inspectRecord()]), truncated: true })],
    ['output-too-large', () => ok([inspectRecord({ Padding: 'x'.repeat(70_000) })])],
    [
      'spawn-failed',
      () => {
        throw new Error(`spawn ENOENT ${CANARY}`);
      },
    ],
    ['spawn-failed', () => Promise.reject(new Error(CANARY))],
  ];
  for (const [reason, respond] of cases) {
    const { result, calls } = await observe(respond);
    assertUnavailable(result, reason);
    assert.equal(calls.length, 1, reason);
  }
});

test('malformed optional process flags cannot produce an observed result', async () => {
  for (const flag of ['cancelled', 'truncated']) {
    for (const value of ['true', 1, null, {}]) {
      const { result } = await observe(() => ({ ...ok([inspectRecord()]), [flag]: value }) as Partial<StructuredSpawnResult>);
      assertUnavailable(result, 'malformed');
    }
  }
});

test('a spawn result whose fields throw on access is unavailable without leaking the error', async () => {
  let invoked = 0;
  const hostile: StructuredSpawn = async () =>
    Object.defineProperty({ exitCode: 0, stderr: '', timedOut: (invoked += 1) < 0 }, 'stdout', {
      get() {
        throw new Error(CANARY);
      },
    }) as StructuredSpawnResult;
  const controller = new DockerLifecycleController({ profile: PROFILE, platform: 'linux/amd64', spawn: hostile, resolveWorkspace: () => undefined });
  assertUnavailable(await controller.observeContainer(ID), 'spawn-failed');
  assert.equal(invoked, 1);
});

test('malformed, ambiguous or foreign inspect data is unavailable', async () => {
  const cases: [string, unknown][] = [
    ['malformed', 'not json'],
    ['malformed', {}],
    ['malformed', null],
    ['malformed', [null]],
    ['malformed', [[inspectRecord()]]],
    ['ambiguous', []],
    ['ambiguous', [inspectRecord(), inspectRecord()]],
    ['identity-mismatch', [inspectRecord({ Id: 'd'.repeat(64) })]],
    ['identity-mismatch', [inspectRecord({ Id: ID.toUpperCase() })]],
    ['identity-mismatch', [inspectRecord({ Id: undefined })]],
    ['identity-mismatch', [inspectRecord({ Image: 'ghcr.io/foreign:latest' })]],
    ['identity-mismatch', [inspectRecord({ Image: `sha256:${'C'.repeat(64)}` })]],
    ['identity-mismatch', [inspectRecord({ Image: 7 })]],
  ];
  for (const [reason, records] of cases) {
    const stdout = typeof records === 'string' ? records : JSON.stringify(records);
    const { result } = await observe(() => ({ stdout }));
    assertUnavailable(result, reason);
  }
});

test('unsupported or incoherent lifecycle facts are unavailable', async () => {
  const cases: Record<string, unknown>[] = [
    { Status: 'running', Running: false },
    { Status: 'running', Paused: true },
    { Status: 'exited', Running: true },
    { Status: 'exited', Running: false, Dead: true },
    { Status: 'paused', Running: true, Paused: false },
    { Status: 'paused', Running: true, Paused: true, Restarting: true },
    { Status: 'dead', Running: false, Dead: false },
    { Status: 'restarting', Running: false, Restarting: true },
    { Status: 'frozen', Running: false },
    { Status: 'RUNNING' },
    { Running: 'true' },
    { OOMKilled: 1 },
    { Dead: undefined },
  ];
  for (const state of cases) {
    const { result } = await observe(() => ok([inspectRecord({}, state)]));
    assertUnavailable(result, 'unsupported-state');
  }
  for (const State of [undefined, null, 'running', []]) {
    const { result } = await observe(() => ok([inspectRecord({ State })]));
    assertUnavailable(result, 'unsupported-state');
  }
});

test('bind, unknown, duplicate, unsafe or unbounded mounts are unavailable', async () => {
  const volume = (destination: string, extra: Record<string, unknown> = {}) => ({ Type: 'volume', Name: 'vol-a', Destination: destination, RW: true, ...extra });
  const cases: unknown[] = [
    [{ Type: 'bind', Source: `/home/${CANARY}`, Destination: '/workspace/repo', RW: true }],
    [{ Type: 'npipe', Destination: '/x', RW: true }],
    [{ Type: 'image', Destination: '/x', RW: false }],
    [volume('/x', { Type: undefined })],
    [volume('/x', { Name: '../escape' })],
    [volume('/x', { Name: '' })],
    [volume('/x', { Name: 42 })],
    [volume('relative/path')],
    [volume('/workspace/../etc')],
    [volume('/workspace/')],
    [volume('/workspace//repo')],
    [volume('/')],
    [volume('/x\u0000y')],
    [volume('/x', { RW: 'true' })],
    [volume('/x'), volume('/x')],
    Array.from({ length: 33 }, (_, i) => volume(`/m${i}`)),
    'not-an-array',
    null,
    [null],
  ];
  for (const Mounts of cases) {
    const { result } = await observe(() => ok([inspectRecord({ Mounts })]));
    assertUnavailable(result, 'unsupported-mount');
  }
  const bounded = await observe(() => ok([inspectRecord({ Mounts: Array.from({ length: 32 }, (_, i) => volume(`/m${i}`)) })]));
  assert.equal(bounded.result.outcome, 'observed');
  if (bounded.result.outcome === 'observed') assert.equal(bounded.result.mounts.length, 32);
});

test('raw inspect content, unknown fields, private paths and secret markers are never retained', async () => {
  const { result } = await observe(() => ok([inspectRecord()]));
  const serialized = JSON.stringify(result);
  for (const forbidden of [CANARY, '/var/lib/docker', 'Config', 'Env', 'Source', 'HostConfig', 'Binds', 'ExtraUnknownField', 'Driver', 'Mode', 'Labels', 'warning']) {
    assert.ok(!serialized.includes(forbidden), forbidden);
  }
  assert.deepEqual(Object.keys(result).sort(), ['containerId', 'imageId', 'mounts', 'outcome', 'state']);
});

test('the observation is detached and deeply read-only', async () => {
  const record = inspectRecord();
  const { result } = await observe(() => ok([record]));
  assert.equal(result.outcome, 'observed');
  if (result.outcome !== 'observed') return;
  for (const value of [result, result.state, result.mounts, ...result.mounts]) assert.ok(Object.isFrozen(value));
  assert.throws(() => {
    (result.mounts as unknown as unknown[]).push({});
  }, TypeError);
  assert.throws(() => {
    (result.state as { running: boolean }).running = false;
  }, TypeError);
  (record['State'] as Record<string, unknown>)['Running'] = false;
  assert.equal(result.state.running, true);
  const again = await observe(() => ok([inspectRecord()]));
  assert.notEqual(again.result, result);
  assert.deepEqual(again.result, result);
});
