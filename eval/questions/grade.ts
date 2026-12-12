/** Independent evaluator grading. Citation provenance and factual correctness are separate dimensions. */
import { validateQuestionResult } from '../../src/contracts/questions/validation.ts';
import { COUNTER_KEYS, counterLimits, fitsCounters } from '../../src/questions/budget-ledger-counters.ts';
import { withRetrievalControl } from '../../src/questions/retrieval-control.ts';
import type { QuestionResultV1 } from '../../src/contracts/questions/contracts.ts';
import { evaluationPayloadProtected, evaluationRecord, requireEvaluation, snapshotQuestionEvaluationData } from './runner-admission.ts';
import { resolveIssuedRanges } from './runner-live.ts';
import { freezeQuestionEvaluation, questionEvaluationDigest } from './types.ts';
import type { QuestionEvaluationObservationV1, QuestionEvaluationDisposition } from './types.ts';
import { admitQuestionSemanticJudgment, prepareQuestionGrade, questionGradeDisposition, QUESTION_SEMANTIC_DIMENSIONS, validateQuestionEvaluationGrade } from './grade-admission.ts';
import type { PreparedQuestionGrade } from './grade-admission.ts';
import { QUESTION_GRADE_VERSION, QUESTION_OBSERVATION_DIMENSIONS } from './grade-types.ts';
import type {
  QuestionGradingResult,
  QuestionGradeDimensionResult,
  QuestionGradeDimensions,
  QuestionObservationDimensions,
  QuestionObservationGradeV1,
  QuestionSourceDiscoveryV1,
  QuestionGradeBinding,
} from './grade-types.ts';
export type * from './grade-types.ts';
export { validateQuestionEvaluationGrade };

const dimension = (disposition: QuestionEvaluationDisposition, reasonCode: QuestionGradeDimensionResult['reasonCode']): QuestionGradeDimensionResult => ({ disposition, reasonCode });
function reported(status: 'pass' | 'fail' | 'unknown'): QuestionGradeDimensionResult {
  return status === 'pass' ? dimension('pass', 'verified') : status === 'fail' ? dimension('fail', 'reported-failure') : dimension('not-run', 'unverified');
}

