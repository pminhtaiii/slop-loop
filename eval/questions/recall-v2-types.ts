/** Public types for UC-02 retrieval Recall@5 Benchmark V2 (per-band gate & real-repo diagnostic). */
import type { QUESTION_RETRIEVAL_BENCHMARK_V2_VERSION, QuestionEvaluationSizeBand, QuestionRetrievalCorpusTrack, QuestionRetrievalQueryStyle, QuestionRetrievalSourcePinV2 } from './types.ts';
import type {
  QuestionRetrievalTurnScore,
  RetrievalCorpusRevision,
  RetrievalEmbeddingProfileSpec,
  RetrievalFamilyGateSummary,
  RetrievalLanguageCoverage,
  RetrievalPassageTokenCounter,
  RetrievalScenarioCoverage,
} from './recall-types.ts';

export interface EvaluateRetrievalBenchmarkV2Input {
  readonly inventory: unknown;
  readonly profile: unknown;
  readonly embeddingProfile: unknown;
  readonly reports: readonly unknown[];
  readonly repetitions?: readonly number[] | undefined;
  readonly corpusByRevision?: ReadonlyMap<string, RetrievalCorpusRevision> | undefined;
  readonly refreshByCaseId?: ReadonlyMap<string, unknown> | undefined;
  readonly countTokens?: RetrievalPassageTokenCounter | undefined;
}

export interface RetrievalQueryStyleCoverage {
  readonly queryStyle: QuestionRetrievalQueryStyle;
  readonly totalCases: number;
  readonly positiveCases: number;
  readonly requiredPositiveCases: number;
  readonly macroRecallAt5: number | null;
}

export interface RetrievalBandEvaluationV2 {
  readonly sizeBand: QuestionEvaluationSizeBand;
  readonly positiveCount: number;
  readonly totalHits: number;
  readonly totalGold: number;
  readonly macroRecallAt5: number | null;
  readonly threshold: 0.8;
  readonly thresholdMet: boolean;
  readonly allFamiliesPassed: boolean;
  readonly missingOrFailedRequired: readonly string[];
  readonly accepted: boolean;
  readonly familyGates: readonly RetrievalFamilyGateSummary[];
  readonly scenarioCoverage: readonly RetrievalScenarioCoverage[];
  readonly languageCoverage: readonly RetrievalLanguageCoverage[];
  readonly queryStyleCoverage: readonly RetrievalQueryStyleCoverage[];
}

export interface RetrievalRepetitionEvaluationV2 {
  readonly repetition: number;
  readonly positiveCount: number;
  readonly totalHits: number;
  readonly totalGold: number;
  readonly macroRecallAt5: number | null;
  readonly threshold: 0.8;
  readonly allBandsPassed: boolean;
  readonly missingOrFailedRequired: readonly string[];
  readonly accepted: boolean;
  readonly bands: readonly RetrievalBandEvaluationV2[];
  readonly familyGates: readonly RetrievalFamilyGateSummary[];
  readonly scenarioCoverage: readonly RetrievalScenarioCoverage[];
  readonly languageCoverage: readonly RetrievalLanguageCoverage[];
  readonly queryStyleCoverage: readonly RetrievalQueryStyleCoverage[];
  readonly caseScores: readonly QuestionRetrievalTurnScore[];
}

export interface RetrievalBenchmarkEvaluationV2 {
  readonly benchmarkVersion: typeof QUESTION_RETRIEVAL_BENCHMARK_V2_VERSION;
  readonly inventoryId: string;
  readonly inventoryDigest: string;
  readonly corpusTrack: QuestionRetrievalCorpusTrack;
  readonly diagnosticOnly: boolean;
  readonly sourcePin?: QuestionRetrievalSourcePinV2;
  readonly profileId: string;
  readonly profileDigest: string;
  readonly embeddingProfile: RetrievalEmbeddingProfileSpec;
  readonly threshold: 0.8;
  readonly completeRepetitions: boolean;
  readonly corpusVerified: boolean;
  readonly repetitions: readonly RetrievalRepetitionEvaluationV2[];
  readonly accepted: boolean;
}
