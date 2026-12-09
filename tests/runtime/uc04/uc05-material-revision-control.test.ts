import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { DurableStatePortV02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import { DurableApprovalStore } from '../../../src/persistence/adapters/approval-store-adapter.ts';
import { DEFAULT_POLICY_PROFILE } from '../../../src/persistence/adapters/approval-types.ts';
import { prepareMaterialRevision } from '../../../src/runtime/real-tier-approval-control.ts';
import { createTestAdmissionTaskStateV02, createTestRepositoryAdmissionContextV02 } from '../support/uc03/state-fixtures.ts';

const operator = { actorId: 'host-operator', channelRef: 'host-console', provenance: 'real' as const };

async function revisedTask(root: string) {
  const durable = new DurableStore(root);
  await durable.init();
  const policy = DEFAULT_POLICY_PROFILE.policyIdentity;
  const context = createTestRepositoryAdmissionContextV02({ runnableNode: 'Patch', policyAuthorityRef: { ...policy, issuerKeyRef: 'issuer-1', decisionAuthorityGeneration: 1 } });
  const port = new DurableStatePortV02({
    store: durable,
    taskId: context.taskId,
    initialControl: {
      controlVersion: context.expectedControlVersion,
      epoch: context.expectedEpoch,
      mode: 'runnable',
      activeAuthorityRef: context.policyAuthorityRef,
    },
  });
  const current = await port.transition(createTestAdmissionTaskStateV02(context), 0);
  const approvals = new DurableApprovalStore({ storageDir: root, durableStore: durable, provenance: 'real' });
  const decisionId = 'rejected-material-action';
  const request = {
    schemaVersion: 'uc05-approval/0.1-draft',
    decisionId,
    taskId: current.taskId,
    repositoryId: current.repositoryId,
    workspaceId: current.workspaceId,
    createdRunId: current.runId,
    continuationRef: 'continuation-material',
    requestVersion: 1,
    ...policy,
    actionRef: context.action.actionId,
    actionDigest: context.actionDigest,
    presentationDigest: computeCanonicalSha256('material-presentation'),
    createdAt: '2026-12-09T00:00:00Z',
    submissionKey: 'material-request',
    binding: {
      decisionId,
      actionKind: 'action',
      normalizedActionDigest: context.actionDigest,
      taskId: current.taskId,
      workspaceId: current.workspaceId,
      repositoryRevisionDigest: current.repositoryRevisionDigest,
      policyId: policy.policyId,
      policyVersion: policy.policyVersion,
      status: 'pending',
    },
  };
  const event = {
    schemaVersion: 'uc05-approval/0.1-draft',
    eventId: 'material-request-event',
    taskId: current.taskId,
    runId: current.runId,
    decisionId,
    directionId: null,
    claimId: null,
    type: 'approval-request-created',
    outcome: 'pending',
    policyRef: policy,
    safeReasonCode: 'approval-requested',
    timestamp: '2026-12-09T00:00:00Z',
  };
  const initial = approvals.loadTaskControl(current.taskId);
  assert.equal(initial.safe.outcome, 'ok');
  assert.ok(initial.value);
  assert.equal(approvals.createPendingAndPause({ expectedControlVersion: initial.value.version, submissionKey: request.submissionKey, request, event }).safe.outcome, 'pending');
  const pending = approvals.loadTaskControl(current.taskId).value;
  assert.ok(pending);
  const rejected = approvals.resolvePending({
    expectedControlVersion: pending.version,
    expectedRequestVersion: 1,
    trustedOperator: operator,
    trustedResponse: {
      schemaVersion: 'uc05-approval/0.1-draft',
      decisionId,
      responseKey: 'material-reject',
      expectedRequestVersion: 1,
      operatorChannelRef: operator.channelRef,
      decision: 'rejected',
      safeReasonCode: 'developer-rejected',
      decidedAt: '2026-12-09T00:01:00Z',
      eventId: 'material-reject-event',
    },
    event: { ...event, eventId: 'material-reject-event', type: 'human-resolution-recorded', outcome: 'ok', safeReasonCode: 'developer-rejected' },
  });
  assert.equal(rejected.safe.outcome, 'ok');
  const control = approvals.loadTaskControl(current.taskId).value;
  assert.ok(control);
  assert.equal(
    approvals.recordDirection({
      trustedOperator: operator,
      direction: {
        schemaVersion: 'uc05-approval/0.1-draft',
        directionId: 'material-revise',
        taskId: current.taskId,
        expectedVersion: control.version,
        expectedEpoch: control.epoch,
        direction: 'revise',
        safeScopeRef: request.actionRef,
        responseKey: 'material-revise-response',
        createdAt: '2026-12-09T00:02:00Z',
      },
    }).safe.outcome,
    'ok',
  );
  assert.equal(approvals.loadTaskControl(current.taskId).value?.mode, 'runnable');
  return { port, approvals, taskId: current.taskId, context };
}

test('material revision enters Repair after a current explicit revise with runnable owner control', async () => {
  const root = mkdtempSync(join(tmpdir(), 'uc05-material-runnable-'));
  try {
    const { port, approvals, taskId } = await revisedTask(root);
    const before = await port.loadTask(taskId);
    assert.ok(before);
    const revised = await prepareMaterialRevision(port, approvals, taskId, operator);
    assert.equal(revised.node, 'Repair');
    assert.equal(revised.stateVersion, before.stateVersion + 1);
    assert.deepEqual(revised.budgetLedgers, before.budgetLedgers);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('material revision preserves task and accounting under authoritative paused, rejected, ended and recovery holds', async () => {
  for (const mode of ['paused', 'rejected', 'ended', 'recovery'] as const) {
    const root = mkdtempSync(join(tmpdir(), `uc05-material-${mode}-`));
    try {
      const { port, approvals, taskId } = await revisedTask(root);
      assert.equal(await port.setTaskControl(taskId, mode, `hold-${mode}`), true);
      const before = await port.loadTask(taskId);
      await assert.rejects(prepareMaterialRevision(port, approvals, taskId, operator));
      assert.deepEqual(await port.loadTask(taskId), before);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('material revision refuses a pause committed between caller precheck and owner transition', async () => {
  const root = mkdtempSync(join(tmpdir(), 'uc05-material-race-'));
  try {
    const { port, approvals, taskId } = await revisedTask(root);
    const before = await port.loadTask(taskId);
    const transition = port.transition.bind(port);
    let raced = false;
    port.transition = async (...args) => {
      raced = true;
      assert.equal(await port.setTaskControl(taskId, 'paused', 'pause-before-material-cas'), true);
      return transition(...args);
    };
    await assert.rejects(prepareMaterialRevision(port, approvals, taskId, operator), /MATERIAL_REVISION_CONTROL_REQUIRED/);
    assert.equal(raced, true);
    assert.deepEqual(await port.loadTask(taskId), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('material revision refuses a claim admitted between caller precheck and owner transition', async () => {
  const root = mkdtempSync(join(tmpdir(), 'uc05-material-claim-race-'));
  try {
    const { port, approvals, taskId, context } = await revisedTask(root);
    const before = await port.loadTask(taskId);
    const transition = port.transition.bind(port);
    let claimedState = before;
    port.transition = async (...args) => {
      const journal = port.getJournalSnapshot(taskId) as { controlVersion: number; epoch: number };
      const admission = createTestRepositoryAdmissionContextV02({ ...context, expectedControlVersion: journal.controlVersion, expectedEpoch: journal.epoch });
      assert.ok((await port.claim(admission)).claimId);
      claimedState = await port.loadTask(taskId);
      assert.ok(claimedState);
      // Even a caller retaining the owner's latest accounting cannot bypass the open claim.
      return transition({ ...args[0], budgetLedgers: claimedState.budgetLedgers }, args[1]);
    };
    await assert.rejects(prepareMaterialRevision(port, approvals, taskId, operator), /MATERIAL_REVISION_CONTROL_REQUIRED/);
    const after = await port.loadTask(taskId);
    assert.deepEqual(after, claimedState);
    assert.equal(after?.node, 'Patch');
    assert.equal(after?.stateVersion, before?.stateVersion);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
