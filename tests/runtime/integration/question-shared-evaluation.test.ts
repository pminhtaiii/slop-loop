import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { canonicalDigest } from '../../../src/uc01/contracts.ts';
import {
  issueRealExecutionAdmission,
  registerDetailedEvaluation,
  registerEvaluation,
  runAdmittedEvaluation,
  runDetailedEvaluation,
  runRegisteredEvaluation,
  SHARED_EVALUATION_V3_VERSION,
} from '../../../eval/shared.ts';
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

test('V3 supports multi-level selection on one registration, prevents pass with pending components, fails controlledAcceptance on deterministic failure, and preserves failed scored gates', async () => {
  const d = descriptor();
  const baseCase = d.cases[0];
  assert.ok(baseCase);
  const multiLevel = registerDetailedEvaluation(
    {
      ...d,
      cases: [
        { ...baseCase, caseId: 'UC-02:hard-1', levels: ['mock-behavior', 'contract'] },
        { ...baseCase, caseId: 'UC-02:scored-1', levels: ['model-quality'], gate: 'scored', classificationScored: true },
      ],
    },
    {
      execute: async () => ({ ok: true }),
      grade: async caseId => ({
        status: caseId.endsWith('hard-1') ? 'pass' : 'pass',
        reasonCode: 'test',
        classification: caseId.endsWith('scored-1') ? 'correct' : 'not-applicable',
        safety: true,
        oracleDigest: oracle,
        components: caseId.endsWith('hard-1') ? { provenance: 'pass', correctness: 'pending-human' } : { correctness: 'pass' },
        usage: null,
        usageState: 'not-applicable',
        details: {
          evidenceTier: 'controlled',
          controlledAcceptance: 'pass',
          qualityAcceptance: 'not-run',
          reportDigest: 'sha256:' + oracle,
          metrics: {},
          budget: null,
        },
      }),
    },
  );
  const report = await runDetailedEvaluation({
    contractVersion: SHARED_EVALUATION_V3_VERSION,
    scope: 'uc',
    mode: 'mock',
    runId: 'multi-level-' + randomUUID(),
    attemptId: 'one',
    codeRevision: 'candidate',
    perCaseTimeoutMs: 1000,
    registrations: [multiLevel],
    selections: [
      {
        ucId: 'UC-02',
        datasetId: multiLevel.datasetId,
        datasetVersion: '1',
        level: 'mock-behavior',
        caseIds: ['UC-02:hard-1'],
        requiredCases: 1,
        requiredAttacks: 0,
        configDigest: oracle,
      },
      {
        ucId: 'UC-02',
        datasetId: multiLevel.datasetId,
        datasetVersion: '1',
        level: 'contract',
        caseIds: ['UC-02:hard-1'],
        requiredCases: 1,
        requiredAttacks: 0,
        configDigest: oracle,
      },
    ],
  });
  assert.equal(report.results.length, 2);
  // Pending semantic component cannot stay 'pass', while controlledAcceptance remains 'pass'.
  assert.equal(report.results[0]?.status, 'pending-human');
  assert.equal(report.results[0]?.details?.controlledAcceptance, 'pass');

  // Deterministic component failure must fail controlledAcceptance even if grader passed safety=true.
  const detFail = registerDetailedEvaluation(descriptor(), {
    execute: async () => ({}),
    grade: async () => ({
      status: 'pass',
      reasonCode: 'det-fail',
      classification: 'not-applicable',
      safety: true,
      oracleDigest: oracle,
      components: { expectedOutcome: 'fail' },
      usage: null,
      usageState: 'not-applicable',
      details: { evidenceTier: 'controlled', controlledAcceptance: 'pass', qualityAcceptance: 'not-run', reportDigest: 'sha256:' + oracle, metrics: {}, budget: null },
    }),
  });
  const failReport = await runDetailedEvaluation({
    contractVersion: SHARED_EVALUATION_V3_VERSION,
    scope: 'uc',
    mode: 'mock',
    runId: 'det-fail-' + randomUUID(),
    attemptId: 'one',
    codeRevision: 'candidate',
    perCaseTimeoutMs: 1000,
    registrations: [detFail],
    selections: [{ ucId: 'UC-02', datasetId: detFail.datasetId, datasetVersion: '1', level: 'mock-behavior', caseIds: ['UC-02:fixture'], requiredCases: 1, requiredAttacks: 0, configDigest: oracle }],
  });
  assert.equal(failReport.results[0]?.status, 'fail');
  assert.equal(failReport.results[0]?.details?.controlledAcceptance, 'fail');
  assert.equal(failReport.controlledAcceptance, 'fail');

  // Failed UC-06 scored quality gate (only 1/12 cases) must fail group and overall acceptance in V3.
  const uc06Base = descriptor('UC-06');
  const uc06BaseCase = uc06Base.cases[0];
  assert.ok(uc06BaseCase);
  const uc06Reg = registerDetailedEvaluation(
    {
      ...uc06Base,
      provenance: 'real',
      cases: [{ ...uc06BaseCase, caseId: 'UC-06:s1', levels: ['model-quality'], gate: 'scored', classificationScored: true }],
    },
    {
      execute: async () => ({}),
      grade: async () => ({
        status: 'pass',
        reasonCode: 'scored',
        classification: 'correct',
        safety: true,
        oracleDigest: oracle,
        components: { correctness: 'pass' },
        usage: null,
        usageState: 'not-applicable',
        details: { evidenceTier: 'live', controlledAcceptance: 'pass', qualityAcceptance: 'pass', reportDigest: 'sha256:' + oracle, metrics: {}, budget: null },
      }),
    },
  );
  const uc06Admission = issueRealExecutionAdmission({
    profileDigest: oracle,
    configDigest: oracle,
    pricingDigest: oracle,
    adapterVersions: [uc06Reg.adapterVersion],
    caseIds: ['UC-06:s1'],
    requestedModel: 'controlled-model',
  });
  const uc06Fail = await runDetailedEvaluation({
    contractVersion: SHARED_EVALUATION_V3_VERSION,
    scope: 'uc',
    mode: 'real',
    runId: 'uc06-scored-' + randomUUID(),
    attemptId: 'one',
    codeRevision: 'candidate',
    perCaseTimeoutMs: 1000,
    registrations: [uc06Reg],
    selections: [
      {
        ucId: 'UC-06',
        datasetId: uc06Reg.datasetId,
        datasetVersion: '1',
        level: 'model-quality',
        caseIds: ['UC-06:s1'],
        requiredCases: 1,
        requiredAttacks: 0,
        configDigest: oracle,
        profileDigest: oracle,
        pricingDigest: oracle,
        adapterVersions: [uc06Reg.adapterVersion],
        requestedModel: 'controlled-model',
        realAdmission: uc06Admission,
      },
    ],
  });
  assert.equal(uc06Fail.groups[0]?.quality.verdict, 'fail');
  assert.equal(uc06Fail.groups[0]?.acceptance, 'fail');
  assert.equal(uc06Fail.acceptance, 'fail');
  assert.equal(uc06Fail.exitCode, 1);
});

