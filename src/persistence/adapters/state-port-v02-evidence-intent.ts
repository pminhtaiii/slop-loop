/**
 * Durable patch-invalidation intent planning, verification, and replay helpers for UC-03 v0.2.
 *
 * Persists the exact removal set and file targets under `v02/invalidation-intent-<claimId>.json`
 * before unlinking any evidence, validates stored intents against task/claim/target invariants,
 * and rejects forged, stale, cross-claim, or conflicting intents with zero deletions or writes.
 */
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { canonicalJsonStringify, type SafeReferenceV02, type TaskState } from '../../contracts/foundation/uc03.ts';
import type { ReviewObservationV1 } from '../../contracts/review.ts';
import { isSafeStorageId } from '../store.ts';
import { equal, safeRef } from './state-port-v02-admission.ts';
import type { StatePortStore } from './state-port-v02-storage.ts';
import { SHA256 } from './state-port-v02-types.ts';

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

export type InvalidationTargetDescriptorV02 =
  | { readonly kind: 'baseline'; readonly key: string; readonly evidenceRef: SafeReferenceV02; readonly rawBaselineId: string }
  | { readonly kind: 'review-record'; readonly file: string; readonly evidenceRef: SafeReferenceV02 }
  | { readonly kind: 'review-discovery'; readonly file: string; readonly evidenceRef?: SafeReferenceV02 | undefined }
  | { readonly kind: 'review-idempotency'; readonly file: string; readonly evidenceRef: SafeReferenceV02 };

export interface StoredInvalidationIntentV02 {
  readonly schemaVersion: 1;
  readonly claimId: string;
  readonly taskId: string;
  readonly workspaceId: string;
  readonly repositoryId: string;
  readonly supersededRevisionDigest: string;
  readonly newRevisionDigest: string;
  readonly invalidatedEvidence: readonly SafeReferenceV02[];
  readonly rawBaselineIds: readonly string[];
  readonly targets: readonly InvalidationTargetDescriptorV02[];
}

export type StoredSettlementInvalidationCheck = { readonly status: 'absent' } | { readonly status: 'valid'; readonly record: SettlementInvalidationV02 } | { readonly status: 'conflict' };

export type StoredInvalidationIntentCheck = { readonly status: 'absent' } | { readonly status: 'valid'; readonly intent: StoredInvalidationIntentV02 } | { readonly status: 'conflict' };

const BASELINE_ID_PREFIX = 'uc04-baseline://';
const SAFE_TARGET_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/u;

const INTENT_KEYS = ['schemaVersion', 'claimId', 'taskId', 'workspaceId', 'repositoryId', 'supersededRevisionDigest', 'newRevisionDigest', 'invalidatedEvidence', 'rawBaselineIds', 'targets'] as const;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseJsonOrNull(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

export function asBaselineCandidate(value: unknown): BaselineEvidenceRefCandidate | null {
  if (!isRecord(value)) return null;
  const { evidenceId, contentDigest, content } = value;
  if (typeof evidenceId !== 'string' || typeof contentDigest !== 'string' || !isRecord(content)) return null;
  const { taskId, workspaceId, repositoryId, repositorySnapshotDigest } = content;
  if (typeof taskId !== 'string' || typeof workspaceId !== 'string' || typeof repositoryId !== 'string' || typeof repositorySnapshotDigest !== 'string') return null;
  return { evidenceId, contentDigest, content: { taskId, workspaceId, repositoryId, repositorySnapshotDigest } };
}

export function asReviewBinding(value: unknown): Pick<ReviewObservationV1['binding'], 'taskId' | 'workspaceId' | 'repositoryId' | 'headRevisionDigest'> | null {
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

export function rawBaselineIdsFromInvalidated(invalidatedEvidence: readonly SafeReferenceV02[]): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const ref of invalidatedEvidence) {
    if (ref.reference.startsWith('uc04-baseline:')) {
      ids.add(`${BASELINE_ID_PREFIX}${ref.reference.slice('uc04-baseline:'.length)}`);
    }
  }
  return ids;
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

export function validateSafeRefArray(value: unknown, requireSorted: boolean): SafeReferenceV02[] | null {
  if (!Array.isArray(value)) return null;
  const validRefs: SafeReferenceV02[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!isRecord(item) || Object.keys(item).length !== 2 || typeof item['reference'] !== 'string' || typeof item['digest'] !== 'string') return null;
    const ref: SafeReferenceV02 = { reference: item['reference'], digest: item['digest'] };
    if (!safeRef(ref) || seen.has(ref.reference)) return null;
    if (requireSorted && validRefs.length > 0 && (validRefs[validRefs.length - 1] as SafeReferenceV02).reference.localeCompare(ref.reference) > 0) return null;
    seen.add(ref.reference);
    validRefs.push(ref);
  }
  return validRefs;
}

