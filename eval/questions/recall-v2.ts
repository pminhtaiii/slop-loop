/** Validator and Option-B per-band Recall@5 evaluator for UC-02 Benchmark V2. */
import { summarizeFamilies, summarizeLanguages, summarizeScenarios } from './recall-summary.ts';
import { stripKeys } from './recall-v2-corpus.ts';
import { validateRetrievalBenchmarkInventoryV2 } from './recall-v2-validation.ts';
import { RECALL_THRESHOLD, requireCheck, validateEmbeddingSpec } from './recall-validation.ts';
import { scoreRetrievalTurn } from './recall.ts';
import { snapshotQuestionEvaluationData } from './runner-admission.ts';
import { freezeQuestionEvaluation, QUESTION_RETRIEVAL_QUERY_STYLES, QUESTION_RETRIEVAL_BENCHMARK_V2_VERSION, questionEvaluationDigest } from './types.ts';
import type { QuestionEvaluationReportV1, QuestionEvaluationSizeBand, QuestionRetrievalBenchmarkCaseV1, QuestionRetrievalBenchmarkCaseV2 } from './types.ts';
import type { RetrievalCorpusRevision, QuestionRetrievalTurnScore } from './recall-types.ts';
import type { EvaluateRetrievalBenchmarkV2Input, RetrievalBandEvaluationV2, RetrievalBenchmarkEvaluationV2, RetrievalQueryStyleCoverage, RetrievalRepetitionEvaluationV2 } from './recall-v2-types.ts';
import { validateQuestionEvaluationProfile, validateQuestionEvaluationReport } from './validation.ts';

export type { EvaluateRetrievalBenchmarkV2Input, RetrievalBandEvaluationV2, RetrievalBenchmarkEvaluationV2, RetrievalQueryStyleCoverage, RetrievalRepetitionEvaluationV2 } from './recall-v2-types.ts';
export { validateRetrievalBenchmarkInventoryV2 };

const REQUIRED_REPETITIONS = [1, 2, 3] as const;

export function toV1BenchmarkCase(caseDef: QuestionRetrievalBenchmarkCaseV2): QuestionRetrievalBenchmarkCaseV1 {
  return stripKeys(caseDef, 'queryStyle', 'corpusTrack');
}

function macroRecallFromScores(positiveScores: readonly QuestionRetrievalTurnScore[]): number | null {
  const allValid = positiveScores.length > 0 && positiveScores.every(score => score.status !== 'not-run' && score.status !== 'unavailable' && score.status !== 'invalid' && score.recallAt5 !== null);
  return allValid ? positiveScores.reduce((sum, score) => sum + (score.recallAt5 ?? 0), 0) / positiveScores.length : null;
}

function summarizeQueryStyles(cases: readonly QuestionRetrievalBenchmarkCaseV2[], byCaseId: ReadonlyMap<string, QuestionRetrievalTurnScore>): readonly RetrievalQueryStyleCoverage[] {
  return QUESTION_RETRIEVAL_QUERY_STYLES.map(queryStyle => {
    const subset = cases.filter(item => item.queryStyle === queryStyle);
    const positive = subset.filter(item => item.family !== 'absent-functionality');
    const positiveScores = positive.map(item => byCaseId.get(item.caseId)).filter((item): item is QuestionRetrievalTurnScore => item !== undefined);
    return {
      queryStyle,
      totalCases: subset.length,
      positiveCases: positive.length,
      requiredPositiveCases: positive.filter(item => item.required).length,
      macroRecallAt5: positiveScores.length === positive.length ? macroRecallFromScores(positiveScores) : null,
    };
  });
}