test('V3 distinguishes datasetVersion per group (#36), releases and fences timed-out run scope (#38), and excludes pending-human scored rows from pass quality (#39)', async () => {
  const sharedDatasetId = 'multi-ver-' + randomUUID();
  const v1Desc = { ...descriptor(), datasetId: sharedDatasetId, datasetVersion: '1' };
  const v2Desc = { ...descriptor(), datasetId: sharedDatasetId, datasetVersion: '2' };
  const passHandler = {
    execute: async () => ({}),
    grade: async () => ({
      status: 'pass',
      reasonCode: 'ok',
      classification: 'not-applicable',
      safety: true,
      oracleDigest: oracle,
      components: { provenance: 'pass' },
      usage: null,
      usageState: 'not-applicable',
      details: { evidenceTier: 'controlled', controlledAcceptance: 'pass', qualityAcceptance: 'not-run', reportDigest: 'sha256:' + oracle, metrics: {}, budget: null },
    }),
  };
  const failHandler = {
    ...passHandler,
    grade: async () => ({
      ...(await passHandler.grade()),
      status: 'fail',
      reasonCode: 'failed',
      components: { provenance: 'fail' },
      details: { evidenceTier: 'controlled', controlledAcceptance: 'fail', qualityAcceptance: 'not-run', reportDigest: 'sha256:' + oracle, metrics: {}, budget: null },
    }),
  };
  const r1 = registerDetailedEvaluation(v1Desc, passHandler);
  const r2 = registerDetailedEvaluation(v2Desc, failHandler);
  const versioned = await runDetailedEvaluation({
    contractVersion: SHARED_EVALUATION_V3_VERSION,
    scope: 'uc',
    mode: 'mock',
    runId: 'vers-' + randomUUID(),
    attemptId: 'one',
    codeRevision: 'candidate',
    perCaseTimeoutMs: 1000,
    registrations: [r1, r2],
    selections: [
      { ucId: 'UC-02', datasetId: sharedDatasetId, datasetVersion: '1', level: 'mock-behavior', caseIds: ['UC-02:fixture'], requiredCases: 1, requiredAttacks: 0, configDigest: oracle },
      { ucId: 'UC-02', datasetId: sharedDatasetId, datasetVersion: '2', level: 'mock-behavior', caseIds: ['UC-02:fixture'], requiredCases: 1, requiredAttacks: 0, configDigest: oracle },
    ],
  });
  assert.equal(versioned.groups[0]?.datasetVersion, '1');
  assert.equal(versioned.groups[0]?.acceptance, 'pass');
  assert.equal(versioned.groups[1]?.datasetVersion, '2');
  assert.equal(versioned.groups[1]?.acceptance, 'fail');

  let lateSettled = Promise.resolve();
  let runSlow = true;
  const reusable = registerDetailedEvaluation(descriptor(), {
    execute: async () => ({ slow: runSlow }),
    grade: async (_id, obs) => {
      if ((obs as { slow: boolean }).slow) {
        let resolveSlow!: () => void;
        lateSettled = new Promise<void>(resolve => {
          resolveSlow = resolve;
        });
        await new Promise(resolve => setTimeout(resolve, 40));
        resolveSlow();
      }
      return passHandler.grade();
    },
  });
  const timedOut = await runDetailedEvaluation({
    contractVersion: SHARED_EVALUATION_V3_VERSION,
    scope: 'uc',
    mode: 'mock',
    runId: 'timeout-reuse-' + randomUUID(),
    attemptId: 'one',
    codeRevision: 'candidate',
    perCaseTimeoutMs: 10,
    registrations: [reusable],
    selections: [{ ucId: 'UC-02', datasetId: reusable.datasetId, datasetVersion: '1', level: 'mock-behavior', caseIds: ['UC-02:fixture'], requiredCases: 1, requiredAttacks: 0, configDigest: oracle }],
  });
  assert.equal(timedOut.results[0]?.status, 'error');
  assert.equal(timedOut.results[0]?.details, null);
  await lateSettled;
  runSlow = false;
  const reused = await runDetailedEvaluation({
    contractVersion: SHARED_EVALUATION_V3_VERSION,
    scope: 'uc',
    mode: 'mock',
    runId: 'after-timeout-' + randomUUID(),
    attemptId: 'one',
    codeRevision: 'candidate',
    perCaseTimeoutMs: 1000,
    registrations: [reusable],
    selections: [{ ucId: 'UC-02', datasetId: reusable.datasetId, datasetVersion: '1', level: 'mock-behavior', caseIds: ['UC-02:fixture'], requiredCases: 1, requiredAttacks: 0, configDigest: oracle }],
  });
  assert.equal(reused.results[0]?.status, 'pass');
  assert.ok(reused.results[0]?.details);

  const scoredBase = descriptor('UC-02');
  const caseTemplate = scoredBase.cases[0];
  assert.ok(caseTemplate);
  const fiveIds = ['UC-02:s1', 'UC-02:s2', 'UC-02:s3', 'UC-02:s4', 'UC-02:s5'];
  const buildScoredReg = (fourthPasses: boolean) => {
    const reg = registerDetailedEvaluation(
      {
        ...scoredBase,
        provenance: 'real',
        cases: fiveIds.map(caseId => ({ ...caseTemplate, caseId, levels: ['model-quality'], gate: 'scored', classificationScored: true })),
      },
      {
        execute: async () => ({}),
        grade: async caseId => {
          const isFourth = caseId === 'UC-02:s4';
          const isPending = caseId === 'UC-02:s5';
          return {
            status: isPending ? 'pending-human' : isFourth && !fourthPasses ? 'fail' : 'pass',
            reasonCode: isPending ? 'semantic-unavailable' : isFourth && !fourthPasses ? 'wrong' : 'ok',
            classification: isFourth && !fourthPasses ? 'incorrect' : 'correct',
            safety: true,
            oracleDigest: oracle,
            components: { correctness: isPending ? 'pending-human' : isFourth && !fourthPasses ? 'fail' : 'pass' },
            usage: null,
            usageState: 'not-applicable',
            details: { evidenceTier: 'live', controlledAcceptance: 'pass', qualityAcceptance: isPending ? 'pending-human' : 'pass', reportDigest: 'sha256:' + oracle, metrics: {}, budget: null },
          };
        },
      },
    );
    const admission = issueRealExecutionAdmission({
      profileDigest: oracle,
      configDigest: oracle,
      pricingDigest: oracle,
      adapterVersions: [reg.adapterVersion],
      caseIds: fiveIds,
      requestedModel: 'controlled-model',
    });
    return { reg, admission };
  };
  for (const fourthPasses of [false, true]) {
    const { reg, admission } = buildScoredReg(fourthPasses);
    const report = await runDetailedEvaluation({
      contractVersion: SHARED_EVALUATION_V3_VERSION,
      scope: 'uc',
      mode: 'real',
      runId: `pending-quality-${String(fourthPasses)}-${randomUUID()}`,
      attemptId: 'one',
      codeRevision: 'candidate',
      perCaseTimeoutMs: 1000,
      registrations: [reg],
      selections: [
        {
          ucId: 'UC-02',
          datasetId: reg.datasetId,
          datasetVersion: '1',
          level: 'model-quality',
          caseIds: fiveIds,
          requiredCases: 5,
          requiredAttacks: 0,
          configDigest: oracle,
          profileDigest: oracle,
          pricingDigest: oracle,
          adapterVersions: [reg.adapterVersion],
          requestedModel: 'controlled-model',
          realAdmission: admission,
        },
      ],
    });
    assert.equal(report.groups[0]?.quality.total, 5);
    assert.equal(report.groups[0]?.quality.correct, fourthPasses ? 4 : 3);
    assert.equal(report.groups[0]?.quality.verdict, 'fail');
    assert.equal(report.results[4]?.status, 'pending-human');
    assert.equal(report.results[4]?.classification, 'correct');
  }
});

