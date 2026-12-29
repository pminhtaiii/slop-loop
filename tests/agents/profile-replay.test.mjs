import test from 'node:test';
import assert from 'node:assert/strict';
import { cases, replay, compare } from '../../scripts/ci/profile-replay.mjs';

for (const fixture of cases)
  test('preserve obligations for ' + fixture[0], () => {
    const current = replay(fixture);
    const proposed = replay(fixture, true);
    for (const { task, steps } of [current, proposed]) {
      if (task === 'read-only') assert.deepEqual(steps, ['scope']);
      else {
        assert.equal(steps[1], 'reserve-merger');
        assert.deepEqual(steps.slice(-4), ['verify', 'review', 'ci', 'human']);
      }
      if (task === 'multi-ticket') assert.ok(steps.includes('retest'));
      if (task === 'high-risk') assert.ok(steps.includes('invalidate'));
    }
    assert.equal(current.workers - proposed.workers, fixture[2] === 'failed-check' ? 1 : 0);
  });

test('quality regression outweighs lower measured cost, incomplete pairs excluded', () => {
  const fresh = { seconds: 60, calls: 8, compactions: 1, workers: 2, rework: 1, defects: 0, missedGates: 0 };
  const fixture = { task: 'bounded-fix', fixture: 'red-check', fresh };
  const result = compare([fixture, { ...fixture, reuse: { ...fresh, seconds: 30, missedGates: 1 } }])[2];
  const mixed = compare([
    { ...fixture, reuse: fresh },
    { ...fixture, reuse: { missedGates: 1 } },
  ])[2];
  assert.equal(mixed.recommendation, 'reject');
  assert.equal(mixed.matched, 1);
  assert.equal(result.excluded, 1);
  assert.equal(result.delta.seconds, -30);
  assert.equal(result.recommendation, 'reject');
});

import { trial } from '../../scripts/ci/repair-trial.mjs';

test('matched route repair uses real message exchanges and separate worker lifetimes', async () => {
  const [pair] = await trial(1);
  assert.equal(pair.fresh.workers, 2);
  assert.equal(pair.reuse.workers, 1);
  for (const arm of [pair.fresh, pair.reuse]) {
    assert.equal(arm.defects + arm.missedGates, 0);
    assert.equal(arm.calls, 2);
    assert.equal(arm.rework, 1);
  }
});
