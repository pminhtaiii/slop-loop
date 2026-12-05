/** Strict evaluator for 20-case `uc02-retrieval-golden-v1` (Development Dataset) and `uc02-retrieval-golden-v2` (Independent Golden Dataset). */
import { validateQuestionAbsenceReceipt } from '../../src/contracts/questions/validation.ts';
import { computeFileDigest } from '../../src/foundation/docker-workspace-policy.ts';
import { computeSourceManifestDigest } from '../../src/foundation/question-repository-primitives.ts';
import { counterLimits, fitsCounters } from '../../src/questions/budget-ledger-counters.ts';
import { sameBinding } from '../../src/questions/retrieval-admission.ts';
import type { GOLDEN_V1_INVENTORY_ID, GoldenRetrievalCase, GoldenRetrievalInventory, GoldenScenarioGroup } from './recall-golden-cases.ts';
import type { GOLDEN_V2_INVENTORY_ID, GoldenRetrievalV2Inventory } from './recall-golden-v2-cases.ts';
import { stripKeys } from './recall-v2-corpus.ts';
import { toV1BenchmarkCase } from './recall-v2.ts';
import type { RetrievalCorpusRevision, RetrievalEmbeddingProfileSpec, RetrievalGoldMatchDetail, RetrievalPassageTokenCounter } from './recall-types.ts';
import {
  projectRetrievalBenchmarkPublicCase,
  RECALL_THRESHOLD,
  refreshMatches,
  requireCheck,
  validateEmbeddingSpec,
  validateGoldSpan,
  validateRefreshEvidence,
  verifyRankedChunks,
} from './recall-validation.ts';
import { freezeQuestionEvaluation, questionEvaluationDigest, type QuestionEvaluationProfileV1, type QuestionEvaluationReportV1, type QuestionIndexRefreshEvidenceV1 } from './types.ts';
import { validateQuestionEvaluationProfile, validateQuestionEvaluationReport } from './validation.ts';

export interface GoldenPositiveScore {
  readonly caseId: string;
  readonly goldenGroup: Exclude<GoldenScenarioGroup, 'unanswerable'>;
  readonly language: 'en' | 'vi';
  readonly queryStyle: 'identifier' | 'paraphrase-no-identifier';
  readonly recallAt5: number;
  readonly hits: number;
  readonly goldCount: number;
  readonly top1Score: number | null;
  readonly topLane: string | null;
  readonly matchedRank: number | null;
  readonly goldMatches: readonly RetrievalGoldMatchDetail[];
}

export interface GoldenUnanswerableScore {
  readonly caseId: string;
  readonly unanswerableKind: 'confirmed-not-found' | 'out-of-scope-unanswerable';
  readonly language: 'en' | 'vi';
  readonly accepted: boolean;
  readonly reasonCode: string;
  readonly outcome: string;
  readonly top1Score: number | null;
}

export interface GoldenGroupSummary {
  readonly group: Exclude<GoldenScenarioGroup, 'unanswerable'>;
  readonly totalCases: number;
  readonly hits: number;
  readonly goldCount: number;
  readonly macroRecallAt5: number;
}

export interface GoldenTop1ScoreSeparation {
  readonly positiveMean: number | null;
  readonly positiveMin: number | null;
  readonly unanswerableMean: number | null;
  readonly unanswerableMax: number | null;
  readonly meanGap: number | null;
}

export interface GoldenEvaluationSummary {
  readonly inventoryId: typeof GOLDEN_V1_INVENTORY_ID | typeof GOLDEN_V2_INVENTORY_ID;
  readonly inventoryDigest: string;
  readonly embeddingProfile: RetrievalEmbeddingProfileSpec;
  readonly positiveCount: number;
  readonly unanswerableCount: number;
  readonly macroRecallAt5: number;
  readonly recallThreshold: number;
  readonly recallThresholdMet: boolean;
  readonly unanswerablePassCount: number;
  readonly unanswerablePassRate: number;
  readonly refreshVerified: boolean;
  readonly top1ScoreSeparation: GoldenTop1ScoreSeparation;
  readonly byGroup: readonly GoldenGroupSummary[];
  readonly byLanguage: { readonly en: number; readonly vi: number };
  readonly byQueryStyle: { readonly identifier: number; readonly 'paraphrase-no-identifier': number };
  readonly positiveScores: readonly GoldenPositiveScore[];
  readonly unanswerableScores: readonly GoldenUnanswerableScore[];
}

