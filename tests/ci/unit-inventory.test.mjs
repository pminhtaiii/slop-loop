import assert from 'node:assert/strict';
import test from 'node:test';
import { rankUnit } from '../../scripts/ci/unit-inventory.mjs';

test('rank by summed case time, preserving report order and repeated names for review', () => {
  const cases = Array.from('kjihgfedcba', letter => ({ file: letter, name: 'same', seconds: 3 }));
  cases.push({ file: 'k', name: 'second', seconds: 1 }, { file: 'k', name: 'same', seconds: 2 });
  const ranked = rankUnit(cases);
  assert.deepEqual(
    ranked.map(row => row.file),
    ['k', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'],
  );
  assert.deepEqual(ranked[0], { file: 'k', seconds: 6, names: ['same', 'second', 'same'] });
});
