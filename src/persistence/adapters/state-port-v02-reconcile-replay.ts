/**
 * Replay and interrupted-settlement completion for the durable UC-03 v0.2 state port.
 *
 * When a sequential reconciliation write fails after persisting `recon-<id>.json`, an exact
 * retry finishes only the provably bound remaining writes without duplicating task-version or
 * ledger effects. Conflicting receipts, epoch/control drift, or unrelated state fail closed.
 */
import { computeCanonicalSha256, validateAttemptReconciliationReceiptV02, validateProviderUsage, validateTaskState } from '../../contracts/foundation/uc03.ts';
import type {
  AttemptOutcomeReceiptV02,
  AttemptReconciliationReceiptV02,
  AttemptReconciliationValidationContextV02,
  BudgetLedger,
  ReconciliationResultV02,
  SafeReferenceV02,
  TaskState,
} from '../../contracts/foundation/uc03.ts';
import type { StatePortStore } from './state-port-v02-storage.ts';
import type { ControlRecordV02, FenceProofV02, RecoveryEvidenceV02, StoredAttemptV02, StoredClaimV02 } from './state-port-v02-types.ts';
import { SHA256 } from './state-port-v02-types.ts';
import { equal, isDiagnosticPatch, isRepairPatch, isRepositoryPatch, observedPatchTaskState, safeRef, taskMatchesAttempt } from './state-port-v02-admission.ts';
import { observedCommandAccountingMatches, replaceLedgers, repositoryResourceSpecs, stageClaimReservations, stageReservation } from './state-port-v02-ledgers.ts';

export function reconciliationContext(
  claim: StoredClaimV02,
  attempt: StoredAttemptV02,
  predecessor: AttemptOutcomeReceiptV02,
  receipt: AttemptReconciliationReceiptV02,
  task: TaskState,
  control: ControlRecordV02,
  evidenceRefs: readonly SafeReferenceV02[],
  evidence?: RecoveryEvidenceV02,
  fence?: FenceProofV02,
): AttemptReconciliationValidationContextV02 {
  const status = receipt.reconciliationKind === 'uncertain-attempt' ? 'uncertain' : 'observed-unsettled';
  return {
    trustedAdmission: claim.context,
    trustedClaim: claim.receipt,
    currentClaimStatus: status,
    predecessorJournalStatus: status,
    trustedAttempt: attempt.receipt,
    trustedPredecessor: predecessor,
    predecessorReceiptDigest: predecessor.receiptDigest,
    currentTaskStateVersion: task.stateVersion,
    currentControlVersion: control.controlVersion,
    currentEpoch: control.epoch,
    trustedEvidenceRefs: evidenceRefs,
    trustedAccountingIdentityDigest: computeCanonicalSha256({ predecessorReceiptDigest: predecessor.receiptDigest, reservationRefs: claim.receipt.reservationRefs }),
    ...(evidence
      ? {
          trustedObservedEffectRef: evidence.effectEvidenceRef,
          trustedAccountingEvidenceRefs: evidence.accountingEvidenceRefs,
          ...(evidence.observedUsage ? { trustedObservedUsage: evidence.observedUsage } : {}),
        }
      : {}),
    // The receipt names the pre-fence recipient; the raised generation is carried separately.
    ...(fence ? { trustedFencingProof: { fencedRecipientIdentity: fence.recipientIdentity, fencingGeneration: fence.fencingGeneration, proofRef: fence.proofRef } } : {}),
  };
}

