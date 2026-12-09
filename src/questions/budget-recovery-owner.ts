/** Bridges the ledger engine's authoritative mutable state to durable owner checkpoints. */
import type { QuestionBudgetProfileV1 } from '../contracts/questions/contracts.ts';
import type {
  QuestionBudgetLedger,
  QuestionBudgetPricingV1,
  QuestionBudgetLedgerSnapshotV1,
  QuestionBudgetRefusalCodeV1,
  QuestionBudgetAccountingReceiptV1,
  QuestionBudgetExecutionResultV1,
} from './budget.ts';
import type { BudgetCounters } from './budget-ledger-counters.ts';
import type { InternalReservation } from './budget-ledger-reservations.ts';
import {
  budgetRecordDigest,
  registerQuestionBudgetRecovery,
  restoreQuestionReservations,
  storeQuestionReservation,
  validateQuestionBudgetCheckpoint,
  type QuestionBudgetCheckpoint,
  type QuestionBudgetDurability,
} from './budget-recovery.ts';

interface RecoveryState {
  readonly profile: QuestionBudgetProfileV1;
  readonly pricing: QuestionBudgetPricingV1;
  readonly now: () => number;
  readonly consumed: BudgetCounters;
  readonly reserved: BudgetCounters;
  readonly reservations: Map<string, InternalReservation>;
  next(): number;
  setNext(value: number): void;
  status(): QuestionBudgetLedgerSnapshotV1['status'];
  reason(): QuestionBudgetRefusalCodeV1 | undefined;
  setStatus(status: QuestionBudgetLedgerSnapshotV1['status'], reason: QuestionBudgetRefusalCodeV1 | undefined): void;
  active(): InternalReservation | undefined;
  hold(row: InternalReservation): void;
  complete(row: InternalReservation, receipt: unknown): QuestionBudgetExecutionResultV1<void>;
}

export class QuestionBudgetRecoveryOwner {
  private readonly state: RecoveryState;
  private readonly durability: QuestionBudgetDurability | undefined;
  constructor(ledger: QuestionBudgetLedger, state: RecoveryState, durability?: QuestionBudgetDurability) {
    this.state = state;
    this.durability = durability;
    if (durability?.restore !== undefined) this.restore(durability.restore);
    registerQuestionBudgetRecovery(ledger, {
      capture: () => this.capture(),
      flush: async () => {
        await this.persist();
      },
      reconcile: (id, receipt, elapsedMs) => this.reconcile(id, receipt, elapsedMs),
    });
  }
  private restore(input: unknown): void {
    const s = this.state,
      saved = validateQuestionBudgetCheckpoint(input, s.profile, s.pricing);
    if (!saved) throw new TypeError('Invalid question ledger checkpoint');
    Object.assign(s.consumed, saved.consumed);
    Object.assign(s.reserved, saved.reserved);
    s.setStatus(saved.status, saved.reasonCode ?? undefined);
    s.setNext(saved.nextReservation);
    for (const [id, row] of restoreQuestionReservations(saved, s.now())) {
      if (row.status === 'held' && row.reservedCounters.elapsedMs === 0) {
        const allowance = Math.min(row.recoveryElapsedMs ?? 0, Math.max(0, s.profile.runtime.maxElapsedMsTask - s.consumed.elapsedMs - s.reserved.elapsedMs));
        row.reservedCounters.elapsedMs = allowance;
        s.reserved.elapsedMs += allowance;
      }
      s.reservations.set(id, row);
    }
    if ([...s.reservations.values()].some(row => row.status === 'held') && s.status() === 'open') s.setStatus('blocked', 'accounting-unknown');
  }
  capture(): QuestionBudgetCheckpoint {
    const s = this.state;
    return Object.freeze({
      schemaVersion: 'question-ledger-checkpoint/1',
      profileDigest: budgetRecordDigest(s.profile),
      pricingDigest: budgetRecordDigest(s.pricing),
      status: s.status(),
      reasonCode: s.reason() ?? null,
      consumed: Object.freeze({ ...s.consumed }),
      reserved: Object.freeze({ ...s.reserved }),
      nextReservation: s.next(),
      reservations: Object.freeze(
        [...s.reservations.values()].map(row =>
          storeQuestionReservation(row, Math.max(0, Math.ceil(Math.min(s.profile.runtime.maxElapsedMsTask - s.consumed.elapsedMs, row.deadlineAt - (row.startedAt ?? s.now()))))),
        ),
      ),
    });
  }
  persist(): Promise<void> | undefined {
    return this.durability ? this.persistRecord() : undefined;
  }
  private async persistRecord(): Promise<void> {
    const s = this.state;
    try {
      await this.durability?.persist(this.capture());
    } catch (error) {
      const row = s.active();
      if (row) s.hold(row);
      if (s.status() === 'open') s.setStatus('blocked', 'accounting-unknown');
      throw error;
    }
  }
  private async reconcile(id: string, receipt: QuestionBudgetAccountingReceiptV1, elapsedMs: number): Promise<QuestionBudgetExecutionResultV1<void>> {
    const s = this.state,
      row = s.reservations.get(id),
      digest = budgetRecordDigest({ receipt, elapsedMs });
    if (!row || !Number.isSafeInteger(elapsedMs) || elapsedMs < 0) return { ok: false, reasonCode: 'accounting-unknown' };
    if (row.settlementDigest) {
      if (row.settlementDigest !== digest) return { ok: false, reasonCode: 'duplicate-settlement' };
      // An earlier write may have failed after in-memory settlement. An identical retry must persist again.
      if (s.status() === 'blocked' && ![...s.reservations.values()].some(value => value.status === 'held')) s.setStatus('open', undefined);
      await this.persist();
      return { ok: true, value: undefined };
    }
    if (row.status !== 'held' || elapsedMs > row.reservedCounters.elapsedMs) return { ok: false, reasonCode: 'accounting-unknown' };
    const result = s.complete(row, receipt);
    if (!result.ok) return result;
    s.consumed.elapsedMs += elapsedMs;
    row.settlementDigest = digest;
    if (s.consumed.elapsedMs >= s.profile.runtime.maxElapsedMsTask && s.status() === 'open') s.setStatus('exhausted', 'elapsed-deadline');
    if ([...s.reservations.values()].some(value => value.status === 'held') && s.status() === 'open') s.setStatus('blocked', 'accounting-unknown');
    await this.persist();
    return result;
  }
}
