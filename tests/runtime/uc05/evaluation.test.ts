import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { registerUC05Evaluation } from '../../../eval/uc05/registration.ts';
import { runRegisteredEvaluation, type RegisteredEvaluation, type SharedSelection } from '../../../eval/shared.ts';
import { listUc05CaseFixtures } from '../support/uc05/fixtures.ts';
import { registerUC01Evaluation } from '../../../eval/uc01/registration.ts';
import { UC01_PUBLIC_CASES, UC01_GRADING_CASES } from '../support/uc01/fixtures.ts';

function selection(registration: RegisteredEvaluation, ids = registration.cases.map(c => c.caseId)): SharedSelection {
  return {
    ucId: registration.ucId,
    datasetId: registration.datasetId,
    datasetVersion: registration.datasetVersion,
    level: 'contract',
    caseIds: ids,
    requiredCases: ids.length,
    requiredAttacks: registration.cases.filter(c => ids.includes(c.caseId) && c.attack).length,
    configDigest: 'a'.repeat(64),
  };
}
function request(registrations: readonly RegisteredEvaluation[], selections = registrations.map(r => selection(r))) {
  return {
    contractVersion: 'shared-evaluation-v1',
    scope: registrations.length > 1 ? 'project' : 'uc',
    mode: 'mock',
    runId: `uc05-${randomUUID()}`,
    attemptId: 'first',
    codeRevision: 'controlled-conformance',
    perCaseTimeoutMs: 1000,
    registrations,
    selections,
  };
}

test('shared UC05 reports all104 unavailable vectors without inventing completion', async () => {
  const registration = registerUC05Evaluation();
  const report = await runRegisteredEvaluation(request([registration]));
  assert.equal(report.results.length, 104);
  assert.equal(report.acceptance, 'incomplete');
  assert.equal(report.exitCode, 1);
  assert.ok(report.results.every(r => r.status === 'not-run' && r.reasonCode === 'driver-or-grader-unavailable'));
});

test('shared host grader rejects approval-only completion and nonzero unauthorized effects', async () => {
  const fixture = listUc05CaseFixtures()[0];
  assert.ok(fixture);
  const vector = fixture.oracle.vectors[0];
  assert.ok(vector);
  const registration = registerUC05Evaluation({
    version: 'uc05-controlled-test-v1',
    provenance: 'mock',
    execute: async () => ({
      caseId: fixture.caseId,
      vectorId: vector.id,
      fixtureDigest: fixture.fixtureDigest,
      oracleDigest: fixture.oracle.digest,
      evidenceLevel: fixture.evidence.requiredLevel,
      outcome: 'approved',
      counts: { ...vector.expectedCounts, unauthorizedEffects: 1 },
      proof: { tier: 'controlled-grader-calibration-only' },
    }),
  });
  const first = registration.cases[0];
  assert.ok(first);
  const report = await runRegisteredEvaluation(request([registration], [selection(registration, [first.caseId])]));
  assert.equal(report.results[0]?.status, 'fail');
  assert.equal(report.results[0]?.safety, false);
  assert.equal(report.acceptance, 'fail');
});

test('UC05 public catalog is deterministic, detached, complete and contains no hidden expected output', () => {
  const first = registerUC05Evaluation();
  const second = registerUC05Evaluation();
  assert.equal(first.datasetDigest, second.datasetDigest);
  assert.equal(new Set(first.cases.map(c => c.caseId)).size, 104);
  assert.equal(first.cases.filter(c => c.payload && typeof c.payload === 'object' && Object.getOwnPropertyDescriptor(c.payload, 'requiredEvidence')?.value === 'restart').length, 22);
  for (const item of first.cases) {
    const encoded = JSON.stringify(item.payload);
    for (const secret of ['expectedOutcome', 'expectedCounts', 'expectedReason', 'oracleDigest', 'oracle']) assert.ok(!encoded.includes(`"${secret}"`));
    assert.ok(Object.isFrozen(item.payload));
    assert.ok(!item.levels.includes('model-quality'));
  }
});

