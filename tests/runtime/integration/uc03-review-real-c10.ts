/** Reviewer accounting observations over the real reviewer and the shared C10 transport witness. */
import { computeCanonicalSha256, type ProviderUsage } from '../../../src/contracts/foundation/uc03.ts';
import { journalViewOf, observeTransport } from './uc03-success-real-c10.ts';
import { reviewCandidate, type ReviewHarnessInput } from './uc03-review-real-cases.ts';

export const REVIEW_BUDGETS = ['tokens', 'cost', 'iteration'] as const;
export type ReviewBudget = (typeof REVIEW_BUDGETS)[number];
export interface ReviewerBudgetFact {
  readonly kind: ReviewBudget | 'allowed';
  readonly allowance: 'absent' | 'exhausted' | 'allowed';
  readonly before: ReviewHarnessInput['state']['budgetLedgers'];
  readonly after: ReviewHarnessInput['state']['budgetLedgers'];
  readonly fetches: number;
  readonly claims: number;
  readonly settlements: readonly string[];
  readonly reservedBeforeTransport: boolean;
  readonly usage: ProviderUsage | null;
}

/** The callback supplies a distinct disposable owner task for each refusal, as in T028. */
export async function reviewerBudgetWitness(
  prepare: (kind: ReviewerBudgetFact['kind'], allowance: ReviewerBudgetFact['allowance']) => Promise<ReviewHarnessInput>,
  fetches: () => number,
): Promise<readonly ReviewerBudgetFact[]> {
  const facts: ReviewerBudgetFact[] = [];
  for (const kind of [...REVIEW_BUDGETS, 'allowed'] as const) {
    for (const allowance of kind === 'allowed' ? (['allowed'] as const) : (['absent', 'exhausted'] as const)) {
      const input = await prepare(kind, allowance);
      const journal = () => journalViewOf(input.owner.getJournalSnapshot(input.task.taskId));
      const before = structuredClone(input.state.budgetLedgers);
      const j0 = journal(),
        f0 = fetches();
      const observer = observeTransport(input.model.options.transport, journal, fetches);
      const propose = input.model.propose;
      let usage: ProviderUsage | null = null;
      input.model.propose = async (...args) => {
        const result = await propose.call(input.model, ...args);
        usage = result.observedUsage ?? null;
        return result;
      };
      try {
        await reviewCandidate(input, 'good');
      } finally {
        input.model.propose = propose;
        observer.restore();
      }
      const after = await input.owner.loadTask(input.task.taskId);
      if (!after) throw new Error('REVIEW_BUDGET_TASK_MISSING');
      const j1 = journal(),
        seen = [...observer.seen.values()];
      facts.push({
        kind,
        allowance,
        before,
        after: after.budgetLedgers,
        fetches: fetches() - f0,
        claims: j1.claims.length - j0.claims.length,
        settlements: j1.outcomes.filter(entry => !j0.outcomes.some(old => old.receiptId === entry.receiptId)).map(entry => entry.outcome),
        reservedBeforeTransport: seen.length === 1 && seen[0]?.claimsAtTransport === j0.claims.length + 1,
        usage,
      });
    }
  }
  return facts;
}

export function judgeReviewerBudgets(facts: readonly ReviewerBudgetFact[]): boolean {
  if (!Array.isArray(facts as unknown) || facts.length !== 7 || facts.some(f => !Array.isArray(f.before) || !Array.isArray(f.after))) return false;
  for (const kind of REVIEW_BUDGETS)
    for (const allowance of ['absent', 'exhausted'] as const) {
      const rows = facts.filter(f => f.kind === kind && f.allowance === allowance);
      const f = rows[0],
        ledger = f?.before?.find(l => l.scope === 'task' && l.kind === kind);
      if (
        rows.length !== 1 ||
        !f ||
        f.fetches !== 0 ||
        f.claims !== 0 ||
        f.settlements?.length !== 0 ||
        f.usage !== null ||
        f.reservedBeforeTransport !== false ||
        computeCanonicalSha256(f.before) !== computeCanonicalSha256(f.after)
      )
        return false;
      if (allowance === 'absent' ? ledger !== undefined : !ledger || ledger.limit <= 0 || ledger.consumed !== ledger.limit || ledger.reservations.length !== 0) return false;
    }
  const f = facts.find(row => row.kind === 'allowed');
  return (
    f?.allowance === 'allowed' &&
    f.fetches === 1 &&
    f.claims === 1 &&
    f.reservedBeforeTransport === true &&
    f.settlements?.length === 1 &&
    f.settlements[0] === 'observed' &&
    f.usage !== null &&
    typeof f.usage?.billableTokens === 'number' &&
    f.usage.billableTokens > 0 &&
    typeof f.usage.costUsd === 'number' &&
    Number.isFinite(f.usage.costUsd) &&
    f.usage.costUsd >= 0 &&
    (['task', 'run'] as const).every(scope =>
      (['tokens', 'cost'] as const).every(kind => {
        const before = f.before?.find(l => l.scope === scope && l.kind === kind),
          after = f.after?.find(l => l.scope === scope && l.kind === kind);
        const amount = kind === 'tokens' ? f.usage?.billableTokens : f.usage?.costUsd;
        return before !== undefined && after !== undefined && amount !== undefined && Math.abs(after.consumed - before.consumed - amount) < 1e-9 && after.reservations.length === 0;
      }),
    ) &&
    f.after?.find(l => l.scope === 'task' && l.kind === 'iteration')?.consumed === (f.before?.find(l => l.scope === 'task' && l.kind === 'iteration')?.consumed ?? NaN) + 1
  );
}
