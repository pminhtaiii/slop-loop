/**
 * Derived evidence invalidation at patch settlement for UC-03 v0.2 (Decision 3, R3 L47).
 *
 * Receivers continue to emit `invalidatedEvidence: []` without naming references. When a repository
 * patch settles and advances from `supersededRevisionDigest` to a different `newRevisionDigest`,
 * the state port persists an exact removal intent (`v02/invalidation-intent-<claimId>.json`) first,
 * deletes the superseded baseline/review evidence references bound to that task, workspace,
 * repository and superseded revision, records `v02/invalidation-<claimId>.json`, and updates
 * `TaskState.evidenceRefs`.
 */
import { createHash } from 'node:crypto';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { validateTaskState, type BudgetLedger, type SafeReferenceV02, type TaskState } from '../../contracts/foundation/uc03.ts';
import { DurableStore, isSafeStorageId } from '../store.ts';
import { equal, observedPatchTaskState } from './state-port-v02-admission.ts';
import {
  asBaselineCandidate,
  asReviewBinding,
  baselineIdentityKey,
  baselineSafeReference,
  isRecord,
  isSafeTargetFile,
  matchesSupersededBaselineRecord,
  matchesSupersededReviewBinding,
  parseJsonOrNull,
  rawBaselineIdsFromInvalidated,
  readMatchingInvalidationIntent,
  resolveInvalidationTargetPath,
  reviewCandidateKey,
  reviewSafeReference,
  validateSafeRefArray,
  verifyInvalidationTargetOnDisk,
  type BaselineEvidenceRefCandidate,
  type EvidenceRevisionStoresV02,
  type InvalidationTargetDescriptorV02,
  type SettlementInvalidationV02,
  type StoredInvalidationIntentV02,
  type StoredSettlementInvalidationCheck,
} from './state-port-v02-evidence-intent.ts';
import { CorruptRecordError, type StatePortStore } from './state-port-v02-storage.ts';
import { type StoredClaimV02 } from './state-port-v02-types.ts';

export {
  baselineIdentityKey,
  baselineSafeReference,
  matchesSupersededBaselineRecord,
  matchesSupersededReviewBinding,
  rawBaselineIdsFromInvalidated,
  readMatchingInvalidationIntent,
  reviewCandidateKey,
  reviewSafeReference,
};
export type { BaselineEvidenceRefCandidate, EvidenceRevisionStoresV02, SettlementInvalidationV02, StoredInvalidationIntentV02, StoredSettlementInvalidationCheck };

export function storedInvalidationSetsMatch(intent: StoredInvalidationIntentV02, record: SettlementInvalidationV02): boolean {
  return equal(intent.invalidatedEvidence, record.invalidatedEvidence);
}

export async function readMatchingSettlementInvalidation(
  store: StatePortStore,
  taskId: string,
  claimId: string,
  supersededRevisionDigest: string,
  newRevisionDigest: string,
): Promise<StoredSettlementInvalidationCheck> {
  if (!isSafeStorageId(claimId)) return { status: 'conflict' };
  const text = await store.readText(store.statePath(taskId, `invalidation-${claimId}.json`));
  if (text === null) return { status: 'absent' };
  const record = parseJsonOrNull(text);
  if (
    !isRecord(record) ||
    record['claimId'] !== claimId ||
    record['taskId'] !== taskId ||
    record['supersededRevisionDigest'] !== supersededRevisionDigest ||
    record['newRevisionDigest'] !== newRevisionDigest
  ) {
    return { status: 'conflict' };
  }
  const validRefs = validateSafeRefArray(record['invalidatedEvidence'], false);
  if (!validRefs) return { status: 'conflict' };
  return {
    status: 'valid',
    record: { claimId, taskId, supersededRevisionDigest, newRevisionDigest, invalidatedEvidence: validRefs },
  };
}

