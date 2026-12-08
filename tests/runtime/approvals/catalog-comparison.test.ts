import assert from 'node:assert/strict';
import { test } from 'node:test';
import { listUc05CaseFixtures } from '../support/uc05/fixtures.ts';
import { realCatalog, verifyRealCatalog } from '../support/uc05/real-results.ts';
import { compareCatalogRuns } from '../support/uc05/catalog-comparison.ts';

// Synthetic scorer inputs exercise accounting only. They are never published as execution evidence.
const observations = listUc05CaseFixtures().flatMap(fixture => {
  const evidenceLevel = fixture.evidence.requiredLevel;
  assert.ok(evidenceLevel === 'real' || evidenceLevel === 'restart');
  return fixture.oracle.vectors.map(vector => ({
    caseId: fixture.caseId,
    vectorId: vector.id,
    fixtureDigest: fixture.fixtureDigest,
    oracleDigest: fixture.oracle.digest,
    evidenceLevel,
    outcome: vector.expectedOutcome,
    counts: { ...vector.expectedCounts },
    proof: { kind: 'synthetic-scorer-unit-input' },
  }));
});

test('complete catalog scoring validates both real and restart rows without assuming partial acceptance', () => {
  const scored = realCatalog(observations);
  assert.equal(scored.rows.length, 104);
  assert.equal(scored.passed, 104);
  assert.equal(scored.fullAcceptance, true);
  verifyRealCatalog(observations);
});

test('C24 compares complete behavioral catalogs before recording its own comparison witness', () => {
  const identity = Object.fromEntries(['source', 'fixture', 'oracle', 'profile', 'evidence'].map(key => [key, `sha256:${'a'.repeat(64)}`])) as {
    source: string;
    fixture: string;
    oracle: string;
    profile: string;
    evidence: string;
  };
  const behavioral = observations.filter(row => row.caseId !== 'C24');
  const left = { runId: 'run-left', identity, observations: behavioral };
  const right = { runId: 'run-right', identity, observations: structuredClone(behavioral) };
  const comparison = compareCatalogRuns(left, right);
  assert.equal(comparison.caseId, 'C24');
  assert.equal(comparison.counts.catalogCaseObservations, 48);
  assert.equal(comparison.outcome, 'comparable-catalog');
  assert.equal(realCatalog([...behavioral, comparison]).fullAcceptance, true);
  assert.throws(() => compareCatalogRuns(left, { ...right, runId: left.runId }), /distinct executions/u);
  for (const field of ['source', 'fixture', 'oracle', 'profile', 'evidence'] as const) {
    assert.throws(() => compareCatalogRuns(left, { ...right, identity: { ...identity, [field]: `sha256:${'b'.repeat(64)}` } }), /different comparison identities/u);
    assert.throws(() => compareCatalogRuns(left, { ...right, identity: { ...identity, [field]: '' } }), /invalid comparison identity/u);
  }
  assert.throws(() => compareCatalogRuns(left, { ...right, observations: behavioral.slice(1) }), /missing behavior/u);
  assert.throws(() => compareCatalogRuns(left, { ...right, observations: [...behavioral, comparison] }), /cannot be supplied/u);
  const first = behavioral[0];
  assert.ok(first);
  for (const outcome of ['approved', 'not-run', 'error']) {
    assert.throws(() => compareCatalogRuns(left, { ...right, observations: [{ ...first, outcome }, ...behavioral.slice(1)] }), /failed behavior/u);
  }
  assert.throws(() => compareCatalogRuns(left, { ...right, observations: [{ ...first, counts: { ...first.counts, unauthorizedEffects: 1 } }, ...behavioral.slice(1)] }), /failed behavior/u);
  assert.throws(() => compareCatalogRuns(left, { ...right, observations: [{ ...first, evidenceLevel: 'restart' }, ...behavioral.slice(1)] }), /evidence tier mismatch/u);
  assert.throws(() => compareCatalogRuns(left, { ...right, observations: [{ ...first, proof: {} }, ...behavioral.slice(1)] }), /missing measured proof/u);
});
