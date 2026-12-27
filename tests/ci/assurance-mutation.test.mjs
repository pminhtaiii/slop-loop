import assert from 'node:assert/strict';
import test from 'node:test';
import { compare } from '../../scripts/ci/assurance-compare.mjs';

const scope = { source: 'a'.repeat(64), config: 'b'.repeat(64) };
const sample = (...mutants) => ({ scope, mutants });
const row = (line, status, id = line) => ({
  id,
  status,
  mutatorName: 'EqualityOperator',
  replacement: 'true',
  location: { start: { line, column: 1 }, end: { line, column: 2 } },
});

test('match by fault rather than local ID and count all initial survivors', () => {
  const before = sample(row(1, 'Survived'), row(2, 'Survived'));
  const after = sample(row(2, 'Survived', 1), row(1, 'Killed', 2));
  const result = compare(before, after, () => 'assertion');
  assert.equal(result.survivors, 2);
  assert.equal(result.assertionKills, 1);
  assert.equal(result.ratio, 0.5);
});
test('missing evidence, changed settings or replacement and timeouts cannot earn improvement', () => {
  const before = sample(row(1, 'Survived'), row(2, 'Killed'));
  const after = sample(row(1, 'Killed'), row(2, 'Killed'));
  for (const invalid of [
    { ...after, scope: { ...scope, config: 'new' } },
    { ...after, scope: { ...scope, source: 'd'.repeat(64) } },
    sample(row(1, 'Killed')),
    sample(row(1, 'Killed'), row(1, 'Killed')),
    sample(row(1, 'Killed'), { ...row(2, 'Killed'), replacement: 'false' }),
    sample(row(1, 'Killed'), row(2, 'Timeout')),
    sample(row(1, 'Killed'), row(2, 'RuntimeError')),
  ]) {
    const result = compare(before, invalid, () => 'assertion');
    assert.equal(result.ratio, null);
    assert.equal(result.complete, false);
  }
  assert.equal(compare(before, after, () => 'invalid').ratio, null);
  assert.equal(compare(after, after, () => 'assertion').ratio, null);
});
test('regressions, newly introduced faults and unexplained survivors remain visible', () => {
  const before = sample(row(1, 'Killed'), row(2, 'Survived'));
  const after = sample(row(1, 'Survived'), row(2, 'Survived'), row(3, 'Survived'));
  const result = compare(before, after, () => 'assertion');
  assert.equal(result.regressions, 1);
  assert.equal(result.newSurvivors, 2);
  assert.equal(result.unresolved, 1);
  assert.equal(result.ratio, null);
});
test('known diagnostic-only replacements stay in the denominator', () => {
  const m = { ...row(3, 'Survived'), mutatorName: 'StringLiteral', replacement: '""', original: "'Incorrect journey IDs'" };
  const report = compare(sample(m), sample(m), assert.fail);
  assert.equal(report.survivors, 1);
  assert.equal(report.ratio, 0);
  assert.equal(report.ledger[0].disposition, 'equivalent-message-only');
});
test('replay applies the exact one-based range, even for multiline mutations', async () => {
  const { replaceRange } = await import('../../scripts/ci/assurance-mutation.mjs');
  const location = { start: { line: 1, column: 3 }, end: { line: 2, column: 2 } };
  assert.deepEqual(replaceRange('abcd\nef', { location, replacement: 'X' }), { original: 'cd\ne', changed: 'abXf' });
  assert.throws(() => replaceRange('a', { location, replacement: 'X' }));
});
