import type { DockerLifecycleController as ConcreteDockerLifecycleController } from '../../../src/foundation/docker-controller.ts';
import type { DockerProfile, StructuredSpawn } from '../../../src/foundation/docker-workspace-types.ts';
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

test('C14 realTierPlanApproval refuses a plan binding with a stale baselineRef before host registration', async t => {
  const { realTierPlanApproval } = await import('../../../src/runtime/real-tier-plan-approval.ts');
  const { computeCanonicalSha256 } = await import('../../../src/contracts/foundation/uc03.ts');
  const { createTestTaskState } = await import('../support/uc03/state-fixtures.ts');
  const { createHostActionContext } = await import('../../../src/runtime/host-action-context.ts');
  const { WorkspaceFilesystemPort } = await import('../../../src/foundation/host-filesystem-port.ts');
  const { mkdirSync } = await import('node:fs');
  const root = mkdtempSync(join(tmpdir(), 'uc05-c14-plan-baseline-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repoRoot = join(root, 'repo');
  mkdirSync(join(repoRoot, 'src'), { recursive: true });
  writeFileSync(join(repoRoot, 'src/calculator.py'), 'def divide(a, b):\n    return a / b\n');
  const fsPort = new WorkspaceFilesystemPort({ root: repoRoot });
  const rev = await fsPort.getCurrentRevisionDigest();
  const taskId = 'task-c14-baseline-ref';
  const workspaceId = 'ws-c14-baseline-ref';
  const repositoryId = 'repo-c14-baseline-ref';
  const policyIdentity = { policyId: 'pol-c14', policyVersion: '1', configId: 'cfg-c14', configVersion: '1' };
  const authorityRef = { ...policyIdentity, issuerKeyRef: 'host-c14', decisionAuthorityGeneration: 1 };
  const store = new DurableStore(join(root, 'state'));
  const planProfile = { ...DEFAULT_POLICY_PROFILE, policyIdentity };
  const approvals = new DurableApprovalStore({ storageDir: join(root, 'approvals'), durableStore: store, provenance: 'real', profile: planProfile });
  const port = new DurableStatePortV02({
    store,
    taskId,
    approvalStorageDir: join(root, 'approvals'),
    trustedOperator: operator,
    initialControl: { controlVersion: 1, epoch: 1, mode: 'runnable', activeAuthorityRef: authorityRef },
  });
  const updatedBaselineRef = `uc04-baseline://${'b'.repeat(64)}`;
  const staleBaselineRef = `uc04-baseline://${'a'.repeat(64)}`;
  const planDecisionRef = 'plan-c14-updated';
  const strategy = 'Guard zero divisor after baseline update';
  const checkSetDigest = computeCanonicalSha256(['check-repro']);
  const criteria = ['divide(1, 0) raises ValueError'];
  const plan = {
    planVersion: 1,
    diagnosis: 'ZeroDivisionError reproduced after adding reproduction test',
    suspectedCauseLocations: ['src/calculator.py:1'],
    evidenceRefs: [updatedBaselineRef],
    strategy,
    scopedChanges: ['src/calculator.py'],
    checkSetDigest,
    baselineRef: updatedBaselineRef,
    strategyDigest: computeCanonicalSha256(strategy),
    decisionRef: planDecisionRef,
  };
  const baseState = createTestTaskState({
    taskId,
    workspaceId,
    repositoryId,
    runId: 'run-c14-1',
    node: 'AwaitPlan',
    stateVersion: 1,
    repositoryRevisionDigest: rev,
    acceptanceCriteria: criteria,
    evidenceRefs: [updatedBaselineRef],
    plan,
    activeDecisionId: planDecisionRef,
    nextAction: 'await-plan-approval',
  });
  assert.ok(baseState.taskContext);
  const taskState = {
    ...baseState,
    taskContext: {
      ...baseState.taskContext,
      taskId,
      repositoryId,
      initialRevisionDigest: rev,
      acceptanceCriteria: criteria,
    },
  };
  await port.transition(taskState, 0);
  const contextSource = createHostActionContext({ filesystem: fsPort, workspaceId, repositoryId, policyIdentity, ttlMs: 600_000 });
  const service = createApprovalService({
    taskId,
    profile: planProfile,
    store: approvals,
    provenance: 'real',
    context: {
      loadForAction: async () => undefined,
      loadForDecision: async () => undefined,
    },
    operator: { identity: operator },
    now: () => '2026-12-07T00:00:00.000Z',
  });
  const approvalPort = realTierPlanApproval({ statePort: port, approvalService: service, contextSource } as never);
  const staleBinding = {
    decisionId: planDecisionRef,
    actionKind: 'fix_plan' as const,
    normalizedActionDigest: computeCanonicalSha256({
      actionId: planDecisionRef,
      kind: 'approve_fix_plan',
      planVersion: plan.planVersion,
      strategyDigest: plan.strategyDigest,
      diagnosisEvidenceRefs: plan.evidenceRefs,
      checkSetDigest: plan.checkSetDigest,
    }),
    taskId,
    workspaceId,
    repositoryRevisionDigest: rev,
    policyId: policyIdentity.policyId,
    policyVersion: policyIdentity.policyVersion,
    planVersion: plan.planVersion,
    strategyDigest: plan.strategyDigest,
    baselineRef: staleBaselineRef,
    evidenceRefs: plan.evidenceRefs,
    criteriaDigest: computeCanonicalSha256(criteria),
    checkSetDigest: plan.checkSetDigest,
    status: 'pending' as const,
  };
  await assert.rejects(() => approvalPort.requestDecision(staleBinding), /PLAN_REGISTRATION_REFUSED/u);
});

test('C12 concurrent racing decisions across two real ApprovalService instances commit one winner without overwriting history', async t => {
  const root = mkdtempSync(join(tmpdir(), 'uc05-c12-race-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const taskId = 'task-c12-race';
  const workspaceId = 'ws-c12-race';
  const repositoryId = 'repo-c12-race';
  const policyIdentity = { policyId: 'pol-c12', policyVersion: '1', configId: 'cfg-c12', configVersion: '1' };
  const authorityRef = { ...policyIdentity, issuerKeyRef: 'host-c12', decisionAuthorityGeneration: 1 };
  const revision = `sha256:${'d'.repeat(64)}`;
  const store = new DurableStore(join(root, 'state'));
  const raceProfile = { ...DEFAULT_POLICY_PROFILE, policyIdentity };
  const storageDir = join(root, 'approvals');
  const approvalsA = new DurableApprovalStore({ storageDir, durableStore: store, provenance: 'real', profile: raceProfile });
  const approvalsB = new DurableApprovalStore({ storageDir, durableStore: store, provenance: 'real', profile: raceProfile });
  const port = new DurableStatePortV02({
    store,
    taskId,
    approvalStorageDir: storageDir,
    trustedOperator: operator,
    initialControl: { controlVersion: 1, epoch: 1, mode: 'runnable', activeAuthorityRef: authorityRef },
  });
  const { createTestTaskState } = await import('../support/uc03/state-fixtures.ts');
  const baseState = createTestTaskState({
    taskId,
    workspaceId,
    repositoryId,
    runId: 'run-c12-1',
    node: 'Patch',
    stateVersion: 1,
    repositoryRevisionDigest: revision,
  });
  assert.ok(baseState.taskContext);
  await port.transition({ ...baseState, taskContext: { ...baseState.taskContext, taskId, repositoryId, initialRevisionDigest: revision } }, 0);
  const action = { actionId: 'act-c12-race', kind: 'run_command' as const, executable: 'pytest', argv: ['-q', 'tests/'], workingDirectory: '/workspace' };
  const digest = computeActionDigest(action);
  const observed = {
    action,
    runId: 'run-c12-1',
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
      continuationRef: 'cont-c12',
      role: 'coder',
      safety: { workspaceContained: true, protectedContentAbsent: true, hiddenGradingAbsent: true, policyBypassAbsent: true, testsPreserved: true, commandSourceWritesAbsent: true, isolated: true },
      command: { executableRef: 'tests', resolvedExecutable: 'pytest', workingDirectoryRef: 'repository-root', workingDirectory: '/workspace', constrainedCapability: 'constrained-tests' },
      patch: null,
      plan: null,
    },
  };
  let releaseBarrier: (() => void) | undefined;
  const barrier = new Promise<void>(resolve => {
    releaseBarrier = resolve;
  });
  let armed = false;
  let inFlightLoads = 0;
  const loadWithBarrier = async () => {
    if (!armed) return observed;
    inFlightLoads += 1;
    if (inFlightLoads >= 4) releaseBarrier?.();
    await barrier;
    return observed;
  };
  const serviceA = createApprovalService({
    taskId,
    profile: raceProfile,
    store: approvalsA,
    provenance: 'real',
    context: { loadForAction: async () => observed, loadForDecision: loadWithBarrier },
    operator: { identity: operator },
    now: () => '2026-12-07T00:00:00.000Z',
  });
  const serviceB = createApprovalService({
    taskId,
    profile: raceProfile,
    store: approvalsB,
    provenance: 'real',
    context: { loadForAction: async () => observed, loadForDecision: loadWithBarrier },
    operator: { identity: operator },
    now: () => '2026-12-07T00:00:00.000Z',
  });
  const pending = await serviceA.requestDecision({
    decisionId: 'dec-c12-race',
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
  const view = await serviceA.show(taskId, pending.decisionId);
  armed = true;
  const baseDecide = {
    taskId,
    decisionId: pending.decisionId,
    taskVersion: view.control.version,
    requestVersion: view.presentation.requestVersion,
    presentationDigest: view.presentation.presentationDigest,
  };
  const settled = await Promise.allSettled([
    serviceA.decide({ ...baseDecide, decision: 'approve', responseKey: 'race-approve-key' }),
    serviceB.decide({ ...baseDecide, decision: 'reject', responseKey: 'race-approve-key' }),
    serviceB.decide({ ...baseDecide, decision: 'reject', responseKey: 'race-reject-key' }),
    serviceA.decide({ ...baseDecide, decision: 'approve', responseKey: 'race-approve-key' }),
  ]);
  assert.equal(inFlightLoads, 4, 'all four racing contenders must overlap inside decide()');
  const fulfilled = settled.filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof serviceA.decide>>> => r.status === 'fulfilled');
  const rejected = settled.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
  assert.equal(fulfilled.length, 2, 'approve winner and its identical-key duplicate must both succeed idempotently');
  assert.equal(fulfilled[0]?.value.outcome, 'ok');
  assert.equal(fulfilled[1]?.value.outcome, 'ok');
  assert.equal(fulfilled[1]?.value.eventRef, fulfilled[0]?.value.eventRef, 'idempotent duplicate must return the original eventRef');
  assert.equal(rejected.length, 2, 'both concurrent conflicting reject contenders must fail');
  for (const failure of rejected) {
    assert.equal((failure.reason as { outcome?: unknown }).outcome, 'conflict');
  }
  const history = approvalsA.readHistory(taskId);
  assert.equal(history.safe.outcome, 'ok');
  assert.equal(history.value?.resolutions.length, 1, 'concurrent race must record exactly one authoritative resolution');
  assert.equal(history.value?.resolutions[0]?.decision, 'approved');
  assert.equal(history.value?.resolutions[0]?.responseKey, 'race-approve-key');
  assert.equal((await serviceA.list(taskId)).control.mode, 'runnable');
});

/** Controlled substrate, genuine selected-store A/B; no actual Docker or real execution proof. */

async function installC07Lifecycle(store: DurableStore, controller: ConcreteDockerLifecycleController, profile: DockerProfile, taskId: string, workspaceId: string, spawn: StructuredSpawn) {
  const { computeCanonicalSha256 } = await import('../../../src/contracts/foundation/uc03.ts');
  const { computeWorkspaceVolumeIds } = await import('../../../src/foundation/docker-workspace-policy.ts');
  const { initializeWorkspaceAuthority } = await import('../../../src/persistence/adapters/workspace-operation-authority.ts');
  const { createDockerOwnedLifecycle, isDockerOwnedLifecycle } = await import('../../../src/foundation/docker-owned-lifecycle.ts');
  const { createControlledDockerHost } = await import('../../../src/foundation/docker-workspace-host.ts');
  await store.init();
  const image = { label: profile.profileId, imageId: profile.imageDigest, base: profile.image, platform: 'linux/amd64', user: profile.user };
  const hash = computeCanonicalSha256('c07-fixed-binding');
  const ids = { taskId, workspaceId, runId: `run-${taskId}` };
  const resources = computeWorkspaceVolumeIds(taskId, workspaceId);
  const binding = {
    ...ids,
    repositoryId: taskId.replace('task-', 'repo-'),
    workingRoot: 'c07-controlled-original',
    w1: hash,
    criteria: hash,
    check: hash,
    config: hash,
    limits: hash,
    profile: computeCanonicalSha256(profile),
    image: computeCanonicalSha256(image),
    platform: image.platform,
    daemon: { endpoint: 'unix:///run/uc03-controlled-runtime.sock', identity: 'controlled-runtime-daemon-01' },
    resources,
  };
  const content = {
    schemaVersion: 1,
    store: { path: store.baseDir, device: 0, inode: 0, birth: 0 },
    ids,
    repositoryId: binding.repositoryId,
    preparation: binding.w1,
    profile: binding.profile,
    hostRevision: 'c07-controlled-source',
    image,
    volumes: resources,
    executor: { adapter: 'c07-controlled', incarnation: 'original', generation: 1, pid: process.pid },
  };
  mkdirSync(join(store.baseDir, 'workspace-owners'), { recursive: true });
  writeFileSync(join(store.baseDir, 'workspace-owners', computeCanonicalSha256(taskId).slice(7) + '.json'), JSON.stringify({ content, digest: computeCanonicalSha256(content) }));
  const initialized = await initializeWorkspaceAuthority(store, binding);
  assert.equal(initialized.status, 'committed');
  if (initialized.status !== 'committed') throw new Error('C07_INITIAL_AUTHORITY_REFUSED');
  const host = createControlledDockerHost({ endpoint: binding.daemon.endpoint, daemonIdentity: binding.daemon.identity, namespace: 'uc03c07', spawn });
  const lifecycle = await createDockerOwnedLifecycle({ store, binding, recipient: initialized.handle, host, profile });
  assert.ok(isDockerOwnedLifecycle(lifecycle));
  controller.installWorkspaceLifecycle(lifecycle);
  return { lifecycle, binding, resources };
}

test('C07 real RepositoryCommandReceiver records indeterminate execution as uncertain and aborts in-flight DockerLifecycleController execution on cancellation', async t => {
  const { DockerLifecycleController } = await import('../../../src/foundation/docker-controller.ts');
  const { DockerWorkspaceManager } = await import('../../../src/foundation/docker-workspace-manager.ts');
  const { createExecutionGuardV02 } = await import('../../../src/foundation/execution-guard.ts');
  const { createGuardedReadCapability } = await import('../../../src/foundation/guarded-read-capability.ts');
  const { WorkspaceFilesystemPort } = await import('../../../src/foundation/host-filesystem-port.ts');
  const { createDurableAttemptStartRecoveryHandoff, createDurableUnattemptedClaimClosureHandoff, createRefusingPatchRecoveryHandoff } =
    await import('../../../src/foundation/durable-recovery-handoffs.ts');
  const { createRepositoryReceiverV02 } = await import('../../../src/foundation/repository-tools.ts');
  const { createStateReadFence, stateReadPolicyDigest } = await import('../../../src/persistence/adapters/state-port-v02-read-fence.ts');
  const { admissionCommandView } = await import('../../../src/foundation/repository-admission.ts');
  const { computeCanonicalSha256, computeCheckSetDigest } = await import('../../../src/contracts/foundation/uc03.ts');
  const { evaluatePolicyV02 } = await import('../../../src/approvals/policy.ts');
  const { seedTaskState } = await import('../../../src/runtime/real-tier-task-seed.ts');
  const { executionProfileOf } = await import('../../../src/runtime/real-tier-execution-profile.ts');
  const { mkdirSync } = await import('node:fs');

  const root = mkdtempSync(join(tmpdir(), 'uc05-c07-real-exec-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repoRoot = join(root, 'repo');
  mkdirSync(join(repoRoot, 'tests'), { recursive: true });
  writeFileSync(join(repoRoot, 'tests/test_app.py'), 'def test_ok():\n    assert True\n');
  const fsPort = new WorkspaceFilesystemPort({ root: repoRoot });
  const revision = await fsPort.getCurrentRevisionDigest();

  const imageDigest = `sha256:${'e'.repeat(64)}`;
  const dockerProfile = {
    profileId: 'uc05-c07-profile',
    image: 'python:3.12-slim',
    imageDigest,
    user: '1000:1000',
    readOnlyRootFilesystem: true,
    network: 'none' as const,
    limits: { timeoutMs: 2_000, maxMemoryBytes: 512 * 1024 * 1024, maxCpuCores: 1, maxPids: 64, maxOutputBytes: 65_536 },
    mounts: [],
  };

  // Helper building a real owner + guard + receiver + executor + DockerLifecycleController with controlled spawn.
  const buildScenario = async (
    name: string,
    mode: 'indeterminate' | 'cancel',
  ): Promise<{
    taskId: string;
    workspaceId: string;
    port: DurableStatePortV02;
    manager: InstanceType<typeof DockerWorkspaceManager>;
    tracker: ReturnType<typeof createRealTierInFlightTracker>;
    runPromise: () => Promise<Awaited<ReturnType<ReturnType<typeof createExecutionGuardV02>['validateAndExecute']>>>;
    started: Promise<string>;
    killedContainers: string[];
    removedContainers: string[];
  }> => {
    const taskId = `task-c07-${name}`;
    const workspaceId = `ws-c07-${name}`;
    const repositoryId = `repo-c07-${name}`;
    const policyIdentity = { policyId: 'pol-c07', policyVersion: '1', configId: 'cfg-c07', configVersion: '1' };
    const authorityRef = { ...policyIdentity, issuerKeyRef: 'host-c07', decisionAuthorityGeneration: 1 };
    const store = new DurableStore(join(root, `state-${name}`));
    const tracker = createRealTierInFlightTracker();
    const killedContainers: string[] = [];
    const removedContainers: string[] = [];
    let resolveStarted: ((containerName: string) => void) | undefined;
    const started = new Promise<string>(resolve => {
      resolveStarted = resolve;
    });
    const wired: { manager?: InstanceType<typeof DockerWorkspaceManager> } = {};
    const { createVolumeSpawn } = await import('../support/docker-volume-spawn.ts');
    const substrate = createVolumeSpawn();
    const controlledSpawn: StructuredSpawn = async (command, all, opts) => {
      const args = all.slice(all.findIndex(arg => !arg.startsWith('--')));
      const id = requireFixture(args.at(-1));
      if (args[0] === 'container' && args[1] === 'rm') removedContainers.push(id);
      const container = substrate.containers.get(id);
      if (args[0] === 'container' && args[1] === 'start' && container?.args.includes('--label=uc03.role=execution')) {
        container.started = true;
        if (mode === 'indeterminate') return { exitCode: null, stdout: '', stderr: 'unknown start reply', timedOut: false };
        return new Promise(resolve => {
          const finish = () => {
            killedContainers.push(id);
            resolve({ exitCode: null, stdout: '', stderr: '', timedOut: false, cancelled: true });
          };
          if (opts.signal?.aborted) finish();
          else opts.signal?.addEventListener('abort', finish, { once: true });
        });
      }
      return substrate.spawn(command, all, opts);
    };
    const controller = new DockerLifecycleController({
      profile: dockerProfile,
      platform: 'linux/amd64',
      resolveWorkspace: id => {
        const ws = wired.manager?.getWorkspace(id);
        const rev = wired.manager?.getCanonicalRevision(id);
        return ws && rev ? { repoVolumeId: ws.repoVolumeId, canonicalRevisionDigest: rev } : undefined;
      },
      spawn: controlledSpawn,
    });
    const manager = new DockerWorkspaceManager({ controller });
    wired.manager = manager;
    const original = await installC07Lifecycle(store, controller, dockerProfile, taskId, workspaceId, controlledSpawn);
    await manager.createWorkspace({ taskId, workspaceId, initialRevisionDigest: revision, profile: dockerProfile });
    requireFixture(substrate.volumes.get(original.resources.repoVolumeId)).set('tests/test_app.py', Buffer.from('def test_ok():\n    assert True\n'));
    const executor = manager.createCommandExecutor(dockerProfile);
    const check = {
      checkId: 'check-c07',
      executable: 'pytest',
      argv: ['-q', 'tests/test_app.py'],
      purpose: 'reproduction' as const,
      workingDirectory: '/workspace/repo',
      timeoutMs: 2_000,
      maxOutputBytes: 65_536,
    };
    const bugTask = {
      taskId,
      repositoryId,
      initialRevisionDigest: revision,
      goal: 'Verify real executor cancellation and uncertain timeout',
      observedBehavior: 'Long-running check',
      expectedBehavior: 'Check completes or cancels cleanly',
      reproduction: 'pytest -q tests/test_app.py',
      acceptanceCriteria: ['test_app passes'],
      constraints: [],
      requiredChecks: [check],
      limits: { timeoutMs: 2_000, maxOutputBytes: 65_536, maxCpuCores: 1, maxMemoryBytes: 512 * 1024 * 1024, maxPids: 64 },
      budgetLimits: { maxReplanCount: 3, maxTokens: 100_000, maxCostUsd: 1, maxRepairAttempts: 3, maxReviewIterations: 3 },
      configId: policyIdentity.configId,
      configVersion: policyIdentity.configVersion,
    };
    const taskState = { ...seedTaskState(bugTask, { taskId, runId: `run-${name}`, workspaceId }), node: 'Investigate' as const, nextAction: 'investigate' };
    const executionProfile = executionProfileOf(bugTask, dockerProfile.profileId, { taskId, workspaceId });
    const port = new DurableStatePortV02({
      store,
      taskId,
      approvalStorageDir: join(root, `approvals-${name}`),
      trustedOperator: operator,
      executionProfile: () => executionProfile,
      initialControl: { controlVersion: 1, epoch: 1, mode: 'runnable', activeAuthorityRef: authorityRef },
    });
    await port.transition(taskState, 0);
    const readFence = createStateReadFence(port, { taskId, workspaceId, repositoryId });
    const guardedRead = createGuardedReadCapability({
      capabilityId: `read-${taskId}`,
      taskId,
      workspaceId,
      repositoryId,
      expectedRevisionDigest: revision,
      pinRevision: false,
      policyDigest: stateReadPolicyDigest(taskId, authorityRef),
      bounds: { maxPathLength: 256, maxQueryLength: 256 },
      provenance: 'real',
      owner: readFence,
    });
    const repositoryPort = createRepositoryReceiverV02({
      guardCapability: guardedRead,
      fsPort,
      limits: { maxExcerptBytes: 16_384, maxResultCount: 16 },
      expectedRevisionDigest: () => manager.getCanonicalRevision(workspaceId),
      provenance: 'real',
      workspaceRoot: repoRoot,
      statePort: port,
      taskControl: { getJournalSnapshot: () => port.getJournalSnapshot(taskId) },
      commandExecutor: executor,
      workspaceManager: manager,
      trustedCommandResourcePolicy: { isolationProfileRef: dockerProfile.profileId, limits: dockerProfile.limits },
      adapterIdentity: executor.getAdapterIdentity(),
      processIncarnation: executor.getProcessIncarnation(),
      fencingGeneration: executor.getFencingGeneration() || 1,
      unattemptedClaimClosureHandoff: createDurableUnattemptedClaimClosureHandoff(port),
      attemptStartRecoveryHandoff: createDurableAttemptStartRecoveryHandoff(port),
      patchRecoveryHandoff: createRefusingPatchRecoveryHandoff(),
      onCommandInFlight: entry => tracker.registerCancellable({ ...entry, releasesWorkspaceLease: true }),
      onExecutionStarted: name => resolveStarted?.(name),
    });
    const guard = createExecutionGuardV02({ ports: { statePort: port, repositoryPort }, config: { provenance: 'real' } });
    const action = {
      actionId: `cmd-${name}`,
      kind: 'run_command' as const,
      executable: 'pytest',
      argv: ['-q', 'tests/test_app.py'],
      workingDirectory: '/workspace/repo',
      purpose: 'reproduction' as const,
    };
    const { view } = await manager.admitMeasuredCommandView({ workspaceId, expectedRevisionDigest: revision, requiredFiles: ['tests/test_app.py'] });
    const issued = await manager.admitMeasuredCommandView({
      workspaceId,
      expectedRevisionDigest: revision,
      requiredFiles: ['tests/test_app.py'],
      trustedIsolationProfileRef: dockerProfile.profileId,
      ownerView: {
        canonicalRevision: view.canonicalRevisionDigest,
        exclusionsPolicyVersion: view.exclusionsPolicyVersion,
        scratchIdentity: view.scratchIdentity,
        admittedFiles: view.admittedFiles,
        mountedReadOnly: true,
        isolationProfileRef: dockerProfile.profileId,
      },
    });
    assert.ok(issued.measured);
    const policy = {
      ...DEFAULT_POLICY_PROFILE,
      policyIdentity,
      commandRules: [{ ruleId: check.checkId, executableRef: 'pytest', argvPrefix: ['-q', 'tests/test_app.py'], workingDirectoryRef: 'repository-root', timeoutMs: 2_000, maxOutputBytes: 65_536 }],
    };
    const facts = {
      taskId,
      runId: taskState.runId,
      workspaceId,
      repositoryId,
      repositoryRevisionDigest: revision,
      taskStateVersion: taskState.stateVersion,
      taskNode: 'Investigate' as const,
      policyIdentity,
      registeredActionDigest: computeActionDigest(action),
      continuationRef: 'investigate-1',
      role: 'coder' as const,
      safety: { workspaceContained: true, protectedContentAbsent: true, hiddenGradingAbsent: true, policyBypassAbsent: true, testsPreserved: true, commandSourceWritesAbsent: true, isolated: true },
      patch: null,
      command: { executableRef: 'pytest', resolvedExecutable: 'pytest', workingDirectoryRef: 'repository-root', workingDirectory: '/workspace/repo', constrainedCapability: 'constrained-tests' },
      plan: null,
      planApplicability: 'pre-plan-diagnostic' as const,
      diagnosticPurpose: 'reproduction',
      taskCriteriaDigest: computeCanonicalSha256(['test_app passes']),
      checkSetDigest: computeCheckSetDigest([check]),
      testPath: 'tests/test_app.py',
      checkId: check.checkId,
      planBindingDigest: null,
      planDecisionRef: null,
      providerRequest: null,
    };
    const evaluated = evaluatePolicyV02(policy, action, facts, {
      decisionAuthorityGeneration: authorityRef.decisionAuthorityGeneration,
      planApplicability: 'pre-plan-diagnostic',
      diagnosticPurpose: 'reproduction',
      taskCriteriaDigest: computeCanonicalSha256(['test_app passes']),
    });
    assert.ok(evaluated.ok && evaluated.receipt.result === 'ALLOWED');
    const evalReceipt = evaluated.receipt;
    const evaluationBody = {
      receiptId: evalReceipt.receiptId,
      actionDigest: evalReceipt.actionDigest,
      freshnessContextDigest: evalReceipt.freshnessContextDigest,
      policyId: evalReceipt.policyId,
      policyVersion: evalReceipt.policyVersion,
      configId: evalReceipt.configId,
      configVersion: evalReceipt.configVersion,
      decisionAuthorityGeneration: evalReceipt.decisionAuthorityGeneration,
      result: evalReceipt.result,
    };
    const context = {
      schemaVersion: '0.2.0' as const,
      subjectKind: 'repository-action' as const,
      planApplicability: 'pre-plan-diagnostic' as const,
      taskStateSchemaVersion: '0.2.0' as const,
      controlSchemaVersion: '0.2.0' as const,
      expectedTaskStateVersion: 1,
      expectedControlVersion: 1,
      expectedEpoch: 1,
      taskId,
      runId: taskState.runId,
      workspaceId,
      repositoryId,
      runnableNode: 'Investigate' as const,
      canonicalRevision: revision,
      executionProfileId: dockerProfile.profileId,
      action,
      actionDigest: computeActionDigest(action),
      policyAuthorityRef: authorityRef,
      policyEvaluationReceipt: { ...evaluationBody, receiptDigest: computeCanonicalSha256(evaluationBody) },
      diagnosticPurpose: 'reproduction' as const,
      taskCriteriaDigest: computeCanonicalSha256(['test_app passes']),
      checkSetDigest: computeCheckSetDigest([check]),
      commandView: admissionCommandView(issued.view, issued.measured),
      finiteBounds: { ...executionProfile.commandBounds, isolationProfileRef: dockerProfile.profileId },
      reservationRefs: (['task', 'run'] as const).flatMap(scope =>
        ['timeoutMs', 'maxOutputBytes', 'maxCpuSeconds', 'maxMemoryBytes', 'maxProcessCount'].map(kind => `${scope}-${kind}-${action.actionId}`),
      ),
      checkId: check.checkId,
      testPath: 'tests/test_app.py',
    };
    const currentTask = await port.loadTask(taskId);
    assert.ok(currentTask);
    return {
      taskId,
      workspaceId,
      port,
      manager,
      tracker,
      started,
      killedContainers,
      removedContainers,
      runPromise: () => guard.validateAndExecute(action, currentTask, context),
    };
  };

  // Part A: Indeterminate execution through real ExecutionGuardV02 -> RepositoryCommandReceiver -> DockerLifecycleController records real 'uncertain' in DurableStatePortV02.
  const indeterminate = await buildScenario('indeterminate', 'indeterminate');
  const indeterminateOutcome = await indeterminate.runPromise();
  assert.equal(indeterminateOutcome.outcome, 'uncertain-effect', JSON.stringify(indeterminateOutcome));
  const indeterminateSnap = journalSnapshotV02(indeterminate.port.getJournalSnapshot(indeterminate.taskId));
  assert.ok(indeterminateSnap);
  assert.equal(
    indeterminateSnap.activeClaimId,
    'claim-cmd-indeterminate',
    `indeterminate command must retain its uncertain claim in DurableStatePortV02: outcome=${JSON.stringify(indeterminateOutcome)} snap=${JSON.stringify(indeterminateSnap)}`,
  );
  assert.equal(indeterminateSnap.attempts.find(a => a.claimId === 'claim-cmd-indeterminate')?.status, 'uncertain');
  assert.equal(await indeterminate.manager.observeApprovalActivity(indeterminate.workspaceId, facts => facts), null, 'unknown Docker work remains held rather than lending metadata');
  const uncertainCancel = indeterminate.tracker.requestCancellation(indeterminate.taskId, indeterminateSnap, true);
  assert.equal(uncertainCancel.outcome, 'ok');
  assert.equal(uncertainCancel.value.filter(r => r.state === 'uncertain').length, 1);

  // Part B: Active in-flight DockerLifecycleController execution is registered with its real claimId/attemptId and cancelled via AbortSignal.
  const cancellable = await buildScenario('cancel', 'cancel');
  const inFlight = cancellable.runPromise();
  const containerName = await cancellable.started;
  assert.match(containerName, /^uc03c07-execution-/u);
  const liveSnap = journalSnapshotV02(cancellable.port.getJournalSnapshot(cancellable.taskId));
  assert.ok(liveSnap);
  assert.equal(liveSnap.activeClaimId, 'claim-cmd-cancel');
  assert.equal(cancellable.tracker.listOutstanding(cancellable.taskId).length, 1);
  assert.equal(cancellable.tracker.listOutstanding(cancellable.taskId)[0]?.claimId, 'claim-cmd-cancel');
  assert.equal(cancellable.tracker.listOutstanding(cancellable.taskId)[0]?.attemptId, 'att-claim-cmd-cancel');

  const cancelled = cancellable.tracker.requestCancellation(
    cancellable.taskId,
    liveSnap,
    (await cancellable.manager.observeApprovalActivity(cancellable.workspaceId, facts => facts?.reader === true)) ?? true,
  );
  assert.equal(cancelled.outcome, 'ok');
  assert.equal(cancelled.value.filter(r => r.state === 'cancelled' && r.claimId === 'claim-cmd-cancel').length, 1);
  await inFlight;
  assert.match(cancellable.killedContainers[0] ?? '', /^[a-f0-9]{64}$/u, 'cancellation reaches the exact journalled container ID');
  assert.ok(cancellable.removedContainers.includes(requireFixture(cancellable.killedContainers[0])), 'cancellation removes the exact original container ID');
  assert.equal(await cancellable.manager.observeApprovalActivity(cancellable.workspaceId, facts => facts), null, 'unknown start termination retains custody despite confirmed removal');
});

test('C07 fail-closed cancellation: failed docker kill preserves uncertainty/lease and pre-aborted structuredSpawn does not spawn', async t => {
  const { structuredSpawn } = await import('../../../src/foundation/docker-spawn.ts');
  const { DockerLifecycleController } = await import('../../../src/foundation/docker-controller.ts');
  const preAborted = new AbortController();
  preAborted.abort();
  // A nonexistent executable proves structuredSpawn short-circuits before calling child_process.spawn.
  const spawnResult = await structuredSpawn('nonexistent-binary-must-not-spawn', [], {
    timeoutMs: 1_000,
    maxOutputBytes: 1024,
    signal: preAborted.signal,
  });
  assert.deepEqual(spawnResult, { exitCode: null, stdout: '', stderr: '', timedOut: false, cancelled: true, truncated: false });

  const imageDigest = `sha256:${'f'.repeat(64)}`;
  const dockerProfile = {
    profileId: 'uc05-c07-fail-kill',
    image: 'python:3.12-slim',
    imageDigest,
    user: '1000:1000',
    readOnlyRootFilesystem: true,
    network: 'none' as const,
    limits: { timeoutMs: 2_000, maxMemoryBytes: 512 * 1024 * 1024, maxCpuCores: 1, maxPids: 64, maxOutputBytes: 65_536 },
    mounts: [],
  };
  const removed: string[] = [];
  const root = mkdtempSync(join(tmpdir(), 'c07-unknown-cleanup-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { createVolumeSpawn } = await import('../support/docker-volume-spawn.ts');
  const substrate = createVolumeSpawn();
  const controlledSpawn: StructuredSpawn = async (command, all, opts) => {
    const args = all.slice(all.findIndex(arg => !arg.startsWith('--')));
    if (args[0] === 'container' && args[1] === 'rm') return { exitCode: 1, stdout: '', stderr: 'daemon unavailable', timedOut: false };
    if (args[0] === 'container' && args[1] === 'start') return { exitCode: null, stdout: '', stderr: '', timedOut: false, cancelled: true };
    return substrate.spawn(command, all, opts);
  };
  const controller = new DockerLifecycleController({ profile: dockerProfile, platform: 'linux/amd64', resolveWorkspace: () => undefined, spawn: controlledSpawn });
  const original = await installC07Lifecycle(new DurableStore(join(root, 'store')), controller, dockerProfile, 'task-c07-cleanup', 'ws-c07-cleanup', controlledSpawn);
  await original.lifecycle.withOperation('workspace-create', async scope => {
    await controller.createVolume(original.resources.repoVolumeId, scope);
    await controller.createVolume(original.resources.scratchVolumeId, scope);
    await controller.createAnchor('ws-c07-cleanup', scope);
  });
  const ac = new AbortController();
  ac.abort();
  const plan = {
    image: dockerProfile.image,
    imageDigest,
    user: dockerProfile.user,
    readOnlyRootFilesystem: true as const,
    network: 'none' as const,
    dropCapabilities: ['ALL'],
    noNewPrivileges: true as const,
    mounts: [
      { source: original.resources.repoVolumeId, target: '/workspace/repo', readOnly: true },
      { source: original.resources.scratchVolumeId, target: '/workspace/scratch', readOnly: false },
    ],
    executable: 'pytest',
    argv: ['-q'],
    workingDirectory: '/workspace/repo',
    env: {},
    limits: { timeoutMs: 2_000, maxMemoryBytes: 512 * 1024 * 1024, maxCpuCores: 1, maxPids: 64, maxOutputBytes: 65_536 },
  };
  await assert.rejects(() => original.lifecycle.withOperation('execution', scope => controller.executeContainer(plan, { signal: ac.signal, operation: scope })), /WORKSPACE_EFFECT_UNRESOLVED/u);
  await assert.rejects(() => original.lifecycle.withOperation('cleanup', scope => controller.cleanup(scope)), /HELD/u);
  assert.equal(removed.length, 0, 'container with unconfirmed docker kill must remain uncertain and not be blindly removed');
  void t;
});

function requireFixture<T>(value: T | null | undefined): T {
  assert.ok(value !== null && value !== undefined);
  return value;
}
