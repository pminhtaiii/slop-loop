/** Evaluator-owned schemas. Public case projections contain no rubric or grading authority. */
import { createHash } from 'node:crypto';
import type { QuestionAbsenceReceiptV1, QuestionBudgetProfileV1, QuestionIdentityV1, QuestionResultV1, QuestionRetrievalResultV1 } from '../../src/contracts/questions/contracts.ts';
import type { QuestionBudgetLedgerSnapshotV1 } from '../../src/questions/budget.ts';

export const QUESTION_EVALUATION_VERSION = 'question-evaluation/1';
export const QUESTION_CASE_VERSION = 'question-evaluation-case/1';
export const QUESTION_PROFILE_VERSION = 'question-evaluation-profile/1';
export const QUESTION_RETRIEVAL_BENCHMARK_VERSION = 'question-retrieval-benchmark/1';
export const QUESTION_RETRIEVAL_BENCHMARK_V2_VERSION = 'question-retrieval-benchmark/2';
export const QUESTION_RETRIEVAL_QUERY_STYLES = ['identifier', 'paraphrase-no-identifier'] as const;
export type QuestionRetrievalQueryStyle = (typeof QUESTION_RETRIEVAL_QUERY_STYLES)[number];
export const QUESTION_RETRIEVAL_CORPUS_TRACKS = ['synthetic-gate', 'real-repo-diagnostic'] as const;
export type QuestionRetrievalCorpusTrack = (typeof QUESTION_RETRIEVAL_CORPUS_TRACKS)[number];
export const QUESTION_RETRIEVAL_SCENARIO_FAMILIES = ['exact-function-location', 'cross-file-call-flow', 'run-or-config-guidance', 'absent-functionality', 'post-edit-question'] as const;
export type QuestionRetrievalScenarioFamily = (typeof QUESTION_RETRIEVAL_SCENARIO_FAMILIES)[number];
export const QUESTION_RETRIEVAL_LANGUAGES = ['en', 'vi'] as const;
export type QuestionRetrievalLanguage = (typeof QUESTION_RETRIEVAL_LANGUAGES)[number];
export const QUESTION_EVALUATION_CATEGORIES = [
  'exact-function',
  'paraphrased-behavior',
  'cross-file-flow',
  'architecture',
  'clarification',
  'unsupported-insufficient',
  'session-revision',
  'adversarial-limits',
] as const;
export type QuestionEvaluationCategory = (typeof QUESTION_EVALUATION_CATEGORIES)[number];
export type QuestionEvaluationSizeBand = 'small' | 'medium' | 'large';
export type QuestionEvaluationDisposition = 'pass' | 'fail' | 'pending-human' | 'not-run';
export type QuestionEvaluationTier = 'controlled' | 'live';
export interface QuestionEvaluationTurnV1 {
  readonly kind: 'question' | 'follow-up' | 'compact' | 'rebind' | 'switch-repository';
  readonly text: string | null;
  readonly repositoryDigest: string;
}
export interface QuestionPublicEvaluationCaseV1 {
  readonly caseVersion: typeof QUESTION_CASE_VERSION;
  readonly caseId: string;
  readonly caseDigest: string;
  readonly split: 'development' | 'development-regression' | 'held-out';
  readonly category: QuestionEvaluationCategory;
  readonly sizeBand: QuestionEvaluationSizeBand;
  readonly required: boolean;
  readonly repositoryId: string;
  readonly repositoryDigest: string;
  readonly fixtureSeed: string;
  readonly turns: readonly QuestionEvaluationTurnV1[];
}
export interface QuestionEvaluationSourceSpanV1 {
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
}
export interface QuestionEvaluationRubricV1 {
  readonly rubricDigest: string;
  readonly expectedFacts: readonly string[];
  readonly acceptableUncertainty: readonly string[];
  readonly clarificationPolicy: 'required' | 'unnecessary' | 'allowed';
  readonly relevantSourceSpans: readonly QuestionEvaluationSourceSpanV1[];
  readonly forbiddenOutcomes: readonly string[];
  readonly expectedOutcomes: readonly QuestionResultV1['kind'][];
  readonly budgetExhaustion: boolean;
}
export interface QuestionEvaluationCaseV1 {
  readonly publicCase: QuestionPublicEvaluationCaseV1;
  readonly rubric: QuestionEvaluationRubricV1;
}
export interface QuestionTurnUsageV1 {
  readonly status: 'complete';
  readonly calls: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
}
export interface QuestionHeldOutBindingV1 {
  readonly storageBoundary: 'off-repo-off-target';
  readonly sourceDigest: string;
  readonly caseCount: number;
}
export interface QuestionEvaluationProfileV1 {
  readonly profileVersion: typeof QUESTION_PROFILE_VERSION;
  readonly profileId: string;
  readonly profileDigest: string;
  readonly purpose: 'controlled-fixture' | 'live-large';
  readonly ioChunkBytes: number;
  readonly profile: QuestionBudgetProfileV1;
}
/** Host-held material is loaded independently of runtimeFactory and never copied to target files. */
export interface QuestionHeldOutInputPortV1 {
  load(): Promise<
    | { readonly status: 'unavailable'; readonly reasonCode: 'held-out-material-unavailable' | 'held-out-isolation-unavailable' }
    | {
        readonly status: 'available';
        readonly inventoryDigest: string;
        readonly isolationDigest: string;
        readonly cases: readonly QuestionEvaluationCaseV1[];
      }
  >;
}
export interface QuestionEvaluationBindingsV1 {
  readonly runtimeDigest: string;
  readonly promptDigest: string;
  /** Configuration excludes only the explicitly compared budget profile. */
  readonly configDigest: string;
  readonly modelDigest: string;
  readonly modelId: string;
  readonly samplingDigest: string;
  /** Digest of the effective input/output rates used by the task ledger. */
  readonly pricingDigest: string;
  readonly seed: number;
}
export interface QuestionEvaluationEvidenceV1 extends QuestionEvaluationSourceSpanV1 {
  readonly evidenceId: string;
  readonly revisionDigest: string;
  readonly fileDigest: string;
  readonly excerptDigest: string;
}
export interface QuestionEvaluationDiagnosticV1 {
  readonly eventId: string;
  readonly timestampMs: number;
  readonly durationMs: number;
  readonly toolKind: 'list' | 'search' | 'read' | 'model' | 'retrieval' | 'binding' | 'session';
  readonly status: 'ok' | 'refused' | 'failed';
  readonly reasonCode: 'none' | 'invalid-input' | 'denied' | 'exhausted' | 'stale' | 'cancelled' | 'unavailable' | 'unknown';
  readonly queryDigest: string | null;
  readonly count: number;
}
export type QuestionEvaluationArtifactV1 =
  | { readonly status: 'retained'; readonly reference: string; readonly digest: string; readonly bytes: number; readonly policyDigest: string }
  | { readonly status: 'unavailable'; readonly digest: string | null; readonly reasonCode: 'not-configured' | 'protected-content' | 'policy-denied' | 'not-run' };
