import assert from 'node:assert/strict';
import { computeCanonicalSha256 } from '../../../../src/contracts/foundation/uc03.ts';
import { listUc05CaseFixtures } from './fixtures.ts';
import { counters } from './real-domain.ts';
import type { RealObservation } from './real-results.ts';
import { realCatalog } from './real-results.ts';

export interface CatalogRunIdentity {
  readonly source: string;
  readonly fixture: string;
  readonly oracle: string;
  readonly profile: string;
  readonly evidence: string;
}

export interface CatalogRun {
  readonly runId: string;
  readonly identity: CatalogRunIdentity;
  readonly observations: readonly RealObservation[];
}

export function compareCatalogRuns(left: CatalogRun, right: CatalogRun): RealObservation {
  assert.ok(left.runId && right.runId && left.runId !== right.runId, 'comparison requires distinct executions');
  for (const run of [left, right]) {
    assert.deepEqual(Object.keys(run.identity).sort(), ['source', 'fixture', 'oracle', 'profile', 'evidence'].sort(), 'incomplete comparison identity');
    for (const identity of Object.values(run.identity)) assert.match(identity, /^sha256:[a-f0-9]{64}$/u, 'invalid comparison identity');
    assert.ok(
      run.observations.every(row => row.caseId !== 'C24'),
      'comparison witness cannot be supplied by a run',
    );
  }
  assert.deepEqual(left.identity, right.identity, 'runs have different comparison identities');
  const catalogs = [realCatalog(left.observations), realCatalog(right.observations)];
  for (const catalog of catalogs) {
    assert.equal(catalog.rows.length, 104);
    assert.equal(catalog.failed, 0, 'a failed behavior cannot pass comparison');
    assert.equal(catalog.passed, 103, 'a missing behavior cannot pass comparison');
    assert.equal(catalog.notRun, 1);
    assert.ok(
      catalog.rows.filter(row => row.status !== 'passed').every(row => row.caseId === 'C24'),
      'only the reserved comparison row may await evidence',
    );
  }
  const fixture = listUc05CaseFixtures().find(row => row.caseId === 'C24');
  assert.ok(fixture);
  const caseObservations = catalogs.reduce((count, catalog) => count + new Set(catalog.rows.map(row => row.caseId)).size, 0);
  return {
    caseId: 'C24',
    vectorId: 'two-run-complete-catalog',
    fixtureDigest: fixture.fixtureDigest,
    oracleDigest: fixture.oracle.digest,
    evidenceLevel: 'restart',
    outcome: 'comparable-catalog',
    counts: { ...counters(), catalogCaseObservations: caseObservations },
    proof: {
      runIds: [left.runId, right.runId],
      identity: left.identity,
      behavioralRowsPerRun: catalogs.map(catalog => catalog.passed),
      caseIdsPerRun: catalogs.map(catalog => [...new Set(catalog.rows.map(row => row.caseId))]),
      observationDigests: [computeCanonicalSha256(left.observations), computeCanonicalSha256(right.observations)],
      comparisonRowReservedUntilBothRunsPassed: true,
    },
  };
}
