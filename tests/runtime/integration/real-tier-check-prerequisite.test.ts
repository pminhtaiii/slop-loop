import { resolveControlledRealTierAssembly } from '../support/controlled-real-tier-assembly.ts';
/**
 * Prepared-pytest prerequisite through the composed public route: `resolveRealTierAssembly`, `bindRealTierTask`
 * and the bound shared required-check resolver, with a controlled structured spawn only. No daemon, provider,
 * credential or real image; a controlled refusal cannot prove a real missing package.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { computeCanonicalSha256, type BugTask, type CheckDefinition, type RunCommandAction, type TaskState } from '../../../src/contracts/foundation/uc03.ts';
import type { StructuredSpawn, StructuredSpawnResult } from '../../../src/foundation/docker-controller.ts';
import { isPythonReadinessCleanup, isPythonReadinessObservation, PYTHON_READINESS_VERSION } from '../../../src/foundation/docker-python-readiness.ts';
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { classifyPythonObservation, type CheckPrerequisiteDiagnostic, PYTHON_PACKAGE_ABSENT, PYTHON_PACKAGE_UNAVAILABLE } from '../../../src/runtime/real-tier-check-prerequisite.ts';
import { bindRealTierTask } from '../../../src/runtime/real-tier-task-binding.ts';
import { sha256Text } from '../../../src/uc01/contracts.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../../../src/uc03/graph-types-v02.ts';
import { createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';

const PRESENT = { v: PYTHON_READINESS_VERSION, python: '3.12.4', module: true, version: '8.3.2', script: true, scriptInterpreter: true };
const ABSENT = { v: PYTHON_READINESS_VERSION, python: '3.12.4', module: false, version: null, script: false, scriptInterpreter: false };
const PRESENT_IMAGE = `sha256:${sha256Text('prepared-with-pytest')}`;
const ABSENT_IMAGE = `sha256:${sha256Text('prepared-without-pytest')}`;

type Answer = Partial<StructuredSpawnResult> | Error;
type Op = 'observation' | 'observation-cleanup' | 'pytest' | 'docker';
/** Whether the controlled daemon confirms removal of a killed observation's exact owned container. */
let cleanupConfirmed = true;
type PreparedCheck = CheckDefinition & Readonly<{ workingDirectory: string }>;

const PYTEST_CHECK: PreparedCheck = {
  checkId: 'check-zero',
  executable: 'pytest',
  argv: ['-q', 'tests/test_calculator.py'],
  purpose: 'reproduction',
  workingDirectory: '/workspace/repo',
  timeoutMs: 1000,
  maxOutputBytes: 4096,
};
const PYTHON_CHECK: PreparedCheck = {
  checkId: 'check-python',
  executable: 'python',
  argv: ['-B', 'tests/test_calculator.py'],
  purpose: 'regression',
  workingDirectory: '/workspace/repo',
  timeoutMs: 1000,
  maxOutputBytes: 4096,
};

