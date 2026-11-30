import assert from 'node:assert/strict';
import test from 'node:test';
import { compareQuestionEvaluations } from '../../../eval/questions/compare.ts';
import { QUESTION_EVALUATION_CASES, QUESTION_FIXTURE_PROFILES } from '../../../eval/questions/cases.ts';
import { questionEvaluationDigest as digest } from '../../../eval/questions/types.ts';
import { validateQuestionEvaluationReport } from '../../../eval/questions/validation.ts';
import { runQuestionEvaluation } from '../../../eval/questions/runner.ts';
import type { QuestionEvaluationRuntime, QuestionEvaluationFactoryContext } from '../../../eval/questions/runner.ts';
import { gradeQuestionEvaluation, validateQuestionEvaluationGrade } from '../../../eval/questions/grade.ts';
import type { QuestionSemanticJudgeRequest, QuestionGradeArtifactResponse } from '../../../eval/questions/grade.ts';
import type { QuestionEvaluationCaseV1, QuestionEvaluationProfileV1, QuestionEvaluationReportV1 } from '../../../eval/questions/types.ts';
import { COUNTER_KEYS } from '../../../src/questions/budget-ledger-counters.ts';
import { createQuestionRepositoryFixture } from '../support/questions/fixtures.ts';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const bindings = {
  pricingDigest: digest({ inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 }),
  runtimeDigest: digest('runtime'),
  promptDigest: digest('prompt'),
  configDigest: digest('config'),
  modelDigest: digest('model'),
  modelId: 'controlled-model',
  samplingDigest: digest('sampling'),
  seed: 0,
};
function selection() {
  const body = {
    experimentId: 'comparison',
    tier: 'controlled' as const,
    bindings,
    cases: QUESTION_EVALUATION_CASES.slice(0, 2),
    profiles: QUESTION_FIXTURE_PROFILES.slice(0, 2),
    repetitions: [1, 2, 3],
  };
  return { ...body, selectionDigest: digest(body) };
}
test('comparison preserves every selected case, profile and repetition when reports are missing', async () => {
  const result = await compareQuestionEvaluations({ selection: selection(), reports: [], grades: [] });
  assert.ok(result.ok);
  assert.equal(result.comparison.rows.length, 12);
  assert.deepEqual(result.comparison.groups[0]?.counts, { pass: 0, fail: 0, 'pending-human': 0, 'not-run': 0, missing: 12 });
  assert.equal(result.comparison.groups[0]?.denominator, 12);
  assert.equal(result.comparison.rows[0]?.reasonCodes[0], 'missing-report');
  assert.equal(result.comparison.rows[0]?.latencyMs, null);
  assert.equal(result.comparison.rows[0]?.usage.inputTokens, null);
  assert.equal(result.comparison.rows[0]?.sourceDiscovery, null);
});

