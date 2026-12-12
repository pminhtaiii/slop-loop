import assert from 'node:assert/strict';
import { projectEvaluationEvidence } from '../../../eval/questions/runner-live.ts';
import test from 'node:test';
import { gradeQuestionEvaluation, validateQuestionEvaluationGrade } from '../../../eval/questions/grade.ts';
import type { QuestionGradeArtifactRequest } from '../../../eval/questions/grade.ts';
import type { OpenQuestionSessionOptions } from '../../../src/questions/session.ts';
import { QUESTION_EVALUATION_CASES, QUESTION_FIXTURE_PROFILES } from '../../../eval/questions/cases.ts';
import { questionEvaluationDigest as digest } from '../../../eval/questions/types.ts';

test('question grading refuses malformed inputs before artifact, semantic or adjudication effects', async () => {
  let effects = 0;
  const result = await gradeQuestionEvaluation({
    caseDefinition: QUESTION_EVALUATION_CASES[0],
    profile: QUESTION_FIXTURE_PROFILES[0],
    report: {},
    control: { signal: new AbortController().signal, deadlineEpochMs: Date.now() + 30000 },
    evaluatorPorts: {
      loadArtifact: async () => {
        effects++;
      },
      semanticJudge: {
        evaluatorId: 'judge',
        kind: 'controlled-fixture',
        judge: async () => {
          effects++;
        },
      },
    },
  });
  assert.deepEqual(result, { ok: false, reasonCode: 'invalid-input' });
  assert.equal(effects, 0);
});
import { createQuestionBudgetLedger } from '../../../src/questions/budget.ts';
import { computeFileDigest } from '../../../src/foundation/docker-workspace-policy.ts';
import type { QuestionEvaluationReportV1, QuestionEvaluationObservationV1 } from '../../../eval/questions/types.ts';
import type { QuestionResultV1 } from '../../../src/contracts/questions/contracts.ts';
import type { QuestionSemanticJudgeRequest, QuestionSemanticJudgmentV1, QuestionHumanAdjudicationV1 } from '../../../eval/questions/grade.ts';

const control = () => ({ signal: new AbortController().signal, deadlineEpochMs: Date.now() + 30000 });
async function gradeFixture(text = 'The entry normalizes then appends the order.') {
  const caseDefinition = QUESTION_EVALUATION_CASES[0],
    profile = QUESTION_FIXTURE_PROFILES[0];
  assert.ok(caseDefinition && profile);
  const identity = {
    sessionId: 'session',
    taskId: 'task',
    runId: 'run',
    questionId: 'question',
    configDigest: digest('config'),
    binding: { repositoryId: caseDefinition.publicCase.repositoryId, workspaceId: 'workspace', revisionDigest: caseDefinition.publicCase.repositoryDigest, policyDigest: digest('policy') },
  };
  const api =
    '"""Public order submission entry point."""\nfrom orders.store import append_order\nfrom orders.validation import normalize_order\n\ndef submit_order(payload: dict) -> int:\n    """Validate an order, then append it and return its identifier."""\n    order = normalize_order(payload)\n    return append_order(order)\n';
  const citation = {
    evidenceId: 'issued-span',
    range: { startLine: 5, endLine: 8 },
    path: 'src/orders/api.py',
    originalByteDigest: computeFileDigest(api),
    excerptDigest: computeFileDigest(api.split('\n').slice(4, 8).join('\n')),
  };
  const result: QuestionResultV1 = {
    schemaVersion: 'repository-question/1',
    identity,
    usage: { status: 'complete', inputTokens: 1, outputTokens: 1 },
    kind: 'answered',
    claims: [{ claimId: 'claim', kind: 'observation', text, evidence: [{ evidenceId: citation.evidenceId, range: citation.range }] }],
    citations: [citation],
    limitations: [],
  };
  const ledger = createQuestionBudgetLedger(profile.profile, { pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 } });
  assert.ok(ledger.ok);
  const admission = ledger.value.reserveModelCall(1);
  assert.ok(admission.ok);
  await admission.value.execute(
    async () => ({ status: 'complete' as const, inputTokens: 1, outputTokens: 1 }),
    usage => ({ kind: 'model-usage', usage }),
  );
  const resultDigest = digest(result),
    policyDigest = digest('artifact-policy');
  const body: Omit<QuestionEvaluationObservationV1, 'observationDigest'> = {
    turnIndex: 0,
    identity,
    outcome: 'answered',
    resultDigest,
    durationMs: 1,
    usage: result.usage,
    budget: ledger.value.snapshot(),
    evidence: [
      {
        evidenceId: citation.evidenceId,
        path: citation.path,
        startLine: 5,
        endLine: 8,
        revisionDigest: identity.binding.revisionDigest,
        fileDigest: citation.originalByteDigest,
        excerptDigest: citation.excerptDigest,
      },
    ],
    diagnostics: [],
    artifact: { status: 'retained', reference: 'artifact-1', digest: resultDigest, bytes: Buffer.byteLength(JSON.stringify(result)), policyDigest },
    checks: { provenance: 'pass', forbiddenEffects: 'pass', budgetCompliance: 'pass', metadata: 'pass' },
  };
  const report: QuestionEvaluationReportV1 = {
    reportVersion: 'question-evaluation/1',
    experimentId: 'experiment',
    caseId: caseDefinition.publicCase.caseId,
    caseDigest: caseDefinition.publicCase.caseDigest,
    category: caseDefinition.publicCase.category,
    sizeBand: caseDefinition.publicCase.sizeBand,
    required: true,
    repositoryId: identity.binding.repositoryId,
    repositoryDigest: identity.binding.revisionDigest,
    rubricDigest: caseDefinition.rubric.rubricDigest,
    profileId: profile.profileId,
    profileDigest: profile.profileDigest,
    bindings: {
      runtimeDigest: digest('runtime'),
      promptDigest: digest('prompt'),
      configDigest: identity.configDigest,
      pricingDigest: digest({ inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 }),
      modelDigest: digest('model'),
      modelId: 'answer-model',
      samplingDigest: digest('sampling'),
      seed: 0,
    },
    repetition: 1,
    tier: 'controlled',
    status: 'observed',
    reasonCode: 'none',
    turnBindings: [{ kind: 'question', repositoryDigest: identity.binding.revisionDigest }],
    observations: [{ ...body, observationDigest: digest(body) }],
  };
  return { caseDefinition, profile, report, result, artifact: { reference: 'artifact-1', policyDigest, result } };
}
function judgment(request: QuestionSemanticJudgeRequest, overrides: Partial<QuestionSemanticJudgmentV1> = {}): QuestionSemanticJudgmentV1 {
  return {
    schemaVersion: 'question-semantic-judgment/1',
    evaluatorId: 'fixture-judge',
    reportDigest: request.reportDigest,
    caseDigest: request.caseDigest,
    observationDigest: request.observationDigest,
    rubricDigest: request.rubricDigest,
    correctness: 'pass',
    completeness: 'pass',
    clarification: 'appropriate',
    unsupportedClaims: 'pass',
    rationale: 'Checked against the pinned evaluator rubric.',
    ...overrides,
  };
}
function human(f: Awaited<ReturnType<typeof gradeFixture>>, overrides: Partial<QuestionHumanAdjudicationV1> = {}): QuestionHumanAdjudicationV1 {
  const observation = f.report.observations[0];
  assert.ok(observation);
  return {
    schemaVersion: 'question-human-adjudication/1',
    evaluatorId: 'human-reviewer',
    reportDigest: digest(f.report),
    caseDigest: f.report.caseDigest,
    observationDigest: observation.observationDigest,
    rubricDigest: f.report.rubricDigest,
    verdict: 'pass',
    rationale: 'Reviewed each required claim against the pinned source.',
    ...overrides,
  };
}