export async function scanSupersededInvalidationIntent(
  store: StatePortStore,
  task: Pick<TaskState, 'taskId' | 'workspaceId' | 'repositoryId' | 'plan'>,
  claimId: string,
  supersededRevisionDigest: string,
  newRevisionDigest: string,
  evidenceStores?: EvidenceRevisionStoresV02,
): Promise<StoredInvalidationIntentV02 | null> {
  const derived: SafeReferenceV02[] = [];
  const seenRefs = new Set<string>();
  const rawBaselineIds: string[] = [];
  const seenRaw = new Set<string>();
  const targets: InvalidationTargetDescriptorV02[] = [];
  const addRef = (ref: SafeReferenceV02 | null): void => {
    if (!ref || seenRefs.has(ref.reference)) return;
    seenRefs.add(ref.reference);
    derived.push(ref);
  };

  if (supersededRevisionDigest !== newRevisionDigest) {
    if (evidenceStores?.baselineBaseDir) {
      const key = baselineIdentityKey(task.taskId, task.workspaceId, task.repositoryId);
      const text = await store.readText(join(evidenceStores.baselineBaseDir, 'baseline-evidence', key, 'record.json'));
      const candidate = text !== null ? asBaselineCandidate(parseJsonOrNull(text)) : null;
      if (candidate && matchesSupersededBaselineRecord(candidate, task, supersededRevisionDigest)) {
        const safe = baselineSafeReference(candidate.evidenceId, candidate.contentDigest);
        if (!safe) return null;
        addRef(safe);
        if (!seenRaw.has(candidate.evidenceId)) {
          seenRaw.add(candidate.evidenceId);
          rawBaselineIds.push(candidate.evidenceId);
        }
        targets.push({ kind: 'baseline', key, evidenceRef: safe, rawBaselineId: candidate.evidenceId });
      }
    }

    if (evidenceStores?.reviewBaseDir) {
      const reviewRoot = join(evidenceStores.reviewBaseDir, 'review-evidence');
      const removedObsDigests = new Set<string>();
      const listJson = async (dir: string): Promise<string[]> => {
        const names = await readdir(dir).catch((err: unknown) => {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [] as string[];
          throw err;
        });
        return names.filter(name => isSafeTargetFile(name)).sort();
      };

      for (const file of await listJson(join(reviewRoot, 'records'))) {
        const text = await store.readText(join(reviewRoot, 'records', file));
        const parsed = text !== null ? parseJsonOrNull(text) : null;
        if (!isRecord(parsed) || !isRecord(parsed['observation'])) continue;
        const binding = asReviewBinding(parsed['observation']['binding']);
        if (!binding || !matchesSupersededReviewBinding(binding, task, supersededRevisionDigest)) continue;
        const obsDigest = isRecord(parsed['ack']) && typeof parsed['ack']['observationDigest'] === 'string' ? parsed['ack']['observationDigest'] : null;
        const safe = obsDigest ? reviewSafeReference(obsDigest) : null;
        if (!obsDigest || !safe) return null;
        removedObsDigests.add(obsDigest);
        addRef(safe);
        targets.push({ kind: 'review-record', file, evidenceRef: safe });
      }

      for (const file of await listJson(join(reviewRoot, 'discovery'))) {
        const text = await store.readText(join(reviewRoot, 'discovery', file));
        const parsed = text !== null ? parseJsonOrNull(text) : null;
        const binding = asReviewBinding(parsed);
        const rawObsDigest = isRecord(parsed) ? parsed['observationDigest'] : undefined;
        const obsDigest = typeof rawObsDigest === 'string' ? rawObsDigest : null;
        const matchedBinding = binding !== null && matchesSupersededReviewBinding(binding, task, supersededRevisionDigest);
        const matchedDigest = obsDigest !== null && removedObsDigests.has(obsDigest);
        if (!matchedBinding && !matchedDigest) continue;
        if (rawObsDigest !== undefined) {
          const safe = obsDigest ? reviewSafeReference(obsDigest) : null;
          if (!obsDigest || !safe) return null;
          removedObsDigests.add(obsDigest);
          addRef(safe);
          targets.push({ kind: 'review-discovery', file, evidenceRef: safe });
        } else {
          targets.push({ kind: 'review-discovery', file });
        }
      }

      if (removedObsDigests.size > 0) {
        for (const file of await listJson(join(reviewRoot, 'idempotency-keys'))) {
          const text = await store.readText(join(reviewRoot, 'idempotency-keys', file));
          const obsDigest = text !== null ? text.trim() : '';
          if (removedObsDigests.has(obsDigest)) {
            const safe = reviewSafeReference(obsDigest);
            if (!safe) return null;
            targets.push({ kind: 'review-idempotency', file, evidenceRef: safe });
          }
        }
      }
    }
  }

  derived.sort((a, b) => a.reference.localeCompare(b.reference));
  rawBaselineIds.sort((a, b) => a.localeCompare(b));
  return {
    schemaVersion: 1,
    claimId,
    taskId: task.taskId,
    workspaceId: task.workspaceId,
    repositoryId: task.repositoryId,
    supersededRevisionDigest,
    newRevisionDigest,
    invalidatedEvidence: derived,
    rawBaselineIds,
    targets,
  };
}

