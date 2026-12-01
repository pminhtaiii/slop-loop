import { computeCanonicalSha256 } from '../identity.ts';
import type { ValidationError, ValidationResult } from '../v01/types.ts';
import { isPlainObject, rejectUnknownKeys, validateNonEmptyString, validateNonNegativeInteger } from '../v01/validation/common.ts';
import { validateNormalizedAction } from '../v01/validation/intake/actions.ts';
import { protectValidator } from './admission/snapshot.ts';
import { isApprovedPlanPatchV02, validateAttemptOutcomeReceiptV02, validateAttemptReceiptV02 } from './attempt.ts';
import type { AdmissionContextV02, AttemptOutcomeReceiptV02, AttemptReceiptV02, ClaimReceiptV02, RepositoryAdmissionContextV02, SubjectKindV02 } from './ports.ts';

export type OpenOutcomeStatusV02 = 'observed-unsettled' | 'uncertain';

export interface OpenOutcomeLookupV02 {
  readonly status: OpenOutcomeStatusV02;
  readonly admission: AdmissionContextV02;
  readonly claim: ClaimReceiptV02;
  readonly attempt: AttemptReceiptV02;
  readonly outcome: AttemptOutcomeReceiptV02;
}

export interface OpenOutcomeLookupValidationContextV02 {
  readonly expectedAttemptId?: string | undefined;
  readonly expectedSubjectKind?: SubjectKindV02 | undefined;
  readonly expectedRepositoryOperation?: 'apply-patch' | 'run-command' | undefined;
  readonly currentControlVersion?: number | undefined;
}

const LOOKUP_KEYS = ['status', 'admission', 'claim', 'attempt', 'outcome'] as const;
const CLAIM_KEYS = [
  'claimId',
  'claimDigest',
  'taskId',
  'runId',
  'subjectKind',
  'planApplicability',
  'preClaimTaskStateVersion',
  'preClaimControlVersion',
  'postClaimControlVersion',
  'epoch',
  'status',
  'reservationRefs',
] as const;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SHA256 = /^sha256:[0-9a-f]{64}$/u;

function isSafeLookupId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID.test(value) && !value.includes('..');
}

function addError(errors: ValidationError[], path: string, message: string, code: string): void {
  errors.push({ path, message, code });
}

