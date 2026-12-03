/**
 * Replay and interrupted-settlement completion for the durable UC-03 v0.2 state port.
 *
 * When a sequential reconciliation write fails after persisting `recon-<id>.json`, an exact
 * retry finishes only the provably bound remaining writes without duplicating task-version or
 * ledger effects. Conflicting receipts, epoch/control drift, or unrelated state fail closed.
 */
import { validateAttemptReconciliationReceiptV02 } from '../../contracts/foundation/uc03.ts';
import type { AttemptOutcomeReceiptV02, AttemptReconciliationReceiptV02, BudgetLedger, ReconciliationResultV02, TaskState } from '../../contracts/foundation/uc03.ts';
import { inspectPossibleLaunchEvidence } from '../../contracts/foundation/uc03/v02/provider-launch-evidence.ts';
import type { EvidenceRevisionStoresV02, PatchInvalidationPlan } from './state-port-v02-evidence-revisions.ts';
import { hasLaunchProof, isConfirmedDispatch, type StatePortStore } from './state-port-v02-storage.ts';
import type { ControlRecordV02, SettlementBindingV02, StoredAttemptV02, StoredClaimV02 } from './state-port-v02-types.ts';
import { equal, isDiagnosticPatch, isRepairPatch, isRepositoryPatch, taskMatchesAttempt } from './state-port-v02-admission.ts';
import { observedCommandAccountingMatches, replaceLedgers } from './state-port-v02-ledgers.ts';
import { expectedPostBeginLedgers, expectedPostReconcileLedgers, stageOrCheckExpectedLedgers, resolvePatchSettlement } from './state-port-v02-reconcile-predecessor.ts';
import { isPartialReplayReady, replayPredecessorLinked } from './state-port-v02-outcome-replay.ts';
import { clearPendingSettlement, isValidRecoveryEvidence, pendingBindingConflicts, reconciliationContext, settlementBinding } from './state-port-v02-reconcile-context.ts';

export { clearPendingSettlement, isValidRecoveryEvidence, pendingBindingConflicts, reconciliationContext, settlementBinding };

interface LoadedReplayState {
  readonly predecessor: AttemptOutcomeReceiptV02;
  readonly claim: StoredClaimV02;
  readonly attempt: StoredAttemptV02;
  readonly task: TaskState;
  readonly expectedSettlement: SettlementBindingV02;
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
    !(await replayPredecessorLinked(store, taskId, snapshot.claimId, attempt, predecessor.receiptId)) ||
    !task
  )
    return conflict;

  const expectedSettlement = settlementBinding(snapshot);
  if (pendingBindingConflicts(claim, expectedSettlement)) return conflict;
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

