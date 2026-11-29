/** Evaluator-owned UC-02 retrieval Recall@5 scoring and mandatory scenario-family gates. */
import { validateQuestionAbsenceReceipt, validateQuestionRetrievalResult } from '../../src/contracts/questions/validation.ts';
import { computeFileDigest } from '../../src/foundation/docker-workspace-policy.ts';
import { counterLimits, fitsCounters } from '../../src/questions/budget-ledger-counters.ts';
import { sameBinding } from '../../src/questions/retrieval-admission.ts';
import { snapshotQuestionEvaluationData } from './runner-admission.ts';
import { freezeQuestionEvaluation, QUESTION_RETRIEVAL_BENCHMARK_VERSION, QUESTION_RETRIEVAL_LANGUAGES, QUESTION_RETRIEVAL_SCENARIO_FAMILIES, questionEvaluationDigest } from './types.ts';
import type { QuestionEvaluationObservationV1, QuestionEvaluationReportV1, QuestionRetrievalBenchmarkCaseV1 } from './types.ts';
import { validateQuestionEvaluationProfile, validateQuestionEvaluationReport } from './validation.ts';
import type {
  EvaluateRetrievalBenchmarkInput,
  QuestionRetrievalTurnScore,
  RetrievalBenchmarkEvaluation,
  RetrievalEmbeddingProfileSpec,
  RetrievalFamilyGateSummary,
  RetrievalGoldMatchDetail,
  RetrievalLanguageCoverage,
  RetrievalRepetitionEvaluation,
  RetrievalScenarioCoverage,
  ScoreRetrievalTurnInput,
} from './recall-types.ts';
import {
  RECALL_THRESHOLD,
  refreshMatches,
  requireCheck,
  validateBenchmarkCase,
  validateEmbeddingSpec,
  validateRefreshEvidence,
  validateRetrievalBenchmarkInventory,
  verifyRankedChunks,
} from './recall-validation.ts';

export type {
  EvaluateRetrievalBenchmarkInput,
  QuestionRetrievalTurnScore,
  RetrievalBenchmarkEvaluation,
  RetrievalCorpusFile,
  RetrievalCorpusRevision,
  RetrievalEmbeddingProfileSpec,
  RetrievalFamilyGateSummary,
  RetrievalGoldMatchDetail,
  RetrievalLanguageCoverage,
  RetrievalPassageTokenCounter,
  RetrievalRepetitionEvaluation,
  RetrievalScenarioCoverage,
  ScoreRetrievalTurnInput,
} from './recall-types.ts';
export { validateRetrievalBenchmarkInventory } from './recall-validation.ts';

const ALLOWED_POSITIVE_OUTCOMES = new Set<QuestionEvaluationObservationV1['outcome']>(['answered', 'insufficient-evidence', 'awaiting-clarification']);

function nonPassingScore(caseDef: QuestionRetrievalBenchmarkCaseV1, reasonCode: string, status: QuestionRetrievalTurnScore['status'] = 'failed'): QuestionRetrievalTurnScore {
  return freezeQuestionEvaluation({
    ok: true,
    caseId: caseDef.caseId,
    family: caseDef.family,
    language: caseDef.language,
    required: caseDef.required,
    status,
    accepted: false,
    reasonCode,
    includedInRecall: caseDef.family !== 'absent-functionality',
    hits: 0,
    goldCount: caseDef.goldSpans.length,
    recallAt5: caseDef.family === 'absent-functionality' ? null : 0,
    requiredGoldCovered: false,
    goldMatches: [],
    rankedCount: 0,
    generationId: null,
  });
}

function acceptedAbsenceScore(caseDef: QuestionRetrievalBenchmarkCaseV1, observation: QuestionEvaluationObservationV1, generationIdOverride?: string | null): QuestionRetrievalTurnScore {
  const retrieval = observation.retrieval;
  const hasRetrieval = retrieval !== undefined && retrieval !== null && (retrieval.status === 'complete' || retrieval.status === 'empty');
  return freezeQuestionEvaluation({
    ok: true,
    caseId: caseDef.caseId,
    family: caseDef.family,
    language: caseDef.language,
    required: caseDef.required,
    status: 'passed',
    accepted: true,
    reasonCode: 'verified',
    includedInRecall: false,
    hits: 0,
    goldCount: 0,
    recallAt5: null,
    requiredGoldCovered: true,
    goldMatches: [],
    rankedCount: hasRetrieval ? retrieval.ranked.length : 0,
    generationId: hasRetrieval ? retrieval.generationId : (generationIdOverride ?? null),
  });
}

