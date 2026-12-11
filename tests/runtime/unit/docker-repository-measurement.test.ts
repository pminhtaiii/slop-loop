import { measureRepositoryVolume } from '../../../src/foundation/docker-repository-measurement.ts';
import { runArguments, assertVolumeName } from '../../../src/foundation/docker-controller-argv.ts';
import { createDockerOwnedLifecycle, isDockerOwnedLifecycle } from '../../../src/foundation/docker-owned-lifecycle.ts';
import { createControlledDockerHost } from '../../../src/foundation/docker-spawn.ts';
import { initializeWorkspaceAuthority } from '../../../src/persistence/adapters/workspace-operation-authority.ts';
import { FIXTURE_IMAGE, BINDING, openStore, seedFixture, removeFixture } from '../support/uc03/workspace-operation-authority-child.ts';
import { createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { DockerLifecycleController, type StructuredSpawn, type StructuredSpawnOptions, type StructuredSpawnResult } from '../../../src/foundation/docker-controller.ts';
import type { DockerProfile } from '../../../src/foundation/docker-workspace-types.ts';

// Declared seams: exported measurement inspect/helper ports, plus an authentic scoped public snapshot below. No Docker is launched.

function measurementPorts(options: { profile: DockerProfile; platform: string; resolveWorkspace: () => unknown; spawn: StructuredSpawn }) {
  return {
    measureRepositoryVolume(volumeId: string) {
      assertVolumeName(volumeId);
      return measureRepositoryVolume(volumeId, options.profile, options.spawn, (spec, limits) =>
        options.spawn('docker', runArguments({ ...spec, name: 'measurement-helper' }, options.platform, '', options.profile.imageDigest), limits),
      );
    },
  };
}

const PROFILE: DockerProfile = {
  profileId: 'measurement',
  image: 'runtime',
  imageDigest: `sha256:${'1'.repeat(64)}`,
  user: '1000:1000',
  readOnlyRootFilesystem: true,
  network: 'none',
  mounts: [],
  limits: { timeoutMs: 1000, maxOutputBytes: 4096, maxMemoryBytes: 268435456, maxCpuCores: 1, maxPids: 32 },
};
const FILES = [
  { path: 'z.txt', kind: 'regular', content: '' },
  { path: 'a.txt', kind: 'regular', content: 'YWJj' },
];
const TREE = 'sha256:30dec1b77da810620264d64f61991530cf1b47e09a9db35589a0edf189f452c9';
const OK: StructuredSpawnResult = { exitCode: 0, stdout: '', stderr: '', timedOut: false };
function setup(output: unknown = { version: 1, complete: true, entries: FILES }, inspect: Partial<StructuredSpawnResult> = {}, helper: Partial<StructuredSpawnResult> = {}, profile = PROFILE) {
  const calls: { args: readonly string[]; options: StructuredSpawnOptions }[] = [];
  const controller = measurementPorts({
    profile,
    platform: 'linux/amd64',
    resolveWorkspace: () => {
      throw new Error('resolver must not be consulted');
    },
    spawn: async (command, args, options) => {
      assert.equal(command, 'docker');
      calls.push({ args: [...args], options });
      if (args[0] === 'volume') return { ...OK, stdout: '[{"Name":"retained"}]', ...inspect };
      if (args[0] === 'rm') return OK;
      assert.equal(args[0], 'run');
      return { ...OK, stdout: typeof output === 'string' ? output : JSON.stringify(output), ...helper };
    },
  });
  return { controller, calls };
}

test('measurement does not populate an existing empty volume from image contents', async () => {
  // Controlled Docker copy-up model; the mount option is the public subprocess seam, not a real daemon witness.
  const volumeEntries: { path: string; kind: string; content: string }[] = [];
  const operations: string[] = [];
  const controller = measurementPorts({
    profile: PROFILE,
    platform: 'linux/amd64',
    resolveWorkspace: () => {
      throw new Error('forbidden resolver');
    },
    spawn: async (_command, args) => {
      operations.push(args[0] ?? '');
      if (args[0] === 'volume') return { ...OK, stdout: '[{"Name":"retained"}]' };
      assert.equal(args[0], 'run');
      const mount = args.find(arg => arg.startsWith('--mount='));
      if (!mount?.split(',').includes('volume-nocopy')) volumeEntries.push({ path: 'image-only.txt', kind: 'regular', content: 'aW1hZ2UgY29udGVudA==' });
      return { ...OK, stdout: JSON.stringify({ version: 1, complete: true, entries: volumeEntries }) };
    },
  });
  const measured = await controller.measureRepositoryVolume('retained');
  assert.deepEqual(volumeEntries, []);
  assert.deepEqual(measured.entries, []);
  assert.equal(measured.canonicalRevisionDigest, 'sha256:12ae32cb1ec02d01eda3581b127c1fee3b0dc53572ed6baf239721a03d82e126');
  assert.deepEqual(operations, ['volume', 'run']);
});

test('measures actual bytes without a workspace revision and returns sorted detached snapshots', async () => {
  const { controller, calls } = setup();
  const first = await controller.measureRepositoryVolume('retained');
  assert.equal(first.canonicalRevisionDigest, TREE);
  assert.deepEqual(first.entries, [
    { path: 'a.txt', kind: 'regular', content: Buffer.from('abc'), digest: 'sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' },
    { path: 'z.txt', kind: 'regular', content: Buffer.alloc(0), digest: 'sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' },
  ]);
  const bytes = first.entries[0]?.content;
  assert.ok(bytes instanceof Uint8Array);
  bytes[0] = 0;
  assert.equal((await controller.measureRepositoryVolume('retained')).canonicalRevisionDigest, TREE);
  assert.deepEqual(
    calls.map(c => c.args[0]),
    ['volume', 'run', 'volume', 'run'],
  );
});

test('unknown, failed, missing or ambiguous inspection refuses before helper launch with zero volume mutations', async () => {
  for (const inspect of [
    { exitCode: 1, stderr: 'No such volume: retained' },
    { exitCode: null },
    { timedOut: true },
    { truncated: true },
    { cancelled: true },
    { stdout: '' },
    { stdout: '[]' },
    { stdout: '[{"Name":"foreign"}]' },
    { stdout: '[{"Name":"retained"},{"Name":"retained"}]' },
    { stdout: 'secret-payload' },
  ]) {
    const { controller, calls } = setup(undefined, inspect);
    await assert.rejects(controller.measureRepositoryVolume('retained'), /^Error: VOLUME_MEASUREMENT_INSPECT_REFUSED$/);
    assert.deepEqual(
      calls.map(c => c.args),
      [['volume', 'inspect', 'retained']],
    );
  }
  const { controller, calls } = setup();
  assert.throws(() => controller.measureRepositoryVolume('../unsafe'), /INVALID_VOLUME_ID/);
  assert.deepEqual(calls, []);
});

test('strict complete manifests reject unsafe entries and encodings without exposing payloads or mutating volumes', async () => {
  const file = { path: 'a', kind: 'regular', content: 'YWJj' };
  const manifests: unknown[] = [
    null,
    [],
    {},
    'secret-payload',
    '{"entries":',
    { entries: FILES },
    { version: 1, complete: false, entries: FILES },
    { version: 2, complete: true, entries: FILES },
    { version: 1, complete: true, entries: FILES, extra: 'secret-payload' },
    ...[
      [file, file],
      [{ ...file, kind: 'symlink' }],
      [{ ...file, kind: 'directory-link' }],
      [{ ...file, kind: 'fifo' }],
      [{ ...file, content: '!!!!secret-payload' }],
      [{ ...file, content: 'YR==' }],
      [{ ...file, content: 'YWJj\n' }],
      [{ ...file, content: 12 }],
      [{ ...file, digest: 'forged' }],
      ...['../a', '/a', 'a/../b', 'a\\b', 'a\0b', 'a\nb', 'a//b', 'C:/a', '\ud800', 'e\u0301', 'a/'].map(path => [{ ...file, path }]),
      [file, { ...file, path: 'A' }],
      [file, { ...file, path: 'a/b' }],
      [
        { path: 'dir', kind: 'directory' },
        { ...file, path: 'DIR/a' },
      ],
      [{ ...file, path: 'dir/a' }], // A complete manifest includes its ancestor directories.
      [{ path: 'dir', kind: 'directory', content: '' }],
    ].map(entries => ({ version: 1, complete: true, entries })),
  ];
  for (const manifest of manifests) {
    const { controller, calls } = setup(manifest);
    await assert.rejects(controller.measureRepositoryVolume('retained'), /^Error: VOLUME_MEASUREMENT_INVALID$/);
    assert.deepEqual(
      calls.map(c => c.args[0]),
      ['volume', 'run'],
    );
  }
});

test('complete directory manifests and input order preserve the established file tree', async () => {
  const { controller } = setup({ version: 1, complete: true, entries: [{ path: 'empty', kind: 'directory' }, ...FILES.toReversed()] });
  assert.equal((await controller.measureRepositoryVolume('retained')).canonicalRevisionDigest, TREE);
});

test('helper failures and output limits refuse safely at the measurement boundary', async () => {
  for (const helper of [{ exitCode: 1 }, { timedOut: true }, { exitCode: null }, { truncated: true }, { cancelled: true }, { stdout: 'x'.repeat(4097) }, { stderr: 'x'.repeat(4097) }]) {
    const { controller, calls } = setup(undefined, {}, { stderr: 'secret-payload', ...helper });
    await assert.rejects(controller.measureRepositoryVolume('retained'), /^Error: VOLUME_MEASUREMENT_HELPER_FAILED$/);
    assert.deepEqual(
      calls.map(c => c.args[0]),
      ['volume', 'run'],
    );
  }
});

test('helper uses pinned read-only structured argv, finite output and bounded strict reads', async () => {
  const { controller, calls } = setup();
  await controller.measureRepositoryVolume('retained');
  const call = calls[1];
  assert.ok(call);
  for (const arg of [
    '--rm',
    '--network=none',
    '--read-only',
    '--user=1000:1000',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--platform=linux/amd64',
    '--memory=268435456',
    '--cpus=1',
    '--pids-limit=32',
    '--pull=never',
    '--mount=type=volume,source=retained,target=/workspace/repo,readonly,volume-nocopy',
    PROFILE.imageDigest,
  ])
    assert.ok(call.args.includes(arg), arg);
  assert.equal(call.args.filter(a => a.startsWith('--mount=')).length, 1);
  assert.equal(call.args.includes('-i'), false);
  assert.deepEqual(call.options, { timeoutMs: 1000, maxOutputBytes: 4096 });
  assert.deepEqual(call.args.slice(-3, -1), ['python3', '-c']);
  const script = call.args.at(-1) ?? '';
  // Inspect the trusted subprocess program at the declared spawn seam; this is not real Docker evidence.
  for (const guard of ['O_NOFOLLOW', 'O_NONBLOCK', 'fstat', 'S_ISREG', 'S_ISDIR', 'scandir', 'st_nlink', '8388608', '10000', '4096']) assert.ok(script.includes(guard), guard);
  assert.doesNotMatch(script, /handle\.read\(\)/);
});

test('entry, path and decoded input byte ceilings refuse rather than return a partial tree', async () => {
  const profile = { ...PROFILE, limits: { ...PROFILE.limits, maxOutputBytes: 32 * 1024 * 1024 } };
  for (const entries of [
    Array.from({ length: 10001 }, (_, index) => ({ path: `f${index}`, kind: 'directory' })),
    [{ path: 'a'.repeat(4097), kind: 'directory' }],
    [{ path: 'a', kind: 'regular', content: Buffer.alloc(8 * 1024 * 1024 + 1).toString('base64') }],
  ]) {
    const { controller, calls } = setup({ version: 1, complete: true, entries }, {}, {}, profile);
    await assert.rejects(controller.measureRepositoryVolume('retained'), /^Error: VOLUME_MEASUREMENT_INVALID$/);
    assert.deepEqual(
      calls.map(c => c.args[0]),
      ['volume', 'run'],
    );
    assert.equal(calls[1]?.options.maxOutputBytes, 16 * 1024 * 1024);
  }
});

test('inspect and helper exceptions are sanitized at the measurement boundary', async () => {
  for (const failAt of ['volume', 'run']) {
    const port = measurementPorts({
      profile: PROFILE,
      platform: 'linux/amd64',
      resolveWorkspace: () => undefined,
      spawn: async (_command, args) => {
        if (args[0] === failAt) throw Error('secret-payload');
        return { ...OK, stdout: '[{"Name":"retained"}]' };
      },
    });
    await assert.rejects(port.measureRepositoryVolume('retained'), error => error instanceof Error && !error.message.includes('secret-payload'));
  }
});

test('PR438 scoped snapshot retains the legacy read-only mount and refuses an unscoped call', { timeout: 10000 }, async () => {
  const root = await seedFixture();
  try {
    const profile = { ...PROFILE, profileId: FIXTURE_IMAGE.label, image: FIXTURE_IMAGE.base, imageDigest: FIXTURE_IMAGE.imageId };
    const store = openStore(root),
      substrate = createVolumeSpawn();
    const binding = { ...BINDING, daemon: { endpoint: 'unix:///run/uc03-controlled-runtime.sock', identity: 'controlled-runtime-daemon-01' } };
    const initialized = await initializeWorkspaceAuthority(store, binding);
    assert.equal(initialized.status, 'committed');
    if (initialized.status !== 'committed') throw Error('fixture');
    const host = createControlledDockerHost({ endpoint: binding.daemon.endpoint, daemonIdentity: binding.daemon.identity, namespace: 'measurement', spawn: substrate.spawn });
    const lifecycle = await createDockerOwnedLifecycle({ store, binding, recipient: initialized.handle, host, profile });
    assert.ok(isDockerOwnedLifecycle(lifecycle));
    const controller = new DockerLifecycleController({
      profile,
      platform: binding.platform,
      spawn: substrate.spawn,
      resolveWorkspace: () => ({ repoVolumeId: binding.resources.repoVolumeId as string, canonicalRevisionDigest: TREE }),
    });
    controller.installWorkspaceLifecycle(lifecycle);
    await lifecycle.withOperation('workspace-create', async scope => {
      await controller.createVolume(binding.resources.repoVolumeId as string, scope);
      await controller.createVolume(binding.resources.scratchVolumeId as string, scope);
      await controller.createAnchor(binding.workspaceId, scope);
    });
    const volume = substrate.volumes.get(binding.resources.repoVolumeId as string);
    assert.ok(volume);
    volume.set('a.txt', Buffer.from('abc'));
    volume.set('z.txt', Buffer.alloc(0));
    await assert.rejects(controller.getCanonicalSnapshot(binding.workspaceId), /WORKSPACE_AUTHORITY_REQUIRED/);
    const measured = await lifecycle.withOperation('snapshot', scope => controller.getCanonicalSnapshot(binding.workspaceId, scope));
    assert.equal(measured.canonicalRevisionDigest, TREE);
    const launch = substrate.calls.find(c => c.args.includes('--label=uc03.role=helper') && c.args.includes('create'));
    assert.ok(launch);
    assert.ok(launch.args.includes('--mount=type=volume,source=' + binding.resources.repoVolumeId + ',target=/workspace/repo,readonly'));
  } finally {
    removeFixture(root);
  }
});
