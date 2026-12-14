/** Durable claim/attempt/outcome operations revalidate under the task lock before writing. */
import { randomUUID } from 'node:crypto';
import { computeCanonicalSha256, validateAttemptOutcomeReceiptV02, validateAttemptReceiptV02, validateProtocolVersionProgressionV02, validateTaskState } from '../../contracts/foundation/uc03.ts';
import type {
  AdmissionContextV02,
  AttemptOutcomeReceiptV02,
  AttemptReceiptV02,
  BudgetLedger,
  ClaimReceiptV02,
  ExecutorIdentityV02,
  OutcomeRecordResultV02,
  TaskState,
} from '../../contracts/foundation/uc03.ts';
import { inspectPossibleLaunchEvidence } from '../../contracts/foundation/uc03/v02/provider-launch-evidence.ts';
import { isSafeStorageId } from '../store.ts';
import { isConfirmedDispatch, type StatePortStore } from './state-port-v02-storage.ts';
import type { ControlRecordV02, StoredAttemptV02 } from './state-port-v02-types.ts';
import { outcomeContext } from './trusted-context.ts';
import { DEFAULT_CONTROL, NEUTRAL_ATTEMPT_RECEIPT_V02, NEUTRAL_CLAIM_RECEIPT_V02, NEUTRAL_OUTCOME_RECORD_RESULT_V02 } from './state-port-v02-types.ts';
import {
  actorPayloadDigest,
  authorityFor,
  contextMatchesTask,
  deriveTrustedContext,
  equal,
  isDiagnosticPatch,
  isRepairPatch,
  isRepositoryPatch,
  ownerExecutionProfile,
  taskMatchesAttempt,
  taskSemantic,
  validExecutorIdentity,
} from './state-port-v02-admission.ts';
import type { ExecutionProfileSourceV02 } from './state-port-v02-admission.ts';
import { preparePatchInvalidation } from './state-port-v02-evidence-revisions.ts';
import type { EvidenceRevisionStoresV02, PatchInvalidationPlan } from './state-port-v02-evidence-revisions.ts';
import { replaceLedgers, reviewerIterationSpecs, stageClaimReservations, stageReservation } from './state-port-v02-ledgers.ts';
import { finishOrReplayOutcome, inspectAttemptOutcomeFiles, nextOutcomeControlVersion, resolveObservedOutcomeLedgers, writeOutcomeLink } from './state-port-v02-outcome-replay.ts';
import { checkPriorSettledPatchBeforeOutcome } from './state-port-v02-reconcile-predecessor.ts';

const patchClaimIncarnation = randomUUID();

export interface ClaimOperationOptions {
  readonly store: StatePortStore;
  readonly initialControl: ControlRecordV02;
  /** The owner-held execution profile; absent applies the port's own admission constants. */
  readonly executionProfile?: ExecutionProfileSourceV02 | undefined;
}

