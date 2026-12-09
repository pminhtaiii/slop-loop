/**
 * Durable UC-04 recovery handoffs over DurableStatePortV02 for ControlledRepositoryToolsV02.
 */
import { computeAdmissionDigest, computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import { computeClaimClosureDigest, type AttemptReconciliationValidationContextV02 } from '../contracts/foundation/uc03/v02/attempt.ts';
import type { AttemptReconciliationReceiptV02, ClaimClosureReceiptV02, ClaimClosureResultV02 } from '../contracts/foundation/uc03/v02/ports.ts';
import { journalSnapshotV02 } from '../approvals/control-v02.ts';
import type { DurableStatePortV02 } from '../persistence/adapters/state-port-v02.ts';
import type {
  PatchRecoveryHandoffV02,
  PatchRecoveryPreparationV02,
  PatchRecoveryRequestV02,
  RepositoryAttemptStartRecoveryHandoffV02,
  RepositoryAttemptStartRecoveryRequestV02,
  UnattemptedClaimClosureHandoffV02,
  UnattemptedClaimClosureRequestV02,
} from '../foundation/repository-types.ts';

function pauseRef(claimId: string): string {
  return `pause-claim-${claimId}`;
}

/** Pause on the claim, fence the recipient, then close with the fenced identity. */
export function createDurableUnattemptedClaimClosureHandoff(statePort: DurableStatePortV02): UnattemptedClaimClosureHandoffV02 {
  return {
    async closeUnattemptedClaim(request: UnattemptedClaimClosureRequestV02): Promise<ClaimClosureResultV02> {
      const { admission, claim, recipientIdentity } = request;
      const eventRef = pauseRef(claim.claimId);
      if (!(await statePort.setTaskControl(admission.taskId, 'paused', eventRef))) return { closed: false, receiptId: '' };

      const fence = await statePort.fenceClaimRecipient(claim.claimId, recipientIdentity);
      if (!fence) return { closed: false, receiptId: '' };

      const unsigned = {
        receiptId: `closure-${computeCanonicalSha256({ claimId: claim.claimId, proofRef: fence.proofRef, eventRef }).slice(7, 27)}`,
        claimId: claim.claimId,
        taskId: claim.taskId,
        reason: eventRef,
        fencedExecutorIdentity: fence.fencedExecutorIdentity,
        unconsumedReservations: [...claim.reservationRefs],
      };
      const receipt: ClaimClosureReceiptV02 = { ...unsigned, receiptDigest: computeClaimClosureDigest(unsigned) };
      return await statePort.closeUnattemptedClaim(receipt);
    },
  };
}

/**
 * Answers the attempt-start query from durable claim state: a committed attempt, or the fenced
 * unattempted claim plus its closure receipt. Anything it cannot prove stays 'unknown'.
 */
export function createDurableAttemptStartRecoveryHandoff(statePort: Pick<DurableStatePortV02, 'readClaimState'>): RepositoryAttemptStartRecoveryHandoffV02 {
  return {
    async queryAttemptStart(request: RepositoryAttemptStartRecoveryRequestV02): Promise<unknown> {
      const state = await statePort.readClaimState(request.claim.claimId);
      if (!state || state.claim.taskId !== request.claim.taskId || state.claim.claimDigest !== request.claim.claimDigest) return { outcome: 'unknown' };
      if (state.attempt && state.status !== 'claimed') return { outcome: 'committed', attempt: state.attempt };
      if (state.closure && state.fence && /^pause-claim-/.test(state.closure.reason)) {
        const fenced = state.fence.fencedExecutorIdentity;
        if (fenced.fencingGeneration <= request.executorIdentity.fencingGeneration) return { outcome: 'unknown' };
        return {
          outcome: 'unattempted',
          claim: { ...state.claim, hasCommittedAttempt: false },
          closureReceipt: state.closure,
        };
      }
      return { outcome: 'unknown' };
    },
  };
}

export type DurablePatchRecoveryStatePort = Pick<
  DurableStatePortV02,
  | 'loadTask'
  | 'getJournalSnapshot'
  | 'readClaimState'
  | 'readRecoveryEvidence'
  | 'setTaskControl'
  | 'fenceAttemptRecipient'
  | 'recordPatchRecoveryIntent'
  | 'readPatchRecoveryIntent'
  | 'recordOutcome'
  | 'publishRecoveryEvidence'
>;

/**
 * Prepares trusted UC-04 patch recovery facts for C19 restart reconciliation.
 * Reconciles observed-unsettled outcomes and uncertain outcomes with durable recovery evidence;
 * fails closed when recovery evidence is absent so uncertainty and charged budget are retained.
 */
export function createDurablePatchRecoveryHandoff(statePort: DurablePatchRecoveryStatePort): PatchRecoveryHandoffV02 {
  return {
    recordIntent: (outcome, expectedRevision) => statePort.recordPatchRecoveryIntent(outcome, expectedRevision),
    readIntent: attemptId => statePort.readPatchRecoveryIntent(attemptId),
    async restoreIntent(intent, measuredRevision, fencingGeneration) {
      const current = await statePort.readPatchRecoveryIntent(intent.attempt.attemptId);
      if (
        !current ||
        computeCanonicalSha256(current) !== computeCanonicalSha256(intent) ||
        !Number.isSafeInteger(fencingGeneration) ||
        fencingGeneration <= intent.attempt.executorIdentity.fencingGeneration
      ) {
        throw new Error('PATCH_RECOVERY_INTENT_OR_FENCE_INVALID');
      }
      let producerStopped = false;
      try {
        process.kill(intent.producerPid, 0);
      } catch (error) {
        producerStopped = (error as NodeJS.ErrnoException).code === 'ESRCH';
      }
      if (!producerStopped) throw new Error('PATCH_RECOVERY_PRODUCER_STILL_LIVE');
      const claimState = await statePort.readClaimState(intent.claim.claimId);
      if (!claimState || !['attempting', 'dispatched', 'uncertain'].includes(claimState.status)) throw new Error('PATCH_RECOVERY_CLAIM_NOT_OPEN');
      // Recording the original uncertain receipt preserves all reservations even without a complete post-image.
      const recorded = await statePort.recordOutcome(intent.outcome);
      if (recorded.receiptId !== intent.outcome.receiptId || (recorded.outcome !== 'uncertain' && recorded.outcome !== 'already-recorded')) throw new Error('PATCH_RECOVERY_OUTCOME_UNAVAILABLE');
      const snap = journalSnapshotV02(statePort.getJournalSnapshot(intent.admission.taskId));
      if (!snap || ((snap.mode === 'runnable' || !snap.holdRef) && !(await statePort.setTaskControl(intent.admission.taskId, 'paused', pauseRef(intent.claim.claimId))))) {
        throw new Error('PATCH_RECOVERY_PAUSE_FAILED');
      }
      if (!(await statePort.fenceAttemptRecipient(intent.claim.claimId, intent.attempt.executorIdentity))) throw new Error('PATCH_RECOVERY_FENCE_FAILED');
      if (intent.expectedRevision === intent.admission.canonicalRevision) {
        throw new Error('PATCH_RECOVERY_EVIDENCE_MISSING: An unchanged post-image cannot prove the interrupted effect ran');
      }
      const priorEvidence = await statePort.readRecoveryEvidence(intent.admission.taskId, intent.outcome.receiptId);
      if (measuredRevision !== intent.expectedRevision) {
        if (priorEvidence && priorEvidence.observedRevisionDigest !== measuredRevision) {
          throw new Error('PATCH_RECOVERY_EVIDENCE_MISSING: Workspace drifted after recorded recovery evidence');
        }
        return;
      }
      const task = await statePort.loadTask(intent.admission.taskId);
      if (!task) throw new Error('PATCH_RECOVERY_ACCOUNTING_UNAVAILABLE');
      const accountingEvidenceRefs = [
        { reference: `patch-accounting-${intent.attempt.attemptId}`, digest: computeCanonicalSha256({ reservationRefs: intent.claim.reservationRefs, ledgers: task.budgetLedgers }) },
      ];
      const invalidatedEvidence: readonly never[] = [];
      const effectDigest = computeCanonicalSha256({
        schemaVersion: 'uc03-observed-patch-recovery/0.2-draft',
        predecessorReceiptId: intent.outcome.receiptId,
        effectConfirmation: true,
        observedRevisionDigest: measuredRevision,
        invalidatedEvidence,
        accountingEvidenceRefs,
      });
      if (
        !(await statePort.publishRecoveryEvidence(intent.admission.taskId, {
          predecessorReceiptId: intent.outcome.receiptId,
          effectEvidenceRef: { reference: `patch-effect-${intent.attempt.attemptId}`, digest: effectDigest },
          accountingEvidenceRefs,
          observedRevisionDigest: measuredRevision,
          invalidatedEvidence,
        }))
      )
        throw new Error('PATCH_RECOVERY_EVIDENCE_UNAVAILABLE');
    },
    async prepare(request: PatchRecoveryRequestV02): Promise<PatchRecoveryPreparationV02> {
      const { admission, claim, attempt, outcome } = request;
      if (admission.subjectKind !== 'repository-action') {
        throw new Error('PATCH_RECOVERY_INVALID_SUBJECT: Repository recovery handoff requires repository-action admission');
      }
      const task = await statePort.loadTask(admission.taskId);
      let snap = journalSnapshotV02(statePort.getJournalSnapshot(admission.taskId));
      const claimState = await statePort.readClaimState(claim.claimId);
      if (!task || !snap || !claimState) {
        throw new Error('PATCH_RECOVERY_EVIDENCE_MISSING: Durable task or claim state is unavailable');
      }

      const admissionDigest = computeAdmissionDigest(admission);
      const accountingIdentityDigest = computeCanonicalSha256({
        predecessorReceiptDigest: outcome.receiptDigest,
        reservationRefs: claim.reservationRefs,
      });
      const planFields =
        admission.planApplicability === 'approved-plan'
          ? {
              planApplicability: admission.planApplicability,
              planBindingDigest: admission.planBindingDigest,
              planDecisionRef: admission.planDecisionRef,
              ...(admission.diagnosticPurpose !== undefined ? { diagnosticPurpose: admission.diagnosticPurpose } : {}),
              ...(admission.taskCriteriaDigest !== undefined ? { taskCriteriaDigest: admission.taskCriteriaDigest } : {}),
              ...(admission.checkSetDigest !== undefined ? { checkSetDigest: admission.checkSetDigest } : {}),
            }
          : {
              planApplicability: admission.planApplicability,
              diagnosticPurpose: admission.diagnosticPurpose,
              taskCriteriaDigest: admission.taskCriteriaDigest,
              checkSetDigest: admission.checkSetDigest,
            };
      const decisionFields =
        admission.policyEvaluationReceipt.result === 'APPROVAL_REQUIRED' && admission.actionDecisionReceipt
          ? { actionDecisionReceiptRef: admission.actionDecisionReceipt.decisionId, actionDecisionReceiptDigest: admission.actionDecisionReceipt.decisionDigest }
          : {};
      const versions = {
        taskStateSchemaVersion: admission.taskStateSchemaVersion,
        controlSchemaVersion: admission.controlSchemaVersion,
        preClaimTaskStateVersion: claim.preClaimTaskStateVersion,
        postClaimTaskStateVersion: claim.preClaimTaskStateVersion,
        postAttemptTaskStateVersion: attempt.postBeginTaskStateVersion,
        preClaimControlVersion: claim.preClaimControlVersion,
        postClaimControlVersion: claim.postClaimControlVersion,
        postAttemptControlVersion: attempt.postBeginControlVersion,
        epoch: claim.epoch,
      };
      const base = {
        reconciliationId: `recon-${computeCanonicalSha256({ attemptId: attempt.attemptId, predecessorReceiptId: outcome.receiptId, outcome: outcome.outcome }).slice(7, 27)}`,
        predecessorReceiptId: outcome.receiptId,
        predecessorReceiptDigest: outcome.receiptDigest,
        admissionDigest,
        claimId: claim.claimId,
        claimDigest: claim.claimDigest,
        attemptId: attempt.attemptId,
        executorIdentity: attempt.executorIdentity,
        versions,
        accountingIdentityDigest,
        subjectKind: 'repository-action' as const,
        actionDigest: admission.actionDigest,
        policyAuthorityRef: admission.policyAuthorityRef,
        policyEvaluationReceiptRef: admission.policyEvaluationReceipt.receiptId,
        policyEvaluationReceiptDigest: admission.policyEvaluationReceipt.receiptDigest,
        freshnessContextDigest: admission.policyEvaluationReceipt.freshnessContextDigest,
        ...planFields,
        ...decisionFields,
      };

      if (outcome.outcome === 'observed') {
        const unsigned = {
          ...base,
          reconciliationKind: 'observed-unsettled' as const,
          evidenceRefs: [...outcome.evidenceRefs],
          expectedCurrentTaskStateVersion: task.stateVersion,
          expectedCurrentControlVersion: snap.controlVersion,
          expectedCurrentEpoch: snap.epoch,
        };
        const receipt = { ...unsigned, reconciliationDigest: computeCanonicalSha256(unsigned) } as AttemptReconciliationReceiptV02;
        const validationContext: AttemptReconciliationValidationContextV02 = {
          trustedAdmission: admission,
          trustedClaim: claim,
          currentClaimStatus: 'observed-unsettled',
          predecessorJournalStatus: 'observed-unsettled',
          trustedAttempt: attempt,
          trustedPredecessor: outcome,
          predecessorReceiptDigest: outcome.receiptDigest,
          currentTaskStateVersion: task.stateVersion,
          currentControlVersion: snap.controlVersion,
          currentEpoch: snap.epoch,
          trustedEvidenceRefs: [...outcome.evidenceRefs],
          trustedAccountingIdentityDigest: accountingIdentityDigest,
        };
        return { receipt, validationContext, ...(outcome.repositoryOperation === 'apply-patch' ? { observedRevisionDigest: outcome.observedResultRevisionDigest } : {}) };
      }
      if (outcome.outcome !== 'uncertain') {
        throw new Error(`PATCH_RECOVERY_UNSUPPORTED_OUTCOME: Unsupported open outcome '${String(outcome.outcome)}'`);
      }

      const evidence = await statePort.readRecoveryEvidence(admission.taskId, outcome.receiptId);
      const intent = await statePort.readPatchRecoveryIntent(attempt.attemptId);
      if (intent?.expectedRevision === admission.canonicalRevision && evidence?.effectEvidenceRef.reference === `patch-effect-${attempt.attemptId}`) {
        throw new Error('PATCH_RECOVERY_EVIDENCE_MISSING: An unchanged post-image cannot prove the interrupted effect ran');
      }
      if (!evidence || (outcome.repositoryOperation === 'apply-patch' && !/^sha256:[a-f0-9]{64}$/u.test(evidence.observedRevisionDigest ?? ''))) {
        throw new Error('PATCH_RECOVERY_EVIDENCE_MISSING: No trusted UC-04 recovery evidence for uncertain patch attempt');
      }
      let fence = claimState.fence;
      if (!fence) {
        if ((snap.mode === 'runnable' || !snap.holdRef) && !(await statePort.setTaskControl(admission.taskId, 'paused', pauseRef(claim.claimId)))) {
          throw new Error('PATCH_RECOVERY_PAUSE_FAILED: Unable to pause task before fencing uncertain patch attempt');
        }
        const execId = {
          adapterIdentity: attempt.executorIdentity.adapterIdentity,
          processIncarnation: attempt.executorIdentity.processIncarnation,
          fencingGeneration: attempt.executorIdentity.fencingGeneration,
          payloadDigest: attempt.executorIdentity.payloadDigest,
        };
        fence = await statePort.fenceAttemptRecipient(claim.claimId, execId);
        if (!fence) {
          throw new Error('PATCH_RECOVERY_FENCE_FAILED: Unable to fence uncertain patch attempt');
        }
        snap = journalSnapshotV02(statePort.getJournalSnapshot(admission.taskId));
        if (!snap) throw new Error('PATCH_RECOVERY_EVIDENCE_MISSING: Journal snapshot unavailable after fencing');
      }

      const evidenceRefs = [evidence.effectEvidenceRef, ...evidence.accountingEvidenceRefs];
      const unsigned = {
        ...base,
        reconciliationKind: 'uncertain-attempt' as const,
        disposition: 'observed-and-accounted' as const,
        effectEvidenceRef: evidence.effectEvidenceRef,
        accountingEvidenceRefs: [...evidence.accountingEvidenceRefs],
        evidenceRefs,
        expectedCurrentTaskStateVersion: attempt.postBeginTaskStateVersion,
        expectedCurrentControlVersion: snap.controlVersion,
        expectedCurrentEpoch: snap.epoch,
      };
      const receipt = { ...unsigned, reconciliationDigest: computeCanonicalSha256(unsigned) } as AttemptReconciliationReceiptV02;
      const validationContext: AttemptReconciliationValidationContextV02 = {
        trustedAdmission: admission,
        trustedClaim: claim,
        currentClaimStatus: 'uncertain',
        predecessorJournalStatus: 'uncertain',
        trustedAttempt: attempt,
        trustedPredecessor: outcome,
        predecessorReceiptDigest: outcome.receiptDigest,
        currentTaskStateVersion: attempt.postBeginTaskStateVersion,
        currentControlVersion: snap.controlVersion,
        currentEpoch: snap.epoch,
        trustedEvidenceRefs: evidenceRefs,
        trustedObservedEffectRef: evidence.effectEvidenceRef,
        trustedAccountingEvidenceRefs: [...evidence.accountingEvidenceRefs],
        trustedAccountingIdentityDigest: accountingIdentityDigest,
        trustedFencingProof: {
          fencedRecipientIdentity: fence.recipientIdentity,
          fencingGeneration: fence.fencingGeneration,
          proofRef: fence.proofRef,
        },
      };
      return { receipt, validationContext, ...(outcome.repositoryOperation === 'apply-patch' ? { observedRevisionDigest: evidence.observedRevisionDigest } : {}) };
    },
  };
}

/** Fallback handoff for callers without durable UC-04 evidence. */
export function createRefusingPatchRecoveryHandoff(): PatchRecoveryHandoffV02 {
  return {
    async prepare(): Promise<never> {
      throw new Error('PATCH_RECOVERY_UNSUPPORTED: no trusted UC-04 reconciliation evidence is available to this adapter');
    },
  };
}

export { recoverDurableInterruptedPatchAttempt } from './durable-interrupted-attempt-recovery.ts';
export { recoverDurableInterruptedProviderAttempt } from './durable-interrupted-provider-recovery.ts';
