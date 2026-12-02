/**
 * Derived evidence invalidation at patch settlement for UC-03 v0.2 (Decision 3, R3 L47).
 *
 * Receivers continue to emit `invalidatedEvidence: []` without naming references. When a repository
 * patch settles and advances from `supersededRevisionDigest` to a different `newRevisionDigest`,
 * the state port prunes stored baseline/review evidence references bound to that task, workspace,
 * repository and superseded revision, updates `TaskState.evidenceRefs`, and persists the exact
 * removed `SafeReferenceV02[]` set under `v02/invalidation-<claimId>.json`.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { canonicalJsonStringify, validateTaskState, type BudgetLedger, type SafeReferenceV02, type TaskState } from '../../contracts/foundation/uc03.ts';
import type { ReviewObservationV1 } from '../../contracts/review.ts';
import { isSafeStorageId } from '../store.ts';
import { observedPatchTaskState, safeRef } from './state-port-v02-admission.ts';
import type { StatePortStore } from './state-port-v02-storage.ts';
import { SHA256, type StoredClaimV02 } from './state-port-v02-types.ts';

export interface EvidenceRevisionStoresV02 {
  readonly baselineBaseDir?: string | undefined;
  readonly reviewBaseDir?: string | undefined;
}

export interface SettlementInvalidationV02 {
  readonly claimId: string;
  readonly taskId: string;
  readonly supersededRevisionDigest: string;
  readonly newRevisionDigest: string;
  readonly invalidatedEvidence: readonly SafeReferenceV02[];
}

export interface BaselineEvidenceRefCandidate {
  readonly evidenceId: string;
  readonly contentDigest: string;
  readonly content: {
    readonly taskId: string;
    readonly workspaceId: string;
    readonly repositoryId: string;
    readonly repositorySnapshotDigest: string;
  };
}

export interface PatchInvalidationRequest {
  readonly store: StatePortStore;
  readonly task: TaskState;
  readonly claimId: string;
  readonly supersededRevisionDigest: string;
  readonly newRevisionDigest: string;
  readonly existingInvalidated: readonly SafeReferenceV02[];
  readonly repairPatch: boolean;
  readonly ledgers: readonly BudgetLedger[];
  readonly evidenceStores?: EvidenceRevisionStoresV02 | undefined;
}

export interface PatchInvalidationPlan {
  readonly nextTask: TaskState;
  readonly invalidatedEvidence: readonly SafeReferenceV02[];
  commit(): Promise<void>;
}

const BASELINE_ID_PREFIX = 'uc04-baseline://';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJsonOrNull(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

async function unlinkIfPresent(filePath: string): Promise<void> {
  if (!existsSync(filePath)) return;
  try {
    await unlink(filePath);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw err;
  }
}

function asBaselineCandidate(value: unknown): BaselineEvidenceRefCandidate | null {
  if (!isRecord(value)) return null;
  const { evidenceId, contentDigest, content } = value;
  if (typeof evidenceId !== 'string' || typeof contentDigest !== 'string' || !isRecord(content)) return null;
  const { taskId, workspaceId, repositoryId, repositorySnapshotDigest } = content;
  if (typeof taskId !== 'string' || typeof workspaceId !== 'string' || typeof repositoryId !== 'string' || typeof repositorySnapshotDigest !== 'string') return null;
  return { evidenceId, contentDigest, content: { taskId, workspaceId, repositoryId, repositorySnapshotDigest } };
}

function asReviewBinding(value: unknown): Pick<ReviewObservationV1['binding'], 'taskId' | 'workspaceId' | 'repositoryId' | 'headRevisionDigest'> | null {
  if (!isRecord(value)) return null;
  const { taskId, workspaceId, repositoryId, headRevisionDigest } = value;
  if (typeof taskId !== 'string' || typeof workspaceId !== 'string' || typeof repositoryId !== 'string' || typeof headRevisionDigest !== 'string') {
    return null;
  }
  return { taskId, workspaceId, repositoryId, headRevisionDigest };
}

export function baselineIdentityKey(taskId: string, workspaceId: string, repositoryId: string): string {
  return createHash('sha256').update(canonicalJsonStringify({ taskId, workspaceId, repositoryId }), 'utf8').digest('hex');
}

export function reviewCandidateKey(taskId: string, workspaceId: string, repositoryId: string, headRevisionDigest: string, diffDigest: string): string {
  return createHash('sha256').update(JSON.stringify({ taskId, workspaceId, repositoryId, headRevisionDigest, diffDigest })).digest('hex');
}

export function baselineSafeReference(evidenceId: string, contentDigest: string): SafeReferenceV02 | null {
  const reference = evidenceId.startsWith(BASELINE_ID_PREFIX) ? `uc04-baseline:${evidenceId.slice(BASELINE_ID_PREFIX.length)}` : evidenceId;
  const candidate: SafeReferenceV02 = { reference, digest: contentDigest };
  return safeRef(candidate) ? candidate : null;
}

export function reviewSafeReference(observationDigest: string): SafeReferenceV02 | null {
  if (!SHA256.test(observationDigest)) return null;
  const candidate: SafeReferenceV02 = { reference: `uc06-review:${observationDigest.slice('sha256:'.length)}`, digest: observationDigest };
  return safeRef(candidate) ? candidate : null;
}

export function mergeInvalidatedReferences(...groups: readonly (readonly SafeReferenceV02[])[]): SafeReferenceV02[] {
  const byRef = new Map<string, SafeReferenceV02>();
  for (const group of groups) {
    for (const ref of group) {
      if (!byRef.has(ref.reference)) byRef.set(ref.reference, structuredClone(ref));
    }
  }
  return [...byRef.values()];
}

export function matchesSupersededBaselineRecord(
  record: BaselineEvidenceRefCandidate,
  task: Pick<TaskState, 'taskId' | 'workspaceId' | 'repositoryId' | 'plan'>,
  supersededRevisionDigest: string,
): boolean {
  return (
    record.content.taskId === task.taskId &&
    record.content.workspaceId === task.workspaceId &&
    record.content.repositoryId === task.repositoryId &&
    record.content.repositorySnapshotDigest === supersededRevisionDigest &&
    record.evidenceId !== task.plan?.baselineRef
  );
}

export function matchesSupersededReviewBinding(
  binding: Pick<ReviewObservationV1['binding'], 'taskId' | 'workspaceId' | 'repositoryId' | 'headRevisionDigest'>,
  task: Pick<TaskState, 'taskId' | 'workspaceId' | 'repositoryId'>,
  supersededRevisionDigest: string,
): boolean {
  return binding.taskId === task.taskId && binding.workspaceId === task.workspaceId && binding.repositoryId === task.repositoryId && binding.headRevisionDigest === supersededRevisionDigest;
}

export function buildInvalidatedTaskState(
  task: TaskState,
  combinedInvalidated: readonly SafeReferenceV02[],
  rawRemovedIds: ReadonlySet<string>,
  newRevisionDigest: string,
  repairPatch: boolean,
  ledgers: readonly BudgetLedger[],
): TaskState {
  const next = observedPatchTaskState(task, combinedInvalidated, newRevisionDigest, repairPatch, ledgers);
  const mutable = next as { activeDecisionId?: string | undefined; latestReviewRef?: string | undefined };
  delete mutable.activeDecisionId;
  delete mutable.latestReviewRef;
  if (rawRemovedIds.size === 0) return next;
  return {
    ...next,
    evidenceRefs: next.evidenceRefs.filter(ref => !rawRemovedIds.has(ref)),
  };
}

export async function preparePatchInvalidation(request: PatchInvalidationRequest): Promise<PatchInvalidationPlan> {
  const { store, task, claimId, supersededRevisionDigest, newRevisionDigest, existingInvalidated, repairPatch, ledgers, evidenceStores } = request;
  const derived: SafeReferenceV02[] = [];
  const seenRefs = new Set<string>();
  const rawRemovedIds = new Set<string>();
  const filesToDelete = new Set<string>();

  const addDerivedRef = (ref: SafeReferenceV02 | null): void => {
    if (!ref || seenRefs.has(ref.reference)) return;
    seenRefs.add(ref.reference);
    derived.push(ref);
  };

  if (supersededRevisionDigest !== newRevisionDigest) {
    if (evidenceStores?.baselineBaseDir) {
      const recordPath = join(evidenceStores.baselineBaseDir, 'baseline-evidence', baselineIdentityKey(task.taskId, task.workspaceId, task.repositoryId), 'record.json');
      if (existsSync(recordPath)) {
        const candidate = asBaselineCandidate(parseJsonOrNull(await readFile(recordPath, 'utf8')));
        if (candidate && matchesSupersededBaselineRecord(candidate, task, supersededRevisionDigest)) {
          addDerivedRef(baselineSafeReference(candidate.evidenceId, candidate.contentDigest));
          rawRemovedIds.add(candidate.evidenceId);
          filesToDelete.add(recordPath);
        }
      }
    }

    if (evidenceStores?.reviewBaseDir) {
      const reviewRoot = join(evidenceStores.reviewBaseDir, 'review-evidence');
      const recordsDir = join(reviewRoot, 'records');
      const discoveryDir = join(reviewRoot, 'discovery');
      const keysDir = join(reviewRoot, 'idempotency-keys');
      const removedObsDigests = new Set<string>();

      if (existsSync(recordsDir)) {
        const recordFiles = (await readdir(recordsDir)).filter(name => name.endsWith('.json')).sort();
        for (const file of recordFiles) {
          const fullPath = join(recordsDir, file);
          const parsed = parseJsonOrNull(await readFile(fullPath, 'utf8'));
          if (!isRecord(parsed) || !isRecord(parsed['observation'])) continue;
          const binding = asReviewBinding(parsed['observation']['binding']);
          if (!binding || !matchesSupersededReviewBinding(binding, task, supersededRevisionDigest)) continue;
          const obsDigest = isRecord(parsed['ack']) && typeof parsed['ack']['observationDigest'] === 'string' ? parsed['ack']['observationDigest'] : null;
          if (obsDigest && SHA256.test(obsDigest)) {
            removedObsDigests.add(obsDigest);
            addDerivedRef(reviewSafeReference(obsDigest));
          }
          filesToDelete.add(fullPath);
        }
      }

      if (existsSync(discoveryDir)) {
        const discoveryFiles = (await readdir(discoveryDir)).filter(name => name.endsWith('.json')).sort();
        for (const file of discoveryFiles) {
          const fullPath = join(discoveryDir, file);
          const parsed = parseJsonOrNull(await readFile(fullPath, 'utf8'));
          const binding = asReviewBinding(parsed);
          const obsDigest = isRecord(parsed) && typeof parsed['observationDigest'] === 'string' ? parsed['observationDigest'] : null;
          const matchedBinding = binding !== null && matchesSupersededReviewBinding(binding, task, supersededRevisionDigest);
          const matchedDigest = obsDigest !== null && removedObsDigests.has(obsDigest);
          if (!matchedBinding && !matchedDigest) continue;
          filesToDelete.add(fullPath);
          if (obsDigest && SHA256.test(obsDigest)) {
            removedObsDigests.add(obsDigest);
            addDerivedRef(reviewSafeReference(obsDigest));
          }
        }
      }

      if (removedObsDigests.size > 0 && existsSync(keysDir)) {
        const keyFiles = (await readdir(keysDir)).filter(name => name.endsWith('.json')).sort();
        for (const file of keyFiles) {
          const fullPath = join(keysDir, file);
          const obsDigest = (await readFile(fullPath, 'utf8')).trim();
          if (removedObsDigests.has(obsDigest)) filesToDelete.add(fullPath);
        }
      }
    }
  }

  derived.sort((a, b) => a.reference.localeCompare(b.reference));
  const combinedInvalidated = mergeInvalidatedReferences(existingInvalidated, derived);
  const nextTask = buildInvalidatedTaskState(task, combinedInvalidated, rawRemovedIds, newRevisionDigest, repairPatch, ledgers);

  return {
    nextTask,
    invalidatedEvidence: derived,
    async commit(): Promise<void> {
      for (const filePath of filesToDelete) {
        await unlinkIfPresent(filePath);
      }
      if (isSafeStorageId(claimId)) {
        const record: SettlementInvalidationV02 = {
          claimId,
          taskId: task.taskId,
          supersededRevisionDigest,
          newRevisionDigest,
          invalidatedEvidence: structuredClone(derived),
        };
        await store.writeJson(store.statePath(task.taskId, `invalidation-${claimId}.json`), record);
      }
    },
  };
}

export async function stageSettlementPatchInvalidation(
  store: StatePortStore,
  task: TaskState,
  claim: Pick<StoredClaimV02, 'receipt' | 'taskSnapshot'>,
  newRevisionDigest: string,
  existingInvalidated: readonly SafeReferenceV02[],
  repairPatch: boolean,
  ledgers: readonly BudgetLedger[],
  evidenceStores?: EvidenceRevisionStoresV02,
): Promise<PatchInvalidationPlan | null> {
  const plan = await preparePatchInvalidation({
    store,
    task,
    claimId: claim.receipt.claimId,
    supersededRevisionDigest: claim.taskSnapshot.repositoryRevisionDigest,
    newRevisionDigest,
    existingInvalidated,
    repairPatch,
    ledgers,
    evidenceStores,
  });
  return validateTaskState(plan.nextTask).ok ? plan : null;
}

export async function readSettlementInvalidation(store: StatePortStore, claimId: string): Promise<SettlementInvalidationV02 | null> {
  if (!isSafeStorageId(claimId)) return null;
  const located = await store.findClaimTask(claimId);
  if (!located) return null;
  const record = await store.readJson<SettlementInvalidationV02>(store.statePath(located.taskId, `invalidation-${claimId}.json`));
  return record ? structuredClone(record) : null;
}

export async function readInvalidatedEvidence(store: StatePortStore, claimId: string): Promise<readonly SafeReferenceV02[]> {
  const record = await readSettlementInvalidation(store, claimId);
  return record ? structuredClone(record.invalidatedEvidence) : [];
}

export function rawBaselineIdsFromInvalidated(invalidatedEvidence: readonly SafeReferenceV02[]): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const ref of invalidatedEvidence) {
    if (ref.reference.startsWith('uc04-baseline:')) {
      ids.add(`${BASELINE_ID_PREFIX}${ref.reference.slice('uc04-baseline:'.length)}`);
    }
  }
  return ids;
}

export type StoredSettlementInvalidationCheck = { readonly status: 'absent' } | { readonly status: 'valid'; readonly record: SettlementInvalidationV02 } | { readonly status: 'conflict' };

export async function readMatchingSettlementInvalidation(
  store: StatePortStore,
  taskId: string,
  claimId: string,
  supersededRevisionDigest: string,
  newRevisionDigest: string,
): Promise<StoredSettlementInvalidationCheck> {
  if (!isSafeStorageId(claimId)) return { status: 'conflict' };
  const record = await store.readJson<unknown>(store.statePath(taskId, `invalidation-${claimId}.json`));
  if (record === null) return { status: 'absent' };
  if (
    !isRecord(record) ||
    record['claimId'] !== claimId ||
    record['taskId'] !== taskId ||
    record['supersededRevisionDigest'] !== supersededRevisionDigest ||
    record['newRevisionDigest'] !== newRevisionDigest ||
    !Array.isArray(record['invalidatedEvidence'])
  ) {
    return { status: 'conflict' };
  }
  const refs = record['invalidatedEvidence'] as readonly unknown[];
  const validRefs: SafeReferenceV02[] = [];
  const seen = new Set<string>();
  for (const item of refs) {
    if (!isRecord(item) || typeof item['reference'] !== 'string' || typeof item['digest'] !== 'string') return { status: 'conflict' };
    const ref: SafeReferenceV02 = { reference: item['reference'], digest: item['digest'] };
    if (!safeRef(ref) || seen.has(ref.reference)) return { status: 'conflict' };
    seen.add(ref.reference);
    validRefs.push(ref);
  }
  return {
    status: 'valid',
    record: {
      claimId,
      taskId,
      supersededRevisionDigest,
      newRevisionDigest,
      invalidatedEvidence: validRefs,
    },
  };
}
