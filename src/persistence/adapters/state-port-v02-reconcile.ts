/**
 * Reconciliation and unattempted-claim closure for the durable UC-03 v0.2 state port.
 *
 * A reconciliation settles a journal entry that a recorded outcome left uncertain or observed-but-
 * unsettled; a closure releases a claim that never dispatched. Both require a control hold and a
 * fencing proof, so neither can be driven by an unattended caller.
 */
import { validateAttemptReconciliationReceiptV02, validateClaimClosureReceiptV02 } from '../../contracts/foundation/uc03.ts';
import type {
  AttemptReconciliationReceiptV02,
  BudgetLedger,
  ClaimClosureReceiptV02,
  ClaimClosureResultV02,
  ClaimClosureValidationContextV02,
  ReconciliationResultV02,
  TaskState,
} from '../../contracts/foundation/uc03.ts';
import { isSafeStorageId } from '../store.ts';
import { hasLaunchProof, isConfirmedDispatch, type StatePortStore } from './state-port-v02-storage.ts';
import type { StoredAttemptV02 } from './state-port-v02-types.ts';
import { DEFAULT_CONTROL, NEUTRAL_CLAIM_CLOSURE_RESULT_V02, NEUTRAL_RECONCILIATION_RESULT_V02 } from './state-port-v02-types.ts';
import { contextMatchesTask, equal, isDiagnosticPatch, isRepairPatch, isRepositoryPatch, ownerExecutionProfile, taskMatchesAttempt } from './state-port-v02-admission.ts';
import type { ExecutionProfileSourceV02 } from './state-port-v02-admission.ts';
import type { EvidenceRevisionStoresV02, PatchInvalidationPlan } from './state-port-v02-evidence-revisions.ts';
import { observedCommandAccountingMatches, replaceLedgers, stageClaimReservations } from './state-port-v02-ledgers.ts';
import {
  clearPendingSettlement,
  isValidRecoveryEvidence,
  pendingBindingConflicts,
  reconciliationContext,
  replayObservedOutcome,
  replayUncertainOutcome,
  settlementBinding,
} from './state-port-v02-reconcile-replay.ts';
import { expectedPostBeginLedgers, expectedPostReconcileLedgers, stageOrCheckExpectedLedgers, resolvePatchSettlement } from './state-port-v02-reconcile-predecessor.ts';

export { isValidRecoveryEvidence, settlementBinding };

