/** Fixed recovery accounting checks; never stages, settles or rewrites a ledger. */
import { computeCanonicalSha256, validateBudgetLedger, type TaskState, type BudgetLedger, type ProviderUsage, type AttemptOutcomeReceiptV02 } from '../../contracts/foundation/uc03.ts';
import { seedLedgers } from '../../runtime/real-tier-task-seed.ts';
import { expectedPostReconcileLedgers } from './state-port-v02-reconcile-predecessor.ts';
import { stageClaimReservations, replaceLedgers } from './state-port-v02-ledgers.ts';
import type { StoredClaimV02 } from './state-port-v02-types.ts';

const key = (row: BudgetLedger) => `${row.scope}:${row.kind}`;
const same = (a: unknown, b: unknown) => computeCanonicalSha256(a) === computeCanonicalSha256(b);

export function recoveryLedgers(
  task: TaskState,
  claims: readonly StoredClaimV02[],
  outcomes: ReadonlyMap<string, AttemptOutcomeReceiptV02>,
  settlements: ReadonlyMap<string, Readonly<{ receiptId: string; operation: 'settle' | 'release'; usage?: ProviderUsage }>>,
): boolean {
  if (!task.taskContext || !task.budgetLedgers) return false;
  const expected = seedLedgers(task.taskContext);
  const rows = task.budgetLedgers;
  if (rows.length !== expected.length || new Set(rows.map(key)).size !== rows.length) return false;
  for (const tuple of expected) {
    const row = rows.find(item => key(item) === key(tuple));
    if (!row || !validateBudgetLedger(row).ok || row.reservations.length !== 0) return false;
    if (!same([row.scope, row.kind, row.limit, row.unit, row.configurationId], [tuple.scope, tuple.kind, tuple.limit, tuple.unit, tuple.configurationId])) return false;
  }
  // The most recent journal owner of a tuple must have committed exactly its terminal accounting.
  const latest = new Map<string, BudgetLedger>();
  for (const claim of [...claims].sort((a, b) => a.receipt.preClaimControlVersion - b.receipt.preClaimControlVersion)) {
    const before = claim.taskSnapshot.budgetLedgers;
    if (!before) return false;
    let after: readonly BudgetLedger[] | null;
    if (claim.status === 'closed') {
      const reserved = stageClaimReservations(claim.context, before, 'reserve');
      if (!reserved) return false;
      const held = replaceLedgers(claim.taskSnapshot, reserved);
      const released = stageClaimReservations(claim.context, held.budgetLedgers ?? [], 'release', undefined, true);
      after = released ? (replaceLedgers(held, released).budgetLedgers ?? null) : null;
    } else {
      const settlement = settlements.get(claim.receipt.claimId);
      const outcome = outcomes.get(settlement?.receiptId ?? claim.settlementResult?.receiptId ?? '');
      if (!outcome || (outcome.outcome !== 'observed' && !settlement)) return false;
      after = expectedPostReconcileLedgers(claim, settlement?.operation ?? 'settle', settlement?.usage ?? (outcome.subjectKind === 'provider-request' ? outcome.observedUsage : undefined));
    }
    if (!after) return false;
    for (const row of after) {
      const prior = before.find(item => key(item) === key(row));
      if (!prior || !validateBudgetLedger(prior).ok) return false;
      if (!same(row, prior)) latest.set(key(row), row);
    }
  }
  return [...latest].every(([tuple, value]) =>
    same(
      rows.find(row => key(row) === tuple),
      value,
    ),
  );
}