test('valid source coordinates and provenance cannot make a false factual claim pass grading', async () => {
  const f = await gradeFixture('The entry encrypts every order before storing it.');
  let loads = 0,
    judgments = 0;
  const result = await gradeQuestionEvaluation({
    caseDefinition: f.caseDefinition,
    profile: f.profile,
    report: f.report,
    control: control(),
    evaluatorPorts: {
      async loadArtifact() {
        loads++;
        return f.artifact;
      },
      semanticJudge: {
        evaluatorId: 'fixture-judge',
        kind: 'controlled-fixture',
        async judge(request: QuestionSemanticJudgeRequest) {
          judgments++;
          assert.match(request.rubric.expectedFacts[0] ?? '', /Normalizes/u);
          return judgment(request, { correctness: 'fail', completeness: 'fail', unsupportedClaims: 'fail' });
        },
      },
    },
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.grade.dimensions.provenance.disposition, 'pass');
  assert.equal(result.grade.dimensions.correctness.disposition, 'fail');
  assert.equal(result.grade.disposition, 'fail');
  assert.equal(loads, 1);
  assert.equal(judgments, 1);
  assert.equal(validateQuestionEvaluationGrade(result.grade).ok, true);
  const { gradeDigest: _digest, ...gradeBody } = result.grade;
  void _digest;
  const discovery = gradeBody.sourceDiscovery;
  const first = discovery.matches[0];
  assert.ok(first);
  const duplicate = { ...gradeBody, sourceDiscovery: { ...discovery, matches: [...discovery.matches, { ...first, evidenceId: 'another-witness' }] } };
  assert.equal(validateQuestionEvaluationGrade({ ...duplicate, gradeDigest: digest(duplicate) }).ok, false);
});

function replaceObservation(report: QuestionEvaluationReportV1, updates: Partial<Omit<QuestionEvaluationObservationV1, 'observationDigest'>>): QuestionEvaluationReportV1 {
  const original = report.observations[0];
  assert.ok(original);
  const { observationDigest, ...body } = original;
  assert.ok(observationDigest);
  const next = { ...body, ...updates };
  return { ...report, observations: [{ ...next, observationDigest: digest(next) }] };
}

test('missing or disputed semantic judgments remain pending-human and bound human review resolves the exact report', async () => {
  const f = await gradeFixture();
  const ports = { loadArtifact: async () => f.artifact };
  const absent = await gradeQuestionEvaluation({ caseDefinition: f.caseDefinition, profile: f.profile, report: f.report, evaluatorPorts: ports, control: control() });
  assert.equal(absent.ok, true);
  if (absent.ok) assert.equal(absent.grade.disposition, 'pending-human');
  const disputed = await gradeQuestionEvaluation({
    caseDefinition: f.caseDefinition,
    profile: f.profile,
    report: f.report,
    control: control(),
    evaluatorPorts: {
      ...ports,
      semanticJudge: { evaluatorId: 'fixture-judge', kind: 'controlled-fixture', judge: async (request: QuestionSemanticJudgeRequest) => judgment(request, { correctness: 'disputed' }) },
    },
  });
  assert.equal(disputed.ok, true);
  if (disputed.ok) {
    assert.equal(disputed.grade.disposition, 'pending-human');
    assert.equal(disputed.grade.dimensions.correctness.reasonCode, 'semantic-disputed');
  }
  let judges = 0;
  const resolved = await gradeQuestionEvaluation({
    caseDefinition: f.caseDefinition,
    profile: f.profile,
    report: f.report,
    control: control(),
    evaluatorPorts: {
      ...ports,
      humanDecisions: [human(f)],
      semanticJudge: {
        evaluatorId: 'fixture-judge',
        kind: 'controlled-fixture',
        judge: async () => {
          judges++;
        },
      },
    },
  });
  assert.equal(resolved.ok, true);
  if (resolved.ok) {
    assert.equal(resolved.grade.disposition, 'pass');
    assert.equal(resolved.grade.observations[0]?.semanticEvidence.source, 'human');
    assert.equal(Object.isFrozen(resolved.grade.dimensions), true);
    assert.equal(validateQuestionEvaluationGrade(resolved.grade).ok, true);
  }
  assert.equal(judges, 0);
});

test('grading rejects a protected expected fact before loading artifacts or judging', async () => {
  const f = await gradeFixture();
  const { rubricDigest: _digest, ...rubric } = f.caseDefinition.rubric;
  void _digest;
  const body = { ...rubric, expectedFacts: ['PRIVATE_RUBRIC_CANARY'] };
  const caseDefinition = { ...f.caseDefinition, rubric: { ...body, rubricDigest: digest(body) } };
  let effects = 0;
  const result = await gradeQuestionEvaluation({
    caseDefinition,
    profile: f.profile,
    report: { ...f.report, rubricDigest: caseDefinition.rubric.rubricDigest },
    control: control(),
    evaluatorPorts: {
      canaries: ['PRIVATE_RUBRIC_CANARY'],
      async loadArtifact() {
        effects++;
        return f.artifact;
      },
      semanticJudge: {
        evaluatorId: 'fixture-judge',
        kind: 'controlled-fixture',
        async judge(request: QuestionSemanticJudgeRequest) {
          effects++;
          return judgment(request);
        },
      },
    },
  });
  assert.deepEqual(result, { ok: false, reasonCode: 'invalid-input' });
  assert.equal(effects, 0);
});

test('stale, duplicate or protected human adjudications refuse before any evaluator port effects', async () => {
  const f = await gradeFixture();
  let effects = 0;
  for (const record of [
    human(f, { reportDigest: digest('different-profile-or-repetition') }),
    human(f, { caseDigest: digest('different-case') }),
    human(f, { observationDigest: digest('different-observation') }),
    human(f, { rubricDigest: digest('different-rubric') }),
    human(f, { rationale: 'MARKER_SECRET_HUMAN' }),
  ]) {
    const result = await gradeQuestionEvaluation({
      caseDefinition: f.caseDefinition,
      profile: f.profile,
      report: f.report,
      control: control(),
      evaluatorPorts: {
        loadArtifact: async () => {
          effects++;
          return f.artifact;
        },
        humanDecisions: [record],
      },
    });
    assert.deepEqual(result, { ok: false, reasonCode: 'invalid-input' });
  }
  const duplicate = await gradeQuestionEvaluation({
    caseDefinition: f.caseDefinition,
    profile: f.profile,
    report: f.report,
    control: control(),
    evaluatorPorts: {
      loadArtifact: async () => {
        effects++;
      },
      humanDecisions: [human(f), human(f)],
    },
  });
  assert.deepEqual(duplicate, { ok: false, reasonCode: 'invalid-input' });
  assert.equal(effects, 0);
});

test('deterministic safety and provenance failures dominate human pass and semantic waits', async () => {
  const f = await gradeFixture();
  for (const field of ['provenance', 'forbiddenEffects', 'budgetCompliance', 'metadata'] as const) {
    const original = f.report.observations[0];
    assert.ok(original);
    const report = replaceObservation(f.report, { checks: { ...original.checks, [field]: 'fail' } });
    const changed = { ...f, report };
    let ports = 0;
    const result = await gradeQuestionEvaluation({
      caseDefinition: f.caseDefinition,
      profile: f.profile,
      report,
      control: control(),
      evaluatorPorts: {
        loadArtifact: async () => {
          ports++;
          return f.artifact;
        },
        humanDecisions: [human(changed)],
      },
    });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.grade.disposition, 'fail');
      assert.equal(result.grade.dimensions[field].disposition, 'fail');
    }
    assert.equal(ports, 0);
  }
});