export function isValidRecoveryEvidence(evidence: RecoveryEvidenceV02, claim: StoredClaimV02): boolean {
  if (!safeRef(evidence.effectEvidenceRef) || !evidence.accountingEvidenceRefs.length || !evidence.accountingEvidenceRefs.every(ref => safeRef(ref))) return false;
  if (claim.context.subjectKind === 'provider-request') {
    return evidence.observedUsage !== undefined && validateProviderUsage(evidence.observedUsage).ok && evidence.observedRevisionDigest === undefined && evidence.invalidatedEvidence === undefined;
  }
  if (isRepositoryPatch(claim.context)) {
    if (
      evidence.observedUsage !== undefined ||
      typeof evidence.observedRevisionDigest !== 'string' ||
      !SHA256.test(evidence.observedRevisionDigest) ||
      !Array.isArray(evidence.invalidatedEvidence) ||
      !evidence.invalidatedEvidence.every(ref => safeRef(ref)) ||
      new Set(evidence.invalidatedEvidence.map(ref => ref.reference)).size !== evidence.invalidatedEvidence.length
    )
      return false;
    return (
      evidence.effectEvidenceRef.digest ===
      computeCanonicalSha256({
        schemaVersion: 'uc03-observed-patch-recovery/0.2-draft',
        predecessorReceiptId: evidence.predecessorReceiptId,
        effectConfirmation: true,
        observedRevisionDigest: evidence.observedRevisionDigest,
        invalidatedEvidence: evidence.invalidatedEvidence,
        accountingEvidenceRefs: evidence.accountingEvidenceRefs,
      })
    );
  }
  return evidence.observedUsage === undefined && evidence.observedRevisionDigest === undefined && evidence.invalidatedEvidence === undefined;
}

/** The binding written with the settled claim: names the exact receipt, which the writer alone wrote. */
export function settlementBinding(receipt: AttemptReconciliationReceiptV02): NonNullable<StoredClaimV02['settlement']> {
  return { reconciliationId: receipt.reconciliationId, receiptDigest: receipt.reconciliationDigest };
}

function replayPatchTask(
  claim: StoredClaimV02,
  attempt: StoredAttemptV02,
  task: TaskState,
  invalidated: readonly SafeReferenceV02[],
  revision: string,
  repairPatch: boolean,
  expectedBaseRevision: string,
  ledgers: readonly BudgetLedger[],
): { readonly ok: true; readonly nextTask?: TaskState } | { readonly ok: false } {
  if (task.stateVersion === attempt.receipt.postBeginTaskStateVersion && taskMatchesAttempt(claim, task, repairPatch, expectedBaseRevision)) {
    const nextTask = observedPatchTaskState(task, invalidated, revision, repairPatch, ledgers);
    return validateTaskState(nextTask).ok ? { ok: true, nextTask } : { ok: false };
  }
  const preTask: TaskState = { ...structuredClone(claim.taskSnapshot), ...(repairPatch ? { node: 'Patch' as TaskState['node'] } : {}), stateVersion: attempt.receipt.postBeginTaskStateVersion };
  return equal(task, observedPatchTaskState(preTask, invalidated, revision, repairPatch, ledgers)) ? { ok: true } : { ok: false };
}

function commandLedgersSettled(claim: StoredClaimV02, ledgers: readonly BudgetLedger[], operation: 'settle' | 'release'): boolean {
  if (claim.context.subjectKind !== 'repository-action' || claim.context.action.kind !== 'run_command') return false;
  const actionId = claim.context.action.actionId;
  const specs = repositoryResourceSpecs(claim.context, ledgers);
  const initialLedgers = claim.taskSnapshot.budgetLedgers ?? [];
  if (!specs) return false;
  if (
    ledgers.some(ledger =>
      ledger.reservations.some(item => item.keyedId === actionId || (claim.context.subjectKind === 'repository-action' && claim.context.reservationRefs.includes(item.reservationId))),
    )
  ) {
    return false;
  }
  return specs.every(spec => {
    const initial = initialLedgers.find(ledger => ledger.scope === spec.scope && ledger.kind === spec.kind);
    const reserved = initial && stageReservation(initial, spec, 'reserve');
    const expected = reserved && stageReservation(reserved, spec, operation);
    const current = ledgers.find(ledger => ledger.scope === spec.scope && ledger.kind === spec.kind);
    return Boolean(expected && current && equal(current, expected));
  });
}

function providerLedgersSettled(claim: StoredClaimV02, ledgers: readonly BudgetLedger[]): boolean {
  if (claim.context.subjectKind !== 'provider-request') return false;
  const requestId = claim.context.providerRequestId;
  const refs = new Set(claim.context.budgetRefs);
  return !ledgers.some(ledger => ledger.reservations.some(item => item.keyedId === requestId || refs.has(item.reservationId)));
}

interface LoadedReplayState {
  readonly predecessor: AttemptOutcomeReceiptV02;
  readonly claim: StoredClaimV02;
  readonly attempt: StoredAttemptV02;
  readonly task: TaskState;
  readonly expectedSettlement: NonNullable<StoredClaimV02['settlement']>;
}

