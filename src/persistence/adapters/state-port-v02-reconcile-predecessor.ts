/**
 * Predecessor-bound ledger and task projection checks for UC-03 v0.2 durable reconciliation.
 *
 * Reconstructs exact expected post-begin and post-reconcile ledgers from immutable claim
 * snapshots so both pre-recon and post-recon retries can distinguish a committed `writeTask`
 * from ledger tampering or unrelated task drift.
 */
import { validateTaskState } from '../../contracts/foundation/uc03.ts';
import type { BudgetLedger, ProviderUsage, SafeReferenceV02, TaskState } from '../../contracts/foundation/uc03.ts';
import type { StatePortStore } from './state-port-v02-storage.ts';
import type { StoredAttemptV02, StoredClaimV02 } from './state-port-v02-types.ts';
import { equal, isRepairPatch, taskMatchesAttempt } from './state-port-v02-admission.ts';
import {
  buildInvalidatedTaskState,
  mergeInvalidatedReferences,
  rawBaselineIdsFromInvalidated,
  readMatchingSettlementInvalidation,
  stageSettlementPatchInvalidation,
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
  const existing = await readMatchingSettlementInvalidation(store, task.taskId, claim.receipt.claimId, claim.taskSnapshot.repositoryRevisionDigest, revision);
  if (existing.status === 'conflict') return { status: 'conflict' };

  if (task.stateVersion === attempt.receipt.postBeginTaskStateVersion) {
    if (!taskMatchesAttempt(claim, task, repairPatch, expectedBaseRevision)) return { status: semanticDriftOutcome };
    if (!equal(task.budgetLedgers ?? [], postBeginLedgers)) return { status: 'conflict' };
    if (existing.status === 'valid') {
      const combined = mergeInvalidatedReferences(invalidated, existing.record.invalidatedEvidence);
      const nextTask = buildInvalidatedTaskState(task, combined, rawBaselineIdsFromInvalidated(existing.record.invalidatedEvidence), revision, repairPatch, postBeginLedgers);
      return validateTaskState(nextTask).ok ? { status: 'stage', nextTask } : { status: 'conflict' };
    }
    const plan = await stageSettlementPatchInvalidation(store, task, claim, revision, invalidated, repairPatch, postBeginLedgers, evidenceStores);
    return plan ? { status: 'stage', nextTask: plan.nextTask, plan } : { status: 'conflict' };
  }

  const combined = existing.status === 'valid' ? mergeInvalidatedReferences(invalidated, existing.record.invalidatedEvidence) : invalidated;
  const rawRemovedIds = existing.status === 'valid' ? rawBaselineIdsFromInvalidated(existing.record.invalidatedEvidence) : undefined;
  return verifyPatchTaskState({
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
