/**
 * Decision 3 (2026-11-30, revised 2026-12-01): derive stale evidence at patch settlement.
 *
 * Task evidence references are plain strings, so the superseded-revision binding is read where the
 * owners already store it: the baseline evidence store's `repositorySnapshotDigest`, and the review
 * evidence store's `headRevisionDigest` in each stored observation. Both are read-only; nothing is
 * written, and a reference neither store binds is retained.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { computeCanonicalSha256 } from '../../contracts/foundation/uc03.ts';
import type { SafeReferenceV02, TaskState } from '../../contracts/foundation/uc03.ts';
import type { BaselineEvidenceStore } from './baseline-evidence-store.ts';
import type { DurableReviewEvidenceStore } from './review-evidence-store.ts';

export interface EvidenceRevisionStoresV02 {
  /** Read-only; only `load` is used, never `persist`. */
  readonly baseline?: Pick<BaselineEvidenceStore, 'load'> | undefined;
  /** The review store itself; its own on-disk records are read, never written. */
  readonly review?: Pick<DurableReviewEvidenceStore, 'baseDir'> | undefined;
}

type TaskIdentity = Pick<TaskState, 'taskId' | 'workspaceId' | 'repositoryId'>;

async function baselineRevision(store: Pick<BaselineEvidenceStore, 'load'>, task: TaskIdentity, reference: string): Promise<string | undefined> {
  const outcome = await store.load({ taskId: task.taskId, workspaceId: task.workspaceId, repositoryId: task.repositoryId, evidenceId: reference });
  return outcome.outcome === 'found' ? outcome.content.repositorySnapshotDigest : undefined;
}

function parseJsonUnknown(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The observation record whose `reviewId` is this reference, as stored by the review owner. */
async function reviewRevision(store: Pick<DurableReviewEvidenceStore, 'baseDir'>, task: TaskIdentity, reference: string): Promise<string | undefined> {
  const recordsDir = join(store.baseDir, 'records');
  const entries = await readdir(recordsDir).catch(() => [] as string[]);
  for (const entry of entries) {
    if (!entry.endsWith('.json')) continue;
    const text = await readFile(join(recordsDir, entry), 'utf8').catch(() => null);
    if (text === null) continue;
    const record = parseJsonUnknown(text);
    if (!isPlainRecord(record)) continue;
    const observation = record.observation;
    if (!isPlainRecord(observation)) continue;
    const binding = observation.binding;
    if (!isPlainRecord(binding)) continue;
    if (observation.reviewId !== reference || binding.taskId !== task.taskId || binding.workspaceId !== task.workspaceId || binding.repositoryId !== task.repositoryId) continue;
    return typeof binding.headRevisionDigest === 'string' ? binding.headRevisionDigest : undefined;
  }
  return undefined;
}

/**
 * The stored references bound to `supersededRevision`. Anything else — unbound, bound to another
 * revision, or unreadable — is retained.
 */
export async function derivedInvalidatedEvidence(
  stores: EvidenceRevisionStoresV02 | undefined,
  task: TaskState,
  supersededRevision: string,
  resultRevision: string,
): Promise<readonly SafeReferenceV02[]> {
  if (!stores || supersededRevision === resultRevision) return [];
  const { baseline, review } = stores;
  if (!baseline && !review) return [];
  const removed: SafeReferenceV02[] = [];
  for (const reference of task.evidenceRefs) {
    const bound = (baseline ? await baselineRevision(baseline, task, reference) : undefined) ?? (review ? await reviewRevision(review, task, reference) : undefined);
    if (bound === supersededRevision) removed.push({ reference, digest: computeCanonicalSha256(reference) });
  }
  return removed;
}
