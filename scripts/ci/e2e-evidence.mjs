import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { select } from '../e2e/journeys.mjs';

export function assertReport(tier, report) {
  assert.ok(['core', 'integration'].includes(tier));
  const expected = select(['--tier', tier]);
  assert.equal(report?.planned, expected.length, 'Incorrect planned tier size');
  assert.equal(report.results.length, expected.length, 'Incomplete E2E report');
  for (const [i, entry] of expected.entries()) {
    const result = report.results[i];
    assert.equal(result.path, entry.path, 'Unexpected journey');
    assert.deepEqual(result.ids, entry.ids, 'Incorrect journey IDs');
    assert.equal(result.status, 'passed', entry.path);
    assert.equal(result.code, 0, entry.path);
    assert.ok(Number.isSafeInteger(result.elapsedMs) && result.elapsedMs >= 0, entry.path);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const tier = process.argv[2];
  assertReport(tier, JSON.parse(readFileSync('.agent-work/e2e/' + tier + '.json', 'utf8')));
}
