import { freeGroqIdentity } from '../../free-groq.ts';
import { computeCanonicalSha256, isCanonicalRelativePath, isProtectedPath } from '../identity.ts';
import type { ValidationError, ValidationResult } from '../v01/types.ts';
import { isPlainObject, rejectUnknownKeys, validateNonEmptyString, validateNonNegativeInteger } from '../v01/validation/common.ts';
import { computeAdmissionDigest } from './admission.ts';
import { validateProviderAdmissionV02 as validateProviderAdmissionBodyV02 } from './admission/provider.ts';
import { validateRepositoryAdmissionV02 as validateRepositoryAdmissionBodyV02 } from './admission/repository.ts';
import { protectValidator } from './admission/snapshot.ts';
import { isApprovedPlanPatchV02, validateAttemptOutcomeReceiptV02, validateAttemptReceiptV02 } from './attempt.ts';
import type { AdmissionContextV02, AttemptOutcomeReceiptV02, AttemptReceiptV02, ClaimReceiptV02, ProviderAdmissionTrustedContextV02, SubjectKindV02 } from './ports.ts';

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
const CHECK_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const SHA256 = /^sha256:[0-9a-f]{64}$/u;

function isSafeLookupId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID.test(value) && !value.includes('..');
}

function isNonEmptyText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function addError(errors: ValidationError[], path: string, message: string, code: string): void {
  errors.push({ path, message, code });
}

function pushPrefixedErrors(errors: ValidationError[], prefix: string, nested: readonly ValidationError[]): void {
  for (const item of nested) {
    errors.push({
      path: item.path ? `${prefix}.${item.path}` : prefix,
      message: item.message,
      code: item.code,
    });
  }
}

function validateOptionalAdmissionFields(input: Record<string, unknown>, subject: SubjectKindV02, errors: ValidationError[]): void {
  const fields = subject === 'repository-action' ? ['diagnosticPurpose', 'taskCriteriaDigest', 'checkSetDigest', 'testPath', 'checkId'] : ['diagnosticPurpose', 'taskCriteriaDigest'];
  for (const field of fields) {
    if (Object.hasOwn(input, field) && !isNonEmptyText(input[field])) {
      addError(errors, `admission.${field}`, `Invalid optional admission field '${field}'`, 'INVALID_OPTIONAL_FIELD');
    }
  }
  if (Object.hasOwn(input, 'testPath') && typeof input['testPath'] === 'string' && (!isCanonicalRelativePath(input['testPath']) || isProtectedPath(input['testPath']))) {
    addError(errors, 'admission.testPath', 'Admission testPath must be canonical and non-protected', 'INVALID_TEST_PATH');
  }
  if (Object.hasOwn(input, 'checkId') && typeof input['checkId'] === 'string' && !CHECK_ID.test(input['checkId'])) {
    addError(errors, 'admission.checkId', 'Admission checkId format is invalid', 'INVALID_CHECK_ID');
  }
  if (Object.hasOwn(input, 'admissionDigest') && (!isNonEmptyText(input['admissionDigest']) || input['admissionDigest'] !== computeAdmissionDigest(input))) {
    addError(errors, 'admission.admissionDigest', 'Admission digest does not match admission contents', 'ADMISSION_DIGEST_MISMATCH');
  }
}