export async function claim(options: ClaimOperationOptions, context: AdmissionContextV02): Promise<ClaimReceiptV02> {
  const { store } = options;
  let snapshot: AdmissionContextV02;
  try {
    snapshot = structuredClone(context);
  } catch {
    return NEUTRAL_CLAIM_RECEIPT_V02;
  }
  if (!snapshot || typeof snapshot !== 'object' || !isSafeStorageId(snapshot.taskId)) return NEUTRAL_CLAIM_RECEIPT_V02;
  const taskId = snapshot.taskId;
  return store.locked(taskId, async () => {
    const control = await store.readControl(taskId, options.initialControl);
    if (control.mode !== 'runnable') return NEUTRAL_CLAIM_RECEIPT_V02;
    if (control.activeClaimId) {
      const active = await store.readClaim(taskId, control.activeClaimId);
      if (active && active.status !== 'settled' && active.status !== 'closed') {
        return equal(snapshot, active.context) && active.status === 'claimed' ? structuredClone(active.receipt) : NEUTRAL_CLAIM_RECEIPT_V02;
      }
    }
    const task = await store.readTask(taskId);
    // Resolved once: the stored trusted context must carry the profile the admission was checked against.
    const profile = task ? ownerExecutionProfile(options.executionProfile, task) : undefined;
    if (!task || !contextMatchesTask(snapshot, task, profile) || control.controlVersion !== snapshot.expectedControlVersion || control.epoch !== snapshot.expectedEpoch)
      return NEUTRAL_CLAIM_RECEIPT_V02;
    const authorityRef = authorityFor(snapshot);
    if (!control.activeAuthorityRef || !equal(control.activeAuthorityRef, authorityRef)) return NEUTRAL_CLAIM_RECEIPT_V02;

    const subjectId = snapshot.subjectKind === 'repository-action' ? snapshot.action.actionId : snapshot.providerRequestId;
    const claimId = `claim-${subjectId}`;
    const existing = await store.readClaim(taskId, claimId);
    if (existing) return existing.status === 'claimed' && equal(existing.context, snapshot) ? structuredClone(existing.receipt) : NEUTRAL_CLAIM_RECEIPT_V02;

    const staged = stageClaimReservations(snapshot, task.budgetLedgers ?? [], 'reserve');
    if (!staged) return NEUTRAL_CLAIM_RECEIPT_V02;
    const postClaimControlVersion = control.controlVersion + 1;
    const progression = validateProtocolVersionProgressionV02({
      kind: 'claim',
      pre: { taskStateVersion: task.stateVersion, controlVersion: control.controlVersion, epoch: control.epoch },
      post: { taskStateVersion: task.stateVersion, controlVersion: postClaimControlVersion, epoch: control.epoch },
    });
    if (!progression.ok) return NEUTRAL_CLAIM_RECEIPT_V02;
    const reservationRefs = snapshot.subjectKind === 'repository-action' ? [...snapshot.reservationRefs] : [snapshot.requestReservationReceipt, ...snapshot.budgetRefs];
    const rawReceipt: ClaimReceiptV02 = {
      claimId,
      claimDigest: '',
      taskId: snapshot.taskId,
      runId: snapshot.runId,
      subjectKind: snapshot.subjectKind,
      planApplicability: snapshot.planApplicability,
      preClaimTaskStateVersion: task.stateVersion,
      preClaimControlVersion: control.controlVersion,
      postClaimControlVersion,
      epoch: control.epoch,
      status: 'claimed',
      reservationRefs,
    };
    const receipt: ClaimReceiptV02 = { ...rawReceipt, claimDigest: computeCanonicalSha256({ ...rawReceipt, claimDigest: undefined }) };
    if (!isSafeStorageId(claimId)) return NEUTRAL_CLAIM_RECEIPT_V02;
    await store.writeTask(taskId, replaceLedgers(task, staged));
    await store.writeClaim(taskId, {
      receipt,
      context: snapshot,
      taskSnapshot: structuredClone(task),
      authorityRef,
      trustedAdmissionContext: deriveTrustedContext(snapshot, profile),
      status: 'claimed',
      ...(isRepositoryPatch(snapshot) ? { patchClaimIncarnation } : {}),
    });
    await store.writeControl(taskId, { ...control, controlVersion: postClaimControlVersion, activeClaimId: claimId });
    return structuredClone(receipt);
  });
}

