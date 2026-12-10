import { validateOpenOutcomeLookupV02 } from '../contracts/foundation/uc03.ts';
import type {
  AttemptReceiptV02,
  ClaimReceiptV02,
  OutcomeRecordResultV02,
  ReconciliationResultV02,
  RepositoryActionOutcomeReceiptV02,
  RepositoryAdmissionContextV02,
  StatePortV02,
} from '../contracts/foundation/uc03/v02/ports.ts';
import type { WorkspaceLease } from './docker-workspace.ts';
import {
  createCommandOutcomeReceipt,
  isSha256,
  normalizeCommandResult,
  notFoundRecoveryError,
  sameDigest,
  validateOutcomeRecordResult,
  validateReconciliationResult,
  validateRecoveryPreparation,
  type NormalizedCommandResultV02,
  type RecoveryTargetV02,
} from './repository-command-receipts.ts';
import type { ControlledRepositoryToolsOptions, PatchRecoveryHandoffV02 } from './repository-types.ts';

export { createCommandOutcomeReceipt, normalizeCommandResult, validateOutcomeRecordResult, validateReconciliationResult, type NormalizedCommandResultV02 };

interface PendingRepositoryOutcomeV02 extends RecoveryTargetV02 {
  readonly lease: WorkspaceLease;
  readonly releaseOnNonSettled?: boolean | undefined;
  recovering: boolean;
}

interface RecordingOutcomeEntryV02 {
  readonly repositoryOperation: 'apply-patch' | 'run-command';
  readonly workspaceId: string;
}

export class RepositoryOutcomeRecoveryV02 {
  private readonly options: ControlledRepositoryToolsOptions;
  private readonly pending = new Map<string, PendingRepositoryOutcomeV02>();
  private readonly recording = new Map<string, RecordingOutcomeEntryV02>();
  private readonly recoveringIds = new Set<string>();

  constructor(options: ControlledRepositoryToolsOptions) {
    this.options = options;
  }

  hasPending(attemptId: string): boolean {
    return this.pending.has(attemptId);
  }

  async record(
    lease: WorkspaceLease,
    context: RepositoryAdmissionContextV02,
    claim: ClaimReceiptV02,
    attempt: AttemptReceiptV02,
    outcome: RepositoryActionOutcomeReceiptV02,
  ): Promise<OutcomeRecordResultV02> {
    const statePort = this.options.statePort;
    if (!statePort) throw new Error('STATE_PORT_REQUIRED: StatePortV02 is required for repository receiver execution');
    if (this.recording.has(attempt.attemptId)) {
      throw new Error('REPOSITORY_OUTCOME_RECOVERY_IN_PROGRESS: Outcome recording is already running for this attempt');
    }
    this.recording.set(attempt.attemptId, {
      repositoryOperation: outcome.repositoryOperation,
      workspaceId: context.workspaceId,
    });
    try {
      const recorded = validateOutcomeRecordResult(await statePort.recordOutcome(outcome), outcome.receiptId);
      if (outcome.outcome === 'observed' && recorded.outcome === 'settled' && outcome.repositoryOperation === 'apply-patch') {
        try {
          await this.mirrorSettledPatch(outcome.observedResultRevisionDigest);
        } catch (error) {
          this.hold(lease, context, claim, attempt, outcome).settledReceiptId = recorded.receiptId;
          throw error;
        }
      }
      if (outcome.outcome !== 'observed' || recorded.outcome !== 'settled') this.hold(lease, context, claim, attempt, outcome);
      return recorded;
    } catch (error: unknown) {
      this.hold(lease, context, claim, attempt, outcome);
      throw error;
    } finally {
      this.recording.delete(attempt.attemptId);
    }
  }

  async recover(attemptId: string, operation?: 'apply-patch' | 'run-command'): Promise<ReconciliationResultV02> {
    const inFlight = this.recording.get(attemptId);
    if (inFlight) {
      if (operation !== undefined && inFlight.repositoryOperation !== operation) throw notFoundRecoveryError(operation);
      throw new Error(`REPOSITORY_OUTCOME_LEASE_HELD: Workspace '${inFlight.workspaceId}' lease is held by in-flight outcome recording; retry via original or pending receiver`);
    }
    const pending = this.pending.get(attemptId);
    const statePort = this.options.statePort;
    const handoff = this.options.patchRecoveryHandoff;
    if (!pending) return await this.recoverFromOpenOutcome(attemptId, operation, statePort, handoff);
    if (operation !== undefined && pending.outcome.repositoryOperation !== operation) throw notFoundRecoveryError(operation);
    if (pending.recovering) throw new Error('REPOSITORY_OUTCOME_RECOVERY_IN_PROGRESS: Recovery is already running');
    if (!statePort || !handoff) throw new Error('REPOSITORY_OUTCOME_RECOVERY_REQUIRED: StatePortV02 and its UC-04 recovery handoff are required');
    const manager = this.options.workspaceManager;
    if (!manager) throw new Error('WORKSPACE_GATE_REQUIRED: A workspace manager is required for repository recovery');
    pending.recovering = true;
    try {
      return await manager.within(pending.context.workspaceId, 'repository-recovery', undefined, async () => {
        if (pending.settledReceiptId !== undefined) {
          await this.finishSettlement(attemptId, pending);
          return { outcome: 'settled', receiptId: pending.settledReceiptId };
        }
        const releasePending = async () => {
          await pending.lease.release();
          this.pending.delete(attemptId);
        };
        const res = await this.reconcileTarget(pending, statePort, handoff, releasePending);
        if (res.outcome !== 'settled' && pending.releaseOnNonSettled) await releasePending();
        return res;
      });
    } finally {
      pending.recovering = false;
    }
  }

