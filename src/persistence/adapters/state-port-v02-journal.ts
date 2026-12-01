/**
 * Read-side of the durable UC-03 v0.2 journal: one claim's durable facts, settled patch ancestry,
 * and the read-only journal snapshot the approval control validates against.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { validateAttemptOutcomeReceiptV02, validateRepositoryAdmissionV02, validateRepositoryExecutionReceiptV02 } from '../../contracts/foundation/uc03.ts';
import type {
  AttemptOutcomeReceiptV02,
  AttemptOutcomeValidationContextV02,
  AttemptReceiptV02,
  AttemptReconciliationReceiptV02,
  ClaimClosureReceiptV02,
  ClaimReceiptV02,
  OpenOutcomeLookupV02,
  RepositoryExecutionReceiptV02,
  SettledPatchAncestryRequestV02,
  SettledPatchAncestryV02,
  TaskState,
} from '../../contracts/foundation/uc03.ts';
import { isSafeStorageId } from '../store.ts';
import { isDiagnosticPatch, isRepairPatch, taskMatchesAttempt } from './state-port-v02-admission.ts';
import type { StatePortStore } from './state-port-v02-storage.ts';
import type { ControlRecordV02, FenceProofV02, StoredAttemptV02, StoredClaimV02 } from './state-port-v02-types.ts';
import { DEFAULT_CONTROL, isAtRestChainPair, isOpenClaimStatus, SHA256 } from './state-port-v02-types.ts';

export interface JournalOptions {
  readonly store: StatePortStore;
  readonly initialControl: ControlRecordV02;
}

/**
 * Durable facts of one claim, for the attempt-start recovery query. Returns null when the claim is
 * absent or belongs to another task; every field is read from the store, none is inferred.
 */
export async function readClaimState(
  store: StatePortStore,
  claimId: string,
): Promise<{
  readonly taskId: string;
  readonly claim: ClaimReceiptV02;
  readonly status: StoredClaimV02['status'];
  readonly attempt: AttemptReceiptV02 | null;
  readonly fence: FenceProofV02 | null;
  readonly closure: ClaimClosureReceiptV02 | null;
} | null> {
  if (!isSafeStorageId(claimId)) return null;
  const located = await store.findClaimTask(claimId);
  if (!located) return null;
  const { taskId, claim } = located;
  const attempt = claim.attemptId ? await store.readAttempt(taskId, claim.attemptId) : null;
  const fence = await store.readFence(taskId, claimId);
  let closure: ClaimClosureReceiptV02 | null = null;
  for (const name of await readdir(dirname(store.statePath(taskId, 'x'))).catch(() => [] as string[])) {
    if (!name.startsWith('closure-') || !name.endsWith('.json')) continue;
    const candidate = await store.readJson<ClaimClosureReceiptV02>(store.statePath(taskId, name));
    if (candidate?.claimId === claimId) closure = candidate;
  }
  return structuredClone({ taskId, claim: claim.receipt, status: claim.status, attempt: attempt?.receipt ?? null, fence, closure });
}

