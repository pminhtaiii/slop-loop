import test from 'node:test';
import assert from 'node:assert/strict';
import { PINNED_SPAWN_ENV_ALLOWLIST, pinnedDockerSpawn, SPAWN_ENV_ALLOWLIST, structuredSpawn } from '../../../src/foundation/docker-spawn.ts';

const NODE = process.execPath;
const OPTS = { timeoutMs: 5_000, maxOutputBytes: 64 * 1024 };

test('each argv element reaches the child verbatim, with no shell parsing', async () => {
  const script = 'console.log(JSON.stringify(process.argv.slice(1)))';
  const values = ['a b', 'x; echo pwned', '$(whoami)', 'quote"d', 'line\nbreak'];
  const result = await structuredSpawn(NODE, ['-e', script, ...values], OPTS);

  assert.equal(result.exitCode, 0);
  assert.equal(result.timedOut, false);
  assert.deepEqual(JSON.parse(result.stdout), values);
});

test('a non-zero exit resolves with its exit code instead of throwing', async () => {
  const result = await structuredSpawn(NODE, ['-e', 'process.exit(3)'], OPTS);
  assert.equal(result.exitCode, 3);
  assert.equal(result.timedOut, false);
});

test('exceeding timeoutMs kills the child and resolves with timedOut', async () => {
  const started = Date.now();
  const result = await structuredSpawn(NODE, ['-e', 'setInterval(() => {}, 1000)'], { ...OPTS, timeoutMs: 300 });

  assert.equal(result.timedOut, true);
  assert.notEqual(result.exitCode, 0);
  assert.ok(Date.now() - started < 5_000);
});

test('a child that ignores SIGTERM is escalated to SIGKILL and still settles', { skip: process.platform === 'win32' }, async () => {
  // Node cannot catch SIGTERM on Windows: libuv maps it to TerminateProcess, so the escalation is untestable there.
  const started = Date.now();
  const script = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)";
  const result = await structuredSpawn(NODE, ['-e', script], { ...OPTS, timeoutMs: 200 });

  assert.equal(result.timedOut, true);
  assert.notEqual(result.exitCode, 0);
  assert.ok(Date.now() - started < 5_000);
});

test('a child exiting before reading a large stdin does not crash on EPIPE', async () => {
  const result = await structuredSpawn(NODE, ['-e', 'process.exit(0)'], { ...OPTS, stdin: 'x'.repeat(4 * 1024 * 1024) });
  assert.equal(result.exitCode, 0);
});

test('output beyond maxOutputBytes is capped on a UTF-8 boundary and flagged truncated', async () => {
  const script = "process.stdout.write('a'.repeat(90) + '€'.repeat(10)); process.stderr.write('e'.repeat(500))";
  const result = await structuredSpawn(NODE, ['-e', script], { ...OPTS, maxOutputBytes: 100 });

  assert.equal(result.truncated, true);
  assert.equal(result.stdout, `${'a'.repeat(90)}€€€`);
  assert.ok(Buffer.byteLength(result.stdout, 'utf8') <= 100);
  assert.equal(result.stderr, 'e'.repeat(100));
});

test('stdin is written and ended, and an absent stdin is closed rather than left open', async () => {
  const roundTrip = await structuredSpawn(NODE, ['-e', 'process.stdin.pipe(process.stdout)'], { ...OPTS, stdin: 'héllo\n' });
  assert.equal(roundTrip.stdout, 'héllo\n');

  const script = "process.stdin.resume(); process.stdin.on('end', () => process.stdout.write('eof'))";
  const closed = await structuredSpawn(NODE, ['-e', script], OPTS);
  assert.equal(closed.stdout, 'eof');
});

test('a nonexistent command rejects with a message naming it', async () => {
  const missing = 'slop-loop-definitely-not-a-command';
  await assert.rejects(structuredSpawn(missing, [], OPTS), new RegExp(`SPAWN_FAILED.*${missing}`));
});

