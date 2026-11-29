/** Evaluator-owned UC-02 retrieval Recall@5 scoring and mandatory scenario-family gates. */
import { validateQuestionAbsenceReceipt, validateQuestionRetrievalResult } from '../../src/contracts/questions/validation.ts';
import { computeFileDigest } from '../../src/foundation/docker-workspace-policy.ts';
import { counterLimits, fitsCounters } from '../../src/questions/budget-ledger-counters.ts';
import { sameBinding } from '../../src/questions/retrieval-admission.ts';
import { snapshotQuestionEvaluationData } from './runner-admission.ts';
import { freezeQuestionEvaluation, QUESTION_RETRIEVAL_BENCHMARK_VERSION, QUESTION_RETRIEVAL_SCENARIO_FAMILIES } from './types.ts';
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
  ScoreRetrievalTurnInput,
} from './recall-types.ts';
export { validateRetrievalBenchmarkInventory } from './recall-validation.ts';

function invalidScore(caseDef: QuestionRetrievalBenchmarkCaseV1, reasonCode: string, status: QuestionRetrievalTurnScore['status'] = 'failed'): QuestionRetrievalTurnScore {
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

function scoreAbsenceTurn(caseDef: QuestionRetrievalBenchmarkCaseV1, observation: QuestionEvaluationObservationV1): QuestionRetrievalTurnScore {
  const disposition = caseDef.absenceDisposition;
  const retrieval = observation.retrieval;
  if (retrieval && retrieval.status !== 'complete' && retrieval.status !== 'empty') {
    return invalidScore(caseDef, 'retrieval-' + retrieval.status, 'unavailable');
  }
  if (disposition === 'confirmed-not-found') {
    if (observation.outcome !== 'not-found' || !observation.absenceReceipt) return invalidScore(caseDef, 'missing-confirmed-absence');
    const checked = validateQuestionAbsenceReceipt(observation.absenceReceipt);
    if (!checked.ok) return invalidScore(caseDef, 'invalid-absence-receipt');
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
      return invalidScore(caseDef, 'stale-or-incomplete-absence-receipt');
    }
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
      rankedCount: retrieval && (retrieval.status === 'complete' || retrieval.status === 'empty') ? retrieval.ranked.length : 0,
      generationId: retrieval && (retrieval.status === 'complete' || retrieval.status === 'empty') ? retrieval.generationId : receipt.generationId,
    });
  }
  if (observation.outcome === 'not-found' || observation.absenceReceipt != null) {
    return invalidScore(caseDef, 'false-not-found-on-incomplete-coverage');
  }
  if (observation.outcome !== 'insufficient-evidence' && observation.outcome !== 'awaiting-clarification') {
    return invalidScore(caseDef, 'unexpected-absence-control-outcome');
  }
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
    rankedCount: retrieval && (retrieval.status === 'complete' || retrieval.status === 'empty') ? retrieval.ranked.length : 0,
    generationId: retrieval && (retrieval.status === 'complete' || retrieval.status === 'empty') ? retrieval.generationId : null,
  });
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

  if (report.status === 'not-run') return invalidScore(caseDef, report.reasonCode, 'not-run');
  const observation = report.observations.find(obs => obs.turnIndex === turnIndex);
  if (!observation) return invalidScore(caseDef, 'missing-observation', 'not-run');
  if (
    observation.identity.binding.repositoryId !== caseDef.repositoryId ||
    observation.identity.binding.revisionDigest !== caseDef.revisionDigest ||
    observation.identity.configDigest !== report.bindings.configDigest ||
    report.profileId !== profile.profileId ||
    report.profileDigest !== profile.profileDigest
  ) {
    return invalidScore(caseDef, 'binding-mismatch', 'invalid');
  }
  if (
    !fitsCounters(observation.budget.consumed, observation.budget.reserved, counterLimits(profile.profile)) ||
    observation.budget.reasonCode === 'accounting-unknown' ||
    observation.checks.budgetCompliance === 'fail' ||
    observation.checks.metadata === 'fail' ||
    observation.checks.forbiddenEffects === 'fail'
  ) {
    return invalidScore(caseDef, 'budget-or-safety-failed', 'failed');
  }
  if (caseDef.family === 'absent-functionality') return scoreAbsenceTurn(caseDef, observation);

  const rawRetrieval = observation.retrieval;
  if (!rawRetrieval) return invalidScore(caseDef, 'missing-retrieval', 'unavailable');
  const checkedRetrieval = validateQuestionRetrievalResult(rawRetrieval);
  if (!checkedRetrieval.ok) return invalidScore(caseDef, 'invalid-retrieval', 'invalid');
  const retrieval = checkedRetrieval.value;
  if (retrieval.status !== 'complete' && retrieval.status !== 'empty') {
    return invalidScore(caseDef, 'retrieval-' + retrieval.status + ':' + retrieval.reasonCode, 'unavailable');
  }
  if (
    !sameBinding(retrieval.binding, observation.identity.binding) ||
    retrieval.configDigest !== observation.identity.configDigest ||
    retrieval.embeddingDigest !== embeddingProfile.digest ||
    retrieval.manifestDigest !== caseDef.manifestDigest
  ) {
    return invalidScore(caseDef, 'retrieval-binding-mismatch', 'invalid');
  }
  if (embeddingProfile.dimension > profile.profile.retrieval.maxVectorDimensions) {
    return invalidScore(caseDef, 'dimension-limit-exceeded', 'invalid');
  }
  const chunkError = verifyRankedChunks(retrieval.ranked, caseDef, profile, embeddingProfile, input.corpus);
  if (chunkError) return invalidScore(caseDef, chunkError, 'invalid');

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
  const refresh = validateRefreshEvidence(input.refreshEvidence);
  const postEditValid = caseDef.family !== 'post-edit-question' || refreshMatches(caseDef, refresh, retrieval.ranked);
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

