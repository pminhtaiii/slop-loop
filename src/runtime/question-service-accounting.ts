/** Trusted accounting-owner entry point. Deliberately absent from the conversational HTTP service. */
import type { QuestionStore } from '../persistence/adapters/question-store.ts';
import { createQuestionBudgetLedger, type QuestionBudgetAccountingReceiptV1 } from '../questions/budget.ts';
import { budgetRecordDigest, captureQuestionBudget, reconcileQuestionBudget } from '../questions/budget-recovery.ts';
import { forgetQuestionJobExit, questionOperationOwnerActive, validateStoredQuestionSession } from './question-service-state.ts';
import type { QuestionRuntimeHost, QuestionServiceResult } from './question-service-types.ts';

export interface QuestionAccountingReconciliation {
  readonly sessionId: string;
  readonly operationId: string;
  readonly taskId: string;
  readonly runId: string | null;
  readonly turnId: string | null;
  readonly reservationId: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly configDigest: string;
  readonly pricingDigest: string;
  readonly receipt: QuestionBudgetAccountingReceiptV1;
  readonly elapsedMs: number;
}

/** Caller authority comes from host composition, never a bearer token or a serialized receipt alone. */
export async function reconcileQuestionServiceAccounting(
  owners: { readonly store: QuestionStore; readonly host: QuestionRuntimeHost },
  input: QuestionAccountingReconciliation,
): Promise<QuestionServiceResult> {
  const refuse = (reasonCode: string): QuestionServiceResult => ({ ok: false, status: 'blocked', reasonCode });
  try {
    const request = structuredClone(input),
      { store, host } = owners;
    const saved = await store.load(request.sessionId);
    if (!saved || !validateStoredQuestionSession(saved.payload, request.sessionId)) return refuse('STATE_UNAVAILABLE');
    const record = structuredClone(saved.payload),
      op = record.operations.find(row => row.operationId === request.operationId),
      task = record.tasks.find(row => row.taskId === request.taskId);
    const checkpoint = task?.checkpoint;
    if (
      !op ||
      !checkpoint ||
      op.taskId !== task.taskId ||
      (op.kind === 'compact'
        ? op.runId !== null || op.turnId !== null || request.runId !== null || request.turnId !== null
        : typeof request.runId !== 'string' || typeof request.turnId !== 'string' || op.runId !== request.runId || op.turnId !== request.turnId) ||
      !op.reservationIds.includes(request.reservationId) ||
      request.providerId !== host.providerId ||
      request.modelId !== host.modelId ||
      request.configDigest !== task.configDigest ||
      checkpoint.configDigest !== task.configDigest ||
      host.configurationDigest(checkpoint.profile) !== task.configDigest ||
      request.pricingDigest !== budgetRecordDigest(host.pricing) ||
      checkpoint.budget.pricingDigest !== request.pricingDigest
    )
      return refuse('ACCOUNTING_BINDING_MISMATCH');
    const target = checkpoint.budget.reservations.find(row => row.id === request.reservationId);
    if (target?.settlementDigest) {
      if (!Number.isSafeInteger(request.elapsedMs) || request.elapsedMs < 0) return refuse('accounting-unknown');
      const digest = budgetRecordDigest({ receipt: request.receipt, elapsedMs: request.elapsedMs });
      if (target.settlementDigest !== digest) return refuse('duplicate-settlement');
      const pending = checkpoint.budget.reservations.some(row => ['running', 'reserved', 'held'].includes(row.status));
      return { ok: true, value: { operationId: op.operationId, reservationId: request.reservationId, accountingStatus: pending ? 'pending' : 'settled' } };
    }
    if (record.operations.some(row => row.taskId === task.taskId && (row.status === 'accepted' || row.status === 'running') && questionOperationOwnerActive(row))) return refuse('OPERATION_ACTIVE');
    if (!Number.isSafeInteger(request.elapsedMs) || request.elapsedMs < 0) return refuse('accounting-unknown');
    const ledger = createQuestionBudgetLedger(checkpoint.profile, { pricing: host.pricing, durability: { restore: checkpoint.budget, persist: async () => undefined } });
    if (!ledger.ok) return refuse('ACCOUNTING_STATE_UNAVAILABLE');
    const settled = await reconcileQuestionBudget(ledger.value, request.reservationId, request.receipt, request.elapsedMs);
    if (!settled.ok) return refuse(settled.reasonCode);
    const budget = captureQuestionBudget(ledger.value);
    if (!budget) return refuse('ACCOUNTING_STATE_UNAVAILABLE');
    const pending = budget.reservations.some(row => ['running', 'reserved', 'held'].includes(row.status));
    task.checkpoint = { ...checkpoint, budget, ownerBlocked: pending ? checkpoint.ownerBlocked : false };
    if (record.core.task?.id === task.taskId) record.core = { ...record.core, task: task.checkpoint };
    if (!pending && ['accepted', 'running', 'accounting-pending'].includes(op.status)) {
      if (task.checkpoint.result && op.runId !== null && op.turnId !== null && op.runId === task.checkpoint.result.identity.runId && op.turnId === task.checkpoint.turnId) {
        op.status = 'completed';
        op.reasonCode = null;
        op.result = structuredClone(task.checkpoint.result);
      } else {
        op.status = 'interrupted';
        op.reasonCode = 'runtime-interrupted';
      }
    }
    const committed = await store.compareAndSet(record.sessionId, saved.version, record);
    if (committed.ok) {
      forgetQuestionJobExit(op.operationId);
      return { ok: true, value: { operationId: op.operationId, reservationId: request.reservationId, accountingStatus: pending ? 'pending' : 'settled' } };
    }
    return refuse(committed.reasonCode);
  } catch {
    return refuse('ACCOUNTING_STATE_UNAVAILABLE');
  }
}
