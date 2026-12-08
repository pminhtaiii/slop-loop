/** Read-only, task-locked discovery of durable attempts. Observations confer no execution authority. */
import { readdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { computeCanonicalSha256, validateOpenOutcomeLookupV02 } from '../../contracts/foundation/uc03.ts';
import type { AdmissionContextV02, AdmissionTrustedContextV02, AttemptOutcomeReceiptV02, AttemptReceiptV02, ClaimReceiptV02, TaskState } from '../../contracts/foundation/uc03.ts';
import { isSafeStorageId } from '../store.ts';
import { actorPayloadDigest, authorityFor, contextMatchesTask, equal, isRepairPatch, taskMatchesAttempt } from './state-port-v02-admission.ts';
import { expectedPostBeginLedgers, expectedPostReconcileLedgers } from './state-port-v02-reconcile-predecessor.ts';
import { inspectAttemptOutcomeFiles } from './state-port-v02-outcome-links.ts';
import { CorruptRecordError, hasLaunchProof, validateControlRecord, type StatePortStore } from './state-port-v02-storage.ts';
import type { ControlRecordV02, StoredAttemptV02, StoredClaimV02 } from './state-port-v02-types.ts';

export interface InterruptedAttemptQueryV02 {
  readonly taskId: string;
  readonly runId: string;
  readonly workspaceId: string;
  readonly claimId: string;
  readonly attemptId: string;
  /** Optional exact caller expectation, including provider request/config/pricing identities. */
  readonly admission?: AdmissionContextV02;
}

export interface InterruptedAttemptObservationV02 {
  readonly admission: AdmissionContextV02;
  readonly trustedAdmission: AdmissionTrustedContextV02;
  readonly originalTask: TaskState;
  readonly task: TaskState;
  readonly claim: ClaimReceiptV02;
  readonly attempt: AttemptReceiptV02;
  readonly claimStatus: StoredClaimV02['status'];
  readonly attemptStatus: StoredAttemptV02['status'];
  readonly control: ControlRecordV02;
  readonly outcome: { readonly status: 'no-outcome' } | { readonly status: 'recorded-outcome'; readonly receipt: AttemptOutcomeReceiptV02 };
}

function matchesClaim(claim: StoredClaimV02, attempt: StoredAttemptV02): boolean {
  const { receipt, context } = claim;
  const reservations = context.subjectKind === 'repository-action' ? context.reservationRefs : [context.requestReservationReceipt, ...context.budgetRefs];
  return (
    receipt.claimDigest === computeCanonicalSha256({ ...receipt, claimDigest: undefined }) &&
    receipt.runId === context.runId &&
    receipt.taskId === context.taskId &&
    receipt.subjectKind === context.subjectKind &&
    receipt.planApplicability === context.planApplicability &&
    receipt.preClaimTaskStateVersion === context.expectedTaskStateVersion &&
    receipt.preClaimControlVersion === context.expectedControlVersion &&
    receipt.postClaimControlVersion === context.expectedControlVersion + 1 &&
    receipt.epoch === context.expectedEpoch &&
    equal(receipt.reservationRefs, reservations) &&
    attempt.receipt.preAttemptTaskStateVersion === receipt.preClaimTaskStateVersion &&
    attempt.receipt.preAttemptControlVersion === receipt.postClaimControlVersion &&
    attempt.receipt.executorIdentity.payloadDigest === actorPayloadDigest(context) &&
    equal(claim.authorityRef, authorityFor(context))
  );
}

async function readLocked(store: StatePortStore, query: InterruptedAttemptQueryV02): Promise<InterruptedAttemptObservationV02 | null> {
  const { taskId, claimId, attemptId } = query;
  const claim = await store.readClaim(taskId, claimId);
  const attempt = await store.readAttempt(taskId, attemptId);
  const task = await store.readTask(taskId);
  const controlText = await store.readText(store.statePath(taskId, 'control.json'));
  if (!claim || !attempt || !task || controlText === null) return null;
  const control = validateControlRecord(JSON.parse(controlText) as unknown);
  if (
    claim.attemptId !== attemptId ||
    attempt.claimId !== claimId ||
    claim.receipt.runId !== query.runId ||
    task.runId !== query.runId ||
    task.taskId !== taskId ||
    task.workspaceId !== query.workspaceId ||
    claim.taskSnapshot.workspaceId !== query.workspaceId ||
    (claim.context.subjectKind === 'repository-action' && claim.context.workspaceId !== query.workspaceId) ||
    (query.admission !== undefined && !equal(query.admission, claim.context)) ||
    !matchesClaim(claim, attempt) ||
    !contextMatchesTask(claim.context, claim.taskSnapshot, claim.trustedAdmissionContext.subjectKind === 'repository-action' ? claim.trustedAdmissionContext.executionProfile : undefined) ||
    task.stateVersion !== attempt.receipt.postBeginTaskStateVersion ||
    !taskMatchesAttempt(claim, task, isRepairPatch(claim.context)) ||
    control.activeClaimId !== claimId ||
    control.epoch !== claim.receipt.epoch ||
    !equal(control.activeAuthorityRef, claim.authorityRef) ||
    control.controlVersion < attempt.receipt.postBeginControlVersion ||
    claim.pendingSettlement !== undefined ||
    claim.settlement !== undefined ||
    claim.settlementResult !== undefined
  )
    return null;

  // The legacy scanner tolerates unrelated unreadable outcomes. Discovery cannot call those absence.
  for (const name of await readdir(dirname(store.statePath(taskId, 'x')))) {
    if (!name.startsWith('outcome-')) continue;
    if (!name.endsWith('.json') || !isSafeStorageId(name.slice('outcome-'.length, -5))) return null;
    const raw = await store.readJson<unknown>(store.statePath(taskId, name));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const value = raw as Record<string, unknown>;
    if (!isSafeStorageId(value['claimId']) || !isSafeStorageId(value['attemptId']) || value['receiptId'] !== name.slice('outcome-'.length, -5)) return null;
  }
  const files = await inspectAttemptOutcomeFiles(store, taskId, claimId, attemptId);
  if (files.status === 'corrupt') return null;
  let outcome: InterruptedAttemptObservationV02['outcome'];
  if (files.status === 'absent') {
    if (
      attempt.outcomeReceiptId !== undefined ||
      !equal(task.budgetLedgers ?? [], expectedPostBeginLedgers(claim)) ||
      (await store.readText(store.statePath(taskId, `link-outcome-${attemptId}.json`))) !== null ||
      !((claim.status === 'attempting' && attempt.status === 'attempting') || (claim.status === 'dispatched' && attempt.status === 'dispatched'))
    )
      return null;
    outcome = { status: 'no-outcome' };
  } else {
    if (attempt.outcomeReceiptId !== undefined && attempt.outcomeReceiptId !== files.receiptId) return null;
    const receipt = await store.readOutcome(taskId, files.receiptId);
    if (!receipt || (receipt.outcome !== 'observed' && receipt.outcome !== 'uncertain')) return null;
    const status = receipt.outcome === 'observed' ? 'observed-unsettled' : 'uncertain';
    const pending = (claim.status === 'attempting' && attempt.status === 'attempting') || (claim.status === 'dispatched' && attempt.status === 'dispatched');
    // The owner writes the uncertain attempt before its claim; only this exact receipt-bound prefix is legal.
    const uncertainTail =
      receipt.outcome === 'uncertain' && (claim.status === 'attempting' || claim.status === 'dispatched') && attempt.status === 'uncertain' && attempt.outcomeReceiptId === files.receiptId;
    if (!pending && !uncertainTail && (claim.status !== status || attempt.status !== status || attempt.outcomeReceiptId !== files.receiptId)) return null;
    const validated = validateOpenOutcomeLookupV02(
      { status, admission: claim.context, claim: claim.receipt, attempt: attempt.receipt, outcome: receipt },
      { expectedAttemptId: attemptId, currentControlVersion: control.controlVersion },
    );
    if (!validated.ok) return null;
    const launched = hasLaunchProof(claim, attempt, validated.value.outcome);
    if ((claim.possibleLaunch === true || attempt.possibleLaunch === true) && !launched) return null;
    const expectedLedgers =
      receipt.outcome === 'uncertain' ? expectedPostBeginLedgers(claim) : expectedPostReconcileLedgers(claim, 'settle', receipt.subjectKind === 'provider-request' ? receipt.observedUsage : undefined);
    if (!equal(task.budgetLedgers ?? [], expectedLedgers)) return null;
    outcome = { status: 'recorded-outcome', receipt: validated.value.outcome };
  }
  return structuredClone({
    admission: claim.context,
    trustedAdmission: claim.trustedAdmissionContext,
    originalTask: claim.taskSnapshot,
    task,
    claim: claim.receipt,
    attempt: attempt.receipt,
    claimStatus: claim.status,
    attemptStatus: attempt.status,
    control,
    outcome,
  });
}

/**
 * Returns detached observations of an open attempt, or null for missing, stale or corrupt facts.
 * Requires exact safe identities before IO. Acquires only the owner task lock; writes no data,
 * invents no receipt and never interprets absent dispatch confirmation as proof of no launch.
 * Unexpected storage/locking failures propagate rather than masquerading as absence.
 */
export async function readInterruptedAttempt(store: StatePortStore, request: InterruptedAttemptQueryV02): Promise<InterruptedAttemptObservationV02 | null> {
  let query: InterruptedAttemptQueryV02;
  try {
    query = structuredClone(request);
  } catch {
    return null;
  }
  if (
    !query ||
    typeof query !== 'object' ||
    Object.keys(query).some(key => !['taskId', 'runId', 'workspaceId', 'claimId', 'attemptId', 'admission'].includes(key)) ||
    ![query.taskId, query.runId, query.workspaceId, query.claimId, query.attemptId].every(isSafeStorageId) ||
    (store.taskId !== undefined && store.taskId !== query.taskId)
  )
    return null;
  try {
    return await store.locked(query.taskId, () => readLocked(store, query));
  } catch (error: unknown) {
    if (error instanceof CorruptRecordError || error instanceof SyntaxError) return null;
    throw error;
  }
}
