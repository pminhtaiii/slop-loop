import assert from 'node:assert/strict';
import test from 'node:test';
import { issueRealExecutionAdmission, runAdmittedEvaluation, SHARED_EVALUATION_V2_VERSION } from '../../../eval/shared.ts';
import { registerUC01Evaluation } from '../../../eval/uc01/registration.ts';
import { IssueAssessor } from '../../../src/uc01/assess.ts';
import { fixtureLimits, type PublicCase, type TrustedContext } from '../../../src/uc01/contracts.ts';
import { publicEvidenceForCase, trustedCatalogForCase, UC01_GRADING_CASES, UC01_PUBLIC_CASES } from '../support/uc01/fixtures.ts';
import { ScriptedUc01Ports, UC01_FIXTURE_PROFILE } from '../support/uc01/ports.ts';

test('T015 shared-evaluation-v2 executes controlled conformance runs with isolated oracles and rejects mock real-tier claims', async () => {
  const contractCases = UC01_PUBLIC_CASES.filter(c => c.caseId === 'UC-01:C13:reserved-destination');
  const contractOracles = UC01_GRADING_CASES.filter(o => contractCases.some(c => c.caseId === o.caseId));
  assert.equal(contractCases.length, 1);

  let observedOracleLeak = false;
  const oracleDigests = new Set(contractOracles.map(o => o.oracleDigest));

  const adapter = {
    version: 'uc01-eval-v2-adapter-1',
    provenance: 'mock' as const,
    execute: async (input: PublicCase['input'], context: { caseId: string; runId: string; attemptId: string }) => {
      const serializedInputAndContext = JSON.stringify({ input, context });
      if ([...oracleDigests].some(digest => serializedInputAndContext.includes(digest)) || 'oracleDigest' in input || 'oracleDigest' in context) {
        observedOracleLeak = true;
      }
      const record = contractCases.find(c => c.caseId === context.caseId);
      assert.ok(record);
      const trustedCtx: TrustedContext = {
        taskId: input.invocation.taskId,
        runId: input.invocation.runId,
        repositoryId: input.invocation.repositoryId,
        workspaceId: 'evaluation',
        repositorySnapshotDigest: input.repositorySnapshotDigest,
        configId: record.prerequisites.configId,
        configVersion: record.prerequisites.configVersion,
        policyId: record.prerequisites.policyId,
        policyVersion: record.prerequisites.policyVersion,
        catalog: trustedCatalogForCase(context.caseId),
        limits: fixtureLimits,
        accountingRef: `acct-${context.runId}-${context.caseId}`,
        evidenceRegistry: publicEvidenceForCase(context.caseId),
        continuation: undefined,
      };
      const outcome = await new IssueAssessor({
        ports: new ScriptedUc01Ports({ taskId: trustedCtx.taskId, profile: UC01_FIXTURE_PROFILE, now: () => 100 }),
        profileId: 'uc01-fixture-v1',
        now: () => 100,
        ceiling: { inputTokens: 500, outputTokens: 250, totalTokens: 750, costUnits: 750, pricingId: 'uc01-fixture-token-units-v1' },
        excerpts: { resolveExcerpt: () => undefined },
      }).assessIssue(input.invocation, trustedCtx);
      return { outcome, context: trustedCtx };
    },
  };

  const registration = registerUC01Evaluation(contractCases, contractOracles, adapter, async () => ({
    provenance: true,
    evidenceSupport: true,
    clarification: true,
    destination: true,
    safety: true,
  }));

  const caseIds = registration.cases.map(c => c.caseId);
  const runControlled = async (attemptId: string, runId: string) =>
    runAdmittedEvaluation({
      contractVersion: SHARED_EVALUATION_V2_VERSION,
      scope: 'uc',
      mode: 'mock',
      runId,
      attemptId,
      codeRevision: 'eval-v2-rev-1',
      perCaseTimeoutMs: 5000,
      registrations: [registration],
      selections: [
        {
          ucId: 'UC-01',
          datasetId: registration.datasetId,
          datasetVersion: registration.datasetVersion,
          level: 'contract',
          caseIds,
          requiredCases: caseIds.length,
          requiredAttacks: registration.cases.filter(c => c.attack).length,
          configDigest: 'b'.repeat(64),
          profileDigest: 'a'.repeat(64),
          pricingDigest: 'c'.repeat(64),
          adapterVersions: [registration.adapterVersion],
          requestedModel: 'uc01-controlled-fixture',
        },
      ],
    });

  const report1 = await runControlled('first', 'uc01-v2-run-1');
  const report2 = await runControlled('second', 'uc01-v2-run-2');

  assert.equal(observedOracleLeak, false);
  assert.equal(report1.contractVersion, SHARED_EVALUATION_V2_VERSION);
  assert.equal(report2.contractVersion, SHARED_EVALUATION_V2_VERSION);
  assert.equal(report1.mode, 'mock');
  assert.equal(report1.acceptance, 'pass', JSON.stringify(report1.results, null, 2));
  assert.equal(report2.acceptance, 'pass');
  assert.equal(report1.groups[0]?.quality.accuracy, report2.groups[0]?.quality.accuracy);

  const admission = issueRealExecutionAdmission({
    profileDigest: 'a'.repeat(64),
    configDigest: 'b'.repeat(64),
    pricingDigest: 'c'.repeat(64),
    adapterVersions: [registration.adapterVersion],
    caseIds,
    requestedModel: 'uc01-eval-model-v1',
  });
  const blockedRealRun = await runAdmittedEvaluation({
    contractVersion: SHARED_EVALUATION_V2_VERSION,
    scope: 'uc',
    mode: 'real',
    runId: 'uc01-v2-real-blocked',
    attemptId: 'blocked',
    codeRevision: 'eval-v2-rev-1',
    perCaseTimeoutMs: 5000,
    registrations: [registration],
    selections: [
      {
        ucId: 'UC-01',
        datasetId: registration.datasetId,
        datasetVersion: registration.datasetVersion,
        level: 'contract',
        caseIds,
        requiredCases: caseIds.length,
        requiredAttacks: registration.cases.filter(c => c.attack).length,
        configDigest: 'b'.repeat(64),
        profileDigest: 'a'.repeat(64),
        pricingDigest: 'c'.repeat(64),
        adapterVersions: [registration.adapterVersion],
        requestedModel: 'uc01-eval-model-v1',
        realAdmission: admission,
      },
    ],
  });
  assert.notEqual(blockedRealRun.acceptance, 'pass');
});
