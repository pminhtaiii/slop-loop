/** Host-owned index boundary. Source text never crosses the SQLite worker boundary. */
import type {
  QuestionIndexedChunkV1,
  QuestionIndexedFileV1,
  QuestionIndexGenerationV1,
  QuestionRetrievalFailureReasonV1,
  QuestionRetrievalFailureStatusV1,
  RetrievalResourceLimitsV1,
  SourceSnapshotV1,
} from '../contracts/questions/contracts.ts';
import type { QuestionRepositoryOperationControl } from '../foundation/repository-types.ts';
import type { QuestionBudgetLedger } from './budget.ts';
import type { QuestionChunkSource } from './chunks.ts';
import type { QuestionEmbeddingPort } from './embedding.ts';

export interface QuestionIndexRow {
  readonly metadata: QuestionIndexedChunkV1;
  readonly embeddingInputTokens: number;
  readonly vector: readonly number[];
}
export interface QuestionIndexLexicalMatch {
  readonly chunkId: string;
  readonly bm25: number;
}
export type QuestionIndexLexicalResult = { readonly status: 'ok'; readonly matches: readonly QuestionIndexLexicalMatch[] } | QuestionIndexFailure;
export interface QuestionIndexView {
  readonly generation: QuestionIndexGenerationV1;
  readonly files: readonly QuestionIndexedFileV1[];
  readonly chunks: readonly QuestionIndexRow[];
}
export interface QuestionIndexFailure {
  readonly status: QuestionRetrievalFailureStatusV1;
  readonly reasonCode: QuestionRetrievalFailureReasonV1;
}
export type QuestionIndexReadResult = ({ readonly status: 'ok' } & QuestionIndexView) | QuestionIndexFailure;
export type QuestionIndexSyncResult = { readonly status: 'ok'; readonly generation: QuestionIndexGenerationV1; readonly vectorWrites: number; readonly reusedChunks: number } | QuestionIndexFailure;
export interface QuestionIndexReference {
  readonly snapshot: SourceSnapshotV1;
  readonly generationId: string;
}
export interface QuestionIndexOptions {
  readonly databasePath: string;
  readonly targetRoots: readonly string[];
  readonly limits: RetrievalResourceLimitsV1;
  readonly configDigest: string;
  readonly embeddingDigest: string;
  readonly embedding: QuestionEmbeddingPort;
  /** Independent host refresh budget; query accounting belongs to the caller. */
  readonly budget: QuestionBudgetLedger;
  /** Checks the real admitted lease and current workspace/policy; metadata alone cannot grant authority. */
  readonly authorize: (snapshot: SourceSnapshotV1, control: QuestionRepositoryOperationControl) => Promise<boolean | QuestionIndexFailure>;
}
export interface QuestionIndex {
  /** Bounded owner-authorized metadata discovery before CAS synchronization; it grants no serving authority. */
  inspectCurrent?(snapshot: SourceSnapshotV1, control: QuestionRepositoryOperationControl): Promise<{ readonly status: 'ok'; readonly generationId: string | null } | QuestionIndexFailure>;
  /** A caller-known operationId permits authorized reconciliation after a lost commit reply.
   * Receipts are retained only for the current head; a superseded operation is stale. */
  synchronize(
    request: {
      readonly snapshot: SourceSnapshotV1;
      readonly sources: readonly QuestionChunkSource[];
      readonly expectedGenerationId: string | null;
      readonly operationId?: string;
      readonly readmitCurrent?: boolean;
    },
    control: QuestionRepositoryOperationControl,
  ): Promise<QuestionIndexSyncResult>;
  /** Reopen does not serve until synchronize explicitly revalidates the active snapshot. */
  read(request: QuestionIndexReference & { readonly maxChunks: number }, control: QuestionRepositoryOperationControl): Promise<QuestionIndexReadResult>;
  searchLexical?(
    request: QuestionIndexReference & { readonly queryTokens: readonly string[]; readonly limit: number },
    control: QuestionRepositoryOperationControl,
  ): Promise<QuestionIndexLexicalResult>;
  validateCurrent(request: QuestionIndexReference, control: QuestionRepositoryOperationControl): Promise<{ readonly status: 'ok' } | QuestionIndexFailure>;
  /**
   * Immediately denies publication/serving, then attempts bounded persistent reclamation.
   * Rejects if cleanup cannot be confirmed; local denial remains in force. Closed indexes are a no-op.
   */
  revoke(): Promise<void>;
  close(): Promise<void>;
}

export type IndexCommand =
  | { readonly kind: 'current' }
  | { readonly kind: 'begin'; readonly attempt: string; readonly leaseUntil: number; readonly diskBytes: number }
  | { readonly kind: 'inspect'; readonly maxChunks: number }
  | {
      readonly kind: 'stage';
      readonly attempt: string;
      readonly file: QuestionIndexedFileV1;
      readonly rows: readonly QuestionIndexRow[];
      readonly lexicalTokens?: readonly { readonly chunkId: string; readonly tokens: string }[];
    }
  | {
      readonly kind: 'publish';
      readonly attempt: string;
      readonly operationId: string;
      readonly expected: string | null;
      readonly generation: QuestionIndexGenerationV1;
      readonly paths: readonly string[];
      readonly reuse: boolean;
    }
  | { readonly kind: 'search-lexical'; readonly generationId: string; readonly queryTokens: readonly string[]; readonly limit: number }
  | { readonly kind: 'cleanup'; readonly attempt: string | null; readonly revoke: boolean };
export interface IndexWorkerReply {
  readonly status: 'ok';
  readonly generation: QuestionIndexGenerationV1 | null;
  readonly files: readonly QuestionIndexedFileV1[];
  readonly chunks: readonly QuestionIndexRow[];
  readonly diskBytes: number;
  readonly publication?: QuestionIndexPublication | undefined;
  readonly lexicalReady?: boolean | undefined;
  readonly lexicalMatches?: readonly QuestionIndexLexicalMatch[] | undefined;
}
/** Metadata-only receipt, replaced atomically whenever its committed head is superseded. */
export interface QuestionIndexPublication {
  readonly operationId: string;
  readonly expectedGenerationId: string | null;
  readonly generation: QuestionIndexGenerationV1;
}
export type IndexReply = IndexWorkerReply | QuestionIndexFailure;