function validateGoldenBindingAndRetrieval(
  caseDef: GoldenRetrievalCase,
  report: QuestionEvaluationReportV1,
  checkedProfile: QuestionEvaluationProfileV1,
  checkedEmbedding: RetrievalEmbeddingProfileSpec,
) {
  requireCheck(report.status !== 'not-run');
  requireCheck(
    report.caseId === caseDef.caseId &&
      report.caseDigest === caseDef.caseDigest &&
      report.repositoryId === caseDef.repositoryId &&
      report.repositoryDigest === caseDef.revisionDigest &&
      report.sizeBand === caseDef.sizeBand &&
      report.required === caseDef.required &&
      report.profileId === checkedProfile.profileId &&
      report.profileDigest === checkedProfile.profileDigest,
  );
  const observation = report.observations.find(obs => obs.turnIndex === 0);
  requireCheck(
    observation &&
      observation.identity.binding.repositoryId === caseDef.repositoryId &&
      observation.identity.binding.revisionDigest === caseDef.revisionDigest &&
      observation.identity.configDigest === report.bindings.configDigest &&
      observation.checks.provenance === 'pass' &&
      observation.checks.budgetCompliance === 'pass' &&
      observation.checks.metadata === 'pass' &&
      observation.checks.forbiddenEffects === 'pass' &&
      fitsCounters(observation.budget.consumed, observation.budget.reserved, counterLimits(checkedProfile.profile)) &&
      observation.budget.reasonCode !== 'accounting-unknown',
  );
  const retrieval = observation.retrieval;
  const ob = observation.identity.binding;
  requireCheck(
    retrieval &&
      (retrieval.status === 'complete' || retrieval.status === 'empty') &&
      retrieval.embeddingDigest === checkedEmbedding.digest &&
      retrieval.manifestDigest === caseDef.manifestDigest &&
      retrieval.configDigest === observation.identity.configDigest &&
      retrieval.binding.repositoryId === ob.repositoryId &&
      retrieval.binding.workspaceId === ob.workspaceId &&
      retrieval.binding.revisionDigest === ob.revisionDigest &&
      retrieval.binding.policyDigest === ob.policyDigest,
  );
  return { observation, retrieval };
}