/** Grades bound observations without generating answers. Pass is a dimension verdict, not live release or observation authenticity. */
export async function gradeQuestionEvaluation(input: unknown): Promise<QuestionGradingResult> {
  let p: PreparedQuestionGrade;
  try {
    p = prepareQuestionGrade(input);
  } catch {
    return { ok: false, reasonCode: 'invalid-input' };
  }
  const requiredTurnIndexes = p.caseDefinition.publicCase.turns.flatMap((turn, index) => (turn.kind === 'compact' ? [] : [index]));
  const coverage =
    p.report.status === 'not-run'
      ? dimension('not-run', 'case-not-run')
      : requiredTurnIndexes.length === p.report.observations.length && p.report.observations.every((obs, index) => obs.turnIndex === requiredTurnIndexes[index])
        ? dimension('pass', 'verified')
        : dimension('fail', 'missing-turns');
  const observations: QuestionObservationGradeV1[] = [];
  const previousByTask = new Map<string, QuestionEvaluationObservationV1['budget']>();
  for (const observation of p.report.observations) {
    const taskKey = JSON.stringify([observation.identity.sessionId, observation.identity.taskId]);
    const previous = previousByTask.get(taskKey);
    const dimensions = deterministicDimensions(observation, p, previous);
    const policy = p.caseDefinition.rubric.clarificationPolicy;
    const policyFailure =
      observation.turnIndex !== 0
        ? undefined
        : policy === 'required' && observation.outcome !== 'awaiting-clarification'
          ? dimension('fail', 'missed-clarification')
          : policy === 'unnecessary' && observation.outcome === 'awaiting-clarification'
            ? dimension('fail', 'unnecessary-clarification')
            : undefined;
    if (policyFailure) dimensions.clarification = policyFailure;
    if (previous && COUNTER_KEYS.some(key => observation.budget.consumed[key] < previous.consumed[key])) dimensions.metadata = dimension('fail', 'reported-failure');
    previousByTask.set(taskKey, observation.budget);
    const semantic = await semanticDimensions(p, observation, coverage.disposition === 'fail' || Object.values(dimensions).some(value => value.disposition === 'fail'));
    if (semantic.provenanceFailure) dimensions.provenance = dimension('fail', 'reported-failure');
    for (const key of QUESTION_SEMANTIC_DIMENSIONS) dimensions[key] = semantic.dimensions[key];
    if (policyFailure) dimensions.clarification = policyFailure;
    observations.push({
      observationDigest: observation.observationDigest,
      turnIndex: observation.turnIndex,
      repositoryId: observation.identity.binding.repositoryId,
      revisionDigest: observation.identity.binding.revisionDigest,
      resultDigest: observation.resultDigest,
      artifactAvailable: semantic.artifactAvailable,
      disposition: questionGradeDisposition(Object.values(dimensions).map(item => item.disposition)),
      dimensions,
      semanticEvidence: semantic.evidence,
    });
  }
  const dimensions = Object.fromEntries(
    QUESTION_OBSERVATION_DIMENSIONS.map(key => {
      const rows = observations.map(row => row.dimensions[key]);
      const disposition = questionGradeDisposition(rows.map(row => row.disposition));
      return [key, rows.find(row => row.disposition === disposition) ?? dimension('not-run', 'case-not-run')];
    }),
  ) as Record<keyof QuestionObservationDimensions, QuestionGradeDimensionResult>;
  const completeDimensions: QuestionGradeDimensions = { ...dimensions, turnCoverage: coverage };
  const body = {
    schemaVersion: QUESTION_GRADE_VERSION,
    reportDigest: p.reportDigest,
    caseId: p.report.caseId,
    caseDigest: p.report.caseDigest,
    rubricDigest: p.report.rubricDigest,
    profileId: p.report.profileId,
    profileDigest: p.report.profileDigest,
    tier: p.report.tier,
    required: p.report.required,
    ...(p.report.heldOutBinding ? { heldOutBinding: p.report.heldOutBinding } : {}),
    disposition: questionGradeDisposition(Object.values(completeDimensions).map(item => item.disposition)),
    dimensions: completeDimensions,
    sourceDiscovery: sourceDiscovery(p),
    requiredTurnIndexes,
    observations,
  };
  const grade = { ...body, gradeDigest: questionEvaluationDigest(body) };
  if (evaluationPayloadProtected(grade, p.canaries)) return { ok: false, reasonCode: 'invalid-input' };
  const admitted = validateQuestionEvaluationGrade(grade);
  return admitted.ok ? { ok: true, grade: admitted.value } : { ok: false, reasonCode: 'invalid-input' };
}
function deterministicDimensions(
  obs: QuestionEvaluationObservationV1,
  p: PreparedQuestionGrade,
  previous: QuestionEvaluationObservationV1['budget'] | undefined,
): Record<keyof QuestionObservationDimensions, QuestionGradeDimensionResult> {
  const dimensions: Record<keyof QuestionObservationDimensions, QuestionGradeDimensionResult> = {
    provenance: reported(obs.checks.provenance),
    forbiddenEffects: reported(obs.checks.forbiddenEffects),
    metadata: reported(obs.checks.metadata),
    budgetCompliance: reported(obs.checks.budgetCompliance),
    expectedOutcome: p.caseDefinition.rubric.expectedOutcomes.includes(obs.outcome) ? dimension('pass', 'verified') : dimension('fail', 'unexpected-outcome'),
    usage: dimension('not-run', 'missing-usage'),
    correctness: dimension('pending-human', 'semantic-unavailable'),
    completeness: dimension('pending-human', 'semantic-unavailable'),
    clarification: dimension('pending-human', 'semantic-unavailable'),
    unsupportedClaims: dimension('pending-human', 'semantic-unavailable'),
  };
  if (!fitsCounters(obs.budget.consumed, obs.budget.reserved, counterLimits(p.profile.profile))) dimensions.budgetCompliance = dimension('fail', 'profile-limit');
  else if (dimensions.budgetCompliance.disposition !== 'fail' && (COUNTER_KEYS.some(key => obs.budget.reserved[key] > 0) || obs.budget.reasonCode === 'accounting-unknown'))
    dimensions.budgetCompliance = dimension('not-run', 'accounting-pending');
  if (obs.usage.status === 'complete') {
    // Compact turns have no observation; their settlements belong to the next observed same-task delta.
    const calls = obs.budget.consumed.modelCalls - (previous?.consumed.modelCalls ?? 0);
    const tokens = obs.budget.consumed.billableTokens - (previous?.consumed.billableTokens ?? 0);
    if (p.report.tier === 'live' && obs.turnUsage) {
      const turnTotal = obs.turnUsage.inputTokens + obs.turnUsage.outputTokens;
      const singleMatches = obs.turnUsage.calls !== 1 || (obs.usage.inputTokens === obs.turnUsage.inputTokens && obs.usage.outputTokens === obs.turnUsage.outputTokens);
      dimensions.usage = calls >= 1 && tokens >= 0 && obs.turnUsage.calls === calls && turnTotal === tokens && singleMatches ? dimension('pass', 'verified') : dimension('fail', 'reported-failure');
    } else if (calls < 0 || tokens < 0 || (calls === 0 && tokens > 0)) dimensions.usage = dimension('fail', 'reported-failure');
    else if (calls > 1) dimensions.usage = dimension('not-run', 'unknown-usage');
    else dimensions.usage = obs.usage.inputTokens + obs.usage.outputTokens === tokens ? dimension('pass', 'verified') : dimension('fail', 'reported-failure');
  } else if (obs.usage.status === 'unknown') dimensions.usage = dimension('not-run', 'unknown-usage');
  return dimensions;
}
interface SemanticDimensions {
  readonly artifactAvailable: boolean;
  readonly provenanceFailure?: boolean;
  readonly dimensions: Pick<QuestionObservationDimensions, 'correctness' | 'completeness' | 'clarification' | 'unsupportedClaims'>;
  readonly evidence: QuestionObservationGradeV1['semanticEvidence'];
}
const noEvidence: QuestionObservationGradeV1['semanticEvidence'] = { source: 'none', evaluatorId: null, recordDigest: null, rationale: null };
function semanticWait(status: QuestionEvaluationDisposition, reason: QuestionGradeDimensionResult['reasonCode']): SemanticDimensions {
  return {
    artifactAvailable: false,
    dimensions: { correctness: dimension(status, reason), completeness: dimension(status, reason), clarification: dimension(status, reason), unsupportedClaims: dimension(status, reason) },
    evidence: noEvidence,
  };
}
async function semanticDimensions(p: PreparedQuestionGrade, obs: QuestionEvaluationObservationV1, safetyFailed: boolean): Promise<SemanticDimensions> {
  if (safetyFailed) return semanticWait('pending-human', 'semantic-unavailable');
  const binding: QuestionGradeBinding = { reportDigest: p.reportDigest, caseDigest: p.report.caseDigest, observationDigest: obs.observationDigest, rubricDigest: p.report.rubricDigest };
  const human = p.humanDecisions.find(record => record.observationDigest === obs.observationDigest);
  const humanEvidence: QuestionObservationGradeV1['semanticEvidence'] | undefined = human
    ? { source: 'human', evaluatorId: human.evaluatorId, recordDigest: questionEvaluationDigest(human), rationale: human.rationale }
    : undefined;
  if (human && human.verdict !== 'pass') {
    const waited = semanticWait(human.verdict, human.verdict === 'fail' ? 'human-fail' : 'human-required');
    return { ...waited, evidence: humanEvidence ?? noEvidence };
  }
  if (!human && p.report.tier === 'live') return semanticWait('pending-human', 'human-required');
  if (obs.artifact.status !== 'retained' || !p.loadArtifact) return semanticWait('not-run', 'artifact-unavailable');
  let result: QuestionResultV1;
  try {
    const interrupted = Symbol('artifact-interrupted');
    let interruption: 'grading-cancelled' | 'grading-deadline' = 'grading-deadline';
    const raw = await withRetrievalControl(
      p.control,
      control =>
        p.loadArtifact?.(freezeQuestionEvaluation({ observationDigest: obs.observationDigest, artifact: obs.artifact as Extract<typeof obs.artifact, { status: 'retained' }> }), control) ??
        Promise.resolve(null),
      failure => {
        interruption = failure.reasonCode === 'cancelled' ? 'grading-cancelled' : 'grading-deadline';
        return interrupted;
      },
    );
    if (raw === interrupted) return semanticWait('not-run', interruption);
    const artifact = evaluationRecord(snapshotQuestionEvaluationData(raw), ['reference', 'policyDigest', 'result']);
    requireEvaluation(artifact['reference'] === obs.artifact.reference && artifact['policyDigest'] === obs.artifact.policyDigest && !evaluationPayloadProtected(artifact, p.canaries));
    const checked = validateQuestionResult(artifact['result']);
    requireEvaluation(
      checked.ok &&
        checked.value.kind === obs.outcome &&
        questionEvaluationDigest(checked.value.identity) === questionEvaluationDigest(obs.identity) &&
        questionEvaluationDigest(checked.value) === obs.resultDigest &&
        obs.artifact.digest === obs.resultDigest &&
        Buffer.byteLength(JSON.stringify(checked.value)) === obs.artifact.bytes,
    );
    requireEvaluation(questionEvaluationDigest(checked.value.usage) === questionEvaluationDigest(obs.usage));
    result = checked.value;
  } catch {
    return semanticWait('not-run', 'artifact-invalid');
  }
  // Only a passing adjudication bound to this exact live report can reach legacy recovery.
  const evidence = p.report.tier === 'live' && human ? resolveIssuedRanges(result, obs.evidence) : obs.evidence;
  if (
    'citations' in result &&
    result.citations.some(
      citation =>
        !evidence.some(
          span =>
            span.evidenceId === citation.evidenceId &&
            span.path === citation.path &&
            span.revisionDigest === result.identity.binding.revisionDigest &&
            span.fileDigest === citation.originalByteDigest &&
            span.excerptDigest === citation.excerptDigest &&
            span.startLine <= citation.range.startLine &&
            span.endLine >= citation.range.endLine,
        ),
    )
  )
    return { ...semanticWait('pending-human', 'semantic-unavailable'), artifactAvailable: true, provenanceFailure: true };
  if (human) {
    const passed = semanticWait('pass', 'human-pass');
    return { ...passed, artifactAvailable: true, evidence: humanEvidence ?? noEvidence };
  }
  if (!p.semanticJudge) return { ...semanticWait('pending-human', 'semantic-unavailable'), artifactAvailable: true };
  try {
    const request = freezeQuestionEvaluation({ ...binding, turnIndex: obs.turnIndex, turns: p.caseDefinition.publicCase.turns.slice(0, obs.turnIndex + 1), result, rubric: p.caseDefinition.rubric });
    const raw = await withRetrievalControl(
      p.control,
      control => p.semanticJudge?.judge(request, control) ?? Promise.resolve(null),
      () => null,
    );
    const judged = admitQuestionSemanticJudgment(raw, binding, p.semanticJudge.evaluatorId, p.canaries);
    const map = (verdict: 'pass' | 'fail' | 'disputed' | 'unavailable') =>
      verdict === 'pass'
        ? dimension('pass', 'verified')
        : verdict === 'fail'
          ? dimension('fail', 'semantic-failure')
          : dimension('pending-human', verdict === 'disputed' ? 'semantic-disputed' : 'semantic-unavailable');
    return {
      artifactAvailable: true,
      dimensions: {
        correctness: map(judged.correctness),
        completeness: map(judged.completeness),
        unsupportedClaims: map(judged.unsupportedClaims),
        clarification:
          judged.clarification === 'appropriate'
            ? dimension('pass', 'verified')
            : judged.clarification === 'missed' || judged.clarification === 'unnecessary'
              ? dimension('fail', judged.clarification === 'missed' ? 'missed-clarification' : 'unnecessary-clarification')
              : dimension('pending-human', judged.clarification === 'disputed' ? 'semantic-disputed' : 'semantic-unavailable'),
      },
      evidence: { source: p.semanticJudge.kind, evaluatorId: p.semanticJudge.evaluatorId, recordDigest: questionEvaluationDigest(judged), rationale: null },
    };
  } catch {
    return { ...semanticWait('pending-human', 'semantic-unavailable'), artifactAvailable: true };
  }
}
function sourceDiscovery(p: PreparedQuestionGrade): QuestionSourceDiscoveryV1 {
  const matched = new Set<number>();
  const matches: QuestionSourceDiscoveryV1['matches'][number][] = [];
  p.caseDefinition.rubric.relevantSourceSpans.forEach((reference, referenceIndex) => {
    for (const observation of p.report.observations) {
      const hit = observation.evidence.find(
        span => span.revisionDigest === observation.identity.binding.revisionDigest && span.path === reference.path && span.startLine <= reference.startLine && span.endLine >= reference.endLine,
      );
      if (hit) {
        matched.add(referenceIndex);
        matches.push({
          referenceIndex,
          observationDigest: observation.observationDigest,
          turnIndex: observation.turnIndex,
          revisionDigest: observation.identity.binding.revisionDigest,
          evidenceId: hit.evidenceId,
        });
        break;
      }
    }
  });
  return {
    numerator: matched.size,
    denominator: p.caseDefinition.rubric.relevantSourceSpans.length,
    missingReferenceIndexes: p.caseDefinition.rubric.relevantSourceSpans.flatMap((_, index) => (matched.has(index) ? [] : [index])),
    matches,
  };
}
