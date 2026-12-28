import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyHistory, verifyRestart } from './restart.mjs';

test('only a successful browser restart from this merge tree and attempt counts', () => {
  const current = { head: 'a'.repeat(40), tree: 'b'.repeat(40), run: '21', attempt: '3' };
  const row = { ...current, job: 'assurance-restart', path: 'tests/assurance/restart.mjs', scenario: 'RESTART', status: 'passed', reason: 'verified' };
  verifyRestart(row, current);
  assert.throws(() => verifyRestart(undefined, current));
  for (const patch of [
    { attempt: '2' },
    { tree: current.head },
    { head: current.tree },
    { run: '20' },
    { status: 'skipped' },
    { job: 'assurance-recovery' },
    { scenario: 'SAVE10' },
    { reason: 'failed' },
  ]) {
    assert.throws(() => verifyRestart({ ...row, ...patch }, current));
  }
});

test('reopen shows the full recorded history with exactly one applied patch', () => {
  const plan = { kind: 'plan', outcome: 'success' };
  const patch = { kind: 'patch_applied', outcome: 'success' };
  const displayed = 'plan · success\npatch_applied · success';
  verifyHistory(displayed, [plan, patch]);
  assert.throws(() => verifyHistory('patch_applied · success', [plan, patch]));
  assert.throws(() => verifyHistory(displayed + '\npatch_applied · success', [plan, patch, patch]));
  assert.throws(() => verifyHistory('plan · success', [plan]));
});
