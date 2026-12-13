/** Shared record validation and lookup, with no knowledge of file layout or lock implementation. */
import { authorityRefV02, fenceProofV02, isDigestV02, journalClaimV02 } from '../../approvals/control-v02.ts';
import { inspectPossibleLaunchEvidence } from '../../contracts/foundation/uc03/v02/provider-launch-evidence.ts';
import { validateAdmissionV02, validateAttemptReceiptV02, validateTaskState } from '../../contracts/foundation/uc03.ts';
import type { AttemptOutcomeReceiptV02, AttemptReconciliationReceiptV02, TaskState } from '../../contracts/foundation/uc03.ts';
import { isSafeStorageId } from '../store.ts';
import type { ControlRecordV02, FenceProofV02, RecoveryEvidenceV02, StoredAttemptV02, StoredClaimV02, TaskControlModeV02 } from './state-port-v02-types.ts';
import { CONTROL_MODES } from './state-port-v02-types.ts';
import { isRepairPatch } from './state-port-v02-admission.ts';

const CLAIM_STATUSES: readonly StoredClaimV02['status'][] = ['claimed', 'attempting', 'dispatched', 'settled', 'uncertain', 'observed-unsettled', 'closed'];
const ATTEMPT_STATUSES: readonly StoredAttemptV02['status'][] = ['attempting', 'dispatched', 'settled', 'uncertain', 'observed-unsettled'];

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

/** Logical record identities; only the file adapter chooses a path or filename. */
export type StateRecordKey =
  { readonly kind: 'task' | 'control' | 'checkpoint' | 'docker-lifecycle' } | { readonly kind: 'claim' | 'attempt' | 'outcome' | 'reconciliation' | 'fence' | 'recovery'; readonly id: string };

/** Atomic single-record replacement and task serialization, independent of storage format. */
export interface StateRecordStorage {
  /** Null means absence; a present null payload remains a record for domain-specific validation. */
  read(taskId: string, record: StateRecordKey): Promise<{ readonly value: unknown } | null>;
  readSync(taskId: string, record: StateRecordKey): { readonly value: unknown } | null;
  write(taskId: string, record: StateRecordKey, value: unknown): Promise<void>;
  taskIds(): Promise<readonly string[]>;
  locked<T>(taskId: string, operation: () => Promise<T>): Promise<T>;
}

/** Validates durable domain records; lifecycle, replay and authority operations share these reads. */
export class StateRecordStore {
  protected readonly records: StateRecordStorage;
  readonly taskId: string | undefined;

  constructor(records: StateRecordStorage, taskId?: string) {
    this.records = records;
    this.taskId = taskId;
  }

  protected async readRecord<T>(taskId: string, record: StateRecordKey): Promise<T | null> {
    const stored = await this.records.read(taskId, record);
    if (stored === null) return null;
    if (stored.value === null) corrupt('record', ['present file decoded to null']);
    return stored.value as T;
  }

  protected writeRecord(taskId: string, record: StateRecordKey, value: unknown): Promise<void> {
    return this.records.write(taskId, record, value);
  }

  locked<T>(taskId: string, operation: () => Promise<T>): Promise<T> {
    return this.records.locked(taskId, operation);
  }

  async hasControl(taskId: string): Promise<boolean> {
    return (await this.records.read(taskId, { kind: 'control' })) !== null;
  }

  readCheckpoint(taskId: string): Promise<TaskState | null> {
    return this.readRecord(taskId, { kind: 'checkpoint' });
  }

  writeCheckpoint(taskId: string, state: TaskState): Promise<void> {
    return this.writeRecord(taskId, { kind: 'checkpoint' }, state);
  }

  async readControl(taskId: string, fallback: ControlRecordV02): Promise<ControlRecordV02> {
    // Only a missing file seeds the fallback; a present control head must validate or fail closed.
    const stored = await this.records.read(taskId, { kind: 'control' });
    return stored === null ? fallback : validateControlRecord(stored.value);
  }

  /**
   * The current control head alone, for a synchronous pre-transport authority check. Reads one file and
   * no historical records, so an unrelated corrupt outcome cannot refuse a dispatch. Anything missing,
   * unreadable or malformed is `null`: the caller fails closed, never widening authority.
   */
  readControlHead(taskId: string): ControlRecordV02 | null {
    if (!isSafeStorageId(taskId)) return null;
    try {
      const stored = this.records.readSync(taskId, { kind: 'control' });
      return stored === null ? null : validateControlRecord(stored.value);
    } catch {
      return null;
    }
  }

  async readTask(taskId: string): Promise<TaskState | null> {
    const task = await this.readRecord<TaskState>(taskId, { kind: 'task' });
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
    const claim = await this.readRecord<StoredClaimV02>(taskId, { kind: 'claim', id: claimId });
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
    if (Object.prototype.hasOwnProperty.call(claim, 'patchClaimIncarnation')) {
      const incarnation = (claim as unknown as Record<string, unknown>)['patchClaimIncarnation'];
      if (typeof incarnation !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(incarnation)) {
        corrupt('claim record', ['invalid patchClaimIncarnation']);
      }
    }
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
    const attempt = await this.readRecord<StoredAttemptV02>(taskId, { kind: 'attempt', id: attemptId });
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
    return this.readRecord<AttemptOutcomeReceiptV02>(taskId, { kind: 'outcome', id: receiptId });
  }

  async readReconciliation(taskId: string, reconciliationId: string): Promise<AttemptReconciliationReceiptV02 | null> {
    if (!isSafeStorageId(reconciliationId)) return null;
    return this.readRecord<AttemptReconciliationReceiptV02>(taskId, { kind: 'reconciliation', id: reconciliationId });
  }

  async readFence(taskId: string, claimId: string): Promise<FenceProofV02 | null> {
    if (!isSafeStorageId(claimId)) return null;
    const proof = await this.readRecord<FenceProofV02>(taskId, { kind: 'fence', id: claimId });
    if (proof === null) return null;
    if (!fenceProofV02(proof)) corrupt('fence record', ['invalid fence proof']);
    if (proof.claimId !== claimId || proof.taskId !== taskId) corrupt('fence record', ['claim or task mismatch']);
    return proof;
  }

  async readRecovery(taskId: string, predecessorReceiptId: string): Promise<RecoveryEvidenceV02 | null> {
    if (!isSafeStorageId(predecessorReceiptId)) return null;
    return this.readRecord<RecoveryEvidenceV02>(taskId, { kind: 'recovery', id: predecessorReceiptId });
  }

  async writeClaim(taskId: string, claim: StoredClaimV02): Promise<void> {
    await this.writeRecord(taskId, { kind: 'claim', id: claim.receipt.claimId }, claim);
  }

  async writeControl(taskId: string, control: ControlRecordV02): Promise<void> {
    await this.writeRecord(taskId, { kind: 'control' }, control);
  }

  async writeTask(taskId: string, task: TaskState): Promise<void> {
    await this.writeRecord(taskId, { kind: 'task' }, task);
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

    const taskIds = await this.records.taskIds();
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