function summarizeBand(sizeBand: QuestionEvaluationSizeBand, cases: readonly QuestionRetrievalBenchmarkCaseV2[], byCaseId: ReadonlyMap<string, QuestionRetrievalTurnScore>): RetrievalBandEvaluationV2 {
  const v1Cases = cases.map(toV1BenchmarkCase);
  const scores = cases.map(item => byCaseId.get(item.caseId)).filter((item): item is QuestionRetrievalTurnScore => item !== undefined);
  const positiveScores = scores.filter(score => score.includedInRecall);
  const missingOrFailedRequired = scores
    .filter(score => score.required && (score.status === 'not-run' || score.status === 'unavailable' || score.status === 'invalid' || !score.accepted))
    .map(score => score.caseId);
  const macroRecallAt5 = macroRecallFromScores(positiveScores);
  const familyGates = summarizeFamilies(v1Cases, byCaseId);
  const allFamiliesPassed = familyGates.every(gate => gate.passed);
  const thresholdMet = macroRecallAt5 !== null && macroRecallAt5 >= RECALL_THRESHOLD;
  return {
    sizeBand,
    positiveCount: positiveScores.length,
    totalHits: positiveScores.reduce((sum, score) => sum + score.hits, 0),
    totalGold: positiveScores.reduce((sum, score) => sum + score.goldCount, 0),
    macroRecallAt5,
    threshold: RECALL_THRESHOLD,
    thresholdMet,
    allFamiliesPassed,
    missingOrFailedRequired,
    accepted: thresholdMet && allFamiliesPassed && missingOrFailedRequired.length === 0,
    familyGates,
    scenarioCoverage: summarizeScenarios(v1Cases, byCaseId),
    languageCoverage: summarizeLanguages(v1Cases, byCaseId),
    queryStyleCoverage: summarizeQueryStyles(cases, byCaseId),
  };
}

