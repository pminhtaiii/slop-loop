import { computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import { computeAdmissionDigest } from '../contracts/foundation/uc03/v02/admission.ts';
import { computeAttemptOutcomeDigest, validateAttemptReconciliationReceiptV02, validateRepositoryActionOutcomeReceiptV02 } from '../contracts/foundation/uc03/v02/attempt.ts';
import type { AttemptReconciliationValidationContextV02 } from '../contracts/foundation/uc03/v02/attempt.ts';
import type {
  AttemptReceiptV02,
  AttemptReconciliationReceiptV02,
  ClaimReceiptV02,
  OutcomeRecordResultV02,
  ReconciliationResultV02,
  RepositoryActionOutcomeReceiptV02,
  RepositoryAdmissionContextV02,
} from '../contracts/foundation/uc03/v02/ports.ts';
import type { StructuredExecutionResult } from './docker-workspace.ts';
import type { PatchRecoveryPreparationV02 } from './repository-types.ts';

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

export interface RecoveryTargetV02 {
  readonly context: RepositoryAdmissionContextV02;
  readonly claim: ClaimReceiptV02;
  readonly attempt: AttemptReceiptV02;
  readonly outcome: RepositoryActionOutcomeReceiptV02;
  reconciliationReceipt?: AttemptReconciliationReceiptV02 | undefined;
  recoveryObservedRevision?: string | undefined;
  reconciledPatchRevision?: string;
  settledReceiptId?: string | undefined;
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

export function isSha256(value: unknown): value is string {
  return typeof value === 'string' && /^sha256:[a-f0-9]{64}$/u.test(value);
}

export function sameDigest(a: unknown, b: unknown): boolean {
  return computeCanonicalSha256(a) === computeCanonicalSha256(b);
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

export function validateRecoveryPreparation(prepared: PatchRecoveryPreparationV02, target: RecoveryTargetV02): void {
  if (!prepared || typeof prepared !== 'object' || !prepared.receipt || !prepared.validationContext) {
    throw new Error('REPOSITORY_RECOVERY_EVIDENCE_INVALID: UC-04 recovery handoff returned incomplete evidence');
  }
  const { receipt, validationContext: vc } = prepared;
  const { context, claim, attempt, outcome } = target;
  if (
    prepared.observedRevisionDigest !== undefined &&
    (!isSha256(prepared.observedRevisionDigest) ||
      outcome.repositoryOperation !== 'apply-patch' ||
      (outcome.outcome === 'observed' && prepared.observedRevisionDigest !== outcome.observedResultRevisionDigest))
  )
    throw new Error('REPOSITORY_RECOVERY_EVIDENCE_INVALID: Invalid owner-observed patch revision');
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

export function notFoundRecoveryError(operation?: 'apply-patch' | 'run-command'): Error {
  const code = operation === 'apply-patch' ? 'PATCH_RECOVERY_NOT_FOUND' : operation === 'run-command' ? 'COMMAND_RECOVERY_NOT_FOUND' : 'REPOSITORY_OUTCOME_RECOVERY_NOT_FOUND';
  return new Error(`${code}: No open or locally held repository outcome matches this attempt`);
}

function isPlainRecord(input: unknown): input is Record<string, unknown> {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return false;
  const prototype = Object.getPrototypeOf(input);
  return prototype === Object.prototype || prototype === null;
}
