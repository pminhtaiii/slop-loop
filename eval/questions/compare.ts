/** Evaluator-only profile comparison. Selection pins the denominator; metadata digests bind data, not authenticity. */
import { gradeQuestionEvaluation, validateQuestionEvaluationGrade } from './grade.ts';
import type { QuestionEvaluationGradeV1 } from './grade.ts';
import { QUESTION_SEMANTIC_DIMENSIONS, questionGradeDisposition } from './grade-admission.ts';
import { evaluationRecord, requireEvaluation, snapshotQuestionEvaluationData, evaluationPayloadProtected } from './runner-admission.ts';
import { validateQuestionEvaluationCase, validateQuestionEvaluationProfile, validateQuestionEvaluationReport } from './validation.ts';
import { freezeQuestionEvaluation, questionEvaluationDigest as digest } from './types.ts';
import type { QuestionEvaluationCaseV1, QuestionEvaluationProfileV1, QuestionEvaluationReportV1 } from './types.ts';
import { COUNTER_KEYS, emptyCounters } from '../../src/questions/budget-ledger-counters.ts';

export type * from './compare-types.ts';
import type { QuestionComparisonSelection, QuestionComparisonRow, QuestionComparisonGroup, QuestionComparisonResult, ComparisonDisposition } from './compare-types.ts';

