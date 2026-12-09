/** Shared task-ledger value contracts; runtime reservation state lives in the ledger engine. */
import type { BudgetCounters } from './budget-ledger-counters.ts';
import type { QuestionBudgetDurability } from './budget-recovery.ts';
/** Integer micro-USD rates per million billable tokens; each call rounds its weighted total up once. */
export interface QuestionBudgetPricingV1 {
  readonly inputMicrosPerMillionTokens: number;
  readonly outputMicrosPerMillionTokens: number;
}

export interface CreateQuestionBudgetLedgerOptionsV1 {
  readonly pricing: unknown;
  readonly now?: () => number;
  readonly durability?: QuestionBudgetDurability;
}

export type QuestionBudgetCountersV1 = Readonly<BudgetCounters>;

export interface QuestionBudgetWorkV1 {
  readonly scannedFiles?: number;
  readonly scannedBytes?: number;
  readonly returnedBytes?: number;
  readonly finalBytes?: number;
  readonly indexedFiles?: number;
  readonly indexedChunks?: number;
  readonly indexDiskBytes?: number;
  readonly scannedVectors?: number;
  readonly conversationBytes?: number;
  readonly clarificationRounds?: number;
}

export interface QuestionBudgetLedgerSnapshotV1 {
  readonly status: 'open' | 'blocked' | 'cancelled' | 'exhausted';
  readonly reasonCode?: QuestionBudgetRefusalCodeV1;
  readonly consumed: QuestionBudgetCountersV1;
  readonly reserved: QuestionBudgetCountersV1;
  readonly remainingElapsedMs: number;
}

export type QuestionBudgetRefusalCodeV1 =
  | 'tool-limit'
  | 'model-limit'
  | 'scan-limit'
  | 'output-limit'
  | 'token-limit'
  | 'cost-limit'
  | 'elapsed-deadline'
  | 'cancelled'
  | 'accounting-unknown'
  | 'busy'
  | 'invalid-work'
  | 'over-reservation'
  | 'duplicate-settlement';

export type QuestionBudgetOperationKindV1 =
  | 'snapshot-admission'
  | 'repository-list'
  | 'repository-search'
  | 'repository-read'
  | 'retrieval-index'
  | 'retrieval-query'
  | 'model-call'
  | 'model-compilation'
  | 'final-validation'
  | 'summary'
  | 'clarification';

export type QuestionBudgetAccountingReceiptV1 =
  | { readonly kind: 'model-not-dispatched' }
  | { readonly kind: 'work'; readonly work: unknown }
  | { readonly kind: 'work-exhausted'; readonly work: unknown; readonly reasonCode: 'scan-limit' | 'output-limit' | 'elapsed-deadline' }
  | { readonly kind: 'model-usage'; readonly usage: unknown };

export interface QuestionBudgetExecutionContextV1 {
  /** Synchronous predicate in the trusted task clock, without accounting side effects. */
  hasTime(): boolean;
  readonly signal: AbortSignal;
  readonly deadlineAt: number;
  /** Remaining operation time in the ledger clock at dispatch. */
  readonly remainingMs: number;
}

export type QuestionBudgetExecutionResultV1<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reasonCode: QuestionBudgetRefusalCodeV1 };