  private async reconcileTarget(target: RecoveryTargetV02, statePort: StatePortV02, handoff: PatchRecoveryHandoffV02, onSettled?: () => Promise<void>): Promise<ReconciliationResultV02> {
    let receipt = target.reconciliationReceipt;
    if (!receipt) {
      const prepared = await handoff.prepare({ admission: target.context, claim: target.claim, attempt: target.attempt, outcome: target.outcome });
      validateRecoveryPreparation(prepared, target);
      receipt = prepared.receipt;
      // ponytail: retain exact receipt across ambiguous owner throws before awaiting statePort.
      target.reconciliationReceipt = receipt;
      target.recoveryObservedRevision = prepared.observedRevisionDigest;
    }
    const needsRevision =
      !!this.options.onSettledPatch && target.outcome.repositoryOperation === 'apply-patch' && receipt.reconciliationKind === 'uncertain-attempt' && receipt.disposition === 'observed-and-accounted';
    if (target.recoveryObservedRevision !== undefined && (await this.options.fsPort.getCurrentRevisionDigest()) !== target.recoveryObservedRevision) {
      throw new Error('PATCH_RECOVERY_REVISION_DRIFT: Workspace changed after the owner observed the patch effect');
    }
    const result = validateReconciliationResult(
      receipt.reconciliationKind === 'observed-unsettled' ? await statePort.reconcileObservedOutcome(receipt) : await statePort.reconcileUncertain(receipt, needsRevision),
      receipt.reconciliationId,
      needsRevision,
    );
    if (result.outcome === 'settled') {
      if (result.observedRevisionDigest) target.reconciledPatchRevision = result.observedRevisionDigest;
      target.settledReceiptId = result.receiptId;
      await this.mirrorTargetPatch(target);
      if (onSettled) await onSettled();
    } else {
      target.reconciliationReceipt = undefined;
      target.recoveryObservedRevision = undefined;
    }
    return result;
  }

