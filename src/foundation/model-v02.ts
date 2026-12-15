import { traceAgentCall } from '../runtime/langsmith-tracing.ts';
import { safeSnapshot } from '../contracts/foundation/uc03/v02/admission/snapshot.ts';
import { validateProviderRequestOutcomeReceiptV02 } from '../contracts/foundation/uc03/v02/attempt.ts';
import { providerClaim, providerAttempt, sameProviderActor } from './provider-admission.ts';
/**
 * UC-03 Host Model Ingress v0.2 (Amendment: T051/T052)
 *
 * Implements versioned ModelPortV02 with UC-04 journal claim, attempt,
 * receiver-local one-shot boundary gate, and outcome receipt recording.
 *
 * Owned path: src/foundation/model-v02.ts
 * Feature: specs/001-verified-code-repair
 */

import {
  type ModelPortV02,
  type StatePortV02,
  type ProviderAdmissionContextV02,
  type ClaimReceiptV02,
  type AttemptReceiptV02,
  type ProviderRequestOutcomeReceiptV02,
  type ExecutorIdentityV02,
  type PortProvenance,
  type TaskState,
  type SourceEvidence,
  type ProviderRequest,
  type ProviderUsage,
  type ValidationError,
  computeCanonicalSha256,
  computeRequestContentDigest,
} from '../contracts/foundation/uc03.ts';
import { deepClone, deepFreeze, validateBaseModelInputs, buildTransportPayload, executeTransport, type HostModelTransport, type HostProviderConfig } from './model.ts';
import { isDeepSeekTransport } from './deepseek-transport.ts';
import { buildProviderOutcomeReceipt, computeProviderRequestIdentity, createDispatchConfirmationTracker, isNeutralClaimReceipt } from './model-v02-dispatch.ts';

export { buildProviderOutcomeReceipt } from './model-v02-dispatch.ts';

/** The attempt a final authority check must still be current under, at the last moment before transport. */
export interface DispatchAuthorityFacts {
  readonly taskId: string;
  readonly claimId: string;
  readonly attempt: AttemptReceiptV02;
  readonly context: ProviderAdmissionContextV02;
}

export interface HostModelPortV02Options {
  readonly transport: HostModelTransport;
  readonly statePort: StatePortV02;
  readonly providerConfig?: HostProviderConfig | undefined;
  readonly executorIdentity?: Partial<ExecutorIdentityV02> | undefined;
  readonly currentExecutorIdentity?: (() => Partial<ExecutorIdentityV02>) | undefined;
  /**
   * Read the bound task's authoritative current control immediately before transport; `false` refuses
   * with `FENCED_EXECUTOR` and fetches nothing. A port that configures no check keeps today's behaviour.
   * Only a synchronous `true` authorizes: a promise would yield before the send, so a pause ordered in
   * that window would escape the check.
   */
  readonly currentDispatchAuthority?: ((facts: DispatchAuthorityFacts) => boolean) | undefined;
}

export interface ModelPortV02Result {
  readonly outcome: 'observed' | 'uncertain' | 'denied' | 'invalid';
  readonly result?: unknown;
  readonly observedUsage?: ProviderUsage | undefined;
  readonly reason?: string | undefined;
  readonly errors?: readonly ValidationError[] | undefined;
  readonly recovery?: ProviderRecoveryEvidence | undefined;
}

export interface ProviderRecoveryEvidence {
  readonly admission: ProviderAdmissionContextV02;
  readonly claim: ClaimReceiptV02;
  readonly attempt: AttemptReceiptV02;
  readonly receipt: ProviderRequestOutcomeReceiptV02;
}

// Shared by reconstructed receivers in this process; UC-04 owns durable consumption.
const consumedAttempts = new Set<string>();

/** Bounded retries for the fenced-outcome write; a fence must not leave a durable attempt unaccounted. */
const FENCED_OUTCOME_WRITES = 2;

/**
 * Versioned ModelPortV02 ingress for both coder and reviewer roles (T051/T052).
 */
