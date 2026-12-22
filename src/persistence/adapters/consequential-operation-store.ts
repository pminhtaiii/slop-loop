/** Strict-task-locked one-shot journal, constructed only from the bound owner's storage. */
import { computeCanonicalSha256 } from '../../contracts/foundation/uc03.ts';
import type { AttemptReceiptV02, ClaimReceiptV02, RepositoryAdmissionContextV02, RepositoryExecutionReceiptV02 } from '../../contracts/foundation/uc03.ts';
import { StatePortStore } from './state-port-v02-storage.ts';
import { isSafeStorageId } from '../store.ts';
import type { ControlRecordV02 } from './state-port-v02-types.ts';
import { consequentialId, isConsequentialOperation, validateConsequentialRecord, type ConsequentialOperation, type ConsequentialOperationRecord } from './consequential-operation-records.ts';

export class ConsequentialOperationStore {
  static isAuthentic(value: unknown): value is ConsequentialOperationStore {
    return typeof value === 'object' && value !== null && #storage in value;
  }
  readonly #storage: StatePortStore;
  readonly #taskId: string;
  readonly #seed: ControlRecordV02;
  constructor(storage: StatePortStore, taskId: string, seed: ControlRecordV02) {
    if (!StatePortStore.isAuthentic(storage) || storage.taskId !== taskId || !isSafeStorageId(taskId)) throw new Error('CONSEQUENTIAL_TASK_BINDING');
    this.#storage = storage;
    this.#taskId = taskId;
    this.#seed = seed;
  }
  #path(id: string): string {
    if (!consequentialId(id)) throw new Error('CONSEQUENTIAL_ID_INVALID');
    return this.#storage.statePath(this.#taskId, `consequential-${id}.json`);
  }
  async #read(id: string): Promise<ConsequentialOperationRecord> {
    const value = validateConsequentialRecord(await this.#storage.readJson(this.#path(id)));
    if (value.operation.taskId !== this.#taskId || value.operation.operationId !== id) throw new Error('CONSEQUENTIAL_RECORD_BINDING');
    return value;
  }
  async #write(record: ConsequentialOperationRecord): Promise<ConsequentialOperationRecord> {
    validateConsequentialRecord(record);
    await this.#storage.writeJson(this.#path(record.operation.operationId), record);
    const readback = await this.#read(record.operation.operationId);
    if (computeCanonicalSha256(readback) !== computeCanonicalSha256(record)) throw new Error('CONSEQUENTIAL_WRITE_UNCERTAIN');
    return readback;
  }
  prepare(operation: ConsequentialOperation): Promise<ConsequentialOperationRecord> {
    return this.#storage.locked(this.#taskId, async () => {
      if (!isConsequentialOperation(operation) || operation.taskId !== this.#taskId) throw new Error('CONSEQUENTIAL_OPERATION_INVALID');
      const prior = await this.#storage.readJson(this.#path(operation.operationId));
      if (prior !== null) {
        const record = await this.#read(operation.operationId);
        if (record.immutableDigest !== computeCanonicalSha256(operation)) throw new Error('CONSEQUENTIAL_ID_CONFLICT');
        return record;
      }
      const task = await this.#storage.readTask(this.#taskId);
      const control = await this.#storage.readControl(this.#taskId, this.#seed);
      if (
        !task ||
        task.runId !== operation.runId ||
        task.workspaceId !== operation.workspaceId ||
        task.repositoryRevisionDigest !== operation.sourceRevision ||
        control.mode !== 'runnable' ||
        control.activeClaimId !== null
      )
        throw new Error('CONSEQUENTIAL_TASK_UNAVAILABLE');
      return this.#write({
        operation,
        immutableDigest: computeCanonicalSha256(operation),
        phase: 'prepared',
        decisionId: null,
        decisionDigest: null,
        claimId: null,
        attemptId: null,
        dispatchIntentAt: null,
        observedEffect: null,
        outcomeReceiptId: null,
        spent: false,
      });
    });
  }
  bindDecision(id: string, context: RepositoryAdmissionContextV02): Promise<ConsequentialOperationRecord> {
    return this.#storage.locked(this.#taskId, async () => {
      const record = await this.#read(id);
      const decision = context.actionDecisionReceipt;
      if (
        record.spent ||
        !decision ||
        context.actionDigest !== record.operation.actionDigest ||
        context.taskId !== this.#taskId ||
        context.runId !== record.operation.runId ||
        context.canonicalRevision !== record.operation.sourceRevision ||
        context.planBindingDigest !== record.operation.policyPlanDigest ||
        context.commandView?.scratchIdentity !== record.operation.scratchIdentity
      )
        throw new Error('CONSEQUENTIAL_DECISION_BINDING');
      const decisionDigest = computeCanonicalSha256(decision);
      if (record.phase === 'approved-bound' && (record.decisionDigest !== decisionDigest || record.decisionId !== decision.decisionId)) throw new Error('CONSEQUENTIAL_DECISION_CONFLICT');
      return this.#write({ ...record, phase: 'approved-bound', decisionId: decision.decisionId, decisionDigest });
    });
  }
  spend(id: string, context: RepositoryAdmissionContextV02, claim: ClaimReceiptV02, attempt: AttemptReceiptV02): Promise<ConsequentialOperationRecord> {
    return this.#storage.locked(this.#taskId, async () => {
      const record = await this.#read(id);
      const storedClaim = await this.#storage.readClaim(this.#taskId, claim.claimId);
      const storedAttempt = await this.#storage.readAttempt(this.#taskId, attempt.attemptId);
      const control = await this.#storage.readControl(this.#taskId, this.#seed);
      if (
        record.spent ||
        record.phase !== 'approved-bound' ||
        !context.actionDecisionReceipt ||
        record.decisionDigest !== computeCanonicalSha256(context.actionDecisionReceipt) ||
        context.actionDigest !== record.operation.actionDigest ||
        context.runId !== record.operation.runId ||
        context.canonicalRevision !== record.operation.sourceRevision ||
        !storedClaim ||
        !storedAttempt ||
        storedClaim.attemptId !== attempt.attemptId ||
        storedAttempt.claimId !== claim.claimId ||
        control.activeClaimId !== claim.claimId ||
        control.mode !== 'runnable' ||
        storedClaim.status !== 'attempting' ||
        storedAttempt.status !== 'attempting' ||
        computeCanonicalSha256(storedClaim.receipt) !== computeCanonicalSha256(claim) ||
        computeCanonicalSha256(storedAttempt.receipt) !== computeCanonicalSha256(attempt) ||
        computeCanonicalSha256(storedClaim.context) !== computeCanonicalSha256(context) ||
        attempt.executorIdentity.processIncarnation !== record.operation.recipientIncarnation ||
        attempt.executorIdentity.fencingGeneration !== record.operation.recipientGeneration
      )
        throw new Error('CONSEQUENTIAL_SPEND_REFUSED');
      return this.#write({ ...record, spent: true, phase: 'spent-intent', claimId: claim.claimId, attemptId: attempt.attemptId, dispatchIntentAt: new Date().toISOString() });
    });
  }
  observeVerifiedEffect(id: string, attemptId: string, effect: string): Promise<ConsequentialOperationRecord> {
    return this.#storage.locked(this.#taskId, async () => {
      const record = await this.#read(id);
      if (record.phase !== 'spent-intent' || record.attemptId !== attemptId || !/^sha256:[a-f0-9]{64}$/.test(effect)) throw new Error('CONSEQUENTIAL_OBSERVATION_REFUSED');
      return this.#write({ ...record, phase: 'verified-effect', observedEffect: effect });
    });
  }
  attachSettlement(id: string, receipt?: RepositoryExecutionReceiptV02): Promise<ConsequentialOperationRecord> {
    return this.#storage.locked(this.#taskId, async () => {
      const record = await this.#read(id);
      if (!record.spent || !record.claimId || !record.attemptId || !record.observedEffect || !['verified-effect', 'settled'].includes(record.phase))
        throw new Error('CONSEQUENTIAL_SETTLEMENT_REFUSED');
      const claim = await this.#storage.readClaim(this.#taskId, record.claimId);
      const attempt = await this.#storage.readAttempt(this.#taskId, record.attemptId);
      const outcome = attempt?.outcomeReceiptId ? await this.#storage.readOutcome(this.#taskId, attempt.outcomeReceiptId) : null;
      if (
        !claim ||
        claim.status !== 'settled' ||
        !attempt ||
        attempt.status !== 'settled' ||
        !outcome ||
        outcome.outcome !== 'observed' ||
        outcome.attemptId !== record.attemptId ||
        outcome.claimId !== record.claimId ||
        (receipt !== undefined && (receipt.outcome.receiptId !== attempt.outcomeReceiptId || receipt.settlement.outcome !== 'settled')) ||
        claim.context.subjectKind !== 'repository-action' ||
        claim.context.actionDigest !== record.operation.actionDigest ||
        !outcome.evidenceRefs.some(ref => ref.reference === `consequential-effect-${id}` && ref.digest === record.observedEffect)
      )
        throw new Error('CONSEQUENTIAL_SETTLEMENT_UNVERIFIED');
      return this.#write({ ...record, phase: 'settled', outcomeReceiptId: outcome.receiptId });
    });
  }
  loadForRecovery(id: string): Promise<ConsequentialOperationRecord> {
    return this.#storage.locked(this.#taskId, async () => {
      const record = await this.#read(id);
      if (!record.spent) return record;
      const claim = record.claimId ? await this.#storage.readClaim(this.#taskId, record.claimId) : null;
      const attempt = record.attemptId ? await this.#storage.readAttempt(this.#taskId, record.attemptId) : null;
      if (
        !claim ||
        !attempt ||
        claim.context.subjectKind !== 'repository-action' ||
        claim.context.actionDigest !== record.operation.actionDigest ||
        claim.context.runId !== record.operation.runId ||
        claim.context.workspaceId !== record.operation.workspaceId ||
        claim.context.canonicalRevision !== record.operation.sourceRevision ||
        claim.attemptId !== record.attemptId ||
        attempt.claimId !== record.claimId ||
        attempt.receipt.executorIdentity.processIncarnation !== record.operation.recipientIncarnation ||
        attempt.receipt.executorIdentity.fencingGeneration !== record.operation.recipientGeneration
      )
        throw new Error('CONSEQUENTIAL_RECOVERY_BINDING_INVALID');
      if (record.phase === 'settled') {
        const outcome = record.outcomeReceiptId ? await this.#storage.readOutcome(this.#taskId, record.outcomeReceiptId) : null;
        if (
          claim.status !== 'settled' ||
          attempt.status !== 'settled' ||
          attempt.outcomeReceiptId !== record.outcomeReceiptId ||
          !outcome ||
          outcome.outcome !== 'observed' ||
          !outcome.evidenceRefs.some(ref => ref.reference === `consequential-effect-${id}` && ref.digest === record.observedEffect)
        )
          throw new Error('CONSEQUENTIAL_RECOVERY_SETTLEMENT_INVALID');
      }
      return record;
    });
  }
}
