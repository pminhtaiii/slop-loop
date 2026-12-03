/**
 * Predecessor-bound ledger and task projection checks for UC-03 v0.2 durable reconciliation.
 *
 * Reconstructs exact expected post-begin and post-reconcile ledgers from immutable claim
 * snapshots so both pre-recon and post-recon retries can distinguish a committed `writeTask`
 * from ledger tampering or unrelated task drift.
 */
import { validateClaimClosureReceiptV02, validateTaskState } from '../../contracts/foundation/uc03.ts';
import type {
  AttemptOutcomeReceiptV02,
  BudgetLedger,
  ClaimClosureReceiptV02,
  ClaimClosureResultV02,
  ClaimClosureValidationContextV02,
  ProviderUsage,
  SafeReferenceV02,
  TaskState,
} from '../../contracts/foundation/uc03.ts';
import { isSafeStorageId } from '../store.ts';
import type { StatePortStore } from './state-port-v02-storage.ts';
import { DEFAULT_CONTROL, NEUTRAL_CLAIM_CLOSURE_RESULT_V02, type StoredAttemptV02, type StoredClaimV02 } from './state-port-v02-types.ts';
import { contextMatchesTask, equal, isRepairPatch, isRepositoryPatch, ownerExecutionProfile, taskMatchesAttempt, type ExecutionProfileSourceV02 } from './state-port-v02-admission.ts';
import { isRecord, validateSafeRefArray, type StoredInvalidationIntentV02 } from './state-port-v02-evidence-intent.ts';
import {
  buildInvalidatedTaskState,
  commitInvalidationIntent,
  mergeInvalidatedReferences,
  rawBaselineIdsFromInvalidated,
  readMatchingInvalidationIntent,
  readMatchingSettlementInvalidation,
  stageSettlementPatchInvalidation,
  storedInvalidationSetsMatch,
  type EvidenceRevisionStoresV02,
  type PatchInvalidationPlan,
} from './state-port-v02-evidence-revisions.ts';
import { replaceLedgers, reviewerIterationSpecs, stageClaimReservations, stageReservation } from './state-port-v02-ledgers.ts';

export function expectedPostBeginLedgers(claim: StoredClaimV02): readonly BudgetLedger[] | null {
  const initialLedgers = claim.taskSnapshot.budgetLedgers ?? [];
  const reserved = stageClaimReservations(claim.context, initialLedgers, 'reserve');
  if (!reserved) return null;
  const postClaim = replaceLedgers(claim.taskSnapshot, reserved).budgetLedgers ?? [];
  const staged = new Map<string, BudgetLedger>();
  if (isRepairPatch(claim.context)) {
    if (claim.context.subjectKind !== 'repository-action') return null;
    const ledger = postClaim.find(item => item.scope === 'task' && item.kind === 'repair');
    const next = stageReservation(ledger, { reservationId: claim.context.reservationRefs[0] ?? '', keyedId: claim.context.action.actionId, amount: 1 }, 'consume');
    if (!next) return null;
    staged.set('task:repair', next);
  } else if (claim.context.subjectKind === 'provider-request' && claim.context.role === 'reviewer') {
    const specs = reviewerIterationSpecs(claim.context, postClaim);
    if (!specs?.length) return null;
    for (const spec of specs) {
      const key = `${spec.scope}:${spec.kind}`;
      const ledger = staged.get(key) ?? postClaim.find(item => item.scope === spec.scope && item.kind === spec.kind);
      const next = stageReservation(ledger, spec, 'consume');
      if (!next) return null;
      staged.set(key, next);
    }
  }
  return staged.size ? (replaceLedgers({ ...claim.taskSnapshot, budgetLedgers: postClaim }, staged).budgetLedgers ?? []) : postClaim;
}

export function expectedPostReconcileLedgers(claim: StoredClaimV02, op: 'settle' | 'release', usage?: ProviderUsage): readonly BudgetLedger[] | null {
  const postBegin = expectedPostBeginLedgers(claim);
  if (!postBegin) return null;
  if (claim.context.subjectKind === 'provider-request' || (claim.context.subjectKind === 'repository-action' && claim.context.action.kind === 'run_command')) {
    const staged = stageClaimReservations(claim.context, postBegin, op, usage);
    if (!staged) return null;
    return replaceLedgers({ ...claim.taskSnapshot, budgetLedgers: postBegin }, staged).budgetLedgers ?? [];
  }
  return postBegin;
}

export type PatchTaskVerification =
  { readonly status: 'stage'; readonly nextTask: TaskState } | { readonly status: 'already-written' } | { readonly status: 'blocked' } | { readonly status: 'conflict' };

