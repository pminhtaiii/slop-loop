/** Pure recognition of pytest launched through a Python interpreter with options before `-m`. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { requiresPytest } from '../../../src/runtime/real-tier-check-prerequisite.ts';

const run = (executable: string, ...argv: string[]) => requiresPytest({ executable, argv });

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