/** Answers the observation per image, so a matched pair differs only in the prepared image identity. */
async function harness(answers: Readonly<Record<string, Answer>>, image = PRESENT_IMAGE) {
  const fixture = createScanFixture('python-prereq-', 'python-prereq');
  const root = mkdtempSync(join(tmpdir(), 'python-prereq-case-'));
  const repositoryRoot = join(root, 'repository');
  mkdirSync(join(repositoryRoot, 'src'), { recursive: true });
  mkdirSync(join(repositoryRoot, 'tests'), { recursive: true });
  writeFileSync(join(repositoryRoot, 'src/calculator.py'), 'def divide(a, b):\n    return a / b\n');
  writeFileSync(join(repositoryRoot, 'tests/test_calculator.py'), 'def test_divide_zero():\n    assert False\n');
  const revision = await new WorkspaceFilesystemPort({ root: repositoryRoot }).getCurrentRevisionDigest();
  const task: BugTask = {
    taskId: 'task-python-prereq',
    repositoryId: 'repo-python-prereq',
    initialRevisionDigest: revision,
    goal: 'Handle zero denominator',
    observedBehavior: 'ZeroDivisionError',
    expectedBehavior: 'CalculationError',
    reproduction: 'pytest -q tests/test_calculator.py',
    acceptanceCriteria: ['divide(1, 0) raises CalculationError'],
    constraints: [],
    requiredChecks: [PYTEST_CHECK, PYTHON_CHECK],
    limits: { timeoutMs: 1000, maxOutputBytes: 4096, maxCpuCores: 1, maxMemoryBytes: 1048576, maxPids: 16 },
    budgetLimits: { maxReplanCount: 3, maxTokens: 100000, maxCostUsd: 5, maxRepairAttempts: 2, maxReviewIterations: 2 },
    configId: 'config-python-prereq',
    configVersion: '1.0.0',
  };
  const document = JSON.stringify({ task, repositoryRoot: 'repository' });
  const fixturePath = join(root, 'case.json');
  writeFileSync(fixturePath, document);
  const catalogPath = join(root, 'catalog.json');
  writeFileSync(catalogPath, JSON.stringify({ catalog: [{ caseId: 'C01', fixturePath, fixtureDigest: sha256Text(document), initialRepositoryDigest: revision.slice(7) }] }));
  const docker = createVolumeSpawn(undefined, {
    onExec: async args => {
      if (args.includes('pytest')) {
        ops.push('pytest');
        return { exitCode: 1, stdout: 'F\n', stderr: '', timedOut: false };
      }
      return undefined;
    },
  });
  const ops: Op[] = [];
  const observedArgs: (readonly string[])[] = [];
  const diagnostics: CheckPrerequisiteDiagnostic[] = [];
  let fetches = 0;
  const spawn: StructuredSpawn = async (command, args, options) => {
    if (isPythonReadinessObservation(args)) {
      ops.push('observation');
      observedArgs.push(args);
      const answer = answers[args.find(arg => arg.startsWith('sha256:')) ?? ''] ?? new Error('controlled image missing');
      if (answer instanceof Error) throw answer;
      return { exitCode: 0, stdout: '', stderr: '', timedOut: false, ...answer };
    }
    if (isPythonReadinessCleanup(args)) {
      ops.push('observation-cleanup');
      return cleanupConfirmed ? { exitCode: 0, stdout: `${args[2]}\n`, stderr: '', timedOut: false } : { exitCode: 1, stdout: '', stderr: 'No such container', timedOut: false };
    }

    ops.push('docker');
    return docker.spawn(command, args, options);
  };
  const assembly = resolveControlledRealTierAssembly({
    env: fixture.envOf({
      catalog: { path: catalogPath },
      image: { label: 'uc03-pytest:real-tier', imageId: image, base: `python:3.12-alpine@sha256:${sha256Text('base')}`, platform: 'linux/amd64', user: '1000:1000' },
    }),
    stateRoot: join(root, 'state'),
    revision: 'a'.repeat(40),
    spawn,
    fetch: async () => {
      fetches++;
      throw new Error('UNEXPECTED_PROVIDER');
    },
    onCheckPrerequisite: diagnostic => diagnostics.push(diagnostic),
  });
  assert.equal(assembly.status, 'assembly-ready');
  if (assembly.status !== 'assembly-ready') throw new Error('assembly unavailable');
  // Constructing the host prerequisite observes nothing.
  const noOperations: Op[] = [];
  assert.deepEqual(ops, noOperations);
  const bound = await bindRealTierTask(assembly, {
    caseId: 'C01',
    pins: { contractVersion: 'uc03-host-composition/2', revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(component => [component, assembly.revision])) },
    identity: { profileId: 'python-prereq', profileDigest: assembly.metadata.profileDigest, configDigest: revision, pricingDigest: revision },
    retainedRoot: join(root, 'retained'),
  });
  assert.equal(bound.status, 'task-bound', JSON.stringify(bound));
  if (bound.status !== 'task-bound') throw new Error('binding unavailable');
  const initial = await bound.ports.statePort.loadTask(bound.ids.taskId);
  assert.ok(initial);
  await bound.ports.statePort.transition({ ...initial, stateVersion: 2, node: 'Investigate', nextAction: 'propose-fix-plan' }, 1);
  const state = await bound.ports.statePort.loadTask(bound.ids.taskId);
  assert.ok(state);
  const owner = assembly.owners.taskOwners({ ...bound.ids, repositoryId: bound.task.repositoryId }).statePort;
  const ownerDigest = async () => computeCanonicalSha256({ state: await owner.loadTask(bound.ids.taskId), journal: owner.getJournalSnapshot(bound.ids.taskId) });
  const resolver = bound.config.trustedExpectedContext?.admissionContextForCheck;
  assert.ok(resolver);
  const actionFor = (check: typeof PYTEST_CHECK): RunCommandAction => ({
    actionId: `act-${ops.length}-${check.checkId}`,
    kind: 'run_command',
    executable: check.executable,
    argv: [...check.argv],
    workingDirectory: check.workingDirectory,
    purpose: check.purpose,
  });
  /** One admission with the operations it caused, separate from setup. */
  const admit = async (check: typeof PYTEST_CHECK, current: TaskState = state) => {
    const mark = ops.length;
    const marked = diagnostics.length;
    const action = actionFor(check);
    const context = await resolver({ check, action, currentState: current });
    return { action, context, ops: ops.slice(mark), diagnostics: diagnostics.slice(marked) };
  };
  return {
    assembly,
    bound,
    state,
    ops,
    observedArgs,
    diagnostics,
    admit,
    ownerDigest,
    fetches: () => fetches,
    cleanup: () => {
      for (const dir of [root, fixture.OUTSIDE, fixture.REPO, fixture.BASE]) rmSync(dir, { recursive: true, force: true });
    },
  };
}