export function isSafeTargetFile(file: unknown): file is string {
  return typeof file === 'string' && SAFE_TARGET_FILE.test(file) && !file.includes('..');
}

export function resolveInvalidationTargetPath(
  target: InvalidationTargetDescriptorV02,
  task: Pick<TaskState, 'taskId' | 'workspaceId' | 'repositoryId'>,
  evidenceStores?: EvidenceRevisionStoresV02,
): string | null {
  if (target.kind === 'baseline') {
    if (!evidenceStores?.baselineBaseDir) return null;
    if (target.key !== baselineIdentityKey(task.taskId, task.workspaceId, task.repositoryId)) return null;
    return join(evidenceStores.baselineBaseDir, 'baseline-evidence', target.key, 'record.json');
  }
  if (!evidenceStores?.reviewBaseDir || !isSafeTargetFile(target.file)) return null;
  const subDir = target.kind === 'review-record' ? 'records' : target.kind === 'review-discovery' ? 'discovery' : 'idempotency-keys';
  return join(evidenceStores.reviewBaseDir, 'review-evidence', subDir, target.file);
}

function parseSingleSafeRef(value: unknown): SafeReferenceV02 | null {
  if (!isRecord(value) || Object.keys(value).length !== 2 || typeof value['reference'] !== 'string' || typeof value['digest'] !== 'string') return null;
  const ref: SafeReferenceV02 = { reference: value['reference'], digest: value['digest'] };
  return safeRef(ref) ? ref : null;
}

function validateTargetsArray(
  value: unknown,
  task: Pick<TaskState, 'taskId' | 'workspaceId' | 'repositoryId' | 'plan'>,
  evidenceStores?: EvidenceRevisionStoresV02,
): InvalidationTargetDescriptorV02[] | null {
  if (!Array.isArray(value)) return null;
  const targets: InvalidationTargetDescriptorV02[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!isRecord(item) || typeof item['kind'] !== 'string') return null;
    const keys = Object.keys(item);
    let target: InvalidationTargetDescriptorV02 | null = null;
    if (item['kind'] === 'baseline' && keys.length === 4 && typeof item['key'] === 'string' && typeof item['rawBaselineId'] === 'string') {
      const ref = parseSingleSafeRef(item['evidenceRef']);
      if (ref && item['rawBaselineId'] && item['rawBaselineId'] !== task.plan?.baselineRef && equal(baselineSafeReference(item['rawBaselineId'], ref.digest), ref)) {
        target = { kind: 'baseline', key: item['key'], evidenceRef: ref, rawBaselineId: item['rawBaselineId'] };
      }
    } else if ((item['kind'] === 'review-record' || item['kind'] === 'review-idempotency') && keys.length === 3 && typeof item['file'] === 'string') {
      const ref = parseSingleSafeRef(item['evidenceRef']);
      if (ref && equal(reviewSafeReference(ref.digest), ref)) {
        target = { kind: item['kind'], file: item['file'], evidenceRef: ref };
      }
    } else if (item['kind'] === 'review-discovery' && typeof item['file'] === 'string') {
      if (keys.length === 2 && keys.includes('file')) {
        target = { kind: 'review-discovery', file: item['file'] };
      } else if (keys.length === 3 && keys.includes('file') && keys.includes('evidenceRef')) {
        const ref = parseSingleSafeRef(item['evidenceRef']);
        if (ref && equal(reviewSafeReference(ref.digest), ref)) {
          target = { kind: 'review-discovery', file: item['file'], evidenceRef: ref };
        }
      }
    }
    if (!target) return null;
    const resolved = resolveInvalidationTargetPath(target, task, evidenceStores);
    if (!resolved) return null;
    const canonical = target.kind === 'baseline' ? `baseline:${target.key}` : `${target.kind}:${target.file}`;
    if (seen.has(canonical)) return null;
    seen.add(canonical);
    targets.push(target);
  }
  return targets;
}

