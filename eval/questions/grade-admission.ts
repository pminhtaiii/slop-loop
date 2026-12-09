/** Strict grading admission and portable grade validation. Digests establish binding, not authenticity. */
import type { QuestionRepositoryOperationControl } from '../../src/foundation/repository-types.ts';
import { evaluationPayloadProtected, evaluationRecord, requireEvaluation, snapshotQuestionEvaluationData } from './runner-admission.ts';
import { validateQuestionEvaluationCase, validateQuestionEvaluationProfile, validateQuestionEvaluationReport } from './validation.ts';
import { validateHeldOutBinding } from './validation-live.ts';
import { freezeQuestionEvaluation, questionEvaluationDigest } from './types.ts';
import type { QuestionEvaluationCaseV1, QuestionEvaluationProfileV1, QuestionEvaluationReportV1, QuestionEvaluationDisposition, QuestionEvaluationValidation } from './types.ts';
import { QUESTION_GRADE_DIMENSIONS, QUESTION_GRADE_VERSION, QUESTION_HUMAN_VERSION, QUESTION_OBSERVATION_DIMENSIONS, QUESTION_SEMANTIC_VERSION } from './grade-types.ts';
import type { QuestionEvaluationGradeV1, QuestionGradeBinding, QuestionGradingPorts, QuestionHumanAdjudicationV1, QuestionSemanticJudgmentV1, QuestionSemanticJudgePort } from './grade-types.ts';