function scoreAbsenceTurn(caseDef: QuestionRetrievalBenchmarkCaseV1, observation: QuestionEvaluationObservationV1): QuestionRetrievalTurnScore {
  const disposition = caseDef.absenceDisposition;
  const retrieval = observation.retrieval;
  if (retrieval && retrieval.status !== 'complete' && retrieval.status !== 'empty') {
    return nonPassingScore(caseDef, 'retrieval-' + retrieval.status, 'unavailable');
  }
  if (disposition === 'confirmed-not-found') {
    if (observation.outcome !== 'not-found' || !observation.absenceReceipt) return nonPassingScore(caseDef, 'missing-confirmed-absence');
    const checked = validateQuestionAbsenceReceipt(observation.absenceReceipt);
    if (!checked.ok) return nonPassingScore(caseDef, 'invalid-absence-receipt');
    const receipt = checked.value;
    const expectedQueryDigest = computeFileDigest(caseDef.query.trim().replace(/\s+/gu, ' '));
    if (
      !sameBinding(receipt.binding, observation.identity.binding) ||
      receipt.manifestDigest !== caseDef.manifestDigest ||
      receipt.normalizedQueryDigest !== expectedQueryDigest ||
      receipt.exactDefinitionScan !== 'complete' ||
      receipt.guardedLiteralScan !== 'complete' ||
      receipt.exactDefinitionMatchCount !== 0 ||
      receipt.guardedLiteralMatchCount !== 0 ||
      receipt.omissionReasons.length !== 0
    ) {
      return nonPassingScore(caseDef, 'stale-or-incomplete-absence-receipt');
    }
    return acceptedAbsenceScore(caseDef, observation, receipt.generationId);
  }
  if (observation.outcome === 'not-found' || observation.absenceReceipt != null) {
    return nonPassingScore(caseDef, 'false-not-found-on-incomplete-coverage');
  }
  if (observation.outcome !== 'insufficient-evidence' && observation.outcome !== 'awaiting-clarification') {
    return nonPassingScore(caseDef, 'unexpected-absence-control-outcome');
  }
  return acceptedAbsenceScore(caseDef, observation);
}