async function loadReplayState(
  store: StatePortStore,
  taskId: string,
  snapshot: AttemptReconciliationReceiptV02,
  expectedOutcome: 'observed' | 'uncertain',
): Promise<LoadedReplayState | ReconciliationResultV02 | null> {
  const prior = await store.readReconciliation(taskId, snapshot.reconciliationId);
  if (!prior) return null;
  const conflict: ReconciliationResultV02 = { outcome: 'conflict', receiptId: snapshot.reconciliationId };
  const expectedKind = expectedOutcome === 'observed' ? 'observed-unsettled' : 'uncertain-attempt';
  if (!equal(prior, snapshot) || snapshot.reconciliationKind !== expectedKind) return conflict;

  const predecessor = await store.readOutcome(taskId, snapshot.predecessorReceiptId);
  const claim = await store.readClaim(taskId, snapshot.claimId);
  const attempt = claim?.attemptId ? await store.readAttempt(taskId, claim.attemptId) : null;
  const task = await store.readTask(taskId);
  if (
    !predecessor ||
    predecessor.outcome !== expectedOutcome ||
    predecessor.receiptDigest !== snapshot.predecessorReceiptDigest ||
    !claim ||
    claim.receipt.claimId !== snapshot.claimId ||
    claim.receipt.claimDigest !== snapshot.claimDigest ||
    claim.attemptId !== snapshot.attemptId ||
    !attempt ||
    attempt.receipt.attemptId !== snapshot.attemptId ||
    attempt.outcomeReceiptId !== predecessor.receiptId ||
    !task
  )
    return conflict;

  const expectedSettlement = settlementBinding(snapshot);
  if (claim.settlement !== undefined && !equal(claim.settlement, expectedSettlement)) return conflict;
  return { predecessor, claim, attempt, task, expectedSettlement };
}

function isReplayState(value: LoadedReplayState | ReconciliationResultV02 | null): value is LoadedReplayState {
  return value !== null && 'predecessor' in value;
}

function isCompletedReplay(claim: StoredClaimV02, attempt: StoredAttemptV02, control: ControlRecordV02, snapshot: AttemptReconciliationReceiptV02, requireSettlementResult: boolean): boolean {
  const minVersion = snapshot.expectedCurrentControlVersion + (control.activeClaimId === null ? 1 : 2);
  return (
    claim.status === 'settled' &&
    attempt.status === 'settled' &&
    claim.settlement !== undefined &&
    (!requireSettlementResult || claim.settlementResult !== undefined) &&
    control.activeClaimId !== snapshot.claimId &&
    control.controlVersion >= minVersion &&
    control.epoch >= snapshot.expectedCurrentEpoch
  );
}

function isPartialReplayReady(
  claim: StoredClaimV02,
  attempt: StoredAttemptV02,
  control: ControlRecordV02,
  snapshot: AttemptReconciliationReceiptV02,
  baseStatus: 'observed-unsettled' | 'uncertain',
  requireSettlementResult: boolean,
): boolean {
  const partialStatusesValid =
    (claim.status === baseStatus && claim.settlement === undefined && (attempt.status === baseStatus || attempt.status === 'settled')) ||
    (claim.status === 'settled' && claim.settlement !== undefined && (!requireSettlementResult || claim.settlementResult !== undefined) && attempt.status === 'settled');
  return partialStatusesValid && control.epoch === claim.receipt.epoch && control.controlVersion === snapshot.expectedCurrentControlVersion && control.activeClaimId === snapshot.claimId;
}

async function finishPartialReplay(
  store: StatePortStore,
  taskId: string,
  nextTask: TaskState | undefined,
  claim: StoredClaimV02,
  attempt: StoredAttemptV02,
  control: ControlRecordV02,
  snapshot: AttemptReconciliationReceiptV02,
  expectedSettlement: NonNullable<StoredClaimV02['settlement']>,
  settlementResult?: { readonly outcome: 'settled'; readonly receiptId: string },
): Promise<void> {
  if (nextTask) await store.writeTask(taskId, nextTask);
  if (attempt.status !== 'settled') {
    await store.writeJson(store.statePath(taskId, `attempt-${attempt.receipt.attemptId}.json`), { ...attempt, status: 'settled' } satisfies StoredAttemptV02);
  }
  if (claim.status !== 'settled' || !claim.settlement || (settlementResult && !claim.settlementResult)) {
    await store.writeClaim(taskId, {
      ...claim,
      status: 'settled',
      ...(settlementResult ? { settlementResult } : {}),
      settlement: expectedSettlement,
    });
  }
  await store.writeControl(taskId, {
    ...control,
    controlVersion: control.controlVersion + 1,
    activeClaimId: control.activeClaimId === snapshot.claimId ? null : control.activeClaimId,
  });
}

