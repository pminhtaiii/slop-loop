/** Immutable pre-effect patch intent. Recovery always reopens the original owner claim. */
import { computeCanonicalSha256, validateRepositoryActionOutcomeReceiptV02 } from '../../contracts/foundation/uc03.ts';
import type { RepositoryActionOutcomeReceiptV02 } from '../../contracts/foundation/uc03.ts';
import type { PatchRecoveryIntentV02 } from '../../foundation/repository-types.ts';
import { isSafeStorageId } from '../store.ts';
import { equal } from './state-port-v02-admission.ts';
import type { StatePortStore } from './state-port-v02-storage.ts';
import { resolveAttemptTaskId } from './state-port-v02-journal.ts';
import type { ControlRecordV02, StoredAttemptV02, StoredClaimV02 } from './state-port-v02-types.ts';
import { outcomeContext } from './trusted-context.ts';

const digest = /^sha256:[0-9a-f]{64}$/u;

/** Validates a patch-intent record against its owning patch claim, attempt, digest, and receipt binding. */
export function validatePatchRecoveryIntentRecord(
  raw: unknown,
  claim: StoredClaimV02,
  attempt: StoredAttemptV02,
  attemptId: string,
  allowedClaimStatuses: readonly StoredClaimV02['status'][] = ['attempting', 'dispatched', 'uncertain'],
): PatchRecoveryIntentV02 | null {
  if (
    !allowedClaimStatuses.includes(claim.status) ||
    claim.context.subjectKind !== 'repository-action' ||
    claim.context.action.kind !== 'apply_patch' ||
    claim.attemptId !== attemptId ||
    attempt.claimId !== claim.receipt.claimId
  )
    return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const producerPid = record['producerPid'];
  if (
    Object.keys(record).length !== 4 ||
    typeof record['expectedRevision'] !== 'string' ||
    !digest.test(record['expectedRevision']) ||
    typeof producerPid !== 'number' ||
    !Number.isSafeInteger(producerPid) ||
    producerPid <= 0
  )
    return null;
  const body = { expectedRevision: record['expectedRevision'], outcome: record['outcome'], producerPid };
  if (record['intentDigest'] !== computeCanonicalSha256(body)) return null;
  const checked = validateRepositoryActionOutcomeReceiptV02(
    record['outcome'],
    outcomeContext(claim, attempt, { stateVersion: attempt.receipt.postBeginTaskStateVersion }, { controlVersion: attempt.receipt.postBeginControlVersion, epoch: attempt.receipt.epoch }),
  );
  if (!checked.ok || checked.value.outcome !== 'uncertain' || checked.value.attemptId !== attemptId) return null;
  return {
    admission: claim.context,
    claim: claim.receipt,
    attempt: attempt.receipt,
    outcome: checked.value,
    expectedRevision: record['expectedRevision'],
    producerPid,
  };
}

export async function readPatchRecoveryIntent(store: StatePortStore, taskId: string | undefined, attemptId: string): Promise<PatchRecoveryIntentV02 | null> {
  if (store.taskId !== undefined && taskId !== undefined && taskId !== store.taskId) return null;
  taskId ??= store.taskId ?? (await resolveAttemptTaskId(store, attemptId)) ?? undefined;
  if (!taskId || !isSafeStorageId(taskId) || !isSafeStorageId(attemptId)) return null;
  const attempt = await store.readAttempt(taskId, attemptId);
  const claim = attempt ? await store.readClaim(taskId, attempt.claimId) : null;
  if (!attempt || !claim) return null;
  const raw: unknown = await store.readJson(store.statePath(taskId, `patch-intent-${attemptId}.json`));
  return validatePatchRecoveryIntentRecord(raw, claim, attempt, attemptId);
}

export async function recordPatchRecoveryIntent(store: StatePortStore, initialControl: ControlRecordV02, outcome: RepositoryActionOutcomeReceiptV02, expectedRevision: string): Promise<boolean> {
  try {
    outcome = structuredClone(outcome);
  } catch {
    return false;
  }
  if (!outcome || !isSafeStorageId(outcome.claimId) || !isSafeStorageId(outcome.attemptId) || !digest.test(expectedRevision)) return false;
  const located = await store.findClaimTask(outcome.claimId);
  if (!located || (store.taskId !== undefined && located.taskId !== store.taskId)) return false;
  return store.locked(located.taskId, async () => {
    const control = await store.readControl(located.taskId, initialControl);
    const claim = await store.readClaim(located.taskId, outcome.claimId);
    const attempt = await store.readAttempt(located.taskId, outcome.attemptId);
    const task = await store.readTask(located.taskId);
    if (!claim || !attempt || !task || claim.context.subjectKind !== 'repository-action' || claim.context.action.kind !== 'apply_patch' || outcome.outcome !== 'uncertain') return false;
    if (
      claim.status !== 'attempting' ||
      attempt.status !== 'attempting' ||
      attempt.outcomeReceiptId ||
      control.activeClaimId !== outcome.claimId ||
      control.mode !== 'runnable' ||
      control.holdRef !== null
    )
      return false;
    const checked = validateRepositoryActionOutcomeReceiptV02(outcome, outcomeContext(claim, attempt, task, control));
    if (!checked.ok) return false;
    const path = store.statePath(located.taskId, `patch-intent-${outcome.attemptId}.json`);
    const body = { expectedRevision, outcome: checked.value, producerPid: process.pid };
    const next = { ...body, intentDigest: computeCanonicalSha256(body) };
    const prior: unknown = await store.readJson(path);
    if (prior !== null) return equal(prior, next);
    await store.writeJson(path, next);
    return true;
  });
}