export type PatchSettlementResolution =
  | { readonly status: 'stage'; readonly nextTask: TaskState; readonly plan?: PatchInvalidationPlan | undefined }
  | { readonly status: 'already-written' }
  | { readonly status: 'blocked' }
  | { readonly status: 'conflict' };

export function verifyPatchTaskState(options: {
  readonly claim: StoredClaimV02;
  readonly attempt: StoredAttemptV02;
  readonly task: TaskState;
  readonly invalidated: readonly SafeReferenceV02[];
  readonly rawRemovedIds?: ReadonlySet<string> | undefined;
  readonly revision: string;
  readonly repairPatch: boolean;
  readonly expectedBaseRevision: string;
  readonly preTaskRevision?: string | undefined;
  readonly semanticDriftOutcome: 'blocked' | 'conflict';
  readonly postBeginLedgers: readonly BudgetLedger[];
}): PatchTaskVerification {
  const { claim, attempt, task, invalidated, rawRemovedIds = new Set<string>(), revision, repairPatch, expectedBaseRevision, preTaskRevision, semanticDriftOutcome, postBeginLedgers } = options;
  if (task.stateVersion === attempt.receipt.postBeginTaskStateVersion) {
    if (!taskMatchesAttempt(claim, task, repairPatch, expectedBaseRevision)) return { status: semanticDriftOutcome };
    if (!equal(task.budgetLedgers ?? [], postBeginLedgers)) return { status: 'conflict' };
    const nextTask = buildInvalidatedTaskState(task, invalidated, rawRemovedIds, revision, repairPatch, postBeginLedgers);
    return validateTaskState(nextTask).ok ? { status: 'stage', nextTask } : { status: 'conflict' };
  }
  if (task.stateVersion !== attempt.receipt.postBeginTaskStateVersion + 1) return { status: 'conflict' };
  const preTask: TaskState = {
    ...structuredClone(claim.taskSnapshot),
    ...(repairPatch ? { node: 'Patch' as TaskState['node'] } : {}),
    ...(preTaskRevision !== undefined ? { repositoryRevisionDigest: preTaskRevision } : {}),
    stateVersion: attempt.receipt.postBeginTaskStateVersion,
    budgetLedgers: [...postBeginLedgers],
  };
  const projected = buildInvalidatedTaskState(preTask, invalidated, rawRemovedIds, revision, repairPatch, postBeginLedgers);
  return validateTaskState(projected).ok && equal(task, projected) ? { status: 'already-written' } : { status: 'conflict' };
}

export async function resolvePatchSettlement(options: {
  readonly store: StatePortStore;
  readonly claim: StoredClaimV02;
  readonly attempt: StoredAttemptV02;
  readonly task: TaskState;
  readonly invalidated: readonly SafeReferenceV02[];
  readonly revision: string;
  readonly repairPatch: boolean;
  readonly expectedBaseRevision: string;
  readonly preTaskRevision?: string | undefined;
  readonly semanticDriftOutcome: 'blocked' | 'conflict';
  readonly postBeginLedgers: readonly BudgetLedger[];
  readonly evidenceStores?: EvidenceRevisionStoresV02 | undefined;
}): Promise<PatchSettlementResolution> {
  const { store, claim, attempt, task, invalidated, revision, repairPatch, expectedBaseRevision, preTaskRevision, semanticDriftOutcome, postBeginLedgers, evidenceStores } = options;
  const supersededRevision = claim.taskSnapshot.repositoryRevisionDigest;
  const existing = await readMatchingSettlementInvalidation(store, task.taskId, claim.receipt.claimId, supersededRevision, revision);
  if (existing.status === 'conflict') return { status: 'conflict' };
  const existingIntent = await readMatchingInvalidationIntent(store, task, claim.receipt.claimId, supersededRevision, revision, evidenceStores, {
    verifyTargetsOnDisk: existing.status !== 'valid',
  });
  if (existingIntent.status === 'conflict') return { status: 'conflict' };
  if (existingIntent.status === 'valid' && existing.status === 'valid' && !storedInvalidationSetsMatch(existingIntent.intent, existing.record)) {
    return { status: 'conflict' };
  }

  if (task.stateVersion === attempt.receipt.postBeginTaskStateVersion) {
    if (!taskMatchesAttempt(claim, task, repairPatch, expectedBaseRevision)) return { status: semanticDriftOutcome };
    if (!equal(task.budgetLedgers ?? [], postBeginLedgers)) return { status: 'conflict' };
    const plan = await stageSettlementPatchInvalidation(store, task, claim, revision, invalidated, repairPatch, postBeginLedgers, evidenceStores);
    return plan ? { status: 'stage', nextTask: plan.nextTask, plan } : { status: 'conflict' };
  }

  const storedDerived = existing.status === 'valid' ? existing.record.invalidatedEvidence : existingIntent.status === 'valid' ? existingIntent.intent.invalidatedEvidence : [];
  const rawRemovedIds =
    existingIntent.status === 'valid' ? new Set(existingIntent.intent.rawBaselineIds) : existing.status === 'valid' ? rawBaselineIdsFromInvalidated(existing.record.invalidatedEvidence) : undefined;
  const combined = mergeInvalidatedReferences(invalidated, storedDerived);
  const verified = verifyPatchTaskState({
    claim,
    attempt,
    task,
    invalidated: combined,
    rawRemovedIds,
    revision,
    repairPatch,
    expectedBaseRevision,
    preTaskRevision,
    semanticDriftOutcome,
    postBeginLedgers,
  });
  if (verified.status === 'already-written' && existingIntent.status === 'valid' && existing.status === 'absent') {
    await commitInvalidationIntent({
      store,
      task: claim.taskSnapshot,
      claimId: claim.receipt.claimId,
      intent: existingIntent.intent,
      intentAlreadyPersisted: true,
      recordAlreadyPersisted: false,
      evidenceStores,
    });
  }
  return verified;
}

