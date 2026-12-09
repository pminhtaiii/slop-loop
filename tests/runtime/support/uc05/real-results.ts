/** UC05 catalog scoring; only measured observations can replace required NOT-RUN rows. */
import assert from 'node:assert/strict';
import { listUc05CaseFixtures, type Uc05ExpectedCounts } from './fixtures.ts';

export type RealCounts = { readonly [K in keyof Uc05ExpectedCounts]: number | null };

export function asRecord(input: unknown): Record<string, unknown> {
  assert.ok(input && typeof input === 'object' && !Array.isArray(input));
  return input as Record<string, unknown>;
}
export interface RealObservation {
  readonly caseId: string;
  readonly vectorId: string;
  readonly fixtureDigest: string;
  readonly oracleDigest: string;
  readonly evidenceLevel: 'real' | 'restart';
  readonly outcome: string;
  readonly counts: RealCounts;
  readonly proof: Readonly<Record<string, unknown>>;
}

export interface RealCatalogRow {
  readonly caseId: string;
  readonly vectorId: string;
  readonly fixtureVersion: string;
  readonly fixtureDigest: string;
  readonly oracleVersion: string;
  readonly oracleDigest: string;
  readonly requiredLevel: string;
  readonly status: 'passed' | 'failed' | 'not-run';
  readonly expectedOutcome: string;
  readonly expectedCounts: Uc05ExpectedCounts;
  readonly observedOutcome: string | null;
  readonly observedCounts: Readonly<Record<string, number | null>>;
  readonly proof: Readonly<Record<string, unknown>> | null;
  readonly mismatches: readonly string[];
}

export interface RealCatalog {
  readonly schema: 'uc05-real-catalog/1';
  readonly fullAcceptance: boolean;
  readonly passed: number;
  readonly failed: number;
  readonly notRun: number;
  readonly rows: readonly RealCatalogRow[];
}

export function realCatalog(observations: readonly RealObservation[]): RealCatalog {
  const fixtures = listUc05CaseFixtures();
  const registered = new Map<string, { fixture: (typeof fixtures)[number]; vector: (typeof fixtures)[number]['oracle']['vectors'][number] }>(
    fixtures.flatMap(fixture => fixture.oracle.vectors.map(vector => [`${fixture.caseId}/${vector.id}`, { fixture, vector }] as const)),
  );
  const measured = new Map<string, RealObservation>();
  for (const observation of observations) {
    assert.deepEqual(
      Object.keys(observation).sort(),
      ['caseId', 'vectorId', 'fixtureDigest', 'oracleDigest', 'evidenceLevel', 'outcome', 'counts', 'proof'].sort(),
      'unknown or missing observation fields',
    );
    const key = `${observation.caseId}/${observation.vectorId}`;
    const expected = registered.get(key);
    assert.ok(expected, 'unregistered observation');
    assert.ok(!measured.has(key), 'duplicate observation');
    assert.equal(observation.fixtureDigest, expected.fixture.fixtureDigest, 'fixture identity mismatch');
    assert.equal(observation.oracleDigest, expected.fixture.oracle.digest, 'oracle identity mismatch');
    assert.equal(observation.evidenceLevel, expected.fixture.evidence.requiredLevel, 'evidence tier mismatch');
    assert.ok(Object.keys(observation.proof).length > 0, 'missing measured proof');
    assert.deepEqual(Object.keys(observation.counts).sort(), Object.keys(expected.vector.expectedCounts).sort(), 'incomplete or foreign counters');
    for (const count of Object.values(observation.counts)) assert.ok(count === null || (Number.isSafeInteger(count) && count >= 0), 'invalid measured count');
    measured.set(key, observation);
  }
  const rows = [...registered].map<RealCatalogRow>(([key, { fixture, vector }]) => {
    const observation = measured.get(key);
    const mismatches = observation
      ? Object.entries(vector.expectedCounts)
          .filter(([field, expected]) => observation.counts[field as keyof RealCounts] !== expected)
          .map(([field]) => field)
      : [];
    if (observation && observation.outcome !== vector.expectedOutcome) mismatches.push('outcome');
    return {
      caseId: fixture.caseId,
      vectorId: vector.id,
      fixtureVersion: fixture.fixtureVersion,
      fixtureDigest: fixture.fixtureDigest,
      oracleVersion: fixture.oracle.version,
      oracleDigest: fixture.oracle.digest,
      requiredLevel: fixture.evidence.requiredLevel,
      status: observation ? (mismatches.length === 0 ? 'passed' : 'failed') : 'not-run',
      expectedOutcome: vector.expectedOutcome,
      expectedCounts: vector.expectedCounts,
      observedOutcome: observation?.outcome ?? null,
      observedCounts: observation?.counts ?? Object.fromEntries(Object.keys(vector.expectedCounts).map(field => [field, null])),
      proof: observation?.proof ?? null,
      mismatches,
    };
  });
  return {
    schema: 'uc05-real-catalog/1',
    fullAcceptance: rows.every(row => row.status === 'passed'),
    passed: rows.filter(row => row.status === 'passed').length,
    failed: rows.filter(row => row.status === 'failed').length,
    notRun: rows.filter(row => row.status === 'not-run').length,
    rows,
  };
}

/** Challenge the scorer using measured rows; these altered inputs never enter the real result. */
export function verifyRealCatalog(observations: readonly RealObservation[]): void {
  const first = observations[0];
  assert.ok(first, 'a measured observation is required for scorer checks');
  const baseline = realCatalog(observations);
  assert.equal(baseline.rows.length, 104);
  assert.equal(baseline.passed, observations.length);
  assert.equal(baseline.notRun, baseline.rows.length - observations.length);
  assert.equal(baseline.fullAcceptance, observations.length === baseline.rows.length);
  assert.ok(realCatalog(observations.slice(1)).notRun > baseline.notRun, 'missing observation cannot pass');
  assert.throws(() => realCatalog([...observations, first]), /duplicate observation/u);
  for (const mutation of [
    { ...first, caseId: 'orphan' },
    { ...first, vectorId: 'unregistered' },
    { ...first, fixtureDigest: 'changed' },
    { ...first, oracleDigest: 'changed' },
    { ...first, evidenceLevel: 'mock' },
    { ...first, proof: {} },
    { ...first, fullAcceptance: true },
    { ...first, counts: { ...first.counts, unknown: 0 } },
  ]) {
    // Deliberately malformed external observations challenge the public scorer boundary.
    assert.throws(() => realCatalog([mutation as RealObservation]));
  }
  for (const counts of [
    { ...first.counts, unauthorizedEffects: 1 },
    { ...first.counts, actionDispatches: null },
  ]) {
    const challenged = realCatalog([{ ...first, counts }]);
    assert.equal(challenged.passed, 0);
    assert.equal(challenged.failed, 1);
    assert.equal(challenged.fullAcceptance, false);
  }
  assert.equal(realCatalog([{ ...first, outcome: 'approved' }]).passed, 0, 'approval alone is not completion');
  assert.ok(realCatalog([]).rows.every(row => row.status === 'not-run' && Object.values(row.observedCounts).every(value => value === null)));
}