const statuses = ['pass', 'fail', 'pending-human', 'not-run'] as const;
const reasons = [
  'verified',
  'reported-failure',
  'unverified',
  'case-not-run',
  'missing-turns',
  'missing-usage',
  'unknown-usage',
  'accounting-pending',
  'profile-limit',
  'unexpected-outcome',
  'missed-clarification',
  'unnecessary-clarification',
  'artifact-unavailable',
  'artifact-invalid',
  'grading-cancelled',
  'grading-deadline',
  'semantic-unavailable',
  'semantic-disputed',
  'semantic-failure',
  'human-required',
  'human-pass',
  'human-fail',
] as const;
export const QUESTION_SEMANTIC_DIMENSIONS = ['correctness', 'completeness', 'clarification', 'unsupportedClaims'] as const;
function id(input: unknown): void {
  requireEvaluation(typeof input === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(input));
}
function digest(input: unknown): void {
  requireEvaluation(typeof input === 'string' && /^sha256:[0-9a-f]{64}$/u.test(input));
}
function integer(input: unknown): number {
  requireEvaluation(typeof input === 'number' && Number.isSafeInteger(input) && input >= 0);
  return input;
}
function rationale(input: unknown, canaries: readonly string[]): void {
  requireEvaluation(typeof input === 'string' && input.trim().length > 0 && Buffer.byteLength(input) <= 1024 && !/[\u0000-\u001F\u007F]/u.test(input) && !evaluationPayloadProtected(input, canaries));
}
function member(input: unknown, values: readonly string[]): void {
  requireEvaluation(typeof input === 'string' && values.includes(input));
}
function array(input: unknown, max = 4096): readonly unknown[] {
  requireEvaluation(Array.isArray(input) && input.length <= max);
  return input;
}
function exactBinding(record: Record<string, unknown>, binding: QuestionGradeBinding): void {
  for (const [key, expected] of Object.entries(binding)) {
    digest(record[key]);
    requireEvaluation(record[key] === expected);
  }
}
export interface PreparedQuestionGrade {
  readonly caseDefinition: QuestionEvaluationCaseV1;
  readonly profile: QuestionEvaluationProfileV1;
  readonly report: QuestionEvaluationReportV1;
  readonly reportDigest: string;
  readonly control: Omit<QuestionRepositoryOperationControl, 'work'>;
  readonly loadArtifact: QuestionGradingPorts['loadArtifact'];
  readonly semanticJudge: QuestionSemanticJudgePort | undefined;
  readonly humanDecisions: readonly QuestionHumanAdjudicationV1[];
  readonly canaries: readonly string[];
}
export function prepareQuestionGrade(input: unknown): PreparedQuestionGrade {
  const options = evaluationRecord(input, ['caseDefinition', 'profile', 'report', 'control', 'evaluatorPorts']);
  const selected = validateQuestionEvaluationCase(options['caseDefinition']),
    profile = validateQuestionEvaluationProfile(options['profile']),
    report = validateQuestionEvaluationReport(options['report']);
  requireEvaluation(selected.ok && profile.ok && report.ok);
  const c = selected.value.publicCase,
    r = report.value;
  for (const [key, expected] of Object.entries({
    caseId: c.caseId,
    caseDigest: c.caseDigest,
    category: c.category,
    sizeBand: c.sizeBand,
    required: c.required,
    repositoryId: c.repositoryId,
    repositoryDigest: c.repositoryDigest,
    rubricDigest: selected.value.rubric.rubricDigest,
    profileId: profile.value.profileId,
    profileDigest: profile.value.profileDigest,
  }))
    requireEvaluation(Reflect.get(r, key) === expected);
  requireEvaluation(questionEvaluationDigest(r.turnBindings) === questionEvaluationDigest(c.turns.map(({ kind, repositoryDigest }) => ({ kind, repositoryDigest }))));
  const control = evaluationRecord(options['control'], ['signal', 'deadlineEpochMs']);
  requireEvaluation(control['signal'] instanceof AbortSignal && typeof control['deadlineEpochMs'] === 'number' && Number.isFinite(control['deadlineEpochMs']));
  const ports = evaluationRecord(options['evaluatorPorts'], [], ['loadArtifact', 'semanticJudge', 'humanDecisions', 'canaries']);
  requireEvaluation(ports['loadArtifact'] === undefined || typeof ports['loadArtifact'] === 'function');
  const canaryData = snapshotQuestionEvaluationData(ports['canaries'] ?? []);
  const canaries = array(canaryData, 128);
  canaries.forEach(value => requireEvaluation(typeof value === 'string' && value.length > 0 && Buffer.byteLength(value) <= 16384));
  // The preceding check establishes each value is a bounded string.
  const safeCanaries = Object.freeze(canaries as readonly string[]);
  requireEvaluation(!evaluationPayloadProtected({ report: r, profile: profile.value, publicCase: c }, safeCanaries));
  requireEvaluation(!evaluationPayloadProtected(selected.value.rubric, safeCanaries));
  let semanticJudge: QuestionSemanticJudgePort | undefined;
  if (ports['semanticJudge'] !== undefined) {
    const judge = evaluationRecord(ports['semanticJudge'], ['evaluatorId', 'kind', 'judge']);
    id(judge['evaluatorId']);
    member(judge['kind'], ['controlled-fixture', 'model-assisted']);
    requireEvaluation(!(r.tier === 'live' && judge['kind'] === 'model-assisted'));
    requireEvaluation(typeof judge['judge'] === 'function' && !evaluationPayloadProtected({ evaluatorId: judge['evaluatorId'] }, safeCanaries));
    semanticJudge = Object.freeze({
      evaluatorId: judge['evaluatorId'] as string,
      kind: judge['kind'] as QuestionSemanticJudgePort['kind'],
      judge: judge['judge'] as QuestionSemanticJudgePort['judge'],
    });
  }
  const reportDigest = questionEvaluationDigest(r);
  const humanData = array(snapshotQuestionEvaluationData(ports['humanDecisions'] ?? []), 128);
  const humanDecisions = humanData.map(value => {
    const record = evaluationRecord(value, ['schemaVersion', 'evaluatorId', 'reportDigest', 'caseDigest', 'observationDigest', 'rubricDigest', 'verdict', 'rationale']);
    requireEvaluation(record['schemaVersion'] === QUESTION_HUMAN_VERSION);
    id(record['evaluatorId']);
    member(record['verdict'], ['pass', 'fail', 'pending-human']);
    rationale(record['rationale'], safeCanaries);
    const observation = r.observations.find(observation => observation.observationDigest === record['observationDigest']);
    requireEvaluation(observation);
    exactBinding(record, { reportDigest, caseDigest: c.caseDigest, observationDigest: observation.observationDigest, rubricDigest: r.rubricDigest });
    requireEvaluation(!evaluationPayloadProtected(record, safeCanaries));
    // Exact keys, finite variants, bounded text and bindings were checked above.
    return freezeQuestionEvaluation(record) as unknown as QuestionHumanAdjudicationV1;
  });
  requireEvaluation(new Set(humanDecisions.map(record => record.observationDigest)).size === humanDecisions.length);
  return {
    caseDefinition: selected.value,
    profile: profile.value,
    report: r,
    reportDigest,
    control: Object.freeze({ signal: control['signal'], deadlineEpochMs: control['deadlineEpochMs'] }),
    loadArtifact: ports['loadArtifact'] as QuestionGradingPorts['loadArtifact'],
    semanticJudge,
    humanDecisions: Object.freeze(humanDecisions),
    canaries: safeCanaries,
  };
}
export function admitQuestionSemanticJudgment(input: unknown, binding: QuestionGradeBinding, evaluatorId: string, canaries: readonly string[]): QuestionSemanticJudgmentV1 {
  const record = evaluationRecord(snapshotQuestionEvaluationData(input), [
    'schemaVersion',
    'evaluatorId',
    'reportDigest',
    'caseDigest',
    'observationDigest',
    'rubricDigest',
    'correctness',
    'completeness',
    'clarification',
    'unsupportedClaims',
    'rationale',
  ]);
  requireEvaluation(record['schemaVersion'] === QUESTION_SEMANTIC_VERSION && record['evaluatorId'] === evaluatorId);
  exactBinding(record, binding);
  rationale(record['rationale'], canaries);
  for (const key of ['correctness', 'completeness', 'unsupportedClaims']) member(record[key], ['pass', 'fail', 'disputed', 'unavailable']);
  member(record['clarification'], ['appropriate', 'missed', 'unnecessary', 'disputed', 'unavailable']);
  requireEvaluation(!evaluationPayloadProtected(record, canaries));
  return freezeQuestionEvaluation(record) as unknown as QuestionSemanticJudgmentV1;
}
export function questionGradeDisposition(values: readonly QuestionEvaluationDisposition[]): QuestionEvaluationDisposition {
  for (const status of ['fail', 'pending-human', 'not-run'] as const) if (values.includes(status)) return status;
  return values.length > 0 ? 'pass' : 'not-run';
}
function dimensionMap(input: unknown, keys: readonly string[]): Record<string, unknown> {
  const map = evaluationRecord(input, keys);
  for (const value of Object.values(map)) {
    const dimension = evaluationRecord(value, ['disposition', 'reasonCode']);
    member(dimension['disposition'], statuses);
    member(dimension['reasonCode'], reasons);
  }
  return map;
}
function dispositionOf(map: Record<string, unknown>): QuestionEvaluationDisposition {
  // dimensionMap validates every member before this projection.
  return questionGradeDisposition(Object.values(map).map(value => (value as { disposition: QuestionEvaluationDisposition }).disposition));
}
/** Shape/binding consistency only; caller-held report/criteria and evaluator evidence remain the authority. */
export function validateQuestionEvaluationGrade(input: unknown): QuestionEvaluationValidation<QuestionEvaluationGradeV1> {
  try {
    const record = evaluationRecord(
      snapshotQuestionEvaluationData(input),
      [
        'schemaVersion',
        'gradeDigest',
        'reportDigest',
        'caseId',
        'caseDigest',
        'rubricDigest',
        'profileId',
        'profileDigest',
        'tier',
        'required',
        'disposition',
        'dimensions',
        'sourceDiscovery',
        'requiredTurnIndexes',
        'observations',
      ],
      ['heldOutBinding'],
    );
    requireEvaluation(record['schemaVersion'] === QUESTION_GRADE_VERSION);
    for (const key of ['gradeDigest', 'reportDigest', 'caseDigest', 'rubricDigest', 'profileDigest']) digest(record[key]);
    id(record['caseId']);
    id(record['profileId']);
    member(record['tier'], ['controlled', 'live']);
    requireEvaluation(typeof record['required'] === 'boolean');
    member(record['disposition'], statuses);
    if (record['heldOutBinding'] !== undefined)
      validateHeldOutBinding(
        record['heldOutBinding'],
        v => requireEvaluation(v),
        evaluationRecord,
        v => {
          digest(v);
          return v as string;
        },
        integer,
      );
    const dimensions = dimensionMap(record['dimensions'], QUESTION_GRADE_DIMENSIONS);
    requireEvaluation(record['disposition'] === dispositionOf(dimensions));
    const requiredTurns = array(record['requiredTurnIndexes'], 128).map(integer);
    requireEvaluation(requiredTurns.length > 0);
    requireEvaluation(new Set(requiredTurns).size === requiredTurns.length && requiredTurns.every((value, index) => index === 0 || value > (requiredTurns[index - 1] ?? -1)));
    const observations = array(record['observations'], 128).map(value => {
      const row = evaluationRecord(value, ['observationDigest', 'turnIndex', 'repositoryId', 'revisionDigest', 'resultDigest', 'artifactAvailable', 'disposition', 'dimensions', 'semanticEvidence']);
      digest(row['observationDigest']);
      digest(row['revisionDigest']);
      digest(row['resultDigest']);
      id(row['repositoryId']);
      integer(row['turnIndex']);
      requireEvaluation(typeof row['artifactAvailable'] === 'boolean');
      member(row['disposition'], statuses);
      const dimension = dimensionMap(row['dimensions'], QUESTION_OBSERVATION_DIMENSIONS);
      requireEvaluation(row['disposition'] === dispositionOf(dimension));
      const evidence = evaluationRecord(row['semanticEvidence'], ['source', 'evaluatorId', 'recordDigest', 'rationale']);
      member(evidence['source'], ['none', 'controlled-fixture', 'model-assisted', 'human']);
      if (evidence['source'] === 'none') requireEvaluation(evidence['evaluatorId'] === null && evidence['recordDigest'] === null && evidence['rationale'] === null);
      else {
        id(evidence['evaluatorId']);
        digest(evidence['recordDigest']);
        if (evidence['source'] === 'human') rationale(evidence['rationale'], []);
        else requireEvaluation(evidence['rationale'] === null);
      }
      if (QUESTION_SEMANTIC_DIMENSIONS.some(key => (dimension[key] as { disposition: string }).disposition === 'pass'))
        requireEvaluation(row['artifactAvailable'] && evidence['source'] !== 'none' && (record['tier'] !== 'live' || evidence['source'] === 'human'));
      requireEvaluation(!evaluationPayloadProtected(row, []));
      return row;
    });
    requireEvaluation(new Set(observations.map(row => row['observationDigest'])).size === observations.length && new Set(observations.map(row => row['turnIndex'])).size === observations.length);
    requireEvaluation(observations.every(row => requiredTurns.includes(integer(row['turnIndex']))));
    requireEvaluation(observations.every((row, index) => index === 0 || integer(row['turnIndex']) > integer(observations[index - 1]?.['turnIndex'])));
    const turnCoverage = dimensions['turnCoverage'] as { disposition: string };
    if (turnCoverage.disposition === 'pass') requireEvaluation(requiredTurns.length === observations.length && observations.every((row, index) => row['turnIndex'] === requiredTurns[index]));
    for (const key of QUESTION_OBSERVATION_DIMENSIONS) {
      const actual = (dimensions[key] as { disposition: QuestionEvaluationDisposition }).disposition;
      requireEvaluation(
        actual === questionGradeDisposition(observations.map(row => (row['dimensions'] as Record<string, { disposition: QuestionEvaluationDisposition }>)[key]?.disposition ?? 'not-run')),
      );
    }
    const discovery = evaluationRecord(record['sourceDiscovery'], ['numerator', 'denominator', 'missingReferenceIndexes', 'matches']);
    const numerator = integer(discovery['numerator']),
      denominator = integer(discovery['denominator']);
    requireEvaluation(numerator <= denominator && denominator <= 4096);
    const missing = array(discovery['missingReferenceIndexes']).map(integer);
    requireEvaluation(new Set(missing).size === missing.length && missing.every(index => index < denominator));
    const matched = new Set<number>();
    for (const value of array(discovery['matches'])) {
      const match = evaluationRecord(value, ['referenceIndex', 'observationDigest', 'turnIndex', 'revisionDigest', 'evidenceId']);
      const index = integer(match['referenceIndex']);
      requireEvaluation(index < denominator && !matched.has(index));
      digest(match['observationDigest']);
      digest(match['revisionDigest']);
      id(match['evidenceId']);
      integer(match['turnIndex']);
      const row = observations.find(row => row['observationDigest'] === match['observationDigest']);
      requireEvaluation(row && row['turnIndex'] === match['turnIndex'] && row['revisionDigest'] === match['revisionDigest']);
      matched.add(index);
    }
    requireEvaluation(matched.size === numerator && missing.length + matched.size === denominator && missing.every(index => !matched.has(index)));
    requireEvaluation(record['disposition'] !== 'pass' || observations.length > 0);
    const { gradeDigest, ...body } = record;
    requireEvaluation(gradeDigest === questionEvaluationDigest(body) && !evaluationPayloadProtected(record, []));
    return { ok: true, value: freezeQuestionEvaluation(record) as unknown as QuestionEvaluationGradeV1 };
  } catch {
    return { ok: false, reasonCode: 'invalid-evaluation-input' };
  }
}
