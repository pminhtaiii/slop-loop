/** Fixed prepared-pytest observation through a controlled structured spawn; no daemon or process. */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { StructuredSpawnOptions, StructuredSpawnResult } from '../../../src/foundation/docker-controller.ts';
import {
  createPythonReadinessObserver,
  isPythonReadinessObservation,
  PYTHON_READINESS_OPTIONS,
  PYTHON_READINESS_VERSION,
  type PythonReadinessTarget,
} from '../../../src/foundation/docker-python-readiness.ts';

const IMAGE = `sha256:${'a'.repeat(64)}`;
const TARGET: PythonReadinessTarget = { imageId: IMAGE, platform: 'linux/amd64', user: '10001:10001', limits: { maxMemoryBytes: 536_870_912, maxCpuCores: 2, maxPids: 64 } };

const PRESENT = { v: PYTHON_READINESS_VERSION, python: '3.12.4', module: true, version: '8.3.2', script: true, scriptInterpreter: true };
const ABSENT = { v: PYTHON_READINESS_VERSION, python: '3.12.4', module: false, version: null, script: false, scriptInterpreter: false };

function controlled(result: Partial<StructuredSpawnResult> | Error | ((args: readonly string[]) => Promise<StructuredSpawnResult>)) {
  const calls: { command: string; args: readonly string[]; options: StructuredSpawnOptions }[] = [];
  const spawn = async (command: string, args: readonly string[], options: StructuredSpawnOptions): Promise<StructuredSpawnResult> => {
    calls.push({ command, args, options });
    if (result instanceof Error) throw result;
    if (typeof result === 'function') return result(args);
    return { exitCode: 0, stdout: '', stderr: '', timedOut: false, ...result };
  };
  return { calls, spawn };
}

const json = (value: unknown) => `${JSON.stringify(value)}\n`;

test('construction is effect-free and rejects unpinned or shell-bearing targets', () => {
  const { calls, spawn } = controlled({ stdout: json(PRESENT) });
  createPythonReadinessObserver({ spawn, target: TARGET });
  assert.equal(calls.length, 0);
  for (const bad of [
    { ...TARGET, imageId: 'python:3.12' },
    { ...TARGET, imageId: `${IMAGE};rm` },
    { ...TARGET, platform: 'linux amd64' },
    { ...TARGET, user: 'root;id' },
    { ...TARGET, limits: { ...TARGET.limits, maxPids: 0 } },
  ]) {
    assert.throws(() => createPythonReadinessObserver({ spawn, target: bad }), /PYTHON_READINESS_TARGET_INVALID/u);
  }
  assert.throws(() => createPythonReadinessObserver({ spawn: undefined as never, target: TARGET }), /PYTHON_READINESS_TARGET_INVALID/u);
});

test('present is one fixed isolated image-bound command with no repository, mount, shell, network or installer', async () => {
  const { calls, spawn } = controlled({ stdout: json(PRESENT) });
  const observer = createPythonReadinessObserver({ spawn, target: TARGET });
  const observation = await observer.observe();
  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.ok(call);
  assert.equal(call.command, 'docker');
  assert.deepEqual(call.options, { timeoutMs: PYTHON_READINESS_OPTIONS.timeoutMs, maxOutputBytes: PYTHON_READINESS_OPTIONS.maxOutputBytes });
  const { args } = call;
  assert.equal(args[0], 'run');
  for (const flag of ['--rm', '--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pull=never', '--user=10001:10001', '--platform=linux/amd64'])
    assert.ok(args.includes(flag), flag);
  // Fixed bounds never exceed the admitted profile ceilings.
  assert.ok(args.includes('--memory=268435456'));
  assert.ok(args.includes('--cpus=1'));
  assert.ok(args.includes('--pids-limit=32'));
  assert.ok(!args.some(arg => /^(?:--mount|-v|--volume|--tmpfs|--privileged|--env-file|-i)/u.test(arg)), 'no mounts, stdin or env files');
  assert.ok(!args.some(arg => /workspace|scratch|grading|private|credential|docker\.sock/iu.test(arg)), 'isolated from repository, scratch, grading and host');
  const imageAt = args.indexOf(IMAGE);
  assert.ok(imageAt > 0);
  assert.deepEqual(args.slice(imageAt + 1, imageAt + 4), ['python3', '-I', '-c']);
  assert.equal(args.length, imageAt + 5);
  const script = args.at(-1) ?? '';
  assert.doesNotMatch(script, /\b(?:pip|install|subprocess|urllib|socket|os\.system|import pytest)\b/u);
  assert.ok(!args.includes('pytest'), 'the observation never launches pytest itself');
  assert.equal(isPythonReadinessObservation(args), true);
  assert.equal(isPythonReadinessObservation(['run', '--rm', IMAGE, 'pytest', '-q']), false);

  assert.equal(observation.status, 'present');
  assert.ok(Object.isFrozen(observation) && Object.isFrozen(observation.binding));
  assert.deepEqual(observation.binding, observer.binding);
  assert.equal(observation.binding.imageId, IMAGE);
  assert.equal(observation.binding.interpreter, 'python3');
  assert.equal(observation.binding.package, 'pytest');
  assert.match(observation.binding.commandDigest, /^sha256:[a-f0-9]{64}$/u);
  if (observation.status === 'present') {
    assert.equal(observation.packageVersion, '8.3.2');
    assert.equal(observation.interpreterVersion, '3.12.4');
  }
});