/**
 * Provenance is derived from the injected transport, never declared. Only a transport minted by
 * the trusted production factory can be real; shape-compatible fakes stay mock.
 */
export function derivedModelProvenance(transport: HostModelTransport): PortProvenance {
  return isDeepSeekTransport(transport) ? 'real' : 'mock';
}

export class HostModelPortV02 implements ModelPortV02 {
  readonly modelPortApiVersion = '0.2.0' as const;
  readonly provenance: PortProvenance;
  readonly options: HostModelPortV02Options;
  private readonly completedRequests = new Map<string, { readonly identity: string; readonly result: Promise<ModelPortV02Result> }>();
  private readonly requestIdentities = new Map<string, string>();

  constructor(options: HostModelPortV02Options) {
    this.options = options;
    this.provenance = derivedModelProvenance(options.transport);
  }

  async propose(state: TaskState, evidence: readonly SourceEvidence[], request: ProviderRequest, context: ProviderAdmissionContextV02): Promise<ModelPortV02Result> {
    const snapshotState = deepFreeze(deepClone(state));
    const snapshotEvidence = deepFreeze(deepClone(evidence));
    const snapshotRequest = deepFreeze(deepClone(request));
    const snapshotContext = deepFreeze(deepClone(context));
    const snapshotConfig = this.options.providerConfig !== undefined ? deepFreeze(deepClone(this.options.providerConfig)) : undefined;

    const baseValidation = validateBaseModelInputs(snapshotState, snapshotEvidence, snapshotRequest, snapshotConfig);
    if (!baseValidation.ok) {
      return { outcome: baseValidation.outcome, errors: baseValidation.errors };
    }

    if (!snapshotContext || typeof snapshotContext !== 'object' || snapshotContext.subjectKind !== 'provider-request') {
      return { outcome: 'denied', reason: 'INVALID_ADMISSION_CONTEXT: Context must be a provider-request admission context' };
    }
    if (snapshotContext.taskId !== snapshotState.taskId || snapshotContext.runId !== snapshotState.runId) {
      return { outcome: 'denied', reason: 'CONTEXT_IDENTITY_MISMATCH: Context taskId/runId mismatch' };
    }
    if (snapshotContext.providerRequestId !== snapshotRequest.providerRequestId) {
      return { outcome: 'denied', reason: 'REQUEST_ID_MISMATCH: Context providerRequestId does not match request' };
    }
    if (snapshotContext.role !== snapshotRequest.role) {
      return { outcome: 'denied', reason: 'ROLE_MISMATCH: Context role does not match request role' };
    }
    if (
      !snapshotContext.providerAdmissionReceipt ||
      snapshotContext.providerAdmissionReceipt.role !== snapshotRequest.role ||
      snapshotContext.providerAdmissionReceipt.providerRequestId !== snapshotRequest.providerRequestId
    ) {
      return { outcome: 'denied', reason: 'RECEIPT_ROLE_MISMATCH: Admission receipt role or requestId mismatch' };
    }
    const computedReqDigest = computeRequestContentDigest(snapshotRequest);
    if (snapshotContext.requestContentDigest !== computedReqDigest || snapshotContext.providerAdmissionReceipt.requestContentDigest !== computedReqDigest) {
      return { outcome: 'denied', reason: 'REQUEST_DIGEST_MISMATCH: Request content digest mismatch' };
    }

    if (computeCanonicalSha256(snapshotContext.providerRequest) !== computeCanonicalSha256(snapshotRequest)) {
      return { outcome: 'denied', reason: 'REQUEST_ENVELOPE_MISMATCH' };
    }
    const identity = computeCanonicalSha256({ request: snapshotRequest, admission: snapshotContext });
    const requestIdentity = computeProviderRequestIdentity(snapshotRequest, snapshotContext);
    const priorRequestIdentity = this.requestIdentities.get(snapshotRequest.providerRequestId);
    if (priorRequestIdentity && priorRequestIdentity !== requestIdentity) {
      return { outcome: 'denied', reason: 'REPLAY_IDENTITY_MISMATCH' };
    }
    const cached = this.completedRequests.get(snapshotRequest.providerRequestId);
    if (cached) {
      if (cached.identity !== identity) return { outcome: 'denied', reason: 'REPLAY_IDENTITY_MISMATCH' };
      return cached.result;
    }
    this.requestIdentities.set(snapshotRequest.providerRequestId, requestIdentity);
    // Publish the in-flight entry before admission can yield or reenter this receiver. A denial that
    // never reached transport drops its cached result. Durable uncertain attempts still need owner
    // reconciliation before a new admission can run.
    let retryableDenial = false;
    const result = Promise.resolve()
      .then(() => this.dispatch(snapshotState, snapshotEvidence, snapshotRequest, snapshotContext, () => (retryableDenial = true)))
      .then(value => {
        if (retryableDenial) {
          const current = this.completedRequests.get(snapshotRequest.providerRequestId);
          if (current?.identity === identity && current.result === result) {
            this.completedRequests.delete(snapshotRequest.providerRequestId);
            if (this.requestIdentities.get(snapshotRequest.providerRequestId) === requestIdentity) {
              this.requestIdentities.delete(snapshotRequest.providerRequestId);
            }
          }
        }
        return deepFreeze(deepClone(value));
      });
    this.completedRequests.set(snapshotRequest.providerRequestId, { identity, result });
    return result;
  }

