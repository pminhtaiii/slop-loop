/**
 * Outcome link discovery, interrupted tail completion, and replay helpers for UC-03 v0.2 (P-002).
 *
 * Detects single unambiguous persisted outcomes when link writes (`attempt-`, `claim`, `control.json`)
 * failed mid-transaction, refuses ambiguous or corrupted outcome sets fail-closed, and finishes
 * interrupted `recordOutcome` transactions without re-running effects or double-charging ledgers.
 */
import { readdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  validateAttemptOutcomeReceiptV02,
  validateProviderUsage,
  type AttemptOutcomeReceiptV02,
  type AttemptOutcomeValidationContextV02,
  type BudgetLedger,
  type OutcomeRecordResultV02,
  type TaskState,
} from '../../contracts/foundation/uc03.ts';
import { inspectPossibleLaunchEvidence } from '../../contracts/foundation/uc03/v02/provider-launch-evidence.ts';
import { isSafeStorageId } from '../store.ts';
import { equal, isDiagnosticPatch, isRepairPatch, isRepositoryPatch, taskMatchesAttempt } from './state-port-v02-admission.ts';
import { isRecord, parseJsonOrNull, type EvidenceRevisionStoresV02 } from './state-port-v02-evidence-intent.ts';
import { observedCommandAccountingMatches, providerSpecs } from './state-port-v02-ledgers.ts';
import { checkPriorSettledPatchBeforeOutcome, expectedPostBeginLedgers, expectedPostReconcileLedgers, stageOrCheckExpectedLedgers } from './state-port-v02-reconcile-predecessor.ts';
import { isConfirmedDispatch, type StatePortStore } from './state-port-v02-storage.ts';
import type { ControlRecordV02, StoredAttemptV02, StoredClaimV02 } from './state-port-v02-types.ts';
import { NEUTRAL_OUTCOME_RECORD_RESULT_V02 } from './state-port-v02-types.ts';

export type AttemptOutcomeFilesResult =
  { readonly status: 'absent' } | { readonly status: 'corrupt'; readonly reason: string } | { readonly status: 'single'; readonly receiptId: string; readonly outcome: AttemptOutcomeReceiptV02 };

export async function inspectAttemptOutcomeFiles(store: StatePortStore, taskId: string, claimId: string, attemptId: string): Promise<AttemptOutcomeFilesResult> {
  if (!isSafeStorageId(taskId) || !isSafeStorageId(claimId) || !isSafeStorageId(attemptId)) {
    return { status: 'absent' };
  }
  const names = await readdir(dirname(store.statePath(taskId, 'x'))).catch((err: unknown) => {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [] as string[];
    throw err;
  });
  const outcomeFiles = names.filter(name => name.startsWith('outcome-') && name.endsWith('.json') && isSafeStorageId(name.slice('outcome-'.length, -'.json'.length))).sort();
  const matches: { readonly fileReceiptId: string; readonly raw: Record<string, unknown> }[] = [];
  for (const name of outcomeFiles) {
    const fileReceiptId = name.slice('outcome-'.length, -'.json'.length);
    const text = await store.readText(store.statePath(taskId, name));
    if (text === null) continue;
    const raw = parseJsonOrNull(text);
    if (isRecord(raw) && raw['claimId'] === claimId && raw['attemptId'] === attemptId) {
      matches.push({ fileReceiptId, raw });
    }
  }
  if (matches.length === 0) return { status: 'absent' };
  if (matches.length > 1) return { status: 'corrupt', reason: 'multiple outcome receipts exist for attempt' };
  const match = matches[0];
  if (!match) return { status: 'absent' };
  if (match.raw['receiptId'] !== match.fileReceiptId) {
    return { status: 'corrupt', reason: 'outcome receiptId mismatches filename' };
  }
  return { status: 'single', receiptId: match.fileReceiptId, outcome: match.raw as unknown as AttemptOutcomeReceiptV02 };
}

export function expectedPreOutcomeControlVersion(claim: StoredClaimV02, attempt: StoredAttemptV02): number {
  return attempt.receipt.postBeginControlVersion + (isConfirmedDispatch(claim, attempt) ? 1 : 0);
}

export function canRecoverUnlinkedClaimControl(claim: StoredClaimV02, attempt: StoredAttemptV02, control: ControlRecordV02): boolean {
  if (claim.attemptId !== attempt.receipt.attemptId || control.epoch !== claim.receipt.epoch || control.activeClaimId !== claim.receipt.claimId) {
    return false;
  }
  const preOutcomeControl = expectedPreOutcomeControlVersion(claim, attempt);
  return control.mode === 'runnable' ? control.controlVersion === preOutcomeControl : control.controlVersion >= preOutcomeControl;
}