export async function reconcileObservedOutcome(store: StatePortStore, receipt: AttemptReconciliationReceiptV02, evidenceStores?: EvidenceRevisionStoresV02): Promise<ReconciliationResultV02> {
  let snapshot: AttemptReconciliationReceiptV02;
  try {
    snapshot = structuredClone(receipt);
  } catch {
    return NEUTRAL_RECONCILIATION_RESULT_V02;
  }
  if (!snapshot || typeof snapshot !== 'object') return NEUTRAL_RECONCILIATION_RESULT_V02;
  const located = await store.findClaimTask(snapshot.claimId);
  if (!located) return NEUTRAL_RECONCILIATION_RESULT_V02;
  const taskId = located.taskId;
  return store.locked(taskId, async () => {
    const control = await store.readControl(taskId, DEFAULT_CONTROL);
    const replay = await replayObservedOutcome(store, taskId, snapshot, control, evidenceStores);
    if (replay) return replay;
    const predecessor = await store.readOutcome(taskId, snapshot.predecessorReceiptId);
    const claim = await store.readClaim(taskId, snapshot.claimId);
    const attempt = claim?.attemptId ? await store.readAttempt(taskId, claim.attemptId) : null;
    const conflict: ReconciliationResultV02 = { outcome: 'conflict', receiptId: snapshot.reconciliationId };
    const binding = settlementBinding(snapshot);
    if (
      !isSafeStorageId(snapshot.reconciliationId) ||
      !predecessor ||
      predecessor.outcome !== 'observed' ||
      predecessor.receiptDigest !== snapshot.predecessorReceiptDigest ||
      !claim ||
      claim.status !== 'observed-unsettled' ||
      claim.settlement !== undefined ||
      claim.settlementResult !== undefined ||
      pendingBindingConflicts(claim, binding) ||
      claim.attemptId !== snapshot.attemptId ||
      !attempt ||
      attempt.status !== 'observed-unsettled' ||
      attempt.outcomeReceiptId !== predecessor.receiptId ||
      control.epoch !== claim.receipt.epoch ||
      control.controlVersion !== snapshot.expectedCurrentControlVersion ||
      control.activeClaimId !== snapshot.claimId
    )
      return conflict;
    const task = await store.readTask(taskId);
    if (!task) return conflict;
    const postBeginLedgers = expectedPostBeginLedgers(claim);
    if (!postBeginLedgers) return conflict;

    const ledgers = task.budgetLedgers ?? [];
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
      const validationTask: TaskState = { ...task, stateVersion: attempt.receipt.postBeginTaskStateVersion };
      const validation = validateAttemptReconciliationReceiptV02(snapshot, reconciliationContext(claim, attempt, predecessor, snapshot, validationTask, control, predecessor.evidenceRefs));
      if (!validation.ok || !observedCommandAccountingMatches(claim, predecessor, ledgers)) return conflict;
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
    } else {
      const validation = validateAttemptReconciliationReceiptV02(snapshot, reconciliationContext(claim, attempt, predecessor, snapshot, task, control, predecessor.evidenceRefs));
      if (!validation.ok || !observedCommandAccountingMatches(claim, predecessor, ledgers)) return conflict;
      if (!taskMatchesAttempt(claim, task, false, claim.taskSnapshot.repositoryRevisionDigest)) return conflict;
    }

    const dispatchFact = isConfirmedDispatch(claim, attempt) ? { dispatchConfirmed: true as const } : {};
    if (claim.pendingSettlement === undefined) {
      await store.writeClaim(taskId, { ...claim, ...dispatchFact, pendingSettlement: binding });
    }
    if (plan) await plan.commit();
    if (nextTask) await store.writeTask(taskId, nextTask);
    await store.writeJson(store.statePath(taskId, `recon-${snapshot.reconciliationId}.json`), snapshot);
    await store.writeJson(store.statePath(taskId, `attempt-${attempt.receipt.attemptId}.json`), { ...attempt, ...dispatchFact, status: 'settled' } satisfies StoredAttemptV02);
    // settlementResult is the observed outcome this recovery settled; readSettledPatchAncestry
    // requires it to hand the verifier a validated execution receipt.
    await store.writeClaim(taskId, {
      ...clearPendingSettlement(claim),
      ...dispatchFact,
      status: 'settled',
      settlementResult: { outcome: 'settled', receiptId: predecessor.receiptId },
      settlement: binding,
    });
    await store.writeControl(taskId, {
      ...control,
      controlVersion: control.controlVersion + 1,
      activeClaimId: control.activeClaimId === snapshot.claimId ? null : control.activeClaimId,
    });
    return { outcome: 'settled', receiptId: snapshot.reconciliationId };
  });
}

