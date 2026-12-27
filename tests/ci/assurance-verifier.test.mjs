import assert from 'node:assert/strict';
import test from 'node:test';
import { assertReport } from '../../scripts/ci/e2e-evidence.mjs';
import { select } from '../../scripts/e2e/journeys.mjs';

function report() {
  const results = select(['--tier', 'integration']).map(({ path, ids }) => ({ path, ids, code: 0, status: 'passed', elapsedMs: 0 }));
  return { planned: results.length, results };
}

test('tier reports accept zero duration, including the final probe', () => {
  assertReport('integration', report());
});
for (const [description, change] of [
  ['unplanned count', r => r.planned++],
  ['missing final probe', r => r.results.pop()],
  ['duplicate path', r => (r.results.at(-1).path = r.results[0].path)],
  ['substituted scenario', r => (r.results.at(-1).ids = ['E01'])],
  ['passed with nonzero exit', r => (r.results.at(-1).code = 1)],
  ['skipped despite zero exit', r => (r.results.at(-1).status = 'skipped')],
  ...[-1, 0.5, Number.MAX_SAFE_INTEGER + 1, undefined, '5'].map(value => ['invalid duration ' + value, r => (r.results.at(-1).elapsedMs = value)]),
]) {
  test('tier reports reject ' + description, () => {
    const bad = report();
    change(bad);
    assert.throws(() => assertReport('integration', bad), { code: 'ERR_ASSERTION' });
  });
}