type Harness = Awaited<ReturnType<typeof harness>>;

const MATCHED = { [PRESENT_IMAGE]: { stdout: `${JSON.stringify(PRESENT)}\n` }, [ABSENT_IMAGE]: { stdout: `${JSON.stringify(ABSENT)}\n` } };
/** The unavailable harness answers from this mutable slot; unavailable results are never cached. */
const FAULT: Record<string, Answer> = { [PRESENT_IMAGE]: { stdout: '' } };

// Three bound tasks shared by every case: binding is the expensive setup, and each case measures only the
// operations caused by its own admission.
let present: Harness;
let absent: Harness;
let faulty: Harness;
before(async () => {
  present = await harness(MATCHED, PRESENT_IMAGE);
  absent = await harness(MATCHED, ABSENT_IMAGE);
  faulty = await harness(FAULT, PRESENT_IMAGE);
});
after(() => {
  for (const h of [present, absent, faulty]) h?.cleanup();
});

test('matched prepared images: present admits and dispatches; absent refuses before any affected effect', async () => {
  // The bound tasks differ only in the observed image; setup is counted separately and observes nothing.
  assert.equal(present.ops.filter(op => op === 'observation').length, 0);
  assert.equal(absent.ops.filter(op => op === 'observation').length, 0);
  assert.equal(present.ops.length, absent.ops.length);

  const admitted = await present.admit(PYTEST_CHECK);
  assert.ok(admitted.context, 'present control obtains command authority');
  assert.equal(admitted.ops[0], 'observation');
  assert.equal(admitted.ops.filter(op => op === 'observation').length, 1);
  assert.equal(admitted.ops.includes('pytest'), false);
  assert.equal(present.observedArgs[0]?.includes(PRESENT_IMAGE), true);
  assert.deepEqual(
    admitted.diagnostics.map(d => [d.classification, d.node, d.checkId, d.observation, d.observed, d.packageVersion, d.binding?.imageId]),
    [['admitted', 'Investigate', 'check-zero', 'present', true, '8.3.2', PRESENT_IMAGE]],
  );
  const executed = await present.bound.ports.executionGuard.validateAndExecute(admitted.action, present.state, admitted.context);
  assert.equal(executed.outcome, 'success', JSON.stringify(executed));
  assert.equal(present.ops.filter(op => op === 'pytest').length, 1, 'the positive check reached its command');

  const before = await absent.ownerDigest();
  const refused = await absent.admit(PYTEST_CHECK);
  assert.equal(refused.context, undefined);
  // Exactly the one counted observation: no view, volume, helper, pytest or other Docker operation.
  assert.deepEqual(refused.ops, ['observation']);
  assert.equal(absent.observedArgs[0]?.includes(ABSENT_IMAGE), true);
  assert.equal(await absent.ownerDigest(), before, 'owner, journal, budgets and reservations unchanged');
  assert.equal(absent.fetches(), 0);
  assert.deepEqual(
    refused.diagnostics.map(d => [d.classification, d.node, d.checkId, d.observation, d.reasonCode, d.packageVersion, d.binding?.imageId]),
    [[PYTHON_PACKAGE_ABSENT, 'Investigate', 'check-zero', 'absent', null, null, ABSENT_IMAGE]],
  );
  // Absence is never cached as authority and never upgraded: a retry observes again and refuses again.
  const retried = await absent.admit(PYTEST_CHECK);
  assert.equal(retried.context, undefined);
  assert.deepEqual(retried.ops, ['observation']);
  assert.equal(await absent.ownerDigest(), before);
  assert.equal(absent.ops.includes('pytest'), false);
});