  private async dispatch(
    snapshotState: TaskState,
    snapshotEvidence: readonly SourceEvidence[],
    snapshotRequest: ProviderRequest,
    snapshotContext: ProviderAdmissionContextV02,
    markRetryableDenial: () => void,
  ): Promise<ModelPortV02Result> {
    const configured = this.options.executorIdentity;
    if (
      !configured?.adapterIdentity?.trim() ||
      !configured.processIncarnation?.trim() ||
      !Number.isSafeInteger(configured.fencingGeneration) ||
      (configured.fencingGeneration ?? 0) <= 0 ||
      !this.options.currentExecutorIdentity
    ) {
      markRetryableDenial();
      return { outcome: 'denied', reason: 'EXECUTOR_IDENTITY_REQUIRED: Explicit trusted actor and current fence are required' };
    }
    const executorIdentity: ExecutorIdentityV02 = deepFreeze({
      adapterIdentity: configured.adapterIdentity,
      processIncarnation: configured.processIncarnation,
      fencingGeneration: configured.fencingGeneration as number,
      payloadDigest: snapshotContext.requestContentDigest,
    });
    const isCurrent = () => sameProviderActor(this.options.currentExecutorIdentity?.() ?? {}, executorIdentity);
    if (!isCurrent()) {
      markRetryableDenial();
      return { outcome: 'denied', reason: 'FENCED_EXECUTOR' };
    }
    const claimInput: unknown = await this.options.statePort.claim(snapshotContext);
    const claim = providerClaim(claimInput, snapshotContext);
    if (!claim) {
      if (isNeutralClaimReceipt(claimInput)) markRetryableDenial();
      return { outcome: 'denied', reason: 'CLAIM_DENIED: Mismatched provider claim' };
    }
    if (!isCurrent()) return { outcome: 'denied', reason: 'FENCED_EXECUTOR' };
    const attempt = providerAttempt(await this.options.statePort.beginAttempt(claim.claimId, executorIdentity), claim, executorIdentity);
    if (!attempt) return { outcome: 'denied', reason: 'ATTEMPT_DENIED: Mismatched provider attempt' };
    const consumeKey = computeCanonicalSha256({
      taskId: claim.taskId,
      attemptId: attempt.attemptId,
      adapterIdentity: executorIdentity.adapterIdentity,
      processIncarnation: executorIdentity.processIncarnation,
    });
    // The attempt is durable here, so a fence past this point must be accounted, not bare-denied.
    if (!isCurrent()) return this.fencedOutcome(snapshotContext, claim, attempt, markRetryableDenial);
    const payload = buildTransportPayload(snapshotState, snapshotEvidence, snapshotRequest);

    // The last check, after the attempt is durable and with no await between it and the transport call:
    // a control pause/fence visible at this read refuses here. Only a
    // synchronous `true` authorizes; a promise would yield before the send, so it fails closed too.
    // It comes before the consumption key is claimed, so a fenced attempt does not poison a later one.
    const checkAuthority = this.options.currentDispatchAuthority;
    if (checkAuthority !== undefined) {
      let verdict: unknown = false;
      try {
        verdict = checkAuthority({ taskId: attempt.taskId, claimId: claim.claimId, attempt, context: snapshotContext });
      } catch {
        // An unavailable authority read cannot authorize transport; account the durable attempt below.
      }
      // A thenable would yield before the send, so it never authorizes. A native rejection must still be
      // consumed here or Node would end the process on an unhandled rejection while the attempt is durable.
      if (verdict instanceof Promise) verdict.catch(() => undefined);
      // The attempt is already durable. Record a fenced, usage-free hold so the attempted claim and its
      // reservations are accounted and `reconcileUncertain`/`proven-not-dispatched` can release them;
      // never leave the claim attempting with no consumable record.
      if (verdict !== true) return this.fencedOutcome(snapshotContext, claim, attempt, markRetryableDenial);
    }
    if (consumedAttempts.has(consumeKey)) return { outcome: 'denied', reason: 'ALREADY_CONSUMED' };
    consumedAttempts.add(consumeKey);

    // Dispatched transport execution
    const tracker =
      typeof this.options.statePort.confirmDispatch === 'function' ? createDispatchConfirmationTracker(this.options.statePort, claim, attempt, executorIdentity.payloadDigest) : undefined;
    const execute = () => executeTransport(this.options.transport, payload, snapshotRequest, tracker ? { confirmLaunch: () => tracker.confirmLaunch() } : undefined);
    const transportRes = await (snapshotRequest.role === 'coder' ? traceAgentCall('coder', execute) : execute());
    await tracker?.closeAndSettle();

    const usage = 'observedUsage' in transportRes ? transportRes.observedUsage : undefined;
    if (tracker?.failed) {
      // Confirmation refused, malformed, or lost after launch: account validated usage once without a proposal,
      // or retain conservative uncertain + possible-launch protection without retry or fabricated success.
      const receipt =
        usage !== undefined
          ? buildProviderOutcomeReceipt(snapshotContext, claim, attempt, 'observed', { outcome: 'uncertain', reason: 'DISPATCH_CONFIRMATION_FAILED', observedUsage: usage }, usage)
          : buildProviderOutcomeReceipt(snapshotContext, claim, attempt, 'uncertain', { outcome: 'uncertain', reason: 'DISPATCH_CONFIRMATION_FAILED' }, undefined, true);
      const pending = await this.recordProviderOutcome(snapshotContext, claim, attempt, receipt, 'attempting', attempt.postBeginControlVersion);
      if (pending.result) return usage !== undefined ? { ...pending.result, observedUsage: usage } : pending.result;
      return { outcome: 'uncertain', reason: 'PROVIDER_OUTCOME_PENDING', ...(usage !== undefined ? { observedUsage: usage } : {}) };
    }

    // A response that reports usage is observed usage even past the admitted ceilings: the ledger
    // settles it (capped at its limit) and the receipt keeps the full amount. Uncertain holds stay
    // limited to timeout, crash or missing usage.
    const observed = usage !== undefined;
    const receipt = buildProviderOutcomeReceipt(
      snapshotContext,
      claim,
      attempt,
      observed ? 'observed' : 'uncertain',
      transportRes.outcome === 'observed' ? transportRes.result : { outcome: transportRes.outcome },
      usage,
      !observed && !tracker?.confirmed,
    );
    const currentClaimStatus = tracker?.confirmed ? 'dispatched' : 'attempting';
    const currentControlVersion = tracker?.confirmed ? tracker.controlVersion : attempt.postBeginControlVersion;
    const pending = await this.recordProviderOutcome(snapshotContext, claim, attempt, receipt, currentClaimStatus, currentControlVersion);
    if (pending.result) return pending.result;
    if (transportRes.outcome === 'observed') {
      return { outcome: 'observed', result: transportRes.result, observedUsage: transportRes.observedUsage };
    }
    if (transportRes.outcome === 'invalid') return { outcome: 'invalid', errors: transportRes.errors, observedUsage: usage };
    return { outcome: 'uncertain', reason: 'PROVIDER_OUTCOME_PENDING' };
  }

