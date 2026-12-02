import { computeCanonicalSha256, validateOpenOutcomeLookupV02 } from '../contracts/foundation/uc03.ts';
import { computeAdmissionDigest } from '../contracts/foundation/uc03/v02/admission.ts';
import { computeAttemptOutcomeDigest, validateAttemptReconciliationReceiptV02, validateRepositoryActionOutcomeReceiptV02 } from '../contracts/foundation/uc03/v02/attempt.ts';
import type {
  AttemptReceiptV02,
  AttemptReconciliationReceiptV02,
  ClaimReceiptV02,
  OutcomeRecordResultV02,
  ReconciliationResultV02,
  RepositoryActionOutcomeReceiptV02,
  RepositoryAdmissionContextV02,
  StatePortV02,
} from '../contracts/foundation/uc03/v02/ports.ts';
import type { AttemptReconciliationValidationContextV02 } from '../contracts/foundation/uc03/v02/attempt.ts';
import type { StructuredExecutionResult, WorkspaceLease } from './docker-workspace.ts';
import type { ControlledRepositoryToolsOptions, PatchRecoveryPreparationV02, PatchRecoveryHandoffV02 } from './repository-types.ts';

export interface NormalizedCommandResultV02 {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
  readonly timedOut: boolean;
  readonly outcome: StructuredExecutionResult['outcome'];
  readonly truncated: boolean;
  readonly digest: string;
}

export function normalizeCommandResult(input: unknown): NormalizedCommandResultV02 | null {
  if (!isPlainRecord(input) || !isPlainRecord(input['plan'])) return null;
  const { exitCode, stdout, stderr, durationMs, timedOut, outcome, truncated } = input;
  if (
    (exitCode !== null && (!Number.isSafeInteger(exitCode) || (exitCode as number) < 0)) ||
    typeof stdout !== 'string' ||
    typeof stderr !== 'string' ||
    typeof durationMs !== 'number' ||
    !Number.isFinite(durationMs) ||
    durationMs < 0 ||
    typeof timedOut !== 'boolean' ||
    !['success', 'failure', 'timeout', 'error'].includes(String(outcome)) ||
    typeof truncated !== 'boolean'
  )
    return null;
  const fields = {
    exitCode: exitCode as number | null,
    stdout,
    stderr,
    durationMs,
    timedOut,
    outcome: outcome as StructuredExecutionResult['outcome'],
    truncated,
  };
  return { ...fields, digest: computeCanonicalSha256(fields) };
}