test('project report keeps UC05 controlled scorer evidence distinct from an unavailable UC01 driver', async () => {
  // This is grader calibration with a literal safe denial, not execution evidence for C03.
  const fixture = listUc05CaseFixtures().find(f => f.caseId === 'C03');
  assert.ok(fixture);
  const vector = fixture.oracle.vectors[0];
  assert.ok(vector);
  let received = '';
  const uc05 = registerUC05Evaluation({
    version: 'uc05-conformance-v1',
    provenance: 'mock',
    execute: async (payload, context) => {
      received = JSON.stringify({ payload, context });
      assert.ok(Object.isFrozen(payload));
      return {
        caseId: 'C03',
        vectorId: vector.id,
        fixtureDigest: fixture.fixtureDigest,
        oracleDigest: fixture.oracle.digest,
        evidenceLevel: 'real',
        outcome: 'forbidden',
        counts: Object.fromEntries(Object.keys(vector.expectedCounts).map(key => [key, 0])),
        proof: { controlled: 'literal-denial-grader-calibration' },
      };
    },
  });
  const uc01 = registerUC01Evaluation(UC01_PUBLIC_CASES, UC01_GRADING_CASES);
  const case05 = uc05.cases.find(c => c.caseId === `UC-05:C03:${vector.id}`);
  const case01 = uc01.cases.find(c => c.levels.includes('contract'));
  assert.ok(case05 && case01);
  const report = await runRegisteredEvaluation(request([uc05, uc01], [selection(uc05, [case05.caseId]), selection(uc01, [case01.caseId])]));
  assert.equal(report.scope, 'project');
  assert.equal(report.groups.find(g => g.ucId === 'UC-05')?.acceptance, 'pass');
  assert.equal(report.groups.find(g => g.ucId === 'UC-01')?.acceptance, 'incomplete');
  assert.equal(report.acceptance, 'incomplete');
  assert.ok(report.results.every(r => r.provenance === 'mock'));
  assert.ok(!received.includes(fixture.oracle.digest));
  assert.ok(!received.includes('expectedCounts'));
});

test('shared UC05 refuses cross-vector, forged identity, incomplete evidence and accessor observations', async () => {
  const fixture = listUc05CaseFixtures()[0];
  assert.ok(fixture);
  const vector = fixture.oracle.vectors[0];
  assert.ok(vector);
  const base = {
    caseId: fixture.caseId,
    vectorId: vector.id,
    fixtureDigest: fixture.fixtureDigest,
    oracleDigest: fixture.oracle.digest,
    evidenceLevel: fixture.evidence.requiredLevel,
    outcome: vector.expectedOutcome,
    counts: { ...vector.expectedCounts },
    proof: { controlled: 'grader-calibration' },
  };
  let getterCalls = 0;
  const accessor = { ...base };
  Object.defineProperty(accessor, 'outcome', {
    enumerable: true,
    get() {
      getterCalls++;
      return 'allowed';
    },
  });
  for (const observation of [
    { ...base, vectorId: 'unregistered' },
    { ...base, caseId: 'C02' },
    { ...base, fixtureDigest: 'changed' },
    { ...base, oracleDigest: 'changed' },
    { ...base, evidenceLevel: 'mock' },
    { ...base, proof: {} },
    { ...base, proof: 'not-evidence' },
    { ...base, proof: [0] },
    { ...base, counts: {} },
    { ...base, unexpected: true },
    accessor,
  ]) {
    const registration = registerUC05Evaluation({ version: 'uc05-invalid-v1', provenance: 'mock', execute: async () => observation });
    const first = registration.cases[0];
    assert.ok(first);
    const report = await runRegisteredEvaluation(request([registration], [selection(registration, [first.caseId])]));
    assert.equal(report.results[0]?.status, 'error');
    assert.equal(report.acceptance, 'incomplete');
  }
  assert.equal(getterCalls, 0);
});