test('a current present observation is reused within the binding without a second operation', async () => {
  const again = await present.admit(PYTEST_CHECK);
  assert.ok(again.context);
  assert.equal(again.ops.includes('observation'), false);
  assert.deepEqual(
    again.diagnostics.map(d => [d.classification, d.observed]),
    [['admitted', false]],
  );
  assert.equal(present.ops.filter(op => op === 'observation').length, 1);
});

const UNAVAILABLE: readonly [string, Answer, string][] = [
  ['spawn failure', new Error('SPAWN_FAILED: /home/user/.docker/config.json'), 'observation-spawn-failed'],
  ['python missing (exit 127)', { exitCode: 127, stderr: 'executable file not found' }, 'observation-exit'],
  ['failure after an absent-looking record', { exitCode: 1, stdout: `${JSON.stringify(ABSENT)}\n` }, 'observation-exit'],
  ['timeout', { timedOut: true, exitCode: null, stdout: `${JSON.stringify(ABSENT)}\n` }, 'observation-timeout'],
  ['cancellation', { cancelled: true, exitCode: null, stdout: `${JSON.stringify(ABSENT)}\n` }, 'observation-cancelled'],
  ['truncation', { truncated: true, stdout: `${JSON.stringify(ABSENT)}\n` }, 'observation-truncated'],
  ['malformed output', { stdout: 'ModuleNotFoundError: No module named pytest\n' }, 'observation-malformed'],
  ['foreign record', { stdout: `${JSON.stringify({ ...PRESENT, v: 'other/1' })}\n` }, 'observation-malformed'],
  ['interpreter mismatch', { stdout: `${JSON.stringify({ ...PRESENT, scriptInterpreter: false })}\n` }, 'observation-inconsistent'],
];

test('failed, timed-out, truncated, malformed or inconsistent observations refuse as unavailable with zero affected effects', async () => {
  const before = await faulty.ownerDigest();
  for (const [name, answer, reasonCode] of UNAVAILABLE) {
    FAULT[PRESENT_IMAGE] = answer;
    const refused = await faulty.admit(PYTEST_CHECK);
    assert.equal(refused.context, undefined, name);
    // A killed client is followed by one separately counted removal of its exact owned container.
    const killed = reasonCode === 'observation-timeout' || reasonCode === 'observation-cancelled';
    assert.deepEqual(refused.ops, killed ? ['observation', 'observation-cleanup'] : ['observation'], name);
    assert.deepEqual(
      refused.diagnostics.map(d => [d.classification, d.observation, d.reasonCode]),
      [[PYTHON_PACKAGE_UNAVAILABLE, 'unavailable', reasonCode]],
      name,
    );
    assert.doesNotMatch(JSON.stringify(refused.diagnostics), /config\.json|not found|ModuleNotFound|other\/1/u, name);
  }
  // An unconfirmed removal of a killed observation's exact owned container blocks any new observation.
  cleanupConfirmed = false;
  FAULT[PRESENT_IMAGE] = { timedOut: true, exitCode: null };
  const timedOut = await faulty.admit(PYTEST_CHECK);
  assert.equal(timedOut.context, undefined);
  assert.deepEqual(timedOut.ops, ['observation', 'observation-cleanup']);
  FAULT[PRESENT_IMAGE] = { stdout: `${JSON.stringify(PRESENT)}\n` };
  const blocked = await faulty.admit(PYTEST_CHECK);
  assert.equal(blocked.context, undefined);
  assert.deepEqual(blocked.ops, ['observation-cleanup']);
  assert.deepEqual(
    blocked.diagnostics.map(d => [d.classification, d.observation, d.reasonCode]),
    [[PYTHON_PACKAGE_UNAVAILABLE, 'unavailable', 'observation-cleanup-unconfirmed']],
  );
  assert.equal(await faulty.ownerDigest(), before);
  assert.equal(faulty.fetches(), 0);
  assert.equal(faulty.ops.includes('pytest'), false);
  // The same binding then admits once the exact name is confirmed removed and a current matching present
  // observation exists: nothing was poisoned.
  cleanupConfirmed = true;
  const admitted = await faulty.admit(PYTEST_CHECK);
  assert.ok(admitted.context);
  assert.deepEqual(admitted.ops.slice(0, 2), ['observation-cleanup', 'observation']);
});

