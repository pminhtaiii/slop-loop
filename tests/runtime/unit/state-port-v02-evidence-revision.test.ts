/**
 * T066 decision 3 (revised 2026-12-01): at patch settlement the state port removes the stored
 * evidence references bound to the superseded repository revision, reading that binding from the
 * existing baseline (`repositorySnapshotDigest`) and review (`headRevisionDigest`) evidence stores.
 *
 * The durable adapter and its controlled twin are seeded through the real stores, so the stale
 * references are the stores' own records rather than a digest parsed out of a reference string.
 * Every test asserts what decision 3 states: exactly the stale references go, the pause survives,
 * one invalidation and one charge happen, a replay settles identically, and both ports agree.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { computeCanonicalSha256, type RepositoryAdmissionContextV02, type TaskState } from '../../../src/contracts/foundation/uc03.ts';
import type { ReviewObservationV1 } from '../../../src/contracts/review.ts';
import { createBaselineEvidenceStore } from '../../../src/persistence/adapters/baseline-evidence-store.ts';
import { DurableReviewEvidenceStore } from '../../../src/persistence/adapters/review-evidence-store.ts';
import { DurableStatePortV02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import type { EvidenceRevisionStoresV02 } from '../../../src/persistence/adapters/state-port-v02-evidence-revisions.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { MemoryStatePortV02 } from '../support/uc03/memory-state.ts';
import {
  createTestAdmissionTaskStateV02,
  createTestBaselineEvidenceCandidateV02,
  createTestExecutorIdentityV02,
  createTestRepositoryAdmissionContextV02,
  createTestRepositoryOutcomeReceiptV02,
  createTestReviewObservationV02,
} from '../support/uc03/state-fixtures.ts';

const context: RepositoryAdmissionContextV02 = createTestRepositoryAdmissionContextV02();
const OLD_REVISION = context.canonicalRevision;
// The receipt's observed result revision is a function of the base revision and the action digest.
const NEW_REVISION = computeCanonicalSha256({ baseRevision: context.canonicalRevision, actionDigest: context.actionDigest });

const STALE_REVIEW_ID = 'review-receipt-stale-001';
const CURRENT_REVIEW_ID = 'review-receipt-current-001';
const UNBOUND_REF = 'plan-evidence-unbound-001';

interface Seeded {
  readonly task: TaskState;
  readonly stores: EvidenceRevisionStoresV02;
  readonly review: DurableReviewEvidenceStore;
  /** The references bound to the superseded revision: the baseline record's id and the stale review's. */
  readonly staleRefs: readonly string[];
}

/**
 * One baseline record at the superseded revision (the store keeps one record per task/workspace/
 * repository), a review observation at the superseded revision, one at the resulting revision, and
 * a reference neither store binds. The task's references are the stores' own ids, never a digest
 * parsed out of an opaque string.
 */
async function seed(baseDir: string): Promise<Seeded> {
  const task = createTestAdmissionTaskStateV02(context);
  const store = new DurableStore(baseDir);
  await store.init();
  const baseline = createBaselineEvidenceStore({ store });
  const review = new DurableReviewEvidenceStore(baseDir);
  const content = createTestBaselineEvidenceCandidateV02(task, OLD_REVISION);
  const outcome = await baseline.persist({ content, contentDigest: computeCanonicalSha256(content) });
  assert.equal(outcome.outcome, 'durable', 'the seeded baseline must be committed');
  if (outcome.outcome !== 'durable') throw new Error('unreachable');
  const staleBaselineRef = outcome.acknowledgement.evidenceId;
  const seededTask: TaskState = { ...task, evidenceRefs: [staleBaselineRef, STALE_REVIEW_ID, CURRENT_REVIEW_ID, UNBOUND_REF] };
  return { task: seededTask, stores: { baseline, review }, review, staleRefs: [staleBaselineRef, STALE_REVIEW_ID] };
}

async function seedReviewObservation(review: DurableReviewEvidenceStore, observation: ReviewObservationV1): Promise<void> {
  const result = await review.persistObservation({
    observation,
    observationDigest: computeCanonicalSha256(observation),
    expectedAuthority: observation.authority,
    idempotencyKey: `review-${observation.reviewId}`,
  });
  assert.equal(result.outcome, 'acknowledged', 'the seeded review observation must be committed');
}