export function isFaultCUnclosedControl(claim: StoredClaimV02, attempt: StoredAttemptV02, control: ControlRecordV02, attemptId: string): boolean {
  return (
    attempt.status === 'settled' &&
    claim.status === 'settled' &&
    claim.attemptId === attemptId &&
    claim.settlement === undefined &&
    claim.settlementResult !== undefined &&
    attempt.outcomeReceiptId === claim.settlementResult.receiptId &&
    control.activeClaimId === claim.receipt.claimId &&
    control.epoch === claim.receipt.epoch
  );
}

export async function replayPredecessorLinked(store: StatePortStore, taskId: string, claimId: string, attempt: StoredAttemptV02, predecessorReceiptId: string): Promise<boolean> {
  if (attempt.outcomeReceiptId === predecessorReceiptId) return true;
  if (attempt.outcomeReceiptId !== undefined) return false;
  const files = await inspectAttemptOutcomeFiles(store, taskId, claimId, attempt.receipt.attemptId);
  return files.status === 'single' && files.receiptId === predecessorReceiptId;
}

export function isPartialReplayReady(
  claim: StoredClaimV02,
  attempt: StoredAttemptV02,
  control: ControlRecordV02,
  expectedControlVersion: number,
  expectedClaimId: string,
  expectedSettlement: { readonly reconciliationId: string; readonly receiptDigest: string },
  baseStatus: 'observed-unsettled' | 'uncertain',
  requireSettlementResult: boolean,
): boolean {
  if (control.epoch !== claim.receipt.epoch || control.controlVersion !== expectedControlVersion || control.activeClaimId !== expectedClaimId) {
    return false;
  }
  if (claim.status === 'settled' && claim.settlement !== undefined && (!requireSettlementResult || claim.settlementResult !== undefined) && attempt.status === 'settled') {
    return true;
  }
  if (claim.status === baseStatus && claim.settlement === undefined && (attempt.status === baseStatus || attempt.status === 'settled')) {
    return true;
  }
  const hasPending = equal(claim.pendingSettlement, expectedSettlement);
  if (!hasPending) return false;
  if (baseStatus === 'observed-unsettled' && isFaultCUnclosedControl(claim, attempt, control, attempt.receipt.attemptId)) {
    return true;
  }
  return (claim.status === 'attempting' || claim.status === 'dispatched') && (attempt.status === 'attempting' || attempt.status === 'dispatched');
}

function outcomeContextForClaim(claim: StoredClaimV02, attempt: StoredAttemptV02, task: TaskState, control: ControlRecordV02): AttemptOutcomeValidationContextV02 {
  return {
    trustedAdmission: claim.context,
    trustedClaim: claim.receipt,
    trustedAttempt: attempt.receipt,
    currentClaimStatus: claim.status === 'dispatched' || isConfirmedDispatch(claim, attempt) ? 'dispatched' : 'attempting',
    currentTaskStateVersion: task.stateVersion,
    currentControlVersion: control.controlVersion,
    currentEpoch: control.epoch,
  };
}

function isOutcomeTailComplete(snapshot: AttemptOutcomeReceiptV02, claim: StoredClaimV02, attempt: StoredAttemptV02, control: ControlRecordV02): boolean {
  if (attempt.outcomeReceiptId !== snapshot.receiptId || claim.attemptId !== attempt.receipt.attemptId) return false;
  if (claim.status === 'settled' && attempt.status === 'settled' && claim.settlement !== undefined) return true;
  if (snapshot.outcome === 'observed') {
    if (claim.status === 'settled' && attempt.status === 'settled' && claim.settlementResult?.receiptId === snapshot.receiptId && control.activeClaimId !== snapshot.claimId) {
      return true;
    }
    return claim.status === 'observed-unsettled' && attempt.status === 'observed-unsettled' && control.controlVersion > expectedPreOutcomeControlVersion(claim, attempt);
  }
  return claim.status === 'uncertain' && attempt.status === 'uncertain' && control.controlVersion > expectedPreOutcomeControlVersion(claim, attempt);
}

