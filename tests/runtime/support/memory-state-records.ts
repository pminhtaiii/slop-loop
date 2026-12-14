/** Test-only seeds and observations over the same record storage used by shared state transitions. */
import { join } from 'node:path';
import { MemoryStateRecordStorage } from '../../../src/persistence/adapters/state-port-v02-memory.ts';
import { StatePortStore } from '../../../src/persistence/adapters/state-port-v02-storage.ts';
import type { StateRecordKey } from '../../../src/persistence/adapters/state-port-v02-store.ts';
import { baselineIdentityKey, baselineSafeReference, reviewCandidateKey, reviewSafeReference } from '../../../src/persistence/adapters/state-port-v02-evidence-revisions.ts';
import { computeCanonicalSha256, type SafeReferenceV02 } from '../../../src/contracts/foundation/uc03.ts';
import type { BaselineEvidenceCandidate } from '../../../src/uc03/investigation-types.ts';
import type { MemoryReviewObservationInputV02 } from './uc03/memory-state.ts';

export type MemoryStateRecordKey = StateRecordKey | { readonly kind: 'state'; readonly name: string };

export class MemoryStateRecords {
  readonly storage = new MemoryStateRecordStorage();
  readonly store: StatePortStore;

  constructor(taskId?: string) {
    this.store = new StatePortStore(this.storage, taskId);
  }
  readonly evidenceStores = { baselineBaseDir: 'memory-evidence', reviewBaseDir: 'memory-evidence' };

  private path(taskId: string, record: MemoryStateRecordKey): string {
    return record.kind === 'state' ? this.storage.statePath(taskId, record.name) : this.storage.recordPath(taskId, record);
  }

  seed(taskId: string, records: readonly { readonly record: MemoryStateRecordKey; readonly value: unknown }[]): void {
    for (const { record, value } of records) this.storage.writeJsonSync(this.path(taskId, record), value);
  }

  read<T>(taskId: string, record: MemoryStateRecordKey): T | null {
    return this.store.readJsonSync<T>(this.path(taskId, record));
  }

  seedBaselineEvidence(content: BaselineEvidenceCandidate): SafeReferenceV02 {
    const key = baselineIdentityKey(content.taskId, content.workspaceId, content.repositoryId);
    const evidenceId = `uc04-baseline://${key}`;
    const contentDigest = computeCanonicalSha256(content);
    const ref = baselineSafeReference(evidenceId, contentDigest);
    if (!ref) throw new Error('Invalid baseline evidence reference');
    this.storage.writeJsonSync(join(this.evidenceStores.baselineBaseDir, 'baseline-evidence', key, 'record.json'), { evidenceId, contentDigest, content });
    return ref;
  }

  seedReviewObservation(input: MemoryReviewObservationInputV02): SafeReferenceV02 {
    const observationDigest = input.observationDigest ?? computeCanonicalSha256(input.observation);
    const ref = reviewSafeReference(observationDigest);
    if (!ref) throw new Error('Invalid review observation reference');
    const root = join(this.evidenceStores.reviewBaseDir, 'review-evidence');
    const binding = input.observation.binding;
    const key = reviewCandidateKey(binding.taskId, binding.workspaceId, binding.repositoryId, binding.headRevisionDigest, binding.diffDigest);
    this.storage.writeJsonSync(join(root, 'records', `${observationDigest.slice('sha256:'.length)}.json`), { observation: input.observation, ack: { observationDigest } });
    this.storage.writeJsonSync(join(root, 'discovery', `${key}.json`), { ...binding, observationDigest });
    this.storage.writeTextSync(join(root, 'idempotency-keys', `${computeCanonicalSha256(input.idempotencyKey).slice('sha256:'.length)}.json`), observationDigest);
    return ref;
  }

  hasBaselineEvidence(taskId: string, workspaceId: string, repositoryId: string): boolean {
    return this.storage.readTextSync(join(this.evidenceStores.baselineBaseDir, 'baseline-evidence', baselineIdentityKey(taskId, workspaceId, repositoryId), 'record.json')) !== null;
  }

  hasReviewObservation(digest: string): boolean {
    return this.storage.readTextSync(join(this.evidenceStores.reviewBaseDir, 'review-evidence', 'records', `${digest.slice('sha256:'.length)}.json`)) !== null;
  }

  recoverReviewObservation(taskId: string, workspaceId: string, repositoryId: string, revision: string, diff: string): string | null {
    const key = reviewCandidateKey(taskId, workspaceId, repositoryId, revision, diff);
    return this.store.readJsonSync<{ readonly observationDigest: string }>(join(this.evidenceStores.reviewBaseDir, 'review-evidence', 'discovery', `${key}.json`))?.observationDigest ?? null;
  }

  hasReviewIdempotencyKey(key: string): boolean {
    return this.storage.readTextSync(join(this.evidenceStores.reviewBaseDir, 'review-evidence', 'idempotency-keys', `${computeCanonicalSha256(key).slice('sha256:'.length)}.json`)) !== null;
  }
}