  /**
   * A fence observed after the attempt is durable: record a usage-free uncertain hold so recovery can
   * release the claim, and never drop the payload when that write fails — the caller replays it to the
   * owner, since a retried request is refused by the still-attempting claim before it can record again.
   */
  private async fencedOutcome(admission: ProviderAdmissionContextV02, claim: ClaimReceiptV02, attempt: AttemptReceiptV02, markRetryableDenial: () => void): Promise<ModelPortV02Result> {
    markRetryableDenial();
    const receipt = buildProviderOutcomeReceipt(admission, claim, attempt, 'uncertain', { outcome: 'fenced-before-transport' });
    // Bounded retry: a lost write must not strand a durable attempt the owner can no longer settle.
    let pending = await this.recordProviderOutcome(admission, claim, attempt, receipt);
    for (let write = 1; write < FENCED_OUTCOME_WRITES && !pending.durable; write++) {
      pending = await this.recordProviderOutcome(admission, claim, attempt, receipt);
    }
    return { outcome: 'denied', reason: 'FENCED_EXECUTOR', ...(pending.durable ? {} : { recovery: pending.result?.recovery }) };
  }

  /**
   * `durable` reports whether this receipt is provably persisted; `result` is the pending reply that keeps
   * the recovery payload for an owner, and is null only for a fully settled observed outcome.
   */
  private async recordProviderOutcome(
    admission: ProviderAdmissionContextV02,
    claim: ClaimReceiptV02,
    attempt: AttemptReceiptV02,
    receipt: ProviderRequestOutcomeReceiptV02,
    currentClaimStatus: 'attempting' | 'dispatched' = 'attempting',
    currentControlVersion: number = attempt.postBeginControlVersion,
  ): Promise<{ readonly durable: boolean; readonly result: ModelPortV02Result | null }> {
    const validation = validateProviderRequestOutcomeReceiptV02(receipt, {
      trustedAdmission: admission,
      trustedClaim: claim,
      trustedAttempt: attempt,
      currentClaimStatus,
      currentTaskStateVersion: attempt.postBeginTaskStateVersion,
      currentControlVersion,
      currentEpoch: attempt.epoch,
    });
    if (!validation.ok) throw new Error('INVALID_PROVIDER_OUTCOME_RECEIPT');
    const recovery = deepFreeze(deepClone({ admission, claim, attempt, receipt: validation.value }));
    const pending: ModelPortV02Result = { outcome: 'uncertain', reason: 'PROVIDER_OUTCOME_PENDING', recovery };
    try {
      const snapshot = safeSnapshot(await this.options.statePort.recordOutcome(recovery.receipt));
      const recorded = snapshot.ok ? snapshot.value : null;
      if (recorded && typeof recorded === 'object' && !Array.isArray(recorded) && Object.keys(recorded).length === 2 && Object.hasOwn(recorded, 'receiptId') && Object.hasOwn(recorded, 'outcome')) {
        // The detached snapshot contains only own plain-data properties. Every matching result proves this
        // receipt is persisted; only a settled observed receipt may authorize a settled reply.
        const data = recorded as Record<string, unknown>;
        if (data['receiptId'] !== receipt.receiptId) return { durable: false, result: pending };
        if (data['outcome'] === 'settled' && receipt.outcome === 'observed') return { durable: true, result: null };
        return { durable: data['outcome'] === 'uncertain' || data['outcome'] === 'recorded-unsettled' || data['outcome'] === 'already-recorded' || data['outcome'] === 'settled', result: pending };
      }
    } catch {
      // A lost recording response cannot authorize dispatch or prove settlement.
    }
    return { durable: false, result: pending };
  }
}
