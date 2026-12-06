/** T020 C06: a committed approval pause must fence the production read owner. */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ApprovalRequestRecord, DecisionEvent } from '../../../src/contracts/approvals/contracts.ts';
import { DurableApprovalStore } from '../../../src/persistence/adapters/approval-store-adapter.ts';
import { createStateReadFence } from '../../../src/persistence/adapters/state-port-v02-read-fence.ts';
import { DurableStatePortV02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { seedTaskState, seedLedgers } from '../../../src/runtime/real-tier-task-seed.ts';
import {
  createTestBugTask,
  createTestAdmissionTaskStateV02,
  createTestRepositoryAdmissionContextV02,
  createTestProviderAdmissionContextV02,
  createTestProviderRequest,
} from '../support/uc03/state-fixtures.ts';
import { createApprovalService } from '../../../src/approvals/service.ts';
import { computeActionDigest } from '../../../src/contracts/foundation/uc03.ts';
import { createGuardedReadCapability } from '../../../src/foundation/guarded-read-capability.ts';
import { DEFAULT_POLICY_PROFILE } from '../../../src/persistence/adapters/approval-types.ts';
import { StatePortStore } from '../../../src/persistence/adapters/state-port-v02-storage.ts';
import { journalSnapshotV02 } from '../../../src/approvals/control-v02.ts';
import { authorityFor } from '../../../src/persistence/adapters/state-port-v02-admission.ts';
import { createQuiescentApprovalActivity, createRealTierInFlightTracker } from '../../../src/runtime/real-tier-approval-control.ts';
import {
  createTestAdmissionTaskStateV02 as buildAdmissionTaskState,
  createTestExecutorIdentityV02 as buildExecutorIdentity,
  createTestRepositoryCommandAdmissionContextV02 as buildRepoCommandCtx,
  createTestRepositoryOutcomeReceiptV02 as buildRepoOutcomeReceipt,
} from '../support/uc03/state-fixtures.ts';
import { runC03, runC04, runC05, runC06 } from '../support/uc05/real-c03-c05.ts';
import { runC13, runC14PrePlan, runC16NonContainer } from '../support/uc05/real-c13-c16.ts';
import { runC21, runC22, runC23 } from '../support/uc05/real-c21-c23.ts';
import { realCatalog, verifyRealCatalog } from '../support/uc05/real-results.ts';

function snapshot(port: DurableStatePortV02, taskId: string) {
  const head = journalSnapshotV02(port.getJournalSnapshot(taskId));
  assert.ok(head);
  return head;
}

async function domain() {
  const root = mkdtempSync(join(tmpdir(), 'uc05-shared-pause-'));
  try {
    const task = createTestBugTask();
    const workspaceId = 'workspace-uc05-gate';
    const runId = 'run-uc05-gate';
    const store = new DurableStore(join(root, 'state'));
    const policy = { policyId: task.configId, policyVersion: task.configVersion, configId: task.configId, configVersion: task.configVersion };
    const port = new DurableStatePortV02({
      store,
      taskId: task.taskId,
      approvalStorageDir: join(root, 'approvals'),
      initialControl: { controlVersion: 1, epoch: 1, mode: 'runnable', activeAuthorityRef: { ...policy, issuerKeyRef: 'host-uc05-gate', decisionAuthorityGeneration: 1 } },
    });
    await port.transition(seedTaskState(task, { taskId: task.taskId, workspaceId, runId }), 0);
    const freshOwner = new DurableStatePortV02({ store });
    assert.deepEqual(
      snapshot(freshOwner, task.taskId).activeAuthorityRef,
      { ...policy, issuerKeyRef: 'host-uc05-gate', decisionAuthorityGeneration: 1 },
      'the first transition must persist the explicit trusted owner seed',
    );
    const fence = createStateReadFence(port, { taskId: task.taskId, workspaceId, repositoryId: task.repositoryId });
    const before = await fence.observeReadControl();
    assert.equal(before.readAllowed, true, 'the task initially permits bounded investigation');
    const digest = `sha256:${'a'.repeat(64)}`;
    const request: ApprovalRequestRecord = {
      schemaVersion: 'uc05-approval/0.1-draft',
      decisionId: 'decision-uc05-gate',
      taskId: task.taskId,
      repositoryId: task.repositoryId,
      workspaceId,
      createdRunId: runId,
      continuationRef: 'continuation-uc05-gate',
      requestVersion: 1,
      ...policy,
      actionRef: 'action-uc05-gate',
      actionDigest: digest,
      presentationDigest: digest,
      createdAt: '2026-12-01T00:00:00.000Z',
      submissionKey: 'submission-uc05-gate',
      binding: {
        decisionId: 'decision-uc05-gate',
        actionKind: 'action',
        normalizedActionDigest: digest,
        taskId: task.taskId,
        workspaceId,
        repositoryRevisionDigest: task.initialRevisionDigest,
        policyId: policy.policyId,
        policyVersion: policy.policyVersion,
        status: 'pending',
      },
    };
    const event: DecisionEvent = {
      schemaVersion: 'uc05-approval/0.1-draft',
      eventId: 'event-uc05-gate',
      taskId: task.taskId,
      runId,
      decisionId: request.decisionId,
      directionId: null,
      claimId: null,
      type: 'approval-request-created',
      outcome: 'pending',
      policyRef: policy,
      safeReasonCode: 'approval-requested',
      timestamp: request.createdAt,
    };
    const approvals = new DurableApprovalStore({ storageDir: join(root, 'approvals'), durableStore: store, provenance: 'real' });
    return { root, task, store, port, fence, before, request, event, approvals, policy };
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

for (const initialControl of [{ controlVersion: NaN }, { epoch: Infinity }, { controlVersion: Number.MAX_SAFE_INTEGER + 1 }, { holdRef: 'invalid-runnable-hold' }])
  test(`malformed initial control ${Object.keys(initialControl)[0]} is refused before task or control visibility`, async t => {
    const root = mkdtempSync(join(tmpdir(), 'uc05-invalid-seed-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const store = new DurableStore(root);
    const context = createTestRepositoryAdmissionContextV02();
    const port = new DurableStatePortV02({
      store,
      taskId: context.taskId,
      initialControl: { controlVersion: 1, epoch: 1, mode: 'runnable', activeAuthorityRef: context.policyAuthorityRef, ...initialControl },
    });
    await assert.rejects(port.transition(createTestAdmissionTaskStateV02(context), 0));
    assert.equal(await port.loadTask(context.taskId), null);
    assert.equal(existsSync(new StatePortStore(store).statePath(context.taskId, 'control.json')), false);
  });

test('T020 C06: pending approval fences the real journal read path before further investigation', async t => {
  const d = await domain();
  t.after(() => rmSync(d.root, { recursive: true, force: true }));
  const receipt = d.approvals.createPendingAndPause({ request: d.request, event: d.event, expectedControlVersion: 1 });
  assert.equal(receipt.safe.outcome, 'pending');
  assert.equal(d.approvals.loadTaskControl(d.task.taskId).value?.mode, 'waiting');
  assert.equal(await d.fence.fenceReadControl(d.before), null, 'a pre-pause observation cannot authorize a new read');
  assert.equal((await d.fence.observeReadControl()).readAllowed, false, 'the production owner must observe the approval hold');
});

test('T020 C06: malformed real mutation envelopes refuse before invoking getters or changing state', async t => {
  const mutations = [
    ['createPendingAndPause', 'request'],
    ['replaceStalePending', 'replacement'],
    ['recordDirection', 'direction'],
    ['resolvePending', 'trustedResponse'],
  ] as const;
  for (const [method, field] of mutations) {
    for (const form of ['accessor', 'inherited', 'proxy', 'nested-accessor', 'nested-proxy'] as const) {
      await t.test(`${method}: ${form}`, async child => {
        const d = await domain();
        child.after(() => rmSync(d.root, { recursive: true, force: true }));
        const before = snapshot(d.port, d.task.taskId);
        const task = await d.port.loadTask(d.task.taskId);
        let calls = 0;
        const payload: Record<string, unknown> = { [field]: d.request, event: d.event, expectedControlVersion: 1 };
        let input: unknown = payload;
        const count = (): ApprovalRequestRecord => {
          calls += 1;
          return d.request;
        };
        const proxy = (value: object): object =>
          new Proxy(value, {
            getOwnPropertyDescriptor(target, key) {
              calls += 1;
              return Reflect.getOwnPropertyDescriptor(target, key);
            },
            get(target, key, receiver) {
              calls += 1;
              return Reflect.get(target, key, receiver);
            },
          });
        if (form === 'accessor') Object.defineProperty(payload, field, { enumerable: true, get: count });
        if (form === 'inherited') input = Object.assign(Object.create({ [field]: d.request }) as object, { event: d.event, expectedControlVersion: 1 });
        if (form === 'proxy') input = proxy(payload);
        if (form === 'nested-accessor')
          payload[field] = {
            ...d.request,
            get taskId() {
              calls += 1;
              return d.task.taskId;
            },
          };
        if (form === 'nested-proxy') payload[field] = proxy(d.request);
        const receipt = d.approvals[method](input);
        assert.notEqual(receipt.safe.outcome, 'pending');
        assert.equal(calls, 0, 'untrusted getters and proxy traps must not be invoked');
        assert.equal(receipt.value, null);
        assert.equal(d.approvals.readRequest(d.request.decisionId).value, null);
        assert.deepEqual(d.approvals.readEvents(d.task.taskId).value, []);
        assert.deepEqual(snapshot(d.port, d.task.taskId), before);
        assert.deepEqual(await d.port.loadTask(d.task.taskId), task);
      });
    }
  }
});

const operator = { actorId: 'operator-uc05-gate', channelRef: 'host-uc05-gate', provenance: 'real' as const };
type Domain = Awaited<ReturnType<typeof domain>>;

function serviceOf(d: Domain) {
  const action = { actionId: d.request.actionRef, kind: 'run_command' as const, executable: 'pytest', argv: ['-q', 'tests/'], workingDirectory: '/workspace' };
  const digest = computeActionDigest(action);
  const observed = {
    action,
    runId: d.request.createdRunId,
    freshness: {
      currentTaskId: d.task.taskId,
      currentWorkspaceId: d.request.workspaceId,
      currentRepositoryRevisionDigest: d.task.initialRevisionDigest,
      currentPolicyId: d.policy.policyId,
      currentPolicyVersion: d.policy.policyVersion,
      currentNormalizedActionDigest: digest,
    },
    elements: { action: 'Run the configured tests', necessity: 'Verify the repair', targets: ['tests/test_x.py'], consequences: 'Runs an isolated check', verificationStatus: 'Not executed' },
    facts: {
      taskId: d.task.taskId,
      repositoryId: d.task.repositoryId,
      workspaceId: d.request.workspaceId,
      repositoryRevisionDigest: d.task.initialRevisionDigest,
      policyIdentity: d.policy,
      registeredActionDigest: digest,
      continuationRef: d.request.continuationRef,
      role: 'coder',
      safety: { workspaceContained: true, protectedContentAbsent: true, hiddenGradingAbsent: true, policyBypassAbsent: true, testsPreserved: true, commandSourceWritesAbsent: true, isolated: true },
      command: { executableRef: 'tests', resolvedExecutable: 'pytest', workingDirectoryRef: 'repository-root', workingDirectory: '/workspace', constrainedCapability: 'constrained-tests' },
      patch: null,
      plan: null,
    },
  };
  const service = createApprovalService({
    taskId: d.task.taskId,
    profile: { ...DEFAULT_POLICY_PROFILE, policyIdentity: d.policy },
    store: d.approvals,
    provenance: 'real',
    context: { loadForAction: async () => observed, loadForDecision: async () => observed },
    operator: { identity: operator },
    now: () => '2026-12-01T00:00:00.000Z',
  });
  return { service, binding: { ...d.request.binding, normalizedActionDigest: digest } };
}

function resolution(d: Domain, rejected = false) {
  return {
    expectedControlVersion: d.approvals.loadTaskControl(d.task.taskId).value?.version,
    expectedRequestVersion: 1,
    trustedOperator: operator,
    trustedResponse: {
      schemaVersion: 'uc05-approval/0.1-draft',
      decisionId: d.request.decisionId,
      responseKey: 'response-uc05-gate',
      expectedRequestVersion: 1,
      operatorChannelRef: operator.channelRef,
      decision: rejected ? 'rejected' : 'approved',
      safeReasonCode: rejected ? 'developer-rejected' : 'developer-approved',
      decidedAt: '2026-12-01T00:00:01.000Z',
      eventId: 'resolution-uc05-gate',
    },
    event: {
      ...d.event,
      eventId: 'resolution-uc05-gate',
      type: 'human-resolution-recorded',
      outcome: rejected ? 'paused' : 'ok',
      safeReasonCode: rejected ? 'developer-rejected' : 'developer-approved',
    },
  };
}

test('actual service pending denies a guarded read, then exact approval restores eligibility without reusing the old fence', async t => {
  const d = await domain();
  t.after(() => rmSync(d.root, { recursive: true, force: true }));
  const { service, binding } = serviceOf(d);
  const capability = createGuardedReadCapability({
    capabilityId: 'read-uc05-gate',
    taskId: d.task.taskId,
    workspaceId: d.request.workspaceId,
    repositoryId: d.task.repositoryId,
    expectedRevisionDigest: d.task.initialRevisionDigest,
    policyDigest: d.before.policyDigest,
    bounds: { maxPathLength: 256, maxQueryLength: 256 },
    owner: d.fence,
    provenance: 'real',
  });
  let effects = 0;
  const read = () => capability.mediateRead({ kind: 'read', targetPath: 'src/example.py', execute: async () => ++effects });
  assert.equal(await read(), 1);
  await service.requestDecision(binding);
  assert.equal((await service.list(d.task.taskId)).control.mode, 'waiting');
  await assert.rejects(read(), /READ_POLICY_DENIED|READ_CONTROL_NOT_RUNNABLE/u);
  assert.equal(effects, 1, 'pending approval starts no new read effect');
  const view = await service.show(d.task.taskId, binding.decisionId);
  assert.equal(
    (
      await service.decide({
        taskId: d.task.taskId,
        decisionId: binding.decisionId,
        taskVersion: view.control.version,
        requestVersion: 1,
        presentationDigest: view.presentation.presentationDigest,
        decision: 'approve',
        responseKey: 'service-approve-uc05-gate',
      })
    ).outcome,
    'ok',
  );
  assert.equal(await d.fence.fenceReadControl(d.before), null, 'approval cannot make an old observation current again');
  assert.equal(await read(), 2);
});

test('an identical durable resolution retry preserves a later task-wide pending hold', async t => {
  const d = await domain();
  t.after(() => rmSync(d.root, { recursive: true, force: true }));
  assert.equal(d.approvals.createPendingAndPause({ request: d.request, event: d.event }).safe.outcome, 'pending');
  const response = resolution(d);
  assert.equal(d.approvals.resolvePending(response).safe.outcome, 'ok');
  const nextId = 'decision-uc05-later';
  const request = { ...d.request, decisionId: nextId, submissionKey: 'submission-uc05-later', binding: { ...d.request.binding, decisionId: nextId } };
  const event = { ...d.event, eventId: 'event-uc05-later', decisionId: nextId };
  assert.equal(d.approvals.createPendingAndPause({ request, event }).safe.outcome, 'pending');
  const head = snapshot(d.port, d.task.taskId);
  const control = d.approvals.loadTaskControl(d.task.taskId);
  const history = d.approvals.readHistory(d.task.taskId);
  const events = d.approvals.readEvents(d.task.taskId);
  const retry = d.approvals.resolvePending(response);
  assert.equal(retry.safe.outcome, 'ok');
  assert.equal(retry.safe.eventRef, response.trustedResponse.eventId);
  assert.deepEqual(snapshot(d.port, d.task.taskId), head);
  assert.deepEqual(d.approvals.loadTaskControl(d.task.taskId), control);
  assert.deepEqual(d.approvals.readHistory(d.task.taskId), history);
  assert.deepEqual(d.approvals.readEvents(d.task.taskId), events);
  assert.equal((await d.fence.observeReadControl()).readAllowed, false);
});

test('the actual claim lock refuses approval with unchanged request, event, head and budget state', async t => {
  const d = await domain();
  t.after(() => rmSync(d.root, { recursive: true, force: true }));
  const before = snapshot(d.port, d.task.taskId);
  const task = await d.port.loadTask(d.task.taskId);
  await d.store.withLock(`uc03v02-${d.task.taskId}`, async () => {
    assert.equal(d.approvals.createPendingAndPause({ request: d.request, event: d.event }).safe.outcome, 'unavailable');
  });
  assert.equal(d.approvals.readRequest(d.request.decisionId).value, null);
  assert.deepEqual(d.approvals.readEvents(d.task.taskId).value, []);
  assert.deepEqual(snapshot(d.port, d.task.taskId), before);
  assert.deepEqual(await d.port.loadTask(d.task.taskId), task);
  assert.equal(d.approvals.createPendingAndPause({ request: d.request, event: d.event }).safe.outcome, 'pending', 'the lock is not stolen and becomes usable only after release');
});

test('a foreign request mapping cannot pause the bound production task', async t => {
  const d = await domain();
  t.after(() => rmSync(d.root, { recursive: true, force: true }));
  const before = snapshot(d.port, d.task.taskId);
  const request = { ...d.request, workspaceId: 'foreign-workspace', binding: { ...d.request.binding, workspaceId: 'foreign-workspace' } };
  assert.equal(d.approvals.createPendingAndPause({ request, event: d.event }).safe.outcome, 'unavailable');
  assert.deepEqual(snapshot(d.port, d.task.taskId), before);
  assert.equal(d.approvals.readRequest(request.decisionId).value, null);
});

test('failed pending persistence retains a shared hold and budgets instead of a runnable gap', async t => {
  const d = await domain();
  t.after(() => rmSync(d.root, { recursive: true, force: true }));
  const task = await d.port.loadTask(d.task.taskId);
  mkdirSync(join(d.root, 'approvals', 'tasks', d.task.taskId, 'approvals', 'events.json'), { recursive: true });
  assert.equal(d.approvals.createPendingAndPause({ request: d.request, event: d.event }).safe.outcome, 'unavailable');
  assert.equal(snapshot(d.port, d.task.taskId).mode, 'paused');
  assert.equal(await d.fence.fenceReadControl(d.before), null);
  assert.deepEqual(await d.port.loadTask(d.task.taskId), task, 'a failed approval transaction never resets accounting');
});

test('an unrelated journal hold cannot be released or overwritten by an otherwise valid approval', async t => {
  const d = await domain();
  t.after(() => rmSync(d.root, { recursive: true, force: true }));
  assert.equal(d.approvals.createPendingAndPause({ request: d.request, event: d.event }).safe.outcome, 'pending');
  await d.port.setTaskControl(d.task.taskId, 'paused', 'unrelated-operator-hold');
  const before = snapshot(d.port, d.task.taskId);
  assert.equal(d.approvals.resolvePending(resolution(d)).safe.outcome, 'unavailable');
  assert.deepEqual(snapshot(d.port, d.task.taskId), before);
  assert.deepEqual(d.approvals.readHistory(d.task.taskId).value?.resolutions, []);
});

test('an unresolved active claim retains the pause and its reservation state despite approval', async t => {
  const d = await domain();
  t.after(() => rmSync(d.root, { recursive: true, force: true }));
  assert.equal(d.approvals.createPendingAndPause({ request: d.request, event: d.event }).safe.outcome, 'pending');
  const path = new StatePortStore(d.store).statePath(d.task.taskId, 'control.json');
  const head: unknown = JSON.parse(readFileSync(path, 'utf8'));
  assert.ok(head && typeof head === 'object');
  writeFileSync(path, JSON.stringify({ ...head, activeClaimId: 'claim-unresolved-uc05-gate' }));
  const before = snapshot(d.port, d.task.taskId);
  const task = await d.port.loadTask(d.task.taskId);
  assert.equal(d.approvals.resolvePending(resolution(d)).safe.outcome, 'unavailable');
  assert.deepEqual(snapshot(d.port, d.task.taskId), before);
  assert.deepEqual(await d.port.loadTask(d.task.taskId), task);
});

test('rejection stays fenced until an exact explicit direction releases its own hold', async t => {
  const d = await domain();
  t.after(() => rmSync(d.root, { recursive: true, force: true }));
  assert.equal(d.approvals.createPendingAndPause({ request: d.request, event: d.event }).safe.outcome, 'pending');
  assert.equal(d.approvals.resolvePending(resolution(d, true)).safe.outcome, 'ok');
  assert.equal(snapshot(d.port, d.task.taskId).mode, 'rejected');
  const control = d.approvals.loadTaskControl(d.task.taskId).value;
  assert.ok(control);
  const direction = {
    schemaVersion: 'uc05-approval/0.1-draft',
    directionId: 'direction-uc05-gate',
    taskId: d.task.taskId,
    expectedVersion: control.version,
    expectedEpoch: control.epoch,
    direction: 'resume',
    safeScopeRef: 'scope-uc05-gate',
    responseKey: 'direction-response-uc05-gate',
    createdAt: d.request.createdAt,
  };
  const receipt = d.approvals.recordDirection({
    expectedControlVersion: control.version,
    trustedOperator: operator,
    direction,
    event: { ...d.event, decisionId: null, directionId: direction.directionId, eventId: 'direction-event-uc05-gate', type: 'developer-direction-recorded', outcome: 'ok' },
  });
  assert.equal(receipt.safe.outcome, 'ok');
  assert.equal((await d.fence.observeReadControl()).readAllowed, true);
  assert.equal(d.approvals.readHistory(d.task.taskId).value?.resolutions[0]?.decision, 'rejected', 'direction never rewrites the rejected consent');
});

for (const mode of ['runnable', 'paused', 'recovery'] as const)
  test(`explicit end stops a ${mode} owner without releasing its hold or active claim`, async t => {
    const d = await domain();
    t.after(() => rmSync(d.root, { recursive: true, force: true }));
    if (mode !== 'runnable') {
      await d.port.setTaskControl(d.task.taskId, mode, 'foreign-operator-hold');
      const path = new StatePortStore(d.store).statePath(d.task.taskId, 'control.json');
      const head: unknown = JSON.parse(readFileSync(path, 'utf8'));
      assert.ok(head && typeof head === 'object');
      writeFileSync(path, JSON.stringify({ ...head, activeClaimId: 'claim-retained-on-end' }));
    }
    const before = snapshot(d.port, d.task.taskId);
    const task = await d.port.loadTask(d.task.taskId);
    const control = d.approvals.loadTaskControl(d.task.taskId).value;
    assert.ok(control);
    const direction = {
      schemaVersion: 'uc05-approval/0.1-draft',
      directionId: 'end-owner-uc05-gate',
      taskId: d.task.taskId,
      expectedVersion: control.version,
      expectedEpoch: control.epoch,
      direction: 'end',
      safeScopeRef: 'scope-end-owner',
      responseKey: 'response-end-owner',
      createdAt: d.request.createdAt,
    };
    const receipt = d.approvals.recordDirection({
      expectedControlVersion: control.version,
      trustedOperator: operator,
      direction,
      event: { ...d.event, decisionId: null, directionId: direction.directionId, eventId: 'event-end-owner', type: 'developer-direction-recorded', outcome: 'paused' },
    });
    assert.equal(receipt.safe.outcome, 'ok');
    const after = snapshot(d.port, d.task.taskId);
    assert.equal(after.mode, 'ended');
    assert.equal(after.holdRef, before.holdRef);
    assert.equal(after.holdEventDigest, before.holdEventDigest);
    assert.equal(after.activeClaimId, before.activeClaimId);
    assert.deepEqual(await d.port.loadTask(d.task.taskId), task);
    assert.equal((await d.fence.observeReadControl()).readAllowed, false);
  });

test('explicit end of a waiting approval retains its exact shared hold and accounting', async t => {
  const d = await domain();
  t.after(() => rmSync(d.root, { recursive: true, force: true }));
  assert.equal(d.approvals.createPendingAndPause({ request: d.request, event: d.event }).safe.outcome, 'pending');
  const before = snapshot(d.port, d.task.taskId);
  const task = await d.port.loadTask(d.task.taskId);
  const direction = {
    schemaVersion: 'uc05-approval/0.1-draft',
    directionId: 'end-waiting-uc05-gate',
    taskId: d.task.taskId,
    expectedVersion: 2,
    expectedEpoch: 2,
    direction: 'end',
    safeScopeRef: 'scope-end-waiting',
    responseKey: 'response-end-waiting',
    createdAt: d.request.createdAt,
  };
  const receipt = d.approvals.recordDirection({
    expectedControlVersion: 2,
    trustedOperator: operator,
    direction,
    event: { ...d.event, decisionId: null, directionId: direction.directionId, eventId: 'event-end-waiting', type: 'developer-direction-recorded', outcome: 'paused' },
  });
  assert.equal(receipt.safe.outcome, 'ok');
  const after = snapshot(d.port, d.task.taskId);
  assert.equal(after.mode, 'ended');
  assert.equal(after.holdRef, before.holdRef);
  assert.equal(after.holdEventDigest, before.holdEventDigest);
  assert.deepEqual(await d.port.loadTask(d.task.taskId), task);
  assert.equal((await d.fence.observeReadControl()).readAllowed, false);
});

test('stale pending replacement keeps one continuous owned pause and refuses the previous decision', async t => {
  const d = await domain();
  t.after(() => rmSync(d.root, { recursive: true, force: true }));
  assert.equal(d.approvals.createPendingAndPause({ request: d.request, event: d.event }).safe.outcome, 'pending');
  const oldHead = snapshot(d.port, d.task.taskId);
  const replacement = { ...d.request, decisionId: 'decision-replaced-uc05-gate', submissionKey: 'replacement-uc05-gate', binding: { ...d.request.binding, decisionId: 'decision-replaced-uc05-gate' } };
  const event = { ...d.event, eventId: 'replacement-event-uc05-gate', decisionId: replacement.decisionId };
  assert.equal(d.approvals.replaceStalePending({ expectedControlVersion: 2, replacement, events: [event] }).safe.outcome, 'pending');
  const replacedHead = snapshot(d.port, d.task.taskId);
  assert.equal(replacedHead.mode, 'paused');
  assert.notEqual(replacedHead.holdRef, oldHead.holdRef);
  assert.notEqual(d.approvals.resolvePending(resolution(d)).safe.outcome, 'ok');
  assert.deepEqual(snapshot(d.port, d.task.taskId), replacedHead);
  const approved = resolution(d);
  assert.equal(
    d.approvals.resolvePending({ ...approved, trustedResponse: { ...approved.trustedResponse, decisionId: replacement.decisionId }, event: { ...approved.event, decisionId: replacement.decisionId } })
      .safe.outcome,
    'ok',
  );
  assert.equal((await d.fence.observeReadControl()).readAllowed, true);
});

for (const invalid of ['missing', 'malformed'] as const)
  test(`a ${invalid} real owner head cannot be replaced with runnable defaults`, async t => {
    const d = await domain();
    t.after(() => rmSync(d.root, { recursive: true, force: true }));
    const path = new StatePortStore(d.store).statePath(d.task.taskId, 'control.json');
    if (invalid === 'missing') rmSync(path);
    else writeFileSync(path, '{broken');
    assert.equal(d.approvals.createPendingAndPause({ request: d.request, event: d.event }).safe.outcome, 'unavailable');
    assert.equal(d.approvals.readRequest(d.request.decisionId).value, null);
    assert.deepEqual(d.approvals.readEvents(d.task.taskId).value, []);
  });

for (const role of ['repository', 'coder', 'reviewer'] as const)
  test(`pending approval blocks actual ${role} claims while an unrelated task can claim`, async t => {
    const d = await domain();
    t.after(() => rmSync(d.root, { recursive: true, force: true }));
    for (const paused of [true, false]) {
      const taskId = `task-uc05-${role}-${paused ? 'paused' : 'unrelated'}`;
      const context =
        role === 'repository' ? createTestRepositoryAdmissionContextV02({ taskId }) : createTestProviderAdmissionContextV02({ taskId, providerRequest: createTestProviderRequest({ taskId, role }) });
      const initial = createTestAdmissionTaskStateV02(context);
      assert.ok(initial.taskContext);
      const state = { ...initial, budgetLedgers: seedLedgers(initial.taskContext) };
      const authority = authorityFor(context);
      const port = new DurableStatePortV02({
        store: d.store,
        taskId,
        initialControl: { controlVersion: context.expectedControlVersion, epoch: context.expectedEpoch, mode: 'runnable', activeAuthorityRef: authority },
      });
      await port.transition(state, 0);
      if (paused) {
        const request = {
          ...d.request,
          taskId,
          repositoryId: state.repositoryId,
          workspaceId: state.workspaceId,
          createdRunId: state.runId,
          policyId: authority.policyId,
          policyVersion: authority.policyVersion,
          configId: authority.configId,
          configVersion: authority.configVersion,
          binding: {
            ...d.request.binding,
            taskId,
            workspaceId: state.workspaceId,
            repositoryRevisionDigest: state.repositoryRevisionDigest,
            policyId: authority.policyId,
            policyVersion: authority.policyVersion,
          },
        };
        const approvals = new DurableApprovalStore({ storageDir: join(d.root, 'approvals'), durableStore: d.store, provenance: 'real' });
        const event = {
          ...d.event,
          taskId,
          runId: state.runId,
          policyRef: { policyId: authority.policyId, policyVersion: authority.policyVersion, configId: authority.configId, configVersion: authority.configVersion },
        };
        assert.equal(approvals.createPendingAndPause({ request, event }).safe.outcome, 'pending');
      }
      const before = snapshot(port, taskId);
      const taskBefore = await port.loadTask(taskId);
      const claim = await port.claim({ ...context, expectedControlVersion: before.controlVersion, expectedEpoch: before.epoch });
      if (paused) {
        assert.equal(claim.claimId, '', 'even a request with the current head cannot claim while pending');
        assert.deepEqual(snapshot(port, taskId), before);
        assert.deepEqual(await port.loadTask(taskId), taskBefore, 'denied admission charges and dispatches nothing');
      } else assert.ok(claim.claimId, 'the same production owner can admit a distinct runnable task');
    }
  });

test('T020 real owners: C03-C06, C13-C14(pre-plan), C16(non-container), C21-C23 pass 59 real vectors against realCatalog', async t => {
  const root = mkdtempSync(join(tmpdir(), 'uc05-real-owners-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const observations = [
    ...(await runC03(root)),
    ...(await runC04(root)),
    ...(await runC05(root)),
    ...(await runC06(root)),
    ...(await runC13(root)),
    ...(await runC14PrePlan(root)),
    ...(await runC16NonContainer(root)),
    ...(await runC21(root)),
    ...(await runC22(root)),
    ...(await runC23(root)),
  ];
  assert.equal(observations.length, 59);
  const catalog = realCatalog(observations);
  assert.equal(catalog.passed, 59);
  assert.equal(catalog.failed, 0);
  assert.equal(catalog.notRun, 45);
  assert.equal(catalog.fullAcceptance, false);
  verifyRealCatalog(observations);
});

test('C07 real-tier in-flight tracker distinguishes completed, cancelled, and uncertain operations on reject without rollback', async t => {
  const root = mkdtempSync(join(tmpdir(), 'uc05-c07-tracker-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new DurableStore(join(root, 'durable'));
  await store.init();
  const cmd1 = {
    actionId: 'act-c07-completed',
    kind: 'run_command' as const,
    executable: 'pytest',
    argv: ['-q', 'tests/test_calculator.py'],
    workingDirectory: '/workspace/repo',
  };
  const ctx1 = buildRepoCommandCtx({
    taskId: 'task-c07-tracker',
    runId: 'run-c07-1',
    action: cmd1,
  });
  const taskId = ctx1.taskId;
  const baseTask = buildAdmissionTaskState(ctx1);
  const seeded = {
    ...baseTask,
    budgetLedgers: [
      ...(baseTask.budgetLedgers ?? []),
      { scope: 'task' as const, kind: 'timeoutMs', limit: 60_000, consumed: 0, reservations: [], unit: 'count', configurationId: 'config-v1', version: 1 },
    ],
  };
  const workspaceId = seeded.workspaceId;
  const repositoryId = seeded.repositoryId;
  const revision = seeded.repositoryRevisionDigest;
  const authority = ctx1.policyAuthorityRef;
  const policyIdentity = {
    policyId: authority.policyId,
    policyVersion: authority.policyVersion,
    configId: authority.configId,
    configVersion: authority.configVersion,
  };
  const port = new DurableStatePortV02({
    store,
    taskId,
    approvalStorageDir: join(root, 'approvals'),
    trustedOperator: operator,
    initialControl: { controlVersion: ctx1.expectedControlVersion, epoch: ctx1.expectedEpoch, activeAuthorityRef: authority },
  });
  await port.transition(seeded, 0);

  // 1. Settled (completed) operation.
  const claim1 = await port.claim(ctx1);
  assert.ok(claim1.claimId);
  const actor1 = buildExecutorIdentity({ payloadDigest: ctx1.actionDigest });
  const att1 = await port.beginAttempt(claim1.claimId, actor1);
  assert.ok(att1.attemptId);
  const out1 = buildRepoOutcomeReceipt(claim1, att1, ctx1, { receiptId: 'out-c07-1' });
  const settled = await port.recordOutcome(out1);
  assert.equal(settled.outcome, 'settled');

  // 2. Uncertain operation left unresolved in the journal.
  const snapAfter1 = journalSnapshotV02(port.getJournalSnapshot(taskId));
  assert.ok(snapAfter1);
  const cmd2 = { ...cmd1, actionId: 'act-c07-uncertain' };
  const ctx2 = buildRepoCommandCtx({
    taskId,
    runId: 'run-c07-1',
    expectedControlVersion: snapAfter1.controlVersion,
    expectedEpoch: snapAfter1.epoch,
    action: cmd2,
  });
  const claim2 = await port.claim(ctx2);
  assert.ok(claim2.claimId);
  const actor2 = buildExecutorIdentity({ payloadDigest: ctx2.actionDigest });
  const att2 = await port.beginAttempt(claim2.claimId, actor2);
  assert.ok(att2.attemptId);
  const out2 = buildRepoOutcomeReceipt(claim2, att2, ctx2, { receiptId: 'out-c07-2', outcome: 'uncertain' });
  const uncertain = await port.recordOutcome(out2);
  assert.equal(uncertain.outcome, 'uncertain');
  assert.equal(uncertain.receiptId, 'out-c07-2');

  // 3. Active cancellable host operation registered on the in-flight tracker.
  const tracker = createRealTierInFlightTracker();
  const abortController = new AbortController();
  tracker.registerCancellable({
    taskId,
    claimId: 'claim-c07-cancellable',
    attemptId: 'att-c07-cancellable',
    cancel: () => {
      abortController.abort();
      return 'cancelled';
    },
  });

  const action = { actionId: 'act-c07-pending', kind: 'run_command' as const, executable: 'pytest', argv: ['-q', 'tests/'], workingDirectory: '/workspace' };
  const digest = computeActionDigest(action);
  const profile = { ...DEFAULT_POLICY_PROFILE, policyIdentity };
  const approvals = new DurableApprovalStore({ storageDir: join(root, 'approvals'), durableStore: store, profile, provenance: 'real' });
  const observed = {
    action,
    runId: 'run-c07-1',
    freshness: {
      currentTaskId: taskId,
      currentWorkspaceId: workspaceId,
      currentRepositoryRevisionDigest: revision,
      currentPolicyId: policyIdentity.policyId,
      currentPolicyVersion: policyIdentity.policyVersion,
      currentNormalizedActionDigest: digest,
    },
    elements: { action: 'Run tests', necessity: 'Verify repair', targets: ['tests/test_x.py'], consequences: 'Runs isolated check', verificationStatus: 'Not executed' },
    facts: {
      taskId,
      repositoryId,
      workspaceId,
      repositoryRevisionDigest: revision,
      policyIdentity,
      registeredActionDigest: digest,
      continuationRef: 'cont-c07',
      role: 'coder',
      safety: { workspaceContained: true, protectedContentAbsent: true, hiddenGradingAbsent: true, policyBypassAbsent: true, testsPreserved: true, commandSourceWritesAbsent: true, isolated: true },
      command: { executableRef: 'tests', resolvedExecutable: 'pytest', workingDirectoryRef: 'repository-root', workingDirectory: '/workspace', constrainedCapability: 'constrained-tests' },
      patch: null,
      plan: null,
    },
  };
  const activity = createQuiescentApprovalActivity(
    taskId,
    workspaceId,
    port,
    {
      getWorkspace: id => (id === workspaceId ? ({ workspaceId, taskId } as never) : undefined),
      hasActiveReaderLease: () => false,
      hasActiveWriterLease: () => false,
    },
    tracker,
  );
  const service = createApprovalService({
    taskId,
    profile,
    store: approvals,
    provenance: 'real',
    activity,
    context: {
      loadForAction: async () => observed,
      loadForDecision: async () => observed,
      loadForTask: async id => ({
        taskId: id,
        repositoryId,
        workspaceId,
        runId: 'run-c07-1',
        safeScopeRef: action.actionId,
        policyIdentity,
      }),
    },
    operator: { identity: operator },
    now: () => '2026-12-06T00:00:00.000Z',
  });
  const pending = await service.requestDecision({
    decisionId: 'dec-c07-pending',
    status: 'pending',
    actionKind: 'action',
    normalizedActionDigest: digest,
    taskId,
    workspaceId,
    repositoryRevisionDigest: revision,
    policyId: policyIdentity.policyId,
    policyVersion: policyIdentity.policyVersion,
  });
  assert.equal(pending.status, 'pending');

  // Untracked active claims or unreleased workspace leases must fail closed before side effects.
  const snapForLease = journalSnapshotV02(port.getJournalSnapshot(taskId));
  assert.ok(snapForLease);
  const untrackedLease = tracker.requestCancellation(taskId, snapForLease, true);
  assert.equal(untrackedLease.outcome, 'unavailable');
  const untracked = tracker.requestCancellation(
    taskId,
    {
      epoch: 1,
      activeClaimId: 'claim-untracked',
      claims: [{ claimId: 'claim-untracked', status: 'attempting', attemptId: 'att-untracked' }],
      attempts: [{ attemptId: 'att-untracked', claimId: 'claim-untracked', status: 'attempting', outcomeReceiptId: null }],
    },
    false,
  );
  assert.equal(untracked.outcome, 'unavailable');

  const view = await service.show(taskId, pending.decisionId);
  const rejected = await service.decide({
    taskId,
    decisionId: pending.decisionId,
    taskVersion: view.control.version,
    requestVersion: view.presentation.requestVersion,
    presentationDigest: view.presentation.presentationDigest,
    decision: 'reject',
    responseKey: 'c07-reject-1',
  });
  assert.equal(rejected.outcome, 'ok');
  assert.equal((await service.list(taskId)).control.mode, 'rejected');
  assert.equal(abortController.signal.aborted, true, 'cancellable in-flight operation must be aborted');

  const records = tracker.recordsFor(taskId);
  assert.equal(records.filter(r => r.state === 'completed').length, 1);
  assert.equal(records.find(r => r.state === 'completed')?.cancellationRequested, false);
  assert.equal(records.filter(r => r.state === 'cancelled').length, 1);
  assert.equal(records.find(r => r.state === 'cancelled')?.cancellationRequested, true);
  assert.equal(records.filter(r => r.state === 'uncertain').length, 1);
  assert.equal(records.find(r => r.state === 'uncertain')?.cancellationRequested, true);

  const snapAfterReject = journalSnapshotV02(port.getJournalSnapshot(taskId));
  assert.ok(snapAfterReject);
  assert.equal(snapAfterReject.activeClaimId, claim2.claimId, 'uncertain claim must not be released or rolled back');
  assert.equal(snapAfterReject.attempts.find(a => a.attemptId === att2.attemptId)?.status, 'uncertain');
  await assert.rejects(() => service.control({ taskId, taskVersion: view.control.version + 1, direction: 'resume', responseKey: 'c07-resume-1' }), { outcome: 'uncertain' });
});