export function createCommandOutcomeReceipt(
  claim: ClaimReceiptV02,
  attempt: AttemptReceiptV02,
  context: RepositoryAdmissionContextV02,
  outcome: 'observed' | 'uncertain',
  normalized?: NormalizedCommandResultV02,
): RepositoryActionOutcomeReceiptV02 {
  if (context.action.kind !== 'run_command') throw new Error('INVALID_COMMAND_ADMISSION: Command receipt requires an admitted run-command action');
  if (outcome === 'observed' && !normalized) throw new Error('INVALID_COMMAND_RESULT: Observed command settlement requires a normalized result');
  const resultDigest = computeCanonicalSha256({
    attemptId: attempt.attemptId,
    actionDigest: context.actionDigest,
    outcome,
    ...(normalized ? { observedResultDigest: normalized.digest } : {}),
  });
  const resultRef = { reference: `command-result-${resultDigest.slice(7)}`, digest: resultDigest };
  const planFields =
    context.planApplicability === 'approved-plan'
      ? {
          planApplicability: context.planApplicability,
          planBindingDigest: context.planBindingDigest,
          planDecisionRef: context.planDecisionRef,
          ...(context.diagnosticPurpose !== undefined ? { diagnosticPurpose: context.diagnosticPurpose } : {}),
          ...(context.taskCriteriaDigest !== undefined ? { taskCriteriaDigest: context.taskCriteriaDigest } : {}),
          ...(context.checkSetDigest !== undefined ? { checkSetDigest: context.checkSetDigest } : {}),
        }
      : {
          planApplicability: context.planApplicability,
          diagnosticPurpose: context.diagnosticPurpose,
          taskCriteriaDigest: context.taskCriteriaDigest,
          checkSetDigest: context.checkSetDigest,
        };
  const pe = context.policyEvaluationReceipt;
  const decisionFields =
    pe.result === 'APPROVAL_REQUIRED'
      ? context.actionDecisionReceipt
        ? { actionDecisionReceiptRef: context.actionDecisionReceipt.decisionId, actionDecisionReceiptDigest: context.actionDecisionReceipt.decisionDigest }
        : (() => {
            throw new Error('MISSING_ACTION_DECISION_RECEIPT: Command outcome requires the admitted action decision');
          })()
      : {};
  const raw = {
    receiptId: `repo-out-${resultDigest.slice(7)}`,
    receiptDigest: 'sha256:placeholder',
    claimId: claim.claimId,
    claimDigest: claim.claimDigest,
    attemptId: attempt.attemptId,
    executorIdentity: attempt.executorIdentity,
    admissionDigest: computeAdmissionDigest(context),
    versions: {
      taskStateSchemaVersion: context.taskStateSchemaVersion,
      controlSchemaVersion: context.controlSchemaVersion,
      preClaimTaskStateVersion: claim.preClaimTaskStateVersion,
      postClaimTaskStateVersion: claim.preClaimTaskStateVersion,
      postAttemptTaskStateVersion: attempt.postBeginTaskStateVersion,
      preClaimControlVersion: claim.preClaimControlVersion,
      postClaimControlVersion: claim.postClaimControlVersion,
      postAttemptControlVersion: attempt.postBeginControlVersion,
      epoch: claim.epoch,
    },
    resultRef,
    evidenceRefs: [resultRef],
    proposedEffects: {
      taskTransition: { kind: 'none' as const },
      revision: { kind: 'preserve' as const },
      invalidatedEvidence: [],
      accounting: { disposition: outcome === 'observed' ? ('settle' as const) : ('hold' as const), reservationRefs: [...claim.reservationRefs] },
    },
    subjectKind: 'repository-action' as const,
    actionDigest: context.actionDigest,
    repositoryOperation: 'run-command' as const,
    outcome,
    policyAuthorityRef: context.policyAuthorityRef,
    policyEvaluationReceiptRef: pe.receiptId,
    policyEvaluationReceiptDigest: pe.receiptDigest,
    freshnessContextDigest: pe.freshnessContextDigest,
    ...planFields,
    ...decisionFields,
  };
  const receipt = { ...raw, receiptDigest: computeAttemptOutcomeDigest(raw) };
  const validation = validateRepositoryActionOutcomeReceiptV02(receipt, {
    trustedAdmission: context,
    trustedClaim: claim,
    trustedAttempt: attempt,
    currentClaimStatus: 'attempting',
    currentTaskStateVersion: attempt.postBeginTaskStateVersion,
    currentControlVersion: attempt.postBeginControlVersion,
    currentEpoch: attempt.epoch,
  });
  if (!validation.ok) throw new Error(`INVALID_COMMAND_OUTCOME_RECEIPT: ${validation.errors.map(i => i.code).join(',')}`);
  return validation.value;
}

interface RecoveryTargetV02 {
  readonly context: RepositoryAdmissionContextV02;
  readonly claim: ClaimReceiptV02;
  readonly attempt: AttemptReceiptV02;
  readonly outcome: RepositoryActionOutcomeReceiptV02;
  reconciliationReceipt?: AttemptReconciliationReceiptV02 | undefined;
  reconciledPatchRevision?: string;
  settledReceiptId?: string | undefined;
}

interface PendingRepositoryOutcomeV02 extends RecoveryTargetV02 {
  readonly lease: WorkspaceLease;
  readonly releaseOnNonSettled?: boolean | undefined;
  recovering: boolean;
}

export class RepositoryOutcomeRecoveryV02 {
  private readonly options: ControlledRepositoryToolsOptions;
  private readonly pending = new Map<string, PendingRepositoryOutcomeV02>();
  private readonly recoveringIds = new Set<string>();

  constructor(options: ControlledRepositoryToolsOptions) {
    this.options = options;
  }

  hasPending(attemptId: string): boolean {
    return this.pending.has(attemptId);
  }