/** Evaluates V2 retrieval benchmarks requiring every synthetic size band (Option B) across 3 repetitions. */
export function evaluateRetrievalBenchmarkV2(
  input: EvaluateRetrievalBenchmarkV2Input,
): { readonly ok: true; readonly evaluation: RetrievalBenchmarkEvaluationV2 } | { readonly ok: false; readonly reasonCode: 'invalid-evaluation-input' } {
  try {
    const rawCorpus = input.corpusByRevision;
    const corpusSnapshot: ReadonlyMap<string, RetrievalCorpusRevision> | undefined = rawCorpus
      ? new Map(
          Array.from(rawCorpus.entries(), ([revisionDigest, corpus]) => [
            revisionDigest,
            {
              manifestDigest: corpus.manifestDigest,
              files: new Map(Array.from(corpus.files.entries(), ([path, file]) => [path, { originalByteDigest: file.originalByteDigest, content: file.content }])),
            },
          ]),
        )
      : undefined;
    const inventoryChecked = validateRetrievalBenchmarkInventoryV2(input.inventory, corpusSnapshot, input.countTokens);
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
    const repetitions = [...(input.repetitions ?? REQUIRED_REPETITIONS)];
    requireCheck(repetitions.length > 0 && repetitions.every(rep => Number.isSafeInteger(rep) && rep >= 1) && new Set(repetitions).size === repetitions.length);
    const completeRepetitions = REQUIRED_REPETITIONS.every(rep => repetitions.includes(rep));
    const corpusVerified = corpusSnapshot !== undefined;

    const reportsByKey = new Map<string, QuestionEvaluationReportV1>();
    let expectedExperimentId: string | undefined;
    let expectedBindingsDigest: string | undefined;
    for (const raw of input.reports) {
      const checked = validateQuestionEvaluationReport(raw);
      requireCheck(checked.ok);
      const report = checked.value;
      requireCheck(report.profileId === profile.profileId && report.profileDigest === profile.profileDigest);
      if (expectedExperimentId === undefined) expectedExperimentId = report.experimentId;
      else requireCheck(report.experimentId === expectedExperimentId);
      const bindingsDigest = questionEvaluationDigest(report.bindings);
      if (expectedBindingsDigest === undefined) expectedBindingsDigest = bindingsDigest;
      else requireCheck(bindingsDigest === expectedBindingsDigest);
      const cellKey = JSON.stringify([report.caseId, report.repetition]);
      requireCheck(!reportsByKey.has(cellKey));
      reportsByKey.set(cellKey, report);
    }

    const orderedBands: QuestionEvaluationSizeBand[] = ['small', 'medium', 'large'];
    const presentBands = orderedBands.filter(band => inventory.cases.some(item => item.sizeBand === band));
    const v1Cases = inventory.cases.map(toV1BenchmarkCase);
    const repResults: RetrievalRepetitionEvaluationV2[] = [];

    for (const repetition of repetitions) {
      const caseScores: QuestionRetrievalTurnScore[] = inventory.cases.map(caseDef => {
        const report = reportsByKey.get(JSON.stringify([caseDef.caseId, repetition]));
        if (!report) {
          return freezeQuestionEvaluation({
            ok: true,
            caseId: caseDef.caseId,
            family: caseDef.family,
            language: caseDef.language,
            required: caseDef.required,
            status: 'not-run',
            accepted: false,
            reasonCode: 'missing-report',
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
        return scoreRetrievalTurn({
          caseDefinition: toV1BenchmarkCase(caseDef),
          profile,
          report,
          embeddingProfile,
          inventoryId: inventory.inventoryId,
          ...(corpusSnapshot ? { corpus: corpusSnapshot.get(caseDef.revisionDigest) } : {}),
          ...(input.refreshByCaseId ? { refreshEvidence: input.refreshByCaseId.get(caseDef.caseId) } : {}),
          ...(input.countTokens ? { countTokens: input.countTokens } : {}),
        });
      });

      const byCaseId = new Map(caseScores.map(score => [score.caseId, score]));
      const bands = presentBands.map(band =>
        summarizeBand(
          band,
          inventory.cases.filter(item => item.sizeBand === band),
          byCaseId,
        ),
      );
      const positiveScores = caseScores.filter(score => score.includedInRecall);
      const missingOrFailedRequired = caseScores
        .filter(score => score.required && (score.status === 'not-run' || score.status === 'unavailable' || score.status === 'invalid' || !score.accepted))
        .map(score => score.caseId);
      const allBandsPassed = bands.length > 0 && bands.every(band => band.accepted);
      repResults.push({
        repetition,
        positiveCount: positiveScores.length,
        totalHits: positiveScores.reduce((sum, score) => sum + score.hits, 0),
        totalGold: positiveScores.reduce((sum, score) => sum + score.goldCount, 0),
        macroRecallAt5: macroRecallFromScores(positiveScores),
        threshold: RECALL_THRESHOLD,
        allBandsPassed,
        missingOrFailedRequired,
        accepted: allBandsPassed,
        bands,
        familyGates: summarizeFamilies(v1Cases, byCaseId),
        scenarioCoverage: summarizeScenarios(v1Cases, byCaseId),
        languageCoverage: summarizeLanguages(v1Cases, byCaseId),
        queryStyleCoverage: summarizeQueryStyles(inventory.cases, byCaseId),
        caseScores,
      });
    }

    const diagnosticOnly = inventory.corpusTrack === 'real-repo-diagnostic';
    return {
      ok: true,
      evaluation: freezeQuestionEvaluation({
        benchmarkVersion: QUESTION_RETRIEVAL_BENCHMARK_V2_VERSION,
        inventoryId: inventory.inventoryId,
        inventoryDigest: inventory.inventoryDigest,
        corpusTrack: inventory.corpusTrack,
        diagnosticOnly,
        ...(inventory.sourcePin ? { sourcePin: inventory.sourcePin } : {}),
        profileId: profile.profileId,
        profileDigest: profile.profileDigest,
        embeddingProfile,
        threshold: RECALL_THRESHOLD,
        completeRepetitions,
        corpusVerified,
        repetitions: repResults,
        accepted: !diagnosticOnly && completeRepetitions && corpusVerified && repResults.every(rep => rep.accepted),
      }),
    };
  } catch {
    return { ok: false, reasonCode: 'invalid-evaluation-input' };
  }
}