function containsMatchingRef(list: readonly SafeReferenceV02[], expected: SafeReferenceV02 | null): boolean {
  return expected !== null && list.some(item => item.reference === expected.reference && item.digest === expected.digest);
}

export async function verifyInvalidationTargetOnDisk(
  store: StatePortStore,
  target: InvalidationTargetDescriptorV02,
  task: Pick<TaskState, 'taskId' | 'workspaceId' | 'repositoryId' | 'plan'>,
  intent: Pick<StoredInvalidationIntentV02, 'supersededRevisionDigest' | 'invalidatedEvidence' | 'rawBaselineIds'>,
  evidenceStores?: EvidenceRevisionStoresV02,
): Promise<boolean> {
  const filePath = resolveInvalidationTargetPath(target, task, evidenceStores);
  if (!filePath) return false;
  const text = await store.readText(filePath);
  if (text === null) return true;
  if (target.kind === 'baseline') {
    const candidate = asBaselineCandidate(parseJsonOrNull(text));
    if (!candidate || candidate.evidenceId !== target.rawBaselineId || !matchesSupersededBaselineRecord(candidate, task, intent.supersededRevisionDigest)) {
      return false;
    }
    const safe = baselineSafeReference(candidate.evidenceId, candidate.contentDigest);
    return equal(safe, target.evidenceRef) && containsMatchingRef(intent.invalidatedEvidence, safe) && intent.rawBaselineIds.includes(candidate.evidenceId);
  }
  if (target.kind === 'review-record') {
    const parsed = parseJsonOrNull(text);
    if (!isRecord(parsed) || !isRecord(parsed['observation']) || !isRecord(parsed['ack'])) return false;
    const binding = asReviewBinding(parsed['observation']['binding']);
    const obsDigest = typeof parsed['ack']['observationDigest'] === 'string' ? parsed['ack']['observationDigest'] : null;
    if (!binding || !obsDigest || !matchesSupersededReviewBinding(binding, task, intent.supersededRevisionDigest)) return false;
    const safe = reviewSafeReference(obsDigest);
    return equal(safe, target.evidenceRef) && containsMatchingRef(intent.invalidatedEvidence, safe);
  }
  if (target.kind === 'review-discovery') {
    const parsed = parseJsonOrNull(text);
    const binding = asReviewBinding(parsed);
    if (!binding || !matchesSupersededReviewBinding(binding, task, intent.supersededRevisionDigest)) return false;
    if (isRecord(parsed) && parsed['observationDigest'] !== undefined) {
      if (typeof parsed['observationDigest'] !== 'string') return false;
      const safe = reviewSafeReference(parsed['observationDigest']);
      return equal(safe, target.evidenceRef) && containsMatchingRef(intent.invalidatedEvidence, safe);
    }
    return target.evidenceRef === undefined;
  }
  const obsDigest = text.trim();
  const safe = SHA256.test(obsDigest) ? reviewSafeReference(obsDigest) : null;
  return equal(safe, target.evidenceRef) && containsMatchingRef(intent.invalidatedEvidence, safe);
}