  async record(
    lease: WorkspaceLease,
    context: RepositoryAdmissionContextV02,
    claim: ClaimReceiptV02,
    attempt: AttemptReceiptV02,
    outcome: RepositoryActionOutcomeReceiptV02,
  ): Promise<OutcomeRecordResultV02> {
    const statePort = this.options.statePort;
    if (!statePort) throw new Error('STATE_PORT_REQUIRED: StatePortV02 is required for repository receiver execution');
    try {
      const recorded = validateOutcomeRecordResult(await statePort.recordOutcome(outcome), outcome.receiptId);
      if (outcome.outcome === 'observed' && recorded.outcome === 'settled' && outcome.repositoryOperation === 'apply-patch') {
        try {
          await this.mirrorSettledPatch(outcome.observedResultRevisionDigest);
        } catch (error) {
          this.hold(lease, context, claim, attempt, outcome).settledReceiptId = recorded.receiptId;
          throw error;
        }
      }
      if (outcome.outcome !== 'observed' || recorded.outcome !== 'settled') this.hold(lease, context, claim, attempt, outcome);
      return recorded;
    } catch (error: unknown) {
      this.hold(lease, context, claim, attempt, outcome);
      throw error;
    }
  }

  async recover(attemptId: string, operation?: 'apply-patch' | 'run-command'): Promise<ReconciliationResultV02> {
    const pending = this.pending.get(attemptId);
    const statePort = this.options.statePort;
    const handoff = this.options.patchRecoveryHandoff;
    if (!pending) return await this.recoverFromOpenOutcome(attemptId, operation, statePort, handoff);
    if (operation !== undefined && pending.outcome.repositoryOperation !== operation) throw notFoundRecoveryError(operation);
    if (pending.recovering) throw new Error('REPOSITORY_OUTCOME_RECOVERY_IN_PROGRESS: Recovery is already running');
    if (!statePort || !handoff) throw new Error('REPOSITORY_OUTCOME_RECOVERY_REQUIRED: StatePortV02 and its UC-04 recovery handoff are required');
    pending.recovering = true;
    try {
      if (pending.settledReceiptId !== undefined) {
        await this.finishSettlement(attemptId, pending);
        return { outcome: 'settled', receiptId: pending.settledReceiptId };
      }
      const releasePending = async () => {
        await pending.lease.release();
        this.pending.delete(attemptId);
      };
      const res = await this.reconcileTarget(pending, statePort, handoff, releasePending);
      if (res.outcome !== 'settled' && pending.releaseOnNonSettled) await releasePending();
      return res;
    } finally {
      pending.recovering = false;
    }
  }

  private async reconcileTarget(target: RecoveryTargetV02, statePort: StatePortV02, handoff: PatchRecoveryHandoffV02, onSettled?: () => Promise<void>): Promise<ReconciliationResultV02> {
    let receipt = target.reconciliationReceipt;
    if (!receipt) {
      const prepared = await handoff.prepare({ admission: target.context, claim: target.claim, attempt: target.attempt, outcome: target.outcome });
      validateRecoveryPreparation(prepared, target);
      receipt = prepared.receipt;
      // ponytail: retain exact receipt across ambiguous owner throws before awaiting statePort.
      target.reconciliationReceipt = receipt;
    }
    const needsRevision =
      !!this.options.onSettledPatch && target.outcome.repositoryOperation === 'apply-patch' && receipt.reconciliationKind === 'uncertain-attempt' && receipt.disposition === 'observed-and-accounted';
    const result = validateReconciliationResult(
      receipt.reconciliationKind === 'observed-unsettled' ? await statePort.reconcileObservedOutcome(receipt) : await statePort.reconcileUncertain(receipt, needsRevision),
      receipt.reconciliationId,
      needsRevision,
    );
    if (result.outcome === 'settled') {
      if (result.observedRevisionDigest) target.reconciledPatchRevision = result.observedRevisionDigest;
      target.settledReceiptId = result.receiptId;
      await this.mirrorTargetPatch(target);
      if (onSettled) await onSettled();
    } else {
      target.reconciliationReceipt = undefined;
    }
    return result;
  }