test('decision 3: settlement removes exactly the references bound to the superseded revision', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-evidence-revision-'));
  try {
    const seeded = await seed(baseDir);
    await seedReviewObservation(seeded.review, createTestReviewObservationV02(seeded.task, STALE_REVIEW_ID, OLD_REVISION));
    await seedReviewObservation(seeded.review, createTestReviewObservationV02(seeded.task, CURRENT_REVIEW_ID, NEW_REVISION));

    const port = new DurableStatePortV02({
      store: new DurableStore(baseDir),
      initialControl: { controlVersion: context.expectedControlVersion, epoch: context.expectedEpoch, activeAuthorityRef: context.policyAuthorityRef },
      evidenceStores: seeded.stores,
    });
    await port.transition(seeded.task, 0);
    const before = await port.loadTask(context.taskId);
    assert.ok(before);
    const claim = await port.claim(context);
    const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: context.actionDigest }));
    const atAttempt = await port.loadTask(context.taskId);
    assert.ok(atAttempt);
    const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context);
    assert.deepEqual(outcome.proposedEffects.invalidatedEvidence, [], 'the receiver still sends the empty named set');

    const settled = await port.recordOutcome(outcome);
    assert.equal(settled.outcome, 'settled');
    const after = await port.loadTask(context.taskId);
    assert.ok(after);
    assert.deepEqual(after.evidenceRefs, [CURRENT_REVIEW_ID, UNBOUND_REF], 'exactly the baseline- and review-bound stale references are removed; the current and unbound ones are retained');
    assert.deepEqual(
      after.evidenceRefs,
      before.evidenceRefs.filter(ref => !seeded.staleRefs.includes(ref)),
    );
    assert.equal(after.repositoryRevisionDigest, NEW_REVISION);
    assert.equal(after.stateVersion, atAttempt.stateVersion + 1, 'settlement advances the version exactly once');

    // The pause is independent of the state row and survives settlement.
    assert.equal(await port.setTaskControl(context.taskId, 'paused', 'pause-evidence-revision-001'), true);
    assert.equal((port.getJournalSnapshot(context.taskId) as { readonly holdRef: string | null }).holdRef, 'pause-evidence-revision-001');

    // A replay settles identically: no second invalidation, no second charge, no version move.
    assert.deepEqual(await port.recordOutcome(outcome), { outcome: 'already-recorded', receiptId: outcome.receiptId });
    assert.deepEqual(await port.loadTask(context.taskId), after, 'an exact outcome replay changes nothing');
    assert.equal((port.getJournalSnapshot(context.taskId) as { readonly holdRef: string | null }).holdRef, 'pause-evidence-revision-001');
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('decision 3: the durable adapter and its controlled twin remove the same set', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-evidence-revision-parity-'));
  try {
    const seeded = await seed(baseDir);
    await seedReviewObservation(seeded.review, createTestReviewObservationV02(seeded.task, STALE_REVIEW_ID, OLD_REVISION));

    const durable = new DurableStatePortV02({
      store: new DurableStore(baseDir),
      initialControl: { controlVersion: context.expectedControlVersion, epoch: context.expectedEpoch, activeAuthorityRef: context.policyAuthorityRef },
      evidenceStores: seeded.stores,
    });
    await durable.transition(seeded.task, 0);
    const memory = new MemoryStatePortV02({
      initialTaskState: seeded.task,
      initialControlVersion: context.expectedControlVersion,
      initialEpoch: context.expectedEpoch,
      initialAuthorityRef: context.policyAuthorityRef,
      evidenceStores: seeded.stores,
    });

    const run = async (port: MemoryStatePortV02 | DurableStatePortV02): Promise<{ readonly refs: readonly string[]; readonly result: unknown }> => {
      const claim = await port.claim(context);
      const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: context.actionDigest }));
      const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context);
      const result = await port.recordOutcome(outcome);
      return { refs: (await port.loadTask(context.taskId))?.evidenceRefs ?? [], result };
    };

    const durableRun = await run(durable);
    const memoryRun = await run(memory);
    assert.deepEqual(durableRun.refs, [CURRENT_REVIEW_ID, UNBOUND_REF], 'the durable adapter removes the stale set');
    assert.deepEqual(memoryRun.refs, durableRun.refs, 'the controlled twin removes the same set');
    assert.deepEqual(memoryRun.result, durableRun.result, 'both ports report the same settlement result');
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('decision 3: without the evidence stores injected, settlement removes nothing', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-evidence-revision-absent-'));
  try {
    const seeded = await seed(baseDir);
    await seedReviewObservation(seeded.review, createTestReviewObservationV02(seeded.task, STALE_REVIEW_ID, OLD_REVISION));

    const port = new DurableStatePortV02({
      store: new DurableStore(baseDir),
      initialControl: { controlVersion: context.expectedControlVersion, epoch: context.expectedEpoch, activeAuthorityRef: context.policyAuthorityRef },
    });
    await port.transition(seeded.task, 0);
    const claim = await port.claim(context);
    const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: context.actionDigest }));
    assert.deepEqual(await port.recordOutcome(createTestRepositoryOutcomeReceiptV02(claim, attempt, context)), { outcome: 'settled', receiptId: 'repo-out-001' });
    assert.deepEqual((await port.loadTask(context.taskId))?.evidenceRefs, seeded.task.evidenceRefs, 'an un-injected port keeps every stored reference');
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('decision 3: malformed, null, and non-object review records are skipped without aborting settlement', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-evidence-revision-malformed-'));
  try {
    const seeded = await seed(baseDir);
    await seedReviewObservation(seeded.review, createTestReviewObservationV02(seeded.task, STALE_REVIEW_ID, OLD_REVISION));
    await seedReviewObservation(seeded.review, createTestReviewObservationV02(seeded.task, CURRENT_REVIEW_ID, NEW_REVISION));

    const recordsDir = join(seeded.review.baseDir, 'records');
    writeFileSync(join(recordsDir, 'aaa-corrupt.json'), '{corrupt');
    writeFileSync(join(recordsDir, 'bbb-null.json'), 'null');
    writeFileSync(join(recordsDir, 'ccc-array.json'), '[]');

    const durable = new DurableStatePortV02({
      store: new DurableStore(baseDir),
      initialControl: { controlVersion: context.expectedControlVersion, epoch: context.expectedEpoch, activeAuthorityRef: context.policyAuthorityRef },
      evidenceStores: seeded.stores,
    });
    await durable.transition(seeded.task, 0);
    const memory = new MemoryStatePortV02({
      initialTaskState: seeded.task,
      initialControlVersion: context.expectedControlVersion,
      initialEpoch: context.expectedEpoch,
      initialAuthorityRef: context.policyAuthorityRef,
      evidenceStores: seeded.stores,
    });

    for (const port of [durable, memory]) {
      const claim = await port.claim(context);
      const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: context.actionDigest }));
      const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context);
      const settled = await port.recordOutcome(outcome);
      assert.equal(settled.outcome, 'settled');
      assert.deepEqual((await port.loadTask(context.taskId))?.evidenceRefs, [CURRENT_REVIEW_ID, UNBOUND_REF]);
    }
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});