export async function finishOrReplayOutcome(options: {
  readonly store: StatePortStore;
  readonly taskId: string;
  readonly snapshot: AttemptOutcomeReceiptV02;
  readonly prior: AttemptOutcomeReceiptV02;
  readonly control: ControlRecordV02;
  readonly evidenceStores?: EvidenceRevisionStoresV02 | undefined;
}): Promise<OutcomeRecordResultV02> {
  const { store, taskId, snapshot, prior, control, evidenceStores } = options;
  if (!equal(prior, snapshot)) return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
  const claim = await store.readClaim(taskId, snapshot.claimId);
  const attempt = await store.readAttempt(taskId, snapshot.attemptId);
  if (!claim || !attempt || attempt.claimId !== snapshot.claimId || claim.attemptId !== attempt.receipt.attemptId || control.epoch !== claim.receipt.epoch) {
    return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
  }
  const files = await inspectAttemptOutcomeFiles(store, taskId, snapshot.claimId, snapshot.attemptId);
  if (files.status !== 'single' || files.receiptId !== snapshot.receiptId) return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
  if (attempt.outcomeReceiptId !== undefined && attempt.outcomeReceiptId !== snapshot.receiptId) return NEUTRAL_OUTCOME_RECORD_RESULT_V02;

  if (isOutcomeTailComplete(snapshot, claim, attempt, control)) {
    return { outcome: 'already-recorded', receiptId: snapshot.receiptId };
  }

  const task = await store.readTask(taskId);
  if (!task) return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
  const launchVerdict = inspectPossibleLaunchEvidence(claim.context, claim.receipt, attempt.receipt, snapshot);
  if (launchVerdict === 'malformed') return NEUTRAL_OUTCOME_RECORD_RESULT_V02;

  let isUnsettled = false;
  let pendingCommit: (() => Promise<void>) | undefined;
  let validationTask: TaskState = task;

  if (snapshot.outcome === 'uncertain') {
    if (claim.status === 'settled' || claim.status === 'observed-unsettled' || claim.status === 'closed') return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
    if (attempt.status === 'settled' || attempt.status === 'observed-unsettled') return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
    if (!validateAttemptOutcomeReceiptV02(snapshot, outcomeContextForClaim(claim, attempt, validationTask, control)).ok) return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
  } else if (snapshot.outcome === 'observed') {
    if (attempt.status === 'uncertain' || claim.status === 'uncertain' || claim.status === 'closed') return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
    if (snapshot.subjectKind === 'provider-request') {
      if (!snapshot.observedUsage || !validateProviderUsage(snapshot.observedUsage).ok) return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
      const postReconcile = expectedPostReconcileLedgers(claim, 'settle', snapshot.observedUsage);
      if (!postReconcile || !equal(task.budgetLedgers ?? [], postReconcile)) return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
      if (!validateAttemptOutcomeReceiptV02(snapshot, outcomeContextForClaim(claim, attempt, validationTask, control)).ok) return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
    } else if (snapshot.repositoryOperation === 'run-command') {
      const postReconcile = expectedPostReconcileLedgers(claim, 'settle');
      if (!postReconcile || !equal(task.budgetLedgers ?? [], postReconcile) || !observedCommandAccountingMatches(claim, snapshot, task.budgetLedgers ?? [])) {
        return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
      }
      if (!validateAttemptOutcomeReceiptV02(snapshot, outcomeContextForClaim(claim, attempt, validationTask, control)).ok) return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
      if (attempt.status === 'observed-unsettled' || claim.status === 'observed-unsettled') {
        isUnsettled = true;
      } else if (attempt.status !== 'settled' && claim.status !== 'settled') {
        isUnsettled = task.stateVersion !== attempt.receipt.postBeginTaskStateVersion || !taskMatchesAttempt(claim, task, false, claim.taskSnapshot.repositoryRevisionDigest);
      }
    } else if (isRepositoryPatch(claim.context)) {
      const repairPatch = isRepairPatch(claim.context);
      const diagnosticPatch = isDiagnosticPatch(claim.context);
      const transition = snapshot.proposedEffects.taskTransition;
      if (repairPatch && (transition.kind !== 'transition' || transition.fromNode !== 'Patch' || transition.toNode !== 'Verify')) return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
      if (diagnosticPatch && transition.kind !== 'none') return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
      const settledPatch = await checkPriorSettledPatchBeforeOutcome({ store, claim, attempt, task, snapshot, evidenceStores });
      if (settledPatch.status === 'conflict') return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
      if (settledPatch.status === 'already-written') {
        if (attempt.status === 'observed-unsettled' || claim.status === 'observed-unsettled') return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
        validationTask = { ...task, stateVersion: attempt.receipt.postBeginTaskStateVersion };
        if (!validateAttemptOutcomeReceiptV02(snapshot, outcomeContextForClaim(claim, attempt, validationTask, control)).ok) return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
        pendingCommit = settledPatch.pendingCommit;
      } else {
        if (attempt.status === 'settled' || claim.status === 'settled') return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
        if (!validateAttemptOutcomeReceiptV02(snapshot, outcomeContextForClaim(claim, attempt, validationTask, control)).ok) return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
        isUnsettled = true;
      }
    }
  } else {
    return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
  }

  if (pendingCommit) await pendingCommit();

  const dispatchFact = isConfirmedDispatch(claim, attempt) ? { dispatchConfirmed: true as const } : {};
  const launchFact = launchVerdict === 'present-valid' ? { possibleLaunch: true as const } : {};
  const attemptPath = store.statePath(taskId, `attempt-${attempt.receipt.attemptId}.json`);
  const preOutcomeControl = expectedPreOutcomeControlVersion(claim, attempt);

  if (snapshot.outcome === 'uncertain') {
    if (attempt.status !== 'uncertain' || attempt.outcomeReceiptId !== snapshot.receiptId) {
      await store.writeJson(attemptPath, { ...attempt, ...dispatchFact, ...launchFact, outcomeReceiptId: snapshot.receiptId, status: 'uncertain' } satisfies StoredAttemptV02);
    }
    if (claim.status !== 'uncertain') {
      await store.writeClaim(taskId, { ...claim, ...dispatchFact, ...launchFact, status: 'uncertain' });
    }
    if (control.controlVersion === preOutcomeControl) {
      await store.writeControl(taskId, { ...control, controlVersion: control.controlVersion + 1 });
    }
    return { outcome: 'uncertain', receiptId: snapshot.receiptId };
  }

  if (isUnsettled) {
    if (attempt.status !== 'observed-unsettled' || attempt.outcomeReceiptId !== snapshot.receiptId) {
      await store.writeJson(attemptPath, { ...attempt, ...dispatchFact, ...launchFact, outcomeReceiptId: snapshot.receiptId, status: 'observed-unsettled' } satisfies StoredAttemptV02);
    }
    if (claim.status !== 'observed-unsettled') {
      await store.writeClaim(taskId, { ...claim, ...dispatchFact, ...launchFact, status: 'observed-unsettled' });
    }
    if (control.controlVersion === preOutcomeControl) {
      await store.writeControl(taskId, { ...control, controlVersion: control.controlVersion + 1 });
    }
    return { outcome: 'recorded-unsettled', receiptId: snapshot.receiptId };
  }

  const settlement: OutcomeRecordResultV02 & { readonly outcome: 'settled' } = { outcome: 'settled', receiptId: snapshot.receiptId };
  if (attempt.status !== 'settled' || attempt.outcomeReceiptId !== snapshot.receiptId) {
    await store.writeJson(attemptPath, { ...attempt, ...dispatchFact, ...launchFact, outcomeReceiptId: snapshot.receiptId, status: 'settled' } satisfies StoredAttemptV02);
  }
  if (claim.status !== 'settled' || !equal(claim.settlementResult, settlement)) {
    await store.writeClaim(taskId, { ...claim, ...dispatchFact, ...launchFact, status: 'settled', settlementResult: settlement });
  }
  if (control.activeClaimId === snapshot.claimId || control.controlVersion === preOutcomeControl) {
    await store.writeControl(taskId, {
      ...control,
      controlVersion: control.controlVersion + 1,
      activeClaimId: control.activeClaimId === snapshot.claimId ? null : control.activeClaimId,
    });
  }
  return settlement;
}