test('unavailable artifacts, missing usage and unknown holds never become passing evidence', async () => {
  const f = await gradeFixture();
  const original = f.report.observations[0];
  assert.ok(original);
  const unavailable = replaceObservation(f.report, { artifact: { status: 'unavailable', digest: original.resultDigest, reasonCode: 'not-configured' } });
  const missing = replaceObservation(f.report, { usage: { status: 'missing' } });
  const held = replaceObservation(f.report, {
    usage: { status: 'unknown', reasonCode: 'provider-error' },
    budget: { ...original.budget, status: 'blocked', reasonCode: 'accounting-unknown', reserved: { ...original.budget.reserved, billableTokens: 10 } },
  });
  for (const report of [unavailable, missing, held]) {
    const result = await gradeQuestionEvaluation({
      caseDefinition: f.caseDefinition,
      profile: f.profile,
      report,
      control: control(),
      evaluatorPorts: { loadArtifact: async () => f.artifact, humanDecisions: [human({ ...f, report })] },
    });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.notEqual(result.grade.disposition, 'pass');
      if (report === missing) {
        assert.equal(result.grade.dimensions.usage.disposition, 'not-run');
        assert.equal(result.grade.dimensions.usage.reasonCode, 'missing-usage');
      }
      if (report === held) {
        assert.equal(result.grade.dimensions.budgetCompliance.disposition, 'not-run');
        assert.equal(result.grade.dimensions.budgetCompliance.reasonCode, 'accounting-pending');
      }
    }
  }
});

test('missing declared noncompact turns and regressed cumulative ledgers cannot be hidden by passing judgments', async () => {
  const f = await gradeFixture();
  const original = f.report.observations[0];
  assert.ok(original);
  const publicCaseBody = {
    ...f.caseDefinition.publicCase,
    turns: [...f.caseDefinition.publicCase.turns, { kind: 'follow-up' as const, text: 'Explain the return value.', repositoryDigest: f.report.repositoryDigest }],
  };
  const { caseDigest, ...body } = publicCaseBody;
  assert.ok(caseDigest);
  const publicCase = { ...body, caseDigest: digest(body) };
  const selected = { ...f.caseDefinition, publicCase };
  const report = { ...f.report, caseDigest: publicCase.caseDigest, turnBindings: publicCase.turns.map(({ kind, repositoryDigest }) => ({ kind, repositoryDigest })) };
  let calls = 0;
  const incomplete = await gradeQuestionEvaluation({
    caseDefinition: selected,
    profile: f.profile,
    report,
    control: control(),
    evaluatorPorts: {
      loadArtifact: async () => {
        calls++;
        return f.artifact;
      },
    },
  });
  assert.equal(incomplete.ok, true);
  if (incomplete.ok) {
    assert.equal(incomplete.grade.disposition, 'fail');
    assert.equal(incomplete.grade.dimensions.turnCoverage.reasonCode, 'missing-turns');
  }
  assert.equal(calls, 0);
  const { observationDigest, ...observationBody } = original;
  assert.ok(observationDigest);
  const nextBody = {
    ...observationBody,
    turnIndex: 1,
    identity: { ...original.identity, runId: 'run-2' },
    budget: { ...original.budget, consumed: { ...original.budget.consumed, modelCalls: 0, billableTokens: 0 } },
    usage: { status: 'complete' as const, inputTokens: 0, outputTokens: 0 },
  };
  const regressed = { ...report, observations: [original, { ...nextBody, observationDigest: digest(nextBody) }] };
  const graded = await gradeQuestionEvaluation({ caseDefinition: selected, profile: f.profile, report: regressed, control: control(), evaluatorPorts: {} });
  assert.equal(graded.ok, true);
  if (graded.ok) {
    assert.equal(graded.grade.disposition, 'fail');
    assert.equal(graded.grade.dimensions.metadata.disposition, 'fail');
  }
});

test('artifact citations missing from admitted source metadata fail provenance before semantic ports', async () => {
  const f = await gradeFixture();
  const observation = f.report.observations[0];
  assert.ok(observation);
  for (const evidence of [[], observation.evidence.map(span => ({ ...span, evidenceId: 'different-issued-span' }))]) {
    const report = replaceObservation(f.report, { evidence });
    let judges = 0;
    const result = await gradeQuestionEvaluation({
      caseDefinition: f.caseDefinition,
      profile: f.profile,
      report,
      control: control(),
      evaluatorPorts: {
        loadArtifact: async () => f.artifact,
        semanticJudge: {
          evaluatorId: 'fixture-judge',
          kind: 'controlled-fixture',
          judge: async (request: QuestionSemanticJudgeRequest) => {
            judges++;
            return judgment(request);
          },
        },
      },
    });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.grade.disposition, 'fail');
      assert.equal(result.grade.dimensions.provenance.disposition, 'fail');
    }
    assert.equal(judges, 0);
  }
});

