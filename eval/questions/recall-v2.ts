/** Validator and Option-B per-band Recall@5 evaluator for UC-02 Benchmark V2. */
import { computeFileDigest } from '../../src/foundation/docker-workspace-policy.ts';
import { summarizeFamilies, summarizeLanguages, summarizeScenarios } from './recall-summary.ts';
import { stripKeys } from './recall-v2-corpus.ts';
import { RECALL_THRESHOLD, requireCheck, validateBenchmarkCase, validateEmbeddingSpec } from './recall-validation.ts';
import { scoreRetrievalTurn } from './recall.ts';
import { evaluationRecord, snapshotQuestionEvaluationData } from './runner-admission.ts';
import { freezeQuestionEvaluation, QUESTION_RETRIEVAL_CORPUS_TRACKS, QUESTION_RETRIEVAL_QUERY_STYLES, QUESTION_RETRIEVAL_BENCHMARK_V2_VERSION, questionEvaluationDigest } from './types.ts';
import type {
  QuestionEvaluationReportV1,
  QuestionEvaluationSizeBand,
  QuestionEvaluationValidation,
  QuestionRetrievalBenchmarkCaseV1,
  QuestionRetrievalBenchmarkCaseV2,
  QuestionRetrievalBenchmarkInventoryV2,
  QuestionRetrievalCorpusTrack,
  QuestionRetrievalQueryStyle,
  QuestionRetrievalSourcePinV2,
} from './types.ts';
import type { RetrievalCorpusRevision, RetrievalPassageTokenCounter, QuestionRetrievalTurnScore } from './recall-types.ts';
import type { EvaluateRetrievalBenchmarkV2Input, RetrievalBandEvaluationV2, RetrievalBenchmarkEvaluationV2, RetrievalQueryStyleCoverage, RetrievalRepetitionEvaluationV2 } from './recall-v2-types.ts';
import { validateQuestionEvaluationProfile, validateQuestionEvaluationReport } from './validation.ts';

export type { EvaluateRetrievalBenchmarkV2Input, RetrievalBandEvaluationV2, RetrievalBenchmarkEvaluationV2, RetrievalQueryStyleCoverage, RetrievalRepetitionEvaluationV2 } from './recall-v2-types.ts';

const REQUIRED_REPETITIONS = [1, 2, 3] as const;
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/u;
const SHA1_OR_SHA256_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const BAND_EXPECTED_FAMILIES = new Map([
  ['exact-function-location', 2],
  ['cross-file-call-flow', 3],
  ['run-or-config-guidance', 2],
  ['post-edit-question', 3],
  ['absent-functionality', 2],
]);

export function toV1BenchmarkCase(caseDef: QuestionRetrievalBenchmarkCaseV2): QuestionRetrievalBenchmarkCaseV1 {
  return stripKeys(caseDef, 'queryStyle', 'corpusTrack');
}

function hasParaphraseLeak(caseDef: QuestionRetrievalBenchmarkCaseV2): boolean {
  const normalized = caseDef.query.toLowerCase();
  if (/\.(?:py|md|toml|txt|json)\b/iu.test(caseDef.query)) return true;
  if (/\bpytest\b/iu.test(caseDef.query)) return true;
  if (/\b[a-z]+_[a-z0-9_]+\b/u.test(caseDef.query)) return true;
  if (/\b[A-Z][a-z]+[A-Z][A-Za-z0-9]*\b/u.test(caseDef.query)) return true;
  for (const span of caseDef.goldSpans) {
    const lowerPath = span.path.toLowerCase();
    const base = lowerPath.split('/').pop() ?? lowerPath;
    if (normalized.includes(lowerPath) || normalized.includes(base)) return true;
  }
  return false;
}

function validateBandInvariants(cases: readonly QuestionRetrievalBenchmarkCaseV2[]): void {
  const positive = cases.filter(item => item.family !== 'absent-functionality');
  const absence = cases.filter(item => item.family === 'absent-functionality');
  requireCheck(positive.length === 10 && absence.length === 2);
  for (const [family, expectedCount] of BAND_EXPECTED_FAMILIES.entries()) {
    requireCheck(cases.filter(item => item.family === family).length === expectedCount);
  }
  requireCheck(positive.filter(item => item.required).length === 9);
  requireCheck(positive.filter(item => !item.required).length === 1);
  requireCheck(positive.filter(item => item.language === 'en').length === 5);
  requireCheck(positive.filter(item => item.language === 'vi').length === 5);
  requireCheck(absence.every(item => item.required));
  requireCheck(absence.filter(item => item.language === 'en').length === 1);
  requireCheck(absence.filter(item => item.language === 'vi').length === 1);
  requireCheck(absence.some(item => item.absenceDisposition === 'confirmed-not-found'));
  requireCheck(absence.some(item => item.absenceDisposition === 'incomplete-must-not-say-not-found'));
  const paraphrases = positive.filter(item => item.queryStyle === 'paraphrase-no-identifier');
  requireCheck(paraphrases.length >= 5);
  requireCheck(paraphrases.filter(item => item.required).length >= Math.ceil(paraphrases.length / 2));
  requireCheck(!paraphrases.some(hasParaphraseLeak));
}

function validateSourcePin(raw: unknown): QuestionRetrievalSourcePinV2 | undefined {
  if (raw === undefined) return undefined;
  const record = evaluationRecord(raw, ['repositoryUrl', 'commitSha', 'manifestDigest']);
  requireCheck(typeof record['repositoryUrl'] === 'string' && record['repositoryUrl'].startsWith('https://'));
  requireCheck(typeof record['commitSha'] === 'string' && SHA1_OR_SHA256_RE.test(record['commitSha']));
  requireCheck(typeof record['manifestDigest'] === 'string' && DIGEST_RE.test(record['manifestDigest']));
  return {
    repositoryUrl: record['repositoryUrl'],
    commitSha: record['commitSha'],
    manifestDigest: record['manifestDigest'],
  };
}

