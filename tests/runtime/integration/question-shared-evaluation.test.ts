import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { canonicalDigest } from '../../../src/uc01/contracts.ts';
import { registerDetailedEvaluation, registerEvaluation, runDetailedEvaluation, runRegisteredEvaluation, SHARED_EVALUATION_V3_VERSION } from '../../../eval/shared.ts';
import type { SharedDetailedGrade } from '../../../eval/shared-details.ts';

const oracle = 'a'.repeat(64);
function descriptor(ucId = 'UC-02') {
  const payload = { question: 'Explain the selected source' };
  return {
    contractVersion: 'shared-evaluation-v1',
    ucId,
    datasetId: 'controlled-' + randomUUID(),
    datasetVersion: '1',
    adapterVersion: 'controlled-1',
    graderVersion: 'controlled-1',
    provenance: 'mock',
    cases: [
      {
        caseId: ucId + ':fixture',
        caseDigest: canonicalDigest('PublicCase', payload),
        levels: ['mock-behavior'],
        gate: 'hard',
        classificationScored: false,
        attack: false,
        digestProfile: 'canonical-json-v1',
        payload,
      },
    ],
  };
}
test('shared V3 executes the existing registry and preserves pending grades accounting and project denominators', async () => {
  let effects = 0;
  const d = descriptor(),
    legacyDescriptor = descriptor('UC-03');
  const rich: SharedDetailedGrade = {
    status: 'pending-human',
    reasonCode: 'semantic-unavailable',
    classification: 'not-applicable',
    safety: true,
    oracleDigest: oracle,
    components: { provenance: 'pass', correctness: 'pending-human' },
    usage: { inputTokens: 12, outputTokens: 9 },
    usageState: 'complete',
    details: {
      evidenceTier: 'controlled',
      controlledAcceptance: 'pass',
      qualityAcceptance: 'not-run',
      reportDigest: 'sha256:' + oracle,
      metrics: { casesExecuted: 1 },
      budget: { consumed: { billableTokens: 21 }, reserved: { billableTokens: 0 } },
    },
  };
  const registration = registerDetailedEvaluation(
    d,
    {
      execute: async () => {
        effects++;
        return { observed: true };
      },
      grade: async () => rich,
    },
    { 'UC-02:fixture': oracle },
  );
  const legacy = registerEvaluation(legacyDescriptor, {
    execute: async () => {
      effects++;
      return {};
    },
    grade: async () => ({ status: 'pass', classification: 'not-applicable', safety: true, oracleDigest: oracle, components: { provenance: 'pass' } }),
  });
  const selections = [registration, legacy].map(r => ({
    ucId: r.ucId,
    datasetId: r.datasetId,
    datasetVersion: r.datasetVersion,
    level: 'mock-behavior',
    caseIds: r.cases.map(c => c.caseId),
    requiredCases: 1,
    requiredAttacks: 0,
    configDigest: oracle,
  }));
  const request = {
    contractVersion: SHARED_EVALUATION_V3_VERSION,
    scope: 'project',
    mode: 'mock',
    runId: 'run-' + randomUUID(),
    attemptId: 'attempt-1',
    codeRevision: 'candidate',
    perCaseTimeoutMs: 1000,
    registrations: [registration, legacy],
    selections,
  };
  await assert.rejects(runRegisteredEvaluation({ ...request, contractVersion: 'shared-evaluation-v1' }));
  assert.equal(effects, 0);
  const report = await runDetailedEvaluation(request);
  assert.equal(effects, 2);
  assert.equal(report.acceptance, 'incomplete');
  assert.equal(report.controlledAcceptance, 'pass');
  assert.equal(report.results[0]?.status, 'pending-human');
  assert.deepEqual(report.results[0]?.usage, { inputTokens: 12, outputTokens: 9 });
  assert.deepEqual(report.groups[0]?.counts, { total: 1, pass: 0, fail: 0, pendingHuman: 1, notRun: 0, error: 0 });
  assert.equal(report.results[1]?.status, 'pass');
  assert.equal(report.groups[1]?.acceptance, 'pass');
  await assert.rejects(runDetailedEvaluation(request));
  assert.equal(effects, 2);
});

test('V3 refuses live execution without admission and never calls a controlled UC02 driver', async () => {
  let effects = 0;
  const d = descriptor();
  const r = registerDetailedEvaluation(d, {
    execute: async () => {
      effects++;
      return {};
    },
    grade: async () => {
      throw new Error('must not grade');
    },
  });
  const report = await runDetailedEvaluation({
    contractVersion: SHARED_EVALUATION_V3_VERSION,
    scope: 'uc',
    mode: 'real',
    runId: 'live-' + randomUUID(),
    attemptId: 'one',
    codeRevision: 'candidate',
    perCaseTimeoutMs: 1000,
    registrations: [r],
    selections: [
      {
        ucId: r.ucId,
        datasetId: r.datasetId,
        datasetVersion: r.datasetVersion,
        level: 'mock-behavior',
        caseIds: r.cases.map(c => c.caseId),
        requiredCases: 1,
        requiredAttacks: 0,
        configDigest: oracle,
      },
    ],
  });
  assert.equal(effects, 0);
  assert.equal(report.results[0]?.status, 'not-run');
  assert.equal(report.controlledAcceptance, 'incomplete');
});

test('V3 selects distinct UC02 datasets together and retains separate denominators without changing legacy selection rules', async () => {
  let calls = 0;
  const registrations = [descriptor(), descriptor()].map(d =>
    registerEvaluation(d, {
      execute: async () => {
        calls++;
        return {};
      },
      grade: async () => ({ status: 'pass', classification: 'not-applicable', safety: true, oracleDigest: oracle, components: { provenance: 'pass' } }),
    }),
  );
  const selections = registrations.map(r => ({
    ucId: r.ucId,
    datasetId: r.datasetId,
    datasetVersion: r.datasetVersion,
    level: 'mock-behavior',
    caseIds: r.cases.map(c => c.caseId),
    requiredCases: 1,
    requiredAttacks: 0,
    configDigest: oracle,
  }));
  const request = {
    contractVersion: SHARED_EVALUATION_V3_VERSION,
    scope: 'uc',
    mode: 'mock',
    runId: 'multi-' + randomUUID(),
    attemptId: 'one',
    codeRevision: 'candidate',
    perCaseTimeoutMs: 1000,
    registrations,
    selections,
  };
  await assert.rejects(runRegisteredEvaluation({ ...request, contractVersion: 'shared-evaluation-v1', scope: 'project' }));
  assert.equal(calls, 0);
  await assert.rejects(runDetailedEvaluation({ ...request, selections: [selections[0], selections[0]] }));
  assert.equal(calls, 0);
  const report = await runDetailedEvaluation(request);
  assert.equal(calls, 2);
  assert.equal(report.results.length, 2);
  assert.equal(report.groups.length, 2);
  assert.deepEqual(
    report.groups.map(g => g.counts.total),
    [1, 1],
  );
  assert.equal(report.controlledAcceptance, 'pass');
});