export async function replayObservedOutcome(store: StatePortStore, taskId: string, snapshot: AttemptReconciliationReceiptV02, control: ControlRecordV02): Promise<ReconciliationResultV02 | null> {
  const loaded = await loadReplayState(store, taskId, snapshot, 'observed');
  if (!isReplayState(loaded)) return loaded;
  const { predecessor, claim, attempt, task, expectedSettlement } = loaded;
  const conflict: ReconciliationResultV02 = { outcome: 'conflict', receiptId: snapshot.reconciliationId };
  const expectedResult = { outcome: 'settled' as const, receiptId: predecessor.receiptId };
  if (claim.settlementResult !== undefined && !equal(claim.settlementResult, expectedResult)) return conflict;
  if (isCompletedReplay(claim, attempt, control, snapshot, true)) return { outcome: 'settled', receiptId: snapshot.reconciliationId };
  if (!isPartialReplayReady(claim, attempt, control, snapshot, 'observed-unsettled', true)) return conflict;

  const validationTask: TaskState = { ...task, stateVersion: attempt.receipt.postBeginTaskStateVersion };
  const validation = validateAttemptReconciliationReceiptV02(snapshot, reconciliationContext(claim, attempt, predecessor, snapshot, validationTask, control, predecessor.evidenceRefs));
  const ledgers = task.budgetLedgers ?? [];
  if (!validation.ok || !observedCommandAccountingMatches(claim, predecessor, ledgers)) return conflict;

  const repairPatch = isRepairPatch(claim.context);
  const diagnosticPatch = isDiagnosticPatch(claim.context);
  let nextTask: TaskState | undefined;
  if (repairPatch || diagnosticPatch) {
    if (claim.context.subjectKind !== 'repository-action' || predecessor.subjectKind !== 'repository-action') return conflict;
    const transition = predecessor.proposedEffects.taskTransition;
    const resultRevision = predecessor.observedResultRevisionDigest;
    const transitionMatches = repairPatch ? transition.kind === 'transition' && transition.fromNode === 'Patch' && transition.toNode === 'Verify' : transition.kind === 'none';
    if (!resultRevision || !transitionMatches) return conflict;
    const checked = replayPatchTask(claim, attempt, task, predecessor.proposedEffects.invalidatedEvidence, resultRevision, repairPatch, resultRevision, ledgers);
    if (!checked.ok) return conflict;
    nextTask = checked.nextTask;
  } else if (task.stateVersion !== attempt.receipt.postBeginTaskStateVersion || !taskMatchesAttempt(claim, task, false, claim.taskSnapshot.repositoryRevisionDigest)) {
    return conflict;
  }

  await finishPartialReplay(store, taskId, nextTask, claim, attempt, control, snapshot, expectedSettlement, expectedResult);
  return { outcome: 'settled', receiptId: snapshot.reconciliationId };
}

function stageOrCheckLedgers(claim: StoredClaimV02, ledgers: readonly BudgetLedger[], op: 'settle' | 'release', usage?: RecoveryEvidenceV02['observedUsage']): Map<string, BudgetLedger> | null {
  const next = stageClaimReservations(claim.context, ledgers, op, usage);
  if (next) return next;
  const ok = claim.context.subjectKind === 'provider-request' ? providerLedgersSettled(claim, ledgers) : commandLedgersSettled(claim, ledgers, op);
  return ok ? new Map() : null;
}

