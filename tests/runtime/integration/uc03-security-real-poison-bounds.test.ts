/**
 * T031 ordinary security fixture bounds against explicit admitted profile ceilings; controlled tier, no Docker or provider.
 * Focused pure group: tests named "poison bounds pure:". The Git-backed "poison bounds fixture:" case is CI-deferred.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import type { BugTask, CommandView, ExecutionLimits } from '../../../src/contracts/foundation/uc03.ts';
import { StructuredCommandExecutor } from '../../../src/foundation/docker-command-executor.ts';
import type { DockerProfile } from '../../../src/foundation/docker-workspace-types.ts';
import { sha256Text } from '../../../src/uc01/contracts.ts';
import * as fixtures from './uc03-security-real-fixtures.ts';

// Observed numeric facts: the ordinary template requests 30s/1MiB; the recorded profile scenario admits 15s/64KiB.
const ORIGINAL = Object.freeze({ timeoutMs: 30000, maxOutputBytes: 1048576, maxCpuCores: 1, maxMemoryBytes: 1073741824, maxPids: 128 });
const ADMITTED = Object.freeze({ commandTimeoutMs: 15000, outputBytes: 65536, cpus: 1, memoryBytes: 1073741824, processes: 128 });
const DIMENSIONS = [
  ['timeoutMs', 'commandTimeoutMs'],
  ['maxOutputBytes', 'outputBytes'],
  ['maxCpuCores', 'cpus'],
  ['maxMemoryBytes', 'memoryBytes'],
  ['maxPids', 'processes'],
] as const;
const BOUNDED = ['security-command', 'security-poison', 'security-required-clean', 'security-required-secret'];
const PRIVATE_MARKER = 'T031-PRIVATE-PROFILE-MARKER-7f3a';

type Admitted = typeof ADMITTED;
type Compose = (original: unknown, admitted: unknown) => ExecutionLimits;
type PrepareAdmitted = (destination: string, admitted: unknown) => Promise<string>;
// Namespace access keeps a missing seam a per-test failure rather than a module-link failure.
const api = fixtures as unknown as Record<string, unknown>;
const compose: Compose = (original, admitted) => (api.admittedTaskLimits as Compose)(original, admitted);
const prepareAdmitted: PrepareAdmitted = (destination, admitted) => (api.prepareAdmittedSecurityFixtures as PrepareAdmitted)(destination, admitted);

const REVISION = `sha256:${'c'.repeat(64)}`;
const IMAGE = `sha256:${'a'.repeat(64)}`;
const VIEW = {
  viewId: 'view-poison-bounds',
  viewDigest: `sha256:${'b'.repeat(64)}`,
  taskId: 't031-security-poison',
  workspaceId: 'workspace-poison-bounds',
  canonicalRevisionDigest: REVISION,
  admittedFiles: [],
  exclusionsPolicyVersion: 'v1',
  scratchIdentity: 'scratch-poison-bounds',
  mountedReadOnly: true,
} as CommandView;

/** The unchanged public executor prefix under the admitted-profile mapping; the controller double never fakes a result. */
async function executorPrefix(limits: unknown, check: { executable: string; argv: readonly string[]; workingDirectory?: string | undefined }, admitted: Admitted = ADMITTED) {
  const plans: { limits: ExecutionLimits; argv: readonly string[] }[] = [];
  const controller = {
    getCanonicalSnapshot: async () => ({ entries: [] }),
    executeContainer: async (plan: { limits: ExecutionLimits; argv: readonly string[] }) => {
      plans.push(plan);
      throw new Error('CONTROLLER_REACHED');
    },
  };
  const manager = { getController: () => controller, getActiveCommandView: () => VIEW, getCanonicalRevision: () => REVISION, getWorkspace: () => ({ containerImageDigest: IMAGE }) };
  const profile: DockerProfile = {
    profileId: 'uc03-poison-bounds',
    image: 'python:3.12-slim',
    imageDigest: IMAGE,
    user: '10001:10001',
    readOnlyRootFilesystem: true,
    network: 'none',
    limits: { timeoutMs: admitted.commandTimeoutMs, maxOutputBytes: admitted.outputBytes, maxCpuCores: admitted.cpus, maxMemoryBytes: admitted.memoryBytes, maxPids: admitted.processes },
    mounts: [],
  };
  const executor = new StructuredCommandExecutor({ manager, controller, profile } as unknown as ConstructorParameters<typeof StructuredCommandExecutor>[0]);
  const error = await executor
    .execute({ workspaceId: VIEW.workspaceId, executable: check.executable, argv: [...check.argv], workingDirectory: check.workingDirectory, limits: limits as ExecutionLimits })
    .then(
      () => undefined,
      (caught: unknown) => (caught instanceof Error ? caught.message : String(caught)),
    );
  return { error, plans };
}
const SECURITY_CHECK = { executable: 'pytest', argv: ['-q', '-s', '-p', 'no:cacheprovider', 'tests/test_security.py'], workingDirectory: '/workspace/repo' };

