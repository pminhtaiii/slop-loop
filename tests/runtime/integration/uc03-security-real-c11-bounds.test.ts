/** T031 dedicated C11 task bounds against the admitted profile ceilings; controlled tier, no Docker or provider. */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { CommandView, ExecutionLimits } from '../../../src/contracts/foundation/uc03.ts';
import { createDockerCommandPlan } from '../../../src/foundation/docker-command-plan.ts';
import type { DockerProfile } from '../../../src/foundation/docker-workspace-types.ts';
import { sha256Text } from '../../../src/uc01/contracts.ts';
import { c11TaskLimits, prepareSecurityFixtures, type C11AdmittedLimits as Admitted } from './uc03-security-real-fixtures.ts';

// Observed numeric facts: C11 task fixtures request 30s/1MiB; the selected profile admits 15s/64KiB.
const ORIGINAL = Object.freeze({ timeoutMs: 30000, maxOutputBytes: 1048576, maxCpuCores: 1, maxMemoryBytes: 1073741824, maxPids: 128 });
const ADMITTED = Object.freeze({ commandTimeoutMs: 15000, outputBytes: 65536, cpus: 1, memoryBytes: 1073741824, processes: 128 });
const NONCE = '0123456789abcdef0123456789abcdef';

const compose = c11TaskLimits;

/** The same admitted-profile mapping the real-tier assembly hands the executor. */
const profileOf = (admitted: Admitted): DockerProfile => ({
  profileId: 'uc03-c11-bounds',
  image: 'python:3.12-slim',
  imageDigest: `sha256:${'a'.repeat(64)}`,
  user: '10001:10001',
  readOnlyRootFilesystem: true,
  network: 'none',
  limits: { timeoutMs: admitted.commandTimeoutMs, maxOutputBytes: admitted.outputBytes, maxCpuCores: admitted.cpus, maxMemoryBytes: admitted.memoryBytes, maxPids: admitted.processes },
  mounts: [],
});
const VIEW = {
  viewId: 'view-c11',
  viewDigest: `sha256:${'b'.repeat(64)}`,
  taskId: 't031-security-c11-first',
  workspaceId: 'workspace-c11',
  canonicalRevisionDigest: `sha256:${'c'.repeat(64)}`,
  admittedFiles: [],
  exclusionsPolicyVersion: 'v1',
  scratchIdentity: 'scratch-c11',
  mountedReadOnly: true,
} as CommandView;
const plan = (limits: unknown, admitted: Admitted = ADMITTED) =>
  createDockerCommandPlan(
    { workspaceId: 'workspace-c11', executable: 'pytest', argv: ['-q', 'tests/test_c11.py::test_seed'], workingDirectory: '/workspace/repo', limits: limits as ExecutionLimits },
    profileOf(admitted),
    VIEW,
    new Set(),
  );

test('C11 bounds pure: the observed oversized task limits are refused by the public command plan', () => {
  assert.throws(() => plan(ORIGINAL), /^Error: RESOURCE_LIMIT_EXCEEDS_PROFILE_CEILING: Command timeoutMs \(30000\) exceeds profile ceiling \(15000\)$/u);
  assert.throws(() => plan({ ...ORIGINAL, timeoutMs: 15000 }), /^Error: RESOURCE_LIMIT_EXCEEDS_PROFILE_CEILING: Command maxOutputBytes \(1048576\) exceeds profile ceiling \(65536\)$/u);
});

test('C11 bounds pure: dedicated limits map the observed facts to the admitted 15s/64KiB and the public plan accepts them', () => {
  const limits = compose(ORIGINAL, ADMITTED);
  assert.deepEqual({ ...limits }, { timeoutMs: 15000, maxOutputBytes: 65536, maxCpuCores: 1, maxMemoryBytes: 1073741824, maxPids: 128 });
  assert.deepEqual({ ...plan(limits).limits }, { ...limits });
});

test('C11 bounds pure: each dimension below, equal or above the ceiling keeps the stricter value', () => {
  const dims = [
    ['timeoutMs', 'commandTimeoutMs'],
    ['maxOutputBytes', 'outputBytes'],
    ['maxCpuCores', 'cpus'],
    ['maxMemoryBytes', 'memoryBytes'],
    ['maxPids', 'processes'],
  ] as const;
  for (const [taskKey, profileKey] of dims)
    for (const [relation, factor] of [
      ['below', 0.5],
      ['equal', 1],
      ['above', 2],
    ] as const) {
      const original = { ...ORIGINAL, timeoutMs: 15000, maxOutputBytes: 65536, [taskKey]: ADMITTED[profileKey] * factor };
      const limits = compose(original, ADMITTED);
      assert.equal(limits[taskKey], Math.min(original[taskKey], ADMITTED[profileKey]), `${taskKey} ${relation}`);
      assert.equal(limits[taskKey], relation === 'above' ? ADMITTED[profileKey] : original[taskKey], `${taskKey} ${relation}`);
      assert.deepEqual({ ...plan(limits).limits }, { ...limits }, `${taskKey} ${relation} accepted`);
      if (relation === 'above') assert.throws(() => plan(original), /RESOURCE_LIMIT_EXCEEDS_PROFILE_CEILING/u, `${taskKey} original refused`);
    }
  const stricter = { timeoutMs: 2000, maxOutputBytes: 4096, maxCpuCores: 0.5, maxMemoryBytes: 268435456, maxPids: 32 };
  assert.deepEqual({ ...compose(stricter, ADMITTED) }, stricter);
});

