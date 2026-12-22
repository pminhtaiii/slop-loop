import assert from 'node:assert/strict';
import fs, { mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { ApprovalRequestRecord, DecisionEvent } from '../../../src/contracts/approvals/contracts.ts';
import { DurableApprovalStore } from '../../../src/persistence/adapters/approval-store-adapter.ts';
import { DEFAULT_POLICY_PROFILE } from '../../../src/persistence/adapters/approval-types.ts';
import { DurableStatePortV02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { createTestAdmissionTaskStateV02, createTestRepositoryAdmissionContextV02 } from '../support/uc03/state-fixtures.ts';

const context = createTestRepositoryAdmissionContextV02();
const { policyId, policyVersion, configId, configVersion } = context.policyAuthorityRef;
const policy = { policyId, policyVersion, configId, configVersion };
const profile = { ...DEFAULT_POLICY_PROFILE, policyIdentity: policy };
const operator = { actorId: 'operator-serialization', channelRef: 'host-serialization', provenance: 'real' as const };

async function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'approval-serialization-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new DurableStore(join(root, 'state'));
  await store.init();
  const open = () => ({
    port: new DurableStatePortV02({
      store: new DurableStore(store.baseDir),
      taskId: context.taskId,
      initialControl: { controlVersion: 1, epoch: 1, activeAuthorityRef: context.policyAuthorityRef },
    }),
    approvals: new DurableApprovalStore({ storageDir: join(root, 'approvals'), durableStore: new DurableStore(store.baseDir), profile, provenance: 'real' }),
  });
  const { port, approvals } = open();
  const task = createTestAdmissionTaskStateV02(context);
  await port.transition(task, 0);
  assert.equal(approvals.loadTaskControl(context.taskId).safe.outcome, 'ok');
  const request: ApprovalRequestRecord = {
    schemaVersion: 'uc05-approval/0.1-draft',
    decisionId: 'decision-serialization',
    taskId: context.taskId,
    repositoryId: context.repositoryId,
    workspaceId: context.workspaceId,
    createdRunId: context.runId,
    continuationRef: 'continuation-serialization',
    requestVersion: 1,
    ...policy,
    actionRef: context.action.actionId,
    actionDigest: context.actionDigest,
    presentationDigest: context.actionDigest,
    createdAt: '2026-12-13T00:00:00.000Z',
    submissionKey: 'serialization',
    binding: {
      decisionId: 'decision-serialization',
      actionKind: 'action',
      normalizedActionDigest: context.actionDigest,
      taskId: context.taskId,
      workspaceId: context.workspaceId,
      repositoryRevisionDigest: context.canonicalRevision,
      policyId,
      policyVersion,
      status: 'pending',
    },
  };
  const event: DecisionEvent = {
    schemaVersion: 'uc05-approval/0.1-draft',
    eventId: 'event-serialization',
    taskId: context.taskId,
    runId: context.runId,
    decisionId: request.decisionId,
    directionId: null,
    claimId: null,
    type: 'approval-request-created',
    outcome: 'pending',
    policyRef: policy,
    safeReasonCode: 'approval-requested',
    timestamp: request.createdAt,
  };
  return { store, port, approvals, open, task, request, event };
}

type Scenario = Awaited<ReturnType<typeof setup>>;

function resolution(scenario: Scenario, decision: 'approved' | 'rejected' = 'approved') {
  return {
    expectedControlVersion: 2,
    expectedRequestVersion: 1,
    trustedOperator: operator,
    trustedResponse: {
      schemaVersion: 'uc05-approval/0.1-draft',
      decisionId: scenario.request.decisionId,
      responseKey: `response-${decision}`,
      expectedRequestVersion: 1,
      operatorChannelRef: operator.channelRef,
      decision,
      safeReasonCode: decision === 'approved' ? 'developer-approved' : 'developer-rejected',
      decidedAt: '2026-12-13T00:00:01.000Z',
      eventId: `resolution-${decision}`,
    },
    event: {
      ...scenario.event,
      eventId: `resolution-${decision}`,
      type: 'human-resolution-recorded',
      outcome: decision === 'approved' ? 'ok' : 'paused',
      safeReasonCode: decision === 'approved' ? 'developer-approved' : 'developer-rejected',
    },
  };
}

test('approval updates finish under the task lock and survive file reopen with task accounting intact', { timeout: 10_000 }, async t => {
  const s = await setup(t);
  assert.equal(s.approvals.createPendingAndPause({ request: s.request, event: s.event, expectedControlVersion: 1 }).safe.outcome, 'pending');
  const paused = s.port.readControlHead(context.taskId);
  assert.ok(paused);
  assert.equal(paused.mode, 'paused');
  assert.equal(paused.controlVersion, 2);
  assert.equal(paused.epoch, 2);
  assert.ok(paused.holdRef);

  await s.port.checkpoint(s.task);
  assert.equal(s.approvals.resolvePending(resolution(s)).safe.outcome, 'ok');
  const reopened = s.open();
  const head = reopened.port.readControlHead(context.taskId);
  assert.ok(head);
  assert.equal(head.mode, 'runnable');
  assert.equal(head.controlVersion, 3);
  assert.equal(head.epoch, 3);
  assert.equal(head.holdRef, null);
  assert.equal(head.holdEventDigest, null);
  assert.deepEqual(head.activeAuthorityRef, context.policyAuthorityRef);
  assert.deepEqual(await reopened.port.loadTask(context.taskId), s.task);
  assert.deepEqual(await reopened.port.recover(context.taskId), s.task);
  assert.equal(reopened.approvals.loadTaskControl(context.taskId).value?.mode, 'runnable');
  assert.deepEqual(reopened.approvals.readHistory(context.taskId).value?.resolutions, [resolution(s).trustedResponse]);
});

for (const winner of ['approved', 'rejected'] as const) {
  test(`a competing stale decision cannot overwrite the accepted ${winner} decision or a later hold`, { timeout: 10_000 }, async t => {
    const s = await setup(t);
    assert.equal(s.approvals.createPendingAndPause({ request: s.request, event: s.event }).safe.outcome, 'pending');
    const competitor = s.open();
    const accepted = resolution(s, winner);
    const stale = resolution(s, winner === 'approved' ? 'rejected' : 'approved');
    const [first, second] = await Promise.all([
      Promise.resolve().then(() => s.approvals.resolvePending(accepted)),
      Promise.resolve().then(() => competitor.approvals.resolvePending(stale)),
      s.port.checkpoint(s.task),
    ]);
    assert.equal(first.safe.outcome, 'ok');
    assert.equal(first.value?.decision, winner);
    assert.equal(second.safe.outcome, 'conflict');
    const reopened = s.open();
    const head = reopened.port.readControlHead(context.taskId);
    assert.ok(head);
    assert.equal(head.mode, winner === 'approved' ? 'runnable' : 'rejected');
    assert.equal(head.controlVersion, 3);
    assert.equal(head.epoch, 3);
    assert.deepEqual(reopened.approvals.readHistory(context.taskId).value?.resolutions, [accepted.trustedResponse]);
    assert.deepEqual(await reopened.port.loadTask(context.taskId), s.task);
    assert.deepEqual(await reopened.port.recover(context.taskId), s.task);

    if (winner === 'approved') {
      const decisionId = 'decision-later';
      const request = { ...s.request, decisionId, submissionKey: 'later', binding: { ...s.request.binding, decisionId } };
      const event = { ...s.event, decisionId, eventId: 'event-later' };
      assert.equal(reopened.approvals.createPendingAndPause({ request, event, expectedControlVersion: 3 }).safe.outcome, 'pending');
    }
    const beforeRetry = reopened.port.readControlHead(context.taskId);
    const control = reopened.approvals.loadTaskControl(context.taskId);
    const history = reopened.approvals.readHistory(context.taskId);
    const events = reopened.approvals.readEvents(context.taskId);
    assert.equal(competitor.approvals.resolvePending(stale).safe.outcome, 'conflict');
    assert.equal(s.approvals.resolvePending(accepted).safe.eventRef, accepted.trustedResponse.eventId);
    assert.deepEqual(reopened.port.readControlHead(context.taskId), beforeRetry);
    assert.deepEqual(reopened.approvals.loadTaskControl(context.taskId), control);
    assert.deepEqual(reopened.approvals.readHistory(context.taskId), history);
    assert.deepEqual(reopened.approvals.readEvents(context.taskId), events);
  });
}

test('an already-held task lock refuses approval and bounds task operations without losing the accepted hold', { timeout: 10_000 }, async t => {
  const s = await setup(t);
  assert.equal(s.approvals.createPendingAndPause({ request: s.request, event: s.event }).safe.outcome, 'pending');
  const accepted = resolution(s);
  const before = s.port.readControlHead(context.taskId);
  const control = s.approvals.loadTaskControl(context.taskId);
  const history = s.approvals.readHistory(context.taskId);
  const events = s.approvals.readEvents(context.taskId);
  await s.store.withLock(`uc03v02-${context.taskId}`, async () => {
    const refused = s.approvals.resolvePending(accepted);
    assert.equal(refused.safe.outcome, 'unavailable');
    assert.equal(refused.safe.safeReasonCode, 'shared-control-busy-or-unavailable');
    assert.equal(refused.value, null);
    await assert.rejects(s.port.checkpoint(s.task), /busy \/ already locked/u);
    assert.equal(s.approvals.resolvePending(accepted).safe.outcome, 'unavailable', 'task acquisition must not steal the held lock');
    assert.deepEqual(s.port.readControlHead(context.taskId), before);
    assert.deepEqual(s.approvals.readTaskControl(context.taskId), control);
    assert.deepEqual(s.approvals.readHistory(context.taskId), history);
    assert.deepEqual(s.approvals.readEvents(context.taskId), events);
  });
  await s.port.checkpoint(s.task);
  assert.equal(s.approvals.resolvePending(accepted).safe.outcome, 'ok');
  const reopened = s.open();
  assert.equal(reopened.port.readControlHead(context.taskId)?.mode, 'runnable');
  assert.equal(reopened.port.readControlHead(context.taskId)?.controlVersion, 3);
  assert.deepEqual(await reopened.port.recover(context.taskId), s.task);
  assert.deepEqual(reopened.approvals.readHistory(context.taskId).value?.resolutions, [accepted.trustedResponse]);
});

test('failed atomic approval publication preserves the previous accepted control on file reopen', { timeout: 10_000 }, async t => {
  const s = await setup(t);
  assert.equal(s.approvals.createPendingAndPause({ request: s.request, event: s.event }).safe.outcome, 'pending');
  assert.equal(s.approvals.resolvePending(resolution(s)).safe.outcome, 'ok');
  const before = s.port.readControlHead(context.taskId);
  const control = s.approvals.loadTaskControl(context.taskId);
  const history = s.approvals.readHistory(context.taskId);
  const events = s.approvals.readEvents(context.taskId);
  const decisionId = 'decision-after-failure';
  const request = { ...s.request, decisionId, submissionKey: 'after-failure', binding: { ...s.request.binding, decisionId } };
  const event = { ...s.event, decisionId, eventId: 'event-after-failure' };
  // Fail at the filesystem publication boundary without selecting a private storage path.
  const fault = t.mock.method(fs, 'renameSync', () => {
    throw new Error('injected-atomic-publication-failure');
  });
  syncBuiltinESMExports();
  try {
    const failed = s.approvals.createPendingAndPause({ request, event, expectedControlVersion: 3 });
    assert.equal(failed.safe.outcome, 'unavailable');
    assert.equal(failed.safe.safeReasonCode, 'shared-control-unavailable');
    assert.equal(failed.value, null);
    assert.ok(fault.mock.callCount() > 0, 'the operation must reach the injected write failure');
  } finally {
    fault.mock.restore();
    syncBuiltinESMExports();
  }
  const reopened = s.open();
  assert.deepEqual(reopened.port.readControlHead(context.taskId), before);
  assert.deepEqual(reopened.approvals.loadTaskControl(context.taskId), control);
  assert.deepEqual(reopened.approvals.readHistory(context.taskId), history);
  assert.deepEqual(reopened.approvals.readEvents(context.taskId), events);
  assert.equal(reopened.approvals.readRequest(decisionId).value, null);
  assert.deepEqual(await reopened.port.loadTask(context.taskId), s.task);
  assert.deepEqual(await reopened.port.recover(context.taskId), s.task);
  assert.equal(reopened.approvals.createPendingAndPause({ request, event, expectedControlVersion: 3 }).safe.outcome, 'pending');
  assert.equal(reopened.port.readControlHead(context.taskId)?.controlVersion, 4);
  assert.equal(reopened.port.readControlHead(context.taskId)?.epoch, 4);
  assert.equal(reopened.port.readControlHead(context.taskId)?.mode, 'paused');
});
