/** Public types for UC-02 retrieval Recall@5 scoring and scenario-family evaluation. */
import type { QuestionRetrievalLanguage, QuestionRetrievalScenarioFamily, QUESTION_RETRIEVAL_BENCHMARK_VERSION } from './types.ts';

export interface RetrievalCorpusFile {
  readonly originalByteDigest: string;
  readonly content: string;
}

export interface RetrievalCorpusRevision {
  readonly manifestDigest: string;
  readonly files: ReadonlyMap<string, RetrievalCorpusFile>;
}

export interface RetrievalEmbeddingProfileSpec {
  readonly id: string;
  readonly digest: string;
  readonly dimension: number;
  readonly maxTokens: number;
}

export type RetrievalPassageTokenCounter = (input: { readonly kind: 'passage'; readonly text: string }) => number;

export interface ScoreRetrievalTurnInput {
  readonly caseDefinition: unknown;
  readonly profile: unknown;
  readonly report: unknown;
  readonly embeddingProfile: unknown;
  readonly inventoryId?: string | undefined;
  readonly turnIndex?: number | undefined;
  readonly corpus?: RetrievalCorpusRevision | undefined;
  readonly refreshEvidence?: unknown;
  readonly countTokens?: RetrievalPassageTokenCounter | undefined;
}

export interface RetrievalGoldMatchDetail {
  readonly goldIndex: number;
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly requiredForFamily: boolean;
  readonly matched: boolean;
  readonly matchedChunkId: string | null;
  readonly matchedRank: number | null;
}

export interface QuestionRetrievalTurnScore {
  readonly ok: true;
  readonly caseId: string;
  readonly family: QuestionRetrievalScenarioFamily;
  readonly language: QuestionRetrievalLanguage;
  readonly required: boolean;
  readonly status: 'passed' | 'failed' | 'unavailable' | 'not-run' | 'invalid';
  readonly accepted: boolean;
  readonly reasonCode: string;
  readonly includedInRecall: boolean;
  readonly hits: number;
  readonly goldCount: number;
  readonly recallAt5: number | null;
  readonly requiredGoldCovered: boolean;
  readonly goldMatches: readonly RetrievalGoldMatchDetail[];
  readonly rankedCount: number;
  readonly generationId: string | null;
}

export interface EvaluateRetrievalBenchmarkInput {
  readonly inventory: unknown;
  readonly profile: unknown;
  readonly embeddingProfile: unknown;
  readonly reports: readonly unknown[];
  readonly repetitions?: readonly number[] | undefined;
  readonly corpusByRevision?: ReadonlyMap<string, RetrievalCorpusRevision> | undefined;
  readonly refreshByCaseId?: ReadonlyMap<string, unknown> | undefined;
  readonly countTokens?: RetrievalPassageTokenCounter | undefined;
}

export interface RetrievalFamilyGateSummary {
  readonly family: QuestionRetrievalScenarioFamily;
  readonly requiredCount: number;
  readonly passedCount: number;
  readonly passed: boolean;
  readonly failingCaseIds: readonly string[];
}

export interface RetrievalLanguageCoverage {
  readonly language: QuestionRetrievalLanguage;
  readonly totalCases: number;
  readonly positiveCases: number;
  readonly absenceCases: number;
  readonly macroRecallAt5: number | null;
}

export interface RetrievalScenarioCoverage {
  readonly family: QuestionRetrievalScenarioFamily;
  readonly totalCases: number;
  readonly positiveCases: number;
  readonly requiredCases: number;
  readonly macroRecallAt5: number | null;
}

export interface RetrievalRepetitionEvaluation {
  readonly repetition: number;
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
  readonly caseScores: readonly QuestionRetrievalTurnScore[];
}

export interface RetrievalBenchmarkEvaluation {
  readonly benchmarkVersion: typeof QUESTION_RETRIEVAL_BENCHMARK_VERSION;
  readonly inventoryId: string;
  readonly inventoryDigest: string;
  readonly profileId: string;
  readonly profileDigest: string;
  readonly embeddingProfile: RetrievalEmbeddingProfileSpec;
  readonly threshold: 0.8;
  readonly completeRepetitions: boolean;
  readonly corpusVerified: boolean;
  readonly repetitions: readonly RetrievalRepetitionEvaluation[];
  readonly accepted: boolean;
}
