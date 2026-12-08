/**
 * Storage primitives for the durable UC-03 v0.2 state port: the on-disk layout, atomic JSON
 * reads/writes, the per-task lock, and the per-record accessors.
 */
import { readdir, readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { authorityRefV02, fenceProofV02, isDigestV02, journalClaimV02 } from '../../approvals/control-v02.ts';
import { inspectPossibleLaunchEvidence } from '../../contracts/foundation/uc03/v02/provider-launch-evidence.ts';
import { validateAdmissionV02, validateAttemptReceiptV02, validateTaskState } from '../../contracts/foundation/uc03.ts';
import type { AttemptOutcomeReceiptV02, AttemptReconciliationReceiptV02, TaskState } from '../../contracts/foundation/uc03.ts';
import { atomicWrite, isSafeStorageId, type DurableStore } from '../store.ts';
import { isProcessAlive } from '../lock.ts';
import type { ControlRecordV02, FenceProofV02, RecoveryEvidenceV02, StoredAttemptV02, StoredClaimV02, TaskControlModeV02 } from './state-port-v02-types.ts';
import { CONTROL_MODES } from './state-port-v02-types.ts';
import { isRepairPatch } from './state-port-v02-admission.ts';

const CLAIM_STATUSES: readonly StoredClaimV02['status'][] = ['claimed', 'attempting', 'dispatched', 'settled', 'uncertain', 'observed-unsettled', 'closed'];
const ATTEMPT_STATUSES: readonly StoredAttemptV02['status'][] = ['attempting', 'dispatched', 'settled', 'uncertain', 'observed-unsettled'];
/** Finite task-lock acquisition budget and poll interval, matching the store's bounded retry defaults. */
const TASK_LOCK_WAIT_MS = 1_000;
const TASK_LOCK_DELAY_MS = 20;

/** A present record the canonical validators reject. Kept distinct from an I/O failure so a reader can treat it as absence where the contract says so. */
export class CorruptRecordError extends Error {}

function corrupt(kind: string, messages: readonly string[]): never {
  throw new CorruptRecordError(`Corrupted UC-03 ${kind}: ${messages.join(', ')}`);
}

/** True whenever persisted records prove dispatch launch confirmation occurred (private fact or active `'dispatched'` status). */
export function isConfirmedDispatch(claim: StoredClaimV02, attempt?: StoredAttemptV02 | null): boolean {
  return claim.dispatchConfirmed === true || claim.status === 'dispatched' || attempt?.dispatchConfirmed === true || attempt?.status === 'dispatched';
}

/** True whenever persisted records prove launch was confirmed or possibly attempted; throws CorruptRecordError if launch evidence is malformed. */
export function hasLaunchProof(claim: StoredClaimV02, attempt?: StoredAttemptV02 | null, outcome?: AttemptOutcomeReceiptV02 | null): boolean {
  const verdict = attempt && outcome ? inspectPossibleLaunchEvidence(claim.context, claim.receipt, attempt.receipt, outcome) : 'absent';
  if (verdict === 'malformed') corrupt('outcome record', ['malformed possible-launch evidence']);
  const possible = claim.possibleLaunch === true || attempt?.possibleLaunch === true;
  if (possible && outcome && verdict !== 'present-valid') corrupt('outcome record', ['missing or mismatched possible-launch evidence']);
  return isConfirmedDispatch(claim, attempt) || possible || verdict === 'present-valid';
}

/** A present control head is authoritative: a bad shape must fail closed, not silently widen authority. */
export function validateControlRecord(value: unknown): ControlRecordV02 {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new CorruptRecordError('Corrupted UC-03 control record: expected an object');
  const record = value as Record<string, unknown>;
  if (!CONTROL_MODES.includes(record['mode'] as TaskControlModeV02)) throw new CorruptRecordError('Corrupted UC-03 control record: invalid mode');
  if (!Number.isSafeInteger(record['controlVersion']) || !Number.isSafeInteger(record['epoch'])) {
    throw new CorruptRecordError('Corrupted UC-03 control record: controlVersion and epoch must be safe integers');
  }
  if (record['holdRef'] !== null && typeof record['holdRef'] !== 'string') throw new CorruptRecordError('Corrupted UC-03 control record: holdRef must be a string or null');
  if (record['mode'] === 'runnable' && record['holdRef'] !== null) throw new CorruptRecordError('Corrupted UC-03 control record: runnable mode cannot retain a hold');
  if (record['activeClaimId'] !== null && !isSafeStorageId(record['activeClaimId'])) throw new CorruptRecordError('Corrupted UC-03 control record: activeClaimId must be a safe id or null');
  if (record['holdEventDigest'] !== null && !isDigestV02(record['holdEventDigest'])) throw new CorruptRecordError('Corrupted UC-03 control record: holdEventDigest must be a digest or null');
  if (record['activeAuthorityRef'] !== null && !authorityRefV02(record['activeAuthorityRef'])) throw new CorruptRecordError('Corrupted UC-03 control record: invalid activeAuthorityRef');
  return value as ControlRecordV02;
}

export class StatePortStore {
  readonly store: DurableStore;
  readonly taskId?: string | undefined;

  constructor(store: DurableStore, taskId?: string) {
    this.store = store;
    this.taskId = taskId;
  }

  taskDir(taskId: string): string {
    return dirname(this.store.getClaimPath(taskId, 'task'));
  }

  statePath(taskId: string, name: string): string {
    return join(this.taskDir(taskId), 'v02', name);
  }

  async readText(path: string): Promise<string | null> {
    return readFile(path, 'utf8').catch((err: unknown) => {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    });
  }

  async readJson<T>(path: string): Promise<T | null> {
    const data = await this.readText(path);
    if (data === null) return null;
    const value = JSON.parse(data) as T | null;
    // Absence is the null text; a present file decoding to null is corruption, not absence.
    if (value === null) corrupt('record', ['present file decoded to null']);
    return value;
  }

  async writeJson(path: string, value: unknown): Promise<void> {
    await atomicWrite(path, JSON.stringify(value, null, 2));
  }

  /**
   * Runs `operation` under the per-task owner lock; it never runs twice. Live contention, including
   * this process, waits a finite bound and then propagates busy, so callers restart from a fresh read.
   * Only a well-formed lock naming another, verifiably dead PID is reclaimed, through the store's own
   * reaper with age reaping disabled. Malformed or unidentifiable locks are never reaped, whatever
   * their age. Reclaiming the file lock releases no accounting, fencing or effect authority.
   */
  async locked<T>(taskId: string, operation: () => Promise<T>): Promise<T> {
    const resource = `uc03v02-${taskId}`;
    let started = false;
    const run = (): Promise<T> => {
      started = true;
      return operation();
    };
    const busy = (error: unknown): boolean => !started && error instanceof Error && error.message.startsWith(`Resource ${resource} is busy / already locked`);
    const deadline = Date.now() + TASK_LOCK_WAIT_MS;
    for (;;) {
      try {
        return await this.store.withLock(resource, run);
      } catch (error: unknown) {
        if (!busy(error) || Date.now() >= deadline) throw error;
      }
      if (await this.isDeadOwnerLock(resource)) {
        try {
          // No retries: the reaper never waits or re-inspects a successor lock it did not validate here.
          return await this.store.withLockRetry(resource, run, { retries: 0, staleThresholdMs: Number.POSITIVE_INFINITY });
        } catch (error: unknown) {
          if (!busy(error)) throw error;
        }
      }
      await delay(TASK_LOCK_DELAY_MS);
    }
  }

  /** True only for a lock record with a token and a positive integer PID of another process that is not alive. */
  private async isDeadOwnerLock(resource: string): Promise<boolean> {
    const text = await this.readText(join(this.store.lockDir, `${resource}.lock`));
    if (!text) return false;
    let record: unknown;
    try {
      record = JSON.parse(text);
    } catch {
      return false;
    }
    if (typeof record !== 'object' || record === null || Array.isArray(record)) return false;
    const { pid, token } = record as { readonly pid?: unknown; readonly token?: unknown };
    if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) return false;
    return typeof token === 'string' && token.length > 0 && !isProcessAlive(pid);
  }

  async readControl(taskId: string, fallback: ControlRecordV02): Promise<ControlRecordV02> {
    // Only a missing file seeds the fallback; a present control head must validate or fail closed.
    const data = await this.readText(this.statePath(taskId, 'control.json'));
    return data === null ? fallback : validateControlRecord(JSON.parse(data) as unknown);
  }

  /**
   * The current control head alone, for a synchronous pre-transport authority check. Reads one file and
   * no historical records, so an unrelated corrupt outcome cannot refuse a dispatch. Anything missing,
   * unreadable or malformed is `null`: the caller fails closed, never widening authority.
   */
  readControlHead(taskId: string): ControlRecordV02 | null {
    if (!isSafeStorageId(taskId)) return null;
    let data: string;
    try {
      data = readFileSync(this.statePath(taskId, 'control.json'), 'utf8');
    } catch {
      return null;
    }
    try {
      return validateControlRecord(JSON.parse(data) as unknown);
    } catch {
      return null;
    }
  }

  async readTask(taskId: string): Promise<TaskState | null> {
    const task = await this.readJson<TaskState>(this.statePath(taskId, 'task.json'));
    if (task === null) return null;
    const validated = validateTaskState(task);
    if (!validated.ok)
      corrupt(
        'task state',
        validated.errors.map(error => error.message),
      );
    return validated.value;
  }

  async readClaim(taskId: string, claimId: string): Promise<StoredClaimV02 | null> {
    if (!isSafeStorageId(claimId)) return null;
    const claim = await this.readJson<StoredClaimV02>(this.store.getClaimPath(taskId, claimId));
    if (claim === null) return null;
    if (!journalClaimV02(claim.receipt)) corrupt('claim record', ['invalid claim receipt']);
    if (claim.receipt.claimId !== claimId || claim.receipt.taskId !== taskId) corrupt('claim record', ['claim or task mismatch']);
    const task = validateTaskState(claim.taskSnapshot);
    if (!task.ok)
      corrupt(
        'claim record',
        task.errors.map(error => error.message),
      );
    const admission = validateAdmissionV02(claim.context, claim.trustedAdmissionContext);
    if (!admission.ok)
      corrupt(
        'claim record',
        admission.errors.map(error => error.message),
      );
    if (!CLAIM_STATUSES.includes(claim.status)) corrupt('claim record', ['invalid claim status']);
    if (claim.attemptId !== undefined && !isSafeStorageId(claim.attemptId)) corrupt('claim record', ['invalid attemptId']);
    if (Object.prototype.hasOwnProperty.call(claim, 'dispatchConfirmed')) {
      const marker = (claim as unknown as Record<string, unknown>)['dispatchConfirmed'];
      if (marker !== true || claim.status === 'claimed' || claim.status === 'attempting' || claim.status === 'closed' || claim.attemptId === undefined) {
        corrupt('claim record', ['invalid dispatchConfirmed marker']);
      }
    }
    if (Object.prototype.hasOwnProperty.call(claim, 'possibleLaunch')) {
      const marker = (claim as unknown as Record<string, unknown>)['possibleLaunch'];
      if (
        marker !== true ||
        claim.context.subjectKind !== 'provider-request' ||
        claim.status === 'claimed' ||
        claim.status === 'attempting' ||
        claim.status === 'dispatched' ||
        claim.status === 'closed' ||
        claim.attemptId === undefined
      ) {
        corrupt('claim record', ['invalid possibleLaunch marker']);
      }
    }
    if (claim.settlementResult !== undefined && (claim.settlementResult.outcome !== 'settled' || !isSafeStorageId(claim.settlementResult.receiptId))) {
      corrupt('claim record', ['invalid settlement result']);
    }
    return claim;
  }

  async readAttempt(taskId: string, attemptId: string): Promise<StoredAttemptV02 | null> {
    if (!isSafeStorageId(attemptId)) return null;
    const attempt = await this.readJson<StoredAttemptV02>(this.statePath(taskId, `attempt-${attemptId}.json`));
    if (attempt === null) return null;
    const receipt = attempt.receipt;
    if (typeof receipt !== 'object' || receipt === null || typeof receipt.claimId !== 'string') corrupt('attempt record', ['invalid attempt receipt']);
    const claim = await this.readClaim(taskId, receipt.claimId);
    if (!claim) corrupt('attempt record', ['owning claim is missing']);
    // The record stores no repair flag: the claim's admission is the authority on whether the
    // attempt is allowed to advance the task version. The trusted epoch is the same epoch the
    // claim and receipt were minted under (claim requires control.epoch === expectedEpoch).
    const validated = validateAttemptReceiptV02(receipt, {
      expectedTaskId: taskId,
      expectedClaimId: claim.receipt.claimId,
      expectedAttemptId: attemptId,
      expectedEpoch: claim.trustedAdmissionContext.expectedEpoch,
      isRepairPatch: isRepairPatch(claim.context),
    });
    if (!validated.ok)
      corrupt(
        'attempt record',
        validated.errors.map(error => error.message),
      );
    if (attempt.claimId !== receipt.claimId || !ATTEMPT_STATUSES.includes(attempt.status)) corrupt('attempt record', ['claim or status mismatch']);
    if (Object.prototype.hasOwnProperty.call(attempt, 'dispatchConfirmed')) {
      const marker = (attempt as unknown as Record<string, unknown>)['dispatchConfirmed'];
      if (marker !== true || attempt.status === 'attempting') {
        corrupt('attempt record', ['invalid dispatchConfirmed marker']);
      }
    }
    if (Object.prototype.hasOwnProperty.call(attempt, 'possibleLaunch')) {
      const marker = (attempt as unknown as Record<string, unknown>)['possibleLaunch'];
      if (marker !== true || claim.context.subjectKind !== 'provider-request' || attempt.status === 'attempting' || attempt.status === 'dispatched') {
        corrupt('attempt record', ['invalid possibleLaunch marker']);
      }
    }
    if (attempt.outcomeReceiptId !== undefined && !isSafeStorageId(attempt.outcomeReceiptId)) corrupt('attempt record', ['invalid outcomeReceiptId']);
    return attempt;
  }

  async readOutcome(taskId: string, receiptId: string): Promise<AttemptOutcomeReceiptV02 | null> {
    if (!isSafeStorageId(receiptId)) return null;
    return this.readJson<AttemptOutcomeReceiptV02>(this.statePath(taskId, `outcome-${receiptId}.json`));
  }

  async readReconciliation(taskId: string, reconciliationId: string): Promise<AttemptReconciliationReceiptV02 | null> {
    if (!isSafeStorageId(reconciliationId)) return null;
    return this.readJson<AttemptReconciliationReceiptV02>(this.statePath(taskId, `recon-${reconciliationId}.json`));
  }

  async readFence(taskId: string, claimId: string): Promise<FenceProofV02 | null> {
    if (!isSafeStorageId(claimId)) return null;
    const proof = await this.readJson<FenceProofV02>(this.statePath(taskId, `fence-${claimId}.json`));
    if (proof === null) return null;
    if (!fenceProofV02(proof)) corrupt('fence record', ['invalid fence proof']);
    if (proof.claimId !== claimId || proof.taskId !== taskId) corrupt('fence record', ['claim or task mismatch']);
    return proof;
  }

  async readRecovery(taskId: string, predecessorReceiptId: string): Promise<RecoveryEvidenceV02 | null> {
    if (!isSafeStorageId(predecessorReceiptId)) return null;
    return this.readJson<RecoveryEvidenceV02>(this.statePath(taskId, `recovery-${predecessorReceiptId}.json`));
  }

  async writeClaim(taskId: string, claim: StoredClaimV02): Promise<void> {
    await this.writeJson(this.store.getClaimPath(taskId, claim.receipt.claimId), claim);
  }

  async writeControl(taskId: string, control: ControlRecordV02): Promise<void> {
    await this.writeJson(this.statePath(taskId, 'control.json'), control);
  }

  async writeTask(taskId: string, task: TaskState): Promise<void> {
    await this.writeJson(this.statePath(taskId, 'task.json'), task);
  }

  /**
   * Resolves the owning task of a claim without a taskId argument (begin/record/reconcile).
   *
   * When bound to a taskId:
   * - Reads only the bound task; refuses missing/invalid bound task without global fallback.
   *
   * When unbound:
   * - Scans all tasks in the store; if exactly one task owns the claim, returns it (legacy unambiguous support).
   * - If multiple tasks own the claim, fails closed (returns null) rather than selecting an arbitrary first directory.
   */
  async findClaimTask(claimId: string): Promise<{ readonly taskId: string; readonly claim: StoredClaimV02 } | null> {
    if (!isSafeStorageId(claimId)) return null;

    if (this.taskId !== undefined) {
      if (!isSafeStorageId(this.taskId)) return null;
      const claim = await this.readClaim(this.taskId, claimId);
      return claim ? { taskId: this.taskId, claim } : null;
    }

    let taskIds: string[];
    try {
      taskIds = await readdir(this.store.claimDir);
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
    let match: { readonly taskId: string; readonly claim: StoredClaimV02 } | null = null;
    for (const taskId of taskIds) {
      if (!isSafeStorageId(taskId)) continue;
      const claim = await this.readClaim(taskId, claimId);
      if (claim) {
        if (match !== null) return null;
        match = { taskId, claim };
      }
    }
    return match;
  }
}