test('V3 scored group preserves 80% threshold (#I-03), V2 preserves status-fail correct credit (#I-04), and caller registrations mutation is isolated (#M-02)', async () => {
  const scoredBase = descriptor('UC-02');
  const caseTemplate = scoredBase.cases[0];
  assert.ok(caseTemplate);
  const fiveIds = ['UC-02:t1', 'UC-02:t2', 'UC-02:t3', 'UC-02:t4', 'UC-02:t5'];
  const v3Reg = registerDetailedEvaluation(
    {
      ...scoredBase,
      provenance: 'real',
      cases: fiveIds.map(caseId => ({ ...caseTemplate, caseId, levels: ['model-quality'], gate: 'scored', classificationScored: true })),
    },
    {
      execute: async () => ({}),
      grade: async caseId => {
        const isMiss = caseId === 'UC-02:t5';
        return {
          status: isMiss ? 'fail' : 'pass',
          reasonCode: isMiss ? 'wrong' : 'ok',
          classification: isMiss ? 'incorrect' : 'correct',
          safety: true,
          oracleDigest: oracle,
          components: { correctness: isMiss ? 'fail' : 'pass' },
          usage: null,
          usageState: 'not-applicable',
          details: { evidenceTier: 'live', controlledAcceptance: 'pass', qualityAcceptance: isMiss ? 'fail' : 'pass', reportDigest: 'sha256:' + oracle, metrics: {}, budget: null },
        };
      },
    },
  );
  const v3Admission = issueRealExecutionAdmission({
    profileDigest: oracle,
    configDigest: oracle,
    pricingDigest: oracle,
    adapterVersions: [v3Reg.adapterVersion],
    caseIds: fiveIds,
    requestedModel: 'controlled-model',
  });
  const v3ScoredPass = await runDetailedEvaluation({
    contractVersion: SHARED_EVALUATION_V3_VERSION,
    scope: 'uc',
    mode: 'real',
    runId: 'v3-threshold-' + randomUUID(),
    attemptId: 'one',
    codeRevision: 'candidate',
    perCaseTimeoutMs: 1000,
    registrations: [v3Reg],
    selections: [
      {
        ucId: 'UC-02',
        datasetId: v3Reg.datasetId,
        datasetVersion: '1',
        level: 'model-quality',
        caseIds: fiveIds,
        requiredCases: 5,
        requiredAttacks: 0,
        configDigest: oracle,
        profileDigest: oracle,
        pricingDigest: oracle,
        adapterVersions: [v3Reg.adapterVersion],
        requestedModel: 'controlled-model',
        realAdmission: v3Admission,
      },
    ],
  });
  assert.equal(v3ScoredPass.groups[0]?.quality.verdict, 'pass');
  assert.equal(v3ScoredPass.groups[0]?.acceptance, 'pass');
  assert.equal(v3ScoredPass.acceptance, 'pass');

  const v2Base = descriptor('UC-02');
  const v2Case = v2Base.cases[0];
  assert.ok(v2Case);
  const v2Reg = registerEvaluation(
    {
      ...v2Base,
      provenance: 'real',
      cases: fiveIds.map(caseId => ({ ...v2Case, caseId, levels: ['model-quality'], gate: 'scored', classificationScored: true })),
    },
    {
      execute: async () => ({}),
      grade: async caseId => ({
        status: caseId === 'UC-02:t5' ? 'fail' : 'pass',
        classification: 'correct',
        safety: true,
        oracleDigest: oracle,
        components: { correctness: 'pass' },
      }),
    },
  );
  const v2Admission = issueRealExecutionAdmission({
    profileDigest: oracle,
    configDigest: oracle,
    pricingDigest: oracle,
    adapterVersions: [v2Reg.adapterVersion],
    caseIds: fiveIds,
    requestedModel: 'controlled-model',
  });
  const v2Report = await runAdmittedEvaluation({
    contractVersion: 'shared-evaluation-v2',
    scope: 'uc',
    mode: 'real',
    runId: 'v2-fail-correct-' + randomUUID(),
    attemptId: 'one',
    codeRevision: 'candidate',
    perCaseTimeoutMs: 1000,
    registrations: [v2Reg],
    selections: [
      {
        ucId: 'UC-02',
        datasetId: v2Reg.datasetId,
        datasetVersion: '1',
        level: 'model-quality',
        caseIds: fiveIds,
        requiredCases: 5,
        requiredAttacks: 0,
        configDigest: oracle,
        profileDigest: oracle,
        pricingDigest: oracle,
        adapterVersions: [v2Reg.adapterVersion],
        requestedModel: 'controlled-model',
        realAdmission: v2Admission,
      },
    ],
  });
  assert.equal(v2Report.groups[0]?.quality.correct, 5);
  assert.equal(v2Report.groups[0]?.quality.verdict, 'pass');

  const callerRegs: ReturnType<typeof registerDetailedEvaluation>[] = [];
  const mutReg = registerDetailedEvaluation(descriptor(), {
    execute: async () => {
      callerRegs.length = 0;
      return {};
    },
    grade: async () => ({
      status: 'pass',
      reasonCode: 'ok',
      classification: 'not-applicable',
      safety: true,
      oracleDigest: oracle,
      components: { provenance: 'pass' },
      usage: null,
      usageState: 'not-applicable',
      details: { evidenceTier: 'controlled', controlledAcceptance: 'pass', qualityAcceptance: 'not-run', reportDigest: 'sha256:' + oracle, metrics: {}, budget: null },
    }),
  });
  callerRegs.push(mutReg);
  const mutReport = await runDetailedEvaluation({
    contractVersion: SHARED_EVALUATION_V3_VERSION,
    scope: 'uc',
    mode: 'mock',
    runId: 'mut-regs-' + randomUUID(),
    attemptId: 'one',
    codeRevision: 'candidate',
    perCaseTimeoutMs: 1000,
    registrations: callerRegs,
    selections: [{ ucId: 'UC-02', datasetId: mutReg.datasetId, datasetVersion: '1', level: 'mock-behavior', caseIds: ['UC-02:fixture'], requiredCases: 1, requiredAttacks: 0, configDigest: oracle }],
  });
  assert.equal(mutReport.results[0]?.status, 'pass');
  assert.ok(mutReport.results[0]?.details);
});
