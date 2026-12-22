/** Host composition and observable result of one bounded, process-local question investigation. */
import type {
  QuestionBudgetProfileV1,
  QuestionIdentityV1,
  QuestionResultV1,
  QuestionRetrievalResultV1,
  RepositoryBindingV1,
  QuestionLineRangeV1,
  SourceSnapshotV1,
} from '../contracts/questions/contracts.ts';
import type { QuestionRepositoryOperationControl } from '../foundation/repository-types.ts';
import type { QuestionBudgetLedger } from './budget.ts';
import type { QuestionEmbeddingPort } from './embedding.ts';
import type { QuestionIndex } from './index.ts';
import type { CreateQuestionModelPortOptionsV1 } from './model.ts';
import type { QuestionRepositoryPort } from './repository.ts';
import type { QuestionRerankerPort } from './reranker.ts';
import type { QuestionRerankPolicy } from './retrieval-rerank.ts';
import type { QuestionFusionMode, QuestionFusionWeights } from './retrieval-ranking.ts';

export interface QuestionInvestigationOptions {
  readonly identity: unknown;
  readonly snapshot: unknown;
  readonly profile: unknown;
  /** The host retains one ledger for the whole task; this graph never replaces or resets it. */
  readonly budget: QuestionBudgetLedger;
  readonly repository: QuestionRepositoryPort;
  readonly index: Pick<QuestionIndex, 'read' | 'validateCurrent' | 'searchLexical'>;
  readonly embedding: QuestionEmbeddingPort;
  readonly generationId: string;
  readonly embeddingDigest: string;
  readonly model: Omit<CreateQuestionModelPortOptionsV1, 'identity' | 'profile' | 'budget'>;
  /** Host-held advisory context and source coordinates; every reused span is re-read and reissued. */
  readonly continuation?: unknown;
  /** Canonical eligible file paths derived by the host from explicit user scope; omission defaults to full manifest. */
  readonly scope?: readonly string[];
  /** Host-classified concrete static-definition lookup eligible for absence verification. */
  readonly staticLookup?: string;
  /** Optional semantic/lexical fusion weights in the semantic lane; defaults to 75:25. */
  readonly fusionWeights?: QuestionFusionWeights;
  /** Optional semantic-lane fusion mode ('linear' or 'rrf'); defaults to 'linear'. */
  readonly fusionMode?: QuestionFusionMode;
  /** Optional RRF smoothing constant k (1..1000, default 60). */
  readonly rrfK?: number;
  /** Optional Stage 2 cross-encoder reranker over validated top-N spans. */
  readonly reranker?: QuestionRerankerPort;
  /** Number of Stage 1 candidates sent to Stage 2 reranking (5..40, default 15). */
  readonly rerankTopN?: number;
  /** Stage 2 policy; omitted fields keep Mục 5 defaults (0.5/2/0.65) unless explicitly disabled (`exactLaneAlpha: 1`, `fileDiversityCap: null`, or `fileDiversityPenalty: 1`). */
  readonly rerankPolicy?: QuestionRerankPolicy;
}

export interface QuestionInvestigationConfiguration extends Omit<QuestionInvestigationOptions, 'identity' | 'snapshot' | 'profile'> {
  readonly identity: QuestionIdentityV1;
  readonly snapshot: SourceSnapshotV1;
  readonly profile: QuestionBudgetProfileV1;
}

export interface QuestionInvestigationTurnUsageV1 {
  readonly status: 'complete';
  readonly calls: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface QuestionInvestigationRun {
  readonly result: QuestionResultV1;
  /** The original scored observation. Supplemental reads never replace or enlarge its ranked spans. */
  readonly retrieval: QuestionRetrievalResultV1 | null;
  /** Metadata only. These references confer no evidence authority without a guarded current-run read. */
  readonly sourceReferences?: readonly QuestionSourceReference[];
  /** Present only when every model call in the run settled with complete usage. */
  readonly turnUsage?: QuestionInvestigationTurnUsageV1;
  /** Cumulative pre-dispatch rate-limit wait outside task active-time ledger reservations. */
  readonly rateLimitWaitMs?: number;
}

export interface QuestionSourceReference {
  readonly sessionId: string;
  readonly taskId: string;
  readonly binding: RepositoryBindingV1;
  readonly snapshotId: string;
  readonly manifestDigest: string;
  readonly path: string;
  readonly range: QuestionLineRangeV1;
  readonly originalByteDigest: string;
  readonly excerptDigest: string;
}

export interface QuestionInvestigation {
  /** Runs once under the admitted identity; session continuation creates a fresh run with the retained task ledger. */
  run(question: string, control: QuestionRepositoryOperationControl): Promise<QuestionInvestigationRun>;
}

export type QuestionInvestigationCreation = { readonly ok: true; readonly value: QuestionInvestigation } | { readonly ok: false; readonly reasonCode: 'invalid-config' };