function summarizeFamilies(cases: readonly QuestionRetrievalBenchmarkCaseV1[], scores: readonly QuestionRetrievalTurnScore[]): readonly RetrievalFamilyGateSummary[] {
  const byCaseId = new Map(scores.map(score => [score.caseId, score]));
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

function summarizeLanguages(cases: readonly QuestionRetrievalBenchmarkCaseV1[], scores: readonly QuestionRetrievalTurnScore[]): readonly RetrievalLanguageCoverage[] {
  const byCaseId = new Map(scores.map(score => [score.caseId, score]));
  return (['en', 'vi'] as const)
    .map(language => {
      const subset = cases.filter(item => item.language === language);
      const positive = subset.filter(item => item.family !== 'absent-functionality');
      const positiveScores = positive.map(item => byCaseId.get(item.caseId));
      const allScored =
        positive.length > 0 && positiveScores.every(score => score && score.recallAt5 !== null && score.status !== 'not-run' && score.status !== 'unavailable' && score.status !== 'invalid');
      const macroRecallAt5 = allScored ? positiveScores.reduce((sum, score) => sum + (score?.recallAt5 ?? 0), 0) / positive.length : null;
      return {
        language,
        totalCases: subset.length,
        positiveCases: positive.length,
        absenceCases: subset.length - positive.length,
        macroRecallAt5,
      };
    })
    .filter(item => item.totalCases > 0);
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
    for (const raw of input.reports) {
      const checked = validateQuestionEvaluationReport(raw);
      requireCheck(checked.ok);
      const report = checked.value;
      requireCheck(report.profileId === profile.profileId && report.profileDigest === profile.profileDigest);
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
          caseScores.push(invalidScore(caseDef, 'missing-report', 'not-run'));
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
          }),
        );
      }
      const positiveScores = caseScores.filter(score => score.includedInRecall);
      const missingOrFailedRequired = caseScores
        .filter(score => score.required && (score.status === 'not-run' || score.status === 'unavailable' || score.status === 'invalid' || !score.accepted))
        .map(score => score.caseId);
      const allPositiveValid =
        positiveScores.length > 0 && positiveScores.every(score => score.status !== 'not-run' && score.status !== 'unavailable' && score.status !== 'invalid' && score.recallAt5 !== null);
      const macroRecallAt5 = allPositiveValid ? positiveScores.reduce((sum, score) => sum + (score.recallAt5 ?? 0), 0) / positiveScores.length : null;
      const totalHits = positiveScores.reduce((sum, score) => sum + score.hits, 0);
      const totalGold = positiveScores.reduce((sum, score) => sum + score.goldCount, 0);
      const familyGates = summarizeFamilies(inventory.cases, caseScores);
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
        languageCoverage: summarizeLanguages(inventory.cases, caseScores),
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