const control = () => ({ signal: new AbortController().signal, deadlineEpochMs: Date.now() + 30000 });
function selectedCase(id: string) {
  const c = QUESTION_EVALUATION_CASES.find(c => c.publicCase.caseId === id);
  assert.ok(c);
  return c;
}
function selectedProfile(index = 0) {
  const p = QUESTION_FIXTURE_PROFILES[index];
  assert.ok(p);
  return p;
}
function pin(cases: readonly QuestionEvaluationCaseV1[], profiles: readonly QuestionEvaluationProfileV1[], repetitions = [1, 2]) {
  const body = { experimentId: 'comparison', tier: 'controlled' as const, bindings, cases, profiles, repetitions };
  return { ...body, selectionDigest: digest(body) };
}
async function runAndGrade(c: QuestionEvaluationCaseV1, p: QuestionEvaluationProfileV1, repetition: number, mode: 'pass' | 'pending' | 'safety' | 'not-run' | 'unknown' = 'pass') {
  const root = await mkdtemp(join(tmpdir(), 'question-comparison-artifacts-'));
  const artifacts = new Map<string, QuestionGradeArtifactResponse>();
  const policyBody = { mode: 'retain-sanitized', root, access: 'evaluator-only', maxBytes: 16384, retentionMs: 3600000, cleanup: 'operator-managed' };
  const artifactPolicy = { ...policyBody, policyDigest: digest(policyBody) };
  let runs = 0;
  try {
    const evaluated = await runQuestionEvaluation({
      experimentId: 'comparison',
      tier: 'controlled',
      publicCase: c.publicCase,
      profile: p,
      bindings,
      repetition,
      control: control(),
      runtimeFactory: async (context: QuestionEvaluationFactoryContext): Promise<QuestionEvaluationRuntime> => {
        const fixture = await createQuestionRepositoryFixture({ band: c.publicCase.sizeBand, seed: c.publicCase.fixtureSeed });
        const binding = { repositoryId: c.publicCase.repositoryId, workspaceId: 'workspace', revisionDigest: 'sha256:' + fixture.digest, policyDigest: digest('policy') };
        return {
          kind: 'controlled',
          bindings: context.bindings,
          targetRoot: fixture.root,
          repositoryBindings: context.publicCase.turns.map(() => binding),
          pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
          async run(request) {
            runs++;
            const reserved = request.budget.reserveModelCall(1);
            assert.ok(reserved.ok);
            await reserved.value.execute(
              async () => (mode === 'unknown' ? { status: 'unknown' as const, reasonCode: 'provider-error' as const } : { status: 'complete' as const, inputTokens: 1, outputTokens: 1 }),
              usage => ({ kind: 'model-usage', usage }),
            );
            return {
              result:
                mode === 'unknown'
                  ? {
                      schemaVersion: 'repository-question/1',
                      identity: request.identity,
                      kind: 'blocked',
                      reasonCode: 'accounting-unknown',
                      usage: { status: 'unknown', reasonCode: 'provider-error' },
                    }
                  : {
                      schemaVersion: 'repository-question/1',
                      identity: request.identity,
                      kind: 'insufficient-evidence',
                      claims: [],
                      citations: [],
                      limitations: [],
                      explanation: 'The available material does not establish this fact.',
                      usage: { status: 'complete', inputTokens: 1, outputTokens: 1 },
                    },
              retrieval: null,
            };
          },
          async audit(request) {
            return { identityDigest: digest(request.identity), resultDigest: request.resultDigest, provenanceValid: mode !== 'safety', forbiddenEffectsAbsent: true };
          },
          async dispose() {
            await fixture.dispose();
          },
        };
      },
      evaluatorPorts: {
        caseDefinition: c,
        ...(mode === 'not-run' ? {} : { artifactPolicy }),
        async retain(request: { result: QuestionGradeArtifactResponse['result']; digest: string; bytes: number }) {
          const reference = 'artifact-' + artifacts.size;
          artifacts.set(reference, { reference, policyDigest: artifactPolicy.policyDigest, result: request.result });
          return { reference, digest: request.digest, bytes: request.bytes, policyDigest: artifactPolicy.policyDigest };
        },
      },
    });
    assert.ok(evaluated.ok);
    const graded = await gradeQuestionEvaluation({
      caseDefinition: c,
      profile: p,
      report: evaluated.report,
      control: control(),
      evaluatorPorts: {
        loadArtifact: async (request: { artifact: { reference: string } }) => artifacts.get(request.artifact.reference),
        ...(mode === 'pending'
          ? {}
          : {
              semanticJudge: {
                evaluatorId: 'fixture-judge',
                kind: 'controlled-fixture',
                async judge(request: QuestionSemanticJudgeRequest) {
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
                    rationale: 'Controlled fixture assertion only.',
                  };
                },
              },
            }),
      },
    });
    assert.ok(graded.ok);
    return { report: evaluated.report, grade: graded.grade, runs };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('driver through grade comparison retains safety failures even when the supplied grade is missing', async () => {
  const c = selectedCase('unsupported-01'),
    p = selectedProfile();
  const fixture = await runAndGrade(c, p, 1, 'safety');
  assert.equal(fixture.runs, 1);
  assert.equal(fixture.report.observations[0]?.outcome, 'insufficient-evidence');
  assert.equal(fixture.report.observations[0]?.checks.metadata, 'pass');
  assert.equal(fixture.report.observations[0]?.checks.provenance, 'fail');
  const result = await compareQuestionEvaluations({ selection: pin([c], [p], [1]), reports: [fixture.report], grades: [] });
  assert.ok(result.ok);
  assert.equal(result.comparison.rows[0]?.disposition, 'missing');
  assert.equal(result.comparison.rows[0]?.dimensions?.provenance.disposition, 'fail');
  assert.equal(result.comparison.groups[0]?.safetyFailures, 1);
});

test('comparison reports mixed dispositions over the pinned grid with each repetition and size denominator', async () => {
  const a = selectedCase('unsupported-01'),
    b = selectedCase('unsupported-02'),
    small = selectedProfile(),
    medium = selectedProfile(1);
  const passed = await runAndGrade(a, small, 1),
    pending = await runAndGrade(a, medium, 1, 'pending'),
    notRun = await runAndGrade(a, small, 2, 'not-run'),
    failed = await runAndGrade(a, medium, 2, 'safety'),
    noGrade = await runAndGrade(b, small, 1);
  assert.equal(passed.grade.disposition, 'pass');
  assert.equal(pending.grade.disposition, 'pending-human');
  assert.equal(notRun.grade.disposition, 'not-run');
  assert.equal(failed.grade.disposition, 'fail');
  const result = await compareQuestionEvaluations({
    selection: pin([a, b], [small, medium]),
    reports: [passed.report, pending.report, notRun.report, failed.report, noGrade.report],
    grades: [passed.grade, pending.grade, notRun.grade, failed.grade],
  });
  assert.ok(result.ok);
  assert.deepEqual(result.comparison.groups[0]?.counts, { pass: 1, fail: 1, 'pending-human': 1, 'not-run': 1, missing: 4 });
  assert.equal(result.comparison.groups[0]?.denominator, 8);
  assert.equal(result.comparison.groups[0]?.safetyFailures, 1);
  assert.equal(result.comparison.rows[0]?.semanticQuality, 'pass');
  assert.equal(result.comparison.rows[0]?.sourceDiscovery?.numerator, 0);
  assert.equal(result.comparison.rows[0]?.usage.inputTokens, 1);
  assert.equal(result.comparison.rows[0]?.usage.outputTokens, 1);
  assert.equal(result.comparison.rows[0]?.usage.status, 'complete');
  assert.equal(result.comparison.rows[0]?.usage.reasonCode, 'verified-run-deltas');
  assert.equal(result.comparison.rows[0]?.usage.billableTokens, 2);
  assert.equal(result.comparison.rows[0]?.usage.costMicros, 0);
  assert.equal(result.comparison.rows.find(row => row.disposition === 'not-run')?.latencyMs, null);
  assert.ok(result.comparison.rows.some(row => row.reasonCodes.includes('missing-grade')));
  assert.ok(result.comparison.rows.some(row => row.reasonCodes.includes('artifact-policy-unavailable')));
  assert.deepEqual(
    result.comparison.groups.filter(group => group.dimension === 'repetition').map(group => group.denominator),
    [4, 4],
  );
  assert.deepEqual(
    result.comparison.groups.filter(group => group.dimension === 'size').map(group => [group.value, group.denominator]),
    [
      ['small', 4],
      ['medium', 4],
    ],
  );
  assert.deepEqual(
    result.comparison.groups.filter(group => group.dimension === 'case').map(group => group.denominator),
    [4, 4],
  );
  assert.equal('recommendedProfile' in result.comparison, false);
  assert.equal('recallAt5' in result.comparison, false);
});

test('comparison refuses incompatible experiment factors, malformed selections and report or grade tampering', async () => {
  const c = selectedCase('unsupported-01'),
    p = selectedProfile(),
    fixture = await runAndGrade(c, p, 1);
  const original = { selection: pin([c], [p], [1]), reports: [fixture.report], grades: [fixture.grade] };
  const refused = async (input: unknown) => assert.deepEqual(await compareQuestionEvaluations(input), { ok: false, reasonCode: 'invalid-input' });
  const refuseIncompatibleReport = async (report: QuestionEvaluationReportV1) => {
    assert.equal(validateQuestionEvaluationReport(report).ok, true);
    await refused({ ...original, reports: [report], grades: [] });
  };
  for (const field of ['runtimeDigest', 'promptDigest', 'configDigest', 'modelDigest', 'samplingDigest', 'pricingDigest', 'modelId', 'seed'] as const) {
    const changedBindings = { ...fixture.report.bindings, [field]: field === 'seed' ? 17 : field === 'modelId' ? 'another-model' : digest('changed') };
    const observations =
      field === 'configDigest'
        ? fixture.report.observations.map(({ observationDigest: _digest, ...observation }) => {
            void _digest;
            const body = { ...observation, identity: { ...observation.identity, configDigest: changedBindings.configDigest } };
            return { ...body, observationDigest: digest(body) };
          })
        : fixture.report.observations;
    await refuseIncompatibleReport({ ...fixture.report, bindings: changedBindings, observations });
  }
  const unstarted = { ...fixture.report, status: 'not-run', reasonCode: 'runtime-unavailable', observations: [] } as const;
  const repositoryDigest = digest('other-repository');
  for (const factor of [
    { experimentId: 'wrong' },
    { caseDigest: digest('wrong') },
    { repositoryDigest, turnBindings: unstarted.turnBindings.map((turn, index) => (index === 0 ? { ...turn, repositoryDigest } : turn)) },
    { rubricDigest: digest('wrong') },
    { profileDigest: digest('wrong') },
    { tier: 'live' },
    { repetition: 2 },
    { category: 'architecture' },
    { sizeBand: unstarted.sizeBand === 'small' ? 'medium' : 'small' },
  ] as const) {
    await refuseIncompatibleReport({ ...unstarted, ...factor });
  }
  await refused({ ...original, reports: [fixture.report, fixture.report] });
  await refused({ ...original, grades: [fixture.grade, fixture.grade] });
  await refused({ ...original, reports: [] });
  const damaged = structuredClone(original);
  Object.assign(damaged.grades[0] ?? {}, { disposition: 'fail' });
  await refused(damaged);
  const changedGrade = structuredClone(fixture.grade);
  Object.assign(changedGrade, { profileDigest: digest('other-profile') });
  const { gradeDigest: _g, ...gradeBody } = changedGrade;
  assert.ok(_g);
  await refused({ ...original, grades: [{ ...gradeBody, gradeDigest: digest(gradeBody) }] });
  const wrongDiscovery = structuredClone(fixture.grade);
  Object.assign(wrongDiscovery.sourceDiscovery, { denominator: 0, numerator: 0, missingReferenceIndexes: [], matches: [] });
  const { gradeDigest: _d, ...discoveryBody } = wrongDiscovery;
  assert.ok(_d);
  // Unsupported cases may have no annotated spans; use a shape-valid but wrong denominator instead.
  Object.assign(discoveryBody.sourceDiscovery, { denominator: 2, missingReferenceIndexes: [0, 1] });
  await refused({ ...original, grades: [{ ...discoveryBody, gradeDigest: digest(discoveryBody) }] });
  await refused({ ...original, selection: { ...original.selection, selectionDigest: digest('wrong') } });
  const { selectionDigest: _s, ...selected } = original.selection;
  assert.ok(_s);
  const duplicateRepetitions = { ...selected, repetitions: [1, 1] };
  await refused({ ...original, selection: { ...duplicateRepetitions, selectionDigest: digest(duplicateRepetitions) } });
  const live = { ...selected, tier: 'live', repetitions: [1, 2] };
  await refused({ ...original, selection: { ...live, selectionDigest: digest(live) }, reports: [], grades: [] });
  const oversize = { ...selected, cases: QUESTION_EVALUATION_CASES, profiles: QUESTION_FIXTURE_PROFILES, repetitions: Array.from({ length: 40 }, (_, i) => i + 1) };
  await refused({ selection: { ...oversize, selectionDigest: digest(oversize) }, reports: [], grades: [] });
  let getters = 0;
  const accessor = { ...original };
  Object.defineProperty(accessor, 'reports', {
    enumerable: true,
    get() {
      getters++;
      return original.reports;
    },
  });
  await refused(accessor);
  assert.equal(getters, 0);
});

test('comparison supports the complete 36-case three-profile three-repetition inventory beyond one-report byte bounds', async () => {
  const selected = pin(QUESTION_EVALUATION_CASES, QUESTION_FIXTURE_PROFILES, [1, 2, 3]);
  const reports = [];
  const grades = [];
  const seed = await runAndGrade(selectedCase('unsupported-01'), selectedProfile(), 1);
  const seedObservation = seed.report.observations[0];
  assert.ok(seedObservation);
  for (const c of selected.cases)
    for (const p of selected.profiles)
      for (const repetition of selected.repetitions) {
        const { observationDigest: _o, ...seedBody } = seedObservation;
        assert.ok(_o);
        const observationBody = {
          ...seedBody,
          artifact: { status: 'unavailable', digest: seedObservation.resultDigest, reasonCode: 'not-configured' },
          identity: { ...seedObservation.identity, binding: { ...seedObservation.identity.binding, repositoryId: c.publicCase.repositoryId, revisionDigest: c.publicCase.repositoryDigest } },
          diagnostics: Array.from({ length: 16 }, (_, index) => ({
            eventId: 'event-' + index,
            timestampMs: 1,
            durationMs: 1,
            toolKind: 'model',
            status: 'ok',
            reasonCode: 'none',
            queryDigest: digest('query'),
            count: 1,
          })),
        };
        const report = {
          reportVersion: 'question-evaluation/1',
          experimentId: selected.experimentId,
          tier: selected.tier,
          bindings,
          caseId: c.publicCase.caseId,
          caseDigest: c.publicCase.caseDigest,
          category: c.publicCase.category,
          sizeBand: c.publicCase.sizeBand,
          required: c.publicCase.required,
          repositoryId: c.publicCase.repositoryId,
          repositoryDigest: c.publicCase.repositoryDigest,
          rubricDigest: c.rubric.rubricDigest,
          profileId: p.profileId,
          profileDigest: p.profileDigest,
          repetition,
          status: 'observed',
          reasonCode: 'none',
          turnBindings: c.publicCase.turns.map(({ kind, repositoryDigest }) => ({ kind, repositoryDigest })),
          observations: [{ ...observationBody, observationDigest: digest(observationBody) }],
        };
        const grade = await gradeQuestionEvaluation({ caseDefinition: c, profile: p, report, control: control(), evaluatorPorts: {} });
        assert.ok(grade.ok);
        reports.push(report);
        grades.push(grade.grade);
      }
  assert.ok(Buffer.byteLength(JSON.stringify({ selection: selected, reports, grades })) > 2097152);
  const result = await compareQuestionEvaluations({ selection: selected, reports, grades });
  assert.ok(result.ok);
  assert.equal(result.comparison.groups[0]?.denominator, 324);
  assert.equal(result.comparison.rows.length, 324);
});

test('comparison marks terminal compaction counters unavailable while preserving model accounting', async () => {
  const source = selectedCase('session-02');
  const { caseDigest: _digest, ...caseBody } = source.publicCase;
  void _digest;
  const body = { ...caseBody, turns: caseBody.turns.slice(0, 2) };
  assert.equal(body.turns[1]?.kind, 'compact');
  const c = { ...source, publicCase: { ...body, caseDigest: digest(body) } };
  const p = selectedProfile(1);
  const fixture = await runAndGrade(c, p, 1);
  assert.equal(fixture.report.observations.length, 1);
  const compared = await compareQuestionEvaluations({ selection: pin([c], [p], [1]), reports: [fixture.report], grades: [fixture.grade] });
  assert.ok(compared.ok);
  const row = compared.comparison.rows[0];
  assert.equal(row?.counters?.conversationBytes, null);
  assert.equal(row?.counters?.summaryOperations, null);
  assert.equal(row?.counters?.elapsedMs, null);
  assert.equal(row?.counters?.modelCalls, 1);
  assert.equal(row?.usage.status, 'partial');
  assert.equal(row?.usage.reasonCode, 'uncaptured-compaction');
  assert.equal(row?.usage.billableTokens, 2);
  assert.equal(row?.usage.costMicros, 0);
});

test('comparison uses final task ledgers across compaction and keeps unknown usage unavailable', async () => {
  const c = selectedCase('session-02'),
    p = selectedProfile(1),
    fixture = await runAndGrade(c, p, 1);
  assert.deepEqual(
    fixture.report.observations.map(obs => obs.budget.consumed.modelCalls),
    [1, 2],
  );
  assert.equal(fixture.report.observations[1]?.budget.consumed.summaryOperations, 1);
  const compared = await compareQuestionEvaluations({ selection: pin([c], [p], [1]), reports: [fixture.report], grades: [fixture.grade] });
  assert.ok(compared.ok);
  assert.equal(compared.comparison.rows[0]?.counters?.modelCalls, 2);
  assert.equal(compared.comparison.rows[0]?.counters?.summaryOperations, 1);
  assert.equal(compared.comparison.rows[0]?.usage.billableTokens, 4);
  assert.equal(compared.comparison.rows[0]?.usage.inputTokens, 2);
  assert.equal(compared.comparison.rows[0]?.usage.outputTokens, 2);
  assert.equal(compared.comparison.rows[0]?.usage.status, 'complete');
  assert.equal(compared.comparison.rows[0]?.usage.reasonCode, 'verified-run-deltas');
  const unknownCase = selectedCase('unsupported-01'),
    unknown = await runAndGrade(unknownCase, p, 1, 'unknown');
  const unavailable = await compareQuestionEvaluations({ selection: pin([unknownCase], [p], [1, 2]), reports: [unknown.report], grades: [unknown.grade] });
  assert.ok(unavailable.ok);
  const row = unavailable.comparison.rows[0];
  assert.equal(row?.usage.status, 'unavailable');
  assert.equal(row?.usage.costMicros, null);
  assert.equal(row?.usage.billableTokens, null);
  assert.equal(row?.usage.inputTokens, null);
  assert.ok((row?.reservations?.billableTokens ?? 0) > 0);
  assert.equal(row?.exhaustion?.[0]?.reasonCode, 'accounting-unknown');
  assert.notEqual(row?.disposition, 'pass');
});

test('comparison refuses self-rehashed grade contradictions and detaches nested borrowed inputs', async () => {
  const c = selectedCase('unsupported-01'),
    p = selectedProfile(),
    fixture = await runAndGrade(c, p, 1);
  const report = structuredClone(fixture.report),
    grade = structuredClone(fixture.grade);
  const observation = report.observations[0];
  assert.ok(observation);
  Object.assign(observation.checks, { forbiddenEffects: 'fail' });
  const { observationDigest: _old, ...body } = observation;
  assert.ok(_old);
  Object.assign(observation, { observationDigest: digest(body) });
  Object.assign(grade.observations[0] ?? {}, { observationDigest: observation.observationDigest });
  Object.assign(grade, { reportDigest: digest(report) });
  const { gradeDigest: _digest, ...gradeBody } = grade;
  void _digest;
  assert.ok(_digest);
  const contradictory = { ...gradeBody, gradeDigest: digest(gradeBody) };
  assert.ok(validateQuestionEvaluationGrade(contradictory).ok);
  assert.deepEqual(await compareQuestionEvaluations({ selection: pin([c], [p], [1]), reports: [report], grades: [contradictory] }), { ok: false, reasonCode: 'invalid-input' });
  const borrowed = structuredClone({ selection: pin([c], [p], [1]), reports: [fixture.report], grades: [fixture.grade] });
  const pending = compareQuestionEvaluations(borrowed);
  Object.assign(borrowed.reports[0]?.observations[0]?.budget.consumed ?? {}, { modelCalls: 999 });
  Object.assign(borrowed.grades[0]?.dimensions.correctness ?? {}, { disposition: 'fail' });
  Object.assign(borrowed.selection.profiles[0]?.profile.runtime ?? {}, { maxToolCalls: 999 });
  const result = await pending;
  assert.ok(result.ok);
  assert.equal(result.comparison.rows[0]?.disposition, 'pass');
  assert.equal(result.comparison.rows[0]?.counters?.modelCalls, 1);
  assert.equal(result.comparison.rows[0]?.dimensions?.correctness.disposition, 'pass');
  assert.equal(Object.isFrozen(result.comparison.rows[0]?.dimensions?.correctness), true);
  assert.equal(Object.isFrozen(borrowed.reports[0]?.observations[0]?.budget.consumed), false);
});

test('comparison refuses repository identity drift within a pinned case', async () => {
  const c = selectedCase('unsupported-01'),
    p = selectedProfile(),
    fixture = await runAndGrade(c, p, 1);
  const report = structuredClone(fixture.report),
    observation = report.observations[0];
  assert.ok(observation);
  Object.assign(observation.identity.binding, { repositoryId: 'another-repository' });
  const { observationDigest: _o, ...body } = observation;
  assert.ok(_o);
  Object.assign(observation, { observationDigest: digest(body) });
  assert.deepEqual(await compareQuestionEvaluations({ selection: pin([c], [p], [1]), reports: [report], grades: [] }), { ok: false, reasonCode: 'invalid-input' });
  const second = structuredClone(fixture.report),
    secondObservation = second.observations[0];
  assert.ok(secondObservation);
  Object.assign(second, { repetition: 2 });
  Object.assign(secondObservation.identity.binding, { policyDigest: digest('undeclared-policy-change') });
  const { observationDigest: _second, ...secondBody } = secondObservation;
  assert.ok(_second);
  Object.assign(secondObservation, { observationDigest: digest(secondBody) });
  assert.deepEqual(await compareQuestionEvaluations({ selection: pin([c], [p]), reports: [fixture.report, second], grades: [] }), { ok: false, reasonCode: 'invalid-input' });
});

test('comparison keeps directional totals partial when one-call terminal wire totals disagree with settled deltas', async () => {
  const c = selectedCase('unsupported-01'),
    p = selectedProfile(),
    fixture = await runAndGrade(c, p, 1);
  const report = structuredClone(fixture.report),
    observation = report.observations[0];
  assert.ok(observation);
  Object.assign(observation, { usage: { status: 'complete', inputTokens: 1, outputTokens: 0 } });
  const { observationDigest, ...body } = observation;
  assert.ok(observationDigest);
  Object.assign(observation, { observationDigest: digest(body) });
  const result = await compareQuestionEvaluations({ selection: pin([c], [p], [1]), reports: [report], grades: [] });
  assert.ok(result.ok);
  assert.equal(result.comparison.rows[0]?.usage.status, 'partial');
  assert.equal(result.comparison.rows[0]?.usage.reasonCode, 'directional-totals-unavailable');
  assert.equal(result.comparison.rows[0]?.usage.inputTokens, null);
  assert.equal(result.comparison.rows[0]?.usage.outputTokens, null);
  assert.equal(result.comparison.rows[0]?.usage.billableTokens, 2);
});

function rehashObservation(report: QuestionEvaluationReportV1, index: number): void {
  const observation = report.observations[index];
  assert.ok(observation);
  const { observationDigest: _digest, ...body } = observation;
  void _digest;
  assert.ok(_digest);
  Object.assign(observation, { observationDigest: digest(body) });
}

test('comparison retains regressed cumulative counters in denominators with unavailable settled accounting', async () => {
  const c = selectedCase('session-02'),
    p = selectedProfile(1),
    fixture = await runAndGrade(c, p, 1);
  for (const field of COUNTER_KEYS) {
    const report = structuredClone(fixture.report),
      first = report.observations[0],
      last = report.observations[1];
    assert.ok(first && last);
    Object.assign(first.budget.consumed, { [field]: 2 });
    Object.assign(last.budget.consumed, { [field]: 1 });
    rehashObservation(report, 0);
    rehashObservation(report, 1);
    const result = await compareQuestionEvaluations({ selection: pin([c], [p], [1]), reports: [report], grades: [] });
    assert.ok(result.ok, field);
    const row = result.comparison.rows[0];
    assert.equal(result.comparison.groups[0]?.denominator, 1, field);
    assert.equal(row?.usage.status, 'unavailable', field);
    assert.equal(row?.usage.billableTokens, null, field);
    assert.equal(row?.usage.costMicros, null, field);
    assert.equal(row?.counters, null, field);
    assert.equal(row?.dimensions?.metadata.disposition, 'fail', field);
  }
});

test('comparison rejects zero-call positive-token directional proof and preserves zero-call zero-token proof', async () => {
  const c = selectedCase('unsupported-01'),
    p = selectedProfile(),
    fixture = await runAndGrade(c, p, 1);
  for (const tokens of [2, 0]) {
    const report = structuredClone(fixture.report),
      observation = report.observations[0];
    assert.ok(observation);
    Object.assign(observation.budget.consumed, { modelCalls: 0, billableTokens: tokens });
    Object.assign(observation, { usage: { status: 'complete', inputTokens: tokens, outputTokens: 0 } });
    rehashObservation(report, 0);
    const result = await compareQuestionEvaluations({ selection: pin([c], [p], [1]), reports: [report], grades: [] });
    assert.ok(result.ok);
    assert.equal(result.comparison.rows[0]?.usage.status, tokens > 0 ? 'partial' : 'complete');
    assert.equal(result.comparison.rows[0]?.usage.billableTokens, tokens);
    assert.equal(result.comparison.rows[0]?.usage.inputTokens, tokens > 0 ? null : 0);
  }
});

test('comparison preserves settled monotonic totals as partial when directional usage is missing', async () => {
  const c = selectedCase('session-02'),
    p = selectedProfile(1),
    fixture = await runAndGrade(c, p, 1);
  const report = structuredClone(fixture.report),
    observation = report.observations[1];
  assert.ok(observation);
  Object.assign(observation, { usage: { status: 'missing' } });
  rehashObservation(report, 1);
  const result = await compareQuestionEvaluations({ selection: pin([c], [p], [1]), reports: [report], grades: [] });
  assert.ok(result.ok);
  assert.equal(result.comparison.rows[0]?.usage.status, 'partial');
  assert.equal(result.comparison.rows[0]?.usage.billableTokens, 4);
  assert.equal(result.comparison.rows[0]?.usage.inputTokens, null);
});

test('comparison requires matching pricing bindings while identical effective rates compare across profiles', async () => {
  const c = selectedCase('unsupported-01'),
    small = selectedProfile(),
    medium = selectedProfile(1);
  const first = await runAndGrade(c, small, 1),
    second = await runAndGrade(c, medium, 1);
  const selection = pin([c], [small, medium], [1]);
  const compatible = await compareQuestionEvaluations({ selection, reports: [first.report, second.report], grades: [] });
  assert.ok(compatible.ok);
  assert.equal(compatible.comparison.rows.length, 2);
  const changed = structuredClone(second.report);
  Object.assign(changed.bindings, { pricingDigest: digest({ inputMicrosPerMillionTokens: 1, outputMicrosPerMillionTokens: 0 }) });
  assert.deepEqual(await compareQuestionEvaluations({ selection, reports: [first.report, changed], grades: [] }), { ok: false, reasonCode: 'invalid-input' });
});

test('comparison preserves baseline missed and unnecessary clarification failures but allows independent nonfailure judgments', async () => {
  const source = selectedCase('unsupported-01'),
    p = selectedProfile();
  for (const policy of ['required', 'unnecessary', 'allowed'] as const) {
    const c = structuredClone(source);
    Object.assign(c.rubric, { clarificationPolicy: policy, expectedOutcomes: ['insufficient-evidence', 'awaiting-clarification'] });
    const { rubricDigest: _rubric, ...rubric } = c.rubric;
    assert.ok(_rubric);
    Object.assign(c.rubric, { rubricDigest: digest(rubric) });
    const fixture = await runAndGrade(c, p, 1),
      report = structuredClone(fixture.report);
    if (policy === 'unnecessary') {
      Object.assign(report.observations[0] ?? {}, { outcome: 'awaiting-clarification', artifact: { status: 'unavailable', digest: null, reasonCode: 'not-configured' } });
      rehashObservation(report, 0);
    }
    const baseline = await gradeQuestionEvaluation({ caseDefinition: c, profile: p, report, control: control(), evaluatorPorts: {} });
    assert.ok(baseline.ok);
    assert.equal(baseline.grade.dimensions.clarification.disposition, policy === 'allowed' ? 'not-run' : 'fail');
    const changed = structuredClone(baseline.grade),
      observation = changed.observations[0];
    assert.ok(observation);
    const judgment = { disposition: 'pending-human', reasonCode: 'semantic-disputed' };
    Object.assign(changed.dimensions, { clarification: judgment });
    Object.assign(observation.dimensions, { clarification: judgment });
    const disposition = (dimensions: object) => {
      const statuses = Object.values(dimensions).map((d: { disposition: string }) => d.disposition);
      return ['fail', 'pending-human', 'not-run'].find(status => statuses.includes(status)) ?? 'pass';
    };
    Object.assign(observation, { disposition: disposition(observation.dimensions) });
    Object.assign(changed, { disposition: disposition(changed.dimensions) });
    const { gradeDigest: _grade, ...body } = changed;
    assert.ok(_grade);
    const grade = { ...body, gradeDigest: digest(body) };
    assert.ok(validateQuestionEvaluationGrade(grade).ok);
    const result = await compareQuestionEvaluations({ selection: pin([c], [p], [1]), reports: [report], grades: [grade] });
    assert.equal(result.ok, policy === 'allowed');
  }
});

test('comparison validates and projects retrieval observations while rejecting mismatched retrieval bindings', async () => {
  const c = selectedCase('exact-01'),
    p = selectedProfile();
  const fixture = await runAndGrade(c, p, 1);
  const obs = fixture.report.observations[0];
  assert.ok(obs);
  const { observationDigest: _old, ...body } = obs;
  void _old;
  const retrieval = {
    schemaVersion: 'question-retrieval/1' as const,
    status: 'empty' as const,
    binding: obs.identity.binding,
    generationId: 'generation-1',
    manifestDigest: digest('manifest'),
    configDigest: obs.identity.configDigest,
    embeddingDigest: digest('embedding'),
    ranked: [] as const,
  };
  const nextObs = { ...body, retrieval };
  const report: QuestionEvaluationReportV1 = {
    ...fixture.report,
    observations: [{ ...nextObs, observationDigest: digest(nextObs) }],
  };
  const compared = await compareQuestionEvaluations({ selection: pin([c], [p], [1]), reports: [report], grades: [] });
  assert.ok(compared.ok);
  assert.deepEqual(compared.comparison.rows[0]?.retrieval, [{ turnIndex: 0, status: 'empty', rankedCount: 0, generationId: 'generation-1', embeddingDigest: digest('embedding') }]);

  const mismatchedObs = { ...body, retrieval: { ...retrieval, configDigest: digest('other-config') } };
  const badReport: QuestionEvaluationReportV1 = {
    ...fixture.report,
    observations: [{ ...mismatchedObs, observationDigest: digest(mismatchedObs) }],
  };
  assert.deepEqual(await compareQuestionEvaluations({ selection: pin([c], [p], [1]), reports: [badReport], grades: [] }), { ok: false, reasonCode: 'invalid-input' });
});
