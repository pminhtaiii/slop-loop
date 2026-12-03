/**
 * Provider outcome receipt construction and dispatch confirmation helpers for UC-03 v0.2 host model ingress.
 *
 * Split out of `model-v02.ts` to keep that file inside the 20 KB source bound.
 */
import { buildPossibleLaunchEvidenceRef } from '../contracts/foundation/uc03/v02/provider-launch-evidence.ts';
import { safeSnapshot } from '../contracts/foundation/uc03/v02/admission/snapshot.ts';
import {
  type AttemptReceiptV02,
  type ClaimReceiptV02,
  type ProviderAdmissionContextV02,
  type ProviderRequest,
  type ProviderRequestOutcomeReceiptV02,
  type ProviderUsage,
  type StatePortV02,
  computeAdmissionDigest,
  computeAttemptOutcomeDigest,
  computeCanonicalSha256,
} from '../contracts/foundation/uc03.ts';

export function buildProviderOutcomeReceipt(
  context: ProviderAdmissionContextV02,
  claim: ClaimReceiptV02,
  attempt: AttemptReceiptV02,
  outcome: 'observed' | 'uncertain',
  rawPayload: unknown,
  observedUsage?: ProviderUsage,
  possibleLaunch = false,
): ProviderRequestOutcomeReceiptV02 {
  const references = [context.requestReservationReceipt, ...context.budgetRefs];
  const receiptId = `prov-out-${attempt.attemptId}`;
  const resultRef = { reference: `res-${attempt.attemptId}`, digest: computeCanonicalSha256(rawPayload) };
  const evidenceRefs = [
    { reference: `ev-${attempt.attemptId}`, digest: computeCanonicalSha256(rawPayload) },
    ...(possibleLaunch && outcome === 'uncertain' ? [buildPossibleLaunchEvidenceRef(context, claim, attempt)] : []),
  ];

  const raw: Record<string, unknown> = {
    receiptId,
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
      epoch: context.expectedEpoch,
    },
    resultRef,
    evidenceRefs,
    proposedEffects: {
      taskTransition: { kind: 'none' },
      revision: { kind: 'not-applicable' },
      invalidatedEvidence: [],
      accounting: {
        disposition: outcome === 'observed' ? 'settle' : 'hold',
        reservationRefs: references,
        ...(observedUsage !== undefined ? { observedUsage } : {}),
      },
    },
    subjectKind: 'provider-request',
    planApplicability: context.planApplicability,
    providerRequestId: context.providerRequestId,
    requestContentDigest: context.requestContentDigest,
    role: context.role,
    outcome,
    providerAdmissionReceiptRef: context.providerAdmissionReceipt.receiptId,
    providerAdmissionReceiptDigest: context.providerAdmissionReceipt.receiptDigest,
    requestReservationReceiptRef: context.requestReservationReceipt,
    providerIdentity: context.providerIdentity,
    budgetRefs: [...context.budgetRefs],
    ...(observedUsage !== undefined ? { observedUsage } : {}),
    ...(context.planApplicability === 'approved-plan'
      ? {
          planBindingDigest: context.planBindingDigest,
          planDecisionRef: context.planDecisionRef,
          ...(context.diagnosticPurpose !== undefined ? { diagnosticPurpose: context.diagnosticPurpose } : {}),
          ...(context.taskCriteriaDigest !== undefined ? { taskCriteriaDigest: context.taskCriteriaDigest } : {}),
        }
      : {
          diagnosticPurpose: context.diagnosticPurpose,
          taskCriteriaDigest: context.taskCriteriaDigest,
        }),
  };

  return {
    ...raw,
    receiptDigest: computeAttemptOutcomeDigest(raw),
  } as unknown as ProviderRequestOutcomeReceiptV02;
}

const CONFIRM_KEYS = new Set(['outcome', 'claimId', 'attemptId', 'controlVersion']);

