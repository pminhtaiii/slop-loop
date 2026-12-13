/** Builds validation contexts from stored evidence; callers retain operation eligibility checks. */
import { computeCanonicalSha256 } from '../../contracts/foundation/uc03.ts';
import type {
  AttemptOutcomeReceiptV02,
  AttemptOutcomeValidationContextV02,
  AttemptReconciliationReceiptV02,
  AttemptReconciliationValidationContextV02,
  SafeReferenceV02,
  TaskState,
} from '../../contracts/foundation/uc03.ts';
import type { ControlRecordV02, FenceProofV02, RecoveryEvidenceV02, StoredAttemptV02, StoredClaimV02 } from './state-port-v02-types.ts';

type TrustedClaim = Pick<StoredClaimV02, 'context' | 'receipt' | 'attemptId' | 'dispatchConfirmed'> & { readonly status: StoredClaimV02['status'] | 'outcome-recorded' };
type TrustedAttempt = Pick<StoredAttemptV02, 'receipt' | 'claimId' | 'dispatchConfirmed'> & { readonly status: StoredAttemptV02['status'] | 'outcome-recorded' };
type TrustedControl = Pick<ControlRecordV02, 'controlVersion' | 'epoch'>;

/** A confirmation on another attempt cannot promote this claim's validation status. */
function hasMatchingConfirmation(claim: TrustedClaim, attempt: TrustedAttempt): boolean {
  const matching =
    claim.attemptId === attempt.receipt.attemptId &&
    attempt.claimId === claim.receipt.claimId &&
    attempt.receipt.claimId === claim.receipt.claimId &&
    attempt.receipt.taskId === claim.receipt.taskId &&
    attempt.receipt.epoch === claim.receipt.epoch;
  return claim.status === 'dispatched' || claim.dispatchConfirmed === true || (matching && (attempt.status === 'dispatched' || attempt.dispatchConfirmed === true));
}

export function outcomeContext(claim: TrustedClaim, attempt: TrustedAttempt, task: Pick<TaskState, 'stateVersion'>, control: TrustedControl): AttemptOutcomeValidationContextV02 {
  return {
    trustedAdmission: claim.context,
    trustedClaim: claim.receipt,
    trustedAttempt: attempt.receipt,
    currentClaimStatus: hasMatchingConfirmation(claim, attempt) ? 'dispatched' : 'attempting',
    currentTaskStateVersion: task.stateVersion,
    currentControlVersion: control.controlVersion,
    currentEpoch: control.epoch,
  };
}

export function reconciliationContext(
  claim: TrustedClaim,
  attempt: TrustedAttempt,
  predecessor: AttemptOutcomeReceiptV02,
  _receipt: AttemptReconciliationReceiptV02,
  task: Pick<TaskState, 'stateVersion'>,
  control: TrustedControl,
  evidenceRefs: readonly SafeReferenceV02[],
  evidence?: RecoveryEvidenceV02,
  fence?: FenceProofV02,
): AttemptReconciliationValidationContextV02 {
  // Eligibility can include an interrupted claim tail; the stored predecessor owns its journal status.
  const status = predecessor.outcome === 'uncertain' ? 'uncertain' : 'observed-unsettled';
  return {
    trustedAdmission: claim.context,
    trustedClaim: claim.receipt,
    currentClaimStatus: status,
    predecessorJournalStatus: status,
    trustedAttempt: attempt.receipt,
    trustedPredecessor: predecessor,
    predecessorReceiptDigest: predecessor.receiptDigest,
    currentTaskStateVersion: task.stateVersion,
    currentControlVersion: control.controlVersion,
    currentEpoch: control.epoch,
    trustedEvidenceRefs: evidenceRefs,
    trustedAccountingIdentityDigest: computeCanonicalSha256({ predecessorReceiptDigest: predecessor.receiptDigest, reservationRefs: claim.receipt.reservationRefs }),
    ...(evidence
      ? {
          trustedObservedEffectRef: evidence.effectEvidenceRef,
          trustedAccountingEvidenceRefs: evidence.accountingEvidenceRefs,
          ...(evidence.observedUsage ? { trustedObservedUsage: evidence.observedUsage } : {}),
        }
      : {}),
    // The receipt names the pre-fence recipient; the raised generation is carried separately.
    ...(fence ? { trustedFencingProof: { fencedRecipientIdentity: fence.recipientIdentity, fencingGeneration: fence.fencingGeneration, proofRef: fence.proofRef } } : {}),
  };
}
