import { computeCanonicalSha256 } from '../identity.ts';
import type { AdmissionContextV02, AttemptOutcomeReceiptV02, AttemptReceiptV02, ClaimReceiptV02, ProviderAdmissionContextV02, SafeReferenceV02 } from './ports.ts';

export const POSSIBLE_LAUNCH_EVIDENCE_PREFIX = 'provider-launch-attempted:';
const FENCED_BEFORE_TRANSPORT_RESULT_DIGEST = computeCanonicalSha256({ outcome: 'fenced-before-transport' });

export type PossibleLaunchEvidenceVerdict = 'absent' | 'present-valid' | 'malformed';

export function possibleLaunchEvidenceReference(attemptId: string): string {
  return `${POSSIBLE_LAUNCH_EVIDENCE_PREFIX}${attemptId}`;
}

export function computePossibleLaunchEvidenceDigest(admission: ProviderAdmissionContextV02, claim: ClaimReceiptV02, attempt: AttemptReceiptV02): string {
  return computeCanonicalSha256({
    schemaVersion: 'uc03-provider-launch-evidence/0.2-draft',
    kind: 'possible-launch',
    taskId: claim.taskId,
    runId: claim.runId,
    claimId: claim.claimId,
    claimDigest: claim.claimDigest,
    attemptId: attempt.attemptId,
    providerRequestId: admission.providerRequestId,
    requestContentDigest: admission.requestContentDigest,
    executorIdentity: attempt.executorIdentity,
    postBeginControlVersion: attempt.postBeginControlVersion,
    epoch: attempt.epoch,
  });
}

export function buildPossibleLaunchEvidenceRef(admission: ProviderAdmissionContextV02, claim: ClaimReceiptV02, attempt: AttemptReceiptV02): SafeReferenceV02 {
  return {
    reference: possibleLaunchEvidenceReference(attempt.attemptId),
    digest: computePossibleLaunchEvidenceDigest(admission, claim, attempt),
  };
}

export function inspectPossibleLaunchEvidence(admission: AdmissionContextV02, claim: ClaimReceiptV02, attempt: AttemptReceiptV02, outcome: AttemptOutcomeReceiptV02): PossibleLaunchEvidenceVerdict {
  if (!Array.isArray(outcome.evidenceRefs)) return 'malformed';
  const matches: SafeReferenceV02[] = [];
  for (const ref of outcome.evidenceRefs) {
    if (!ref || typeof ref !== 'object' || typeof ref.reference !== 'string' || typeof ref.digest !== 'string') return 'malformed';
    if (ref.reference.startsWith(POSSIBLE_LAUNCH_EVIDENCE_PREFIX)) matches.push(ref);
  }
  if (matches.length === 0) return 'absent';
  if (matches.length > 1) return 'malformed';
  const candidate = matches[0];
  if (
    !candidate ||
    admission.subjectKind !== 'provider-request' ||
    outcome.subjectKind !== 'provider-request' ||
    outcome.outcome !== 'uncertain' ||
    outcome.claimId !== claim.claimId ||
    outcome.attemptId !== attempt.attemptId ||
    outcome.resultRef?.digest === FENCED_BEFORE_TRANSPORT_RESULT_DIGEST ||
    candidate.reference !== possibleLaunchEvidenceReference(attempt.attemptId) ||
    candidate.digest !== computePossibleLaunchEvidenceDigest(admission, claim, attempt)
  ) {
    return 'malformed';
  }
  return 'present-valid';
}