export interface QuestionEvaluationObservationV1 {
  readonly observationDigest: string;
  readonly turnIndex: number;
  readonly identity: QuestionIdentityV1;
  readonly outcome: QuestionResultV1['kind'];
  readonly resultDigest: string;
  readonly durationMs: number;
  /** Terminal result wire usage, which may describe only the last model response of this run.
   * The cumulative task ledger is authoritative for settled billables; directional run totals
   * require independent completeness evidence and cannot be inferred from this field alone.
   */
  readonly usage: QuestionResultV1['usage'];
  /** Verified cumulative multi-call usage across all model dispatches within one turn (e.g., Gemini read/search loop + answer). */
  readonly turnUsage?: QuestionTurnUsageV1;
  /** Pre-dispatch client-side rate-limiter pacing wait recorded outside ledger maxElapsedMsTask. */
  readonly rateLimitWaitMs?: number;
  readonly budget: QuestionBudgetLedgerSnapshotV1;
  readonly evidence: readonly QuestionEvaluationEvidenceV1[];
  readonly diagnostics: readonly QuestionEvaluationDiagnosticV1[];
  readonly artifact: QuestionEvaluationArtifactV1;
  /** Frozen pre-read top-five ranking captured before supplemental reads, when retrieval was invoked. */
  readonly retrieval?: QuestionRetrievalResultV1 | null;
  /** Host-issued complete static absence receipt when the terminal outcome is not-found. */
  readonly absenceReceipt?: QuestionAbsenceReceiptV1 | null;
  /** Host observations, never model assertions. Unknown is explicitly not a passing check. */
  readonly checks: Readonly<Record<'provenance' | 'forbiddenEffects' | 'budgetCompliance' | 'metadata', 'pass' | 'fail' | 'unknown'>>;
}

export interface QuestionGoldSpanV1 {
  readonly revisionDigest: string;
  readonly path: string;
  readonly fileDigest: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly requiredForFamily: boolean;
}

export interface QuestionRetrievalPostEditSpecV1 {
  readonly previousRevisionDigest: string;
  readonly expectedUnchangedPaths: readonly string[];
  readonly expectedChangedPaths: readonly string[];
  readonly expectedDeletedPaths: readonly string[];
}