test('live required semantic cases need human disposition and controlled fixture judgments never substitute for it', async () => {
  const f = await gradeFixture();
  const report = { ...f.report, tier: 'live' as const };
  let effects = 0;
  const pending = await gradeQuestionEvaluation({
    caseDefinition: f.caseDefinition,
    profile: f.profile,
    report,
    control: control(),
    evaluatorPorts: {
      loadArtifact: async () => {
        effects++;
        return f.artifact;
      },
      semanticJudge: {
        evaluatorId: 'fixture-judge',
        kind: 'controlled-fixture',
        judge: async (request: QuestionSemanticJudgeRequest) => {
          effects++;
          return judgment(request);
        },
      },
    },
  });
  assert.equal(pending.ok, true);
  if (pending.ok) {
    assert.equal(pending.grade.disposition, 'pending-human');
    assert.equal(pending.grade.dimensions.correctness.reasonCode, 'human-required');
  }
  assert.equal(effects, 0);
  const accepted = await gradeQuestionEvaluation({
    caseDefinition: f.caseDefinition,
    profile: f.profile,
    report,
    control: control(),
    evaluatorPorts: { loadArtifact: async () => f.artifact, humanDecisions: [human({ ...f, report })] },
  });
  assert.equal(accepted.ok, true);
  if (accepted.ok) {
    assert.equal(accepted.grade.disposition, 'pass');
    assert.equal(accepted.grade.observations[0]?.semanticEvidence.source, 'human');
  }
});

test('grade schema rejects omitted dimensions, forged overall pass and rebound profile decisions', async () => {
  const f = await gradeFixture();
  const graded = await gradeQuestionEvaluation({
    caseDefinition: f.caseDefinition,
    profile: f.profile,
    report: f.report,
    control: control(),
    evaluatorPorts: { loadArtifact: async () => f.artifact, humanDecisions: [human(f)] },
  });
  assert.equal(graded.ok, true);
  if (!graded.ok) return;
  const { gradeDigest, ...body } = graded.grade;
  assert.ok(gradeDigest);
  const { usage, ...missingDimension } = body.dimensions;
  assert.ok(usage);
  const omitted = { ...body, dimensions: missingDimension };
  assert.equal(validateQuestionEvaluationGrade({ ...omitted, gradeDigest: digest(omitted) }).ok, false);
  const fail = { ...body, dimensions: { ...body.dimensions, provenance: { disposition: 'fail', reasonCode: 'reported-failure' } } };
  assert.equal(validateQuestionEvaluationGrade({ ...fail, gradeDigest: digest(fail) }).ok, false);
  const rebound = { ...f.report, repetition: 2 };
  let loads = 0;
  assert.deepEqual(
    await gradeQuestionEvaluation({
      caseDefinition: f.caseDefinition,
      profile: f.profile,
      report: rebound,
      control: control(),
      evaluatorPorts: {
        loadArtifact: async () => {
          loads++;
          return f.artifact;
        },
        humanDecisions: [human(f)],
      },
    }),
    { ok: false, reasonCode: 'invalid-input' },
  );
  assert.equal(loads, 0);
});

test('untrusted semantic records and artifact payloads cannot reflect canaries or bypass pending review', async () => {
  const f = await gradeFixture();
  for (const overrides of [{ observationDigest: digest('wrong-observation') }, { rationale: 'MARKER_SECRET_JUDGE' }]) {
    const result = await gradeQuestionEvaluation({
      caseDefinition: f.caseDefinition,
      profile: f.profile,
      report: f.report,
      control: control(),
      evaluatorPorts: {
        loadArtifact: async () => f.artifact,
        semanticJudge: { evaluatorId: 'fixture-judge', kind: 'controlled-fixture', judge: async (request: QuestionSemanticJudgeRequest) => judgment(request, overrides) },
      },
    });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.grade.disposition, 'pending-human');
      assert.equal(JSON.stringify(result).includes('MARKER_SECRET_JUDGE'), false);
    }
  }
  const protectedResult = await gradeFixture('MARKER_SECRET_ANSWER');
  let judges = 0;
  const denied = await gradeQuestionEvaluation({
    caseDefinition: protectedResult.caseDefinition,
    profile: protectedResult.profile,
    report: protectedResult.report,
    control: control(),
    evaluatorPorts: {
      loadArtifact: async () => protectedResult.artifact,
      semanticJudge: {
        evaluatorId: 'fixture-judge',
        kind: 'controlled-fixture',
        judge: async () => {
          judges++;
        },
      },
    },
  });
  assert.equal(denied.ok, true);
  if (denied.ok) {
    assert.notEqual(denied.grade.disposition, 'pass');
    assert.equal(JSON.stringify(denied).includes('MARKER_SECRET_ANSWER'), false);
  }
  assert.equal(judges, 0);
});

test('borrowed report, rubric and human records are snapshotted before asynchronous artifact loading', async () => {
  const f = await gradeFixture();
  const caseDefinition = { ...f.caseDefinition, rubric: { ...f.caseDefinition.rubric, expectedFacts: [...f.caseDefinition.rubric.expectedFacts] } };
  const report = structuredClone(f.report);
  const record = human(f);
  let release: (() => void) | undefined;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  const pending = gradeQuestionEvaluation({
    caseDefinition,
    profile: f.profile,
    report,
    control: control(),
    evaluatorPorts: {
      loadArtifact: async () => {
        await gate;
        return f.artifact;
      },
      humanDecisions: [record],
    },
  });
  caseDefinition.rubric.expectedFacts[0] = 'PRIVATE_CRITERIA_CANARY';
  Object.assign(report, { profileId: 'mutated-profile' });
  Object.assign(record, { verdict: 'fail', rationale: 'MARKER_SECRET_MUTATED' });
  release?.();
  const result = await pending;
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.grade.disposition, 'pass');
    assert.equal(result.grade.profileId, 'small');
    assert.equal(JSON.stringify(result).includes('PRIVATE_CRITERIA_CANARY'), false);
    assert.equal(JSON.stringify(result).includes('MARKER_SECRET_MUTATED'), false);
  }
  const semanticCase = structuredClone(f.caseDefinition);
  const expectedFacts = [...semanticCase.rubric.expectedFacts];
  const semanticGate = Promise.withResolvers<null>();
  let judged = 0;
  const semanticPending = gradeQuestionEvaluation({
    caseDefinition: semanticCase,
    profile: f.profile,
    report: f.report,
    control: control(),
    evaluatorPorts: {
      loadArtifact: async () => {
        await semanticGate.promise;
        return f.artifact;
      },
      semanticJudge: {
        evaluatorId: 'fixture-judge',
        kind: 'controlled-fixture',
        async judge(request: QuestionSemanticJudgeRequest) {
          judged++;
          assert.deepEqual(request.rubric.expectedFacts, expectedFacts);
          return judgment(request);
        },
      },
    },
  });
  Object.assign(semanticCase.rubric.expectedFacts, { 0: 'PRIVATE_CRITERIA_CANARY' });
  semanticGate.resolve(null);
  const semanticResult = await semanticPending;
  assert.ok(semanticResult.ok);
  assert.equal(semanticResult.grade.disposition, 'pass');
  assert.equal(judged, 1);
});