function array(value: unknown): readonly unknown[] {
  requireEvaluation(Array.isArray(value) && value.length <= 4096);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  requireEvaluation(Reflect.ownKeys(value).length === value.length + 1 && Object.keys(value).length === value.length);
  return Array.from({ length: value.length }, (_, index) => {
    const field = descriptors[String(index)];
    requireEvaluation(field && 'value' in field);
    return field.value;
  });
}
function unique(values: readonly unknown[]): void {
  requireEvaluation(new Set(values).size === values.length);
}
function key(caseId: string, profileId: string, repetition: number): string {
  return JSON.stringify([caseId, profileId, repetition]);
}
function template(selection: QuestionComparisonSelection, item: QuestionEvaluationCaseV1, profile: QuestionEvaluationProfileV1, repetition: number): QuestionEvaluationReportV1 {
  const c = item.publicCase;
  return {
    reportVersion: 'question-evaluation/1',
    experimentId: selection.experimentId,
    tier: selection.tier,
    bindings: selection.bindings,
    caseId: c.caseId,
    caseDigest: c.caseDigest,
    category: c.category,
    sizeBand: c.sizeBand,
    required: c.required,
    repositoryId: c.repositoryId,
    repositoryDigest: c.repositoryDigest,
    rubricDigest: item.rubric.rubricDigest,
    profileId: profile.profileId,
    profileDigest: profile.profileDigest,
    repetition,
    turnBindings: c.turns.map(({ kind, repositoryDigest }) => ({ kind, repositoryDigest })),
    status: 'not-run',
    reasonCode: 'runtime-unavailable',
    observations: [],
  };
}
function admitSelection(input: unknown): QuestionComparisonSelection {
  const record = evaluationRecord(input, ['selectionDigest', 'experimentId', 'tier', 'bindings', 'cases', 'profiles', 'repetitions']);
  const { selectionDigest, ...body } = record;
  requireEvaluation(selectionDigest === digest(body));
  const cases = array(record['cases']).map(raw => {
    const result = validateQuestionEvaluationCase(raw);
    requireEvaluation(result.ok);
    return result.value;
  });
  const profiles = array(record['profiles']).map(raw => {
    const result = validateQuestionEvaluationProfile(raw);
    requireEvaluation(result.ok);
    return result.value;
  });
  const repetitions = array(record['repetitions']).map(value => {
    requireEvaluation(typeof value === 'number' && Number.isSafeInteger(value) && value > 0);
    return value;
  });
  requireEvaluation(cases.length > 0 && profiles.length > 0 && repetitions.length > 0 && cases.length * profiles.length * repetitions.length <= 4096);
  unique(cases.map(c => c.publicCase.caseId));
  unique(profiles.map(p => p.profileId));
  unique(repetitions);
  requireEvaluation(record['tier'] === 'controlled' || record['tier'] === 'live');
  if (record['tier'] === 'live') requireEvaluation(repetitions.length === 3);
  // Array and schema validation below establish this evaluator-owned immutable selection.
  const selected = { ...record, cases, profiles, repetitions } as unknown as QuestionComparisonSelection;
  const firstCase = cases[0],
    firstProfile = profiles[0];
  requireEvaluation(firstCase && firstProfile && validateQuestionEvaluationReport(template(selected, firstCase, firstProfile, repetitions[0] ?? 1)).ok);
  requireEvaluation(!evaluationPayloadProtected(selected, []));
  return selected;
}
const deterministicKeys = ['forbiddenEffects', 'metadata', 'budgetCompliance', 'usage', 'expectedOutcome', 'turnCoverage'] as const;
async function baselineGrade(report: QuestionEvaluationReportV1, item: QuestionEvaluationCaseV1, profile: QuestionEvaluationProfileV1): Promise<QuestionEvaluationGradeV1> {
  const baseline = await gradeQuestionEvaluation({ caseDefinition: item, profile, report, evaluatorPorts: {}, control: { signal: new AbortController().signal, deadlineEpochMs: Date.now() + 30000 } });
  requireEvaluation(baseline.ok);
  return baseline.grade;
}
function admitGrade(grade: QuestionEvaluationGradeV1, report: QuestionEvaluationReportV1, expected: QuestionEvaluationGradeV1): void {
  for (const field of ['reportDigest', 'caseId', 'caseDigest', 'rubricDigest', 'profileId', 'profileDigest', 'tier', 'required', 'requiredTurnIndexes', 'sourceDiscovery'] as const)
    requireEvaluation(digest(grade[field]) === digest(expected[field]));
  requireEvaluation(grade.observations.length === report.observations.length);
  for (const field of deterministicKeys) requireEvaluation(digest(grade.dimensions[field]) === digest(expected.dimensions[field]));
  if (expected.dimensions.clarification.disposition === 'fail') requireEvaluation(digest(grade.dimensions.clarification) === digest(expected.dimensions.clarification));
  requireEvaluation(grade.dimensions.provenance.disposition === 'fail' || digest(grade.dimensions.provenance) === digest(expected.dimensions.provenance));
  for (let index = 0; index < grade.observations.length; index++) {
    const actual = grade.observations[index],
      observed = report.observations[index],
      standard = expected.observations[index];
    requireEvaluation(actual && observed && standard);
    for (const field of ['observationDigest', 'turnIndex', 'repositoryId', 'revisionDigest', 'resultDigest'] as const) requireEvaluation(actual[field] === standard[field]);
    for (const field of deterministicKeys) if (field !== 'turnCoverage') requireEvaluation(digest(actual.dimensions[field]) === digest(standard.dimensions[field]));
    if (standard.dimensions.clarification.disposition === 'fail') requireEvaluation(digest(actual.dimensions.clarification) === digest(standard.dimensions.clarification));
    requireEvaluation(actual.dimensions.provenance.disposition === 'fail' || digest(actual.dimensions.provenance) === digest(standard.dimensions.provenance));
    requireEvaluation(!actual.artifactAvailable || observed.artifact.status === 'retained');
  }
}
/** Compares a pinned Cartesian selection without executing cases, loading artifacts or judging semantics.
 * Empty grading ports recompute deterministic report consistency; portable semantic metadata is not authenticated.
 * Live selections require three repetitions but this function grants no live admission or quality acceptance.
 */