test('the child environment is the minimal allowlist; parent secrets never reach it', async () => {
  const sentinel = 'sk-ant-SENTINEL-do-not-forward';
  process.env['ANTHROPIC_API_KEY'] = sentinel;
  process.env['SLOP_LOOP_UNRELATED_SECRET'] = sentinel;
  try {
    const script = 'process.stdout.write(JSON.stringify(process.env))';
    const result = await structuredSpawn(NODE, ['-e', script], OPTS);
    assert.equal(result.exitCode, 0);
    const childEnv: Record<string, string> = JSON.parse(result.stdout);

    // No key outside the allowlist arrives carrying a parent value; on POSIX nothing outside it arrives at all.
    const allowed = new Set<string>(SPAWN_ENV_ALLOWLIST);
    for (const [key, value] of Object.entries(childEnv)) {
      if (allowed.has(key)) continue;
      assert.notEqual(value, sentinel, `secret '${key}' reached the child`);
    }
    if (process.platform !== 'win32') {
      assert.deepEqual(
        Object.keys(childEnv).filter(key => !allowed.has(key)),
        [],
      );
    }
    assert.equal(JSON.stringify(childEnv).includes(sentinel), false, 'a synthetic parent secret must never reach the child');

    // The allowlist is present in the parent here, so the values it names are forwarded.
    assert.ok(
      SPAWN_ENV_ALLOWLIST.some(key => childEnv[key] !== undefined),
      'allowlisted parent values are forwarded',
    );
    assert.equal(childEnv['PATH'], process.env['PATH']);
  } finally {
    delete process.env['ANTHROPIC_API_KEY'];
    delete process.env['SLOP_LOOP_UNRELATED_SECRET'];
  }
});

test('the allowlist is exactly the minimal docker/host set', () => {
  assert.deepEqual([...SPAWN_ENV_ALLOWLIST].sort(), ['DOCKER_CONFIG', 'DOCKER_HOST', 'HOME', 'PATH', 'SystemRoot', 'TEMP', 'TMP', 'USERPROFILE']);
});

test('T032B host-config: the pinned spawn never forwards hostile inherited Docker host, context or config selectors', async () => {
  const hostile = { DOCKER_HOST: 'tcp://203.0.113.9:2375', DOCKER_CONTEXT: 'hostile', DOCKER_CONFIG: '/tmp/hostile-config' };
  const saved = Object.fromEntries(Object.keys(hostile).map(key => [key, process.env[key]]));
  Object.assign(process.env, hostile);
  try {
    const script = 'console.log(JSON.stringify([process.env.DOCKER_HOST ?? null, process.env.DOCKER_CONTEXT ?? null, process.env.DOCKER_CONFIG ?? null]))';
    const pinned = await pinnedDockerSpawn(NODE, ['-e', script], OPTS);
    assert.deepEqual(JSON.parse(pinned.stdout), [null, null, null]);
    const legacy = await structuredSpawn(NODE, ['-e', script], OPTS);
    assert.deepEqual(JSON.parse(legacy.stdout), [hostile.DOCKER_HOST, null, hostile.DOCKER_CONFIG]);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) Reflect.deleteProperty(process.env, key);
      else process.env[key] = value;
    }
  }
  assert.deepEqual(
    PINNED_SPAWN_ENV_ALLOWLIST.filter(key => key.startsWith('DOCKER')),
    [],
  );
  assert.ok(SPAWN_ENV_ALLOWLIST.includes('DOCKER_HOST'));
});

import { pinnedExecutionResult } from '../../../src/foundation/docker-spawn.ts';

test('settled rejected start cannot become success from wait zero; output truncation preserves known launch', { timeout: 5000 }, () => {
  const start = { exitCode: 125, stdout: '', stderr: 'start rejected', timedOut: false };
  const waited = { exitCode: 0, stdout: '0\n', stderr: '', timedOut: false };
  assert.equal(pinnedExecutionResult(start, waited, 12).exitCode, 125);
  assert.equal(pinnedExecutionResult({ ...start, exitCode: null }, waited, 12).exitCode, null);
  assert.equal(pinnedExecutionResult({ ...start, exitCode: 0, truncated: true }, waited, 12).exitCode, 0);
  assert.equal(pinnedExecutionResult({ ...start, exitCode: 0, truncated: true }, waited, 12).truncated, true);
  assert.equal(pinnedExecutionResult(start, waited, 12).durationMs, 12);
});