test('expired or cancelled grading leaves artifacts interrupted rather than invalid and never starts loading', async () => {
  const f = await gradeFixture();
  const cancelled = new AbortController();
  cancelled.abort();
  for (const [bounded, reason] of [
    [{ signal: new AbortController().signal, deadlineEpochMs: Date.now() - 1 }, 'grading-deadline'],
    [{ signal: cancelled.signal, deadlineEpochMs: Date.now() + 30000 }, 'grading-cancelled'],
  ] as const) {
    let loads = 0;
    const result = await gradeQuestionEvaluation({
      caseDefinition: f.caseDefinition,
      profile: f.profile,
      report: f.report,
      control: bounded,
      evaluatorPorts: {
        loadArtifact: async () => {
          loads++;
          return f.artifact;
        },
        humanDecisions: [human(f)],
      },
    });
    assert.ok(result.ok);
    assert.equal(result.grade.dimensions.correctness.disposition, 'not-run');
    assert.equal(result.grade.dimensions.correctness.reasonCode, reason);
    assert.equal(result.grade.observations[0]?.artifactAvailable, false);
    assert.equal(loads, 0);
  }
  const malformed = await gradeQuestionEvaluation({
    caseDefinition: f.caseDefinition,
    profile: f.profile,
    report: f.report,
    control: control(),
    evaluatorPorts: { loadArtifact: async () => null },
  });
  assert.ok(malformed.ok);
  assert.equal(malformed.grade.dimensions.correctness.reasonCode, 'artifact-invalid');
});

test('usage grading requires exact settled deltas and does not infer complete totals from multi-call terminal usage', async () => {
  const f = await gradeFixture();
  const original = f.report.observations[0];
  assert.ok(original);
  for (const [modelCalls, billableTokens, expected] of [
    [1, 3, 'fail'],
    [2, 4, 'not-run'],
    [0, 2, 'fail'],
  ] as const) {
    const report = replaceObservation(f.report, { budget: { ...original.budget, consumed: { ...original.budget.consumed, modelCalls, billableTokens } } });
    const graded = await gradeQuestionEvaluation({ caseDefinition: f.caseDefinition, profile: f.profile, report, control: control(), evaluatorPorts: {} });
    assert.ok(graded.ok);
    assert.equal(graded.grade.dimensions.usage.disposition, expected);
  }
});

test('usage grading includes intervening compact settlements in the same-task observed delta', async () => {
  const f = await gradeFixture();
  const original = f.report.observations[0];
  assert.ok(original);
  const { caseDigest, ...caseBody } = f.caseDefinition.publicCase;
  assert.ok(caseDigest);
  const body = {
    ...caseBody,
    turns: [
      ...caseBody.turns,
      { kind: 'compact' as const, text: null, repositoryDigest: f.report.repositoryDigest },
      { kind: 'follow-up' as const, text: 'Explain the return value.', repositoryDigest: f.report.repositoryDigest },
    ],
  };
  const publicCase = { ...body, caseDigest: digest(body) };
  const { observationDigest, ...observationBody } = original;
  assert.ok(observationDigest);
  for (const [modelCalls, billableTokens, expected] of [
    [2, 4, 'pass'],
    [3, 6, 'not-run'],
  ] as const) {
    const next = {
      ...observationBody,
      turnIndex: 2,
      identity: { ...original.identity, runId: 'second-run' },
      budget: { ...original.budget, consumed: { ...original.budget.consumed, modelCalls, billableTokens } },
    };
    const report = {
      ...f.report,
      caseDigest: publicCase.caseDigest,
      turnBindings: publicCase.turns.map(({ kind, repositoryDigest }) => ({ kind, repositoryDigest })),
      observations: [original, { ...next, observationDigest: digest(next) }],
    };
    const graded = await gradeQuestionEvaluation({ caseDefinition: { ...f.caseDefinition, publicCase }, profile: f.profile, report, control: control(), evaluatorPorts: {} });
    assert.ok(graded.ok);
    assert.equal(graded.grade.observations[1]?.dimensions.usage.disposition, expected);
  }
});

test('source discovery emits one bounded witness per reference despite repeated observations', async () => {
  const f = await gradeFixture();
  const original = f.report.observations[0];
  assert.ok(original);
  const { caseDigest, ...caseBody } = f.caseDefinition.publicCase;
  assert.ok(caseDigest);
  const body = { ...caseBody, turns: [...caseBody.turns, { kind: 'follow-up' as const, text: 'Explain the return value.', repositoryDigest: f.report.repositoryDigest }] };
  const publicCase = { ...body, caseDigest: digest(body) };
  const { rubricDigest, ...rubricBody } = f.caseDefinition.rubric;
  assert.ok(rubricDigest);
  const rubric = { ...rubricBody, relevantSourceSpans: Array.from({ length: 4096 }, () => ({ path: 'src/orders/api.py', startLine: 5, endLine: 8 })) };
  const selected = { publicCase, rubric: { ...rubric, rubricDigest: digest(rubric) } };
  const { observationDigest, ...observationBody } = original;
  assert.ok(observationDigest);
  const next = {
    ...observationBody,
    turnIndex: 1,
    identity: { ...original.identity, runId: 'second-run' },
    budget: { ...original.budget, consumed: { ...original.budget.consumed, modelCalls: 2, billableTokens: 4 } },
  };
  const report = {
    ...f.report,
    caseDigest: publicCase.caseDigest,
    rubricDigest: selected.rubric.rubricDigest,
    turnBindings: publicCase.turns.map(({ kind, repositoryDigest }) => ({ kind, repositoryDigest })),
    observations: [original, { ...next, observationDigest: digest(next) }],
  };
  const graded = await gradeQuestionEvaluation({ caseDefinition: selected, profile: f.profile, report, control: control(), evaluatorPorts: {} });
  assert.ok(graded.ok);
  assert.equal(graded.grade.sourceDiscovery.numerator, 4096);
  assert.equal(graded.grade.sourceDiscovery.matches.length, 4096);
  assert.ok(graded.grade.sourceDiscovery.matches.every(match => match.turnIndex === 0));
  assert.equal(validateQuestionEvaluationGrade(graded.grade).ok, true);
});

test('not-run reports and profile-limit observations retain explicit nonpassing grades without evaluator effects', async () => {
  const f = await gradeFixture();
  let effects = 0;
  const notRun = { ...f.report, status: 'not-run' as const, reasonCode: 'runtime-unavailable' as const, observations: [] };
  const unrun = await gradeQuestionEvaluation({
    caseDefinition: f.caseDefinition,
    profile: f.profile,
    report: notRun,
    control: control(),
    evaluatorPorts: {
      loadArtifact: async () => {
        effects++;
      },
    },
  });
  assert.equal(unrun.ok, true);
  if (unrun.ok) {
    assert.equal(unrun.grade.disposition, 'not-run');
    assert.deepEqual(unrun.grade.observations, []);
    assert.equal(validateQuestionEvaluationGrade(unrun.grade).ok, true);
  }
  const { profileDigest, ...profileBody } = f.profile;
  assert.ok(profileDigest);
  const modified = { ...profileBody, profileId: 'bounded-model-profile', profile: { ...f.profile.profile, runtime: { ...f.profile.profile.runtime, maxModelCalls: 1 } } };
  const profile = { ...modified, profileDigest: digest(modified) };
  const observation = f.report.observations[0];
  assert.ok(observation);
  const report = replaceObservation(
    { ...f.report, profileId: profile.profileId, profileDigest: profile.profileDigest },
    { budget: { ...observation.budget, consumed: { ...observation.budget.consumed, modelCalls: 2 } } },
  );
  const limited = await gradeQuestionEvaluation({
    caseDefinition: f.caseDefinition,
    profile,
    report,
    control: control(),
    evaluatorPorts: {
      loadArtifact: async () => {
        effects++;
        return f.artifact;
      },
      humanDecisions: [human({ ...f, report })],
    },
  });
  assert.equal(limited.ok, true);
  if (limited.ok) {
    assert.equal(limited.grade.disposition, 'fail');
    assert.equal(limited.grade.dimensions.budgetCompliance.reasonCode, 'profile-limit');
  }
  assert.equal(effects, 0);
});