function validateOpenOutcomeLookupImpl(input: unknown, context?: OpenOutcomeLookupValidationContextV02): ValidationResult<OpenOutcomeLookupV02> {
  const errors: ValidationError[] = [];
  if (!isPlainObject(input)) {
    return { ok: false, errors: [{ path: 'openOutcome', message: 'Open outcome lookup must be a plain object', code: 'INVALID_TYPE' }] };
  }
  rejectUnknownKeys(input, LOOKUP_KEYS, 'openOutcome', errors);
  for (const key of LOOKUP_KEYS) {
    if (!Object.hasOwn(input, key)) addError(errors, key, `Missing required field '${key}'`, 'MISSING_REQUIRED_FIELD');
  }

  const status = input['status'];
  if (status !== 'observed-unsettled' && status !== 'uncertain') {
    addError(errors, 'status', "Open outcome status must be 'observed-unsettled' or 'uncertain'", 'INVALID_OPEN_OUTCOME_STATUS');
  }

  const admission = input['admission'];
  const claim = input['claim'];
  const attempt = input['attempt'];
  const outcome = input['outcome'];
  if (!isPlainObject(admission)) addError(errors, 'admission', 'Admission must be a plain object', 'INVALID_TYPE');
  if (!isPlainObject(claim)) addError(errors, 'claim', 'Claim must be a plain object', 'INVALID_TYPE');
  if (!isPlainObject(attempt)) addError(errors, 'attempt', 'Attempt must be a plain object', 'INVALID_TYPE');
  if (!isPlainObject(outcome)) addError(errors, 'outcome', 'Outcome must be a plain object', 'INVALID_TYPE');
  if (errors.length > 0) return { ok: false, errors };

  const adm = admission as Record<string, unknown>;
  const clm = claim as Record<string, unknown>;
  const att = attempt as Record<string, unknown>;
  const out = outcome as Record<string, unknown>;

  if (adm['schemaVersion'] !== '0.2.0') addError(errors, 'admission.schemaVersion', 'Admission schemaVersion must be 0.2.0', 'INVALID_ADMISSION_SCHEMA');
  const subjectKind = adm['subjectKind'];
  if (subjectKind !== 'repository-action' && subjectKind !== 'provider-request') {
    addError(errors, 'admission.subjectKind', 'Invalid admission subjectKind', 'INVALID_SUBJECT_KIND');
  }
  if (context?.expectedSubjectKind !== undefined && subjectKind !== context.expectedSubjectKind) {
    addError(errors, 'admission.subjectKind', 'Admission subjectKind does not match caller expectation', 'SUBJECT_KIND_MISMATCH');
  }
  if (subjectKind === 'repository-action') {
    validateNonEmptyString(adm['workspaceId'], 'admission.workspaceId', errors);
    validateNonEmptyString(adm['repositoryId'], 'admission.repositoryId', errors);
    if (!isPlainObject(adm['action'])) {
      addError(errors, 'admission.action', 'Repository admission action must be an object', 'INVALID_TYPE');
    } else {
      const actionResult = validateNormalizedAction(adm['action']);
      const kind = adm['action']['kind'];
      if (!actionResult.ok || (kind !== 'apply_patch' && kind !== 'run_command')) {
        addError(errors, 'admission.action', 'Repository admission action must be apply_patch or run_command', 'INVALID_REPOSITORY_ACTION');
      }
      if (context?.expectedRepositoryOperation !== undefined) {
        const expectedKind = context.expectedRepositoryOperation === 'apply-patch' ? 'apply_patch' : 'run_command';
        if (kind !== expectedKind) {
          addError(errors, 'admission.action.kind', 'Repository action does not match caller operation', 'REPOSITORY_OPERATION_MISMATCH');
        }
      }
    }
  }

  rejectUnknownKeys(clm, CLAIM_KEYS, 'claim', errors);
  if (!isSafeLookupId(clm['claimId'])) addError(errors, 'claim.claimId', 'Claim id must be a safe storage identifier', 'INVALID_CLAIM_ID');
  validateNonEmptyString(clm['claimDigest'], 'claim.claimDigest', errors);
  if (typeof clm['claimDigest'] !== 'string' || !SHA256.test(clm['claimDigest'])) {
    addError(errors, 'claim.claimDigest', 'Claim digest must be a canonical sha256 digest', 'INVALID_CLAIM_DIGEST');
  } else {
    const recomputed = computeCanonicalSha256({ ...clm, claimDigest: undefined });
    if (recomputed !== clm['claimDigest']) addError(errors, 'claim.claimDigest', 'Claim digest does not match claim contents', 'CLAIM_DIGEST_MISMATCH');
  }
  if (clm['status'] !== 'claimed') addError(errors, 'claim.status', "Claim receipt status must be 'claimed'", 'INVALID_CLAIM_STATUS');
  validateNonNegativeInteger(clm['preClaimTaskStateVersion'], 'claim.preClaimTaskStateVersion', errors);
  const preClaimControl = validateNonNegativeInteger(clm['preClaimControlVersion'], 'claim.preClaimControlVersion', errors);
  const postClaimControl = validateNonNegativeInteger(clm['postClaimControlVersion'], 'claim.postClaimControlVersion', errors);
  if (preClaimControl !== undefined && postClaimControl !== undefined && postClaimControl !== preClaimControl + 1) {
    addError(errors, 'claim.postClaimControlVersion', 'Claim must advance control version by 1', 'CLAIM_CONTROL_VERSION_MISMATCH');
  }
  if (
    clm['taskId'] !== adm['taskId'] ||
    clm['runId'] !== adm['runId'] ||
    clm['subjectKind'] !== adm['subjectKind'] ||
    clm['planApplicability'] !== adm['planApplicability'] ||
    clm['preClaimTaskStateVersion'] !== adm['expectedTaskStateVersion'] ||
    clm['preClaimControlVersion'] !== adm['expectedControlVersion'] ||
    clm['epoch'] !== adm['expectedEpoch']
  ) {
    addError(errors, 'claim', 'Claim receipt does not match admission identity and versions', 'CLAIM_ADMISSION_MISMATCH');
  }

  if (!isSafeLookupId(att['attemptId'])) addError(errors, 'attempt.attemptId', 'Attempt id must be a safe storage identifier', 'INVALID_ATTEMPT_ID');
  if (context?.expectedAttemptId !== undefined && att['attemptId'] !== context.expectedAttemptId) {
    addError(errors, 'attempt.attemptId', 'Attempt id does not match requested attempt', 'ATTEMPT_ID_MISMATCH');
  }

  const isRepairPatch = subjectKind === 'repository-action' && isPlainObject(adm['action']) && isApprovedPlanPatchV02(adm as unknown as RepositoryAdmissionContextV02);
  if (typeof clm['taskId'] === 'string' && typeof clm['claimId'] === 'string' && typeof att['attemptId'] === 'string' && typeof clm['epoch'] === 'number') {
    const attemptValidation = validateAttemptReceiptV02(att, {
      expectedTaskId: clm['taskId'],
      expectedClaimId: clm['claimId'],
      expectedAttemptId: context?.expectedAttemptId ?? att['attemptId'],
      expectedEpoch: clm['epoch'],
      isRepairPatch,
    });
    if (!attemptValidation.ok) errors.push(...attemptValidation.errors);
  } else {
    addError(errors, 'attempt', 'Attempt validation requires valid claim and attempt identifiers', 'INVALID_ATTEMPT_CONTEXT');
  }

  if (!isSafeLookupId(out['receiptId'])) addError(errors, 'outcome.receiptId', 'Outcome receipt id must be a safe storage identifier', 'INVALID_OUTCOME_RECEIPT_ID');
  const expectedOutcome = status === 'observed-unsettled' ? 'observed' : 'uncertain';
  if (out['outcome'] !== expectedOutcome) {
    addError(errors, 'outcome.outcome', 'Outcome receipt status does not match open outcome status', 'OUTCOME_STATUS_MISMATCH');
  }
  if (context?.expectedRepositoryOperation !== undefined && (out['subjectKind'] !== 'repository-action' || out['repositoryOperation'] !== context.expectedRepositoryOperation)) {
    addError(errors, 'outcome.repositoryOperation', 'Outcome repository operation does not match caller operation', 'REPOSITORY_OPERATION_MISMATCH');
  }

  if (errors.length === 0) {
    const postBeginControlVersion = att['postBeginControlVersion'] as number;
    const outcomeValidation = validateAttemptOutcomeReceiptV02(out, {
      trustedAdmission: adm as unknown as AdmissionContextV02,
      trustedClaim: clm as unknown as ClaimReceiptV02,
      trustedAttempt: att as unknown as AttemptReceiptV02,
      currentClaimStatus: 'attempting',
      currentTaskStateVersion: att['postBeginTaskStateVersion'] as number,
      currentControlVersion: context?.currentControlVersion ?? postBeginControlVersion,
      currentEpoch: att['epoch'] as number,
    });
    if (!outcomeValidation.ok) errors.push(...outcomeValidation.errors);
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: input as unknown as OpenOutcomeLookupV02 };
}

export const validateOpenOutcomeLookupV02 = protectValidator(validateOpenOutcomeLookupImpl);