test('the binding changes with the image, interpreter user and platform identity', () => {
  const { spawn } = controlled({ stdout: json(PRESENT) });
  const base = createPythonReadinessObserver({ spawn, target: TARGET }).binding.commandDigest;
  for (const changed of [
    { ...TARGET, imageId: `sha256:${'b'.repeat(64)}` },
    { ...TARGET, user: '1000:1000' },
    { ...TARGET, platform: 'linux/arm64' },
  ])
    assert.notEqual(createPythonReadinessObserver({ spawn, target: changed }).binding.commandDigest, base);
});

test('explicit absence requires a complete well-formed absent record', async () => {
  const { spawn } = controlled({ stdout: json(ABSENT) });
  const observation = await createPythonReadinessObserver({ spawn, target: TARGET }).observe();
  assert.equal(observation.status, 'absent');
  assert.equal('packageVersion' in observation, false);
});

const UNAVAILABLE_CASES: readonly [string, Partial<StructuredSpawnResult> | Error, string][] = [
  ['spawn failure', new Error('SPAWN_FAILED: secret /home/user/.docker/config.json'), 'observation-spawn-failed'],
  ['nonzero exit (python missing)', { exitCode: 127, stdout: '', stderr: 'exec: "python3": executable file not found' }, 'observation-exit'],
  ['nonzero exit after an absent-looking record', { exitCode: 1, stdout: json(ABSENT) }, 'observation-exit'],
  ['null exit', { exitCode: null, stdout: json(ABSENT) }, 'observation-exit'],
  ['timeout', { timedOut: true, exitCode: null, stdout: json(ABSENT) }, 'observation-timeout'],
  ['cancellation', { cancelled: true, exitCode: null, stdout: json(ABSENT) }, 'observation-cancelled'],
  ['truncation', { truncated: true, stdout: json(ABSENT) }, 'observation-truncated'],
  ['empty output', { stdout: '' }, 'observation-malformed'],
  ['non-JSON output', { stdout: 'ModuleNotFoundError: No module named pytest\n' }, 'observation-malformed'],
  ['two records', { stdout: `${json(ABSENT)}${json(ABSENT)}` }, 'observation-malformed'],
  ['foreign version tag', { stdout: json({ ...ABSENT, v: 'uc03-python-readiness/0' }) }, 'observation-malformed'],
  ['extra key', { stdout: json({ ...ABSENT, path: '/workspace/repo' }) }, 'observation-malformed'],
  ['missing key', { stdout: json({ v: PYTHON_READINESS_VERSION, python: '3.12.4', module: false, version: null, script: false }) }, 'observation-malformed'],
  ['wrong type', { stdout: json({ ...ABSENT, module: 'false' }) }, 'observation-malformed'],
  ['unsafe version text', { stdout: json({ ...PRESENT, version: '8.3.2; rm -rf /' }) }, 'observation-malformed'],
  ['oversized output', { stdout: `${' '.repeat(PYTHON_READINESS_OPTIONS.maxOutputBytes)}${json(ABSENT)}` }, 'observation-malformed'],
  ['module without console script', { stdout: json({ ...PRESENT, script: false, scriptInterpreter: false }) }, 'observation-inconsistent'],
  ['console script without module', { stdout: json({ ...ABSENT, script: true }) }, 'observation-inconsistent'],
  ['present without version', { stdout: json({ ...PRESENT, version: null }) }, 'observation-inconsistent'],
  ['absent with version', { stdout: json({ ...ABSENT, version: '8.3.2' }) }, 'observation-inconsistent'],
  ['interpreter mismatch', { stdout: json({ ...PRESENT, scriptInterpreter: false }) }, 'observation-inconsistent'],
];

for (const [name, result, reasonCode] of UNAVAILABLE_CASES)
  test(`${name} is unavailable, never absence`, async () => {
    const { calls, spawn } = controlled(result);
    const observation = await createPythonReadinessObserver({ spawn, target: TARGET }).observe();
    assert.equal(calls.length, 1);
    assert.equal(observation.status, 'unavailable');
    if (observation.status === 'unavailable') assert.equal(observation.reasonCode, reasonCode);
    // Passive and privacy-bounded: nothing from stderr, stdout or the thrown message is retained.
    assert.doesNotMatch(JSON.stringify(observation), /secret|config\.json|executable file|ModuleNotFound|workspace|rm -rf/u);
  });

test('an aborted caller signal makes no observation call', async () => {
  const { calls, spawn } = controlled({ stdout: json(PRESENT) });
  const controller = new AbortController();
  controller.abort();
  const observation = await createPythonReadinessObserver({ spawn, target: TARGET }).observe(controller.signal);
  assert.equal(calls.length, 0);
  assert.equal(observation.status, 'unavailable');
  if (observation.status === 'unavailable') assert.equal(observation.reasonCode, 'observation-cancelled');
});
