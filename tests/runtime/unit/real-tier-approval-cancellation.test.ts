import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRealTierInFlightTracker } from '../../../src/runtime/real-tier-approval-control.ts';

const empty = { epoch: 2, activeClaimId: null, claims: [], attempts: [] };

test('cancellation history retains confirmed work while replies describe only the current request', () => {
  const tracker = createRealTierInFlightTracker();
  let calls = 0;
  const register = (id: string) =>
    tracker.registerCancellable({
      taskId: 'task',
      claimId: id,
      operationId: id,
      releasesWorkspaceLease: true,
      cancel: () => {
        calls++;
        return 'cancelled';
      },
    });
  register('first');
  const first = tracker.requestCancellation('task', empty, false);
  assert.equal(first.outcome, 'ok');
  assert.deepEqual(
    first.value.map(r => r.operationId),
    ['first'],
  );
  register('second');
  const second = tracker.requestCancellation('task', { ...empty, epoch: 3 }, false);
  assert.deepEqual(
    second.value.map(r => r.operationId),
    ['second'],
  );
  assert.deepEqual(
    tracker.recordsFor('task').map(r => r.operationId),
    ['second', 'first'],
  );
  assert.equal(tracker.recordsFor('task').find(r => r.operationId === 'first')?.epoch, 2);
  const repeated = tracker.requestCancellation('task', { ...empty, epoch: 3 }, false);
  assert.equal(repeated.outcome, 'ok');
  assert.deepEqual(repeated.value, []);
  assert.equal(calls, 2);
  assert.deepEqual(
    tracker.recordsFor('task').map(r => r.operationId),
    ['second', 'first'],
  );
  assert.equal(tracker.recordsFor('other').length, 0);
});

test('unknown cancellation coverage retains confirmed history without presenting it as current success', () => {
  const tracker = createRealTierInFlightTracker();
  let calls = 0;
  tracker.registerCancellable({ taskId: 'task', claimId: 'first', operationId: 'first', cancel: () => 'cancelled' });
  tracker.requestCancellation('task', empty, false);
  tracker.registerCancellable({
    taskId: 'task',
    claimId: 'second',
    operationId: 'second',
    cancel: () => {
      calls++;
      throw new Error('untrusted abort text');
    },
  });
  const result = tracker.requestCancellation('task', { ...empty, activeClaimId: 'second', claims: [{ claimId: 'second', status: 'claimed', attemptId: null }] }, null);
  assert.equal(result.outcome, 'unavailable');
  assert.deepEqual(
    result.value.map(r => [r.operationId, r.state]),
    [['second', 'uncertain']],
  );
  assert.equal(calls, 1);
  assert.deepEqual(
    tracker.recordsFor('task').map(r => [r.operationId, r.state]),
    [
      ['second', 'uncertain'],
      ['first', 'cancelled'],
    ],
  );
  assert.equal(tracker.listOutstanding('task').length, 1);
  const retained = tracker.recordsFor('task');
  assert.equal(tracker.requestCancellation('task', null, null).outcome, 'unavailable');
  assert.deepEqual(tracker.recordsFor('task'), retained);
});

test('later journal observations preserve confirmed cancellation and truthful completion or uncertainty', () => {
  const tracker = createRealTierInFlightTracker();
  tracker.registerCancellable({ taskId: 'task', claimId: 'cancelled', attemptId: 'cancelled-attempt', cancel: () => 'cancelled' });
  tracker.requestCancellation('task', empty, false);
  const result = tracker.requestCancellation(
    'task',
    {
      ...empty,
      claims: [{ claimId: 'uncertain', status: 'uncertain', attemptId: 'uncertain-attempt' }],
      attempts: [
        { attemptId: 'finished-attempt', claimId: 'finished', status: 'settled', outcomeReceiptId: 'receipt' },
        { attemptId: 'uncertain-attempt', claimId: 'uncertain', status: 'uncertain', outcomeReceiptId: null },
      ],
    },
    false,
  );
  assert.equal(result.outcome, 'ok');
  assert.deepEqual(
    result.value.map(r => r.state),
    ['completed', 'uncertain'],
  );
  const records = tracker.recordsFor('task');
  assert.deepEqual(
    records.map(r => r.state),
    ['completed', 'uncertain', 'cancelled'],
  );
  assert.equal(records.filter(r => r.claimId === 'cancelled' && r.state === 'cancelled').length, 1);
  assert.equal(records.find(r => r.state === 'completed')?.cancellationRequested, false);
  assert.equal(tracker.listOutstanding('task').length, 0);
  const coverageOnly = tracker.requestCancellation(
    'task',
    {
      ...empty,
      activeClaimId: 'cancelled',
      claims: [{ claimId: 'cancelled', status: 'uncertain', attemptId: 'cancelled-attempt' }],
    },
    true,
  );
  assert.equal(coverageOnly.outcome, 'ok');
  assert.deepEqual(coverageOnly.value, []);
  assert.equal(tracker.recordsFor('task').filter(r => r.claimId === 'cancelled' && r.state === 'cancelled').length, 1);
});