export async function beginAttempt(store: StatePortStore, claimId: string, executor: ExecutorIdentityV02, executionProfile?: ExecutionProfileSourceV02): Promise<AttemptReceiptV02> {
  let actor: ExecutorIdentityV02;
  try {
    actor = structuredClone(executor);
  } catch {
    return NEUTRAL_ATTEMPT_RECEIPT_V02;
  }
  if (!validExecutorIdentity(actor)) return NEUTRAL_ATTEMPT_RECEIPT_V02;
  if (!isSafeStorageId(claimId)) return NEUTRAL_ATTEMPT_RECEIPT_V02;
  const taskId = store.taskId ?? (await store.findClaimTask(claimId))?.taskId;
  if (!taskId || !isSafeStorageId(taskId)) return NEUTRAL_ATTEMPT_RECEIPT_V02;
  return store.locked(taskId, async () => {
    const control = await store.readControl(taskId, DEFAULT_CONTROL);
    const claimRecord = await store.readClaim(taskId, claimId);
    if (
      !claimRecord ||
      claimRecord.status !== 'claimed' ||
      (isRepositoryPatch(claimRecord.context) && claimRecord.patchClaimIncarnation !== patchClaimIncarnation) ||
      control.activeClaimId !== claimId ||
      control.mode !== 'runnable' ||
      control.epoch !== claimRecord.receipt.epoch ||
      control.controlVersion !== claimRecord.receipt.postClaimControlVersion ||
      !control.activeAuthorityRef ||
      !equal(control.activeAuthorityRef, claimRecord.authorityRef) ||
      actor.payloadDigest !== actorPayloadDigest(claimRecord.context)
    )
      return NEUTRAL_ATTEMPT_RECEIPT_V02;
    for (const name of await store.listStateNames(taskId)) {
      if (!name.startsWith('fence-') || !name.endsWith('.json')) continue;
      const proof = await store.readFence(taskId, name.slice(6, -5));
      if (!proof || proof.recipientIdentity.adapterIdentity !== actor.adapterIdentity) continue;
      if (proof.recipientIdentity.processIncarnation === actor.processIncarnation || actor.fencingGeneration < proof.fencingGeneration) return NEUTRAL_ATTEMPT_RECEIPT_V02;
    }
    const task = await store.readTask(taskId);
    if (!task || !contextMatchesTask(claimRecord.context, task, ownerExecutionProfile(executionProfile, task)) || !equal(taskSemantic(task), taskSemantic(claimRecord.taskSnapshot)))
      return NEUTRAL_ATTEMPT_RECEIPT_V02;

    const repairPatch = isRepairPatch(claimRecord.context);
    const nextTaskVersion = task.stateVersion + (repairPatch ? 1 : 0);
    const nextControlVersion = control.controlVersion + 1;
    const progression = validateProtocolVersionProgressionV02({
      kind: 'begin-attempt',
      isRepairPatch: repairPatch,
      pre: { taskStateVersion: task.stateVersion, controlVersion: control.controlVersion, epoch: control.epoch },
      post: { taskStateVersion: nextTaskVersion, controlVersion: nextControlVersion, epoch: control.epoch },
    });
    if (!progression.ok) return NEUTRAL_ATTEMPT_RECEIPT_V02;

    const attemptId = `att-${claimId}`;
    const receipt: AttemptReceiptV02 = {
      attemptId,
      claimId,
      taskId: claimRecord.receipt.taskId,
      executorIdentity: actor,
      preAttemptTaskStateVersion: task.stateVersion,
      postBeginTaskStateVersion: nextTaskVersion,
      preAttemptControlVersion: control.controlVersion,
      postBeginControlVersion: nextControlVersion,
      epoch: control.epoch,
      status: 'attempting',
    };
    if (
      !validateAttemptReceiptV02(receipt, {
        expectedTaskId: claimRecord.receipt.taskId,
        expectedClaimId: claimId,
        expectedAttemptId: attemptId,
        expectedEpoch: control.epoch,
        isRepairPatch: repairPatch,
      }).ok
    )
      return NEUTRAL_ATTEMPT_RECEIPT_V02;

    const ledgers = task.budgetLedgers ?? [];
    const staged = new Map<string, BudgetLedger>();
    if (repairPatch) {
      if (claimRecord.context.subjectKind !== 'repository-action') return NEUTRAL_ATTEMPT_RECEIPT_V02;
      const ledger = ledgers.find(item => item.scope === 'task' && item.kind === 'repair');
      const next = stageReservation(ledger, { reservationId: claimRecord.context.reservationRefs[0] ?? '', keyedId: claimRecord.context.action.actionId, amount: 1 }, 'consume');
      if (!next) return NEUTRAL_ATTEMPT_RECEIPT_V02;
      staged.set('task:repair', next);
    }
    if (claimRecord.context.subjectKind === 'provider-request' && claimRecord.context.role === 'reviewer') {
      const specs = reviewerIterationSpecs(claimRecord.context, ledgers);
      if (!specs?.length) return NEUTRAL_ATTEMPT_RECEIPT_V02;
      for (const spec of specs) {
        const key = `${spec.scope}:${spec.kind}`;
        const ledger = staged.get(key) ?? ledgers.find(item => item.scope === spec.scope && item.kind === spec.kind);
        const next = stageReservation(ledger, spec, 'consume');
        if (!next) return NEUTRAL_ATTEMPT_RECEIPT_V02;
        staged.set(key, next);
      }
    }
    const settled = replaceLedgers(task, staged);
    let nextTask: TaskState | undefined;
    if (repairPatch) {
      nextTask = { ...settled, node: 'Patch', stateVersion: nextTaskVersion };
      if (!validateTaskState(nextTask).ok) return NEUTRAL_ATTEMPT_RECEIPT_V02;
    }
    if (!isSafeStorageId(attemptId)) return NEUTRAL_ATTEMPT_RECEIPT_V02;
    await store.writeTask(taskId, nextTask ?? settled);
    await store.writeJson(store.statePath(taskId, `attempt-${attemptId}.json`), { receipt, claimId, status: 'attempting' } satisfies StoredAttemptV02);
    await store.writeClaim(taskId, { ...claimRecord, status: 'attempting', attemptId });
    await store.writeControl(taskId, { ...control, controlVersion: nextControlVersion });
    return structuredClone(receipt);
  });
}