export function resolveObservedOutcomeLedgers(
  claim: StoredClaimV02,
  ledgers: readonly BudgetLedger[],
  snapshot: AttemptOutcomeReceiptV02,
): { readonly status: 'conflict' } | { readonly status: 'already-written' } | { readonly status: 'stage'; readonly staged: Map<string, BudgetLedger> } {
  if (snapshot.outcome !== 'observed') return { status: 'stage', staged: new Map() };
  const isProvider = snapshot.subjectKind === 'provider-request';
  const isCmd = snapshot.subjectKind === 'repository-action' && snapshot.repositoryOperation === 'run-command';
  if (!isProvider && !isCmd) return { status: 'stage', staged: new Map() };
  const postBegin = expectedPostBeginLedgers(claim);
  if (!postBegin) return { status: 'conflict' };
  if (isProvider) {
    if (!snapshot.observedUsage || !validateProviderUsage(snapshot.observedUsage).ok) return { status: 'conflict' };
    const budgetRefs = claim.context.subjectKind === 'provider-request' ? claim.context.budgetRefs : [];
    const specs = providerSpecs(claim.context, postBegin);
    if (!specs || specs.some(spec => !budgetRefs.includes(spec.reservationId))) return { status: 'conflict' };
  }
  const usage = isProvider ? snapshot.observedUsage : undefined;
  const postReconcile = expectedPostReconcileLedgers(claim, 'settle', usage);
  if (!postReconcile) return { status: 'conflict' };
  return stageOrCheckExpectedLedgers(claim, ledgers, postBegin, postReconcile, 'settle', usage);
}