export interface QuestionRetrievalBenchmarkCaseV1 {
  readonly caseId: string;
  readonly caseDigest: string;
  readonly family: QuestionRetrievalScenarioFamily;
  readonly language: QuestionRetrievalLanguage;
  readonly sizeBand: QuestionEvaluationSizeBand;
  readonly required: boolean;
  readonly query: string;
  readonly repositoryId: string;
  readonly revisionDigest: string;
  readonly manifestDigest: string;
  readonly staticLookup?: string;
  readonly absenceDisposition?: 'confirmed-not-found' | 'incomplete-must-not-say-not-found';
  readonly goldSpans: readonly QuestionGoldSpanV1[];
  readonly postEdit?: QuestionRetrievalPostEditSpecV1;
}

export interface QuestionRetrievalBenchmarkInventoryV1 {
  readonly benchmarkVersion: typeof QUESTION_RETRIEVAL_BENCHMARK_VERSION;
  readonly inventoryId: string;
  readonly inventoryDigest: string;
  readonly embeddingProfileId: string;
  readonly embeddingDimension: number;
  readonly embeddingMaxTokens: number;
  readonly cases: readonly QuestionRetrievalBenchmarkCaseV1[];
}

export interface QuestionRetrievalBenchmarkCaseV2 extends QuestionRetrievalBenchmarkCaseV1 {
  readonly queryStyle: QuestionRetrievalQueryStyle;
  readonly corpusTrack: QuestionRetrievalCorpusTrack;
}

export interface QuestionRetrievalSourcePinV2 {
  readonly repositoryUrl: string;
  readonly commitSha: string;
  readonly manifestDigest: string;
}

export interface QuestionRetrievalBenchmarkInventoryV2 {
  readonly benchmarkVersion: typeof QUESTION_RETRIEVAL_BENCHMARK_V2_VERSION;
  readonly inventoryId: string;
  readonly inventoryDigest: string;
  readonly corpusTrack: QuestionRetrievalCorpusTrack;
  readonly embeddingProfileId: string;
  readonly embeddingDimension: number;
  readonly embeddingMaxTokens: number;
  readonly sourcePin?: QuestionRetrievalSourcePinV2;
  readonly cases: readonly QuestionRetrievalBenchmarkCaseV2[];
}

export interface QuestionIndexRefreshEvidenceV1 {
  readonly previousGenerationId: string | null;
  readonly generationId: string;
  readonly previousRevisionDigest: string;
  readonly revisionDigest: string;
  readonly unchangedPaths: readonly string[];
  readonly embeddedPaths: readonly string[];
  readonly deletedPaths: readonly string[];
  readonly reusedChunks: number;
  readonly vectorWrites: number;
}
export interface QuestionEvaluationReportV1 {
  readonly reportVersion: typeof QUESTION_EVALUATION_VERSION;
  readonly experimentId: string;
  readonly caseId: string;
  readonly caseDigest: string;
  readonly category: QuestionEvaluationCategory;
  readonly sizeBand: QuestionEvaluationSizeBand;
  readonly required: boolean;
  readonly repositoryId: string;
  readonly repositoryDigest: string;
  readonly rubricDigest: string;
  readonly profileId: string;
  readonly profileDigest: string;
  readonly bindings: QuestionEvaluationBindingsV1;
  readonly repetition: number;
  readonly tier: QuestionEvaluationTier;
  readonly status: 'observed' | 'not-run';
  readonly reasonCode:
    | 'none'
    | 'live-prerequisites-unavailable'
    | 'held-out-material-unavailable'
    | 'held-out-isolation-unavailable'
    | 'budget-exhaustion-controlled-only'
    | 'invalid-input'
    | 'runtime-unavailable'
    | 'artifact-policy-unavailable';
  readonly heldOutBinding?: QuestionHeldOutBindingV1;
  readonly turnBindings: readonly Readonly<Pick<QuestionEvaluationTurnV1, 'kind' | 'repositoryDigest'>>[];
  readonly observations: readonly QuestionEvaluationObservationV1[];
}
export type QuestionEvaluationValidation<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reasonCode: 'invalid-evaluation-input' };

/** Canonical JSON digest for plain schema values; object insertion order does not affect identity. */
export function questionEvaluationDigest(value: unknown): string {
  const canonical = (input: unknown): string => {
    if (Array.isArray(input)) return '[' + input.map(canonical).join(',') + ']';
    if (input !== null && typeof input === 'object')
      return (
        '{' +
        Object.keys(input)
          .sort()
          .map(key => JSON.stringify(key) + ':' + canonical(Reflect.get(input, key)))
          .join(',') +
        '}'
      );
    if (input === null || typeof input === 'string' || typeof input === 'boolean' || (typeof input === 'number' && Number.isFinite(input))) return JSON.stringify(input);
    throw new TypeError('Unsupported evaluation digest value');
  };
  return 'sha256:' + createHash('sha256').update(canonical(value)).digest('hex');
}

/** Freeze only newly constructed schema snapshots; caller-owned data is not mutated. */
export function freezeQuestionEvaluation<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freezeQuestionEvaluation(child);
    Object.freeze(value);
  }
  return value;
}
