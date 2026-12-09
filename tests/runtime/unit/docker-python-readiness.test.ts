/** Fixed prepared-pytest observation through a controlled structured spawn; no daemon or process. */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { StructuredSpawn, StructuredSpawnOptions, StructuredSpawnResult } from '../../../src/foundation/docker-controller.ts';
import {
  createPythonReadinessObserver,
  derivePythonReadinessBinding,
  isPythonReadinessCleanup,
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

test('fractional memory and process limits refuse before binding or spawning', () => {
  const { calls, spawn } = controlled({ stdout: json(PRESENT) });
  for (const limits of [
    { ...TARGET.limits, maxMemoryBytes: 0.5 },
    { ...TARGET.limits, maxMemoryBytes: 1.5 },
    { ...TARGET.limits, maxPids: 1.5 },
  ]) {
    assert.throws(() => createPythonReadinessObserver({ spawn, target: { ...TARGET, limits } }), /PYTHON_READINESS_TARGET_INVALID/u);
    assert.throws(() => derivePythonReadinessBinding({ ...TARGET, limits }), /PYTHON_READINESS_TARGET_INVALID/u);
  }
  assert.equal(calls.length, 0);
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
    // A killed client (timeout/cancellation) is followed by exactly one bounded owned-container cleanup.
    const killed = reasonCode === 'observation-timeout' || reasonCode === 'observation-cancelled';
    assert.equal(calls.length, killed ? 2 : 1);
    assert.equal(calls.filter(call => isPythonReadinessCleanup(call.args)).length, killed ? 1 : 0);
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

const ok = (stdout = ''): StructuredSpawnResult => ({ exitCode: 0, stdout, stderr: '', timedOut: false });
const nameOf = (args: readonly string[]) => args.find(arg => arg.startsWith('--name='))?.slice('--name='.length) ?? '';

test('each observation runs under a fresh exact owned name while the binding stays the derivable template digest', async () => {
  const { calls, spawn } = controlled({ stdout: json(PRESENT) });
  const observer = createPythonReadinessObserver({ spawn, target: TARGET });
  await observer.observe();
  await observer.observe();
  const [first, second] = calls.map(call => nameOf(call.args));
  assert.match(first ?? '', /^uc03-python-readiness-[a-f0-9]{32}$/u);
  assert.match(second ?? '', /^uc03-python-readiness-[a-f0-9]{32}$/u);
  assert.notEqual(first, second);
  // Independently derivable from the retained pin alone: no spawn, no per-observation name.
  assert.deepEqual(derivePythonReadinessBinding(TARGET), observer.binding);
  assert.deepEqual(derivePythonReadinessBinding({ ...TARGET, limits: { ...TARGET.limits } }), observer.binding);
  assert.notEqual(derivePythonReadinessBinding({ ...TARGET, limits: { ...TARGET.limits, maxPids: 8 } }).commandDigest, observer.binding.commandDigest);
  assert.throws(() => derivePythonReadinessBinding({ ...TARGET, imageId: 'python:3.12' }), /PYTHON_READINESS_TARGET_INVALID/u);
});

for (const [name, killed, reasonCode] of [
  ['timeout', { timedOut: true, exitCode: null }, 'observation-timeout'],
  ['cancellation', { cancelled: true, exitCode: null }, 'observation-cancelled'],
] as const)
  test(`${name} removes only the exact owned container, bounded and counted as cleanup`, async () => {
    const controller = new AbortController();
    const { calls, spawn } = controlled(async args => (isPythonReadinessCleanup(args) ? ok(`${args[2]}\n`) : { ...ok(), ...killed }));
    const observation = await createPythonReadinessObserver({ spawn, target: TARGET }).observe(controller.signal);
    assert.equal(calls.length, 2);
    const [run, cleanup] = calls;
    assert.ok(run && cleanup);
    assert.equal(isPythonReadinessObservation(run.args), true);
    assert.equal(isPythonReadinessCleanup(run.args), false);
    assert.equal(isPythonReadinessObservation(cleanup.args), false);
    assert.equal(cleanup.command, 'docker');
    assert.deepEqual(cleanup.args, ['rm', '--force', nameOf(run.args)]);
    assert.equal(cleanup.options.signal, undefined, 'cleanup never inherits the aborted caller signal');
    assert.ok(cleanup.options.timeoutMs > 0 && cleanup.options.timeoutMs <= 10_000);
    assert.deepEqual(observation, { status: 'unavailable', binding: observation.binding, reasonCode, cleanup: 'removed' });
  });

test('concurrent timeout cleanup debt blocks a launch after the initial pending check', async () => {
  let finishRun: ((result: StructuredSpawnResult) => void) | undefined;
  let finishCleanup: ((result: StructuredSpawnResult) => void) | undefined;
  let observations = 0;
  const spawn: StructuredSpawn = (_command, args) => {
    if (isPythonReadinessCleanup(args))
      return new Promise(resolve => {
        finishCleanup = resolve;
      });
    observations++;
    return observations === 1
      ? new Promise(resolve => {
          finishRun = resolve;
        })
      : Promise.resolve(ok(json(PRESENT)));
  };
  const observer = createPythonReadinessObserver({ spawn, target: TARGET });
  const first = observer.observe();
  await Promise.resolve();
  assert.ok(finishRun);
  finishRun({ ...ok(), timedOut: true, exitCode: null });
  const second = await observer.observe();
  assert.ok(finishCleanup);
  finishCleanup({ ...ok(), exitCode: 1 });
  await first;
  assert.deepEqual(second, { status: 'unavailable', binding: observer.binding, reasonCode: 'observation-cleanup-unconfirmed', cleanup: 'unconfirmed' });
  assert.equal(observations, 1);
});

test('arbitrary or reshaped removal commands are not recognised as owned cleanup', () => {
  assert.equal(isPythonReadinessCleanup(['rm', '--force', `uc03-python-readiness-${'a'.repeat(32)}`]), true);
  for (const args of [
    ['rm', '--force', 'some-other-container'],
    ['rm', '--force', `uc03-python-readiness-${'a'.repeat(31)}`],
    ['rm', `uc03-python-readiness-${'a'.repeat(32)}`],
    ['rm', '--force', `uc03-python-readiness-${'a'.repeat(32)}`, 'victim'],
    ['container', 'prune', '--force'],
  ])
    assert.equal(isPythonReadinessCleanup(args), false, args.join(' '));
});

for (const [name, cleanupResult] of [
  ['not-found', { exitCode: 1, stdout: '', stderr: 'Error: No such container' }],
  ['cleanup timeout', { exitCode: null, timedOut: true }],
  ['foreign echo', { exitCode: 0, stdout: 'other\n' }],
  ['cleanup spawn failure', new Error('SPAWN_FAILED')],
] as const)
  test(`unconfirmed cleanup (${name}) stays unavailable and blocks new observation containers until removal is confirmed`, async () => {
    let removal: 'unconfirmed' | 'removed' = 'unconfirmed';
    let killObservation = true;
    const { calls, spawn } = controlled(async args => {
      if (isPythonReadinessCleanup(args)) {
        if (removal === 'removed') return ok(`${args[2]}\n`);
        if (cleanupResult instanceof Error) throw cleanupResult;
        return { ...ok(), ...cleanupResult };
      }
      return killObservation ? { ...ok(), timedOut: true, exitCode: null } : ok(json(PRESENT));
    });
    const observer = createPythonReadinessObserver({ spawn, target: TARGET });
    const first = await observer.observe();
    assert.deepEqual(first, { status: 'unavailable', binding: observer.binding, reasonCode: 'observation-timeout', cleanup: 'unconfirmed' });
    const owned = nameOf(calls[0]?.args ?? []);

    // One not-found (or any unconfirmed result) never proves no late creation: retry the same exact name only.
    killObservation = false;
    const second = await observer.observe();
    assert.deepEqual(second, { status: 'unavailable', binding: observer.binding, reasonCode: 'observation-cleanup-unconfirmed', cleanup: 'unconfirmed' });
    assert.equal(calls.length, 3);
    assert.deepEqual(calls[2]?.args, ['rm', '--force', owned]);
    assert.equal(calls.filter(call => isPythonReadinessObservation(call.args)).length, 1, 'no new observation container while one is unaccounted for');

    removal = 'removed';
    const third = await observer.observe();
    assert.equal(third.status, 'present');
    assert.equal(calls.length, 5);
    assert.deepEqual(calls[3]?.args, ['rm', '--force', owned]);
    assert.equal(isPythonReadinessObservation(calls[4]?.args ?? []), true);
    assert.notEqual(nameOf(calls[4]?.args ?? []), owned);
  });