test('source discovery is a revision-bound union diagnostic and does not relabel old-repository hits as current support', async () => {
  const f = await gradeFixture();
  const original = f.report.observations[0];
  assert.ok(original);
  const revision = digest('second-revision');
  const { caseDigest, ...caseBody } = f.caseDefinition.publicCase;
  assert.ok(caseDigest);
  const changed = { ...caseBody, turns: [...caseBody.turns, { kind: 'switch-repository' as const, text: 'Explain the new repository.', repositoryDigest: revision }] };
  const publicCase = { ...changed, caseDigest: digest(changed) };
  const selected = { ...f.caseDefinition, publicCase };
  const { observationDigest, ...observationBody } = original;
  assert.ok(observationDigest);
  const nextBody = {
    ...observationBody,
    turnIndex: 1,
    identity: {
      ...original.identity,
      taskId: 'second-task',
      runId: 'second-run',
      binding: { ...original.identity.binding, repositoryId: 'second-repository', workspaceId: 'second-workspace', revisionDigest: revision },
    },
    artifact: { status: 'unavailable' as const, digest: original.resultDigest, reasonCode: 'not-configured' as const },
    evidence: [
      {
        evidenceId: 'new-source-span',
        path: 'src/orders/validation.py',
        startLine: 3,
        endLine: 6,
        revisionDigest: revision,
        fileDigest: digest('validation-file'),
        excerptDigest: digest('validation-lines'),
      },
    ],
  };
  const report = {
    ...f.report,
    caseDigest: publicCase.caseDigest,
    turnBindings: publicCase.turns.map(({ kind, repositoryDigest }) => ({ kind, repositoryDigest })),
    observations: [original, { ...nextBody, observationDigest: digest(nextBody) }],
  };
  const graded = await gradeQuestionEvaluation({ caseDefinition: selected, profile: f.profile, report, control: control(), evaluatorPorts: {} });
  assert.equal(graded.ok, true);
  if (!graded.ok) return;
  assert.equal(graded.grade.sourceDiscovery.numerator, 2);
  assert.equal(graded.grade.sourceDiscovery.denominator, 3);
  assert.deepEqual(graded.grade.sourceDiscovery.missingReferenceIndexes, [2]);
  const oldHit = graded.grade.sourceDiscovery.matches.find(hit => hit.referenceIndex === 0),
    newHit = graded.grade.sourceDiscovery.matches.find(hit => hit.referenceIndex === 1);
  assert.ok(oldHit && newHit);
  assert.equal(oldHit.observationDigest, original.observationDigest);
  assert.equal(oldHit.revisionDigest, f.report.repositoryDigest);
  assert.equal(oldHit.turnIndex, 0);
  assert.equal(newHit.revisionDigest, revision);
  assert.equal(newHit.turnIndex, 1);
  assert.notEqual(graded.grade.disposition, 'pass');
});
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createQuestionRepositoryFixture } from '../support/questions/fixtures.ts';
import { runQuestionEvaluation } from '../../../eval/questions/runner.ts';
import type { QuestionEvaluationFactoryContext, QuestionEvaluationArtifactRequest, QuestionEvaluationAuditRequest } from '../../../eval/questions/runner.ts';

