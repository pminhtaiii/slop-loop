/** Fixed recovery accounting checks and settled-record readers; never rewrites a ledger. */
import { operationSnapshot, chargeLanded, type JournalOperationRecordV02, type JournalOperationSnapshotV02 } from './state-port-v02-operation-lookup.ts';
import { computeWorkspaceVolumeIds } from '../../foundation/docker-workspace-policy.ts';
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
  operations: readonly JournalOperationSnapshotV02[] = [],
): boolean {
  if (!task.taskContext || !task.budgetLedgers) return false;
  const expected = seedLedgers(task.taskContext);
  const rows = task.budgetLedgers;
  if (rows.length !== expected.length || new Set(rows.map(key)).size !== rows.length) return false;
  for (const tuple of expected) {
    const row = rows.find(item => key(item) === key(tuple));
    if (!row || !validateBudgetLedger(row).ok) return false;
    if (row.scope === 'task' && row.kind === 'replan') {
      if (row.consumed !== tuple.consumed) return false;
      const charges = operations.map(operation => ({ ...operation.charge, amount: 1 }));
      if (
        !same(
          [...row.reservations].sort((a, b) => a.reservationId.localeCompare(b.reservationId)),
          charges.sort((a, b) => a.reservationId.localeCompare(b.reservationId)),
        )
      )
        return false;
    } else if (row.reservations.length !== 0) return false;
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

/** B journal shape/settlement only; daemon and physical continuity remain B/C's independent gate. */
export async function readSettledLifecycleRecord(raw: string, taskId: string, workspaceId: string): Promise<Readonly<{ raw: string; digest: string }> | null> {
  const envelope: unknown = JSON.parse(raw);
  if (typeof envelope !== 'object' || envelope === null || Array.isArray(envelope)) return null;
  const record = envelope as Record<string, unknown>;
  if (
    Object.keys(record).sort().join(',') !== 'binding,checksum,content,protocol,tier' ||
    typeof record['binding'] !== 'string' ||
    !/^sha256:[a-f0-9]{64}$/u.test(record['binding']) ||
    (record['tier'] !== 'controlled' && record['tier'] !== 'isolated')
  )
    return null;
  // Lazy loading keeps pure A observation independent of B's runtime modules.
  const { openLifecycleJournal, lifecycleSettled } = await import('../../foundation/docker-workspace-types.ts');
  const lifecycle = openLifecycleJournal(raw, record['binding'], record['tier']);
  const volumes = computeWorkspaceVolumeIds(taskId, workspaceId);
  if (!lifecycle || !lifecycleSettled(lifecycle, { repo: volumes.repoVolumeId, scratch: volumes.scratchVolumeId })) return null;
  return { raw, digest: computeCanonicalSha256(raw) };
}

/** Fixed material-replan commit proof: snapshot plus its charge still present in canonical state. */
export function committedRecoveryOperations(files: Readonly<Record<string, unknown>>, task: TaskState): readonly JournalOperationSnapshotV02[] | null {
  const operations: JournalOperationSnapshotV02[] = [];
  const charges = new Set<string>();
  for (const [name, value] of Object.entries(files).filter(([name]) => name.startsWith('operation-'))) {
    const operationId = name.slice('operation-'.length, -5);
    if (!/^replan-[a-f0-9]{64}$/u.test(operationId) || typeof value !== 'object' || value === null || Array.isArray(value)) return null;
    const record = value as JournalOperationRecordV02;
    if (
      Object.keys(record).sort().join(',') !== 'charge,receipts,state,stateDigest,stateVersion,taskId' ||
      record.taskId !== task.taskId ||
      !Array.isArray(record.receipts) ||
      record.receipts.length !== 2 ||
      !record.receipts.every(row => typeof row === 'string')
    )
      return null;
    const snapshot = operationSnapshot(record, operationId);
    if (
      !snapshot ||
      !chargeLanded(task, snapshot.charge) ||
      snapshot.state.stateVersion > task.stateVersion ||
      snapshot.state.replanCount > task.replanCount ||
      !same(
        [snapshot.state.taskId, snapshot.state.runId, snapshot.state.workspaceId, snapshot.state.repositoryId, snapshot.state.taskContext],
        [task.taskId, task.runId, task.workspaceId, task.repositoryId, task.taskContext],
      ) ||
      charges.has(snapshot.charge.reservationId)
    )
      return null;
    charges.add(snapshot.charge.reservationId);
    operations.push(snapshot);
  }
  if (operations.length !== task.replanCount || operations.some((_, index) => !operations.some(row => row.state.replanCount === index + 1))) return null;
  return operations;
}