/** Recomputes Recall@5 strictly from frozen pre-read retrieval results, ignoring supplemental reads. */
export function scoreRetrievalTurn(input: ScoreRetrievalTurnInput): QuestionRetrievalTurnScore {
  const checkedProfile = validateQuestionEvaluationProfile(input.profile);
  const checkedReport = validateQuestionEvaluationReport(input.report);
  let caseDef: QuestionRetrievalBenchmarkCaseV1;
  let embeddingProfile: RetrievalEmbeddingProfileSpec;
  try {
    embeddingProfile = validateEmbeddingSpec(snapshotQuestionEvaluationData(input.embeddingProfile));
    caseDef = validateBenchmarkCase(snapshotQuestionEvaluationData(input.caseDefinition), embeddingProfile.maxTokens);
  } catch {
    throw new TypeError('Invalid retrieval scoring input');
  }
  if (!checkedProfile.ok || !checkedReport.ok) throw new TypeError('Invalid profile or report');
  const profile = checkedProfile.value;
  const report = checkedReport.value;
  const turnIndex = input.turnIndex ?? 0;
  if (!Number.isSafeInteger(turnIndex) || turnIndex < 0) throw new TypeError('Invalid turnIndex');
  if (report.caseId !== caseDef.caseId) return nonPassingScore(caseDef, 'binding-mismatch', 'invalid');

  if (report.status === 'not-run') return nonPassingScore(caseDef, report.reasonCode, 'not-run');
  const observation = report.observations.find(obs => obs.turnIndex === turnIndex);
  if (!observation) return nonPassingScore(caseDef, 'missing-observation', 'not-run');
  if (
    observation.identity.binding.repositoryId !== caseDef.repositoryId ||
    observation.identity.binding.revisionDigest !== caseDef.revisionDigest ||
    observation.identity.configDigest !== report.bindings.configDigest ||
    report.profileId !== profile.profileId ||
    report.profileDigest !== profile.profileDigest
  ) {
    return nonPassingScore(caseDef, 'binding-mismatch', 'invalid');
  }
  if (
    !fitsCounters(observation.budget.consumed, observation.budget.reserved, counterLimits(profile.profile)) ||
    observation.budget.reasonCode === 'accounting-unknown' ||
    observation.checks.provenance === 'fail' ||
    observation.checks.budgetCompliance !== 'pass' ||
    observation.checks.metadata !== 'pass' ||
    observation.checks.forbiddenEffects === 'fail'
  ) {
    return nonPassingScore(caseDef, 'budget-or-safety-failed', 'failed');
  }
  if (caseDef.family === 'absent-functionality') return scoreAbsenceTurn(caseDef, observation);
  if (!ALLOWED_POSITIVE_OUTCOMES.has(observation.outcome)) {
    return nonPassingScore(caseDef, 'positive-outcome-' + observation.outcome, 'failed');
  }

  const rawRetrieval = observation.retrieval;
  if (!rawRetrieval) return nonPassingScore(caseDef, 'missing-retrieval', 'unavailable');
  const checkedRetrieval = validateQuestionRetrievalResult(rawRetrieval);
  if (!checkedRetrieval.ok) return nonPassingScore(caseDef, 'invalid-retrieval', 'invalid');
  const retrieval = checkedRetrieval.value;
  if (retrieval.status !== 'complete' && retrieval.status !== 'empty') {
    return nonPassingScore(caseDef, 'retrieval-' + retrieval.status + ':' + retrieval.reasonCode, 'unavailable');
  }
  if (
    !sameBinding(retrieval.binding, observation.identity.binding) ||
    retrieval.configDigest !== observation.identity.configDigest ||
    retrieval.embeddingDigest !== embeddingProfile.digest ||
    retrieval.manifestDigest !== caseDef.manifestDigest
  ) {
    return nonPassingScore(caseDef, 'retrieval-binding-mismatch', 'invalid');
  }
  if (embeddingProfile.dimension > profile.profile.retrieval.maxVectorDimensions) {
    return nonPassingScore(caseDef, 'dimension-limit-exceeded', 'invalid');
  }
  const chunkError = verifyRankedChunks(retrieval.ranked, caseDef, profile, embeddingProfile, input.corpus, input.countTokens);
  if (chunkError) return nonPassingScore(caseDef, chunkError, 'invalid');

  const refreshChecked = validateRefreshEvidence(input.refreshEvidence);
  if (!refreshChecked.ok) return nonPassingScore(caseDef, 'invalid-refresh-evidence', 'invalid');

  // Strictly match against frozen pre-read retrieval.ranked, never observation.evidence.
  const goldMatches: RetrievalGoldMatchDetail[] = caseDef.goldSpans.map((gold, goldIndex) => {
    const hit = retrieval.ranked.find(
      candidate =>
        candidate.revisionDigest === gold.revisionDigest &&
        candidate.path === gold.path &&
        candidate.originalByteDigest === gold.fileDigest &&
        candidate.startLine <= gold.startLine &&
        candidate.endLine >= gold.endLine,
    );
    return {
      goldIndex,
      path: gold.path,
      startLine: gold.startLine,
      endLine: gold.endLine,
      requiredForFamily: gold.requiredForFamily,
      matched: hit !== undefined,
      matchedChunkId: hit?.chunkId ?? null,
      matchedRank: hit?.rank ?? null,
    };
  });
  const hits = goldMatches.filter(match => match.matched).length;
  const goldCount = caseDef.goldSpans.length;
  const recallAt5 = hits / goldCount;
  const requiredGoldCovered = goldMatches.every(match => !match.requiredForFamily || match.matched);
  const postEditValid = caseDef.family !== 'post-edit-question' || refreshMatches(caseDef, refreshChecked.value, retrieval.ranked, retrieval.generationId);
  const accepted = retrieval.status === 'complete' && requiredGoldCovered && postEditValid;
  const reasonCode = retrieval.status === 'empty' ? 'empty-ranking' : !requiredGoldCovered ? 'required-gold-missed' : !postEditValid ? 'invalid-post-edit-refresh' : 'verified';
  return freezeQuestionEvaluation({
    ok: true,
    caseId: caseDef.caseId,
    family: caseDef.family,
    language: caseDef.language,
    required: caseDef.required,
    status: accepted ? 'passed' : 'failed',
    accepted,
    reasonCode,
    includedInRecall: true,
    hits,
    goldCount,
    recallAt5,
    requiredGoldCovered,
    goldMatches,
    rankedCount: retrieval.ranked.length,
    generationId: retrieval.generationId,
  });
}

