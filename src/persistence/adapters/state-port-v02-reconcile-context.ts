/** Recovery-evidence checks and settlement bindings; forwards shared reconciliation context construction. */
import { computeCanonicalSha256, validateProviderUsage } from '../../contracts/foundation/uc03.ts';
import type { AttemptReconciliationReceiptV02 } from '../../contracts/foundation/uc03.ts';
import { isSafeStorageId } from '../store.ts';
import { equal, isRepositoryPatch, safeRef } from './state-port-v02-admission.ts';
import type { RecoveryEvidenceV02, SettlementBindingV02, StoredClaimV02 } from './state-port-v02-types.ts';
import { SHA256 } from './state-port-v02-types.ts';

export { reconciliationContext } from './trusted-context.ts';

export function isValidRecoveryEvidence(evidence: RecoveryEvidenceV02, claim: StoredClaimV02): boolean {
  if (!safeRef(evidence.effectEvidenceRef) || !Array.isArray(evidence.accountingEvidenceRefs) || !evidence.accountingEvidenceRefs.length || !evidence.accountingEvidenceRefs.every(ref => safeRef(ref)))
    return false;
  if (claim.context.subjectKind === 'provider-request') {
    return evidence.observedUsage !== undefined && validateProviderUsage(evidence.observedUsage).ok && evidence.observedRevisionDigest === undefined && evidence.invalidatedEvidence === undefined;
  }
  if (isRepositoryPatch(claim.context)) {
    if (
      evidence.observedUsage !== undefined ||
      typeof evidence.observedRevisionDigest !== 'string' ||
      !SHA256.test(evidence.observedRevisionDigest) ||
      !Array.isArray(evidence.invalidatedEvidence) ||
      !evidence.invalidatedEvidence.every(ref => safeRef(ref)) ||
      new Set(evidence.invalidatedEvidence.map(ref => ref.reference)).size !== evidence.invalidatedEvidence.length
    )
      return false;
    return (
      evidence.effectEvidenceRef.digest ===
      computeCanonicalSha256({
        schemaVersion: 'uc03-observed-patch-recovery/0.2-draft',
        predecessorReceiptId: evidence.predecessorReceiptId,
        effectConfirmation: true,
        observedRevisionDigest: evidence.observedRevisionDigest,
        invalidatedEvidence: evidence.invalidatedEvidence,
        accountingEvidenceRefs: evidence.accountingEvidenceRefs,
      })
    );
  }
  return evidence.observedUsage === undefined && evidence.observedRevisionDigest === undefined && evidence.invalidatedEvidence === undefined;
}

/** The binding written with the settled claim: names the exact receipt, which the writer alone wrote. */
export function settlementBinding(receipt: AttemptReconciliationReceiptV02): SettlementBindingV02 {
  return { reconciliationId: receipt.reconciliationId, receiptDigest: receipt.reconciliationDigest };
}

export function isValidSettlementBinding(value: unknown): value is SettlementBindingV02 {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== 2 || !keys.includes('reconciliationId') || !keys.includes('receiptDigest')) return false;
  const record = value as Record<string, unknown>;
  return typeof record['reconciliationId'] === 'string' && isSafeStorageId(record['reconciliationId']) && typeof record['receiptDigest'] === 'string' && SHA256.test(record['receiptDigest']);
}

export function pendingBindingConflicts(claim: StoredClaimV02, expected: SettlementBindingV02): boolean {
  return claim.pendingSettlement !== undefined && (!isValidSettlementBinding(claim.pendingSettlement) || !equal(claim.pendingSettlement, expected));
}

export function clearPendingSettlement(claim: StoredClaimV02): StoredClaimV02 {
  const next = { ...claim };
  delete (next as { pendingSettlement?: SettlementBindingV02 }).pendingSettlement;
  return next;
}