  private async recoverFromOpenOutcome(
    attemptId: string,
    operation: 'apply-patch' | 'run-command' | undefined,
    statePort: StatePortV02 | undefined,
    handoff: PatchRecoveryHandoffV02 | undefined,
  ): Promise<ReconciliationResultV02> {
    if (this.recoveringIds.has(attemptId)) throw new Error('REPOSITORY_OUTCOME_RECOVERY_IN_PROGRESS: Recovery is already running');
    if (!statePort?.readOpenOutcome) throw notFoundRecoveryError(operation);
    if (!handoff) throw new Error('REPOSITORY_OUTCOME_RECOVERY_REQUIRED: StatePortV02 and its UC-04 recovery handoff are required');
    this.recoveringIds.add(attemptId);
    try {
      const raw = await statePort.readOpenOutcome(attemptId);
      const validated = raw
        ? validateOpenOutcomeLookupV02(raw, {
            expectedAttemptId: attemptId,
            expectedSubjectKind: 'repository-action',
            ...(operation !== undefined ? { expectedRepositoryOperation: operation } : {}),
          })
        : undefined;
      if (!validated?.ok) throw notFoundRecoveryError(operation);
      const target: RecoveryTargetV02 = {
        context: validated.value.admission as RepositoryAdmissionContextV02,
        claim: validated.value.claim,
        attempt: validated.value.attempt,
        outcome: validated.value.outcome as RepositoryActionOutcomeReceiptV02,
      };
      const manager = this.options.workspaceManager;
      if (!manager) throw new Error('WORKSPACE_GATE_REQUIRED: A workspace manager is required for repository recovery');
      const wsId = target.context.workspaceId;
      const op = target.outcome.repositoryOperation;
      // ponytail: single-process manager checks/sets uncontended lease synchronously; pre-check avoids queuing waiters.
      if (manager.hasActiveWriterLease(wsId) || (op === 'apply-patch' && manager.hasActiveReaderLease(wsId))) {
        throw new Error(`REPOSITORY_OUTCOME_LEASE_HELD: Workspace '${wsId}' lease is held; retry via original or pending receiver`);
      }
      const lease = op === 'apply-patch' ? await manager.acquireWriteLease(wsId) : await manager.acquireReadLease(wsId);
      let keepLease = false;
      try {
        return await this.reconcileTarget(target, statePort, handoff);
      } catch (error: unknown) {
        // ponytail: retain lease and target across mirror failures or ambiguous owner throws after receipt prep.
        if (target.settledReceiptId !== undefined || target.reconciliationReceipt !== undefined) {
          keepLease = true;
          this.pending.set(attemptId, { ...target, lease, recovering: false, releaseOnNonSettled: true });
        }
        throw error;
      } finally {
        if (!keepLease) await lease.release();
      }
    } finally {
      this.recoveringIds.delete(attemptId);
    }
  }

  private async mirrorTargetPatch(target: RecoveryTargetV02): Promise<void> {
    if (target.reconciledPatchRevision || (target.outcome.outcome === 'observed' && target.outcome.repositoryOperation === 'apply-patch')) {
      await this.mirrorSettledPatch(target.reconciledPatchRevision ?? target.outcome.observedResultRevisionDigest);
    }
  }

  private async finishSettlement(attemptId: string, pending: PendingRepositoryOutcomeV02): Promise<void> {
    await this.mirrorTargetPatch(pending);
    await pending.lease.release();
    this.pending.delete(attemptId);
  }

  private hold(
    lease: WorkspaceLease,
    context: RepositoryAdmissionContextV02,
    claim: ClaimReceiptV02,
    attempt: AttemptReceiptV02,
    outcome: RepositoryActionOutcomeReceiptV02,
  ): PendingRepositoryOutcomeV02 {
    const prior = this.pending.get(attempt.attemptId);
    if (prior && prior.outcome.receiptDigest !== outcome.receiptDigest) {
      throw new Error('REPOSITORY_OUTCOME_IDENTITY_CONFLICT: A different immutable outcome already owns this attempt');
    }
    if (prior) return prior;
    const entry: PendingRepositoryOutcomeV02 = { lease, context, claim, attempt, outcome, recovering: false };
    this.pending.set(attempt.attemptId, entry);
    return entry;
  }

  private async mirrorSettledPatch(revision: string | undefined): Promise<void> {
    if (!this.options.onSettledPatch) return;
    if (!isSha256(revision)) throw new Error('MIRROR_PATCH_REVISION_REQUIRED');
    await this.options.onSettledPatch(revision);
  }
}

function isSha256(value: unknown): value is string {
  return typeof value === 'string' && /^sha256:[a-f0-9]{64}$/u.test(value);
}