export async function confirmModelDispatch(
  statePort: StatePortV02,
  claim: ClaimReceiptV02,
  attempt: AttemptReceiptV02,
  payloadDigest: string,
): Promise<{ readonly confirmed: true; readonly controlVersion: number } | { readonly confirmed: false }> {
  if (typeof statePort.confirmDispatch !== 'function') return { confirmed: false };
  try {
    const raw = await statePort.confirmDispatch({
      claimId: claim.claimId,
      attemptId: attempt.attemptId,
      payloadDigest,
      expectedControlVersion: attempt.postBeginControlVersion,
      expectedEpoch: attempt.epoch,
    });
    const snapshot = safeSnapshot(raw);
    if (!snapshot.ok || !snapshot.value || typeof snapshot.value !== 'object' || Array.isArray(snapshot.value)) {
      return { confirmed: false };
    }
    const record = snapshot.value as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.some(key => !CONFIRM_KEYS.has(key))) return { confirmed: false };
    if (record['claimId'] !== claim.claimId || record['attemptId'] !== attempt.attemptId) return { confirmed: false };
    if (record['outcome'] !== 'dispatched' && record['outcome'] !== 'already-dispatched') return { confirmed: false };
    const controlVersion = record['controlVersion'];
    if (controlVersion !== undefined) {
      if (typeof controlVersion !== 'number' || !Number.isSafeInteger(controlVersion) || controlVersion < attempt.postBeginControlVersion + 1) {
        return { confirmed: false };
      }
    }
    return { confirmed: true, controlVersion: controlVersion ?? attempt.postBeginControlVersion + 1 };
  } catch {
    return { confirmed: false };
  }
}

export interface DispatchConfirmationTracker {
  readonly confirmed: boolean;
  readonly failed: boolean;
  readonly controlVersion: number;
  confirmLaunch(): Promise<boolean>;
  closeAndSettle(): Promise<void>;
}

export function createDispatchConfirmationTracker(statePort: StatePortV02, claim: ClaimReceiptV02, attempt: AttemptReceiptV02, payloadDigest: string): DispatchConfirmationTracker {
  let confirmed = false;
  let failed = false;
  let controlVersion = attempt.postBeginControlVersion;
  let invoked = false;
  let closed = false;
  let inFlight: Promise<boolean> | null = null;

  return {
    get confirmed() {
      return confirmed;
    },
    get failed() {
      return failed;
    },
    get controlVersion() {
      return controlVersion;
    },
    async confirmLaunch(): Promise<boolean> {
      if (invoked || closed) return false;
      invoked = true;
      const pending = confirmModelDispatch(statePort, claim, attempt, payloadDigest).then(result => {
        if (result.confirmed) {
          confirmed = true;
          controlVersion = result.controlVersion;
          return true;
        }
        failed = true;
        return false;
      });
      inFlight = pending;
      return pending;
    },
    async closeAndSettle(): Promise<void> {
      closed = true;
      if (inFlight !== null) await inFlight;
    },
  };
}

export function computeProviderRequestIdentity(request: ProviderRequest, context: ProviderAdmissionContextV02): string {
  const immutableAdmission = { ...context };
  Reflect.deleteProperty(immutableAdmission, 'expectedControlVersion');
  Reflect.deleteProperty(immutableAdmission, 'admissionDigest');
  return computeCanonicalSha256({ request, admission: immutableAdmission });
}

export function isNeutralClaimReceipt(input: unknown): boolean {
  const snapshot = safeSnapshot(input);
  const claimKeys = [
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
  ];
  if (!snapshot.ok || !snapshot.value || typeof snapshot.value !== 'object' || Array.isArray(snapshot.value)) return false;
  const copy = snapshot.value as Record<string, unknown>;
  return (
    Object.keys(copy).length === claimKeys.length &&
    claimKeys.every(key => Object.hasOwn(copy, key)) &&
    copy['claimId'] === '' &&
    copy['claimDigest'] === '' &&
    copy['taskId'] === '' &&
    copy['runId'] === '' &&
    copy['subjectKind'] === 'repository-action' &&
    copy['planApplicability'] === 'pre-plan-diagnostic' &&
    copy['preClaimTaskStateVersion'] === 0 &&
    copy['preClaimControlVersion'] === 0 &&
    copy['postClaimControlVersion'] === 0 &&
    copy['epoch'] === 0 &&
    copy['status'] === 'claimed' &&
    Array.isArray(copy['reservationRefs']) &&
    copy['reservationRefs'].length === 0
  );
}