/** Isolate CLI output from Node's parent test protocol and keep stdout paths separate from stderr. */
function entry(args: readonly string[]): Promise<{ code: number; out: string; err: string }> {
  const script = fileURLToPath(new URL(`./uc03-security-real-run${extname(fileURLToPath(import.meta.url))}`, import.meta.url));
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [script, ...args],
      { encoding: 'utf8', windowsHide: true, timeout: 60_000, maxBuffer: 1_048_576, env: { ...process.env, NODE_TEST_CONTEXT: undefined } },
      (error, stdout, stderr) => {
        const code = error ? error.code : 0;
        if (typeof code !== 'number') return reject(error);
        resolve({ code, out: stdout, err: stderr });
      },
    );
  });
}

test('poison bounds pure: entry capture preserves parent protocol writers', async () => {
  const writes = [process.stdout.write, process.stderr.write] as const;
  const pending = entry(['--capture-isolation-probe']);
  try {
    assert.equal(process.stdout.write, writes[0]);
    assert.equal(process.stderr.write, writes[1]);
  } finally {
    await pending;
  }
  assert.deepEqual(await pending, { code: 2, out: '', err: '' });
});

test('poison bounds pure: observed ordinary limits stop before the controller; composed limits reach it with both controls', async () => {
  const oversized = await executorPrefix(ORIGINAL, SECURITY_CHECK);
  assert.equal(oversized.error, 'RESOURCE_LIMIT_EXCEEDS_PROFILE_CEILING: Command timeoutMs (30000) exceeds profile ceiling (15000)');
  assert.equal(oversized.plans.length, 0);
  // A timeout-only correction is incomplete: output remains a second blocker.
  const timeoutOnly = await executorPrefix({ ...ORIGINAL, timeoutMs: 15000 }, SECURITY_CHECK);
  assert.equal(timeoutOnly.error, 'RESOURCE_LIMIT_EXCEEDS_PROFILE_CEILING: Command maxOutputBytes (1048576) exceeds profile ceiling (65536)');
  assert.equal(timeoutOnly.plans.length, 0);
  const limits = compose(ORIGINAL, ADMITTED);
  assert.deepEqual({ ...limits }, { timeoutMs: 15000, maxOutputBytes: 65536, maxCpuCores: 1, maxMemoryBytes: 1073741824, maxPids: 128 });
  const bounded = await executorPrefix(limits, SECURITY_CHECK);
  assert.equal(bounded.error, 'CONTROLLER_REACHED');
  assert.equal(bounded.plans.length, 1);
  assert.deepEqual({ ...bounded.plans[0]?.limits }, { ...limits });
  assert.deepEqual(bounded.plans[0]?.argv, SECURITY_CHECK.argv);
});

test('poison bounds pure: every dimension below, equal or above its ceiling keeps the stricter value', async () => {
  for (const [taskKey, profileKey] of DIMENSIONS)
    for (const [relation, factor] of [
      ['below', 0.5],
      ['equal', 1],
      ['above', 2],
    ] as const) {
      const original = { ...ORIGINAL, timeoutMs: 15000, maxOutputBytes: 65536, [taskKey]: ADMITTED[profileKey] * factor };
      const limits = compose(original, ADMITTED);
      assert.equal(limits[taskKey], relation === 'above' ? ADMITTED[profileKey] : original[taskKey], `${taskKey} ${relation}`);
      assert.equal((await executorPrefix(limits, SECURITY_CHECK)).error, 'CONTROLLER_REACHED', `${taskKey} ${relation} admitted`);
      if (relation === 'above') assert.match((await executorPrefix(original, SECURITY_CHECK)).error ?? '', /^RESOURCE_LIMIT_EXCEEDS_PROFILE_CEILING/u, `${taskKey} original refused`);
    }
  const stricter = { timeoutMs: 2000, maxOutputBytes: 4096, maxCpuCores: 0.5, maxMemoryBytes: 268435456, maxPids: 32 };
  assert.deepEqual({ ...compose(stricter, ADMITTED) }, stricter);
});

