import test from 'node:test';
import assert from 'node:assert/strict';
import { DockerLifecycleController, type StructuredSpawn, type StructuredSpawnOptions, type StructuredSpawnResult } from '../../../src/foundation/docker-controller.ts';
import { createArguments, runArguments } from '../../../src/foundation/docker-controller-argv.ts';
import { computeFileDigest } from '../../../src/foundation/docker-workspace-policy.ts';
import type { DockerContainerPlan, DockerProfile, MaterializeViewParams, WorkspaceEffectScope } from '../../../src/foundation/docker-workspace-types.ts';
import type { CommandView } from '../../../src/contracts/foundation/uc03.ts';

const IMAGE_DIGEST = 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const REVISION = 'sha256:1111111111111111111111111111111111111111111111111111111111111111';
const PLATFORM = 'linux/amd64';
const REPO_VOLUME = 'vol-repo-aaa';
const SCRATCH_VOLUME = 'vol-scratch-bbb';

const PROFILE: DockerProfile = {
  profileId: 'profile-uc03-t004',
  image: 'ghcr.io/pminhtaiii/slop-loop-runtime',
  imageDigest: IMAGE_DIGEST,
  user: '1000:1000',
  readOnlyRootFilesystem: true,
  network: 'none',
  limits: { timeoutMs: 60_000, maxMemoryBytes: 2_147_483_648, maxCpuCores: 2, maxPids: 256, maxOutputBytes: 1_048_576 },
  mounts: [
    { source: REPO_VOLUME, target: '/workspace/repo', readOnly: true },
    { source: SCRATCH_VOLUME, target: '/workspace/scratch', readOnly: false },
  ],
};

interface SpawnCall {
  readonly command: string;
  readonly args: readonly string[];
  readonly options: StructuredSpawnOptions;
}

function recorder(handler?: (call: SpawnCall, index: number) => Partial<StructuredSpawnResult> | undefined) {
  const calls: SpawnCall[] = [];
  const spawn: StructuredSpawn = async (command, args, options) => {
    const call: SpawnCall = { command, args: [...args], options: { ...options } };
    calls.push(call);
    const override = handler?.(call, calls.length - 1) ?? {};
    return { exitCode: 0, stdout: '', stderr: '', timedOut: false, ...override };
  };
  return { calls, spawn };
}

function makeController(spawn: StructuredSpawn, overrides: { platform?: string; resolveWorkspace?: (id: string) => { repoVolumeId: string; canonicalRevisionDigest: string } | undefined } = {}) {
  return new DockerLifecycleController({
    profile: PROFILE,
    platform: overrides.platform ?? PLATFORM,
    spawn,
    resolveWorkspace: overrides.resolveWorkspace ?? (id => (id === 'ws-1' ? { repoVolumeId: REPO_VOLUME, canonicalRevisionDigest: REVISION } : undefined)),
  });
}

function plan(overrides: Partial<DockerContainerPlan> = {}): DockerContainerPlan {
  return {
    image: PROFILE.image,
    imageDigest: IMAGE_DIGEST,
    user: PROFILE.user,
    readOnlyRootFilesystem: true,
    network: 'none',
    dropCapabilities: ['ALL'],
    noNewPrivileges: true,
    mounts: [
      { source: 'view-ws1', target: '/workspace/repo', readOnly: true },
      { source: SCRATCH_VOLUME, target: '/workspace/scratch', readOnly: false },
    ],
    executable: 'pytest',
    argv: ['-q', 'tests/test_add.py'],
    workingDirectory: '/workspace/repo',
    env: { PYTHONPATH: '/workspace/repo', TMPDIR: '/workspace/scratch' },
    limits: { timeoutMs: 30_000, maxOutputBytes: 4_096, maxCpuCores: 1, maxMemoryBytes: 536_870_912, maxPids: 64 },
    ...overrides,
  };
}

function view(overrides: Partial<CommandView> = {}): CommandView {
  return {
    viewId: 'view-ws1',
    viewDigest: `sha256:${'2'.repeat(64)}`,
    taskId: 'task-1',
    workspaceId: 'ws-1',
    canonicalRevisionDigest: REVISION,
    admittedFiles: [{ path: 'app.py', digest: computeFileDigest('print(1)\n') }],
    exclusionsPolicyVersion: '0.1.0',
    scratchIdentity: SCRATCH_VOLUME,
    mountedReadOnly: true,
    ...overrides,
  };
}

function materializeParams(overrides: Partial<MaterializeViewParams> = {}): MaterializeViewParams {
  return { view: view(), files: { 'app.py': 'print(1)\n' }, ...overrides };
}

test('provenance is real and the constructor rejects unpinned or unsafe profiles', () => {
  const controller = makeController(recorder().spawn);
  assert.equal(controller.provenance, 'real');
  assert.equal(controller.platformPin, PLATFORM);

  assert.throws(() => makeController(recorder().spawn, { platform: 'latest' }), /INVALID_PLATFORM/);
  assert.throws(
    () => new DockerLifecycleController({ profile: { ...PROFILE, user: 'root' } as DockerProfile, platform: PLATFORM, spawn: recorder().spawn, resolveWorkspace: () => undefined }),
    /INVALID_DOCKER_PROFILE/,
  );
});