export function validateOutcomeRecordResult(input: unknown, receiptId: string): OutcomeRecordResultV02 {
  if (
    !isPlainRecord(input) ||
    Object.keys(input).length !== 2 ||
    !['settled', 'recorded-unsettled', 'already-recorded', 'uncertain'].includes(String(input['outcome'])) ||
    input['receiptId'] !== receiptId
  ) {
    throw new Error('INVALID_OUTCOME_RECORD_RESULT: StatePort returned a mismatched repository outcome result');
  }
  return input as unknown as OutcomeRecordResultV02;
}

export function validateReconciliationResult(input: unknown, receiptId: string, needsRevision = false): ReconciliationResultV02 {
  if (
    !isPlainRecord(input) ||
    (needsRevision && input['outcome'] === 'settled' ? Object.keys(input).length !== 3 || !isSha256(input['observedRevisionDigest']) : Object.keys(input).length !== 2) ||
    (input['outcome'] !== 'settled' && input['outcome'] !== 'blocked' && input['outcome'] !== 'conflict') ||
    input['receiptId'] !== receiptId
  ) {
    throw new Error('INVALID_RECONCILIATION_RESULT: StatePort returned a mismatched repository recovery result');
  }
  return input as unknown as ReconciliationResultV02;
}

function sameDigest(a: unknown, b: unknown): boolean {
  return computeCanonicalSha256(a) === computeCanonicalSha256(b);
}

function validateRecoveryPreparation(prepared: PatchRecoveryPreparationV02, target: RecoveryTargetV02): void {
  if (!prepared || typeof prepared !== 'object' || !prepared.receipt || !prepared.validationContext) {
    throw new Error('REPOSITORY_RECOVERY_EVIDENCE_INVALID: UC-04 recovery handoff returned incomplete evidence');
  }
  const { receipt, validationContext: vc } = prepared;
  const { context, claim, attempt, outcome } = target;
  const expectedKind = outcome.outcome === 'uncertain' ? 'uncertain-attempt' : 'observed-unsettled';
  if (
    receipt.reconciliationKind !== expectedKind ||
    receipt.claimId !== claim.claimId ||
    receipt.attemptId !== attempt.attemptId ||
    receipt.predecessorReceiptId !== outcome.receiptId ||
    receipt.predecessorReceiptDigest !== outcome.receiptDigest ||
    receipt.subjectKind !== 'repository-action' ||
    receipt.actionDigest !== context.actionDigest ||
    receipt.admissionDigest !== computeAdmissionDigest(context) ||
    !sameDigest(vc.trustedAdmission, context) ||
    !sameDigest(vc.trustedClaim, claim) ||
    !sameDigest(vc.trustedAttempt, attempt) ||
    !sameDigest(vc.trustedPredecessor, outcome) ||
    vc.trustedClaim?.claimId !== claim.claimId ||
    vc.trustedClaim.claimDigest !== claim.claimDigest ||
    vc.trustedAttempt?.attemptId !== attempt.attemptId ||
    vc.trustedAttempt.claimId !== claim.claimId ||
    vc.trustedPredecessor?.receiptId !== outcome.receiptId ||
    vc.trustedPredecessor.receiptDigest !== outcome.receiptDigest
  ) {
    throw new Error('REPOSITORY_RECOVERY_BINDING_MISMATCH: UC-04 recovery facts do not match the held repository attempt');
  }
  const validation = validateAttemptReconciliationReceiptV02(receipt, vc as AttemptReconciliationValidationContextV02);
  if (!validation.ok) throw new Error(`INVALID_REPOSITORY_RECOVERY_RECEIPT: ${validation.errors.map(i => i.code).join(',')}`);
}

function notFoundRecoveryError(operation?: 'apply-patch' | 'run-command'): Error {
  const code = operation === 'apply-patch' ? 'PATCH_RECOVERY_NOT_FOUND' : operation === 'run-command' ? 'COMMAND_RECOVERY_NOT_FOUND' : 'REPOSITORY_OUTCOME_RECOVERY_NOT_FOUND';
  return new Error(`${code}: No open or locally held repository outcome matches this attempt`);
}

function isPlainRecord(input: unknown): input is Record<string, unknown> {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return false;
  const prototype = Object.getPrototypeOf(input);
  return prototype === Object.prototype || prototype === null;
}
