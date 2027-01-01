import assert from 'node:assert/strict';
import test from 'node:test';
import { rankIntegration } from '../../scripts/ci/runtime-profile.mjs';

test('rank median file totals across runs and identify missing samples', () => {
  const report = (...cases) =>
    '<testsuites>' + cases.map(([name, time]) => `<testcase name="a -> b" time="${time}" classname="test" file="/repo/dist/tests/runtime/${name}.test.js"/>`).join('') + '</testsuites>';
  const a = 'integration/a';
  const b = 'integration/b';
  assert.deepEqual(rankIntegration([report([a, 1], [a, 5], [b, 1], ['unit/c', 40]), report([a, 7], [b, 9]), report([a, 20])]), [
    { file: 'integration/a.test.js', seconds: 7, missing: [] },
    { file: 'integration/b.test.js', seconds: 5, missing: [3] },
  ]);
});

test('refuse an insufficient series, failure or missing integration time', () => {
  const report = '<testsuites><testcase file="/repo/dist/tests/runtime/integration/x.test.js" time="1"/></testsuites>';
  assert.throws(() => rankIntegration([report, report]), /three reports/);
  assert.throws(() => rankIntegration([report, report, report.replace('/>', '><failure/></testcase>')]), /successful/);
  assert.throws(() => rankIntegration([report, report, report.replace('time="1"', '')]), /Invalid case time/);
});