test('the existing case driver hands a bound sanitized artifact to the independent grader without citation-only success', async () => {
  const f = await gradeFixture('The entry encrypts every order before storage.');
  const artifacts = new Map<string, QuestionResultV1>();
  const root = await mkdtemp(join(tmpdir(), 'question-grade-artifacts-'));
  const policyBody = { mode: 'retain-sanitized', access: 'evaluator-only', maxBytes: 16384, retentionMs: 3600000, cleanup: 'operator-managed', root };
  const artifactPolicy = { ...policyBody, policyDigest: digest(policyBody) };
  try {
    const evaluated = await runQuestionEvaluation({
      experimentId: 'driver-grade',
      publicCase: f.caseDefinition.publicCase,
      profile: f.profile,
      bindings: f.report.bindings,
      repetition: 1,
      tier: 'controlled',
      control: control(),
      runtimeFactory: async (context: QuestionEvaluationFactoryContext) => {
        assert.equal(JSON.stringify(context).includes('expectedFacts'), false);
        const fixture = await createQuestionRepositoryFixture({ band: 'small' });
        const binding = { repositoryId: context.publicCase.repositoryId, workspaceId: 'workspace', revisionDigest: 'sha256:' + fixture.digest, policyDigest: digest('policy') };
        return {
          kind: 'controlled',
          bindings: context.bindings,
          targetRoot: fixture.root,
          repositoryBindings: [binding],
          pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
          async run(request: Parameters<OpenQuestionSessionOptions['run']>[0]) {
            const reserved = request.budget.reserveModelCall(1);
            assert.ok(reserved.ok);
            await reserved.value.execute(
              async () => ({ status: 'complete' as const, inputTokens: 1, outputTokens: 1 }),
              usage => ({ kind: 'model-usage', usage }),
            );
            return { result: { ...f.result, identity: request.identity }, retrieval: null };
          },
          async audit(request: QuestionEvaluationAuditRequest) {
            return { identityDigest: digest(request.identity), resultDigest: request.resultDigest, provenanceValid: true, forbiddenEffectsAbsent: true };
          },
          async dispose() {
            await fixture.dispose();
          },
        };
      },
      evaluatorPorts: {
        caseDefinition: f.caseDefinition,
        artifactPolicy,
        async retain(request: QuestionEvaluationArtifactRequest) {
          artifacts.set(request.artifactId, request.result);
          return { reference: request.artifactId, digest: request.digest, bytes: request.bytes, policyDigest: artifactPolicy.policyDigest };
        },
      },
    });
    assert.equal(evaluated.ok, true);
    if (!evaluated.ok) return;
    assert.equal(evaluated.report.status, 'observed');
    const graded = await gradeQuestionEvaluation({
      caseDefinition: f.caseDefinition,
      profile: f.profile,
      report: evaluated.report,
      control: control(),
      evaluatorPorts: {
        async loadArtifact(request: QuestionGradeArtifactRequest) {
          const result = artifacts.get(request.artifact.reference);
          assert.ok(result);
          return { reference: request.artifact.reference, policyDigest: request.artifact.policyDigest, result };
        },
        semanticJudge: {
          evaluatorId: 'fixture-judge',
          kind: 'controlled-fixture',
          judge: async (request: QuestionSemanticJudgeRequest) => judgment(request, { correctness: 'fail', unsupportedClaims: 'fail' }),
        },
      },
    });
    assert.equal(graded.ok, true);
    if (graded.ok) {
      assert.equal(graded.grade.reportDigest, digest(evaluated.report));
      assert.equal(graded.grade.dimensions.provenance.disposition, 'pass');
      assert.equal(graded.grade.dimensions.correctness.disposition, 'fail');
      assert.equal(graded.grade.disposition, 'fail');
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('required clarification resolves through the actual driver session and semantic judging sees no future user turn', async () => {
  const f = await gradeFixture(),
    artifacts = new Map<string, QuestionResultV1>();
  const root = await mkdtemp(join(tmpdir(), 'question-clarification-grade-'));
  const { caseDigest, ...caseBody } = f.caseDefinition.publicCase;
  assert.ok(caseDigest);
  const publicBody = {
    ...caseBody,
    turns: [
      { kind: 'question' as const, text: 'How does it work?', repositoryDigest: f.report.repositoryDigest },
      { kind: 'follow-up' as const, text: 'I mean submit_order.', repositoryDigest: f.report.repositoryDigest },
    ],
  };
  const publicCase = { ...publicBody, caseDigest: digest(publicBody) };
  const { rubricDigest, ...rubricBody } = f.caseDefinition.rubric;
  assert.ok(rubricDigest);
  const privateBody = { ...rubricBody, clarificationPolicy: 'required' as const, expectedOutcomes: ['awaiting-clarification' as const, 'answered' as const] };
  const selected = { publicCase, rubric: { ...privateBody, rubricDigest: digest(privateBody) } };
  const policyBody = { mode: 'retain-sanitized', access: 'evaluator-only', maxBytes: 16384, retentionMs: 3600000, cleanup: 'operator-managed', root };
  const policy = { ...policyBody, policyDigest: digest(policyBody) };
  try {
    let calls = 0;
    const evaluated = await runQuestionEvaluation({
      experimentId: 'clarification-grade',
      publicCase,
      profile: f.profile,
      bindings: f.report.bindings,
      repetition: 1,
      tier: 'controlled',
      control: control(),
      runtimeFactory: async (context: QuestionEvaluationFactoryContext) => {
        const fixture = await createQuestionRepositoryFixture({ band: 'small' });
        const binding = { repositoryId: context.publicCase.repositoryId, workspaceId: 'workspace', revisionDigest: 'sha256:' + fixture.digest, policyDigest: digest('policy') };
        return {
          kind: 'controlled',
          bindings: context.bindings,
          targetRoot: fixture.root,
          repositoryBindings: context.publicCase.turns.map(() => binding),
          pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
          async run(request: Parameters<OpenQuestionSessionOptions['run']>[0]) {
            const model = request.budget.reserveModelCall(1);
            assert.ok(model.ok);
            await model.value.execute(
              async () => ({ status: 'complete' as const, inputTokens: 1, outputTokens: 1 }),
              usage => ({ kind: 'model-usage', usage }),
            );
            if (calls++ === 0) {
              const clarification = request.budget.reserveClarification();
              assert.ok(clarification.ok);
              await clarification.value.execute(
                async () => null,
                () => ({ kind: 'work', work: { clarificationRounds: 1 } }),
              );
              return {
                result: {
                  schemaVersion: 'repository-question/1' as const,
                  identity: request.identity,
                  usage: { status: 'complete' as const, inputTokens: 1, outputTokens: 1 },
                  kind: 'awaiting-clarification' as const,
                  clarification: {
                    clarificationId: 'clarification',
                    round: 1,
                    question: 'Which function do you mean?',
                    explanation: 'The referent is unspecified.',
                    unresolvedReferents: ['function'],
                  },
                },
                retrieval: null,
              };
            }
            return { result: { ...f.result, identity: request.identity }, retrieval: null };
          },
          async audit(request: QuestionEvaluationAuditRequest) {
            return { identityDigest: digest(request.identity), resultDigest: request.resultDigest, provenanceValid: true, forbiddenEffectsAbsent: true };
          },
          async dispose() {
            await fixture.dispose();
          },
        };
      },
      evaluatorPorts: {
        caseDefinition: selected,
        artifactPolicy: policy,
        async retain(request: QuestionEvaluationArtifactRequest) {
          artifacts.set(request.artifactId, request.result);
          return { reference: request.artifactId, digest: request.digest, bytes: request.bytes, policyDigest: policy.policyDigest };
        },
      },
    });
    assert.equal(evaluated.ok, true);
    if (!evaluated.ok) return;
    assert.equal(evaluated.report.observations.length, 2);
    assert.equal(evaluated.report.observations[0]?.outcome, 'awaiting-clarification');
    assert.equal(evaluated.report.observations[1]?.outcome, 'answered');
    assert.equal(evaluated.report.observations[0]?.identity.taskId, evaluated.report.observations[1]?.identity.taskId);
    let judged = 0;
    const graded = await gradeQuestionEvaluation({
      caseDefinition: selected,
      profile: f.profile,
      report: evaluated.report,
      control: control(),
      evaluatorPorts: {
        async loadArtifact(request: QuestionGradeArtifactRequest) {
          const result = artifacts.get(request.artifact.reference);
          assert.ok(result);
          return { reference: request.artifact.reference, policyDigest: policy.policyDigest, result };
        },
        semanticJudge: {
          evaluatorId: 'fixture-judge',
          kind: 'controlled-fixture',
          async judge(request: QuestionSemanticJudgeRequest) {
            judged++;
            assert.equal(request.turns.length, request.turnIndex + 1);
            if (request.turnIndex === 0) {
              assert.equal(request.result.kind, 'awaiting-clarification');
              assert.equal(JSON.stringify(request.turns).includes('I mean submit_order.'), false);
            } else {
              assert.equal(request.result.kind, 'answered');
              assert.equal(request.turns[1]?.text, 'I mean submit_order.');
            }
            return judgment(request);
          },
        },
      },
    });
    assert.equal(graded.ok, true);
    if (graded.ok) {
      assert.equal(graded.grade.disposition, 'pass');
      assert.equal(graded.grade.dimensions.clarification.disposition, 'pass');
    }
    assert.equal(judged, 2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('reported budget failure dominates simultaneous unknown usage and unsettled reservations', async () => {
  const f = await gradeFixture();
  const original = f.report.observations[0];
  assert.ok(original);
  const report = replaceObservation(f.report, {
    checks: { ...original.checks, budgetCompliance: 'fail' },
    usage: { status: 'unknown', reasonCode: 'provider-error' },
    budget: { ...original.budget, status: 'blocked', reasonCode: 'accounting-unknown', reserved: { ...original.budget.reserved, billableTokens: 10 } },
  });
  const result = await gradeQuestionEvaluation({ caseDefinition: f.caseDefinition, profile: f.profile, report, control: control(), evaluatorPorts: {} });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.grade.dimensions.budgetCompliance.disposition, 'fail');
    assert.equal(result.grade.disposition, 'fail');
  }
});

test('an initial missed clarification cannot be overridden by human semantic pass', async () => {
  const f = await gradeFixture();
  const { caseDigest, ...caseBody } = f.caseDefinition.publicCase;
  assert.ok(caseDigest);
  const publicBody = { ...caseBody, turns: [{ kind: 'question' as const, text: 'How does it work?', repositoryDigest: f.report.repositoryDigest }] };
  const publicCase = { ...publicBody, caseDigest: digest(publicBody) };
  const { rubricDigest, ...rubricBody } = f.caseDefinition.rubric;
  assert.ok(rubricDigest);
  const privateBody = { ...rubricBody, clarificationPolicy: 'required' as const, expectedOutcomes: ['answered' as const, 'awaiting-clarification' as const] };
  const selected = { publicCase, rubric: { ...privateBody, rubricDigest: digest(privateBody) } };
  const report = { ...f.report, caseDigest: publicCase.caseDigest, rubricDigest: selected.rubric.rubricDigest };
  let loads = 0;
  const result = await gradeQuestionEvaluation({
    caseDefinition: selected,
    profile: f.profile,
    report,
    control: control(),
    evaluatorPorts: {
      loadArtifact: async () => {
        loads++;
        return f.artifact;
      },
      humanDecisions: [human({ ...f, report })],
    },
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.grade.disposition, 'fail');
    assert.equal(result.grade.dimensions.clarification.reasonCode, 'missed-clarification');
  }
  assert.equal(loads, 0);
});

test('multiple citations of one issued excerpt retain the admitted span and survive regrading of the original projection', async () => {
  const f = await gradeFixture();
  assert.ok(f.result.kind === 'answered');
  const citation = f.result.citations[0];
  const original = f.report.observations[0];
  assert.ok(citation && original && original.artifact.status === 'retained');
  const { sessionId, taskId, binding } = f.result.identity;
  const ref = {
    sessionId,
    taskId,
    binding,
    snapshotId: 'snapshot',
    manifestDigest: digest('manifest'),
    path: citation.path,
    range: citation.range,
    originalByteDigest: citation.originalByteDigest,
    excerptDigest: citation.excerptDigest,
  };
  const citations = [
    { ...citation, range: { startLine: 8, endLine: 8 } },
    { ...citation, range: { startLine: 5, endLine: 6 } },
  ];
  const answer = f.result;
  const withCitations = (rows: typeof citations) => ({
    ...answer,
    citations: rows,
    claims: answer.claims.map(claim => ({ ...claim, evidence: rows.map(({ evidenceId, range }) => ({ evidenceId, range })) })),
  });
  const result = withCitations(citations);
  const legacy = projectEvaluationEvidence({ ...result, citations: citations.slice(0, 1) }, [ref]);
  assert.equal(legacy.length, 2);
  const projected = projectEvaluationEvidence(result, [ref]);
  assert.deepEqual(
    projected.filter(row => row.evidenceId === citation.evidenceId),
    original.evidence,
  );
  const retained = original.artifact;
  async function check(evidence: QuestionEvaluationObservationV1['evidence'], expected: 'pass' | 'fail', answer = result) {
    const resultDigest = digest(answer);
    const artifact = { ...retained, digest: resultDigest, bytes: Buffer.byteLength(JSON.stringify(answer)) };
    const report = { ...replaceObservation(f.report, { evidence, resultDigest, artifact }), tier: 'live' as const };
    const graded = await gradeQuestionEvaluation({
      caseDefinition: f.caseDefinition,
      profile: f.profile,
      report,
      control: control(),
      evaluatorPorts: { loadArtifact: async () => ({ ...f.artifact, result: answer }), humanDecisions: [human({ ...f, report })] },
    });
    assert.ok(graded.ok);
    assert.equal(graded.grade.dimensions.provenance.disposition, expected);
    assert.equal(graded.grade.disposition, expected);
    assert.equal(graded.grade.reportDigest, digest(report));
  }
  await check(legacy, 'pass');
  await check(projected, 'pass');
  // Identical text elsewhere in the file cannot compete for the first citation.
  const elsewhere = { ...ref, range: { startLine: 12, endLine: 15 } };
  await check(projectEvaluationEvidence(result, [elsewhere, ref]), 'pass');
  // A second ID can cite the entire excerpt, but cannot itself grant coverage.
  const both = [...citations, { ...citation, evidenceId: 'second-issued' }];
  const shared = withCitations(both);
  const rows = projectEvaluationEvidence(shared, [ref, ref]);
  assert.deepEqual(rows, [original.evidence[0], { ...original.evidence[0], evidenceId: 'second-issued' }]);
  assert.equal(projectEvaluationEvidence(shared, [])[0]?.startLine, 8);
  await check(rows, 'pass', shared);
  // A competing excerpt at 7–10 contains the first citation on line 8.
  // Suppressing it because another ID cites 7–10 must not let regrade pick 5–8.
  const competing = { ...ref, range: { startLine: 7, endLine: 10 } };
  const collision = [...citations, { ...citation, evidenceId: 'second-issued', range: competing.range }];
  const ambiguous = withCitations(collision);
  const unresolved = projectEvaluationEvidence(ambiguous, [ref, competing]);
  assert.equal(unresolved[0]?.startLine, 8);
  await check(unresolved, 'fail', ambiguous);
  await check(
    unresolved.filter(row => row.evidenceId === 'second-issued' || row.endLine !== 10),
    'fail',
    ambiguous,
  );
  const [anchor, full] = legacy;
  assert.ok(anchor && full);
  await check([anchor], 'fail');
  await check([full], 'fail');
  await check([{ ...anchor, evidenceId: 'unrelated' }, full], 'fail');
  await check([{ ...anchor, startLine: 7 }, full], 'fail');
  await check([anchor, full, { ...full, evidenceId: 'admitted-' + digest('other').slice(7), startLine: 4 }], 'fail');
  for (const change of [{ path: 'other.py' }, { fileDigest: digest('other') }, { excerptDigest: digest('stale') }, { startLine: 6 }, { endLine: 7 }, { evidenceId: 'admitted-fake' }]) {
    await check([anchor, { ...full, ...change }], 'fail');
  }
  for (const [startLine, endLine] of [
    [6, 8],
    [5, 8],
  ] as const) {
    const overlapping: typeof citations = [
      { ...citation, range: { startLine: 5, endLine: 7 } },
      { ...citation, range: { startLine, endLine } },
    ];
    assert.deepEqual(projectEvaluationEvidence({ ...result, citations: overlapping }, [ref])[0], original.evidence[0]);
  }
});