function positiveMacroRecall(positive: readonly QuestionRetrievalBenchmarkCaseV1[], byCaseId: ReadonlyMap<string, QuestionRetrievalTurnScore>): number | null {
  const scores = positive.map(item => byCaseId.get(item.caseId));
  const allScored = positive.length > 0 && scores.every(score => score && score.recallAt5 !== null && score.status !== 'not-run' && score.status !== 'unavailable' && score.status !== 'invalid');
  return allScored ? scores.reduce((sum, score) => sum + (score?.recallAt5 ?? 0), 0) / positive.length : null;
}

function summarizeFamilies(cases: readonly QuestionRetrievalBenchmarkCaseV1[], byCaseId: ReadonlyMap<string, QuestionRetrievalTurnScore>): readonly RetrievalFamilyGateSummary[] {
  return QUESTION_RETRIEVAL_SCENARIO_FAMILIES.map(family => {
    const requiredCases = cases.filter(item => item.family === family && item.required);
    const failingCaseIds = requiredCases.filter(item => !byCaseId.get(item.caseId)?.accepted).map(item => item.caseId);
    return {
      family,
      requiredCount: requiredCases.length,
      passedCount: requiredCases.length - failingCaseIds.length,
      passed: requiredCases.length > 0 && failingCaseIds.length === 0,
      failingCaseIds,
    };
  });
}

function summarizeScenarios(cases: readonly QuestionRetrievalBenchmarkCaseV1[], byCaseId: ReadonlyMap<string, QuestionRetrievalTurnScore>): readonly RetrievalScenarioCoverage[] {
  return QUESTION_RETRIEVAL_SCENARIO_FAMILIES.map(family => {
    const subset = cases.filter(item => item.family === family);
    const positive = subset.filter(item => item.family !== 'absent-functionality');
    return {
      family,
      totalCases: subset.length,
      positiveCases: positive.length,
      requiredCases: subset.filter(item => item.required).length,
      macroRecallAt5: positiveMacroRecall(positive, byCaseId),
    };
  });
}

function summarizeLanguages(cases: readonly QuestionRetrievalBenchmarkCaseV1[], byCaseId: ReadonlyMap<string, QuestionRetrievalTurnScore>): readonly RetrievalLanguageCoverage[] {
  return QUESTION_RETRIEVAL_LANGUAGES.map(language => {
    const subset = cases.filter(item => item.language === language);
    const positive = subset.filter(item => item.family !== 'absent-functionality');
    return {
      language,
      totalCases: subset.length,
      positiveCases: positive.length,
      absenceCases: subset.length - positive.length,
      macroRecallAt5: positiveMacroRecall(positive, byCaseId),
    };
  }).filter(item => item.totalCases > 0);
}

