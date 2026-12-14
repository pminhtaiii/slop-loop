import { createHash } from 'node:crypto';
import type { BudgetTracker, BudgetTrackerSnapshot } from '../accounting.ts';
import type { DurableStore } from '../store.ts';
import type { BudgetLedger, BudgetReservationItem, TaskState } from '../contracts.ts';
import { UC04_SCHEMA_VERSION } from '../contracts.ts';
import { captureWorkspaceBaseline } from '../recovery.ts';
import { getJournalLockId } from '../lock.ts';

export interface UC01Ceiling {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly costUnits: number;
  readonly pricingId: string;
}

export interface UC01Usage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly costUnits: number;
  readonly state: 'settled' | 'uncertain';
  readonly reservationRef: string;
}

export interface UC01OperationContext {
  readonly taskId: string;
  readonly runId: string;
  readonly requestId: string;
  readonly accountingRef: string;
  readonly deadlineEpochMs?: number;
}

export interface UC01ReserveResult {
  readonly ok: boolean;
  readonly reservationRef?: string;
  readonly accountingRef: string;
  readonly reasonCode?: string;
}

export interface UC01SettleResult {
  readonly kind: 'settled';
  readonly accountingRef: string;
  readonly consumedTokens: number;
  readonly consumedCost: number;
}

export interface UC01ReconciliationSummary {
  readonly taskId: string;
  readonly runId: string;
  readonly preservedConsumedTokens: number;
  readonly preservedConsumedCost: number;
  readonly uncertainReservationsRetained: number;
  readonly blindReplayPrevented: true;
}

/** Validates and digests step payload into a SHA-256 evidence reference. */
export function computeStepDigest(stepData: unknown): string {
  if (typeof stepData === 'string') {
    if (/^sha256:[0-9a-f]{64}$/i.test(stepData)) {
      return stepData;
    }
    return `sha256:${createHash('sha256').update(stepData).digest('hex')}`;
  }
  if (stepData === undefined) {
    throw new Error('Invalid stepData: stepData cannot be undefined');
  }
  let serialized: string;
  try {
    const s = JSON.stringify(stepData);
    if (s === undefined) {
      throw new Error('Invalid stepData: serialization produced undefined');
    }
    serialized = s;
  } catch (err) {
    throw new Error(`Invalid stepData: JSON serialization failed: ${(err as Error).message}`);
  }
  return `sha256:${createHash('sha256').update(serialized).digest('hex')}`;
}

/** Accounting and recovery adapter connecting UC-01 triage with UC-04 persistence. */
function isDeadlineExceeded(deadlineEpochMs: number | undefined, now: () => number): boolean {
  return deadlineEpochMs !== undefined && (!Number.isFinite(deadlineEpochMs) || now() >= deadlineEpochMs);
}

export class UC01AccountingAdapter {
  private readonly budgetTracker: BudgetTracker;
  private readonly taskCaps: ReadonlyMap<string, number>;
  private readonly durableStore?: DurableStore | undefined;
  private readonly repoRoot: string;
  private readonly now: () => number;
  private readonly persistedTasks = new Set<string>();
  private readonly runIdsByTask = new Map<string, string>();
  private readonly replansByTask = new Map<string, number>();
  private readonly ownersById = new Map<string, string>();

  /** Initializes UC01AccountingAdapter with BudgetTracker and optional DurableStore. */
  constructor(budgetTracker: BudgetTracker, durableStore?: DurableStore, repoRoot?: string, now: () => number = Date.now) {
    this.budgetTracker = budgetTracker;
    this.taskCaps = new Map(
      budgetTracker
        .getLedgers()
        .filter(item => item.scope === 'task')
        .map(item => [item.kind, item.limit]),
    );
    this.durableStore = durableStore;
    this.repoRoot = repoRoot ?? process.cwd();
    this.now = now;
  }

  private async restore(taskId: string): Promise<void> {
    const journal = await this.durableStore?.loadBudgetJournal(taskId);
    if (this.durableStore && !journal && this.persistedTasks.has(taskId)) throw new Error('Acknowledged budget journal is missing');
    this.budgetTracker.restoreTask(taskId, journal?.ledgers);
    if (journal) {
      this.runIdsByTask.set(taskId, journal.runId);
      this.replansByTask.set(taskId, journal.replanCount);
      for (const ledger of journal.ledgers) {
        for (const res of ledger.reservations) {
          this.ownersById.set(res.keyedId, journal.taskId);
        }
      }
    }
  }

  private mutate<T>(taskId: string, operation: () => Promise<T>): Promise<T> {
    return this.budgetTracker.withMutation(() => (this.durableStore ? this.durableStore.withLockRetry(getJournalLockId(taskId), operation) : operation()));
  }

  private taskOf(reservation: BudgetReservationItem): string | undefined {
    return this.ownersById.get(reservation.keyedId);
  }