/** Validates a Benchmark V2 inventory, per-band distribution, paraphrase isolation, and optional corpus digests. */
export function validateRetrievalBenchmarkInventoryV2(
  input: unknown,
  corpusByRevision?: ReadonlyMap<string, RetrievalCorpusRevision>,
  countTokens?: RetrievalPassageTokenCounter,
): QuestionEvaluationValidation<QuestionRetrievalBenchmarkInventoryV2> {
  try {
    const cloned = snapshotQuestionEvaluationData(input);
    const record = evaluationRecord(
      cloned,
      ['benchmarkVersion', 'inventoryId', 'inventoryDigest', 'corpusTrack', 'embeddingProfileId', 'embeddingDimension', 'embeddingMaxTokens', 'cases'],
      ['sourcePin'],
    );
    requireCheck(record['benchmarkVersion'] === QUESTION_RETRIEVAL_BENCHMARK_V2_VERSION);
    const inventoryId = record['inventoryId'];
    requireCheck(typeof inventoryId === 'string' && ID_RE.test(inventoryId));
    const inventoryDigest = record['inventoryDigest'];
    requireCheck(typeof inventoryDigest === 'string' && DIGEST_RE.test(inventoryDigest));
    const corpusTrack = record['corpusTrack'];
    requireCheck(typeof corpusTrack === 'string' && QUESTION_RETRIEVAL_CORPUS_TRACKS.includes(corpusTrack as QuestionRetrievalCorpusTrack));
    const typedTrack = corpusTrack as QuestionRetrievalCorpusTrack;
    const embeddingProfileId = record['embeddingProfileId'];
    requireCheck(typeof embeddingProfileId === 'string' && embeddingProfileId.trim().length > 0 && embeddingProfileId.length <= 256);
    const embeddingDimension = record['embeddingDimension'];
    const embeddingMaxTokens = record['embeddingMaxTokens'];
    requireCheck(typeof embeddingDimension === 'number' && Number.isSafeInteger(embeddingDimension) && embeddingDimension >= 1);
    requireCheck(typeof embeddingMaxTokens === 'number' && Number.isSafeInteger(embeddingMaxTokens) && embeddingMaxTokens >= 1);
    const sourcePin = validateSourcePin(record['sourcePin']);
    if (typedTrack === 'real-repo-diagnostic') requireCheck(sourcePin !== undefined);
    requireCheck(Array.isArray(record['cases']) && record['cases'].length > 0 && record['cases'].length <= 512);
    if (corpusByRevision) {
      for (const corpus of corpusByRevision.values()) {
        for (const file of corpus.files.values()) requireCheck(computeFileDigest(file.content) === file.originalByteDigest);
      }
    }
    const cases: QuestionRetrievalBenchmarkCaseV2[] = record['cases'].map(rawCase => {
      const caseRecord = evaluationRecord(
        rawCase,
        ['caseId', 'caseDigest', 'family', 'language', 'sizeBand', 'required', 'queryStyle', 'corpusTrack', 'query', 'repositoryId', 'revisionDigest', 'manifestDigest', 'goldSpans'],
        ['staticLookup', 'absenceDisposition', 'postEdit'],
      );
      const queryStyle = caseRecord['queryStyle'];
      const caseTrack = caseRecord['corpusTrack'];
      requireCheck(typeof queryStyle === 'string' && QUESTION_RETRIEVAL_QUERY_STYLES.includes(queryStyle as QuestionRetrievalQueryStyle));
      requireCheck(caseTrack === typedTrack);
      const v1Input = stripKeys(caseRecord, 'queryStyle', 'corpusTrack');
      const validatedV1 = validateBenchmarkCase(v1Input, embeddingMaxTokens, corpusByRevision, countTokens, inventoryId);
      return {
        ...validatedV1,
        queryStyle: queryStyle as QuestionRetrievalQueryStyle,
        corpusTrack: typedTrack,
      };
    });
    requireCheck(new Set(cases.map(item => item.caseId)).size === cases.length);
    const bands = new Map<QuestionEvaluationSizeBand, QuestionRetrievalBenchmarkCaseV2[]>();
    for (const item of cases) {
      const existing = bands.get(item.sizeBand) ?? [];
      existing.push(item);
      bands.set(item.sizeBand, existing);
    }
    if (typedTrack === 'synthetic-gate') {
      requireCheck(bands.has('small') && bands.has('medium') && bands.has('large') && bands.size === 3);
    } else {
      requireCheck(bands.size === 1);
    }
    for (const bandCases of bands.values()) {
      validateBandInvariants(bandCases);
    }
    const { inventoryDigest: storedDigest, ...body } = record;
    requireCheck(storedDigest === questionEvaluationDigest(body));
    return {
      ok: true,
      value: freezeQuestionEvaluation({
        benchmarkVersion: QUESTION_RETRIEVAL_BENCHMARK_V2_VERSION,
        inventoryId,
        inventoryDigest,
        corpusTrack: typedTrack,
        embeddingProfileId,
        embeddingDimension,
        embeddingMaxTokens,
        ...(sourcePin ? { sourcePin } : {}),
        cases,
      }),
    };
  } catch {
    return { ok: false, reasonCode: 'invalid-evaluation-input' };
  }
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
    const inventoryChecked = validateRetrievalBenchmarkInventoryV2(input.inventory, input.corpusByRevision, input.countTokens);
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
    const corpusVerified = input.corpusByRevision !== undefined;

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
          ...(input.corpusByRevision ? { corpus: input.corpusByRevision.get(caseDef.revisionDigest) } : {}),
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