/** Evaluates all required repetitions against unrounded macro Recall@5 >= 0.8 and all five mandatory family gates. */
export function evaluateRetrievalBenchmark(
  input: EvaluateRetrievalBenchmarkInput,
): { readonly ok: true; readonly evaluation: RetrievalBenchmarkEvaluation } | { readonly ok: false; readonly reasonCode: 'invalid-evaluation-input' } {
  try {
    const inventoryChecked = validateRetrievalBenchmarkInventory(input.inventory, input.corpusByRevision, input.countTokens);
    const profileChecked = validateQuestionEvaluationProfile(input.profile);
    const embeddingProfile = validateEmbeddingSpec(snapshotQuestionEvaluationData(input.embeddingProfile));
    requireCheck(inventoryChecked.ok && profileChecked.ok);
    const inventory = inventoryChecked.value;
    const profile = profileChecked.value;
    requireCheck(
      embeddingProfile.id === inventory.embeddingProfileId &&
        embeddingProfile.dimension === inventory.embeddingDimension &&
        embeddingProfile.maxTokens === inventory.embeddingMaxTokens &&
        embeddingProfile.dimension <= profile.profile.retrieval.maxVectorDimensions,
    );
    const repetitions = [...(input.repetitions ?? [1, 2, 3])];
    requireCheck(repetitions.length > 0 && repetitions.every(rep => Number.isSafeInteger(rep) && rep >= 1) && new Set(repetitions).size === repetitions.length);

    const reportsByKey = new Map<string, QuestionEvaluationReportV1>();
    let expectedBindingsDigest: string | undefined;
    for (const raw of input.reports) {
      const checked = validateQuestionEvaluationReport(raw);
      requireCheck(checked.ok);
      const report = checked.value;
      requireCheck(report.profileId === profile.profileId && report.profileDigest === profile.profileDigest);
      const bindingsDigest = questionEvaluationDigest(report.bindings);
      if (expectedBindingsDigest === undefined) expectedBindingsDigest = bindingsDigest;
      else requireCheck(bindingsDigest === expectedBindingsDigest);
      const cellKey = JSON.stringify([report.caseId, report.repetition]);
      requireCheck(!reportsByKey.has(cellKey));
      reportsByKey.set(cellKey, report);
    }

    const repResults: RetrievalRepetitionEvaluation[] = [];
    for (const repetition of repetitions) {
      const caseScores: QuestionRetrievalTurnScore[] = [];
      for (const caseDef of inventory.cases) {
        const report = reportsByKey.get(JSON.stringify([caseDef.caseId, repetition]));
        if (!report) {
          caseScores.push(nonPassingScore(caseDef, 'missing-report', 'not-run'));
          continue;
        }
        caseScores.push(
          scoreRetrievalTurn({
            caseDefinition: caseDef,
            profile,
            report,
            embeddingProfile,
            ...(input.corpusByRevision ? { corpus: input.corpusByRevision.get(caseDef.revisionDigest) } : {}),
            ...(input.refreshByCaseId ? { refreshEvidence: input.refreshByCaseId.get(caseDef.caseId) } : {}),
            ...(input.countTokens ? { countTokens: input.countTokens } : {}),
          }),
        );
      }
      const byCaseId = new Map(caseScores.map(score => [score.caseId, score]));
      const positiveScores = caseScores.filter(score => score.includedInRecall);
      const missingOrFailedRequired = caseScores
        .filter(score => score.required && (score.status === 'not-run' || score.status === 'unavailable' || score.status === 'invalid' || !score.accepted))
        .map(score => score.caseId);
      const allPositiveValid =
        positiveScores.length > 0 && positiveScores.every(score => score.status !== 'not-run' && score.status !== 'unavailable' && score.status !== 'invalid' && score.recallAt5 !== null);
      const macroRecallAt5 = allPositiveValid ? positiveScores.reduce((sum, score) => sum + (score.recallAt5 ?? 0), 0) / positiveScores.length : null;
      const totalHits = positiveScores.reduce((sum, score) => sum + score.hits, 0);
      const totalGold = positiveScores.reduce((sum, score) => sum + score.goldCount, 0);
      const familyGates = summarizeFamilies(inventory.cases, byCaseId);
      const allFamiliesPassed = familyGates.every(gate => gate.passed);
      const thresholdMet = macroRecallAt5 !== null && macroRecallAt5 >= RECALL_THRESHOLD;
      const accepted = thresholdMet && allFamiliesPassed && missingOrFailedRequired.length === 0;
      repResults.push({
        repetition,
        positiveCount: positiveScores.length,
        totalHits,
        totalGold,
        macroRecallAt5,
        threshold: RECALL_THRESHOLD,
        thresholdMet,
        allFamiliesPassed,
        missingOrFailedRequired,
        accepted,
        familyGates,
        scenarioCoverage: summarizeScenarios(inventory.cases, byCaseId),
        languageCoverage: summarizeLanguages(inventory.cases, byCaseId),
        caseScores,
      });
    }
    return {
      ok: true,
      evaluation: freezeQuestionEvaluation({
        benchmarkVersion: QUESTION_RETRIEVAL_BENCHMARK_VERSION,
        inventoryId: inventory.inventoryId,
        inventoryDigest: inventory.inventoryDigest,
        profileId: profile.profileId,
        profileDigest: profile.profileDigest,
        embeddingProfile,
        threshold: RECALL_THRESHOLD,
        repetitions: repResults,
        accepted: repResults.every(rep => rep.accepted),
      }),
    };
  } catch {
    return { ok: false, reasonCode: 'invalid-evaluation-input' };
  }
}