  private async recoverFromOpenOutcome(
    attemptId: string,
    operation: 'apply-patch' | 'run-command' | undefined,
    statePort: StatePortV02 | undefined,
    handoff: PatchRecoveryHandoffV02 | undefined,
  ): Promise<ReconciliationResultV02> {
    if (this.recoveringIds.has(attemptId)) throw new Error('REPOSITORY_OUTCOME_RECOVERY_IN_PROGRESS: Recovery is already running');
    if (!statePort?.readOpenOutcome) throw notFoundRecoveryError(operation);
    const readOpenOutcome = statePort.readOpenOutcome.bind(statePort);
    this.recoveringIds.add(attemptId);
    try {
      const manager = this.options.workspaceManager;
      const raw = await readOpenOutcome(attemptId);
      const maybeIntent = (!raw || raw.status === 'uncertain') && (operation === undefined || operation === 'apply-patch') && handoff?.readIntent ? await handoff.readIntent(attemptId) : null;
      const initialValidated = raw
        ? validateOpenOutcomeLookupV02(raw, {
            expectedAttemptId: attemptId,
            expectedSubjectKind: 'repository-action',
            ...(operation !== undefined ? { expectedRepositoryOperation: operation } : {}),
          })
        : undefined;
      if (raw && !initialValidated?.ok) throw notFoundRecoveryError(operation);
      if (!raw && (!maybeIntent || (operation !== undefined && operation !== 'apply-patch'))) throw notFoundRecoveryError(operation);
      if (!handoff) throw new Error('REPOSITORY_OUTCOME_RECOVERY_REQUIRED: StatePortV02 and its UC-04 recovery handoff are required');
      if (!manager) throw new Error('WORKSPACE_GATE_REQUIRED: A workspace manager is required for repository recovery');
      const wsId = initialValidated?.ok ? (initialValidated.value.admission as RepositoryAdmissionContextV02).workspaceId : maybeIntent?.admission.workspaceId;
      if (!wsId) throw notFoundRecoveryError(operation);
      const op = initialValidated?.ok ? (initialValidated.value.outcome as RepositoryActionOutcomeReceiptV02).repositoryOperation : 'apply-patch';
      // ponytail: single-process manager checks/sets uncontended lease synchronously; pre-check avoids queuing waiters.
      if (manager.hasActiveWriterLease(wsId) || (op === 'apply-patch' && manager.hasActiveReaderLease(wsId))) {
        throw new Error(`REPOSITORY_OUTCOME_LEASE_HELD: Workspace '${wsId}' lease is held; retry via original or pending receiver`);
      }
      return await manager.within(wsId, 'repository-recovery', undefined, async scope => {
        const lease = op === 'apply-patch' ? await manager.acquireWriteLease(wsId, undefined, scope) : await manager.acquireReadLease(wsId, undefined, scope);
        let keepLease = false;
        let target: RecoveryTargetV02 | undefined;
        try {
          let intentRestored = false;
          if ((!raw || raw.status === 'uncertain') && op === 'apply-patch' && handoff.readIntent && handoff.restoreIntent) {
            const intent = await handoff.readIntent(attemptId);
            if (intent) {
              const generation = manager.getFencingGeneration(wsId);
              if (lease.fencingGeneration !== generation) throw new Error('FENCED_EXECUTOR');
              const revision = await this.options.fsPort.getCurrentRevisionDigest();
              await handoff.restoreIntent(intent, revision, generation);
              intentRestored = true;
            }
          }
          // Re-read and verify current open outcome under the held lease before preparation/reconciliation/mirror.
          const currentRaw = await readOpenOutcome(attemptId);
          const currentValidated = currentRaw
            ? validateOpenOutcomeLookupV02(currentRaw, {
                expectedAttemptId: attemptId,
                expectedSubjectKind: 'repository-action',
                ...(operation !== undefined ? { expectedRepositoryOperation: operation } : { expectedRepositoryOperation: op }),
              })
            : undefined;
          if (!currentValidated?.ok) throw notFoundRecoveryError(operation);
          const current = currentValidated.value;
          if (
            initialValidated?.ok &&
            ((!intentRestored && current.status !== initialValidated.value.status) ||
              current.claim.claimId !== initialValidated.value.claim.claimId ||
              current.claim.claimDigest !== initialValidated.value.claim.claimDigest ||
              current.attempt.attemptId !== initialValidated.value.attempt.attemptId ||
              current.outcome.receiptId !== initialValidated.value.outcome.receiptId ||
              (!intentRestored && current.outcome.receiptDigest !== initialValidated.value.outcome.receiptDigest) ||
              !sameDigest(current.admission, initialValidated.value.admission))
          ) {
            throw new Error('REPOSITORY_RECOVERY_STALE_SNAPSHOT: Open outcome changed before recovery lease acquisition');
          }
          target = {
            context: current.admission as RepositoryAdmissionContextV02,
            claim: current.claim,
            attempt: current.attempt,
            outcome: current.outcome as RepositoryActionOutcomeReceiptV02,
          };
          return await this.reconcileTarget(target, statePort, handoff);
        } catch (error: unknown) {
          // ponytail: retain lease and target across mirror failures or ambiguous owner throws after receipt prep.
          if (target && (target.settledReceiptId !== undefined || target.reconciliationReceipt !== undefined) && !this.pending.has(attemptId)) {
            keepLease = true;
            this.pending.set(attemptId, { ...target, lease, recovering: false, releaseOnNonSettled: true });
          }
          throw error;
        } finally {
          if (!keepLease) await lease.release();
        }
      });
    } finally {
      this.recoveringIds.delete(attemptId);
    }
  }

  private async mirrorTargetPatch(target: RecoveryTargetV02): Promise<void> {
    if (target.reconciledPatchRevision || (target.outcome.outcome === 'observed' && target.outcome.repositoryOperation === 'apply-patch')) {
      await this.mirrorSettledPatch(target.reconciledPatchRevision ?? target.outcome.observedResultRevisionDigest);
    }
  }

  private async finishSettlement(attemptId: string, pending: PendingRepositoryOutcomeV02): Promise<void> {
    await this.mirrorTargetPatch(pending);
    await pending.lease.release();
    this.pending.delete(attemptId);
  }

  private hold(
    lease: WorkspaceLease,
    context: RepositoryAdmissionContextV02,
    claim: ClaimReceiptV02,
    attempt: AttemptReceiptV02,
    outcome: RepositoryActionOutcomeReceiptV02,
  ): PendingRepositoryOutcomeV02 {
    const prior = this.pending.get(attempt.attemptId);
    if (prior && prior.outcome.receiptDigest !== outcome.receiptDigest) {
      throw new Error('REPOSITORY_OUTCOME_IDENTITY_CONFLICT: A different immutable outcome already owns this attempt');
    }
    if (prior) return prior;
    const entry: PendingRepositoryOutcomeV02 = { lease, context, claim, attempt, outcome, recovering: false };
    this.pending.set(attempt.attemptId, entry);
    return entry;
  }

  private async mirrorSettledPatch(revision: string | undefined): Promise<void> {
    if (!this.options.onSettledPatch) return;
    if (!isSha256(revision)) throw new Error('MIRROR_PATCH_REVISION_REQUIRED');
    await this.options.onSettledPatch(revision);
  }
}
