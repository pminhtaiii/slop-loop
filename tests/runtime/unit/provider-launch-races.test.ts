import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { journalSnapshotV02 } from '../../../src/approvals/control-v02.ts';
import { computeAttemptOutcomeDigest, type ExecutorIdentityV02, type ProviderAdmissionContextV02, type TaskState } from '../../../src/contracts/foundation/uc03.ts';
import { buildPossibleLaunchEvidenceRef } from '../../../src/contracts/foundation/uc03/v02/provider-launch-evidence.ts';
import { createDeepSeekTransport, type DeepSeekPricing } from '../../../src/foundation/deepseek-transport.ts';
import { computeContextDigest, type HostModelTransport } from '../../../src/foundation/model.ts';
import { buildProviderOutcomeReceipt, HostModelPortV02 } from '../../../src/foundation/model-v02.ts';
import { DurableStatePortV02, NEUTRAL_OUTCOME_RECORD_RESULT_V02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import { authorityFor } from '../../../src/persistence/adapters/state-port-v02-admission.ts';
import { CorruptRecordError, StatePortStore } from '../../../src/persistence/adapters/state-port-v02-storage.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { MemoryStatePortV02 } from '../support/uc03/memory-state.ts';
import { createFixtureSourceEvidence } from '../support/uc03/port-fixtures.ts';
import { createTestAdmissionTaskStateV02, createTestProviderAdmissionContextV02, createTestProviderRequest, createTestUncertainReconciliationReceiptV02 } from '../support/uc03/state-fixtures.ts';

const ENDPOINT = 'https://api.deepseek.com/anthropic/v1/messages';
const API_KEY = 'sk-host-only-provider-races-key-012345';
const PRICING: DeepSeekPricing = { inputRate: 1, outputRate: 1, cacheRate: 1, overheadRate: 0, denominator: 1 };
const CODER_PROPOSAL_TEXT =
  '{"kind":"propose-plan","proposalId":"prop-race-1","diagnosis":"Zero division","strategy":"Guard zero","suspectedLocations":["src/calculator.py"],"scopedPaths":["src/calculator.py"],"evidenceRefs":["src/calculator.py"]}';

function makeActor(suffix: string): Omit<ExecutorIdentityV02, 'payloadDigest'> {
  return {
    adapterIdentity: `adapter-race-${suffix}`,
    processIncarnation: `proc-race-${suffix}`,
    fencingGeneration: 1,
  };
}

function makeProviderFixture(seq: number, overrides: { controlVersion?: number; epoch?: number; requestIdSuffix?: string } = {}) {
  const suffix = overrides.requestIdSuffix ?? String(seq);
  const providerRequestId = `req-race-${suffix}`;
  const taskId = `task-race-${seq}`;
  const runId = `run-race-${seq}`;
  const controlVersion = overrides.controlVersion ?? 2;
  const epoch = overrides.epoch ?? 1;
  const draft = createTestProviderRequest({
    providerRequestId,
    taskId,
    runId,
    role: 'coder',
    purpose: 'propose-plan',
    reservationRef: `res-${providerRequestId}`,
  });
  const seed = createTestProviderAdmissionContextV02({
    providerRequest: draft,
    taskId,
    runId,
    expectedControlVersion: controlVersion,
    expectedEpoch: epoch,
  });
  const state: TaskState = createTestAdmissionTaskStateV02(seed);
  const evidence = [createFixtureSourceEvidence({ revisionDigest: state.repositoryRevisionDigest })];
  const request = createTestProviderRequest({
    ...seed.providerRequest,
    contextDigest: computeContextDigest(state, evidence),
  });
  const admission: ProviderAdmissionContextV02 = createTestProviderAdmissionContextV02({
    providerRequest: request,
    taskId,
    runId,
    expectedControlVersion: controlVersion,
    expectedEpoch: epoch,
  });
  return { state, evidence, request, admission };
}

async function createTwinPorts(admission: ProviderAdmissionContextV02, initialState: TaskState) {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-launch-races-'));
  const authorityRef = authorityFor(admission);
  const memory = new MemoryStatePortV02({
    initialTaskState: initialState,
    initialControlVersion: admission.expectedControlVersion,
    initialEpoch: admission.expectedEpoch,
    initialAuthorityRef: authorityRef,
  });
  const store = new DurableStore(baseDir);
  await store.init();
  const durable = new DurableStatePortV02({
    store,
    taskId: admission.taskId,
    initialControl: {
      controlVersion: admission.expectedControlVersion,
      epoch: admission.expectedEpoch,
      activeAuthorityRef: authorityRef,
    },
  });
  await durable.transition(initialState, 0);
  return { baseDir, store, memory, durable };
}

test('R2-ASYNC: awaits unawaited confirmLaunch delayed success before classifying and persisting dispatched state', async () => {
  const { state, evidence, request, admission } = makeProviderFixture(1);
  const { baseDir, store, durable } = await createTwinPorts(admission, state);
  try {
    const actor = makeActor('async-delayed-ok');
    let confirmStarted = false;
    let confirmSettled = false;
    let confirmCalls = 0;
    const originalConfirm = durable.confirmDispatch.bind(durable);
    durable.confirmDispatch = async req => {
      confirmCalls += 1;
      confirmStarted = true;
      await new Promise(resolve => setTimeout(resolve, 25));
      const res = await originalConfirm(req);
      confirmSettled = true;
      return res;
    };

    const transport: HostModelTransport = {
      async execute(_payload, options) {
        // Deliberately invoke confirmLaunch WITHOUT awaiting it, then return immediately.
        void options?.confirmLaunch?.();
        return {
          proposal: { proposalId: 'prop-delayed-ok', content: CODER_PROPOSAL_TEXT },
          observedUsage: { inputTokens: 80, outputTokens: 20, billableTokens: 100, costUsd: 0.002 },
        };
      },
    };
    const port = new HostModelPortV02({
      transport,
      statePort: durable,
      executorIdentity: actor,
      currentExecutorIdentity: () => actor,
      currentDispatchAuthority: () => true,
    });

    const result = await port.propose(state, evidence, request, admission);
    assert.equal(confirmStarted, true);
    assert.equal(confirmSettled, true, 'host must await started confirmation before returning');
    assert.equal(confirmCalls, 1);
    assert.equal(result.outcome, 'observed');

    const rawStore = new StatePortStore(store, admission.taskId);
    const claimId = `claim-${request.providerRequestId}`;
    const attemptId = `att-${claimId}`;
    const storedClaim = await rawStore.readClaim(admission.taskId, claimId);
    const storedAttempt = await rawStore.readAttempt(admission.taskId, attemptId);
    assert.equal(storedClaim?.status, 'settled');
    assert.equal(storedClaim?.dispatchConfirmed, true, 'delayed confirmDispatch fact must be persisted');
    assert.equal(storedAttempt?.dispatchConfirmed, true);
    const snap = journalSnapshotV02(durable.getJournalSnapshot(admission.taskId));
    assert.equal(snap?.controlVersion, admission.expectedControlVersion + 4, 'claim(+1) + begin(+1) + confirm(+1) + outcome(+1)');
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('R2-ASYNC: awaits unawaited confirmLaunch delayed failure and blocks post-settlement duplicate/late callback calls', async () => {
  const { state, evidence, request, admission } = makeProviderFixture(2);
  const { baseDir, store, durable } = await createTwinPorts(admission, state);
  try {
    const actor = makeActor('async-delayed-fail');
    let confirmCalls = 0;
    let confirmSettled = false;
    durable.confirmDispatch = async req => {
      confirmCalls += 1;
      await new Promise(resolve => setTimeout(resolve, 25));
      confirmSettled = true;
      return { outcome: 'refused', claimId: req.claimId, attemptId: req.attemptId };
    };

    let savedConfirmLaunch: (() => Promise<boolean> | boolean) | undefined;
    let duplicateReturn: Promise<boolean> | boolean | undefined;
    const transport: HostModelTransport = {
      async execute(_payload, options) {
        savedConfirmLaunch = options?.confirmLaunch;
        // Fire without awaiting + duplicate unawaited invocation.
        void options?.confirmLaunch?.();
        duplicateReturn = options?.confirmLaunch?.();
        return {
          proposal: { proposalId: 'prop-delayed-fail', content: CODER_PROPOSAL_TEXT },
          observedUsage: { inputTokens: 85, outputTokens: 20, billableTokens: 105, costUsd: 0.0025 },
        };
      },
    };
    const port = new HostModelPortV02({
      transport,
      statePort: durable,
      executorIdentity: actor,
      currentExecutorIdentity: () => actor,
      currentDispatchAuthority: () => true,
    });

    const result = await port.propose(state, evidence, request, admission);
    assert.equal(confirmSettled, true, 'host must await started failing confirmation before classifying');
    assert.equal(confirmCalls, 1, 'duplicate call during execution cannot call confirmDispatch twice');
    assert.equal(await duplicateReturn, false);
    assert.equal(result.outcome, 'uncertain', 'failed delayed confirmation suppresses proposal');
    assert.equal(result.result, undefined);

    const rawStore = new StatePortStore(store, admission.taskId);
    const controlBefore = await rawStore.readControl(admission.taskId, durable.controlSeed);
    const taskBefore = await durable.loadTask(admission.taskId);
    assert.equal(taskBefore?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'tokens')?.consumed, 105);
    assert.equal(taskBefore?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'cost')?.consumed, 0.0025);

    // Late post-settlement callback invocation must be closed and perform zero state writes.
    assert.ok(savedConfirmLaunch);
    const lateResult = await savedConfirmLaunch();
    assert.equal(lateResult, false, 'post-settlement confirmLaunch call must fail closed');
    assert.equal(confirmCalls, 1, 'late confirmLaunch call cannot invoke statePort.confirmDispatch');
    assert.deepEqual(await rawStore.readControl(admission.taskId, durable.controlSeed), controlBefore);
    assert.deepEqual(await durable.loadTask(admission.taskId), taskBefore);
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('R2-ASYNC: post-settlement confirmLaunch on unused callback path cannot mutate state', async () => {
  const { state, evidence, request, admission } = makeProviderFixture(3);
  const { baseDir, store, durable } = await createTwinPorts(admission, state);
  try {
    const actor = makeActor('unused-then-late');
    let confirmCalls = 0;
    const origConfirm = durable.confirmDispatch.bind(durable);
    durable.confirmDispatch = async req => {
      confirmCalls += 1;
      return origConfirm(req);
    };

    let leakedConfirmLaunch: (() => Promise<boolean> | boolean) | undefined;
    const transport: HostModelTransport = {
      async execute(_payload, options) {
        leakedConfirmLaunch = options?.confirmLaunch;
        return { outcome: 'uncertain', reason: 'SOCKET_HANGUP' };
      },
    };
    const port = new HostModelPortV02({
      transport,
      statePort: durable,
      executorIdentity: actor,
      currentExecutorIdentity: () => actor,
      currentDispatchAuthority: () => true,
    });

    const result = await port.propose(state, evidence, request, admission);
    assert.equal(result.outcome, 'uncertain');
    assert.equal(confirmCalls, 0);

    const rawStore = new StatePortStore(store, admission.taskId);
    const controlBefore = await rawStore.readControl(admission.taskId, durable.controlSeed);
    assert.ok(leakedConfirmLaunch);
    assert.equal(await leakedConfirmLaunch(), false);
    assert.equal(confirmCalls, 0, 'late call after transport settlement cannot trigger confirmDispatch');
    assert.deepEqual(await rawStore.readControl(admission.taskId, durable.controlSeed), controlBefore);
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('R2-POSSIBLE-LAUNCH: failed confirmDispatch before any journal write with actual fetch sent blocks proven-not-dispatched across record, reopen, and replay', async () => {
  for (const mode of ['refused', 'throw-precommit'] as const) {
    const { state, evidence, request, admission } = makeProviderFixture(mode === 'refused' ? 10 : 11);
    const { baseDir, store, memory, durable } = await createTwinPorts(admission, state);
    try {
      for (const [label, statePort] of [
        ['memory', memory],
        ['durable', durable],
      ] as const) {
        const actor = makeActor(`prewrite-${mode}-${label}`);
        let fetchCalls = 0;
        let confirmCalls = 0;
        statePort.confirmDispatch = async req => {
          confirmCalls += 1;
          if (mode === 'throw-precommit') throw new Error('PREWRITE_CONFIRM_RPC_DOWN');
          return { outcome: 'refused', claimId: req.claimId, attemptId: req.attemptId };
        };
        const transport = createDeepSeekTransport({
          endpoint: ENDPOINT,
          apiKey: API_KEY,
          pricing: PRICING,
          fetch: async () => {
            fetchCalls += 1;
            return new Response('{"error":"downstream"}', { status: 503 });
          },
        });
        const port = new HostModelPortV02({
          transport,
          statePort,
          executorIdentity: actor,
          currentExecutorIdentity: () => actor,
          currentDispatchAuthority: () => true,
        });

        const res = await port.propose(state, evidence, request, admission);
        assert.equal(res.outcome, 'uncertain', `${label}/${mode}`);
        assert.equal(fetchCalls, 1, `${label}/${mode}: actual fetch ran once`);
        assert.equal(confirmCalls, 1);

        assert.equal(await statePort.setTaskControl(admission.taskId, 'paused', `pause-${mode}-${label}`), true);
        const claimId = `claim-${request.providerRequestId}`;
        const attemptId = `att-${claimId}`;
        const fullActor = { ...actor, payloadDigest: admission.requestContentDigest };
        const fence = await statePort.fenceAttemptRecipient(claimId, fullActor);
        assert.ok(fence);

        const open = await statePort.readOpenOutcome(attemptId);
        assert.ok(open);

        const reopened = statePort instanceof DurableStatePortV02 ? new DurableStatePortV02({ store: new DurableStore(store.baseDir), taskId: admission.taskId }) : statePort;
        const taskBefore = await reopened.loadTask(admission.taskId);
        const snapBefore = reopened instanceof DurableStatePortV02 ? journalSnapshotV02(reopened.getJournalSnapshot(admission.taskId)) : reopened.getJournalSnapshot();
        assert.ok(taskBefore && snapBefore);

        const recon = createTestUncertainReconciliationReceiptV02(open.outcome, open.claim, open.attempt, admission, {
          disposition: 'proven-not-dispatched',
          fencedRecipientIdentity: fence.recipientIdentity,
          fencingGeneration: fence.fencingGeneration,
          fencingProof: fence.proofRef,
          adapterEvidenceRefs: fence.adapterEvidenceRefs,
          evidenceRefs: [...fence.adapterEvidenceRefs, fence.proofRef],
          expectedCurrentTaskStateVersion: taskBefore.stateVersion,
          expectedCurrentControlVersion: snapBefore.controlVersion,
        });

        // Normal reconciliation must refuse releasing reservation.
        assert.deepEqual(await reopened.reconcileUncertain(recon), { outcome: 'conflict', receiptId: recon.reconciliationId }, `${label}/${mode}: self-fence cannot release possibly launched work`);

        // Pre-written reconciliation replay must also refuse.
        if (reopened instanceof DurableStatePortV02) {
          const rawStore = new StatePortStore(store, admission.taskId);
          await rawStore.writeJson(rawStore.statePath(admission.taskId, `recon-${recon.reconciliationId}.json`), recon);
          assert.deepEqual(
            await reopened.reconcileUncertain(recon),
            { outcome: 'conflict', receiptId: recon.reconciliationId },
            `${label}/${mode}: replay must refuse releasing possibly launched work`,
          );
        }

        const taskAfter = await reopened.loadTask(admission.taskId);
        assert.deepEqual(taskAfter?.budgetLedgers, taskBefore.budgetLedgers, `${label}/${mode}: reservations kept`);
        assert.equal(taskAfter?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'tokens')?.reservations.length, 1);
        assert.equal(taskAfter?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'cost')?.reservations.length, 1);
      }
    } finally {
      rmSync(baseDir, { recursive: true, force: true });
    }
  }
});

test('R2-POSSIBLE-LAUNCH: omitted confirmLaunch callback with uncertain outcome blocks proven-not-dispatched across reopen and replay', async () => {
  const { state, evidence, request, admission } = makeProviderFixture(12);
  const { baseDir, store, memory, durable } = await createTwinPorts(admission, state);
  try {
    for (const [label, statePort] of [
      ['memory', memory],
      ['durable', durable],
    ] as const) {
      const actor = makeActor(`missing-cb-${label}`);
      let confirmCalls = 0;
      const origConfirm = statePort.confirmDispatch.bind(statePort);
      statePort.confirmDispatch = async req => {
        confirmCalls += 1;
        return origConfirm(req);
      };
      const transport: HostModelTransport = {
        async execute() {
          // Never calls options.confirmLaunch; could have sent before failing.
          throw new Error('UNKNOWN_TRANSPORT_DROP');
        },
      };
      const port = new HostModelPortV02({
        transport,
        statePort,
        executorIdentity: actor,
        currentExecutorIdentity: () => actor,
        currentDispatchAuthority: () => true,
      });

      const res = await port.propose(state, evidence, request, admission);
      assert.equal(res.outcome, 'uncertain');
      assert.equal(confirmCalls, 0);

      assert.equal(await statePort.setTaskControl(admission.taskId, 'paused', `pause-missing-cb-${label}`), true);
      const claimId = `claim-${request.providerRequestId}`;
      const attemptId = `att-${claimId}`;
      const fullActor = { ...actor, payloadDigest: admission.requestContentDigest };
      const fence = await statePort.fenceAttemptRecipient(claimId, fullActor);
      assert.ok(fence);
      const open = await statePort.readOpenOutcome(attemptId);
      assert.ok(open);

      const reopened = statePort instanceof DurableStatePortV02 ? new DurableStatePortV02({ store: new DurableStore(store.baseDir), taskId: admission.taskId }) : statePort;
      const taskBefore = await reopened.loadTask(admission.taskId);
      const snapBefore = reopened instanceof DurableStatePortV02 ? journalSnapshotV02(reopened.getJournalSnapshot(admission.taskId)) : reopened.getJournalSnapshot();
      assert.ok(taskBefore && snapBefore);

      const recon = createTestUncertainReconciliationReceiptV02(open.outcome, open.claim, open.attempt, admission, {
        disposition: 'proven-not-dispatched',
        fencedRecipientIdentity: fence.recipientIdentity,
        fencingGeneration: fence.fencingGeneration,
        fencingProof: fence.proofRef,
        adapterEvidenceRefs: fence.adapterEvidenceRefs,
        evidenceRefs: [...fence.adapterEvidenceRefs, fence.proofRef],
        expectedCurrentTaskStateVersion: taskBefore.stateVersion,
        expectedCurrentControlVersion: snapBefore.controlVersion,
      });

      assert.deepEqual(await reopened.reconcileUncertain(recon), { outcome: 'conflict', receiptId: recon.reconciliationId });
      if (reopened instanceof DurableStatePortV02) {
        const rawStore = new StatePortStore(store, admission.taskId);
        await rawStore.writeJson(rawStore.statePath(admission.taskId, `recon-${recon.reconciliationId}.json`), recon);
        assert.deepEqual(await reopened.reconcileUncertain(recon), { outcome: 'conflict', receiptId: recon.reconciliationId });
      }
      assert.equal((await reopened.loadTask(admission.taskId))?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'tokens')?.reservations.length, 1);
    }
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('R2-POSSIBLE-LAUNCH: genuine fenced-before-transport never-sent control still releases and allows a fresh runnable request', async () => {
  const { state, evidence, request, admission } = makeProviderFixture(13);
  const { baseDir, store, memory, durable } = await createTwinPorts(admission, state);
  try {
    for (const [label, statePort] of [
      ['memory', memory],
      ['durable', durable],
    ] as const) {
      const actor = makeActor(`presend-${label}`);
      let fetchCalls = 0;
      const transport = createDeepSeekTransport({
        endpoint: ENDPOINT,
        apiKey: API_KEY,
        pricing: PRICING,
        fetch: async () => {
          fetchCalls += 1;
          return new Response(
            JSON.stringify({
              id: `msg-fresh-${label}`,
              type: 'message',
              role: 'assistant',
              model: 'deepseek-v4.1',
              content: [{ type: 'text', text: CODER_PROPOSAL_TEXT }],
              stop_reason: 'end_turn',
              usage: { input_tokens: 40, output_tokens: 10 },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        },
      });
      const fencedPort = new HostModelPortV02({
        transport,
        statePort,
        executorIdentity: actor,
        currentExecutorIdentity: () => actor,
        currentDispatchAuthority: () => false,
      });

      const denied = await fencedPort.propose(state, evidence, request, admission);
      assert.equal(denied.outcome, 'denied');
      assert.equal(denied.reason, 'FENCED_EXECUTOR');
      assert.equal(fetchCalls, 0);

      assert.equal(await statePort.setTaskControl(admission.taskId, 'paused', `pause-presend-${label}`), true);
      const claimId = `claim-${request.providerRequestId}`;
      const attemptId = `att-${claimId}`;
      const fence = await statePort.fenceAttemptRecipient(claimId, { ...actor, payloadDigest: admission.requestContentDigest });
      assert.ok(fence);
      const open = await statePort.readOpenOutcome(attemptId);
      assert.ok(open);

      const reopened = statePort instanceof DurableStatePortV02 ? new DurableStatePortV02({ store: new DurableStore(store.baseDir), taskId: admission.taskId }) : statePort;
      const taskBefore = await reopened.loadTask(admission.taskId);
      const snapBefore = reopened instanceof DurableStatePortV02 ? journalSnapshotV02(reopened.getJournalSnapshot(admission.taskId)) : reopened.getJournalSnapshot();
      assert.ok(taskBefore && snapBefore);

      const recon = createTestUncertainReconciliationReceiptV02(open.outcome, open.claim, open.attempt, admission, {
        disposition: 'proven-not-dispatched',
        fencedRecipientIdentity: fence.recipientIdentity,
        fencingGeneration: fence.fencingGeneration,
        fencingProof: fence.proofRef,
        adapterEvidenceRefs: fence.adapterEvidenceRefs,
        evidenceRefs: [...fence.adapterEvidenceRefs, fence.proofRef],
        expectedCurrentTaskStateVersion: taskBefore.stateVersion,
        expectedCurrentControlVersion: snapBefore.controlVersion,
      });
      assert.deepEqual(await reopened.reconcileUncertain(recon), { outcome: 'settled', receiptId: recon.reconciliationId });
      const releasedTask = await reopened.loadTask(admission.taskId);
      assert.deepEqual(releasedTask?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'tokens')?.reservations, []);
      assert.deepEqual(releasedTask?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'cost')?.reservations, []);

      // Actual runnable admission control after releasing never-sent work.
      assert.equal(await reopened.setTaskControl(admission.taskId, 'runnable', `resume-presend-${label}`), true);
      const currentSnap = reopened instanceof DurableStatePortV02 ? journalSnapshotV02(reopened.getJournalSnapshot(admission.taskId)) : reopened.getJournalSnapshot();
      assert.ok(currentSnap);
      const fresh = makeProviderFixture(13, {
        controlVersion: currentSnap.controlVersion,
        epoch: currentSnap.epoch,
        requestIdSuffix: `13-fresh-${label}`,
      });
      const freshActor = { adapterIdentity: actor.adapterIdentity, processIncarnation: `proc-fresh-${label}`, fencingGeneration: fence.fencingGeneration + 1 };
      const runnablePort = new HostModelPortV02({
        transport,
        statePort: reopened,
        executorIdentity: freshActor,
        currentExecutorIdentity: () => freshActor,
        currentDispatchAuthority: () => true,
      });
      const ok = await runnablePort.propose(fresh.state, fresh.evidence, fresh.request, fresh.admission);
      assert.equal(ok.outcome, 'observed', `${label}: fresh runnable request succeeds after never-sent release`);
      assert.equal(fetchCalls, 1);
    }
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('R2-USAGE: failed confirmation with validated observedUsage charges tokens and cost once while withholding proposal', async () => {
  for (const transportShape of ['proposal-with-usage', 'uncertain-with-usage'] as const) {
    const { state, evidence, request, admission } = makeProviderFixture(transportShape === 'proposal-with-usage' ? 20 : 21);
    const { baseDir, store, durable } = await createTwinPorts(admission, state);
    try {
      const actor = makeActor(`usage-${transportShape}`);
      durable.confirmDispatch = async req => ({ outcome: 'refused', claimId: req.claimId, attemptId: req.attemptId });
      const usage = { inputTokens: 90, outputTokens: 15, billableTokens: 105, costUsd: 0.002 };
      const transport: HostModelTransport = {
        async execute(_payload, options) {
          await options?.confirmLaunch?.();
          if (transportShape === 'uncertain-with-usage') {
            return { outcome: 'uncertain', reason: 'PARTIAL_FAILURE', observedUsage: usage };
          }
          return {
            proposal: { proposalId: 'prop-secret-withheld', content: CODER_PROPOSAL_TEXT },
            observedUsage: usage,
          };
        },
      };
      const port = new HostModelPortV02({
        transport,
        statePort: durable,
        executorIdentity: actor,
        currentExecutorIdentity: () => actor,
        currentDispatchAuthority: () => true,
      });

      const res = await port.propose(state, evidence, request, admission);
      assert.equal(res.outcome, 'uncertain');
      assert.equal(res.reason, 'PROVIDER_OUTCOME_PENDING');
      assert.equal(res.result, undefined, `${transportShape}: proposal must be withheld`);

      const reloadedTask = await durable.loadTask(admission.taskId);
      const tokenLedger = reloadedTask?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'tokens');
      const costLedger = reloadedTask?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'cost');
      assert.equal(tokenLedger?.consumed, 105, `${transportShape}: token ledger charged once`);
      assert.equal(costLedger?.consumed, 0.002, `${transportShape}: cost ledger charged once`);
      assert.deepEqual(tokenLedger?.reservations, []);
      assert.deepEqual(costLedger?.reservations, []);

      const rawStore = new StatePortStore(store, admission.taskId);
      const attemptId = `att-claim-${request.providerRequestId}`;
      const storedAttempt = await rawStore.readAttempt(admission.taskId, attemptId);
      assert.ok(storedAttempt?.outcomeReceiptId);
      const storedOutcome = await rawStore.readOutcome(admission.taskId, storedAttempt.outcomeReceiptId);
      assert.equal(storedOutcome?.outcome, 'observed');
      assert.equal(storedOutcome?.subjectKind === 'provider-request' ? storedOutcome.observedUsage?.billableTokens : undefined, 105);
      assert.equal(JSON.stringify(storedOutcome).includes('prop-secret-withheld'), false, 'proposal text must not leak into outcome');
    } finally {
      rmSync(baseDir, { recursive: true, force: true });
    }
  }
});

test('R2-USAGE: over-cap observedUsage on failed confirmation caps ledger once, keeps full usage in receipt, and withholds proposal', async () => {
  const { state, evidence, request, admission } = makeProviderFixture(22);
  const { baseDir, store, durable } = await createTwinPorts(admission, state);
  try {
    const actor = makeActor('usage-overcap');
    const initialTask = await durable.loadTask(admission.taskId);
    const tokenLimit = initialTask?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'tokens')?.limit ?? 4096;
    const costLimit = initialTask?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'cost')?.limit ?? 1;
    const overUsage = { inputTokens: tokenLimit + 50, outputTokens: 25, billableTokens: tokenLimit + 75, costUsd: costLimit + 0.5 };

    durable.confirmDispatch = async req => ({ outcome: 'refused', claimId: req.claimId, attemptId: req.attemptId });
    const transport: HostModelTransport = {
      async execute(_payload, options) {
        await options?.confirmLaunch?.();
        return {
          proposal: { proposalId: 'prop-overcap-withheld', content: CODER_PROPOSAL_TEXT },
          observedUsage: overUsage,
        };
      },
    };
    const port = new HostModelPortV02({
      transport,
      statePort: durable,
      executorIdentity: actor,
      currentExecutorIdentity: () => actor,
      currentDispatchAuthority: () => true,
    });

    const res = await port.propose(state, evidence, request, admission);
    assert.equal(res.outcome, 'uncertain');
    assert.equal(res.reason, 'PROVIDER_OUTCOME_PENDING');
    assert.equal(res.result, undefined);
    assert.deepEqual(res.observedUsage, overUsage);

    const taskAfter = await durable.loadTask(admission.taskId);
    const tokenLedger = taskAfter?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'tokens');
    const costLedger = taskAfter?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'cost');
    assert.equal(tokenLedger?.consumed, tokenLimit);
    assert.equal(costLedger?.consumed, costLimit);
    assert.deepEqual(tokenLedger?.reservations, []);
    assert.deepEqual(costLedger?.reservations, []);

    const rawStore = new StatePortStore(store, admission.taskId);
    const storedAttempt = await rawStore.readAttempt(admission.taskId, `att-claim-${request.providerRequestId}`);
    assert.ok(storedAttempt?.outcomeReceiptId);
    const storedOutcome = await rawStore.readOutcome(admission.taskId, storedAttempt.outcomeReceiptId);
    assert.equal(storedOutcome?.outcome, 'observed');
    assert.deepEqual(storedOutcome?.subjectKind === 'provider-request' ? storedOutcome.observedUsage : undefined, overUsage);
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('R2-COMPAT: delayed fetch rejection alongside failed confirmDispatch causes no unhandledRejection leak and retains possibleLaunch', async () => {
  const { state, evidence, request, admission } = makeProviderFixture(23);
  const { baseDir, store, durable } = await createTwinPorts(admission, state);
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };
  process.on('unhandledRejection', onUnhandled);
  try {
    const actor = makeActor('delayed-fetch-reject');
    durable.confirmDispatch = async req => ({ outcome: 'refused', claimId: req.claimId, attemptId: req.attemptId });
    const transport = createDeepSeekTransport({
      endpoint: ENDPOINT,
      apiKey: API_KEY,
      pricing: PRICING,
      fetch: () =>
        new Promise<Response>((_resolve, reject) => {
          setTimeout(() => reject(new Error('LATE_SOCKET_RESET')), 15);
        }),
    });
    const port = new HostModelPortV02({
      transport,
      statePort: durable,
      executorIdentity: actor,
      currentExecutorIdentity: () => actor,
      currentDispatchAuthority: () => true,
    });

    const res = await port.propose(state, evidence, request, admission);
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(res.outcome, 'uncertain');
    assert.equal(res.reason, 'PROVIDER_OUTCOME_PENDING');
    assert.deepEqual(unhandled, []);

    const rawStore = new StatePortStore(store, admission.taskId);
    const claimId = `claim-${request.providerRequestId}`;
    const attemptId = `att-${claimId}`;
    const storedClaim = await rawStore.readClaim(admission.taskId, claimId);
    const storedAttempt = await rawStore.readAttempt(admission.taskId, attemptId);
    assert.equal(storedClaim?.possibleLaunch, true);
    assert.equal(storedAttempt?.possibleLaunch, true);
  } finally {
    process.off('unhandledRejection', onUnhandled);
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('R2-POSSIBLE-LAUNCH: recordOutcome failure replay via recovery.receipt preserves possibleLaunch protection across reopen and replay', async () => {
  const { state, evidence, request, admission } = makeProviderFixture(24);
  const { baseDir, store, durable } = await createTwinPorts(admission, state);
  try {
    const actor = makeActor('recovery-replay-launch');
    const origRecord = durable.recordOutcome.bind(durable);
    durable.confirmDispatch = async req => ({ outcome: 'refused', claimId: req.claimId, attemptId: req.attemptId });
    durable.recordOutcome = async () => {
      throw new Error('OUTCOME_STORE_DOWN');
    };
    const transport = createDeepSeekTransport({
      endpoint: ENDPOINT,
      apiKey: API_KEY,
      pricing: PRICING,
      fetch: async () => new Response('{"error":"downstream"}', { status: 503 }),
    });
    const port = new HostModelPortV02({
      transport,
      statePort: durable,
      executorIdentity: actor,
      currentExecutorIdentity: () => actor,
      currentDispatchAuthority: () => true,
    });

    const res = await port.propose(state, evidence, request, admission);
    assert.equal(res.outcome, 'uncertain');
    assert.ok(res.recovery?.receipt);

    durable.recordOutcome = origRecord;
    assert.equal((await durable.recordOutcome(res.recovery.receipt)).outcome, 'uncertain');

    const rawStore = new StatePortStore(store, admission.taskId);
    const claimId = `claim-${request.providerRequestId}`;
    const attemptId = `att-${claimId}`;
    const storedClaim = await rawStore.readClaim(admission.taskId, claimId);
    const storedAttempt = await rawStore.readAttempt(admission.taskId, attemptId);
    assert.equal(storedClaim?.possibleLaunch, true);
    assert.equal(storedAttempt?.possibleLaunch, true);

    assert.equal(await durable.setTaskControl(admission.taskId, 'paused', 'pause-recovery-possible'), true);
    const fence = await durable.fenceAttemptRecipient(claimId, { ...actor, payloadDigest: admission.requestContentDigest });
    assert.ok(fence);
    const reopened = new DurableStatePortV02({ store: new DurableStore(store.baseDir), taskId: admission.taskId });
    const task = await reopened.loadTask(admission.taskId);
    const snap = journalSnapshotV02(reopened.getJournalSnapshot(admission.taskId));
    assert.ok(task && snap);
    const recon = createTestUncertainReconciliationReceiptV02(res.recovery.receipt, res.recovery.claim, res.recovery.attempt, admission, {
      disposition: 'proven-not-dispatched',
      fencedRecipientIdentity: fence.recipientIdentity,
      fencingGeneration: fence.fencingGeneration,
      fencingProof: fence.proofRef,
      adapterEvidenceRefs: fence.adapterEvidenceRefs,
      evidenceRefs: [...fence.adapterEvidenceRefs, fence.proofRef],
      expectedCurrentTaskStateVersion: task.stateVersion,
      expectedCurrentControlVersion: snap.controlVersion,
    });
    assert.deepEqual(await reopened.reconcileUncertain(recon), { outcome: 'conflict', receiptId: recon.reconciliationId });
    await rawStore.writeJson(rawStore.statePath(admission.taskId, `recon-${recon.reconciliationId}.json`), recon);
    assert.deepEqual(await reopened.reconcileUncertain(recon), { outcome: 'conflict', receiptId: recon.reconciliationId });
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('R2-POSSIBLE-LAUNCH: forged or mismatched possible-launch evidence on recordOutcome is neutrally rejected with zero writes', async () => {
  const { state, admission } = makeProviderFixture(25);
  const { baseDir, memory, durable } = await createTwinPorts(admission, state);
  try {
    for (const [label, statePort] of [
      ['memory', memory],
      ['durable', durable],
    ] as const) {
      const claim = await statePort.claim(admission);
      const actor = { ...makeActor(`forged-ev-${label}`), payloadDigest: admission.requestContentDigest };
      const attempt = await statePort.beginAttempt(claim.claimId, actor);

      const base = buildProviderOutcomeReceipt(admission, claim, attempt, 'uncertain', { outcome: 'uncertain' }, undefined, true);
      const validRef = buildPossibleLaunchEvidenceRef(admission, claim, attempt);

      const badDigest = buildProviderOutcomeReceipt(admission, claim, attempt, 'uncertain', { outcome: 'uncertain' });
      const badDigestRaw = {
        ...badDigest,
        evidenceRefs: [...badDigest.evidenceRefs, { reference: validRef.reference, digest: `sha256:${'f'.repeat(64)}` }],
      };
      const forgedBadDigest = { ...badDigestRaw, receiptDigest: computeAttemptOutcomeDigest(badDigestRaw) };
      // Also test duplicate prefix and wrong attemptId in reference.
      const dupRaw = {
        ...base,
        evidenceRefs: [...base.evidenceRefs, { reference: `${validRef.reference}-dup`, digest: validRef.digest }],
      };
      const forgedDup = { ...dupRaw, receiptDigest: computeAttemptOutcomeDigest(dupRaw) };
      // Test combining fenced-before-transport with possible-launch evidence.
      const fencedWithLaunch = buildProviderOutcomeReceipt(admission, claim, attempt, 'uncertain', { outcome: 'fenced-before-transport' }, undefined, true);

      for (const candidate of [forgedBadDigest, forgedDup, fencedWithLaunch]) {
        assert.deepEqual(await statePort.recordOutcome(candidate), NEUTRAL_OUTCOME_RECORD_RESULT_V02, `${label}: malformed evidence must refuse`);
      }
      assert.equal(await statePort.readOpenOutcome(attempt.attemptId), null, `${label}: zero outcome writes on rejected candidates`);
    }
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('R2-POSSIBLE-LAUNCH: tampered possibleLaunch markers or tampered outcome evidenceRefs fail closed with CorruptRecordError', async () => {
  const { state, evidence, request, admission } = makeProviderFixture(26);
  const { baseDir, store, durable } = await createTwinPorts(admission, state);
  try {
    const actor = makeActor('tampered-persisted');
    durable.confirmDispatch = async req => ({ outcome: 'refused', claimId: req.claimId, attemptId: req.attemptId });
    const transport = createDeepSeekTransport({
      endpoint: ENDPOINT,
      apiKey: API_KEY,
      pricing: PRICING,
      fetch: async () => new Response('{"error":"downstream"}', { status: 503 }),
    });
    const port = new HostModelPortV02({
      transport,
      statePort: durable,
      executorIdentity: actor,
      currentExecutorIdentity: () => actor,
      currentDispatchAuthority: () => true,
    });
    const res = await port.propose(state, evidence, request, admission);
    assert.equal(res.outcome, 'uncertain');

    const claimId = `claim-${request.providerRequestId}`;
    const attemptId = `att-${claimId}`;
    assert.equal(await durable.setTaskControl(admission.taskId, 'paused', 'pause-tamper-check'), true);
    const fence = await durable.fenceAttemptRecipient(claimId, { ...actor, payloadDigest: admission.requestContentDigest });
    const open = await durable.readOpenOutcome(attemptId);
    const task = await durable.loadTask(admission.taskId);
    const snap = journalSnapshotV02(durable.getJournalSnapshot(admission.taskId));
    assert.ok(fence && open && task && snap);

    const recon = createTestUncertainReconciliationReceiptV02(open.outcome, open.claim, open.attempt, admission, {
      disposition: 'proven-not-dispatched',
      fencedRecipientIdentity: fence.recipientIdentity,
      fencingGeneration: fence.fencingGeneration,
      fencingProof: fence.proofRef,
      adapterEvidenceRefs: fence.adapterEvidenceRefs,
      evidenceRefs: [...fence.adapterEvidenceRefs, fence.proofRef],
      expectedCurrentTaskStateVersion: task.stateVersion,
      expectedCurrentControlVersion: snap.controlVersion,
    });

    const rawStore = new StatePortStore(store, admission.taskId);
    const origOutcome = await rawStore.readOutcome(admission.taskId, open.outcome.receiptId);
    assert.ok(origOutcome);
    // Strip the possible-launch evidenceRef from outcome-<id>.json while claim/attempt still retain possibleLaunch=true.
    const strippedOutcome = {
      ...origOutcome,
      evidenceRefs: origOutcome.evidenceRefs.filter(ref => !ref.reference.startsWith('provider-launch-attempted:')),
    };
    await rawStore.writeJson(rawStore.statePath(admission.taskId, `outcome-${origOutcome.receiptId}.json`), strippedOutcome);
    await assert.rejects(() => durable.reconcileUncertain(recon), CorruptRecordError);

    // Also fail closed on replay when outcome evidence was tampered.
    await rawStore.writeJson(rawStore.statePath(admission.taskId, `recon-${recon.reconciliationId}.json`), recon);
    await assert.rejects(() => durable.reconcileUncertain(recon), CorruptRecordError);

    // Restore outcome and tamper possibleLaunch marker boolean on claim -> readClaim & reconcileUncertain must fail closed.
    await rawStore.writeJson(rawStore.statePath(admission.taskId, `outcome-${origOutcome.receiptId}.json`), origOutcome);
    const rawClaim = await rawStore.readClaim(admission.taskId, claimId);
    assert.ok(rawClaim);
    await rawStore.writeJson(store.getClaimPath(admission.taskId, claimId), { ...rawClaim, possibleLaunch: false });
    await assert.rejects(() => rawStore.readClaim(admission.taskId, claimId), CorruptRecordError);
    await assert.rejects(() => durable.reconcileUncertain(recon), CorruptRecordError);
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});