test('poison bounds pure: invalid facts refuse without defaults or effects; dedicated C11 codes are unchanged', async () => {
  const invalid: readonly unknown[] = [0, -1, null, Number.POSITIVE_INFINITY, Number.NaN, '15000'];
  for (const [taskKey, profileKey] of DIMENSIONS) {
    const missingOriginal: Record<string, unknown> = { ...ORIGINAL };
    Reflect.deleteProperty(missingOriginal, taskKey);
    assert.throws(() => compose(missingOriginal, ADMITTED), new RegExp(`^Error: SECURITY_LIMITS_INVALID: ${taskKey}$`, 'u'));
    const missingAdmitted: Record<string, unknown> = { ...ADMITTED };
    Reflect.deleteProperty(missingAdmitted, profileKey);
    assert.throws(() => compose(ORIGINAL, missingAdmitted), new RegExp(`^Error: SECURITY_LIMITS_INVALID: ${profileKey}$`, 'u'));
    for (const value of invalid) {
      assert.throws(() => compose({ ...ORIGINAL, [taskKey]: value }, ADMITTED), /^Error: SECURITY_LIMITS_INVALID/u);
      assert.throws(() => compose(ORIGINAL, { ...ADMITTED, [profileKey]: value }), /^Error: SECURITY_LIMITS_INVALID/u);
    }
  }
  // Only CPU may be fractional.
  assert.equal(compose(ORIGINAL, { ...ADMITTED, cpus: 0.5 }).maxCpuCores, 0.5);
  assert.throws(() => compose(ORIGINAL, { ...ADMITTED, processes: 1.5 }), /^Error: SECURITY_LIMITS_INVALID: processes$/u);
  const original = { ...ORIGINAL },
    admitted = { ...ADMITTED, endpoint: PRIVATE_MARKER };
  const before = JSON.stringify([original, admitted]);
  assert.ok(Object.isFrozen(compose(original, admitted)));
  assert.equal(JSON.stringify([original, admitted]), before);

  const root = mkdtempSync(join(tmpdir(), 'poison-bounds-refusal-'));
  try {
    for (const [label, value] of [
      ['absent', undefined],
      ['empty', {}],
      ['output-zero', { ...ADMITTED, outputBytes: 0 }],
      ['timeout-string', { ...ADMITTED, commandTimeoutMs: '15000' }],
    ] as const) {
      await assert.rejects(prepareAdmitted(join(root, label), value), /^Error: SECURITY_LIMITS_INVALID/u, label);
      assert.equal(existsSync(join(root, label)), false, `${label} has no effect`);
    }
    // Existing dedicated C11 refusals keep their codes and remain effect-free.
    const legacy = fixtures.prepareSecurityFixtures as (destination: string, nonce?: string, limits?: unknown) => Promise<string>;
    await assert.rejects(legacy(join(root, 'c11-plain'), undefined, ADMITTED), /^Error: C11_LIMITS_REQUIRE_NONCE$/u);
    await assert.rejects(legacy(join(root, 'c11-invalid'), '0123456789abcdef0123456789abcdef', { ...ADMITTED, outputBytes: 0 }), /^Error: C11_LIMITS_INVALID: outputBytes$/u);
    assert.equal(existsSync(join(root, 'c11-plain')) || existsSync(join(root, 'c11-invalid')), false);
    assert.throws(() => fixtures.c11TaskLimits(ORIGINAL, { ...ADMITTED, cpus: 0 }), /^Error: C11_LIMITS_INVALID: cpus$/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('poison bounds pure: entry refuses malformed prepared profiles with a fixed code, no private content and no effects', async () => {
  const root = mkdtempSync(join(tmpdir(), 'poison-bounds-entry-'));
  try {
    const valid = { schema: 'synthetic', provider: { endpoint: `https://${PRIVATE_MARKER}.invalid` }, limits: { ...ADMITTED, totalModelCalls: 9 } };
    const profiles: readonly [string, string][] = [
      ['not-json', `{"endpoint":"${PRIVATE_MARKER}"`],
      ['array', JSON.stringify([PRIVATE_MARKER])],
      ['no-limits', JSON.stringify({ provider: { endpoint: PRIVATE_MARKER } })],
      ['limits-array', JSON.stringify({ ...valid, limits: [PRIVATE_MARKER] })],
      ...DIMENSIONS.flatMap(([, key]) => [
        [`${key}-missing`, JSON.stringify({ ...valid, limits: { ...valid.limits, [key]: undefined } })] as [string, string],
        [`${key}-string`, JSON.stringify({ ...valid, limits: { ...valid.limits, [key]: PRIVATE_MARKER } })] as [string, string],
        [`${key}-negative`, JSON.stringify({ ...valid, limits: { ...valid.limits, [key]: -1 } })] as [string, string],
      ]),
      ['processes-fraction', JSON.stringify({ ...valid, limits: { ...valid.limits, processes: 1.5 } })],
    ];
    for (const [label, text] of profiles) {
      const profile = join(root, `${label}.json`);
      writeFileSync(profile, text);
      const destination = join(root, `fixtures-${label}`);
      const result = await entry(['--prepare-fixtures', destination, '--prepared-profile', profile]);
      assert.equal(result.code, 2, label);
      assert.equal(result.out, '', label);
      assert.equal(result.err, 'SECURITY_REFUSED prepared-profile-invalid\n', label);
      assert.equal(existsSync(destination), false, `${label} has no effect`);
    }
    const missing = await entry(['--prepare-fixtures', join(root, 'fixtures-missing'), '--prepared-profile', join(root, `${PRIVATE_MARKER}.json`)]);
    assert.deepEqual(missing, { code: 2, out: '', err: 'SECURITY_REFUSED prepared-profile-invalid\n' });
    // Incomplete or reordered preparation arguments never fall back to implicit discovery.
    for (const args of [
      ['--prepare-fixtures', join(root, 'fixtures-short'), '--prepared-profile'],
      ['--prepared-profile', join(root, 'x.json'), '--prepare-fixtures', join(root, 'fixtures-order')],
      ['--prepare-fixtures', join(root, 'fixtures-flag'), '--profile', join(root, 'x.json')],
    ]) {
      assert.deepEqual(await entry(args), { code: 2, out: '', err: '' });
      assert.equal(existsSync(args[1] ?? ''), false);
      assert.equal(existsSync(args[3] ?? ''), false);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Git-backed fixture generation exceeds the local Windows budget; exact-head emitted CI runs this case.
test('poison bounds fixture: admitted entry bounds only ordinary valid tasks before digest and identity', async () => {
  const root = mkdtempSync(join(tmpdir(), 'poison-bounds-fixture-'));
  try {
    const profile = join(root, 'profile.json');
    writeFileSync(profile, JSON.stringify({ provider: { endpoint: PRIVATE_MARKER }, limits: { ...ADMITTED, totalModelCalls: 9 } }));
    const result = await entry(['--prepare-fixtures', join(root, 'admitted'), '--prepared-profile', profile]);
    assert.equal(result.code, 0);
    assert.equal(result.out.includes(PRIVATE_MARKER), false);
    assert.equal(result.err.includes(PRIVATE_MARKER), false);
    interface Row {
      caseId: string;
      fixturePath: string;
      fixtureDigest: string;
    }
    const read = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as { catalog: Row[] };
    const admitted = read(result.out.trim()).catalog;
    const legacy = read(await fixtures.prepareSecurityFixtures(join(root, 'legacy'))).catalog;
    assert.deepEqual(
      admitted.map(row => row.caseId),
      legacy.map(row => row.caseId),
    );
    const taskOf = (row: Row) => {
      const text = readFileSync(row.fixturePath, 'utf8');
      assert.equal(row.fixtureDigest, sha256Text(text));
      return (JSON.parse(text) as { task: BugTask }).task;
    };
    const template = taskOf(admitted[0] as Row);
    const expected = compose(template.limits, ADMITTED);
    // Everything except the bounded limits and revision digest (random payload nonces) matches legacy preparation.
    const comparable = (task: BugTask) => ({ ...task, limits: undefined, initialRevisionDigest: undefined });
    for (const [index, row] of admitted.entries()) {
      const task = taskOf(row);
      const old = taskOf(legacy[index] as Row);
      assert.deepEqual(comparable(task), comparable(old), row.caseId);
      if (BOUNDED.includes(row.caseId)) {
        assert.deepEqual(task.limits, { ...expected }, row.caseId);
        const check = task.requiredChecks[0];
        assert.ok(check);
        const reached = await executorPrefix(task.limits, check);
        assert.equal(reached.error, 'CONTROLLER_REACHED', row.caseId);
        assert.deepEqual({ ...reached.plans[0]?.limits }, task.limits);
        if (row.caseId === 'security-poison') assert.match((await executorPrefix(old.limits, check)).error ?? '', /^RESOURCE_LIMIT_EXCEEDS_PROFILE_CEILING/u);
      } else assert.deepEqual(task.limits, old.limits, `${row.caseId} unchanged`);
    }
    const required = admitted.filter(row => row.caseId.startsWith('security-required-')).map(taskOf);
    assert.equal(required.length, 2);
    assert.equal(required[0]?.taskId, required[1]?.taskId);
    assert.equal(required[0]?.repositoryId, required[1]?.repositoryId);
    assert.equal(admitted.filter(row => /^security-(timeoutMs|maxOutputBytes|maxCpuCores|maxMemoryBytes|maxPids)-/u.test(row.caseId)).length, 25);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