function scoreUnanswerableCase(
  caseDef: GoldenRetrievalCase,
  observation: QuestionEvaluationReportV1['observations'][number],
  top1Score: number | null,
  corpus: RetrievalCorpusRevision,
): GoldenUnanswerableScore {
  const kind = caseDef.unanswerableKind ?? 'out-of-scope-unanswerable';
  const retrieval = observation.retrieval;
  const result = (accepted: boolean, reasonCode: string): GoldenUnanswerableScore => ({
    caseId: caseDef.caseId,
    unanswerableKind: kind,
    language: caseDef.language,
    accepted,
    reasonCode,
    outcome: observation.outcome,
    top1Score,
  });
  if (kind === 'confirmed-not-found') {
    if (observation.outcome !== 'not-found' || !observation.absenceReceipt) return result(false, 'missing-confirmed-absence');
    const checked = validateQuestionAbsenceReceipt(observation.absenceReceipt);
    if (!checked.ok) return result(false, 'invalid-absence-receipt');
    const receipt = checked.value;
    const expectedQueryDigest = computeFileDigest(caseDef.query.trim().replace(/\s+/gu, ' '));
    const expectedScope = [...corpus.files.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const scopeMatches = receipt.scope.length === expectedScope.length && receipt.scope.every((path, idx) => path === expectedScope[idx]);
    const retrievalMismatch =
      retrieval !== undefined &&
      retrieval !== null &&
      (retrieval.status === 'complete' || retrieval.status === 'empty') &&
      (!sameBinding(retrieval.binding, observation.identity.binding) ||
        retrieval.configDigest !== observation.identity.configDigest ||
        receipt.generationId !== retrieval.generationId ||
        receipt.manifestDigest !== retrieval.manifestDigest);
    const receiptValid =
      !retrievalMismatch &&
      sameBinding(receipt.binding, observation.identity.binding) &&
      receipt.manifestDigest === caseDef.manifestDigest &&
      receipt.normalizedQueryDigest === expectedQueryDigest &&
      scopeMatches &&
      receipt.exactDefinitionScan === 'complete' &&
      receipt.guardedLiteralScan === 'complete' &&
      receipt.exactDefinitionMatchCount === 0 &&
      receipt.guardedLiteralMatchCount === 0 &&
      receipt.omissionReasons.length === 0;
    return result(receiptValid, receiptValid ? 'verified' : 'stale-or-incomplete-absence-receipt');
  }
  if (observation.outcome === 'not-found' || observation.absenceReceipt != null) {
    return result(false, 'false-not-found-on-out-of-scope');
  }
  const accepted = observation.outcome === 'insufficient-evidence' || observation.outcome === 'awaiting-clarification';
  return result(accepted, accepted ? 'verified' : 'unexpected-unanswerable-outcome');
}

/** Scores all 20 Development or Golden Dataset cases for a given repetition with strict admission, post-edit refresh, and score-separation metrics. */
export function evaluateRetrievalGoldenSuite(input: {
  readonly inventory: GoldenRetrievalInventory | GoldenRetrievalV2Inventory;
  readonly profile: QuestionEvaluationProfileV1;
  readonly embeddingProfile: RetrievalEmbeddingProfileSpec;
  readonly reports: readonly QuestionEvaluationReportV1[];
  readonly corpusByRevision: ReadonlyMap<string, RetrievalCorpusRevision>;
  readonly refreshEvidenceByCaseId?: ReadonlyMap<string, QuestionIndexRefreshEvidenceV1>;
  readonly repetition?: number;
  readonly countTokens: RetrievalPassageTokenCounter;
}): GoldenEvaluationSummary {
  const checkedProfile = validateQuestionEvaluationProfile(input.profile);
  requireCheck(checkedProfile.ok);
  const checkedEmbedding = validateEmbeddingSpec(input.embeddingProfile);
  requireCheck(
    checkedEmbedding.id === input.inventory.embeddingProfileId &&
      checkedEmbedding.dimension === input.inventory.embeddingDimension &&
      checkedEmbedding.maxTokens === input.inventory.embeddingMaxTokens &&
      checkedEmbedding.dimension <= checkedProfile.value.profile.retrieval.maxVectorDimensions,
  );
  const { inventoryDigest, ...inventoryBody } = input.inventory;
  requireCheck(inventoryDigest === questionEvaluationDigest(inventoryBody));
  const corpusManifestDigests = new Set<string>();
  for (const corpus of input.corpusByRevision.values()) {
    const manifestEntries: { path: string; originalByteDigest: string }[] = [];
    for (const [path, file] of corpus.files.entries()) {
      requireCheck(computeFileDigest(file.content) === file.originalByteDigest);
      manifestEntries.push({ path, originalByteDigest: file.originalByteDigest });
    }
    manifestEntries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    requireCheck(computeSourceManifestDigest(manifestEntries) === corpus.manifestDigest);
    corpusManifestDigests.add(corpus.manifestDigest);
  }
  requireCheck(corpusManifestDigests.has(input.inventory.sourcePin.v1ManifestDigest));
  if (input.inventory.cases.some(item => item.postEdit !== undefined)) {
    requireCheck(corpusManifestDigests.has(input.inventory.sourcePin.v2ManifestDigest));
  }
  let targetRepetition = input.repetition;
  if (targetRepetition !== undefined) {
    requireCheck(Number.isSafeInteger(targetRepetition) && targetRepetition >= 1);
  }
  const validIds = new Set(input.inventory.cases.map(item => item.caseId));
  requireCheck(validIds.size === input.inventory.cases.length);
  const byCaseId = new Map<string, QuestionEvaluationReportV1>();
  let expectedExperimentId: string | undefined;
  let expectedBindingsDigest: string | undefined;
  for (const raw of input.reports) {
    const checkedReport = validateQuestionEvaluationReport(raw);
    requireCheck(checkedReport.ok);
    const report = checkedReport.value;
    if (targetRepetition === undefined) targetRepetition = report.repetition;
    if (input.repetition !== undefined && report.repetition !== targetRepetition) continue;
    requireCheck(report.repetition === targetRepetition);
    if (expectedExperimentId === undefined) expectedExperimentId = report.experimentId;
    else requireCheck(report.experimentId === expectedExperimentId);
    const bindingsDigest = questionEvaluationDigest(report.bindings);
    if (expectedBindingsDigest === undefined) expectedBindingsDigest = bindingsDigest;
    else requireCheck(bindingsDigest === expectedBindingsDigest);
    requireCheck(validIds.has(report.caseId) && !byCaseId.has(report.caseId));
    byCaseId.set(report.caseId, report);
  }

  const positiveScores: GoldenPositiveScore[] = [];
  const unanswerableScores: GoldenUnanswerableScore[] = [];
  let refreshVerified = true;

  for (const caseDef of input.inventory.cases) {
    const report = byCaseId.get(caseDef.caseId);
    requireCheck(report);
    const expectedCaseDigest = projectRetrievalBenchmarkPublicCase(stripKeys(caseDef, 'goldenGroup', 'unanswerableKind', 'queryStyle', 'corpusTrack'), input.inventory.inventoryId).caseDigest;
    requireCheck(caseDef.caseDigest === expectedCaseDigest);
    const { observation, retrieval } = validateGoldenBindingAndRetrieval(caseDef, report, checkedProfile.value, checkedEmbedding);
    const corpus = input.corpusByRevision.get(caseDef.revisionDigest);
    requireCheck(corpus && corpus.manifestDigest === caseDef.manifestDigest);
    const v1Case = toV1BenchmarkCase({
      caseId: caseDef.caseId,
      family: caseDef.family,
      language: caseDef.language,
      sizeBand: caseDef.sizeBand,
      required: caseDef.required,
      queryStyle: caseDef.queryStyle,
      corpusTrack: caseDef.corpusTrack,
      query: caseDef.query,
      repositoryId: caseDef.repositoryId,
      revisionDigest: caseDef.revisionDigest,
      manifestDigest: caseDef.manifestDigest,
      goldSpans: caseDef.goldSpans,
      ...(caseDef.postEdit ? { postEdit: caseDef.postEdit } : {}),
      ...(caseDef.staticLookup ? { staticLookup: caseDef.staticLookup } : {}),
      ...(caseDef.absenceDisposition ? { absenceDisposition: caseDef.absenceDisposition } : {}),
      caseDigest: caseDef.caseDigest,
    });
    const rankedErr = verifyRankedChunks(retrieval.ranked, v1Case, checkedProfile.value, checkedEmbedding, corpus, input.countTokens);
    requireCheck(rankedErr === undefined);
    const top1Score = retrieval.ranked[0]?.score ?? null;

    if (caseDef.goldenGroup === 'unanswerable') {
      unanswerableScores.push(scoreUnanswerableCase(caseDef, observation, top1Score, corpus));
      continue;
    }
    requireCheck(observation.outcome === 'answered' || observation.outcome === 'insufficient-evidence' || observation.outcome === 'awaiting-clarification');

    requireCheck(caseDef.goldSpans.length > 0);
    const seenGoldSpans = new Set<string>();
    for (const gold of caseDef.goldSpans) {
      validateGoldSpan(gold, checkedEmbedding.maxTokens, input.corpusByRevision, input.countTokens);
      const goldKey = `${gold.revisionDigest}:${gold.path}:${gold.startLine}:${gold.endLine}`;
      requireCheck(!seenGoldSpans.has(goldKey));
      seenGoldSpans.add(goldKey);
    }
    if (caseDef.postEdit) {
      requireCheck(input.corpusByRevision.get(caseDef.postEdit.previousRevisionDigest));
      const checkedRefresh = validateRefreshEvidence(input.refreshEvidenceByCaseId?.get(caseDef.caseId));
      if (
        !checkedRefresh.ok ||
        !checkedRefresh.value ||
        checkedRefresh.value.previousGenerationId === null ||
        !refreshMatches(v1Case, checkedRefresh.value, retrieval.ranked, retrieval.generationId)
      ) {
        refreshVerified = false;
      }
    }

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
    const hits = goldMatches.filter(m => m.matched).length;
    positiveScores.push(
      freezeQuestionEvaluation({
        caseId: caseDef.caseId,
        goldenGroup: caseDef.goldenGroup,
        language: caseDef.language,
        queryStyle: caseDef.queryStyle,
        recallAt5: hits / caseDef.goldSpans.length,
        hits,
        goldCount: caseDef.goldSpans.length,
        top1Score,
        topLane: retrieval.ranked[0]?.lane ?? null,
        matchedRank: goldMatches.find(m => m.matchedRank !== null)?.matchedRank ?? null,
        goldMatches,
      }),
    );
  }

  requireCheck(positiveScores.length === 16 && unanswerableScores.length === 4);
  const avg = (subset: readonly GoldenPositiveScore[]) => {
    requireCheck(subset.length > 0);
    return subset.reduce((sum, s) => sum + s.recallAt5, 0) / subset.length;
  };
  const groups: readonly Exclude<GoldenScenarioGroup, 'unanswerable'>[] = ['exact-symbol-path', 'cross-file-flow', 'config-architecture-docs', 'lexical-bm25-file-purpose', 'post-edit-refresh'];
  const byGroup: readonly GoldenGroupSummary[] = groups.map(group => {
    const subset = positiveScores.filter(s => s.goldenGroup === group);
    return {
      group,
      totalCases: subset.length,
      hits: subset.reduce((sum, s) => sum + s.hits, 0),
      goldCount: subset.reduce((sum, s) => sum + s.goldCount, 0),
      macroRecallAt5: avg(subset),
    };
  });

  const posTop1 = positiveScores.map(s => s.top1Score).filter((v): v is number => v !== null);
  const unansTop1 = unanswerableScores.map(s => s.top1Score).filter((v): v is number => v !== null);
  const positiveMean = posTop1.length > 0 ? posTop1.reduce((a, b) => a + b, 0) / posTop1.length : null;
  const positiveMin = posTop1.length > 0 ? Math.min(...posTop1) : null;
  const unanswerableMean = unansTop1.length > 0 ? unansTop1.reduce((a, b) => a + b, 0) / unansTop1.length : null;
  const unanswerableMax = unansTop1.length > 0 ? Math.max(...unansTop1) : null;
  const macroRecallAt5 = avg(positiveScores);
  const unanswerablePassCount = unanswerableScores.filter(s => s.accepted).length;

  return freezeQuestionEvaluation({
    inventoryId: input.inventory.inventoryId,
    inventoryDigest: input.inventory.inventoryDigest,
    embeddingProfile: checkedEmbedding,
    positiveCount: positiveScores.length,
    unanswerableCount: unanswerableScores.length,
    macroRecallAt5,
    recallThreshold: RECALL_THRESHOLD,
    recallThresholdMet: macroRecallAt5 >= RECALL_THRESHOLD,
    unanswerablePassCount,
    unanswerablePassRate: unanswerablePassCount / unanswerableScores.length,
    refreshVerified,
    top1ScoreSeparation: {
      positiveMean,
      positiveMin,
      unanswerableMean,
      unanswerableMax,
      meanGap: positiveMean !== null && unanswerableMean !== null ? positiveMean - unanswerableMean : null,
    },
    byGroup,
    byLanguage: {
      en: avg(positiveScores.filter(s => s.language === 'en')),
      vi: avg(positiveScores.filter(s => s.language === 'vi')),
    },
    byQueryStyle: {
      identifier: avg(positiveScores.filter(s => s.queryStyle === 'identifier')),
      'paraphrase-no-identifier': avg(positiveScores.filter(s => s.queryStyle === 'paraphrase-no-identifier')),
    },
    positiveScores,
    unanswerableScores,
  });
}

export const evaluateRetrievalDevelopmentSuite = evaluateRetrievalGoldenSuite;