export async function recordOutcome(store: StatePortStore, receipt: AttemptOutcomeReceiptV02, evidenceStores?: EvidenceRevisionStoresV02): Promise<OutcomeRecordResultV02> {
  let snapshot: AttemptOutcomeReceiptV02;
  try {
    snapshot = structuredClone(receipt);
  } catch {
    return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
  }
  if (!snapshot || typeof snapshot !== 'object') return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
  const located = await store.findClaimTask(snapshot.claimId);
  if (!located) return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
  const taskId = located.taskId;
  return store.locked(taskId, async () => {
    const control = await store.readControl(taskId, DEFAULT_CONTROL);
    const prior = await store.readOutcome(taskId, snapshot.receiptId);
    if (prior) return finishOrReplayOutcome({ store, taskId, snapshot, prior, control, evidenceStores });
    const existingOutcomes = await inspectAttemptOutcomeFiles(store, taskId, snapshot.claimId, snapshot.attemptId, snapshot.receiptId);
    if (existingOutcomes.status !== 'absent') return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
    const claimRecord = await store.readClaim(taskId, snapshot.claimId);
    const attempt = await store.readAttempt(taskId, snapshot.attemptId);
    const validPending =
      (claimRecord?.status === 'attempting' && (attempt?.status === 'attempting' || attempt?.status === 'dispatched')) || (claimRecord?.status === 'dispatched' && attempt?.status === 'dispatched');
    if (
      !claimRecord ||
      !attempt ||
      attempt.claimId !== snapshot.claimId ||
      claimRecord.attemptId !== attempt.receipt.attemptId ||
      !validPending ||
      claimRecord.pendingSettlement !== undefined ||
      attempt.outcomeReceiptId !== undefined ||
      control.epoch !== claimRecord.receipt.epoch
    )
      return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
    const task = await store.readTask(taskId);
    if (!task) return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
    const priorPatch = await checkPriorSettledPatchBeforeOutcome({ store, claim: claimRecord, attempt, task, snapshot, evidenceStores });
    if (priorPatch.status === 'conflict') return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
    const validationTask: TaskState = priorPatch.status === 'already-written' ? { ...task, stateVersion: attempt.receipt.postBeginTaskStateVersion } : task;
    if (!validateAttemptOutcomeReceiptV02(snapshot, outcomeContext(claimRecord, attempt, validationTask, control)).ok || snapshot.outcome === 'proven-not-dispatched')
      return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
    const launchVerdict = inspectPossibleLaunchEvidence(claimRecord.context, claimRecord.receipt, attempt.receipt, snapshot);
    if (launchVerdict === 'malformed') return NEUTRAL_OUTCOME_RECORD_RESULT_V02;

    const ledgerCheck = resolveObservedOutcomeLedgers(claimRecord, task.budgetLedgers ?? [], snapshot);
    if (ledgerCheck.status === 'conflict') return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
    const stagedLedgers = ledgerCheck.status === 'stage' ? ledgerCheck.staged : new Map<string, BudgetLedger>();

    let nextTask: TaskState | undefined;
    let invalidationPlan: PatchInvalidationPlan | undefined;
    let pendingCommit: (() => Promise<void>) | undefined;
    let isUnsettled = false;
    if (snapshot.outcome === 'observed' && snapshot.subjectKind === 'repository-action') {
      const transition = snapshot.proposedEffects.taskTransition;
      const repairPatch = isRepairPatch(claimRecord.context);
      const diagnosticPatch = isDiagnosticPatch(claimRecord.context);
      const expectedFromNode = repairPatch ? 'Patch' : claimRecord.context.runnableNode;
      const expectedToNode = repairPatch ? 'Verify' : undefined;
      if (repairPatch && (transition.kind !== 'transition' || transition.fromNode !== expectedFromNode || transition.toNode !== expectedToNode)) return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
      if (diagnosticPatch && transition.kind !== 'none') return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
      if (!repairPatch && transition.kind === 'transition') return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
      const expectedRevision = claimRecord.taskSnapshot.repositoryRevisionDigest;
      if (priorPatch.status === 'already-written') {
        pendingCommit = priorPatch.pendingCommit;
      } else if (task.stateVersion !== attempt.receipt.postBeginTaskStateVersion || !taskMatchesAttempt(claimRecord, task, repairPatch, expectedRevision)) {
        isUnsettled = true;
      } else if (isRepositoryPatch(claimRecord.context)) {
        if (!snapshot.observedResultRevisionDigest) return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
        const settledTask = replaceLedgers(task, stagedLedgers);
        const prepared = await preparePatchInvalidation({
          store,
          task: settledTask,
          claimId: snapshot.claimId,
          supersededRevisionDigest: expectedRevision,
          newRevisionDigest: snapshot.observedResultRevisionDigest,
          existingInvalidated: snapshot.proposedEffects.invalidatedEvidence,
          repairPatch,
          ledgers: settledTask.budgetLedgers ?? [],
          evidenceStores,
        });
        if (!prepared || !validateTaskState(prepared.nextTask).ok) return NEUTRAL_OUTCOME_RECORD_RESULT_V02;
        invalidationPlan = prepared;
        nextTask = prepared.nextTask;
      }
    }

    const attemptPath = store.statePath(taskId, `attempt-${attempt.receipt.attemptId}.json`);
    if (invalidationPlan) await invalidationPlan.commit();
    if (pendingCommit) await pendingCommit();
    if (nextTask) await store.writeTask(taskId, nextTask);
    else if (stagedLedgers.size) await store.writeTask(taskId, replaceLedgers(task, stagedLedgers));
    await writeOutcomeLink(store, taskId, snapshot.claimId, attempt.receipt.attemptId, snapshot.receiptId);
    await store.writeJson(store.statePath(taskId, `outcome-${snapshot.receiptId}.json`), snapshot);
    const dispatchFact = {
      ...(isConfirmedDispatch(claimRecord, attempt) ? { dispatchConfirmed: true as const } : {}),
      ...(launchVerdict === 'present-valid' ? { possibleLaunch: true as const } : {}),
    };
    const nextAttempt: StoredAttemptV02 = { ...attempt, ...dispatchFact, outcomeReceiptId: snapshot.receiptId };
    const nextControlVersion = nextOutcomeControlVersion(claimRecord, attempt, control);
    if (snapshot.outcome === 'uncertain') {
      await store.writeJson(attemptPath, { ...nextAttempt, status: 'uncertain' } satisfies StoredAttemptV02);
      await store.writeClaim(taskId, { ...claimRecord, ...dispatchFact, status: 'uncertain' });
      await store.writeControl(taskId, { ...control, controlVersion: nextControlVersion });
      return { outcome: 'uncertain', receiptId: snapshot.receiptId };
    }
    if (isUnsettled) {
      await store.writeJson(attemptPath, { ...nextAttempt, status: 'observed-unsettled' } satisfies StoredAttemptV02);
      await store.writeClaim(taskId, { ...claimRecord, ...dispatchFact, status: 'observed-unsettled' });
      await store.writeControl(taskId, { ...control, controlVersion: nextControlVersion });
      return { outcome: 'recorded-unsettled', receiptId: snapshot.receiptId };
    }
    const settlement: OutcomeRecordResultV02 & { readonly outcome: 'settled' } = { outcome: 'settled', receiptId: snapshot.receiptId };
    await store.writeJson(attemptPath, { ...nextAttempt, status: 'settled' } satisfies StoredAttemptV02);
    await store.writeClaim(taskId, { ...claimRecord, ...dispatchFact, status: 'settled', settlementResult: settlement });
    await store.writeControl(taskId, {
      ...control,
      controlVersion: nextControlVersion,
      activeClaimId: control.activeClaimId === snapshot.claimId ? null : control.activeClaimId,
    });
    return settlement;
  });
}
