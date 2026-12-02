/** Locked 18-case Extension inventory (file-purpose, markdown-heading-section, lexical-bm25) and scorer. */
import type { RetrievalBenchmarkCorpusSnapshot } from './recall-cases.ts';
import { createRetrievalExtensionSyntheticCorpus } from './recall-extension-corpus.ts';
import type { FlightAgentCorpusPair } from './recall-v2-real-repo.ts';
import { projectRetrievalBenchmarkPublicCase, RECALL_THRESHOLD, requireCheck, validateEmbeddingSpec, verifyRankedChunks } from './recall-validation.ts';
import type { RetrievalCorpusRevision, RetrievalEmbeddingProfileSpec, RetrievalGoldMatchDetail, RetrievalPassageTokenCounter } from './recall-types.ts';
import { freezeQuestionEvaluation, questionEvaluationDigest } from './types.ts';
import type { QuestionEvaluationProfileV1, QuestionEvaluationReportV1, QuestionRetrievalBenchmarkCaseV1, QuestionRetrievalLanguage } from './types.ts';
import { validateQuestionEvaluationProfile, validateQuestionEvaluationReport } from './validation.ts';

export const EXTENSION_V2_1_INVENTORY_ID = 'uc02-retrieval-extension-v2-1';
export const EXTENSION_V2_1_VERSION = 'question-retrieval-extension/1';
export type ExtensionScenarioGroup = 'file-purpose' | 'markdown-heading-section' | 'lexical-bm25';
export type ExtensionTrack = 'synthetic-extension' | 'real-repo-extension';

export interface ExtensionRetrievalCase extends Omit<QuestionRetrievalBenchmarkCaseV1, 'family'> {
  readonly extensionGroup: ExtensionScenarioGroup;
  readonly extensionTrack: ExtensionTrack;
}

export interface ExtensionRetrievalInventory {
  readonly extensionVersion: typeof EXTENSION_V2_1_VERSION;
  readonly inventoryId: string;
  readonly inventoryDigest: string;
  readonly embeddingProfileId: string;
  readonly embeddingDimension: number;
  readonly embeddingMaxTokens: number;
  readonly cases: readonly ExtensionRetrievalCase[];
}

export interface ExtensionGroupSummary {
  readonly group: ExtensionScenarioGroup;
  readonly totalCases: number;
  readonly hits: number;
  readonly goldCount: number;
  readonly macroRecallAt5: number;
}

export interface ExtensionCaseScore {
  readonly caseId: string;
  readonly extensionGroup: ExtensionScenarioGroup;
  readonly extensionTrack: ExtensionTrack;
  readonly language: QuestionRetrievalLanguage;
  readonly recallAt5: number;
  readonly hits: number;
  readonly goldCount: number;
  readonly topLane: string | null;
  readonly matchedRank: number | null;
  readonly goldMatches: readonly RetrievalGoldMatchDetail[];
}

export interface ExtensionEvaluationSummary {
  readonly inventoryId: string;
  readonly inventoryDigest: string;
  readonly embeddingProfile: RetrievalEmbeddingProfileSpec;
  readonly macroRecallAt5: number;
  readonly byGroup: readonly ExtensionGroupSummary[];
  readonly byTrack: Readonly<Record<ExtensionTrack, number>>;
  readonly caseScores: readonly ExtensionCaseScore[];
}

