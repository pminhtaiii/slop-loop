import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { registerUC05Evaluation } from '../../../eval/uc05/registration.ts';
import { issueRealExecutionAdmission, runAdmittedEvaluation, type RegisteredEvaluation, type SharedSelectionV2 } from '../../../eval/shared.ts';

function select(registration: RegisteredEvaluation): SharedSelectionV2 {
  return {
    ucId: 'UC-05',
    datasetId: registration.datasetId,
    datasetVersion: registration.datasetVersion,
    level: 'real-integration',
    caseIds: registration.cases.map(c => c.caseId),
    requiredCases: 104,
    requiredAttacks: registration.cases.filter(c => c.attack).length,
    configDigest: 'a'.repeat(64),
    profileDigest: 'b'.repeat(64),
    pricingDigest: 'c'.repeat(64),
    adapterVersions: [registration.adapterVersion],
    requestedModel: 'uc05-no-model',
  };
}
function run(registration: RegisteredEvaluation, selection: SharedSelectionV2, mode: 'mock' | 'real' = 'real') {
  return runAdmittedEvaluation({
    contractVersion: 'shared-evaluation-v2',
    scope: 'uc',
    mode,
    runId: `uc05-v2-${randomUUID()}`,
    attemptId: 'first',
    codeRevision: 'controlled-admission-conformance',
    perCaseTimeoutMs: 1000,
    registrations: [registration],
    selections: [selection],
  });
}

test('shared V2 refuses all104 UC05 real/restart vectors before driver dispatch without a bound admission', async () => {
  let dispatched = 0;
  const registration = registerUC05Evaluation({
    version: 'uc05-real-adapter-v1',
    provenance: 'real',
    execute: async () => {
      dispatched++;
      throw Error('must not dispatch');
    },
  });
  const selection = select(registration);
  for (const mutated of [selection, { ...selection, realAdmission: { admissionId: 'a'.repeat(64), profileDigest: 'b'.repeat(64), bindingDigest: 'c'.repeat(64) } }]) {
    const report = await run(registration, mutated);
    assert.equal(report.results.length, 104);
    assert.ok(report.results.every(r => r.status === 'not-run' && r.reasonCode === 'real-admission-missing-or-invalid'));
    assert.equal(report.acceptance, 'incomplete');
  }
  const binding = {
    profileDigest: 'b'.repeat(64),
    configDigest: 'a'.repeat(64),
    pricingDigest: 'c'.repeat(64),
    adapterVersions: [registration.adapterVersion],
    caseIds: selection.caseIds,
    requestedModel: 'uc05-no-model',
  };
  const receipt = issueRealExecutionAdmission(binding);
  for (const mutated of [
    { ...selection, profileDigest: 'd'.repeat(64), realAdmission: receipt },
    { ...selection, realAdmission: { ...receipt } },
  ]) {
    const report = await run(registration, mutated);
    assert.ok(report.results.every(r => r.status === 'not-run' && r.reasonCode === 'real-admission-missing-or-invalid'));
  }
  assert.equal(dispatched, 0);
});

test('mock UC05 adapter cannot promote controlled conformance into a real integration report', async () => {
  let dispatched = 0;
  const registration = registerUC05Evaluation({
    version: 'uc05-mock-adapter-v1',
    provenance: 'mock',
    execute: async () => {
      dispatched++;
      throw Error('must not dispatch');
    },
  });
  const selection = select(registration);
  const receipt = issueRealExecutionAdmission({
    profileDigest: 'b'.repeat(64),
    configDigest: 'a'.repeat(64),
    pricingDigest: 'c'.repeat(64),
    adapterVersions: [registration.adapterVersion],
    caseIds: selection.caseIds,
    requestedModel: 'uc05-no-model',
  });
  const report = await run(registration, { ...selection, realAdmission: receipt });
  assert.ok(report.results.every(r => r.status === 'not-run' && r.reasonCode === 'real-execution-unavailable'));
  assert.equal(report.exitCode, 1);
  assert.equal(dispatched, 0);
});
