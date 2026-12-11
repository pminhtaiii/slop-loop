import type { WorkspaceEffectScope } from './docker-workspace-types.ts';
import { withinRepositoryWorkspace } from './repository-read.ts';
import { computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import { computeAdmissionDigest } from '../contracts/foundation/uc03/v02/admission.ts';
import { computeAttemptOutcomeDigest, isApprovedPlanPatchV02, validateRepositoryActionOutcomeReceiptV02 } from '../contracts/foundation/uc03/v02/attempt.ts';
import type {
  RepositoryPatchResultV02,
  AttemptReceiptV02,
  ClaimReceiptV02,
  ExecutorIdentityV02,
  ReconciliationResultV02,
  RepositoryActionOutcomeReceiptV02,
  RepositoryAdmissionContextV02,
} from '../contracts/foundation/uc03/v02/ports.ts';
import type { AttemptOutcomeValidationContextV02 } from '../contracts/foundation/uc03/v02/attempt.ts';
import type { ApplyPatchAction } from '../contracts/foundation/uc03/v01/types.ts';
import type { WorkspaceLease } from './docker-workspace.ts';
import { bindPatchToAdmission, snapshotRepositoryAdmission } from './repository-admission.ts';
import { assertCurrentPatchFence, beginRepositoryAttemptWithClaim, isPatchReceiverResult } from './repository-receiver.ts';
import { ClaimClosurePendingError, RepositoryAttemptStartPendingError, RepositoryClaimLifecycleV02 } from './repository-claim-lifecycle.ts';
import type { ControlledRepositoryToolsOptions, RepositoryAttemptStartRecoveryResultV02 } from './repository-types.ts';
import { RepositoryOutcomeRecoveryV02 } from './repository-command-outcome.ts';
import { RepositoryAttemptStartRecoveryV02 } from './repository-attempt-start-recovery.ts';

export class PatchOutcomePendingError extends Error {
  readonly attemptId: string;

  constructor(attemptId: string) {
    super(`PATCH_OUTCOME_PENDING: Patch attempt '${attemptId}' is held for UC-04 settlement or recovery`);
    this.name = 'PatchOutcomePendingError';
    this.attemptId = attemptId;
  }
}

export class RepositoryPatchReceiver {
  private readonly consumedAttempts = new Set<string>();
  private readonly options: ControlledRepositoryToolsOptions;
  private readonly claimLifecycle: RepositoryClaimLifecycleV02;
  private readonly outcomeRecovery: RepositoryOutcomeRecoveryV02;
  private readonly attemptStartRecovery: RepositoryAttemptStartRecoveryV02;
  private fencingGeneration: number;

  constructor(options: ControlledRepositoryToolsOptions) {
    this.options = options;
    this.claimLifecycle = new RepositoryClaimLifecycleV02(options.unattemptedClaimClosureHandoff);
    this.outcomeRecovery = new RepositoryOutcomeRecoveryV02(options);
    this.attemptStartRecovery = new RepositoryAttemptStartRecoveryV02({
      statePort: options.statePort,
      handoff: options.attemptStartRecoveryHandoff,
      outcomes: this.outcomeRecovery,
      createUncertainOutcome: (claim, attempt, admission) => createPatchOutcomeReceipt(claim, attempt, admission, 'uncertain'),
    });
    this.fencingGeneration = options.fencingGeneration ?? options.commandExecutor?.getFencingGeneration?.() ?? 0;
  }

  setFencingGeneration(generation: number): void {
    this.fencingGeneration = generation;
  }

  async applyPatch(patch: ApplyPatchAction, context?: RepositoryAdmissionContextV02): Promise<RepositoryPatchResultV02> {
    if (!context) throw new Error('NOT_IMPLEMENTED: applyPatch without v0.2 context is not implemented in v0.1 compatibility slice');
    const admitted = bindPatchToAdmission(patch, snapshotRepositoryAdmission(context, 'apply_patch'));
    const manager = this.options.workspaceManager;
    if (!manager) throw new Error('WORKSPACE_GATE_REQUIRED: A workspace manager is required for patch execution');
    return withinRepositoryWorkspace(this.options, context.workspaceId, 'repository-patch', operation => this.applyWithin(admitted.patch, admitted.context, operation));
  }

  private async applyWithin(patch: ApplyPatchAction, context: RepositoryAdmissionContextV02, operation?: WorkspaceEffectScope): Promise<RepositoryPatchResultV02> {
    const admitted = bindPatchToAdmission(patch, snapshotRepositoryAdmission(context, 'apply_patch'));
    const admittedContext = admitted.context;
    const admittedPatch = admitted.patch;
    const manager = this.options.workspaceManager;
    const statePort = this.options.statePort;
    const patchReceiver = this.options.patchReceiver;
    const recoveryHandoff = this.options.patchRecoveryHandoff;
    if (this.options.neutralStub) throw new Error('NEUTRAL_RECEIVER_STUB: Positive execution not implemented in T049 neutral stub');
    if (!patchReceiver) throw new Error('PATCH_RECEIVER_REQUIRED: A patch effect receiver is required');
    if (!manager) throw new Error('WORKSPACE_GATE_REQUIRED: A workspace manager is required for patch execution');
    if (!statePort) throw new Error('STATE_PORT_REQUIRED: StatePortV02 is required for repository receiver execution');
    if (!recoveryHandoff) throw new Error('PATCH_RECOVERY_REQUIRED: A typed UC-04 recovery handoff is required before patch admission');
    this.claimLifecycle.requireClosureCapability();
    this.attemptStartRecovery.requireCapability();
    const adapterIdentity = this.options.adapterIdentity ?? this.options.commandExecutor?.getAdapterIdentity?.() ?? '';
    const processIncarnation = this.options.processIncarnation ?? this.options.commandExecutor?.getProcessIncarnation?.() ?? '';
    if (!adapterIdentity || !processIncarnation || !Number.isSafeInteger(this.fencingGeneration) || this.fencingGeneration <= 0) {
      throw new Error('EXECUTOR_IDENTITY_REQUIRED: Patch execution requires a configured adapter incarnation and fencing generation');
    }

    const lease = await manager.acquireWriteLease(admittedContext.workspaceId, admitted.baseRevision, operation);
    let current: { readonly claim: ClaimReceiptV02; readonly attempt: AttemptReceiptV02 } | undefined;
    let claimed: ClaimReceiptV02 | undefined;
    let executorIdentity: ExecutorIdentityV02 | undefined;
    let attemptBeginStarted = false;
    let duplicateAttempt = false;
    let keepLease = false;
    let cancelledBeforeAttempt = false;
    let unregisterClaim: (() => void) | undefined;
    try {
      if (lease.canonicalRevision !== admitted.baseRevision || manager.getCanonicalRevision(admittedContext.workspaceId) !== admitted.baseRevision) {
        throw new Error(`STALE_REVISION_DRIFT: Base revision drift under workspace lease: expected '${admitted.baseRevision}'`);
      }
      const currentRevision = await this.options.fsPort.getCurrentRevisionDigest();
      if (currentRevision !== admitted.baseRevision) {
        throw new Error(`STALE_REVISION_DRIFT: Base revision drift under workspace lease: expected '${admitted.baseRevision}', got '${currentRevision}'`);
      }

      const generation = manager.getFencingGeneration(admittedContext.workspaceId);
      assertCurrentPatchFence(lease, admittedContext.workspaceId, generation, this.fencingGeneration);
      const expectedRevision = await this.options.patchRecoveryRevision?.(admittedPatch);
      const executor: ExecutorIdentityV02 = {
        adapterIdentity,
        processIncarnation,
        fencingGeneration: generation,
        payloadDigest: admittedContext.actionDigest,
      };
      executorIdentity = executor;
      current = await beginRepositoryAttemptWithClaim(
        statePort,
        admittedContext,
        executor,
        isApprovedPlanPatchV02(admittedContext),
        () => {
          if (cancelledBeforeAttempt) throw new Error('PATCH_CANCELLED_BEFORE_ATTEMPT: Claim operation was cancelled before dispatch');
          assertCurrentPatchFence(lease, admittedContext.workspaceId, manager.getFencingGeneration(admittedContext.workspaceId), this.fencingGeneration);
        },
        async claim => {
          claimed = claim;
          unregisterClaim = await this.options.onPatchClaimed?.({
            taskId: admittedContext.taskId,
            claimId: claim.claimId,
            cancel: () => {
              if (attemptBeginStarted) return 'uncertain';
              cancelledBeforeAttempt = true;
              return 'cancelled';
            },
          });
        },
        () => {
          attemptBeginStarted = true;
        },
      );
      assertCurrentPatchFence(lease, admittedContext.workspaceId, manager.getFencingGeneration(admittedContext.workspaceId), this.fencingGeneration);
      if (this.consumedAttempts.has(current.attempt.attemptId)) {
        duplicateAttempt = true;
        throw new Error('DUPLICATE_ATTEMPT: Patch attempt was already consumed by this receiver incarnation');
      }
      this.consumedAttempts.add(current.attempt.attemptId);
      if (expectedRevision !== undefined) {
        const intent = createPatchOutcomeReceipt(current.claim, current.attempt, admittedContext, 'uncertain');
        if (!(await recoveryHandoff.recordIntent?.(intent, expectedRevision))) throw new Error('PATCH_INTENT_UNAVAILABLE');
      }
      const resultInput: unknown = await patchReceiver(admittedPatch, admittedContext, current.attempt);
      if (!isPatchReceiverResult(resultInput) || !resultInput.applied) {
        throw new Error('PATCH_RESULT_UNCERTAIN: Patch receiver did not confirm an applied canonical revision');
      }
      const fsRevision = await this.options.fsPort.getCurrentRevisionDigest();
      if (fsRevision !== resultInput.newRevisionDigest || manager.getCanonicalRevision(admittedContext.workspaceId) !== resultInput.newRevisionDigest) {
        throw new Error('PATCH_REVISION_UNVERIFIED: Patch result does not match the current filesystem and workspace revisions');
      }
      const outcome = createPatchOutcomeReceipt(current.claim, current.attempt, admittedContext, 'observed', resultInput.newRevisionDigest);
      return await this.recordOutcome(lease, admittedContext, current.claim, current.attempt, outcome, resultInput);
    } catch (error: unknown) {
      if (!current && claimed) {
        if (attemptBeginStarted) {
          keepLease = true;
          if (!executorIdentity) throw new Error('ATTEMPT_START_RECOVERY_IDENTITY_MISSING: Attempt start has no captured executor identity');
          const recoveryId = this.attemptStartRecovery.register(lease, admittedContext, claimed, executorIdentity, isApprovedPlanPatchV02(admittedContext));
          throw new RepositoryAttemptStartPendingError(claimed.claimId, recoveryId);
        }
        const closed = await this.claimLifecycle.closeUnattemptedClaim(lease, admittedContext, claimed, {
          adapterIdentity,
          processIncarnation,
          fencingGeneration: lease.fencingGeneration,
          payloadDigest: admittedContext.actionDigest,
        });
        if (!closed) {
          keepLease = true;
          throw new ClaimClosurePendingError(claimed.claimId);
        }
        throw error;
      }
      if (!current || duplicateAttempt || this.outcomeRecovery.hasPending(current.attempt.attemptId)) throw error;
      const isRecoveryRequired = (error as { recoveryRequired?: unknown } | null | undefined)?.recoveryRequired === true;
      let recorded: Awaited<ReturnType<typeof this.recordOutcome>>;
      try {
        const outcome = createPatchOutcomeReceipt(current.claim, current.attempt, admittedContext, 'uncertain');
        recorded = await this.recordOutcome(lease, admittedContext, current.claim, current.attempt, outcome);
      } catch (pendingError: unknown) {
        if (!this.outcomeRecovery.hasPending(current.attempt.attemptId)) keepLease = true;
        // A held outcome must still tell the caller which files the failed rollback left behind.
        if (isRecoveryRequired && pendingError instanceof Error)
          Object.assign(pendingError, { recoveryRequired: true, unrecoveredPaths: (error as { unrecoveredPaths?: unknown }).unrecoveredPaths, recoveryError: error });
        throw pendingError;
      }
      // The receipt records `uncertain`; the caller still needs the unrecovered paths.
      if (isRecoveryRequired) throw error;
      return recorded;
    } finally {
      unregisterClaim?.();
      if (!keepLease && (!claimed || !this.claimLifecycle.hasPending(claimed.claimId)) && (!current || !this.outcomeRecovery.hasPending(current.attempt.attemptId))) await lease.release();
    }
  }

  recoverUnattemptedClaim(claimId: string): Promise<boolean> {
    if (this.claimLifecycle.hasPending(claimId)) return this.claimLifecycle.recoverUnattemptedClaim(claimId); // Original private pending entry owns reconciliation and lease release only.
    return withinRepositoryWorkspace(this.options, this.options.guardCapability.workspaceId, 'claim-recovery', () => this.claimLifecycle.recoverUnattemptedClaim(claimId));
  }

  recoverPatchOutcome(attemptId: string): Promise<ReconciliationResultV02> {
    if (this.outcomeRecovery.hasPending(attemptId)) return this.outcomeRecovery.recover(attemptId, 'apply-patch'); // Original private pending entry owns reconciliation and lease release only.
    return withinRepositoryWorkspace(this.options, this.options.guardCapability.workspaceId, 'patch-recovery', () => this.outcomeRecovery.recover(attemptId, 'apply-patch'));
  }

  hasPendingAttemptStart(recoveryId: string): boolean {
    return this.attemptStartRecovery.hasPending(recoveryId);
  }

  recoverAttemptStart(recoveryId: string): Promise<RepositoryAttemptStartRecoveryResultV02> {
    if (this.attemptStartRecovery.hasPending(recoveryId)) return this.attemptStartRecovery.recover(recoveryId); // Original private pending entry owns reconciliation and lease release only.
    return withinRepositoryWorkspace(this.options, this.options.guardCapability.workspaceId, 'attempt-recovery', () => this.attemptStartRecovery.recover(recoveryId));
  }

  private async recordOutcome(
    lease: WorkspaceLease,
    context: RepositoryAdmissionContextV02,
    claim: ClaimReceiptV02,
    attempt: AttemptReceiptV02,
    receipt: RepositoryActionOutcomeReceiptV02,
    result?: { readonly applied: boolean; readonly newRevisionDigest: string },
  ): Promise<RepositoryPatchResultV02> {
    try {
      const recorded = await this.outcomeRecovery.record(lease, context, claim, attempt, receipt);
      if (receipt.outcome === 'observed' && recorded.outcome === 'settled' && result)
        return { ...result, executionReceipt: { claim, attempt, outcome: receipt, settlement: recorded as typeof recorded & { readonly outcome: 'settled' } } };
      throw new PatchOutcomePendingError(attempt.attemptId);
    } catch {
      if (this.outcomeRecovery.hasPending(attempt.attemptId)) throw new PatchOutcomePendingError(attempt.attemptId);
      throw new PatchOutcomePendingError(attempt.attemptId);
    }
  }
}

export function createPatchOutcomeReceipt(
  claim: ClaimReceiptV02,
  attempt: AttemptReceiptV02,
  context: RepositoryAdmissionContextV02,
  outcome: 'observed' | 'uncertain',
  resultRevision?: string,
): RepositoryActionOutcomeReceiptV02 {
  if (context.action.kind !== 'apply_patch') throw new Error('INVALID_PATCH_ADMISSION: Patch receipt requires an admitted patch action');
  if (outcome === 'observed' && (!resultRevision || !/^sha256:[a-f0-9]{64}$/u.test(resultRevision))) {
    throw new Error('INVALID_PATCH_RESULT: Observed patch settlement requires a canonical revision from the receiver');
  }
  const resultIdentity =
    outcome === 'observed'
      ? { attemptId: attempt.attemptId, actionDigest: context.actionDigest, observedResultRevisionDigest: resultRevision }
      : { attemptId: attempt.attemptId, actionDigest: context.actionDigest, outcome: 'uncertain' };
  const resultDigest = computeCanonicalSha256(resultIdentity);
  const resultRef = { reference: `patch-result-${resultDigest.slice(7)}`, digest: resultDigest };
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
  const decisionFields =
    context.policyEvaluationReceipt.result === 'APPROVAL_REQUIRED'
      ? context.actionDecisionReceipt
        ? { actionDecisionReceiptRef: context.actionDecisionReceipt.decisionId, actionDecisionReceiptDigest: context.actionDecisionReceipt.decisionDigest }
        : (() => {
            throw new Error('MISSING_ACTION_DECISION_RECEIPT: Patch outcome requires the admitted action decision');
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
      taskTransition: outcome === 'observed' && context.planApplicability === 'approved-plan' ? { kind: 'transition', fromNode: 'Patch', toNode: 'Verify' } : { kind: 'none' },
      revision: outcome === 'observed' && resultRevision ? { kind: 'advance', revisionDigest: resultRevision } : { kind: 'preserve' },
      invalidatedEvidence: [],
      accounting: {
        disposition: outcome === 'observed' ? 'settle' : 'hold',
        reservationRefs: [...claim.reservationRefs],
      },
    },
    subjectKind: 'repository-action',
    actionDigest: context.actionDigest,
    repositoryOperation: 'apply-patch',
    outcome,
    policyAuthorityRef: context.policyAuthorityRef,
    policyEvaluationReceiptRef: context.policyEvaluationReceipt.receiptId,
    policyEvaluationReceiptDigest: context.policyEvaluationReceipt.receiptDigest,
    freshnessContextDigest: context.policyEvaluationReceipt.freshnessContextDigest,
    ...(outcome === 'observed' && resultRevision ? { observedResultRevisionDigest: resultRevision } : {}),
    ...planFields,
    ...decisionFields,
  };
  const receipt = { ...raw, receiptDigest: computeAttemptOutcomeDigest(raw) };
  const validationContext: AttemptOutcomeValidationContextV02 = {
    trustedAdmission: context,
    trustedClaim: claim,
    trustedAttempt: attempt,
    currentClaimStatus: 'attempting',
    currentTaskStateVersion: attempt.postBeginTaskStateVersion,
    currentControlVersion: attempt.postBeginControlVersion,
    currentEpoch: attempt.epoch,
  };
  const validation = validateRepositoryActionOutcomeReceiptV02(receipt, validationContext);
  if (!validation.ok) throw new Error(`INVALID_PATCH_OUTCOME_RECEIPT: ${validation.errors.map(item => item.code).join(',')}`);
  return validation.value;
}