export async function replayUncertainOutcome(
  store: StatePortStore,
  taskId: string,
  snapshot: AttemptReconciliationReceiptV02,
  control: ControlRecordV02,
  includePatchRevision?: boolean,
): Promise<ReconciliationResultV02 | null> {
  const loaded = await loadReplayState(store, taskId, snapshot, 'uncertain');
  if (!isReplayState(loaded)) return loaded;
  const { predecessor, claim, attempt, task, expectedSettlement } = loaded;
  const conflict: ReconciliationResultV02 = { outcome: 'conflict', receiptId: snapshot.reconciliationId };
  const disposition = (snapshot as unknown as Record<string, unknown>)['disposition'];
  const returnRevision = Boolean(includePatchRevision && disposition === 'observed-and-accounted' && isRepositoryPatch(claim.context));

  if (isCompletedReplay(claim, attempt, control, snapshot, false)) {
    if (!returnRevision) return { outcome: 'settled', receiptId: snapshot.reconciliationId };
    const evidence = await store.readRecovery(taskId, snapshot.predecessorReceiptId);
    const effectRef = (snapshot as { readonly effectEvidenceRef?: { readonly digest?: string } }).effectEvidenceRef;
    if (!evidence || !isValidRecoveryEvidence(evidence, claim) || evidence.effectEvidenceRef.digest !== effectRef?.digest || !evidence.observedRevisionDigest) {
      return conflict;
    }
    return { outcome: 'settled', receiptId: snapshot.reconciliationId, observedRevisionDigest: evidence.observedRevisionDigest };
  }
  if (!isPartialReplayReady(claim, attempt, control, snapshot, 'uncertain', false)) return conflict;

  const evidence = disposition === 'observed-and-accounted' ? await store.readRecovery(taskId, predecessor.receiptId) : null;
  const fence = await store.readFence(taskId, claim.receipt.claimId);
  if (!fence || (disposition === 'observed-and-accounted' && !evidence)) return conflict;
  if (fence.holdRef !== control.holdRef || control.mode === 'runnable') return { outcome: 'blocked', receiptId: snapshot.reconciliationId };
  if (evidence && !isValidRecoveryEvidence(evidence, claim)) return conflict;

  const trustedEvidence = evidence ? [evidence.effectEvidenceRef, ...evidence.accountingEvidenceRefs] : fence.adapterEvidenceRefs;
  const validationTask: TaskState = { ...task, stateVersion: attempt.receipt.postBeginTaskStateVersion };
  const validation = validateAttemptReconciliationReceiptV02(
    snapshot,
    reconciliationContext(claim, attempt, predecessor, snapshot, validationTask, control, trustedEvidence, evidence ?? undefined, fence),
  );
  if (!validation.ok) return conflict;

  const ledgers = task.budgetLedgers ?? [];
  const baseRevision = claim.taskSnapshot.repositoryRevisionDigest;
  const postBeginMatch = task.stateVersion === attempt.receipt.postBeginTaskStateVersion && taskMatchesAttempt(claim, task, false, baseRevision);
  const ledgerOp = disposition === 'observed-and-accounted' ? 'settle' : disposition === 'proven-not-dispatched' ? 'release' : undefined;
  let staged = new Map<string, BudgetLedger>();
  let nextTask: TaskState | undefined;
  let settledRevision: string | undefined;

  if (ledgerOp) {
    if (disposition === 'observed-and-accounted' && isRepositoryPatch(claim.context)) {
      if (!evidence?.observedRevisionDigest || !evidence.invalidatedEvidence) return conflict;
      settledRevision = evidence.observedRevisionDigest;
      const checked = replayPatchTask(claim, attempt, task, evidence.invalidatedEvidence, evidence.observedRevisionDigest, isRepairPatch(claim.context), baseRevision, ledgers);
      if (!checked.ok) return conflict;
      nextTask = checked.nextTask;
    } else if (!postBeginMatch) {
      return conflict;
    }
    if (claim.context.subjectKind === 'provider-request') {
      if (ledgerOp === 'settle' && !evidence?.observedUsage) return conflict;
      const next = stageOrCheckLedgers(claim, ledgers, ledgerOp, ledgerOp === 'settle' ? evidence?.observedUsage : undefined);
      if (!next) return conflict;
      staged = next;
    } else if (claim.context.action.kind === 'run_command') {
      const next = stageOrCheckLedgers(claim, ledgers, ledgerOp);
      if (!next) return conflict;
      staged = next;
    }
  }

  const taskWrite = nextTask ?? (staged.size ? replaceLedgers(task, staged) : undefined);
  await finishPartialReplay(store, taskId, taskWrite, claim, attempt, control, snapshot, expectedSettlement);
  return { outcome: 'settled', receiptId: snapshot.reconciliationId, ...(returnRevision && settledRevision ? { observedRevisionDigest: settledRevision } : {}) };
}