async function finishPartialReplay(
  store: StatePortStore,
  taskId: string,
  nextTask: TaskState | undefined,
  claim: StoredClaimV02,
  attempt: StoredAttemptV02,
  control: ControlRecordV02,
  snapshot: AttemptReconciliationReceiptV02,
  expectedSettlement: SettlementBindingV02,
  predecessor: AttemptOutcomeReceiptV02,
  settlementResult?: { readonly outcome: 'settled'; readonly receiptId: string },
  plan?: PatchInvalidationPlan,
): Promise<void> {
  if (plan) await plan.commit();
  if (nextTask) await store.writeTask(taskId, nextTask);
  const df = isConfirmedDispatch(claim, attempt) ? { dispatchConfirmed: true as const } : {};
  const launchVerdict = inspectPossibleLaunchEvidence(claim.context, claim.receipt, attempt.receipt, predecessor);
  const lf = launchVerdict === 'present-valid' || claim.possibleLaunch === true || attempt.possibleLaunch === true ? { possibleLaunch: true as const } : {};
  if (attempt.status !== 'settled' || attempt.outcomeReceiptId !== predecessor.receiptId) {
    await store.writeJson(store.statePath(taskId, `attempt-${attempt.receipt.attemptId}.json`), {
      ...attempt,
      ...df,
      ...lf,
      outcomeReceiptId: predecessor.receiptId,
      status: 'settled',
    } satisfies StoredAttemptV02);
  }
  if (claim.status !== 'settled' || !claim.settlement || claim.pendingSettlement !== undefined || (settlementResult && !claim.settlementResult)) {
    await store.writeClaim(taskId, {
      ...clearPendingSettlement(claim),
      ...df,
      ...lf,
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

export async function replayObservedOutcome(
  store: StatePortStore,
  taskId: string,
  snapshot: AttemptReconciliationReceiptV02,
  control: ControlRecordV02,
  evidenceStores?: EvidenceRevisionStoresV02,
): Promise<ReconciliationResultV02 | null> {
  const loaded = await loadReplayState(store, taskId, snapshot, 'observed');
  if (!isReplayState(loaded)) return loaded;
  const { predecessor, claim, attempt, task, expectedSettlement } = loaded;
  const conflict: ReconciliationResultV02 = { outcome: 'conflict', receiptId: snapshot.reconciliationId };
  const expectedResult = { outcome: 'settled' as const, receiptId: predecessor.receiptId };
  if (claim.settlementResult !== undefined && !equal(claim.settlementResult, expectedResult)) return conflict;
  if (isCompletedReplay(claim, attempt, control, snapshot, true)) return { outcome: 'settled', receiptId: snapshot.reconciliationId };
  if (!isPartialReplayReady(claim, attempt, control, snapshot.expectedCurrentControlVersion, snapshot.claimId, expectedSettlement, predecessor.receiptId, 'observed-unsettled', true)) {
    return conflict;
  }
  if (inspectPossibleLaunchEvidence(claim.context, claim.receipt, attempt.receipt, predecessor) === 'malformed') return conflict;

  const postBeginLedgers = expectedPostBeginLedgers(claim);
  if (!postBeginLedgers) return conflict;
  const validationTask: TaskState = { ...task, stateVersion: attempt.receipt.postBeginTaskStateVersion };
  const validation = validateAttemptReconciliationReceiptV02(snapshot, reconciliationContext(claim, attempt, predecessor, snapshot, validationTask, control, predecessor.evidenceRefs));
  const ledgers = task.budgetLedgers ?? [];
  if (!validation.ok || !observedCommandAccountingMatches(claim, predecessor, ledgers)) return conflict;

  const repairPatch = isRepairPatch(claim.context);
  const diagnosticPatch = isDiagnosticPatch(claim.context);
  let nextTask: TaskState | undefined;
  let plan: PatchInvalidationPlan | undefined;
  if (repairPatch || diagnosticPatch) {
    if (claim.context.subjectKind !== 'repository-action' || predecessor.subjectKind !== 'repository-action') return conflict;
    const transition = predecessor.proposedEffects.taskTransition;
    const resultRevision = predecessor.observedResultRevisionDigest;
    const transitionMatches = repairPatch ? transition.kind === 'transition' && transition.fromNode === 'Patch' && transition.toNode === 'Verify' : transition.kind === 'none';
    if (!resultRevision || !transitionMatches) return conflict;
    const checked = await resolvePatchSettlement({
      store,
      evidenceStores,
      claim,
      attempt,
      task,
      invalidated: predecessor.proposedEffects.invalidatedEvidence,
      revision: resultRevision,
      repairPatch,
      expectedBaseRevision: resultRevision,
      preTaskRevision: resultRevision,
      semanticDriftOutcome: 'conflict',
      postBeginLedgers,
    });
    if (checked.status === 'conflict' || checked.status === 'blocked') return conflict;
    if (checked.status === 'stage') {
      nextTask = checked.nextTask;
      plan = checked.plan;
    }
  } else if (task.stateVersion !== attempt.receipt.postBeginTaskStateVersion || !taskMatchesAttempt(claim, task, false, claim.taskSnapshot.repositoryRevisionDigest)) {
    return conflict;
  }

  await finishPartialReplay(store, taskId, nextTask, claim, attempt, control, snapshot, expectedSettlement, predecessor, expectedResult, plan);
  return { outcome: 'settled', receiptId: snapshot.reconciliationId };
}

export async function replayUncertainOutcome(
  store: StatePortStore,
  taskId: string,
  snapshot: AttemptReconciliationReceiptV02,
  control: ControlRecordV02,
  includePatchRevision?: boolean,
  evidenceStores?: EvidenceRevisionStoresV02,
): Promise<ReconciliationResultV02 | null> {
  const loaded = await loadReplayState(store, taskId, snapshot, 'uncertain');
  if (!isReplayState(loaded)) return loaded;
  const { predecessor, claim, attempt, task, expectedSettlement } = loaded;
  const conflict: ReconciliationResultV02 = { outcome: 'conflict', receiptId: snapshot.reconciliationId };
  const disposition = (snapshot as unknown as Record<string, unknown>)['disposition'];
  const launch = hasLaunchProof(claim, attempt, predecessor);
  if (disposition === 'proven-not-dispatched' && launch) return conflict;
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
  if (!isPartialReplayReady(claim, attempt, control, snapshot.expectedCurrentControlVersion, snapshot.claimId, expectedSettlement, predecessor.receiptId, 'uncertain', false)) {
    return conflict;
  }

  const evidence = disposition === 'observed-and-accounted' ? await store.readRecovery(taskId, predecessor.receiptId) : null;
  const fence = await store.readFence(taskId, claim.receipt.claimId);
  if (!fence || (disposition === 'observed-and-accounted' && !evidence)) return conflict;
  if (fence.holdRef !== control.holdRef || control.mode === 'runnable') return { outcome: 'blocked', receiptId: snapshot.reconciliationId };
  if (evidence && !isValidRecoveryEvidence(evidence, claim)) return conflict;
  const postBeginLedgers = expectedPostBeginLedgers(claim);
  if (!postBeginLedgers) return conflict;

  const trustedEvidence = evidence ? [evidence.effectEvidenceRef, ...evidence.accountingEvidenceRefs] : fence.adapterEvidenceRefs;
  const validationTask: TaskState = { ...task, stateVersion: attempt.receipt.postBeginTaskStateVersion };
  const validation = validateAttemptReconciliationReceiptV02(
    snapshot,
    reconciliationContext(claim, attempt, predecessor, snapshot, validationTask, control, trustedEvidence, evidence ?? undefined, fence),
  );
  if (!validation.ok) return conflict;

  const ledgers = task.budgetLedgers ?? [];
  const baseRevision = claim.taskSnapshot.repositoryRevisionDigest;
  const repairPatch = isRepairPatch(claim.context);
  const postBeginMatch = task.stateVersion === attempt.receipt.postBeginTaskStateVersion && taskMatchesAttempt(claim, task, repairPatch, baseRevision);
  const ledgerOp = disposition === 'observed-and-accounted' ? 'settle' : disposition === 'proven-not-dispatched' ? 'release' : undefined;
  let staged = new Map<string, BudgetLedger>();
  let nextTask: TaskState | undefined;
  let plan: PatchInvalidationPlan | undefined;
  let settledRevision: string | undefined;

  if (ledgerOp) {
    if (disposition === 'observed-and-accounted' && isRepositoryPatch(claim.context)) {
      if (!evidence?.observedRevisionDigest || !evidence.invalidatedEvidence) return conflict;
      settledRevision = evidence.observedRevisionDigest;
      const checked = await resolvePatchSettlement({
        store,
        evidenceStores,
        claim,
        attempt,
        task,
        invalidated: evidence.invalidatedEvidence,
        revision: evidence.observedRevisionDigest,
        repairPatch,
        expectedBaseRevision: baseRevision,
        semanticDriftOutcome: 'conflict',
        postBeginLedgers,
      });
      if (checked.status === 'conflict' || checked.status === 'blocked') return conflict;
      if (checked.status === 'stage') {
        nextTask = checked.nextTask;
        plan = checked.plan;
      }
    } else if (!postBeginMatch) {
      return conflict;
    }
    if (claim.context.subjectKind === 'provider-request' || claim.context.action.kind === 'run_command') {
      const usage = ledgerOp === 'settle' ? evidence?.observedUsage : undefined;
      if (ledgerOp === 'settle' && claim.context.subjectKind === 'provider-request' && !usage) return conflict;
      const postReconcileLedgers = expectedPostReconcileLedgers(claim, ledgerOp, usage);
      if (!postReconcileLedgers) return conflict;
      const checked = stageOrCheckExpectedLedgers(claim, ledgers, postBeginLedgers, postReconcileLedgers, ledgerOp, usage);
      if (checked.status === 'conflict') return conflict;
      if (checked.status === 'stage') staged = checked.staged;
    } else if (disposition === 'proven-not-dispatched' && !equal(ledgers, postBeginLedgers)) {
      return conflict;
    }
  }

  const taskWrite = nextTask ?? (staged.size ? replaceLedgers(task, staged) : undefined);
  await finishPartialReplay(store, taskId, taskWrite, claim, attempt, control, snapshot, expectedSettlement, predecessor, undefined, plan);
  return { outcome: 'settled', receiptId: snapshot.reconciliationId, ...(returnRevision && settledRevision ? { observedRevisionDigest: settledRevision } : {}) };
}