function reviewDiscoveryLockId(file: string): string {
  const stem = file.endsWith('.json') ? file.slice(0, -'.json'.length) : file;
  if (stem.length <= 100 && isSafeStorageId(stem)) return `uc06-review-discovery-${stem}`;
  return `uc06-review-discovery-${createHash('sha256').update(file, 'utf8').digest('hex')}`;
}

export async function commitInvalidationIntent(options: {
  readonly store: StatePortStore;
  readonly task: Pick<TaskState, 'taskId' | 'workspaceId' | 'repositoryId' | 'plan'>;
  readonly claimId: string;
  readonly intent: StoredInvalidationIntentV02;
  readonly intentAlreadyPersisted: boolean;
  readonly recordAlreadyPersisted: boolean;
  readonly evidenceStores?: EvidenceRevisionStoresV02 | undefined;
}): Promise<void> {
  const { store, task, claimId, intent, intentAlreadyPersisted, recordAlreadyPersisted, evidenceStores } = options;
  if (!isSafeStorageId(claimId)) return;
  if (!intentAlreadyPersisted) {
    await store.writeJson(store.statePath(task.taskId, `invalidation-intent-${claimId}.json`), intent);
  }
  if (!recordAlreadyPersisted) {
    for (const target of intent.targets) {
      const filePath = resolveInvalidationTargetPath(target, task, evidenceStores);
      if (!filePath) throw new CorruptRecordError(`Missing store base directory for invalidation target in claim ${claimId}`);
      if (target.kind === 'baseline') {
        const baseDir = resolve(evidenceStores?.baselineBaseDir ?? '');
        const lockStore = baseDir === resolve(store.store.baseDir) ? store.store : new DurableStore(baseDir);
        if (lockStore !== store.store) await mkdir(lockStore.lockDir, { recursive: true });
        await lockStore.withLock(`uc04-baseline-${target.key}`, async () => {
          if (!(await verifyInvalidationTargetOnDisk(store, target, task, intent, evidenceStores))) {
            throw new CorruptRecordError(`Refused unsafe invalidation target for claim ${claimId}`);
          }
          await rm(filePath, { force: true });
        });
      } else if (target.kind === 'review-discovery') {
        const baseDir = resolve(evidenceStores?.reviewBaseDir ?? '');
        const lockStore = baseDir === resolve(store.store.baseDir) ? store.store : new DurableStore(baseDir);
        if (lockStore !== store.store) await mkdir(lockStore.lockDir, { recursive: true });
        await lockStore.withLockRetry(reviewDiscoveryLockId(target.file), async () => {
          if (!(await verifyInvalidationTargetOnDisk(store, target, task, intent, evidenceStores))) {
            throw new CorruptRecordError(`Refused unsafe invalidation target for claim ${claimId}`);
          }
          await rm(filePath, { force: true });
        });
      } else {
        if (!(await verifyInvalidationTargetOnDisk(store, target, task, intent, evidenceStores))) {
          throw new CorruptRecordError(`Refused unsafe invalidation target for claim ${claimId}`);
        }
        await rm(filePath, { force: true });
      }
    }
    const record: SettlementInvalidationV02 = {
      claimId,
      taskId: task.taskId,
      supersededRevisionDigest: intent.supersededRevisionDigest,
      newRevisionDigest: intent.newRevisionDigest,
      invalidatedEvidence: structuredClone(intent.invalidatedEvidence),
    };
    await store.writeJson(store.statePath(task.taskId, `invalidation-${claimId}.json`), record);
  }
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
  readonly rawRemovedIds: ReadonlySet<string>;
  readonly intent: StoredInvalidationIntentV02;
  readonly recordAlreadyPersisted: boolean;
  commit(): Promise<void>;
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

export async function preparePatchInvalidation(request: PatchInvalidationRequest): Promise<PatchInvalidationPlan | null> {
  const { store, task, claimId, supersededRevisionDigest, newRevisionDigest, existingInvalidated, repairPatch, ledgers, evidenceStores } = request;
  if (!isSafeStorageId(claimId)) return null;

  const existingRecord = await readMatchingSettlementInvalidation(store, task.taskId, claimId, supersededRevisionDigest, newRevisionDigest);
  if (existingRecord.status === 'conflict') return null;

  const existingIntent = await readMatchingInvalidationIntent(store, task, claimId, supersededRevisionDigest, newRevisionDigest, evidenceStores, {
    verifyTargetsOnDisk: existingRecord.status !== 'valid',
  });
  if (existingIntent.status === 'conflict') return null;

  if (existingIntent.status === 'valid' && existingRecord.status === 'valid' && !storedInvalidationSetsMatch(existingIntent.intent, existingRecord.record)) {
    return null;
  }

  let intent: StoredInvalidationIntentV02;
  let intentAlreadyPersisted = false;
  const recordAlreadyPersisted = existingRecord.status === 'valid';

  if (existingIntent.status === 'valid') {
    intent = existingIntent.intent;
    intentAlreadyPersisted = true;
  } else if (existingRecord.status === 'valid') {
    const rawIds = [...rawBaselineIdsFromInvalidated(existingRecord.record.invalidatedEvidence)].sort((a, b) => a.localeCompare(b));
    intent = {
      schemaVersion: 1,
      claimId,
      taskId: task.taskId,
      workspaceId: task.workspaceId,
      repositoryId: task.repositoryId,
      supersededRevisionDigest,
      newRevisionDigest,
      invalidatedEvidence: structuredClone(existingRecord.record.invalidatedEvidence),
      rawBaselineIds: rawIds,
      targets: [],
    };
    intentAlreadyPersisted = true;
  } else {
    const scanned = await scanSupersededInvalidationIntent(store, task, claimId, supersededRevisionDigest, newRevisionDigest, evidenceStores);
    if (!scanned) return null;
    intent = scanned;
  }

  const derived = structuredClone(intent.invalidatedEvidence);
  const rawRemovedIds = new Set<string>(intent.rawBaselineIds);
  const combinedInvalidated = mergeInvalidatedReferences(existingInvalidated, derived);
  const nextTask = buildInvalidatedTaskState(task, combinedInvalidated, rawRemovedIds, newRevisionDigest, repairPatch, ledgers);

  return {
    nextTask,
    invalidatedEvidence: derived,
    rawRemovedIds,
    intent,
    recordAlreadyPersisted,
    async commit(): Promise<void> {
      await commitInvalidationIntent({
        store,
        task,
        claimId,
        intent,
        intentAlreadyPersisted,
        recordAlreadyPersisted,
        evidenceStores,
      });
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
  return plan && validateTaskState(plan.nextTask).ok ? plan : null;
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
