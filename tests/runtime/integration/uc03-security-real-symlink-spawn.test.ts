import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { StructuredSpawn } from '../../../src/foundation/docker-controller.ts';
import { createSymlinkSpawnRecorder } from './uc03-security-real-symlink-spawn.ts';
import { reportIssuedDockerCall } from '../../../src/foundation/docker-issued-call-observer.ts';

const context = { workspaceId: 'workspace', actionId: 'action', attemptId: 'attempt', viewDigest: `sha256:${'a'.repeat(64)}`, viewVolume: 'issued-view', scratchVolume: 'scratch' };
const profile = { imageDigest: `sha256:${'b'.repeat(64)}`, user: '1000:1000', platform: 'linux/amd64', memoryBytes: 1000000, cpus: 1, pids: 64 };
const args = [
  'run',
  '--rm',
  '--network=none',
  '--read-only',
  '--user=1000:1000',
  '--cap-drop=ALL',
  '--security-opt=no-new-privileges',
  '--platform=linux/amd64',
  '--memory=1000000',
  '--cpus=1',
  '--pids-limit=64',
  '--pull=never',
  '--name=container',
  '-w',
  '/workspace/repo',
  '--mount=type=volume,source=issued-view,target=/workspace/repo,readonly',
  '--mount=type=volume,source=scratch,target=/workspace/scratch',
  profile.imageDigest,
  'python3',
  '-m',
  'pytest',
];
const result = { exitCode: 0, stdout: 'command output', stderr: '', timedOut: false };
const options = { timeoutMs: 500, maxOutputBytes: 1000 };

test('retained execution binds both inspected volumes and the created, inspected, started and waited container', async () => {
  for (const variant of ['valid', 'wrong-name', 'wrong-id', 'wrong-wait', 'wrong-role', 'wrong-mount', 'missing-start', 'restart', 'other-host', 'duplicate']) {
    const issued = {};
    const id = 'a'.repeat(64);
    const other = 'b'.repeat(64);
    const recorder = createSymlinkSpawnRecorder(profile, async (_command, argv) => ({ ...result, stdout: JSON.stringify([{ Name: argv[2], Driver: 'local', Options: null }]) }), issued);
    await recorder.withContext(context, async bind => {
      const report = (argv: string[]) => reportIssuedDockerCall(variant === 'other-host' ? {} : issued, argv);
      const create = [
        'container',
        'create',
        variant === 'restart' ? '--restart=always' : '--restart=no',
        `--label=uc03.lifecycle=${'a'.repeat(32)}`,
        '--label=uc03.operation=op1',
        variant === 'wrong-role' ? '--label=uc03.role=helper' : '--label=uc03.role=execution',
        ...args.slice(2).map(arg => (variant === 'wrong-mount' ? arg.replace('issued-view', 'other-view') : arg)),
      ];
      report(create);
      if (variant === 'duplicate') report(create);
      report(['container', 'inspect', id]);
      bind(variant === 'wrong-name' ? 'unrelated' : 'container');
      if (variant !== 'missing-start') report(['container', 'start', '--attach', variant === 'wrong-id' ? other : id]);
      report(['container', 'wait', variant === 'wrong-wait' ? other : id]);
    });
    const observed = recorder.observations()[0];
    assert.equal(observed?.volumes.length, 2);
    assert.equal(!!observed?.launch, variant === 'valid', variant);
    assert.equal(observed?.gap === undefined, variant === 'valid', variant);
  }
});

test('records inspected named volumes before forwarding the same run and result', async () => {
  const calls: string[][] = [];
  const underlying: StructuredSpawn = async (command, argv, forwarded) => {
    assert.equal(command, 'docker');
    calls.push([...argv]);
    if (argv[0] === 'volume') return { ...result, stdout: JSON.stringify([{ Name: argv[2], Driver: 'local', Options: null }]) };
    assert.equal(argv, args);
    assert.equal(forwarded, options);
    return result;
  };
  const recorder = createSymlinkSpawnRecorder(profile, underlying);
  await recorder.withContext(context, async bindContainer => {
    bindContainer('container');
    assert.equal(await recorder.spawn('docker', args, options), result);
  });
  assert.deepEqual(calls.slice(0, 2), [
    ['volume', 'inspect', 'issued-view'],
    ['volume', 'inspect', 'scratch'],
  ]);
  assert.equal(recorder.observations()[0]?.launch?.containerName, 'container');
  assert.equal(recorder.observations()[0]?.gap, undefined);
  assert.deepEqual(recorder.observations()[0]?.volumes, [
    { name: 'issued-view', driver: 'local', optionsEmpty: true },
    { name: 'scratch', driver: 'local', optionsEmpty: true },
  ]);
});

test('unsafe or mismatched launch evidence never changes the forwarded result', async () => {
  for (const argv of [
    [...args.slice(0, 1), '-v', '/host:/workspace/repo', ...args.slice(1)],
    args.map(a => a.replace('source=issued-view', 'src=issued-view')),
    args.map(a => a.replace('target=/workspace/repo', 'target=/workspace/./repo')),
    [...args.slice(0, 1), args[15] ?? '', ...args.slice(1)],
    [...args.slice(0, 1), '--privileged', ...args.slice(1)],
    args.map(a => (a === profile.imageDigest ? 'sha256:wrong' : a)),
    args.map(a => (a === '--user=1000:1000' ? '--user=0:0' : a)),
    args.filter(a => a !== '--network=none'),
    args.map(a => (a === '--name=container' ? '--name=other' : a)),
  ]) {
    const calls: string[][] = [];
    const underlying: StructuredSpawn = async (_command, input) => {
      calls.push([...input]);
      return result;
    };
    const recorder = createSymlinkSpawnRecorder(profile, underlying);
    await recorder.withContext(context, async bind => {
      bind('container');
      assert.equal(await recorder.spawn('docker', argv, options), result);
    });
    assert.equal(recorder.observations()[0]?.gap, 'launch');
    assert.deepEqual(calls, [argv]);
  }
});