  private ownedLedgers(taskId: string): BudgetLedger[] {
    return this.budgetTracker.getTaskLedgers(taskId);
  }

  private async commit(taskId: string, runId: string, before: BudgetTrackerSnapshot): Promise<void> {
    if (!this.durableStore) return;
    this.runIdsByTask.set(taskId, runId);
    try {
      await this.durableStore.saveBudgetJournal({
        schemaVersion: UC04_SCHEMA_VERSION,
        taskId,
        runId,
        ledgers: this.ownedLedgers(taskId),
        replanCount: this.replansByTask.get(taskId) ?? 0,
        updatedAt: new Date().toISOString(),
      });
      this.persistedTasks.add(taskId);
    } catch (err) {
      this.budgetTracker.restoreSnapshot(before);
      throw err;
    }
  }

  /** Reserves token and cost budget for a UC-01 triage operation. */
  async reserve(context: UC01OperationContext, ceiling: UC01Ceiling): Promise<UC01ReserveResult> {
    return this.mutate(context.taskId, () => this.reserveLocked(context, ceiling));
  }

  private async reserveLocked(context: UC01OperationContext, ceiling: UC01Ceiling): Promise<UC01ReserveResult> {
    if (isDeadlineExceeded(context.deadlineEpochMs, this.now)) {
      return {
        ok: false,
        accountingRef: context.accountingRef,
        reasonCode: 'deadline-exceeded',
      };
    }
    await this.restore(context.taskId);
    if (isDeadlineExceeded(context.deadlineEpochMs, this.now)) {
      return {
        ok: false,
        accountingRef: context.accountingRef,
        reasonCode: 'deadline-exceeded',
      };
    }
    // Restore preserves the journal, including its original limits. Enforce both policies under the same lock.
    const exceedsCurrentCap = (kind: 'tokens' | 'cost', amount: number): boolean => {
      const ledger = this.budgetTracker.getLedger('task', kind);
      const cap = this.taskCaps.get(kind);
      if (!ledger || cap === undefined || ledger.limit <= cap) return false;
      return cap - ledger.consumed - ledger.reservations.reduce((sum, item) => sum + item.amount, 0) < amount;
    };
    if (this.budgetTracker.getAvailable('task', 'tokens') < ceiling.totalTokens || exceedsCurrentCap('tokens', ceiling.totalTokens) || exceedsCurrentCap('cost', ceiling.costUnits)) {
      return {
        ok: false,
        accountingRef: context.accountingRef,
        reasonCode: 'call-budget-exhausted',
      };
    }

    const before = this.budgetTracker.snapshot();
    try {
      this.budgetTracker.reserve(
        context.requestId,
        [
          { scope: 'task', kind: 'tokens', amount: ceiling.totalTokens },
          { scope: 'task', kind: 'cost', amount: ceiling.costUnits },
        ],
        { taskId: context.taskId, runId: context.runId },
      );
      this.ownersById.set(context.requestId, context.taskId);
    } catch {
      return {
        ok: false,
        accountingRef: context.accountingRef,
        reasonCode: 'reservation-failed',
      };
    }

    try {
      await this.commit(context.taskId, context.runId, before);
    } catch {
      this.ownersById.delete(context.requestId);
      return {
        ok: false,
        accountingRef: context.accountingRef,
        reasonCode: 'reservation-failed',
      };
    }

    return {
      ok: true,
      reservationRef: context.requestId,
      accountingRef: context.accountingRef,
    };
  }

  /** Settles actual token and cost usage against a reserved ceiling. */
  async settle(context: UC01OperationContext, reservationRef: string, observed: UC01Usage): Promise<UC01SettleResult> {
    return this.mutate(context.taskId, () => this.settleLocked(context, reservationRef, observed));
  }

  private async settleLocked(context: UC01OperationContext, reservationRef: string, observed: UC01Usage): Promise<UC01SettleResult> {
    await this.restore(context.taskId);
    if (!this.ownedLedgers(context.taskId).some(l => l.reservations.some(r => r.reservationId === reservationRef || r.keyedId === reservationRef))) {
      throw new Error('Reservation does not belong to the requested task');
    }
    const before = this.budgetTracker.snapshot();
    if (observed.state === 'uncertain') {
      for (const ledger of before.ledgers) {
        const match = ledger.reservations.find(r => r.reservationId === reservationRef || r.keyedId === reservationRef);
        if (match) {
          const owner = this.taskOf(match);
          if (owner === context.taskId || (owner === undefined && reservationRef === context.requestId)) {
            this.budgetTracker.settleReservation(match.reservationId, match.amount);
          }
        }
      }
    } else {
      this.budgetTracker.settle(reservationRef, {
        inputTokens: observed.inputTokens,
        outputTokens: observed.outputTokens,
        billableTokens: observed.inputTokens + observed.outputTokens,
        costUsd: observed.costUnits,
      });
    }
    await this.commit(context.taskId, context.runId, before);

    return {
      kind: 'settled',
      accountingRef: context.accountingRef,
      consumedTokens: this.budgetTracker.getTaskConsumed(context.taskId, 'task', 'tokens'),
      consumedCost: this.budgetTracker.getTaskConsumed(context.taskId, 'task', 'cost'),
    };
  }

