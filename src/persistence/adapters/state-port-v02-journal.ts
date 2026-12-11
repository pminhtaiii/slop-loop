/**
 * Read-side of the durable UC-03 v0.2 journal: one claim's durable facts, settled patch ancestry,
 * and the read-only journal snapshot the approval control validates against.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { validateOpenOutcomeLookupV02, validateRepositoryAdmissionV02, validateRepositoryExecutionReceiptV02 } from '../../contracts/foundation/uc03.ts';
import type {
  AttemptOutcomeReceiptV02,
  AttemptReceiptV02,
  AttemptReconciliationReceiptV02,
  ClaimClosureReceiptV02,
  ClaimReceiptV02,
  OpenOutcomeLookupV02,
  RepositoryExecutionReceiptV02,
  SettledPatchAncestryRequestV02,
  SettledPatchAncestryV02,
} from '../../contracts/foundation/uc03.ts';
import { inspectPossibleLaunchEvidence } from '../../contracts/foundation/uc03/v02/provider-launch-evidence.ts';
import { isSafeStorageId } from '../store.ts';
import { equal } from './state-port-v02-admission.ts';
import { canRecoverUnlinkedClaimControl, inspectAttemptOutcomeFiles, isFaultCUnclosedControl } from './state-port-v02-outcome-replay.ts';
import { CorruptRecordError, type StatePortStore } from './state-port-v02-storage.ts';
import type { ControlRecordV02, FenceProofV02, StoredAttemptV02, StoredClaimV02 } from './state-port-v02-types.ts';
import { SHA256 } from './state-port-v02-types.ts';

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
  return store.locked(taskId, () => readSettledPatchAncestryLocked(store, query));
}

/** Caller owns the existing strict task lock; reads only, never repairs a tail. */
export async function readSettledPatchAncestryLocked(store: StatePortStore, query: SettledPatchAncestryRequestV02): Promise<SettledPatchAncestryV02 | null> {
  const taskId = query.taskId;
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
}

const MAX_OPEN_OUTCOME_READ_PASSES = 16;

function yieldToEventLoop(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve));
}

function isStableNonOpen(claim: StoredClaimV02, attempt: StoredAttemptV02, control: ControlRecordV02, attemptId: string): boolean {
  if (claim.status === 'closed') return attempt.claimId === claim.receipt.claimId;
  if (attempt.status === 'settled' && claim.status === 'settled' && claim.attemptId === attemptId) {
    if (claim.settlement !== undefined) return true;
    return !isFaultCUnclosedControl(claim, attempt, control, attemptId);
  }
  return false;
}