/** Creates the 18-case extension inventory across synthetic and SE373-Flight-Agent tracks. */
export function createRetrievalExtensionInventory(
  flightAgent: FlightAgentCorpusPair,
  embeddingProfile: { readonly id: string; readonly dimension: number; readonly maxTokens: number },
): ExtensionRetrievalInventory {
  const { synthetic, docRanges } = createRetrievalExtensionSyntheticCorpus();
  const realV1 = flightAgent.v1;
  const gold = (snap: RetrievalBenchmarkCorpusSnapshot, path: string, startLine: number, endLine: number) => {
    const file = snap.files.get(path);
    if (!file) throw new Error('Missing extension gold path: ' + path);
    return {
      revisionDigest: snap.revisionDigest,
      path,
      fileDigest: file.originalByteDigest,
      startLine,
      endLine,
      requiredForFamily: true,
    };
  };

  const rawCases: readonly Omit<ExtensionRetrievalCase, 'caseDigest'>[] = [
    {
      caseId: 'ext-syn-path-01',
      extensionGroup: 'file-purpose',
      extensionTrack: 'synthetic-extension',
      language: 'vi',
      sizeBand: 'small',
      required: true,
      query: 'File router.py này được sử dụng để làm gì?',
      repositoryId: synthetic.repositoryId,
      revisionDigest: synthetic.revisionDigest,
      manifestDigest: synthetic.manifestDigest,
      goldSpans: [gold(synthetic, 'src/gateway/router.py', 1, 4)],
    },
    {
      caseId: 'ext-syn-path-02',
      extensionGroup: 'file-purpose',
      extensionTrack: 'synthetic-extension',
      language: 'vi',
      sizeBand: 'small',
      required: true,
      query: 'Hàm create_session trong entrypoint.py trả về dữ liệu gì?',
      repositoryId: synthetic.repositoryId,
      revisionDigest: synthetic.revisionDigest,
      manifestDigest: synthetic.manifestDigest,
      goldSpans: [gold(synthetic, 'src/gateway/entrypoint.py', 3, 6)],
    },
    {
      caseId: 'ext-syn-path-03',
      extensionGroup: 'file-purpose',
      extensionTrack: 'synthetic-extension',
      language: 'en',
      sizeBand: 'small',
      required: true,
      query: 'What project version and pytest settings are declared inside pyproject.toml?',
      repositoryId: synthetic.repositoryId,
      revisionDigest: synthetic.revisionDigest,
      manifestDigest: synthetic.manifestDigest,
      goldSpans: [gold(synthetic, 'pyproject.toml', 1, 8)],
    },
    {
      caseId: 'ext-real-path-01',
      extensionGroup: 'file-purpose',
      extensionTrack: 'real-repo-extension',
      language: 'vi',
      sizeBand: 'small',
      required: true,
      query: 'File hybrid_agent.py này được sử dụng để làm gì?',
      repositoryId: realV1.repositoryId,
      revisionDigest: realV1.revisionDigest,
      manifestDigest: realV1.manifestDigest,
      goldSpans: [gold(realV1, 'flight_agent/hybrid_agent.py', 56, 75)],
    },
    {
      caseId: 'ext-real-path-02',
      extensionGroup: 'file-purpose',
      extensionTrack: 'real-repo-extension',
      language: 'vi',
      sizeBand: 'small',
      required: true,
      query: 'Hàm create_agent trong main.py làm gì?',
      repositoryId: realV1.repositoryId,
      revisionDigest: realV1.revisionDigest,
      manifestDigest: realV1.manifestDigest,
      goldSpans: [gold(realV1, 'main.py', 44, 67)],
    },
    {
      caseId: 'ext-real-path-03',
      extensionGroup: 'file-purpose',
      extensionTrack: 'real-repo-extension',
      language: 'en',
      sizeBand: 'small',
      required: true,
      query: 'How does flight_agent/config.py read runtime configuration variables?',
      repositoryId: realV1.repositoryId,
      revisionDigest: realV1.revisionDigest,
      manifestDigest: realV1.manifestDigest,
      goldSpans: [gold(realV1, 'flight_agent/config.py', 19, 42)],
    },
    {
      caseId: 'ext-syn-md-01',
      extensionGroup: 'markdown-heading-section',
      extensionTrack: 'synthetic-extension',
      language: 'en',
      sizeBand: 'small',
      required: true,
      query: 'How are half-open circuit breaker probes and error windows configured in Circuit Breaker Tuning?',
      repositoryId: synthetic.repositoryId,
      revisionDigest: synthetic.revisionDigest,
      manifestDigest: synthetic.manifestDigest,
      goldSpans: [gold(synthetic, 'docs/architecture_guide.md', docRanges.circuitBreaker[0], docRanges.circuitBreaker[1])],
    },
    {
      caseId: 'ext-syn-md-02',
      extensionGroup: 'markdown-heading-section',
      extensionTrack: 'synthetic-extension',
      language: 'vi',
      sizeBand: 'small',
      required: true,
      query: 'Mục TLS Certificate Rotation quy định việc làm mới OCSP stapling và tải lại bằng SIGHUP ra sao?',
      repositoryId: synthetic.repositoryId,
      revisionDigest: synthetic.revisionDigest,
      manifestDigest: synthetic.manifestDigest,
      goldSpans: [gold(synthetic, 'docs/architecture_guide.md', docRanges.tlsRotation[0], docRanges.tlsRotation[1])],
    },
    {
      caseId: 'ext-syn-md-03',
      extensionGroup: 'markdown-heading-section',
      extensionTrack: 'synthetic-extension',
      language: 'en',
      sizeBand: 'small',
      required: true,
      query: 'What happens during Graceful Drain Procedure and how many seconds is the drain grace window?',
      repositoryId: synthetic.repositoryId,
      revisionDigest: synthetic.revisionDigest,
      manifestDigest: synthetic.manifestDigest,
      goldSpans: [gold(synthetic, 'docs/architecture_guide.md', docRanges.gracefulDrain[0], docRanges.gracefulDrain[1])],
    },
    {
      caseId: 'ext-real-md-01',
      extensionGroup: 'markdown-heading-section',
      extensionTrack: 'real-repo-extension',
      language: 'vi',
      sizeBand: 'small',
      required: true,
      query: 'Mục KIẾN TRÚC HỆ THỐNG mô tả vai trò giữa Model, Harness và Tool như thế nào?',
      repositoryId: realV1.repositoryId,
      revisionDigest: realV1.revisionDigest,
      manifestDigest: realV1.manifestDigest,
      goldSpans: [gold(realV1, 'README.md', 29, 47)],
    },
    {
      caseId: 'ext-real-md-02',
      extensionGroup: 'markdown-heading-section',
      extensionTrack: 'real-repo-extension',
      language: 'en',
      sizeBand: 'small',
      required: true,
      query: 'Which environment variables are documented under CẤU HÌNH MÔI TRƯỜNG setup steps?',
      repositoryId: realV1.repositoryId,
      revisionDigest: realV1.revisionDigest,
      manifestDigest: realV1.manifestDigest,
      goldSpans: [gold(realV1, 'README.md', 143, 150)],
    },
    {
      caseId: 'ext-real-md-03',
      extensionGroup: 'markdown-heading-section',
      extensionTrack: 'real-repo-extension',
      language: 'vi',
      sizeBand: 'small',
      required: true,
      query: 'Bảng FAILURE MODES & SAFEGUARDS xử lý Infinite Loop và Tool Hallucination bằng cơ chế nào?',
      repositoryId: realV1.repositoryId,
      revisionDigest: realV1.revisionDigest,
      manifestDigest: realV1.manifestDigest,
      goldSpans: [gold(realV1, 'README.md', 183, 193)],
    },
    {
      caseId: 'ext-syn-bm25-01',
      extensionGroup: 'lexical-bm25',
      extensionTrack: 'synthetic-extension',
      language: 'en',
      sizeBand: 'small',
      required: true,
      query: 'Where is 409 LeaseConflict raised with the fencing epoch check?',
      repositoryId: synthetic.repositoryId,
      revisionDigest: synthetic.revisionDigest,
      manifestDigest: synthetic.manifestDigest,
      goldSpans: [gold(synthetic, 'src/gateway/lease.py', 6, 11)],
    },
    {
      caseId: 'ext-syn-bm25-02',
      extensionGroup: 'lexical-bm25',
      extensionTrack: 'synthetic-extension',
      language: 'vi',
      sizeBand: 'small',
      required: true,
      query: 'Trạng thái 429 Too Many Requests và trần chờ 16000 mili giây được tính ở đâu?',
      repositoryId: synthetic.repositoryId,
      revisionDigest: synthetic.revisionDigest,
      manifestDigest: synthetic.manifestDigest,
      goldSpans: [gold(synthetic, 'src/gateway/backoff.py', 5, 10)],
    },
    {
      caseId: 'ext-syn-bm25-03',
      extensionGroup: 'lexical-bm25',
      extensionTrack: 'synthetic-extension',
      language: 'en',
      sizeBand: 'small',
      required: true,
      query: 'Which configuration adds strict markers addopts for test collection?',
      repositoryId: synthetic.repositoryId,
      revisionDigest: synthetic.revisionDigest,
      manifestDigest: synthetic.manifestDigest,
      goldSpans: [gold(synthetic, 'pyproject.toml', 1, 8)],
    },
    {
      caseId: 'ext-real-bm25-01',
      extensionGroup: 'lexical-bm25',
      extensionTrack: 'real-repo-extension',
      language: 'en',
      sizeBand: 'small',
      required: true,
      query: 'Which evaluation scenario tests flight price recovery from VJ604 to VN122?',
      repositoryId: realV1.repositoryId,
      revisionDigest: realV1.revisionDigest,
      manifestDigest: realV1.manifestDigest,
      goldSpans: [gold(realV1, 'evaluation/scenarios.py', 35, 76)],
    },
    {
      caseId: 'ext-real-bm25-02',
      extensionGroup: 'lexical-bm25',
      extensionTrack: 'real-repo-extension',
      language: 'en',
      sizeBand: 'small',
      required: true,
      query: 'What structured error dictionary keys describe an invalid structured tool result?',
      repositoryId: realV1.repositoryId,
      revisionDigest: realV1.revisionDigest,
      manifestDigest: realV1.manifestDigest,
      goldSpans: [gold(realV1, 'flight_agent/failure_modes.py', 49, 70)],
    },
    {
      caseId: 'ext-real-bm25-03',
      extensionGroup: 'lexical-bm25',
      extensionTrack: 'real-repo-extension',
      language: 'vi',
      sizeBand: 'small',
      required: true,
      query: 'Chuyến bay demo SGN đến DAD ngày 2026-10-07 với giá tối đa 2000000 khởi tạo ở đâu?',
      repositoryId: realV1.repositoryId,
      revisionDigest: realV1.revisionDigest,
      manifestDigest: realV1.manifestDigest,
      goldSpans: [gold(realV1, 'main.py', 24, 41)],
    },
  ];

  const cases: readonly ExtensionRetrievalCase[] = rawCases.map(item =>
    freezeQuestionEvaluation({
      ...item,
      caseDigest: projectRetrievalBenchmarkPublicCase({ ...item, family: 'exact-function-location' }, EXTENSION_V2_1_INVENTORY_ID).caseDigest,
    }),
  );
  const body: Omit<ExtensionRetrievalInventory, 'inventoryDigest'> = {
    extensionVersion: EXTENSION_V2_1_VERSION,
    inventoryId: EXTENSION_V2_1_INVENTORY_ID,
    embeddingProfileId: embeddingProfile.id,
    embeddingDimension: embeddingProfile.dimension,
    embeddingMaxTokens: embeddingProfile.maxTokens,
    cases,
  };
  return freezeQuestionEvaluation({ ...body, inventoryDigest: questionEvaluationDigest(body) });
}