export async function readSettledPatchAncestry(store: StatePortStore, request: SettledPatchAncestryRequestV02): Promise<SettledPatchAncestryV02 | null> {
  let query: SettledPatchAncestryRequestV02;
  try {
    query = structuredClone(request);
  } catch {
    return null;
  }
  if (!query.taskId || !query.runId || !SHA256.test(query.resultingRepositoryRevisionDigest) || !isSafeStorageId(query.taskId)) return null;
  const taskId = query.taskId;
  return store.locked(taskId, async () => {
    let files: string[];
    try {
      files = await readdir(store.taskDir(taskId));
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
    const matches: SettledPatchAncestryV02[] = [];
    for (const file of files.filter(item => item.endsWith('.json')).sort()) {
      const claimId = file.slice(0, -'.json'.length);
      const claim = await store.readClaim(taskId, claimId);
      if (
        !claim ||
        claim.status !== 'settled' ||
        !claim.attemptId ||
        claim.receipt.taskId !== query.taskId ||
        claim.receipt.runId !== query.runId ||
        claim.context.subjectKind !== 'repository-action' ||
        (claim.context.runnableNode !== 'Patch' && claim.context.runnableNode !== 'Repair') ||
        claim.context.planApplicability !== 'approved-plan' ||
        claim.context.action.kind !== 'apply_patch' ||
        claim.trustedAdmissionContext.subjectKind !== 'repository-action' ||
        !claim.settlementResult
      )
        continue;
      const attempt = await store.readAttempt(taskId, claim.attemptId);
      const outcome = attempt?.outcomeReceiptId ? await store.readOutcome(taskId, attempt.outcomeReceiptId) : null;
      if (
        !attempt ||
        attempt.status !== 'settled' ||
        !outcome ||
        outcome.subjectKind !== 'repository-action' ||
        outcome.outcome !== 'observed' ||
        outcome.observedResultRevisionDigest !== query.resultingRepositoryRevisionDigest ||
        outcome.claimId !== claim.receipt.claimId ||
        outcome.attemptId !== attempt.receipt.attemptId ||
        claim.settlementResult.receiptId !== outcome.receiptId
      )
        continue;
      const admission = validateRepositoryAdmissionV02(claim.context, claim.trustedAdmissionContext);
      const execution: RepositoryExecutionReceiptV02 = { claim: claim.receipt, attempt: attempt.receipt, outcome, settlement: claim.settlementResult };
      if (!admission.ok || !validateRepositoryExecutionReceiptV02(execution, claim.context).ok) continue;
      matches.push({
        admissionContext: structuredClone(claim.context),
        trustedAdmissionContext: structuredClone(claim.trustedAdmissionContext),
        claim: structuredClone(claim.receipt),
        attempt: structuredClone(attempt.receipt),
        outcome: structuredClone(outcome),
        settlement: structuredClone(claim.settlementResult),
        originalTaskState: structuredClone(claim.taskSnapshot),
        originalAuthorityRef: structuredClone(claim.authorityRef),
      });
    }
    return matches.length === 1 ? structuredClone(matches[0] ?? null) : null;
  });
}

/**
 * Read-only 17-key JournalSnapshotV02 over the durable task, the shape
 * ControlledRepositoryReader and createApprovalControlV02 validate.
 *
 * Synchronous on purpose: RepositoryTaskControlReadPortV02 is called between filesystem
 * reads as the read hold, so a cached copy would let a mid-read pause go unseen.
 *
 * shortcut: no publication or control-event log is persisted, so authorityPublications is
 * empty and controlEventRefs holds only the current holdRef. Add both when a real closure
 * path needs them.
 */
export function getJournalSnapshot(options: JournalOptions, taskId: string): unknown {
  const { store } = options;
  if (!isSafeStorageId(taskId)) return null;
  const read = <T>(path: string): T | null => {
    try {
      return JSON.parse(readFileSync(path, 'utf8')) as T;
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  };
  const listDir = (dir: string): string[] => {
    try {
      return readdirSync(dir);
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
  };
  const names = listDir(store.taskDir(taskId));
  // Prefixed records (attempts, outcomes, fences, ...) live under v02/, not beside the claim files.
  const stateNames = listDir(dirname(store.statePath(taskId, 'x')));
  const ids = (prefix: string): string[] =>
    stateNames.filter(name => name.startsWith(prefix) && name.endsWith('.json') && isSafeStorageId(name.slice(prefix.length, -'.json'.length))).map(name => name.slice(prefix.length, -'.json'.length));
  const all = <T>(prefix: string): T[] =>
    ids(prefix)
      .map(id => read<T>(store.statePath(taskId, `${prefix}${id}.json`)))
      .filter((value): value is T => value !== null);

  const control = read<ControlRecordV02>(store.statePath(taskId, 'control.json')) ?? options.initialControl;
  const claims = names
    .filter(name => name.endsWith('.json'))
    .map(name => read<StoredClaimV02>(join(store.taskDir(taskId), name)))
    .filter((claim): claim is StoredClaimV02 => claim !== null);
  const fences = all<FenceProofV02>('fence-');

  return {
    controlVersion: control.controlVersion,
    epoch: control.epoch,
    mode: control.mode,
    holdRef: control.holdRef,
    holdEventDigest: control.holdRef ? control.holdEventDigest : null,
    activeClaimId: control.activeClaimId,
    activeAuthorityRef: control.activeAuthorityRef,
    claims: claims.map(claim => ({ claimId: claim.receipt.claimId, status: claim.status, attemptId: claim.attemptId ?? null })),
    attempts: all<StoredAttemptV02>('attempt-').map(attempt => ({
      attemptId: attempt.receipt.attemptId,
      claimId: attempt.claimId,
      status: attempt.status,
      outcomeReceiptId: attempt.outcomeReceiptId ?? null,
    })),
    outcomes: all<AttemptOutcomeReceiptV02>('outcome-').map(receipt => ({
      receiptId: receipt.receiptId,
      claimId: receipt.claimId,
      attemptId: receipt.attemptId,
      outcome: receipt.outcome,
      receiptDigest: receipt.receiptDigest,
    })),
    reconciliations: all<AttemptReconciliationReceiptV02>('recon-').map(receipt => ({
      reconciliationId: receipt.reconciliationId,
      claimId: receipt.claimId,
      attemptId: receipt.attemptId,
      predecessorReceiptId: receipt.predecessorReceiptId,
      receiptDigest: receipt.reconciliationDigest,
    })),
    closures: all<ClaimClosureReceiptV02>('closure-').map(receipt => ({ receiptId: receipt.receiptId, claimId: receipt.claimId, receiptDigest: receipt.receiptDigest })),
    authorityPublications: [],
    controlEventRefs: control.holdRef ? [control.holdRef] : [],
    fenceProofs: fences.map(proof => ({
      claimId: proof.claimId,
      proofRef: proof.proofRef,
      fencingGeneration: proof.fencingGeneration,
      holdRef: proof.holdRef,
      controlVersion: proof.controlVersion,
      epoch: proof.epoch,
    })),
    recoveryEvidencePredecessorReceiptIds: ids('recovery-'),
    fencedIncarnations: fences
      .map(proof => `${proof.recipientIdentity.adapterIdentity}\u0000${proof.recipientIdentity.processIncarnation}`)
      .filter((key, index, all) => all.indexOf(key) === index)
      .sort(),
  };
}

/**
 * Decision 2 (2026-11-30): the read-only lookup a fresh receiver uses to finish observed-outcome
 * recovery. It returns the task's open claim, its attempt and the exact stored outcome receipt, all
 * re-validated against the journal. A missing, closed or unattempted chain, or a stored outcome
 * receipt that fails validation, is `absent` (nothing to recover). A malformed task, control, claim or
 * attempt record rejects with the storage corruption error. Nothing is written or re-executed.
 *
 * Never takes the task lock: a reader holding it made a concurrent settlement of the same task fail
 * as busy. Instead the chain is read optimistically and accepted only when the control head did not
 * move and `(claim.status, attempt.status, hasOutcome)` is an at-rest pair — every multi-record
 * writer commits outcome, attempt and claim in order before control, so any mid-write mismatch
 * retries under the bounded retry. When the bound runs out only this lookup throws, never a writer.
 */
const LOOKUP_RETRIES = 50;
const LOOKUP_DELAY_MS = 20;

interface OpenChainRead {
  readonly value: OpenOutcomeLookupV02;
  readonly consistent: boolean;
  readonly interruptedOutcome?: OpenOutcomeLookupV02 | undefined;
}

export async function readOpenOutcome(store: StatePortStore, taskId: string): Promise<OpenOutcomeLookupV02> {
  if (!isSafeStorageId(taskId)) return { outcome: 'absent' };
  for (let attempt = 0; ; attempt++) {
    const resolveInterrupted = attempt >= LOOKUP_RETRIES;
    const before = await store.readControl(taskId, DEFAULT_CONTROL);
    const read = await readOpenChain(store, taskId, before, resolveInterrupted);
    const after = await store.readControl(taskId, DEFAULT_CONTROL);
    if (read.consistent && before.controlVersion === after.controlVersion) return read.value;
    if (resolveInterrupted) {
      if (read.interruptedOutcome !== undefined && before.controlVersion === after.controlVersion) return read.interruptedOutcome;
      throw new Error(`UC-03 open-outcome lookup gave up after ${LOOKUP_RETRIES} retries: task ${taskId} kept changing`);
    }
    await new Promise<void>(resolve => setTimeout(resolve, LOOKUP_DELAY_MS));
  }
}

/** One optimistic chain read. `consistent` is false when a multi-file write is observable in flight. */
async function readOpenChain(store: StatePortStore, taskId: string, control: ControlRecordV02, resolveInterrupted: boolean): Promise<OpenChainRead> {
  const value = <T extends OpenOutcomeLookupV02>(val: T): OpenChainRead => ({ value: val, consistent: true });
  const task = await store.readTask(taskId);
  if (!task) return value({ outcome: 'absent' });
  const claimId = control.activeClaimId;
  if (!claimId) return value({ outcome: 'absent' });
  const claim = await store.readClaim(taskId, claimId);
  if (!claim) return value({ outcome: 'absent' });
  const attempt = claim.attemptId !== undefined ? await store.readAttempt(taskId, claim.attemptId) : null;
  const hasOutcome = attempt !== null && attempt.outcomeReceiptId !== undefined && attempt.outcomeReceiptId !== null;
  // Reject any non-at-rest tuple (for example attempt re-marked ahead of its claim in recordOutcome
  // or reconcilers) as in-flight so the bounded retry re-reads after the writer finishes.
  if (!isAtRestChainPair(claim.status, attempt?.status ?? null, hasOutcome)) {
    if (resolveInterrupted && claim.status === 'attempting' && attempt && attempt.outcomeReceiptId) {
      if (attempt.status === 'settled') return { value: { outcome: 'absent' }, consistent: false, interruptedOutcome: { outcome: 'absent' } };
      if (attempt.status === 'uncertain' || attempt.status === 'observed-unsettled') {
        return {
          value: { outcome: 'absent' },
          consistent: false,
          interruptedOutcome: await resolveStoredOpenOutcome(store, taskId, claim, attempt, task),
        };
      }
    }
    return { value: { outcome: 'absent' }, consistent: false };
  }
  // Amendment §5: only an open at-rest claim is recoverable; `settled` and `closed` yield `absent`.
  if (!isOpenClaimStatus(claim.status) || !attempt || !attempt.outcomeReceiptId) return value({ outcome: 'absent' });
  return value(await resolveStoredOpenOutcome(store, taskId, claim, attempt, task));
}

async function resolveStoredOpenOutcome(store: StatePortStore, taskId: string, claim: StoredClaimV02, attempt: StoredAttemptV02, task: TaskState): Promise<OpenOutcomeLookupV02> {
  if (!attempt.outcomeReceiptId) return { outcome: 'absent' };
  const outcomeReceipt = await store.readOutcome(taskId, attempt.outcomeReceiptId);
  if (!outcomeReceipt || outcomeReceipt.receiptId !== attempt.outcomeReceiptId) return { outcome: 'absent' };
  const context: AttemptOutcomeValidationContextV02 = {
    trustedAdmission: claim.context,
    trustedClaim: claim.receipt,
    trustedAttempt: attempt.receipt,
    currentClaimStatus: 'attempting',
    currentTaskStateVersion: attempt.receipt.postBeginTaskStateVersion,
    currentControlVersion: attempt.receipt.postBeginControlVersion,
    currentEpoch: claim.receipt.epoch,
  };
  // A stored receipt that no longer validates is not a recoverable predecessor.
  if (!validateAttemptOutcomeReceiptV02(outcomeReceipt, context).ok) return { outcome: 'absent' };
  const repairPatch = isRepairPatch(claim.context);
  const expectedRevision =
    (claim.status === 'observed-unsettled' || attempt.status === 'observed-unsettled') &&
    (repairPatch || isDiagnosticPatch(claim.context)) &&
    outcomeReceipt.outcome === 'observed' &&
    outcomeReceipt.subjectKind === 'repository-action' &&
    outcomeReceipt.observedResultRevisionDigest
      ? outcomeReceipt.observedResultRevisionDigest
      : claim.taskSnapshot.repositoryRevisionDigest;
  // The begun attempt already advanced the task, so the binding is the attempt-semantic one.
  if (!taskMatchesAttempt(claim, task, repairPatch, expectedRevision)) return { outcome: 'absent' };
  return {
    outcome: 'committed',
    admission: structuredClone(claim.context),
    claim: structuredClone(claim.receipt),
    attempt: structuredClone(attempt.receipt),
    outcomeReceipt: structuredClone(outcomeReceipt),
  };
}