export async function resolveAttemptTaskId(store: StatePortStore, attemptId: string): Promise<string | null> {
  if (!isSafeStorageId(attemptId)) return null;
  const attemptFile = `attempt-${attemptId}.json`;
  if (store.taskId !== undefined) {
    if (!isSafeStorageId(store.taskId)) return null;
    return existsSync(store.statePath(store.taskId, attemptFile)) ? store.taskId : null;
  }
  let taskIds: string[];
  try {
    taskIds = await readdir(store.store.claimDir);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  const matches = taskIds.filter(id => isSafeStorageId(id) && existsSync(store.statePath(id, attemptFile)));
  return matches.length === 1 ? (matches[0] ?? null) : null;
}

/**
 * Lock-free optimistic lookup of an open (`observed-unsettled` or `uncertain`) attempt outcome.
 * Never acquires `store.locked(taskId)`; bounds torn-window retries and validates the snapshot.
 */
export async function readOpenOutcome(store: StatePortStore, initialControl: ControlRecordV02, attemptId: string): Promise<OpenOutcomeLookupV02 | null> {
  const taskId = await resolveAttemptTaskId(store, attemptId);
  if (!taskId) return null;
  for (let pass = 0; pass < MAX_OPEN_OUTCOME_READ_PASSES; pass += 1) {
    const controlBefore = await store.readControl(taskId, initialControl);
    const attemptBefore = await store.readAttempt(taskId, attemptId);
    if (!attemptBefore) return null;
    const claimBefore = await store.readClaim(taskId, attemptBefore.claimId);
    if (!claimBefore) {
      if (pass < MAX_OPEN_OUTCOME_READ_PASSES - 1) {
        await yieldToEventLoop();
        continue;
      }
      return null;
    }
    const isStableSnapshot = (controlAfter: ControlRecordV02, attemptAfter: StoredAttemptV02 | null, claimAfter: StoredClaimV02 | null): boolean =>
      equal(controlBefore, controlAfter) &&
      attemptAfter?.status === attemptBefore.status &&
      attemptAfter.outcomeReceiptId === attemptBefore.outcomeReceiptId &&
      claimAfter?.status === claimBefore.status &&
      claimAfter.attemptId === claimBefore.attemptId;

    if (isStableNonOpen(claimBefore, attemptBefore, controlBefore, attemptId)) {
      const controlAfter = await store.readControl(taskId, initialControl);
      const attemptAfter = await store.readAttempt(taskId, attemptId);
      const claimAfter = await store.readClaim(taskId, attemptBefore.claimId);
      if (isStableSnapshot(controlAfter, attemptAfter, claimAfter)) return null;
      await yieldToEventLoop();
      continue;
    }

    const stablePending =
      (claimBefore.status === 'attempting' && (attemptBefore.status === 'attempting' || attemptBefore.status === 'dispatched')) ||
      (claimBefore.status === 'dispatched' && attemptBefore.status === 'dispatched');

    let lookupStatus: 'observed-unsettled' | 'uncertain' | undefined;
    let outcomeReceiptId = attemptBefore.outcomeReceiptId;
    let outcome: AttemptOutcomeReceiptV02 | null = null;

    if (stablePending && outcomeReceiptId === undefined && claimBefore.attemptId === attemptId) {
      const orphan = await inspectAttemptOutcomeFiles(store, taskId, claimBefore.receipt.claimId, attemptId);
      if (orphan.status === 'absent') {
        const controlAfter = await store.readControl(taskId, initialControl);
        const attemptAfter = await store.readAttempt(taskId, attemptId);
        const claimAfter = await store.readClaim(taskId, attemptBefore.claimId);
        if (isStableSnapshot(controlAfter, attemptAfter, claimAfter)) return null;
        await yieldToEventLoop();
        continue;
      }
      if (orphan.status === 'corrupt') {
        if (pass < MAX_OPEN_OUTCOME_READ_PASSES - 1) {
          await yieldToEventLoop();
          continue;
        }
        throw new CorruptRecordError(`Corrupted UC-03 open outcome state: ${orphan.reason}`);
      }
      outcomeReceiptId = orphan.receiptId;
      outcome = await store.readOutcome(taskId, outcomeReceiptId);
      const claimAfter = await store.readClaim(taskId, attemptBefore.claimId);
      const attemptAfter = await store.readAttempt(taskId, attemptId);
      const controlAfter = await store.readControl(taskId, initialControl);
      if (!isStableSnapshot(controlAfter, attemptAfter, claimAfter)) {
        if (pass < MAX_OPEN_OUTCOME_READ_PASSES - 1) {
          await yieldToEventLoop();
          continue;
        }
        return null;
      }
      if (!outcome) throw new CorruptRecordError('Corrupted UC-03 outcome record: missing referenced outcome receipt');
      if (outcome.outcome !== 'observed' && outcome.outcome !== 'uncertain') {
        throw new CorruptRecordError('Corrupted UC-03 open outcome record: unsupported outcome status');
      }
      lookupStatus = outcome.outcome === 'observed' ? 'observed-unsettled' : 'uncertain';
    } else {
      if (outcomeReceiptId !== undefined && claimBefore.attemptId === attemptId) {
        if ((attemptBefore.status === 'observed-unsettled' || attemptBefore.status === 'uncertain') && claimBefore.status === attemptBefore.status) {
          lookupStatus = attemptBefore.status;
        } else if (
          (claimBefore.status === 'attempting' || claimBefore.status === 'dispatched') &&
          (attemptBefore.status === 'settled' || attemptBefore.status === 'observed-unsettled' || attemptBefore.status === 'uncertain') &&
          canRecoverUnlinkedClaimControl(claimBefore, attemptBefore, controlBefore)
        ) {
          lookupStatus = attemptBefore.status === 'uncertain' ? 'uncertain' : 'observed-unsettled';
        } else if (isFaultCUnclosedControl(claimBefore, attemptBefore, controlBefore, attemptId)) {
          lookupStatus = 'observed-unsettled';
        }
      }
      if (!lookupStatus || outcomeReceiptId === undefined) {
        if (pass < MAX_OPEN_OUTCOME_READ_PASSES - 1) {
          await yieldToEventLoop();
          continue;
        }
        throw new CorruptRecordError('Corrupted UC-03 open outcome state: mismatched claim and attempt status');
      }
      outcome = await store.readOutcome(taskId, outcomeReceiptId);
      const claimAfter = await store.readClaim(taskId, attemptBefore.claimId);
      const attemptAfter = await store.readAttempt(taskId, attemptId);
      const controlAfter = await store.readControl(taskId, initialControl);
      if (!isStableSnapshot(controlAfter, attemptAfter, claimAfter)) {
        if (pass < MAX_OPEN_OUTCOME_READ_PASSES - 1) {
          await yieldToEventLoop();
          continue;
        }
        return null;
      }
      if (!outcome) throw new CorruptRecordError('Corrupted UC-03 outcome record: missing referenced outcome receipt');
      const files = await inspectAttemptOutcomeFiles(store, taskId, claimBefore.receipt.claimId, attemptId);
      if (files.status !== 'single' || files.receiptId !== outcomeReceiptId) {
        throw new CorruptRecordError('Corrupted UC-03 open outcome state: ambiguous or mismatched outcome receipts');
      }
    }

    if (inspectPossibleLaunchEvidence(claimBefore.context, claimBefore.receipt, attemptBefore.receipt, outcome) === 'malformed') {
      throw new CorruptRecordError('Corrupted UC-03 outcome record: malformed possible-launch evidence');
    }
    const validated = validateOpenOutcomeLookupV02(
      {
        status: lookupStatus,
        admission: claimBefore.context,
        claim: claimBefore.receipt,
        attempt: attemptBefore.receipt,
        outcome,
      },
      { expectedAttemptId: attemptId, currentControlVersion: controlBefore.controlVersion },
    );
    if (!validated.ok || validated.value.outcome.receiptId !== outcomeReceiptId) {
      throw new CorruptRecordError(`Corrupted UC-03 open outcome lookup: ${validated.ok ? 'outcome receiptId mismatch' : validated.errors.map(error => error.message).join(', ')}`);
    }
    return structuredClone(validated.value);
  }
  return null;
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