export type PriorTaskSettlementCheck =
  | { readonly status: 'not-settled' }
  | { readonly status: 'conflict' }
  | {
      readonly status: 'already-written';
      readonly pendingCommit?: () => Promise<void>;
    };

export async function checkPriorSettledPatchBeforeOutcome(options: {
  readonly store: StatePortStore;
  readonly claim: StoredClaimV02;
  readonly attempt: StoredAttemptV02;
  readonly task: TaskState;
  readonly snapshot: AttemptOutcomeReceiptV02;
  readonly evidenceStores?: EvidenceRevisionStoresV02 | undefined;
}): Promise<PriorTaskSettlementCheck> {
  const { store, claim, attempt, task, snapshot, evidenceStores } = options;
  if (snapshot.outcome !== 'observed' || snapshot.subjectKind !== 'repository-action' || !isRepositoryPatch(claim.context)) {
    return { status: 'not-settled' };
  }
  if (task.stateVersion !== attempt.receipt.postBeginTaskStateVersion + 1 || !snapshot.observedResultRevisionDigest) {
    return { status: 'not-settled' };
  }
  const effects = (snapshot as { readonly proposedEffects?: unknown }).proposedEffects;
  const proposedInvalidated = isRecord(effects) ? validateSafeRefArray(effects['invalidatedEvidence'], false) : null;
  if (!proposedInvalidated) return { status: 'conflict' };

  const repairPatch = isRepairPatch(claim.context);
  const expectedRevision = claim.taskSnapshot.repositoryRevisionDigest;
  const postBeginLedgers = expectedPostBeginLedgers(claim);
  if (!postBeginLedgers) return { status: 'conflict' };

  const existingRecord = await readMatchingSettlementInvalidation(store, task.taskId, snapshot.claimId, expectedRevision, snapshot.observedResultRevisionDigest);
  if (existingRecord.status === 'conflict') return { status: 'conflict' };
  const existingIntent = await readMatchingInvalidationIntent(store, claim.taskSnapshot, snapshot.claimId, expectedRevision, snapshot.observedResultRevisionDigest, evidenceStores, {
    verifyTargetsOnDisk: existingRecord.status !== 'valid',
  });
  if (existingIntent.status === 'conflict') return { status: 'conflict' };
  if (existingIntent.status === 'absent' && existingRecord.status === 'absent') return { status: 'not-settled' };
  if (existingIntent.status === 'valid' && existingRecord.status === 'valid' && !storedInvalidationSetsMatch(existingIntent.intent, existingRecord.record)) {
    return { status: 'conflict' };
  }

  const storedDerived = existingRecord.status === 'valid' ? existingRecord.record.invalidatedEvidence : existingIntent.status === 'valid' ? existingIntent.intent.invalidatedEvidence : [];
  const rawRemovedIds =
    existingIntent.status === 'valid'
      ? new Set(existingIntent.intent.rawBaselineIds)
      : existingRecord.status === 'valid'
        ? rawBaselineIdsFromInvalidated(existingRecord.record.invalidatedEvidence)
        : undefined;
  const verified = verifyPatchTaskState({
    claim,
    attempt,
    task,
    invalidated: mergeInvalidatedReferences(proposedInvalidated, storedDerived),
    rawRemovedIds,
    revision: snapshot.observedResultRevisionDigest,
    repairPatch,
    expectedBaseRevision: expectedRevision,
    preTaskRevision: expectedRevision,
    semanticDriftOutcome: 'conflict',
    postBeginLedgers,
  });
  if (verified.status !== 'already-written') return { status: 'not-settled' };
  const validIntent: StoredInvalidationIntentV02 | undefined = existingIntent.status === 'valid' ? existingIntent.intent : undefined;
  return {
    status: 'already-written',
    ...(validIntent && existingRecord.status === 'absent'
      ? {
          pendingCommit: async () => {
            await commitInvalidationIntent({
              store,
              task: claim.taskSnapshot,
              claimId: snapshot.claimId,
              intent: validIntent,
              intentAlreadyPersisted: true,
              recordAlreadyPersisted: false,
              evidenceStores,
            });
          },
        }
      : {}),
  };
}

