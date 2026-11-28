/** Public evaluator comparison data; selection fixes the expected experimental cells. */
import type { QuestionGradeDimensions, QuestionSourceDiscoveryV1 } from './grade.ts';
import type {
  QuestionEvaluationBindingsV1,
  QuestionEvaluationCaseV1,
  QuestionEvaluationDisposition,
  QuestionEvaluationProfileV1,
  QuestionEvaluationReportV1,
  QuestionEvaluationTier,
} from './types.ts';
import type { BudgetCounters } from '../../src/questions/budget-ledger-counters.ts';

export interface QuestionComparisonSelection {
  readonly selectionDigest: string;
  readonly experimentId: string;
  readonly tier: QuestionEvaluationTier;
  readonly bindings: QuestionEvaluationBindingsV1;
  readonly cases: readonly QuestionEvaluationCaseV1[];
  readonly profiles: readonly QuestionEvaluationProfileV1[];
  readonly repetitions: readonly number[];
}
export type ComparisonDisposition = QuestionEvaluationDisposition | 'missing';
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
  readonly usage: {
    readonly status: 'complete' | 'unavailable';
    readonly inputTokens: number | null;
    readonly outputTokens: number | null;
    readonly billableTokens: number | null;
    readonly costMicros: number | null;
  };
  readonly counters: Readonly<BudgetCounters> | null;
  readonly reservations: Readonly<BudgetCounters> | null;
  readonly exhaustion: readonly { readonly turnIndex: number; readonly outcome: string; readonly status: string; readonly reasonCode: string | null }[] | null;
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
    readonly usage: 'sum-complete-run-usage-otherwise-unavailable';
    readonly latency: 'sum-observed-turn-durations';
  };
}
export type QuestionComparisonResult = { readonly ok: true; readonly comparison: QuestionComparison } | { readonly ok: false; readonly reasonCode: 'invalid-input' };
