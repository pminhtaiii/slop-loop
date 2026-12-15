import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectReview, recheckReview, type ReviewHost } from '../../../src/runtime/studio-review.ts';

const input = { taskId: 'task-1', version: 'v2' };

test('an absent review host offers a safe next step without a verdict', async () => {
  const view = await inspectReview(undefined, input);
  assert.equal(view.failed, true);
  assert.match(view.summary, /unavailable/i);
  assert.deepEqual(view.actions, []);
  assert.ok(view.details.length);
});

const accepted = {
  ...input,
  verified: true,
  authorizedRefs: ['evidence-7'],
  review: { ...input, status: 'accepted', evidenceRefs: ['evidence-7'], findings: [] },
} as const;

test('acceptance requires a current verified task and a matching observation', async () => {
  const host: ReviewHost = { current: async () => accepted };
  assert.deepEqual(await inspectReview(host, input), {
    summary: 'Review accepted',
    version: 'v2',
    details: ['Evidence: evidence-7'],
    actions: [],
  });
  for (const snapshot of [
    { ...accepted, verified: false },
    { ...accepted, version: 'v3' },
    { ...accepted, taskId: 'other' },
    { ...accepted, review: { ...accepted.review, version: 'v1' } },
    { ...accepted, review: { ...accepted.review, taskId: 'other' } },
  ]) {
    const view = await inspectReview({ current: async () => snapshot }, input);
    assert.equal(view.failed, true);
    assert.doesNotMatch(JSON.stringify(view), /accepted|evidence-7/);
  }
});

test('changes requested show only severity, line and permitted public evidence aliases', async () => {
  const finding = { severity: 'error', line: 19, evidenceRef: 'evidence-7', message: 'SECRET', file: '/private' } as const;
  const review = { ...accepted.review, status: 'findings', findings: [finding] } as const;
  const host: ReviewHost = { current: async () => ({ ...accepted, review }) };
  assert.deepEqual(await inspectReview(host, input), {
    summary: 'Changes requested',
    version: 'v2',
    actions: [],
    details: ['error at line 19 (evidence-7)', 'Evidence: evidence-7'],
  });
  for (const snapshot of [
    { ...accepted, authorizedRefs: [] },
    { ...accepted, review: { ...accepted.review, evidenceRefs: [] } },
    { ...accepted, review: { ...accepted.review, findings: [finding] } },
    { ...accepted, review: { ...review, findings: [{ ...finding, evidenceRef: 'evidence-8' }] } },
    { ...accepted, authorizedRefs: ['/private'], review: { ...accepted.review, evidenceRefs: ['/private'] } },
  ]) {
    const view = await inspectReview({ current: async () => snapshot }, input);
    assert.equal(view.failed, true);
    assert.doesNotMatch(JSON.stringify(view), /accepted|private|evidence-8|SECRET/);
  }
});

test('failed reviews and owner exceptions stay visible without diagnostics', async () => {
  const failed = { ...accepted, review: { ...accepted.review, status: 'failed', evidenceRefs: [] } } as const;
  for (const current of [
    async () => failed,
    async () => {
      throw new Error('SECRET');
    },
  ]) {
    const view = await inspectReview({ current }, input);
    assert.equal(view.failed, true);
    assert.match(view.summary, /failed/i);
    assert.doesNotMatch(JSON.stringify(view), /SECRET|accepted/);
  }
});

test('result reads recheck owner permissions and supersession without dispatch', async () => {
  let state: Awaited<ReturnType<ReviewHost['current']>> = accepted;
  const host: ReviewHost = { current: async () => state };
  const view = await inspectReview(host, input);
  assert.equal(view.summary, 'Review accepted');
  state = { ...accepted, authorizedRefs: [] };
  assert.match((await recheckReview(host, input)).summary, /evidence unavailable/i);
  state = { ...accepted, version: 'v3' };
  assert.equal((await recheckReview(host, input)).failed, true);
});

test('the unconfigured CLI can refuse without input and invalid selections never reach the owner', async () => {
  assert.equal((await inspectReview()).summary, 'Review unavailable');
  let reads = 0;
  const host: ReviewHost = {
    current: async () => {
      reads++;
      return accepted;
    },
  };
  for (const version of ['', '/private', '<script>']) {
    assert.equal((await inspectReview(host, { ...input, version })).failed, true);
  }
  assert.equal(reads, 0);
});