export async function readMatchingInvalidationIntent(
  store: StatePortStore,
  task: Pick<TaskState, 'taskId' | 'workspaceId' | 'repositoryId' | 'plan'>,
  claimId: string,
  supersededRevisionDigest: string,
  newRevisionDigest: string,
  evidenceStores?: EvidenceRevisionStoresV02,
  options?: { readonly verifyTargetsOnDisk?: boolean | undefined },
): Promise<StoredInvalidationIntentCheck> {
  if (!isSafeStorageId(claimId)) return { status: 'conflict' };
  const text = await store.readText(store.statePath(task.taskId, `invalidation-intent-${claimId}.json`));
  if (text === null) return { status: 'absent' };
  const raw = parseJsonOrNull(text);
  if (!isRecord(raw)) return { status: 'conflict' };
  const keys = Object.keys(raw);
  if (keys.length !== INTENT_KEYS.length || !INTENT_KEYS.every(key => keys.includes(key))) return { status: 'conflict' };
  if (
    raw['schemaVersion'] !== 1 ||
    raw['claimId'] !== claimId ||
    raw['taskId'] !== task.taskId ||
    raw['workspaceId'] !== task.workspaceId ||
    raw['repositoryId'] !== task.repositoryId ||
    raw['supersededRevisionDigest'] !== supersededRevisionDigest ||
    raw['newRevisionDigest'] !== newRevisionDigest
  ) {
    return { status: 'conflict' };
  }
  const invalidatedEvidence = validateSafeRefArray(raw['invalidatedEvidence'], true);
  if (!invalidatedEvidence) return { status: 'conflict' };
  if (!Array.isArray(raw['rawBaselineIds'])) return { status: 'conflict' };
  const rawBaselineIds: string[] = [];
  const seenBaseline = new Set<string>();
  for (const item of raw['rawBaselineIds']) {
    if (typeof item !== 'string' || !item || item === task.plan?.baselineRef || seenBaseline.has(item)) return { status: 'conflict' };
    seenBaseline.add(item);
    rawBaselineIds.push(item);
  }
  const expectedBaselineIds = rawBaselineIdsFromInvalidated(invalidatedEvidence);
  for (const expectedId of expectedBaselineIds) {
    if (!seenBaseline.has(expectedId)) return { status: 'conflict' };
  }
  for (const rawId of rawBaselineIds) {
    if (!expectedBaselineIds.has(rawId) && !invalidatedEvidence.some(ref => ref.reference === rawId)) return { status: 'conflict' };
  }
  const targets = validateTargetsArray(raw['targets'], task, evidenceStores);
  if (!targets) return { status: 'conflict' };
  const targetRefs = new Map<string, SafeReferenceV02>();
  const targetBaselineIds = new Set<string>();
  for (const target of targets) {
    if (target.evidenceRef) {
      const existing = targetRefs.get(target.evidenceRef.reference);
      if (existing && !equal(existing, target.evidenceRef)) return { status: 'conflict' };
      targetRefs.set(target.evidenceRef.reference, target.evidenceRef);
    }
    if (target.kind === 'baseline') targetBaselineIds.add(target.rawBaselineId);
  }
  const expectedInvalidated = [...targetRefs.values()].sort((a, b) => a.reference.localeCompare(b.reference));
  const expectedRawIds = [...targetBaselineIds].sort((a, b) => a.localeCompare(b));
  if (
    !equal(invalidatedEvidence, expectedInvalidated) ||
    !equal(
      [...rawBaselineIds].sort((a, b) => a.localeCompare(b)),
      expectedRawIds,
    )
  ) {
    return { status: 'conflict' };
  }
  if (supersededRevisionDigest === newRevisionDigest && (invalidatedEvidence.length > 0 || rawBaselineIds.length > 0 || targets.length > 0)) {
    return { status: 'conflict' };
  }
  const intent: StoredInvalidationIntentV02 = {
    schemaVersion: 1,
    claimId,
    taskId: task.taskId,
    workspaceId: task.workspaceId,
    repositoryId: task.repositoryId,
    supersededRevisionDigest,
    newRevisionDigest,
    invalidatedEvidence,
    rawBaselineIds,
    targets,
  };
  if (options?.verifyTargetsOnDisk !== false) {
    for (const target of targets) {
      if (!(await verifyInvalidationTargetOnDisk(store, target, task, intent, evidenceStores))) {
        return { status: 'conflict' };
      }
    }
  }
  return { status: 'valid', intent };
}