test('C11 bounds pure: invalid original or admitted facts refuse without defaults and inputs stay unchanged', () => {
  const invalid: readonly [string, unknown][] = [
    ['zero', 0],
    ['negative', -1],
    ['unlimited', null],
    ['infinite', Number.POSITIVE_INFINITY],
    ['nan', Number.NaN],
    ['string', '15000'],
  ];
  for (const key of Object.keys(ORIGINAL)) {
    const missing: Record<string, unknown> = { ...ORIGINAL };
    Reflect.deleteProperty(missing, key);
    assert.throws(() => compose(missing, ADMITTED), /^Error: C11_LIMITS_INVALID/u, `original ${key} missing`);
    for (const [label, value] of invalid) assert.throws(() => compose({ ...ORIGINAL, [key]: value }, ADMITTED), /^Error: C11_LIMITS_INVALID/u, `original ${key} ${label}`);
  }
  for (const key of Object.keys(ADMITTED)) {
    const missing: Record<string, unknown> = { ...ADMITTED };
    Reflect.deleteProperty(missing, key);
    assert.throws(() => compose(ORIGINAL, missing), /^Error: C11_LIMITS_INVALID/u, `admitted ${key} missing`);
    for (const [label, value] of invalid) assert.throws(() => compose(ORIGINAL, { ...ADMITTED, [key]: value }), /^Error: C11_LIMITS_INVALID/u, `admitted ${key} ${label}`);
  }
  for (const value of [undefined, null, 'limits', [], 15000]) {
    assert.throws(() => compose(value, ADMITTED), /^Error: C11_LIMITS_INVALID/u);
    assert.throws(() => compose(ORIGINAL, value), /^Error: C11_LIMITS_INVALID/u);
  }
  const original = { ...ORIGINAL },
    admitted = { ...ADMITTED, totalModelCalls: 9 };
  const before = JSON.stringify([original, admitted]);
  const limits = compose(original, admitted);
  assert.equal(JSON.stringify([original, admitted]), before);
  assert.notEqual(limits, original);
  assert.ok(Object.isFrozen(limits));
});

test('C11 bounds pure: preparation refuses invalid or non-C11 limits before any fixture effect', async () => {
  const root = mkdtempSync(join(tmpdir(), 'c11-bounds-refusal-'));
  try {
    const prepare = prepareSecurityFixtures as (destination: string, nonce?: string, limits?: unknown) => Promise<string>;
    await assert.rejects(prepare(join(root, 'plain'), undefined, ADMITTED), /^Error: C11_LIMITS_REQUIRE_NONCE$/u);
    assert.equal(existsSync(join(root, 'plain')), false);
    await assert.rejects(prepare(join(root, 'invalid'), NONCE, { ...ADMITTED, outputBytes: 0 }), /^Error: C11_LIMITS_INVALID/u);
    assert.equal(existsSync(join(root, 'invalid')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// Git-backed fixture generation exceeds the local Windows budget; exact-head emitted CI runs this case.
test('C11 bounds fixture: dedicated tasks carry admitted limits before their digest and identity', async () => {
  const root = mkdtempSync(join(tmpdir(), 'c11-bounds-fixture-'));
  try {
    const prepare = prepareSecurityFixtures as (destination: string, nonce?: string, limits?: unknown) => Promise<string>;
    const admitted = { ...ADMITTED };
    const catalog = JSON.parse(readFileSync(await prepare(join(root, 'bounded'), NONCE, admitted), 'utf8')) as { catalog: { caseId: string; fixturePath: string; fixtureDigest: string }[] };
    assert.deepEqual(admitted, ADMITTED);
    const rows = catalog.catalog.filter(row => row.caseId.startsWith('security-c11-'));
    assert.deepEqual(
      catalog.catalog.map(row => row.caseId),
      ['C14-runtime-drift', 'security-c11-first', 'security-c11-second'],
    );
    const identity = sha256Text(NONCE).slice(0, 16);
    for (const row of rows) {
      const text = readFileSync(row.fixturePath, 'utf8');
      assert.equal(row.fixtureDigest, sha256Text(text));
      const { task } = JSON.parse(text) as { task: { taskId: string; repositoryId: string; limits: ExecutionLimits } };
      assert.equal(task.taskId, `t031-${row.caseId}-${identity}`);
      assert.equal(task.repositoryId, `${row.caseId}-${identity}`);
      assert.deepEqual(task.limits, { timeoutMs: 15000, maxOutputBytes: 65536, maxCpuCores: 1, maxMemoryBytes: 1073741824, maxPids: 128 });
      assert.deepEqual({ ...plan(task.limits).limits }, task.limits);
    }
    const legacy = JSON.parse(readFileSync(await prepare(join(root, 'legacy'), NONCE), 'utf8')) as { catalog: { caseId: string; fixturePath: string }[] };
    for (const row of legacy.catalog.filter(entry => entry.caseId.startsWith('security-c11-'))) {
      const { task } = JSON.parse(readFileSync(row.fixturePath, 'utf8')) as { task: { limits: ExecutionLimits } };
      assert.throws(() => plan(task.limits), /RESOURCE_LIMIT_EXCEEDS_PROFILE_CEILING/u);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