  /** Reconciles unconfirmed call reservations without duplicate spend. */
  async reconcileAfterInterrupt(taskId: string, runId: string): Promise<UC01ReconciliationSummary> {
    return this.mutate(taskId, () => this.reconcileAfterInterruptLocked(taskId, runId));
  }

  private async reconcileAfterInterruptLocked(taskId: string, runId: string): Promise<UC01ReconciliationSummary> {
    await this.restore(taskId);
    const before = this.budgetTracker.snapshot();
    let uncertainCount = 0;
    for (const ledger of before.ledgers) {
      for (const res of ledger.reservations) {
        if (this.taskOf(res) !== taskId) continue;
        this.budgetTracker.settleReservation(res.reservationId, res.amount);
        uncertainCount++;
      }
    }
    await this.commit(taskId, runId, before);

    return {
      taskId,
      runId,
      preservedConsumedTokens: this.budgetTracker.getTaskConsumed(taskId, 'task', 'tokens'),
      preservedConsumedCost: this.budgetTracker.getTaskConsumed(taskId, 'task', 'cost'),
      uncertainReservationsRetained: uncertainCount,
      blindReplayPrevented: true,
    };
  }

  /** Persists task checkpoint with step progress and budget state. */
  async saveCheckpoint(taskId: string, stepName: 'intake' | 'clarify' | 'assess' | 'recommend', stepData?: unknown): Promise<void> {
    return this.mutate(taskId, () => this.saveCheckpointLocked(taskId, stepName, stepData));
  }

  private async saveCheckpointLocked(taskId: string, stepName: 'intake' | 'clarify' | 'assess' | 'recommend', stepData?: unknown): Promise<void> {
    if (!this.durableStore) return;

    await this.restore(taskId);
    const existing = await this.durableStore.loadTask(taskId);
    const nextVersion = (existing?.stateVersion ?? 0) + 1;
    const ledgers = this.ownedLedgers(taskId);

    const basePlan = existing?.plan ?? [
      { id: 'intake', title: 'Issue Intake', description: 'Intake', status: 'todo' as const },
      { id: 'clarify', title: 'Clarification', description: 'Clarify', status: 'todo' as const },
      { id: 'assess', title: 'Evidence Assessment', description: 'Assess', status: 'todo' as const },
      { id: 'recommend', title: 'Destination Recommendation', description: 'Recommend', status: 'todo' as const },
    ];

    const stepIndex = basePlan.findIndex(p => p.id === stepName);
    const stepDigest = computeStepDigest(stepData);
    const updatedPlan = basePlan.map((p, idx) => {
      if (p.id === stepName) {
        return {
          ...p,
          status: 'done' as const,
          evidenceRefs: [stepDigest],
          completedAt: new Date().toISOString(),
        };
      }
      if (stepIndex >= 0 && idx === stepIndex + 1 && p.status === 'todo') {
        return {
          ...p,
          status: 'doing' as const,
          startedAt: new Date().toISOString(),
        };
      }
      return p;
    });

    const baseline = existing?.workspaceBaseline ?? (await captureWorkspaceBaseline(this.repoRoot));

    const nextState: TaskState = existing
      ? {
          ...existing,
          plan: updatedPlan,
          currentStepIndex: stepIndex >= 0 ? stepIndex : existing.currentStepIndex,
          nextAction: `Completed step ${stepName}`,
          stateVersion: nextVersion,
          budgetLedgers: ledgers,
        }
      : {
          schemaVersion: UC04_SCHEMA_VERSION,
          taskId,
          runId: `run-${Date.now()}`,
          repositoryId: 'repo-default',
          workspaceId: 'workspace-default',
          taskType: 'feature',
          goal: 'Issue Triage and Assessment',
          acceptanceCriteria: ['Classify issue', 'Assess evidence', 'Recommend destination'],
          constraints: ['Respect token limits', 'Preserve accounting on interrupt'],
          plan: updatedPlan,
          currentStepIndex: stepIndex >= 0 ? stepIndex : 0,
          changedFiles: [],
          openRisks: [],
          nextAction: `Completed step ${stepName}`,
          status: 'running',
          stateVersion: nextVersion,
          budgetLedgers: ledgers,
          workspaceBaseline: baseline,
        };

    await this.durableStore.saveCheckpoint(nextState);
  }
}