test('the shared isolation argv pins image ID, --pull=never, isolation flags, limits and verbatim argv', () => {
  const p = plan();
  const args = runArguments(
    {
      user: p.user,
      memoryBytes: p.limits.maxMemoryBytes,
      cpus: p.limits.maxCpuCores,
      pids: p.limits.maxPids,
      name: 'ctr-x',
      mounts: p.mounts,
      workingDirectory: p.workingDirectory,
      env: p.env,
      tail: [p.executable, ...p.argv],
    },
    PLATFORM,
    PROFILE.image,
    IMAGE_DIGEST,
  );
  assert.deepEqual(args, [
    'run',
    '--rm',
    '--network=none',
    '--read-only',
    '--user=1000:1000',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    `--platform=${PLATFORM}`,
    '--memory=536870912',
    '--cpus=1',
    '--pids-limit=64',
    '--pull=never',
    '--name=ctr-x',
    '-w',
    '/workspace/repo',
    '-e',
    'PYTHONPATH=/workspace/repo',
    '-e',
    'TMPDIR=/workspace/scratch',
    '--mount=type=volume,source=view-ws1,target=/workspace/repo,readonly',
    '--mount=type=volume,source=vol-scratch-bbb,target=/workspace/scratch',
    IMAGE_DIGEST,
    'pytest',
    '-q',
    'tests/test_add.py',
  ]);
  // Never a joined shell string, and no element carries shell metacharacters.
  for (const arg of args) assert.doesNotMatch(arg, /[;&|><`$\r\n]/);
});

test('a plan whose image digest does not match the pinned profile is refused before spawn', async () => {
  const { calls, spawn } = recorder();
  const controller = makeController(spawn);

  await assert.rejects(controller.executeContainer(plan({ imageDigest: `sha256:${'f'.repeat(64)}` })), /IMAGE_DIGEST_MISMATCH/);
  await assert.rejects(controller.executeContainer(plan({ image: 'ghcr.io/attacker/image' })), /IMAGE_DIGEST_MISMATCH/);
  assert.equal(calls.length, 0);
});

test('a plan escaping the isolation, mount, executable, argv or env boundaries is refused before spawn', async () => {
  const { calls, spawn } = recorder();
  const controller = makeController(spawn);

  await assert.rejects(controller.executeContainer(plan({ network: 'bridge' as 'none' })), /ISOLATION_PROFILE_MISMATCH/);
  await assert.rejects(controller.executeContainer(plan({ mounts: [{ source: 'view-ws1', target: '/workspace/repo', readOnly: false }] })), /INVALID_MOUNTS/);
  await assert.rejects(
    controller.executeContainer(
      plan({
        mounts: [
          { source: 'view-ws1', target: '/workspace/repo', readOnly: true },
          { source: 'v', target: '/var/run/docker.sock', readOnly: false },
        ],
      }),
    ),
    /ARBITRARY_MOUNT_TARGET_FORBIDDEN/,
  );
  await assert.rejects(
    controller.executeContainer(
      plan({
        mounts: [
          { source: 'view-ws1', target: '/workspace/repo', readOnly: false },
          { source: SCRATCH_VOLUME, target: '/workspace/scratch', readOnly: false },
        ],
      }),
    ),
    /MOUNT_READONLY_MISMATCH/,
  );
  await assert.rejects(controller.executeContainer(plan({ executable: 'sh' })), /DISALLOWED_EXECUTABLE/);
  await assert.rejects(controller.executeContainer(plan({ argv: ['-q', '-c; rm -rf /'] })), /FORBIDDEN_SHELL_CHARACTERS/);
  await assert.rejects(controller.executeContainer(plan({ workingDirectory: '/etc' })), /INVALID_WORKING_DIRECTORY/);
  await assert.rejects(controller.executeContainer(plan({ env: { GITHUB_TOKEN: 'abc' } })), /FORBIDDEN_ENVIRONMENT_VARIABLE/);
  await assert.rejects(controller.executeContainer(plan({ env: { PYTHONPATH: 'sk-abcdefghijklmnopqrstuvwx' } })), /FORBIDDEN_ENVIRONMENT_VARIABLE/);
  await assert.rejects(controller.executeContainer(plan({ env: { DOCKER_HOST: 'unix:///var/run/docker.sock' } })), /FORBIDDEN_ENVIRONMENT_VARIABLE/);
  await assert.rejects(controller.executeContainer(plan({ limits: { ...plan().limits, maxMemoryBytes: PROFILE.limits.maxMemoryBytes + 1 } })), /RESOURCE_LIMIT_EXCEEDS_PROFILE_CEILING/);
  assert.equal(calls.length, 0);
});

// Effectful controller routes run through the journalled lifecycle; see docker-owned-lifecycle.test.ts and
// docker-workspace-lifecycle.test.ts for the positive controlled routes over the actual selected store.

test('T032B ingress: every retained-volume controller entry refuses before spawn without an installed lifecycle', async () => {
  const { calls, spawn } = recorder();
  const controller = makeController(spawn);
  const refusals: [string, () => Promise<unknown>][] = [
    ['createVolume', () => controller.createVolume(REPO_VOLUME)],
    ['hasVolume', () => controller.hasVolume(REPO_VOLUME)],
    ['hasVolumeStrict', () => controller.hasVolumeStrict(REPO_VOLUME)],
    ['removeVolume', () => controller.removeVolume('view-ws1')],
    ['getCanonicalSnapshot', () => controller.getCanonicalSnapshot('ws-1')],
    ['materializeView', () => controller.materializeView(materializeParams())],
    ['executeContainer', () => controller.executeContainer(plan())],
    ['mirrorRepository', () => controller.mirrorRepository(REPO_VOLUME, { 'app.py': Buffer.from('x') })],
    ['measureRepositoryVolume', () => controller.measureRepositoryVolume(REPO_VOLUME)],
    ['createAnchor', () => controller.createAnchor('ws-1', undefined as unknown as WorkspaceEffectScope)],
    ['operate', () => controller.operate('ws-1', 'command', undefined, async () => 'never')],
  ];
  for (const [label, call] of refusals) await assert.rejects(async () => call(), /WORKSPACE_AUTHORITY_REQUIRED/u, label);
  await controller.cleanup();
  await assert.rejects(async () => controller.hasJournalledAnchor('ws-1'), /WORKSPACE_AUTHORITY_REQUIRED/u);
  assert.throws(() => controller.getWorkspaceViewVolumes('ws-1'), /WORKSPACE_AUTHORITY_REQUIRED/u);
  assert.equal(calls.length, 0);
});

test('T032B ingress: forged, copied or serialized operation scopes refuse on every entry with zero spawns', async () => {
  const { calls, spawn } = recorder();
  const controller = makeController(spawn);
  const forged = [
    Object.freeze({ kind: 'workspace-effect-scope' as const, operationId: 'op-forged' }),
    JSON.parse('{"kind":"workspace-effect-scope","operationId":"op-copy"}') as WorkspaceEffectScope,
  ];
  for (const operation of forged) {
    await assert.rejects(controller.createVolume(REPO_VOLUME, operation), /WORKSPACE_AUTHORITY_REQUIRED/u);
    await assert.rejects(controller.executeContainer(plan(), { operation }), /WORKSPACE_AUTHORITY_REQUIRED/u);
    await assert.rejects(controller.materializeView({ ...materializeParams(), operation }), /WORKSPACE_AUTHORITY_REQUIRED/u);
    await assert.rejects(controller.cleanup(operation), /WORKSPACE_AUTHORITY_REQUIRED/u);
    await assert.rejects(
      controller.operate('ws-1', 'command', operation, async () => 'never'),
      /WORKSPACE_AUTHORITY_REQUIRED/u,
    );
    assert.throws(() => controller.assertScope('ws-1', operation), /WORKSPACE_AUTHORITY_REQUIRED/u);
  }
  assert.equal(DockerLifecycleController.isAuthentic(controller), true);
  assert.equal(DockerLifecycleController.isAuthentic({ ...controller, provenance: 'real' }), false);
  assert.equal(calls.length, 0);
});

test('T032B ingress: detached exact-ID observation remains available without workspace authority', async () => {
  const { calls, spawn } = recorder(() => ({ exitCode: 1, stderr: 'Error: No such object' }));
  const controller = makeController(spawn);
  assert.deepEqual(await controller.observeContainer('not-an-id'), { outcome: 'unavailable', reason: 'invalid-id' });
  assert.equal(calls.length, 0);
  assert.deepEqual(await controller.observeContainer('a'.repeat(64)), { outcome: 'unavailable', reason: 'inspect-failed' });
  assert.deepEqual(calls[0]?.args, ['container', 'inspect', 'a'.repeat(64)]);
});

test('T032B launch: the retained-workspace create builder keeps every isolation flag, never auto-removes and never restarts', () => {
  const spec = {
    user: '1000:1000',
    memoryBytes: 536_870_912,
    cpus: 1,
    pids: 64,
    name: 'uc03t-execution-x',
    mounts: plan().mounts,
    workingDirectory: '/workspace/repo',
    env: plan().env,
    tail: ['pytest', '-q'],
  };
  const labels = ['uc03.lifecycle=abc', 'uc03.operation=op-1', 'uc03.role=execution'];
  const created = createArguments(spec, PLATFORM, IMAGE_DIGEST, labels);
  const legacy = runArguments(spec, PLATFORM, PROFILE.image, IMAGE_DIGEST);
  assert.deepEqual(created.slice(0, 6), ['container', 'create', '--restart=no', ...labels.map(label => `--label=${label}`)]);
  assert.deepEqual(created.slice(6), legacy.slice(2));
  assert.ok(!created.includes('--rm') && !created.includes('run'));
  assert.throws(() => createArguments(spec, PLATFORM, IMAGE_DIGEST, ['bad label=x;y']), /INVALID_CONTAINER_LABEL/u);
});
