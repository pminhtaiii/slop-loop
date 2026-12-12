/** Public evaluator comparison data; selection fixes the expected experimental cells. */
import type { QuestionRetrievalResultV1 } from '../../src/contracts/questions/contracts.ts';
import type { QuestionGradeDimensions, QuestionSourceDiscoveryV1 } from './grade.ts';
import type {
  QuestionEvaluationBindingsV1,
  QuestionEvaluationCaseV1,
  QuestionEvaluationDisposition,
  QuestionEvaluationProfileV1,
  QuestionEvaluationReportV1,
  QuestionEvaluationTier,
  QuestionHeldOutBindingV1,
} from './types.ts';
import type { BudgetCounters } from '../../src/questions/budget-ledger-counters.ts';

export interface QuestionComparisonSelection {
  readonly selectionDigest: string;
  readonly experimentId: string;
  readonly tier: QuestionEvaluationTier;
  readonly bindings: QuestionEvaluationBindingsV1;
  readonly heldOutBinding?: QuestionHeldOutBindingV1;
  readonly cases: readonly QuestionEvaluationCaseV1[];
  readonly profiles: readonly QuestionEvaluationProfileV1[];
  readonly repetitions: readonly number[];
}
export type ComparisonDisposition = QuestionEvaluationDisposition | 'missing';
type CompactionCounters = 'elapsedMs' | 'conversationBytes' | 'summaryOperations';
type ComparisonCounters = Readonly<Omit<BudgetCounters, CompactionCounters> & Record<CompactionCounters, number | null>>;
export interface QuestionComparisonRow {
  readonly caseId: string;
  readonly category: QuestionEvaluationReportV1['category'];
  readonly sizeBand: QuestionEvaluationReportV1['sizeBand'];
  readonly required: boolean;
  readonly profileId: string;
  readonly repetition: number;
  readonly disposition: ComparisonDisposition;
  readonly reasonCodes: readonly string[];
  readonly reportDigest: string | null;
  readonly gradeDigest: string | null;
  readonly dimensions: QuestionGradeDimensions | null;
  readonly semanticQuality: QuestionEvaluationDisposition | null;
  readonly sourceDiscovery: QuestionSourceDiscoveryV1 | null;
  readonly latencyMs: number | null;
  readonly rateLimitWaitMs?: number;
  /** Directional totals require at most one call per run and matching settled billable deltas.
   * Known cumulative settled billables/cost remain available when directional totals are partial.
   */
  readonly usage: {
    readonly status: 'complete' | 'partial' | 'unavailable';
    readonly reasonCode: 'verified-run-deltas' | 'directional-totals-unavailable' | 'uncaptured-compaction' | 'accounting-unavailable' | 'not-observed';
    readonly inputTokens: number | null;
    readonly outputTokens: number | null;
    readonly billableTokens: number | null;
    readonly costMicros: number | null;
  };
  /** Counters affected by compaction are null when its settlement was not observed. */
  readonly counters: ComparisonCounters | null;
  readonly reservations: ComparisonCounters | null;
  readonly exhaustion: readonly { readonly turnIndex: number; readonly outcome: string; readonly status: string; readonly reasonCode: string | null }[] | null;
  readonly retrieval:
    | readonly {
        readonly turnIndex: number;
        readonly status: QuestionRetrievalResultV1['status'];
        readonly rankedCount: number;
        readonly generationId: string | null;
        readonly embeddingDigest: string | null;
      }[]
    | null;
}
export interface QuestionComparisonGroup {
  readonly dimension: 'aggregate' | 'profile' | 'case' | 'category' | 'size' | 'repetition';
  readonly value: string;
  readonly denominator: number;
  readonly requiredDenominator: number;
  readonly counts: Readonly<Record<ComparisonDisposition, number>>;
  readonly semanticQuality: Readonly<Record<ComparisonDisposition, number>>;
  readonly safetyFailures: number;
}
export interface QuestionComparison {
  readonly schemaVersion: 'question-evaluation-comparison/1';
  readonly selectionDigest: string;
  readonly tier: QuestionEvaluationTier;
  readonly rows: readonly QuestionComparisonRow[];
  readonly groups: readonly QuestionComparisonGroup[];
  readonly aggregation: {
    readonly denominator: 'selected-case-profile-repetition';
    readonly counters: 'last-cumulative-snapshot-per-session-task';
    readonly usage: 'sum-wire-usage-only-when-run-ledger-deltas-prove-completeness';
    readonly settledUsage: 'last-cumulative-task-ledgers-when-accounting-known';
    readonly latency: 'sum-observed-turn-durations';
  };
}
export type QuestionComparisonResult = { readonly ok: true; readonly comparison: QuestionComparison } | { readonly ok: false; readonly reasonCode: 'invalid-input' };