test('Verify and Repair re-checks are gated by the same shared resolver before their plan-bound branch', async () => {
  for (const node of ['Verify', 'Repair'] as const) {
    const refused = await absent.admit(PYTEST_CHECK, { ...absent.state, node });
    assert.equal(refused.context, undefined);
    assert.deepEqual(refused.ops, ['observation']);
    assert.deepEqual(
      refused.diagnostics.map(d => [d.classification, d.node]),
      [[PYTHON_PACKAGE_ABSENT, node]],
    );
    // The present control passes the prerequisite and reaches the existing plan-bound rules, which still
    // refuse an unapproved plan: the prerequisite adds a requirement and grants nothing on its own.
    const passed = await present.admit(PYTEST_CHECK, { ...present.state, node });
    assert.equal(passed.context, undefined);
    assert.deepEqual(
      passed.diagnostics.map(d => [d.classification, d.node]),
      [['admitted', node]],
    );
    assert.equal(passed.ops.includes('pytest'), false);
  }
});

test('a non-pytest pinned check keeps the existing rules and makes no observation', async () => {
  const left = await present.admit(PYTHON_CHECK);
  const right = await absent.admit(PYTHON_CHECK);
  assert.equal(left.ops.includes('observation'), false);
  assert.equal(right.ops.includes('observation'), false);
  assert.deepEqual([left.diagnostics, right.diagnostics], [[], []]);
  // Whatever the existing rules decide, they decide it identically for both prepared images.
  assert.equal(left.context === undefined, right.context === undefined);
});

test('an unpinned or foreign-task check is refused by existing rules without an observation', async () => {
  const unpinned = await absent.admit({ ...PYTEST_CHECK, argv: ['-q', 'tests/other.py'] });
  const foreign = await absent.admit(PYTEST_CHECK, { ...absent.state, taskId: 'task-foreign' });
  for (const result of [unpinned, foreign]) {
    assert.equal(result.context, undefined);
    assert.deepEqual(result.ops, []);
    assert.deepEqual(result.diagnostics, []);
  }
});

test('detached classification refuses foreign, stale and reshaped observations', () => {
  const expected = present.assembly.checkPrerequisite.binding;
  const observation = { status: 'present', binding: expected, interpreterVersion: '3.12.4', packageVersion: '8.3.2' };
  assert.equal(classifyPythonObservation(observation, expected).outcome, 'admitted');
  const mismatch = [
    { ...observation, binding: { ...expected, imageId: ABSENT_IMAGE } },
    { ...observation, binding: { ...expected, interpreter: 'python' } },
    { ...observation, binding: { ...expected, package: 'pytest-xdist' } },
    { ...observation, binding: { ...expected, commandDigest: `sha256:${'0'.repeat(64)}` } },
    { ...observation, binding: { ...expected, observationVersion: 'uc03-python-readiness/0' } },
    // A stale observation from the other prepared image cannot stand in for this one.
    { ...observation, binding: absent.assembly.checkPrerequisite.binding },
    { ...observation, binding: undefined },
  ];
  for (const candidate of mismatch) assert.deepEqual(classifyPythonObservation(candidate, expected), { outcome: 'unavailable', reasonCode: 'observation-binding-mismatch' });
  for (const candidate of [
    null,
    'present',
    { ...observation, packageVersion: '' },
    { ...observation, status: 'installed' },
    { status: 'absent', binding: expected, interpreterVersion: '3.12.4', packageVersion: '8' },
  ])
    assert.equal(classifyPythonObservation(candidate, expected).outcome, 'unavailable');
  assert.deepEqual(classifyPythonObservation({ status: 'unavailable', binding: expected, reasonCode: 'made-up' }, expected), { outcome: 'unavailable', reasonCode: 'observation-malformed' });
  // The host binding is the profile's pinned image, not a caller value.
  assert.equal(expected.imageId, present.assembly.metadata.imageId);
});