// ponytail: derive structural identity expectations from the persisted record itself so historical
// admissions validate against the provider boundary schema without enforcing live version/authority state.
function buildStructuralProviderTrustedContext(adm: Record<string, unknown>): ProviderAdmissionTrustedContextV02 {
  const provId = isPlainObject(adm['providerIdentity']) ? adm['providerIdentity'] : {};
  const bounds = isPlainObject(adm['finiteBounds']) ? adm['finiteBounds'] : {};
  const req = isPlainObject(adm['providerRequest']) ? adm['providerRequest'] : {};
  const str = (value: unknown, fallback: string): string => (isNonEmptyText(value) ? value : fallback);
  const nonNegInt = (value: unknown, fallback: number): number => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : fallback);
  const posInt = (value: unknown, fallback: number): number => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : fallback);
  const posNum = (value: unknown, fallback: number): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback);
  return {
    subjectKind: 'provider-request',
    taskStateSchemaVersion: str(adm['taskStateSchemaVersion'], '0.2.0'),
    expectedTaskStateVersion: nonNegInt(adm['expectedTaskStateVersion'], 0),
    controlSchemaVersion: str(adm['controlSchemaVersion'], '0.2.0'),
    expectedControlVersion: nonNegInt(adm['expectedControlVersion'], 0),
    expectedEpoch: nonNegInt(adm['expectedEpoch'], 0),
    taskId: str(adm['taskId'], '__invalid_task_id__'),
    runId: str(adm['runId'], '__invalid_run_id__'),
    runnableNode: str(adm['runnableNode'], 'Repair'),
    planApplicability: adm['planApplicability'] === 'pre-plan-diagnostic' ? 'pre-plan-diagnostic' : 'approved-plan',
    role: adm['role'] === 'reviewer' ? 'reviewer' : 'coder',
    providerRequestId: str(adm['providerRequestId'], '__invalid_provider_request_id__'),
    requestContentDigest: str(adm['requestContentDigest'], '__invalid_request_content_digest__'),
    providerAdmissionReceiptRef: '__structural__',
    providerAdmissionReceiptDigest: '__structural__',
    requestReservationReceipt: str(adm['requestReservationReceipt'], '__invalid_reservation_ref__'),
    budgetRefs: [],
    providerIdentity: {
      providerId: str(provId['providerId'], '__invalid_provider_id__'),
      modelId: str(provId['modelId'], '__invalid_model_id__'),
      configId: str(provId['configId'], '__invalid_config_id__'),
      configVersion: str(provId['configVersion'], '1.0.0'),
      pricingPolicyId: str(provId['pricingPolicyId'], '__invalid_pricing_policy_id__'),
      pricingPolicyVersion: str(provId['pricingPolicyVersion'], '1.0.0'),
      issuerKeyRef: str(provId['issuerKeyRef'], '__invalid_issuer_key_ref__'),
      decisionAuthorityGeneration: posInt(provId['decisionAuthorityGeneration'], 1),
    },
    requestLimits: {
      timeoutMs: posInt(req['timeoutMs'], 1),
      maxInputTokens: posInt(bounds['maxInputTokens'], 1),
      maxOutputTokens: posInt(bounds['maxOutputTokens'], 1),
      maxBillableTokens: posInt(bounds['maxBillableTokens'], 1),
      maxCostUsd: bounds['maxCostUsd'] === 0 && freeGroqIdentity(provId['providerId'], provId['modelId'], provId['configId']) ? 0 : posNum(bounds['maxCostUsd'], 1),
    },
  };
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

  // ponytail: validate the full persisted admission boundary (including policyAuthorityRef and receipts)
  // before deriving trustedAdmission or checking approved-plan patch status.
  let validatedAdmission: AdmissionContextV02 | undefined;
  if (subjectKind === 'repository-action') {
    validateOptionalAdmissionFields(adm, 'repository-action', errors);
    const repoAdmission = validateRepositoryAdmissionBodyV02(adm);
    if (!repoAdmission.ok) {
      pushPrefixedErrors(errors, 'admission', repoAdmission.errors);
    } else {
      const repoContext = repoAdmission.value;
      const kind = repoContext.action.kind;
      if (kind !== 'apply_patch' && kind !== 'run_command') {
        addError(errors, 'admission.action', 'Repository admission action must be apply_patch or run_command', 'INVALID_REPOSITORY_ACTION');
      } else if (context?.expectedRepositoryOperation !== undefined) {
        const expectedKind = context.expectedRepositoryOperation === 'apply-patch' ? 'apply_patch' : 'run_command';
        if (kind !== expectedKind) {
          addError(errors, 'admission.action.kind', 'Repository action does not match caller operation', 'REPOSITORY_OPERATION_MISMATCH');
        }
      }
      if (repoContext.actionDecisionReceipt && repoContext.actionDecisionReceipt.evaluationReceiptRef !== repoContext.policyEvaluationReceipt.receiptId) {
        addError(errors, 'admission.actionDecisionReceipt.evaluationReceiptRef', 'Action decision receipt does not reference admission policy evaluation receipt', 'EVALUATION_RECEIPT_MISMATCH');
      }
      validatedAdmission = repoContext;
    }
  } else if (subjectKind === 'provider-request') {
    validateOptionalAdmissionFields(adm, 'provider-request', errors);
    const providerAdmission = validateProviderAdmissionBodyV02(adm, buildStructuralProviderTrustedContext(adm));
    if (!providerAdmission.ok) {
      pushPrefixedErrors(errors, 'admission', providerAdmission.errors);
    } else {
      const { providerRequest: req, finiteBounds: bounds } = providerAdmission.value;
      let boundsValid = true;
      for (const field of ['maxInputTokens', 'maxOutputTokens', 'maxBillableTokens', 'maxCostUsd'] as const) {
        if (req[field] > bounds[field]) {
          addError(errors, `admission.finiteBounds.${field}`, 'Provider request exceeds declared finiteBounds', 'PROVIDER_BOUND_EXCEEDED');
          boundsValid = false;
        }
      }
      if (boundsValid) validatedAdmission = providerAdmission.value;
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

  const isRepairPatch = validatedAdmission?.subjectKind === 'repository-action' && isApprovedPlanPatchV02(validatedAdmission);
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

  if (errors.length === 0 && validatedAdmission !== undefined) {
    const postBeginControlVersion = att['postBeginControlVersion'] as number;
    const outcomeValidation = validateAttemptOutcomeReceiptV02(out, {
      trustedAdmission: validatedAdmission,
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