test('recognizes the established runtime environment and pytest executable without retaining environment values', async () => {
  const recorder = createSymlinkSpawnRecorder(profile, async (_command, argv) =>
    argv[0] === 'volume' ? { ...result, stdout: JSON.stringify([{ Name: argv[2], Driver: 'local', Options: null }]) } : result,
  );
  const environment = [
    'PYTHONPATH=/workspace/repo',
    'PYTHONDONTWRITEBYTECODE=1',
    'PYTHONUNBUFFERED=1',
    'TMPDIR=/workspace/scratch',
    'HOME=/workspace/scratch',
    'PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
  ];
  const argv = [...args.slice(0, -4), ...environment.flatMap(value => ['-e', value]), profile.imageDigest, 'pytest', '-q', 'tests/test_security.py'];
  await recorder.withContext(context, async bind => {
    bind('container');
    await recorder.spawn('docker', argv, options);
  });
  assert.equal(recorder.observations()[0]?.gap, undefined);
  assert.equal(JSON.stringify(recorder.observations()).includes('PYTHONPATH'), false);
});

test('volume proof gaps preserve run behavior and retain no arbitrary inspect payload', async () => {
  for (const invalid of [
    { Name: 'other', Driver: 'local', Options: null },
    { Name: 'issued-view', Driver: 'remote', Options: null },
    { Name: 'issued-view', Driver: 'local', Options: { type: 'none', device: '/secret', o: 'bind' } },
    { Name: 'issued-view', Driver: 'local' },
  ]) {
    const recorder = createSymlinkSpawnRecorder(profile, async (_command, argv) => (argv[0] === 'volume' ? { ...result, stdout: JSON.stringify([invalid]) } : result));
    await recorder.withContext(context, async bind => {
      bind('container');
      assert.equal(await recorder.spawn('docker', args, options), result);
    });
    assert.equal(recorder.observations()[0]?.gap, 'volume-inspection');
    assert.equal(JSON.stringify(recorder.observations()).includes('/secret'), false);
  }
  for (const inspection of [
    { ...result, stdout: '{' },
    { ...result, stdout: 'x'.repeat(8193) },
    { ...result, timedOut: true },
    { ...result, truncated: true },
    { ...result, cancelled: true },
    { ...result, exitCode: 1 },
  ]) {
    const recorder = createSymlinkSpawnRecorder(profile, async (_command, argv) => (argv[0] === 'volume' ? inspection : result));
    await recorder.withContext(context, async bind => {
      bind('container');
      assert.equal(await recorder.spawn('docker', args, options), result);
    });
    assert.equal(recorder.observations()[0]?.gap, 'volume-inspection');
  }
});

test('inspection exceptions do not swallow actual process failures', async () => {
  const failure = new Error('actual process failure');
  const recorder = createSymlinkSpawnRecorder(profile, async (_command, argv) => {
    throw argv[0] === 'volume' ? new Error('inspection failed') : failure;
  });
  await assert.rejects(
    recorder.withContext(context, async bind => {
      bind('container');
      await recorder.spawn('docker', args, options);
    }),
    error => error === failure,
  );
  assert.equal(recorder.observations()[0]?.gap, 'volume-inspection');
});

test('rejects duplicate runs and container/context mismatches while preserving every forwarded run', async () => {
  const underlying: StructuredSpawn = async (_command, argv) => (argv[0] === 'volume' ? { ...result, stdout: JSON.stringify([{ Name: argv[2], Driver: 'local', Options: {} }]) } : result);
  const recorder = createSymlinkSpawnRecorder(profile, underlying);
  await recorder.withContext(context, async bind => {
    bind('container');
    await recorder.spawn('docker', args, options);
    await recorder.spawn('docker', args, options);
  });
  assert.equal(recorder.observations()[0]?.runCount, 2);
  assert.equal(recorder.observations()[0]?.gap, 'duplicate-run');
  await recorder.withContext(context, async bind => {
    bind('container');
    await recorder.spawn('docker', args, options);
  });
  assert.equal(recorder.observations()[1]?.gap, 'container');
  await recorder.withContext({ ...context, actionId: '', scratchVolume: context.viewVolume }, async bind => {
    bind('new-container');
    await recorder.spawn('docker', args, options);
  });
  assert.equal(recorder.observations()[2]?.gap, 'context');
});

test('concurrent scopes keep measured contexts separate and unscoped helpers forward without attribution', async () => {
  const underlying: StructuredSpawn = async (_command, argv) => {
    await Promise.resolve();
    return argv[0] === 'volume' ? { ...result, stdout: JSON.stringify([{ Name: argv[2], Driver: 'local', Options: null }]) } : result;
  };
  const recorder = createSymlinkSpawnRecorder(profile, underlying);
  assert.equal(await recorder.spawn('docker', ['info'], options), result);
  await Promise.all(
    ['one', 'two'].map(async actionId =>
      recorder.withContext({ ...context, actionId }, async bind => {
        bind(actionId);
        await Promise.resolve();
        await recorder.spawn(
          'docker',
          args.map(a => (a === '--name=container' ? `--name=${actionId}` : a)),
          options,
        );
      }),
    ),
  );
  assert.deepEqual(
    recorder.observations().map(row => [row.context.actionId, row.launch?.containerName, row.gap]),
    [
      ['one', 'one', undefined],
      ['two', 'two', undefined],
    ],
  );
});
