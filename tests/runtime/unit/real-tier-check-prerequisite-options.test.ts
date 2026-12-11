/** Pure recognition of pytest launched through a Python interpreter with options before `-m`. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { checkPrerequisiteGate, PYTHON_PACKAGE_UNAVAILABLE, requiresPytest, type CheckPrerequisiteDiagnostic } from '../../../src/runtime/real-tier-check-prerequisite.ts';
import { derivePythonReadinessBinding } from '../../../src/foundation/docker-python-readiness.ts';
import { createFixtureBugTask, createFixtureCheckDefinition } from '../support/uc03/port-fixtures.ts';

const run = (executable: string, ...argv: string[]) => requiresPytest({ executable, argv });

test('a cached isolated python3 observation cannot attest to foreign interpreters or lookup policies', async () => {
  const checks = [
    createFixtureCheckDefinition({ checkId: 'direct', executable: 'pytest', argv: ['-q', 'tests/test_calculator.py'] }),
    createFixtureCheckDefinition({ checkId: 'isolated', executable: 'python3', argv: ['-I', '-m', 'pytest', 'tests/test_calculator.py'] }),
    ...[
      { executable: 'python', argv: ['-m', 'pytest', 'tests/test_calculator.py'] },
      { executable: '/other/bin/python3', argv: ['-I', '-m', 'pytest', 'tests/test_calculator.py'] },
      { executable: 'python3', argv: ['-S', '-m', 'pytest', 'tests/test_calculator.py'] },
      { executable: 'python3', argv: ['-m', 'pytest', 'tests/test_calculator.py'] },
      { executable: '/other/bin/pytest', argv: ['tests/test_calculator.py'] },
      { executable: 'py.test', argv: ['tests/test_calculator.py'] },
    ].map((command, i) => createFixtureCheckDefinition({ checkId: `foreign-${i}`, ...command })),
  ];
  const task = createFixtureBugTask({ requiredChecks: checks });
  const binding = derivePythonReadinessBinding({ imageId: `sha256:${'a'.repeat(64)}`, platform: 'linux/amd64', user: '1000', limits: { maxMemoryBytes: 268435456, maxCpuCores: 1, maxPids: 32 } });
  const diagnostics: CheckPrerequisiteDiagnostic[] = [];
  let observations = 0;
  const gate = checkPrerequisiteGate(
    {
      binding,
      observer: {
        binding,
        observe: async () => {
          observations++;
          return { status: 'present', binding, interpreterVersion: '3.12.4', packageVersion: '8.3.2' };
        },
      },
      onDiagnostic: d => diagnostics.push(d),
    },
    task,
  );
  for (const [index, check] of checks.entries()) {
    const action = {
      actionId: `action-${index}`,
      kind: 'run_command' as const,
      executable: check.executable,
      argv: check.argv,
      workingDirectory: check.workingDirectory ?? '/workspace/repo',
      purpose: check.purpose,
    };
    const expected = index < 2 ? undefined : PYTHON_PACKAGE_UNAVAILABLE;
    assert.equal(await gate.refusalForCheck({ check, action, node: 'Investigate', taskId: task.taskId }), expected, check.checkId);
    assert.equal(await gate.refusalForCommand({ action, node: 'Repair', taskId: task.taskId }), expected, check.checkId);
    if (index >= 2) assert.equal(diagnostics.at(-1)?.reasonCode, 'observation-binding-mismatch');
  }
  assert.equal(observations, 1, 'unsupported policies neither reuse presence nor spawn another observation');
});

test('interpreter options before -m pytest still launch pytest and are gated', () => {
  for (const argv of [
    ['-I', '-m', 'pytest', '-q', 'tests/test_calculator.py'],
    ['-IB', '-m', 'pytest'],
    ['-I', '-B', '-u', '-m', 'pytest'],
    ['-Im', 'pytest'],
    ['-mpytest', '-q'],
    ['-Impytest'],
    ['-O', '-OO', '-s', '-S', '-E', '-P', '-q', '-m', 'pytest'],
    ['-W', 'error', '-m', 'pytest'],
    ['-Werror', '-X', 'utf8', '-m', 'pytest'],
    ['-IW', 'ignore', '-m', 'pytest'],
    ['--check-hash-based-pycs', 'never', '-m', 'pytest'],
    ['-m', 'pytest.__main__'],
  ]) {
    assert.equal(run('python3', ...argv), true, argv.join(' '));
  }
  assert.equal(run('python3.12', '-I', '-m', 'pytest'), true);
  assert.equal(run('/usr/bin/python3', '-I', '-m', 'pytest'), true);
  assert.equal(run('python.exe', '-m', 'pytest'), true);
  assert.equal(run('/usr/local/bin/pytest', '-q'), true);
});

test('ordinary scripts, other modules and non-launching invocations stay ungated', () => {
  for (const argv of [
    ['script.py'],
    ['-I', 'script.py', '-m', 'pytest'],
    ['-I', 'tools/pytest'],
    ['--', '-m', 'pytest'],
    ['-', '-m', 'pytest'],
    ['-m', 'unittest'],
    ['-I', '-m', 'pytest_cov'],
    ['-W', '-m', 'pytest'],
    ['-X', 'pytest', 'script.py'],
    ['-c', 'print(1)', '-m', 'pytest'],
    ['--version', '-m', 'pytest'],
    ['-V', '-m', 'pytest'],
    [],
  ]) {
    assert.equal(run('python3', ...argv), false, argv.join(' '));
  }
  assert.equal(run('node', '-m', 'pytest'), false);
  assert.equal(run('pythonw-helper', '-m', 'pytest'), false);
});

test('unrecognised interpreter syntax before the module fails closed instead of skipping the prerequisite', () => {
  assert.equal(run('python3', '-Z', '-m', 'pytest'), true);
  assert.equal(run('python3', '--unknown-long', '-m', 'pytest'), true);
  assert.equal(run('python3', '-m'), true);
  assert.equal(run('python3', '-c', 'import pytest; pytest.main()'), true);
});