export async function reconcileUncertain(
  store: StatePortStore,
  receipt: AttemptReconciliationReceiptV02,
  includePatchRevision?: boolean,
  evidenceStores?: EvidenceRevisionStoresV02,
): Promise<ReconciliationResultV02> {
  let snapshot: AttemptReconciliationReceiptV02;
  try {
    snapshot = structuredClone(receipt);
  } catch {
    return NEUTRAL_RECONCILIATION_RESULT_V02;
  }
  if (!snapshot || typeof snapshot !== 'object') return NEUTRAL_RECONCILIATION_RESULT_V02;
  const located = await store.findClaimTask(snapshot.claimId);
  if (!located) return NEUTRAL_RECONCILIATION_RESULT_V02;
  const taskId = located.taskId;
  return store.locked(taskId, async () => {
    const control = await store.readControl(taskId, DEFAULT_CONTROL);
    const replay = await replayUncertainOutcome(store, taskId, snapshot, control, includePatchRevision, evidenceStores);
    if (replay) return replay;
    const conflict: ReconciliationResultV02 = { outcome: 'conflict', receiptId: snapshot.reconciliationId };
    const binding = settlementBinding(snapshot);
    const predecessor = await store.readOutcome(taskId, snapshot.predecessorReceiptId);
    const claim = await store.readClaim(taskId, snapshot.claimId);
    const attempt = claim?.attemptId ? await store.readAttempt(taskId, claim.attemptId) : null;
    if (
      !isSafeStorageId(snapshot.reconciliationId) ||
      !predecessor ||
      predecessor.outcome !== 'uncertain' ||
      predecessor.receiptDigest !== snapshot.predecessorReceiptDigest ||
      !claim ||
      claim.status !== 'uncertain' ||
      claim.settlement !== undefined ||
      pendingBindingConflicts(claim, binding) ||
      claim.attemptId !== snapshot.attemptId ||
      !attempt ||
      attempt.status !== 'uncertain' ||
      attempt.outcomeReceiptId !== predecessor.receiptId ||
      control.epoch !== claim.receipt.epoch ||
      control.controlVersion !== snapshot.expectedCurrentControlVersion ||
      control.activeClaimId !== snapshot.claimId
    )
      return conflict;
    const task = await store.readTask(taskId);
    if (!task) return conflict;
    const disposition = (snapshot as unknown as Record<string, unknown>)['disposition'];
    const launchProof = hasLaunchProof(claim, attempt, predecessor);
    if (disposition === 'proven-not-dispatched' && launchProof) return conflict;
    const evidence = disposition === 'observed-and-accounted' ? await store.readRecovery(taskId, predecessor.receiptId) : null;
    const fence = await store.readFence(taskId, claim.receipt.claimId);
    if (!fence || (disposition === 'observed-and-accounted' && !evidence)) return conflict;
    if (fence.holdRef !== control.holdRef || control.mode === 'runnable') return { outcome: 'blocked', receiptId: snapshot.reconciliationId };
    if (evidence && !isValidRecoveryEvidence(evidence, claim)) return conflict;
    const postBeginLedgers = expectedPostBeginLedgers(claim);
    if (!postBeginLedgers) return conflict;

    const trustedEvidence = evidence ? [evidence.effectEvidenceRef, ...evidence.accountingEvidenceRefs] : fence.adapterEvidenceRefs;
    const isObservedPatch = disposition === 'observed-and-accounted' && isRepositoryPatch(claim.context);
    const validationTask: TaskState = isObservedPatch ? { ...task, stateVersion: attempt.receipt.postBeginTaskStateVersion } : task;
    const validation = validateAttemptReconciliationReceiptV02(
      snapshot,
      reconciliationContext(claim, attempt, predecessor, snapshot, validationTask, control, trustedEvidence, evidence ?? undefined, fence),
    );
    if (!validation.ok) return conflict;

    const ledgers = task.budgetLedgers ?? [];
    const baseRevision = claim.taskSnapshot.repositoryRevisionDigest;
    const repairPatch = isRepairPatch(claim.context);
    let staged = new Map<string, BudgetLedger>();
    let nextTask: TaskState | undefined;
    let plan: PatchInvalidationPlan | undefined;
    let settledRevision: string | undefined;

    if (isObservedPatch) {
      if (!evidence?.observedRevisionDigest || !evidence.invalidatedEvidence) return { outcome: 'blocked', receiptId: snapshot.reconciliationId };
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
        semanticDriftOutcome: 'blocked',
        postBeginLedgers,
      });
      if (checked.status === 'conflict') return conflict;
      if (checked.status === 'blocked') return { outcome: 'blocked', receiptId: snapshot.reconciliationId };
      if (checked.status === 'stage') {
        nextTask = checked.nextTask;
        plan = checked.plan;
      }
    } else if (claim.context.subjectKind === 'provider-request' || claim.context.action.kind === 'run_command') {
      const ledgerOp = disposition === 'observed-and-accounted' ? 'settle' : disposition === 'proven-not-dispatched' ? 'release' : null;
      if (!ledgerOp) return conflict;
      const usage = ledgerOp === 'settle' ? evidence?.observedUsage : undefined;
      if (ledgerOp === 'settle' && claim.context.subjectKind === 'provider-request' && !usage) return conflict;
      const postReconcileLedgers = expectedPostReconcileLedgers(claim, ledgerOp, usage);
      if (!postReconcileLedgers) return conflict;
      const checked = stageOrCheckExpectedLedgers(claim, ledgers, postBeginLedgers, postReconcileLedgers, ledgerOp, usage);
      if (checked.status === 'conflict') return conflict;
      if (checked.status === 'stage') {
        if (!taskMatchesAttempt(claim, task, false, baseRevision)) {
          return claim.context.subjectKind === 'repository-action' && disposition === 'observed-and-accounted' ? { outcome: 'blocked', receiptId: snapshot.reconciliationId } : conflict;
        }
        staged = checked.staged;
      } else if (!taskMatchesAttempt(claim, task, false, baseRevision)) {
        return conflict;
      }
    } else if (!equal(ledgers, postBeginLedgers) || !taskMatchesAttempt(claim, task, repairPatch, baseRevision)) {
      return conflict;
    }

    const dispatchFact = isConfirmedDispatch(claim, attempt) ? { dispatchConfirmed: true as const } : {};
    if (claim.pendingSettlement === undefined) {
      await store.writeClaim(taskId, { ...claim, ...dispatchFact, pendingSettlement: binding });
    }
    if (plan) await plan.commit();
    if (nextTask) await store.writeTask(taskId, nextTask);
    else if (staged.size) await store.writeTask(taskId, replaceLedgers(task, staged));
    await store.writeJson(store.statePath(taskId, `recon-${snapshot.reconciliationId}.json`), snapshot);
    await store.writeJson(store.statePath(taskId, `attempt-${attempt.receipt.attemptId}.json`), { ...attempt, ...dispatchFact, status: 'settled' } satisfies StoredAttemptV02);
    await store.writeClaim(taskId, { ...clearPendingSettlement(claim), ...dispatchFact, status: 'settled', settlement: binding });
    await store.writeControl(taskId, {
      ...control,
      controlVersion: control.controlVersion + 1,
      activeClaimId: control.activeClaimId === snapshot.claimId ? null : control.activeClaimId,
    });
    return { outcome: 'settled', receiptId: snapshot.reconciliationId, ...(includePatchRevision && settledRevision ? { observedRevisionDigest: settledRevision } : {}) };
  });
}