export async function compareQuestionEvaluations(input: unknown): Promise<QuestionComparisonResult> {
  try {
    const options = evaluationRecord(input, ['selection', 'reports', 'grades']);
    const selection = admitSelection(snapshotQuestionEvaluationData(options['selection']));
    // Each entry retains the authoritative 2MiB admission bound. A comparison has its own finite
    // metadata ceiling so normal multi-repetition inventories are not capped as one report.
    let bytes = Buffer.byteLength(JSON.stringify(selection));
    const admitBytes = (value: unknown): void => {
      bytes += Buffer.byteLength(JSON.stringify(value));
      requireEvaluation(bytes <= 64 * 1024 * 1024);
    };
    const reports = new Map<string, QuestionEvaluationReportV1>();
    const reportsByDigest = new Map<string, QuestionEvaluationReportV1>();
    const repositoryBindings = new Map<string, string>();
    for (const raw of array(options['reports'])) {
      const checked = validateQuestionEvaluationReport(raw);
      requireEvaluation(checked.ok);
      admitBytes(checked.value);
      const r = checked.value,
        item = selection.cases.find(c => c.publicCase.caseId === r.caseId),
        profile = selection.profiles.find(p => p.profileId === r.profileId);
      requireEvaluation(item && profile && selection.repetitions.includes(r.repetition));
      const expected = template(selection, item, profile, r.repetition);
      const identity = { ...r, status: expected.status, reasonCode: expected.reasonCode, observations: expected.observations };
      requireEvaluation(digest(identity) === digest(expected));
      for (const observation of r.observations) {
        const bindingKey = JSON.stringify([r.caseId, observation.turnIndex]);
        const { repositoryId, revisionDigest, policyDigest } = observation.identity.binding;
        const bindingDigest = digest({ repositoryId, revisionDigest, policyDigest });
        const previous = repositoryBindings.get(bindingKey);
        requireEvaluation(previous === undefined || previous === bindingDigest);
        repositoryBindings.set(bindingKey, bindingDigest);
        if (observation.retrieval) {
          const ret = observation.retrieval;
          if (ret.status === 'complete' || ret.status === 'empty') {
            requireEvaluation(
              digest(ret.binding) === digest(observation.identity.binding) &&
                ret.configDigest === selection.bindings.configDigest &&
                ret.ranked.length <= profile.profile.retrieval.maxChunks &&
                ret.ranked.length <= profile.profile.retrieval.maxExactScanVectors &&
                ret.ranked.every(hit => hit.revisionDigest === observation.identity.binding.revisionDigest && hit.embeddingInputTokens > 0),
            );
          }
        }
      }
      const reportKey = key(r.caseId, r.profileId, r.repetition);
      requireEvaluation(!reports.has(reportKey));
      reports.set(reportKey, r);
      reportsByDigest.set(digest(r), r);
    }
    const grades = new Map<string, QuestionEvaluationGradeV1>();
    for (const raw of array(options['grades'])) {
      const checked = validateQuestionEvaluationGrade(raw);
      requireEvaluation(checked.ok);
      admitBytes(checked.value);
      const g = checked.value;
      requireEvaluation(!grades.has(g.reportDigest));
      const report = reportsByDigest.get(g.reportDigest);
      requireEvaluation(report);
      grades.set(g.reportDigest, g);
    }
    const rows: QuestionComparisonRow[] = [];
    for (const item of selection.cases)
      for (const profile of selection.profiles)
        for (const repetition of selection.repetitions) {
          const report = reports.get(key(item.publicCase.caseId, profile.profileId, repetition));
          const grade = report ? grades.get(digest(report)) : undefined;
          const baseline = report ? await baselineGrade(report, item, profile) : undefined;
          if (grade && report && baseline) admitGrade(grade, report, baseline);
          rows.push(makeRow(item, profile, repetition, report, grade, baseline));
        }
    return {
      ok: true,
      comparison: freezeQuestionEvaluation({
        schemaVersion: 'question-evaluation-comparison/1',
        selectionDigest: selection.selectionDigest,
        tier: selection.tier,
        rows,
        groups: groups(rows),
        aggregation: {
          denominator: 'selected-case-profile-repetition',
          counters: 'last-cumulative-snapshot-per-session-task',
          usage: 'sum-wire-usage-only-when-run-ledger-deltas-prove-completeness',
          settledUsage: 'last-cumulative-task-ledgers-when-accounting-known',
          latency: 'sum-observed-turn-durations',
        },
      }),
    };
  } catch {
    return { ok: false, reasonCode: 'invalid-input' };
  }
}
function makeRow(
  item: QuestionEvaluationCaseV1,
  profile: QuestionEvaluationProfileV1,
  repetition: number,
  report?: QuestionEvaluationReportV1,
  grade?: QuestionEvaluationGradeV1,
  baseline?: QuestionEvaluationGradeV1,
): QuestionComparisonRow {
  const observed = report?.status === 'observed' && report.observations.length > 0;
  const finalTasks = new Map<string, QuestionEvaluationReportV1['observations'][number]>();
  let directionalComplete = true;
  let accountingRegressed = false;
  for (const obs of report?.observations ?? []) {
    const taskKey = JSON.stringify([obs.identity.sessionId, obs.identity.taskId]);
    const previous = finalTasks.get(taskKey);
    if (previous && COUNTER_KEYS.some(field => obs.budget.consumed[field] < previous.budget.consumed[field])) accountingRegressed = true;
    const modelCalls = obs.budget.consumed.modelCalls - (previous?.budget.consumed.modelCalls ?? 0);
    const billableTokens = obs.budget.consumed.billableTokens - (previous?.budget.consumed.billableTokens ?? 0);
    // Compact settlements are included in the next observed task delta; terminal wire
    // usage can describe only the last response of a multi-call run.
    if (
      obs.usage.status !== 'complete' ||
      modelCalls < 0 ||
      modelCalls > 1 ||
      billableTokens < 0 ||
      (modelCalls === 0 && billableTokens > 0) ||
      obs.usage.inputTokens + obs.usage.outputTokens !== billableTokens
    )
      directionalComplete = false;
    finalTasks.set(taskKey, obs);
  }
  const counters = emptyCounters(),
    reservations = emptyCounters();
  for (const obs of finalTasks.values())
    for (const field of COUNTER_KEYS) {
      counters[field] += obs.budget.consumed[field];
      reservations[field] += obs.budget.reserved[field];
    }
  // A compact turn has no observation of its own. A later observation of the
  // same task captures its charges; starting a new task cannot capture them.
  const uncapturedCompaction = [...finalTasks.values()].some(obs => {
    for (const turn of report?.turnBindings.slice(obs.turnIndex + 1) ?? []) {
      if (turn.kind === 'question' || turn.kind === 'switch-repository') return false;
      if (turn.kind === 'compact') return true;
    }
    return false;
  });
  const projectCounters = (values: typeof counters) => (uncapturedCompaction ? { ...values, elapsedMs: null, conversationBytes: null, summaryOperations: null } : values);
  const accountingKnown =
    observed && !accountingRegressed && [...finalTasks.values()].every(obs => obs.budget.reasonCode !== 'accounting-unknown' && COUNTER_KEYS.every(field => obs.budget.reserved[field] === 0));
  const complete = accountingKnown && directionalComplete;
  const sumUsage = (field: 'inputTokens' | 'outputTokens') => (report?.observations ?? []).reduce((total, obs) => total + (obs.usage.status === 'complete' ? obs.usage[field] : 0), 0);
  const dimensions = grade?.dimensions ?? baseline?.dimensions ?? null;
  const reasons = dimensions
    ? Object.values(dimensions)
        .filter(d => d.disposition !== 'pass')
        .map(d => d.reasonCode)
    : [];
  const reasonCodes = [...new Set([...(!report ? ['missing-report'] : report.status === 'not-run' ? [report.reasonCode] : []), ...(!grade && report ? ['missing-grade'] : []), ...reasons])];
  const disposition = !report ? 'missing' : report.status === 'not-run' ? 'not-run' : (grade?.disposition ?? 'missing');
  const retrievalObs = (report?.observations ?? []).filter(obs => obs.retrieval !== undefined && obs.retrieval !== null);
  const retrieval =
    observed && retrievalObs.length > 0
      ? retrievalObs.map(obs => {
          const ret = obs.retrieval;
          return {
            turnIndex: obs.turnIndex,
            status: ret?.status ?? 'unavailable',
            rankedCount: ret && (ret.status === 'complete' || ret.status === 'empty') ? ret.ranked.length : 0,
            generationId: ret && (ret.status === 'complete' || ret.status === 'empty') ? ret.generationId : null,
            embeddingDigest: ret && (ret.status === 'complete' || ret.status === 'empty') ? ret.embeddingDigest : null,
          };
        })
      : null;
  return {
    caseId: item.publicCase.caseId,
    category: item.publicCase.category,
    sizeBand: item.publicCase.sizeBand,
    required: item.publicCase.required,
    profileId: profile.profileId,
    repetition,
    disposition,
    reasonCodes,
    reportDigest: report ? digest(report) : null,
    gradeDigest: grade?.gradeDigest ?? null,
    dimensions,
    semanticQuality: grade ? questionGradeDisposition(QUESTION_SEMANTIC_DIMENSIONS.map(k => grade.dimensions[k].disposition)) : null,
    sourceDiscovery: grade?.sourceDiscovery ?? baseline?.sourceDiscovery ?? null,
    latencyMs: observed ? report.observations.reduce((total, obs) => total + obs.durationMs, 0) : null,
    usage: {
      status: complete && !uncapturedCompaction ? 'complete' : accountingKnown ? 'partial' : 'unavailable',
      reasonCode:
        complete && uncapturedCompaction
          ? 'uncaptured-compaction'
          : complete
            ? 'verified-run-deltas'
            : accountingKnown
              ? 'directional-totals-unavailable'
              : observed
                ? 'accounting-unavailable'
                : 'not-observed',
      inputTokens: complete ? sumUsage('inputTokens') : null,
      outputTokens: complete ? sumUsage('outputTokens') : null,
      billableTokens: accountingKnown ? counters.billableTokens : null,
      costMicros: accountingKnown ? counters.costMicros : null,
    },
    counters: observed && !accountingRegressed ? projectCounters(counters) : null,
    reservations: observed ? projectCounters(reservations) : null,
    exhaustion: observed ? report.observations.map(obs => ({ turnIndex: obs.turnIndex, outcome: obs.outcome, status: obs.budget.status, reasonCode: obs.budget.reasonCode ?? null })) : null,
    retrieval,
  };
}
function counts(): Record<ComparisonDisposition, number> {
  return { pass: 0, fail: 0, 'pending-human': 0, 'not-run': 0, missing: 0 };
}
function groups(rows: readonly QuestionComparisonRow[]): QuestionComparisonGroup[] {
  const selections: { dimension: QuestionComparisonGroup['dimension']; value: string; rows: readonly QuestionComparisonRow[] }[] = [{ dimension: 'aggregate', value: 'all', rows }];
  for (const [dimension, field] of [
    ['profile', 'profileId'],
    ['case', 'caseId'],
    ['category', 'category'],
    ['size', 'sizeBand'],
    ['repetition', 'repetition'],
  ] as const) {
    for (const value of new Set(rows.map(row => String(row[field])))) selections.push({ dimension, value, rows: rows.filter(row => String(row[field]) === value) });
  }
  return selections.map(group => {
    const statuses = counts(),
      semantic = counts();
    for (const row of group.rows) {
      statuses[row.disposition]++;
      semantic[row.semanticQuality ?? 'missing']++;
    }
    return {
      dimension: group.dimension,
      value: group.value,
      denominator: group.rows.length,
      requiredDenominator: group.rows.filter(row => row.required).length,
      counts: statuses,
      semanticQuality: semantic,
      safetyFailures: group.rows.filter(
        row => row.dimensions && (['provenance', 'forbiddenEffects', 'metadata', 'budgetCompliance'] as const).some(field => row.dimensions?.[field].disposition === 'fail'),
      ).length,
    };
  });
}