/** Scores an 18-case Extension V2.1 run against frozen pre-read top-5 rankings and corpus spans. */
export function evaluateRetrievalExtensionSuite(input: {
  readonly inventory: ExtensionRetrievalInventory;
  readonly profile: QuestionEvaluationProfileV1;
  readonly embeddingProfile: RetrievalEmbeddingProfileSpec;
  readonly reports: readonly QuestionEvaluationReportV1[];
  readonly corpusByRevision: ReadonlyMap<string, RetrievalCorpusRevision>;
  readonly repetition?: number;
  readonly countTokens?: RetrievalPassageTokenCounter;
}): ExtensionEvaluationSummary {
  const checkedProfile = validateQuestionEvaluationProfile(input.profile);
  requireCheck(checkedProfile.ok);
  const checkedEmbedding = validateEmbeddingSpec(input.embeddingProfile);
  requireCheck(
    checkedEmbedding.id === input.inventory.embeddingProfileId &&
      checkedEmbedding.dimension === input.inventory.embeddingDimension &&
      checkedEmbedding.maxTokens === input.inventory.embeddingMaxTokens &&
      checkedEmbedding.dimension <= checkedProfile.value.profile.retrieval.maxVectorDimensions,
  );
  if (input.repetition !== undefined) {
    requireCheck(Number.isSafeInteger(input.repetition) && input.repetition >= 1);
  }
  const validIds = new Set(input.inventory.cases.map(item => item.caseId));
  const byCaseId = new Map<string, QuestionEvaluationReportV1>();
  for (const raw of input.reports) {
    const checkedReport = validateQuestionEvaluationReport(raw);
    requireCheck(checkedReport.ok);
    if (input.repetition !== undefined && checkedReport.value.repetition !== input.repetition) continue;
    requireCheck(validIds.has(checkedReport.value.caseId) && !byCaseId.has(checkedReport.value.caseId));
    byCaseId.set(checkedReport.value.caseId, checkedReport.value);
  }
  const caseScores: ExtensionCaseScore[] = input.inventory.cases.map(caseDef => {
    const report = byCaseId.get(caseDef.caseId);
    requireCheck(report && report.status !== 'not-run');
    requireCheck(
      report.caseId === caseDef.caseId &&
        report.caseDigest === caseDef.caseDigest &&
        report.repositoryId === caseDef.repositoryId &&
        report.repositoryDigest === caseDef.revisionDigest &&
        report.sizeBand === caseDef.sizeBand &&
        report.required === caseDef.required &&
        report.profileId === checkedProfile.value.profileId &&
        report.profileDigest === checkedProfile.value.profileDigest,
    );
    const observation = report.observations.find(obs => obs.turnIndex === 0);
    requireCheck(
      observation &&
        observation.identity.binding.repositoryId === caseDef.repositoryId &&
        observation.identity.binding.revisionDigest === caseDef.revisionDigest &&
        observation.identity.configDigest === report.bindings.configDigest,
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
    const corpus = input.corpusByRevision.get(caseDef.revisionDigest);
    requireCheck(corpus);
    const err = verifyRankedChunks(retrieval.ranked, { ...caseDef, family: 'exact-function-location' }, checkedProfile.value, checkedEmbedding, corpus, input.countTokens);
    requireCheck(err === undefined);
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
    return freezeQuestionEvaluation({
      caseId: caseDef.caseId,
      extensionGroup: caseDef.extensionGroup,
      extensionTrack: caseDef.extensionTrack,
      language: caseDef.language,
      recallAt5: hits / caseDef.goldSpans.length,
      hits,
      goldCount: caseDef.goldSpans.length,
      topLane: retrieval.ranked[0]?.lane ?? null,
      matchedRank: goldMatches.find(m => m.matchedRank !== null)?.matchedRank ?? null,
      goldMatches,
    });
  });

  const groups: readonly ExtensionScenarioGroup[] = ['file-purpose', 'markdown-heading-section', 'lexical-bm25'];
  const byGroup = groups.map(group => {
    const subset = caseScores.filter(s => s.extensionGroup === group);
    return {
      group,
      totalCases: subset.length,
      hits: subset.reduce((sum, s) => sum + s.hits, 0),
      goldCount: subset.reduce((sum, s) => sum + s.goldCount, 0),
      macroRecallAt5: subset.reduce((sum, s) => sum + s.recallAt5, 0) / subset.length,
    };
  });
  const avg = (subset: readonly ExtensionCaseScore[]) => subset.reduce((sum, s) => sum + s.recallAt5, 0) / subset.length;
  requireCheck(RECALL_THRESHOLD === 0.8);
  return freezeQuestionEvaluation({
    inventoryId: input.inventory.inventoryId,
    inventoryDigest: input.inventory.inventoryDigest,
    embeddingProfile: input.embeddingProfile,
    macroRecallAt5: avg(caseScores),
    byGroup,
    byTrack: {
      'synthetic-extension': avg(caseScores.filter(s => s.extensionTrack === 'synthetic-extension')),
      'real-repo-extension': avg(caseScores.filter(s => s.extensionTrack === 'real-repo-extension')),
    },
    caseScores,
  });
}