export async function closeUnattemptedClaim(store: StatePortStore, receipt: ClaimClosureReceiptV02, executionProfile?: ExecutionProfileSourceV02): Promise<ClaimClosureResultV02> {
  let snapshot: ClaimClosureReceiptV02;
  try {
    snapshot = structuredClone(receipt);
  } catch {
    return NEUTRAL_CLAIM_CLOSURE_RESULT_V02;
  }
  if (!snapshot || typeof snapshot !== 'object' || !isSafeStorageId(snapshot.taskId)) return NEUTRAL_CLAIM_CLOSURE_RESULT_V02;
  const taskId = snapshot.taskId;
  return store.locked(taskId, async () => {
    const refused: ClaimClosureResultV02 = { closed: false, receiptId: snapshot.receiptId };
    const control = await store.readControl(taskId, DEFAULT_CONTROL);
    const prior = isSafeStorageId(snapshot.receiptId) ? await store.readJson<ClaimClosureReceiptV02>(store.statePath(taskId, `closure-${snapshot.receiptId}.json`)) : null;
    if (prior) return equal(prior, snapshot) ? { closed: true, receiptId: snapshot.receiptId } : refused;
    const claim = await store.readClaim(taskId, snapshot.claimId);
    if (!claim) return refused;
    const fence = await store.readFence(taskId, snapshot.claimId);
    if (
      claim.status !== 'claimed' ||
      claim.attemptId ||
      control.activeClaimId !== snapshot.claimId ||
      !fence ||
      control.mode === 'runnable' ||
      !control.holdRef ||
      fence.holdRef !== control.holdRef ||
      snapshot.reason !== control.holdRef ||
      !equal(snapshot.fencedExecutorIdentity, fence.fencedExecutorIdentity) ||
      !equal(snapshot.unconsumedReservations, claim.receipt.reservationRefs)
    )
      return refused;
    const validationContext: ClaimClosureValidationContextV02 = {
      expectedTaskId: claim.receipt.taskId,
      expectedClaimId: claim.receipt.claimId,
      claim: { ...claim.receipt, hasCommittedAttempt: false },
      hasCommittedAttempt: false,
      expectedAdapterIdentity: fence.fencedExecutorIdentity.adapterIdentity,
      expectedMinFencingGeneration: fence.fencingGeneration,
      expectedFencedExecutorIdentity: fence.fencedExecutorIdentity,
    };
    if (!validateClaimClosureReceiptV02(snapshot, validationContext).ok) return refused;
    const task = await store.readTask(taskId);
    if (!task || !contextMatchesTask(claim.context, task, ownerExecutionProfile(executionProfile, task))) return refused;
    const staged = stageClaimReservations(claim.context, task.budgetLedgers ?? [], 'release', undefined, true);
    if (!staged) return refused;
    if (!isSafeStorageId(snapshot.receiptId)) return refused;
    await store.writeTask(taskId, replaceLedgers(task, staged));
    await store.writeJson(store.statePath(taskId, `closure-${snapshot.receiptId}.json`), snapshot);
    await store.writeClaim(taskId, { ...claim, status: 'closed' });
    await store.writeControl(taskId, {
      ...control,
      controlVersion: control.controlVersion + 1,
      activeClaimId: control.activeClaimId === snapshot.claimId ? null : control.activeClaimId,
    });
    return { closed: true, receiptId: snapshot.receiptId };
  });
}
