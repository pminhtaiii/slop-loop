/** Process-local session API; projections are advisory data, never evidence or accounting authority. */
import type { QuestionBudgetProfileV1, QuestionIdentityV1, QuestionResultV1, RepositoryBindingV1 } from '../contracts/questions/contracts.ts';
import type { QuestionRepositoryOperationControl } from '../foundation/repository-types.ts';
import type { QuestionBudgetLedger, QuestionBudgetLedgerSnapshotV1 } from './budget.ts';
import type { QuestionInvestigationRun, QuestionSourceReference } from './graph-types.ts';
import type { QuestionSessionDurability } from './session-recovery.ts';

export type ConversationMessage = Readonly<
  { role: 'user'; text: string } | { role: 'assistant'; text: string; outcome: 'answered' | 'awaiting-clarification' | 'insufficient-evidence' | 'not-found' }
>;
export interface QuestionSessionProjection {
  readonly taskId: string;
  readonly binding: RepositoryBindingV1;
  readonly intent: string;
  readonly constraints: readonly string[];
  readonly pendingClarification: string | null;
  readonly conversation: readonly ConversationMessage[];
}

export interface QuestionSessionRunRequest {
  readonly identity: QuestionIdentityV1;
  readonly question: string;
  readonly profile: QuestionBudgetProfileV1;
  readonly budget: QuestionBudgetLedger;
  readonly context: QuestionSessionProjection;
  readonly sourceReferences: readonly QuestionSourceReference[];
}

export interface OpenQuestionSessionOptions {
  readonly sessionId: unknown;
  readonly pricing: unknown;
  readonly run: (request: QuestionSessionRunRequest, control: QuestionRepositoryOperationControl) => Promise<QuestionInvestigationRun>;
  /** Optional host data policy, applied to checked data before retaining context or returning it. Cannot grant evidence authority. */
  readonly resultPolicy?: (run: QuestionInvestigationRun) => 'protected-content' | undefined;
  /** Optional host expiry in epoch milliseconds. Nothing is restored from conversation text. */
  readonly expiresAtEpochMs?: number;
  readonly now?: () => number;
  /** Trusted persistence owner only; ordinary public snapshots cannot restore a session. */
  readonly durability?: QuestionSessionDurability;
}

export type QuestionSessionRefusal =
  | 'invalid-request'
  | 'busy'
  | 'closed'
  | 'task-mismatch'
  | 'turn-mismatch'
  | 'clarification-required'
  | 'context-limit'
  | 'accounting-pending'
  | 'budget-closed'
  | 'rebind-required'
  | 'switch-required';
export type QuestionSessionTurn =
  | {
      readonly status: 'completed';
      readonly turnId: string;
      readonly result: QuestionResultV1;
      readonly retrieval: QuestionInvestigationRun['retrieval'];
      /** Checked advisory coordinates; they confer no source authority on a later run. */
      readonly sourceReferences?: readonly QuestionSourceReference[];
      /** Distinguishes a rejected runner payload from a valid typed failure for caller diagnostics. */
      readonly validation?: 'rejected';
    }
  | { readonly status: 'refused'; readonly reasonCode: QuestionSessionRefusal };

export interface QuestionSessionSnapshot {
  readonly sessionId: string;
  readonly closed: boolean;
  readonly busy: boolean;
  readonly taskId: string | null;
  readonly turnId: string | null;
  readonly projection: QuestionSessionProjection | null;
  readonly budget: QuestionBudgetLedgerSnapshotV1 | null;
}

export interface QuestionSession {
  /** Explicitly opens a distinct task and ledger; existing IDs cannot be replayed. */
  submitQuestion(input: unknown, control: QuestionRepositoryOperationControl): Promise<QuestionSessionTurn>;
  startTask(input: unknown, control: QuestionRepositoryOperationControl): Promise<QuestionSessionTurn>;
  /** Requires exact current task/turn and pending clarification identity, when present. */
  continueTask(input: unknown, control: QuestionRepositoryOperationControl): Promise<QuestionSessionTurn>;
  /** Explicit new-repository task. Cancels active work, waits for its run and refuses until authoritative accounting is settled. */
  switchRepository(input: unknown, control: QuestionRepositoryOperationControl): Promise<QuestionSessionTurn>;
  compactSession(): Promise<{ readonly status: 'compacted'; readonly projection: QuestionSessionProjection } | Extract<QuestionSessionTurn, { status: 'refused' }>>;
  cancelTask(input: unknown): { readonly status: 'cancelled' } | Extract<QuestionSessionTurn, { status: 'refused' }>;
  closeSession(): void;
  snapshot(): QuestionSessionSnapshot;
}

export type QuestionSessionCreation = { readonly ok: true; readonly value: QuestionSession } | { readonly ok: false; readonly reasonCode: 'invalid-config' };