export async function closeUnattemptedClaim(store: StatePortStore, receipt: ClaimClosureReceiptV02, executionProfile?: ExecutionProfileSourceV02): Promise<ClaimClosureResultV02> {
  let snapshot: ClaimClosureReceiptV02;
  try {
    snapshot = structuredClone(receipt);
  } catch {
    return NEUTRAL_CLAIM_CLOSURE_RESULT_V02;
  }
  if (!snapshot || typeof snapshot !== 'object' || !isSafeStorageId(snapshot.taskId)) return NEUTRAL_CLAIM_CLOSURE_RESULT_V02;
  const taskId = snapshot.taskId;
  return store.locked(taskId, async () => {
    const refused: ClaimClosureResultV02 = { closed: false, receiptId: snapshot.receiptId };
    const control = await store.readControl(taskId, DEFAULT_CONTROL);
    const prior = isSafeStorageId(snapshot.receiptId) ? await store.readJson<ClaimClosureReceiptV02>(store.statePath(taskId, `closure-${snapshot.receiptId}.json`)) : null;
    if (prior) return equal(prior, snapshot) ? { closed: true, receiptId: snapshot.receiptId } : refused;
    const claim = await store.readClaim(taskId, snapshot.claimId);
    if (!claim) return refused;
    const fence = await store.readFence(taskId, snapshot.claimId);
    if (
      claim.status !== 'claimed' ||
      claim.attemptId ||
      control.activeClaimId !== snapshot.claimId ||
      !fence ||
      control.mode === 'runnable' ||
      !control.holdRef ||
      fence.holdRef !== control.holdRef ||
      snapshot.reason !== control.holdRef ||
      !equal(snapshot.fencedExecutorIdentity, fence.fencedExecutorIdentity) ||
      !equal(snapshot.unconsumedReservations, claim.receipt.reservationRefs)
    )
      return refused;
    const validationContext: ClaimClosureValidationContextV02 = {
      expectedTaskId: claim.receipt.taskId,
      expectedClaimId: claim.receipt.claimId,
      claim: { ...claim.receipt, hasCommittedAttempt: false },
      hasCommittedAttempt: false,
      expectedAdapterIdentity: fence.fencedExecutorIdentity.adapterIdentity,
      expectedMinFencingGeneration: fence.fencingGeneration,
      expectedFencedExecutorIdentity: fence.fencedExecutorIdentity,
    };
    if (!validateClaimClosureReceiptV02(snapshot, validationContext).ok) return refused;
    const task = await store.readTask(taskId);
    if (!task || !contextMatchesTask(claim.context, task, ownerExecutionProfile(executionProfile, task))) return refused;
    const staged = stageClaimReservations(claim.context, task.budgetLedgers ?? [], 'release', undefined, true);
    if (!staged) return refused;
    if (!isSafeStorageId(snapshot.receiptId)) return refused;
    await store.writeTask(taskId, replaceLedgers(task, staged));
    await store.writeJson(store.statePath(taskId, `closure-${snapshot.receiptId}.json`), snapshot);
    await store.writeClaim(taskId, { ...claim, status: 'closed' });
    await store.writeControl(taskId, {
      ...control,
      controlVersion: control.controlVersion + 1,
      activeClaimId: control.activeClaimId === snapshot.claimId ? null : control.activeClaimId,
    });
    return { closed: true, receiptId: snapshot.receiptId };
  });
}

export type LedgerStageCheck = { readonly status: 'stage'; readonly staged: Map<string, BudgetLedger> } | { readonly status: 'already-written' } | { readonly status: 'conflict' };

export function stageOrCheckExpectedLedgers(
  claim: StoredClaimV02,
  currentLedgers: readonly BudgetLedger[],
  postBeginLedgers: readonly BudgetLedger[],
  postReconcileLedgers: readonly BudgetLedger[],
  op: 'settle' | 'release',
  usage?: ProviderUsage,
): LedgerStageCheck {
  if (equal(currentLedgers, postBeginLedgers)) {
    const staged = stageClaimReservations(claim.context, currentLedgers, op, usage);
    return staged ? { status: 'stage', staged } : { status: 'conflict' };
  }
  return equal(currentLedgers, postReconcileLedgers) ? { status: 'already-written' } : { status: 'conflict' };
}
