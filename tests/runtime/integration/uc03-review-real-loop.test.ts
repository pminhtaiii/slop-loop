import assert from 'node:assert/strict';
import test from 'node:test';
import { judgeRuntimeReview, type RuntimeReviewEvidence } from './uc03-review-real-loop.ts';

test('C14 requires runtime drift refusal and two findings followed by zero-dispatch exhaustion', () => {
  const evidence: RuntimeReviewEvidence = {
    taskId: 'one-task',
    limit: 2,
    invalidation: {
      priorDigest: 'A',
      changedDigest: 'B',
      priorReviewId: 'review-A',
      outcome: 'IMPLEMENTED_UNVERIFIED',
      reason: 'Reviewer result does not match the admitted current diff and persisted reservation',
      reportOutcome: 'IMPLEMENTED_UNVERIFIED',
      node: 'Review',
      reportComplete: false,
    },
    rounds: [
      { taskId: 'one-task', diffDigest: 'A', reviewId: 'r1', decision: 'findings', consumed: 1, limit: 2, fetches: 1, claims: 1, node: 'Repair', nextAction: 'repair-review-findings' },
      { taskId: 'one-task', diffDigest: 'B', reviewId: 'r2', decision: 'findings', consumed: 2, limit: 2, fetches: 1, claims: 1, node: 'Repair', nextAction: 'repair-review-findings' },
      {
        taskId: 'one-task',
        diffDigest: 'B',
        decision: 'refused',
        consumed: 2,
        limit: 2,
        fetches: 0,
        claims: 0,
        node: 'Review',
        outcome: 'IMPLEMENTED_UNVERIFIED',
        reason: 'Owner did not issue a reviewer admission for the current diff',
      },
    ],
  };
  assert.equal(judgeRuntimeReview(evidence), true);
  for (const field of Object.keys(evidence)) {
    const incomplete = Object.fromEntries(Object.entries(evidence).filter(([key]) => key !== field));
    assert.equal(judgeRuntimeReview(incomplete as unknown as RuntimeReviewEvidence), false, field);
  }
  for (const field of Object.keys(evidence.invalidation)) {
    const invalidation = Object.fromEntries(Object.entries(evidence.invalidation).filter(([key]) => key !== field));
    assert.equal(judgeRuntimeReview({ ...evidence, invalidation } as unknown as RuntimeReviewEvidence), false, field);
  }
  for (const [field, value] of Object.entries({
    priorDigest: 'B',
    changedDigest: 'A',
    priorReviewId: '',
    outcome: 'COMPLETED',
    reason: 'unrelated',
    reportOutcome: 'COMPLETED',
    node: 'Deliver',
    reportComplete: true,
  })) {
    assert.equal(judgeRuntimeReview({ ...evidence, invalidation: { ...evidence.invalidation, [field]: value } }), false, field);
  }
  for (const [i, round] of evidence.rounds.entries()) {
    for (const field of Object.keys(round)) {
      const rounds = evidence.rounds.map((row, index) => (index === i ? Object.fromEntries(Object.entries(row).filter(([key]) => key !== field)) : row));
      assert.equal(judgeRuntimeReview({ ...evidence, rounds } as unknown as RuntimeReviewEvidence), false, `${i}/${field}`);
    }
    for (const [field, value] of Object.entries({
      taskId: 'other',
      diffDigest: '',
      reviewId: 'r1',
      decision: 'accepted',
      consumed: 0,
      limit: 3,
      fetches: 3,
      claims: 3,
      node: 'Deliver',
      outcome: 'COMPLETED',
      reason: 'unrelated',
    })) {
      if (i === 0 && field === 'reviewId') continue;
      const rounds = evidence.rounds.map((row, index) => (index === i ? { ...row, [field]: value } : row));
      assert.equal(judgeRuntimeReview({ ...evidence, rounds }), false, `${i}/${field}`);
    }
  }
});
