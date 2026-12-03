import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { journalSnapshotV02 } from '../../../src/approvals/control-v02.ts';
import type { DispatchConfirmationRequestV02, DispatchConfirmationResultV02, ExecutorIdentityV02, ProviderAdmissionContextV02, TaskState } from '../../../src/contracts/foundation/uc03.ts';
import { computeRequestContentDigest } from '../../../src/contracts/foundation/uc03.ts';
import { DEEPSEEK_REVIEW_PROMPT, createDeepSeekTransport, type DeepSeekPricing } from '../../../src/foundation/deepseek-transport.ts';
import { computeContextDigest, HostModelPort, type HostModelTransport } from '../../../src/foundation/model.ts';
import { HostModelPortV02 } from '../../../src/foundation/model-v02.ts';
import { buildReviewerSnapshot, createRuntimeReviewer } from '../../../src/foundation/reviewer.ts';
import { createRunUsageLimiter } from '../../../src/foundation/run-usage-limit.ts';
import { DurableStatePortV02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import { authorityFor } from '../../../src/persistence/adapters/state-port-v02-admission.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { MemoryStatePortV02 } from '../support/uc03/memory-state.ts';
import { createFixtureAdmissionContext, createFixtureBugTask, createFixtureProviderRequest, createFixtureSourceEvidence, createFixtureTaskState } from '../support/uc03/port-fixtures.ts';
import { createTestAdmissionTaskStateV02, createTestProviderAdmissionContextV02, createTestProviderRequest } from '../support/uc03/state-fixtures.ts';

const ENDPOINT = 'https://api.deepseek.com/anthropic/v1/messages';
const API_KEY = 'sk-host-only-provider-launch-key-012345';
const PRICING: DeepSeekPricing = { inputRate: 1, outputRate: 1, cacheRate: 1, overheadRate: 0, denominator: 1 };
const CODER_PROPOSAL_TEXT =
  '{"kind":"propose-plan","proposalId":"prop-confirm-1","diagnosis":"Zero division","strategy":"Guard zero","suspectedLocations":["src/calculator.py"],"scopedPaths":["src/calculator.py"],"evidenceRefs":["src/calculator.py"]}';
const REVIEW_DIFF = [
  '--- a/src/calculator.py',
  '+++ b/src/calculator.py',
  '@@ -1,2 +1,4 @@',
  ' def divide(a, b):',
  '-    return a / b',
  '+    if b == 0:',
  '+        return None',
  '+    return a / b',
  '',
].join('\n');
const REVIEW_PROPOSAL_TEXT = JSON.stringify({ status: 'accepted', findings: [] });

function makeActor(suffix = 'coder'): Omit<ExecutorIdentityV02, 'payloadDigest'> {
  return {
    adapterIdentity: `adapter-launch-${suffix}`,
    processIncarnation: `proc-launch-${suffix}`,
    fencingGeneration: 1,
  };
}

function makeProviderFixture(role: 'coder' | 'reviewer', seq = 1) {
  const providerRequestId = `req-launch-${role}-${seq}`;
  const taskId = `task-launch-${role}-${seq}`;
  const runId = `run-launch-${seq}`;
  const draft = createTestProviderRequest({
    providerRequestId,
    taskId,
    runId,
    role,
    purpose: role === 'reviewer' ? 'final-review' : 'propose-plan',
    reservationRef: `res-${providerRequestId}`,
  });
  const seed = createTestProviderAdmissionContextV02({
    providerRequest: draft,
    taskId,
    runId,
    expectedControlVersion: 2,
    expectedEpoch: 1,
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
    expectedControlVersion: 2,
    expectedEpoch: 1,
  });
  return { state, evidence, request, admission };
}

function makeReviewerFixture(seq = 1) {
  const bugTask = createFixtureBugTask({ taskId: `task-launch-rev-${seq}` });
  const providerRequestId = `req-launch-rev-${seq}`;
  const runId = `run-launch-rev-${seq}`;
  const tempSeed = createTestProviderAdmissionContextV02({
    providerRequest: createTestProviderRequest({
      providerRequestId,
      taskId: bugTask.taskId,
      runId,
      role: 'reviewer',
      purpose: 'final-review',
      reservationRef: `res-${providerRequestId}`,
    }),
    taskId: bugTask.taskId,
    runId,
    expectedControlVersion: 2,
    expectedEpoch: 1,
  });
  const baseState = createTestAdmissionTaskStateV02(tempSeed);
  const evidence = [createFixtureSourceEvidence({ revisionDigest: baseState.repositoryRevisionDigest })];
  const snapshot = buildReviewerSnapshot({ ...bugTask, initialRevisionDigest: baseState.repositoryRevisionDigest }, REVIEW_DIFF, evidence, baseState.repositoryRevisionDigest, {
    runId,
    expectedTaskStateVersion: baseState.stateVersion,
  });
  const request = createTestProviderRequest({
    providerRequestId,
    taskId: bugTask.taskId,
    runId,
    role: 'reviewer',
    purpose: 'final-review',
    contextDigest: computeContextDigest(snapshot.state, snapshot.evidence),
    reservationRef: `res-${providerRequestId}`,
  });
  const admission = createTestProviderAdmissionContextV02({
    providerRequest: request,
    taskId: bugTask.taskId,
    runId,
    expectedControlVersion: 2,
    expectedEpoch: 1,
  });
  return { bugTask, baseState, evidence, request, admission };
}

function jsonMessageResponse(id: string, text = CODER_PROPOSAL_TEXT, inputTokens = 100, outputTokens = 25): Response {
  return new Response(
    JSON.stringify({
      id,
      type: 'message',
      role: 'assistant',
      model: 'deepseek-v4.1',
      content: [{ type: 'text', text }],
      stop_reason: 'end_turn',
      usage: { input_tokens: inputTokens, output_tokens: outputTokens },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

async function createTwinPorts(admission: ProviderAdmissionContextV02, initialState: TaskState) {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-d4-provider-launch-'));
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
  return { baseDir, memory, durable };
}

function snapshotOf(statePort: MemoryStatePortV02 | DurableStatePortV02, taskId: string) {
  return statePort instanceof DurableStatePortV02 ? journalSnapshotV02(statePort.getJournalSnapshot(taskId)) : statePort.getJournalSnapshot();
}

test('PROVIDER-LAUNCH: coder ingress confirms dispatch in DurableStatePortV02 and MemoryStatePortV02 while fetch stays pending', async () => {
  const { state, evidence, request, admission } = makeProviderFixture('coder', 1);
  const expectedDigest = computeRequestContentDigest(request);
  const { baseDir, memory, durable } = await createTwinPorts(admission, state);
  try {
    for (const [label, statePort] of [
      ['memory', memory],
      ['durable', durable],
    ] as const) {
      const actor = makeActor(`coder-1-${label}`);
      const events: string[] = [];
      const confirmCalls: DispatchConfirmationRequestV02[] = [];
      let signalConfirmDone!: () => void;
      const confirmDone = new Promise<void>(resolve => {
        signalConfirmDone = resolve;
      });
      const originalConfirm = statePort.confirmDispatch.bind(statePort);
      statePort.confirmDispatch = async req => {
        events.push('confirm-enter');
        confirmCalls.push(structuredClone(req));
        const res = await originalConfirm(req);
        events.push('confirm-done');
        signalConfirmDone();
        return res;
      };

      let releaseResponse!: (res: Response) => void;
      const pendingResponse = new Promise<Response>(resolve => {
        releaseResponse = resolve;
      });

      const transport = createDeepSeekTransport({
        endpoint: ENDPOINT,
        apiKey: API_KEY,
        pricing: PRICING,
        fetch: async () => {
          events.push('fetch');
          return pendingResponse;
        },
      });
      const port = new HostModelPortV02({
        transport,
        statePort,
        executorIdentity: actor,
        currentExecutorIdentity: () => actor,
        currentDispatchAuthority: () => {
          events.push('authority');
          return true;
        },
      });

      const inFlight = port.propose(state, evidence, request, admission);
      await Promise.race([
        confirmDone,
        inFlight.then(early => {
          throw new Error(`${label}: coder returned early before confirmDispatch: ${JSON.stringify(early)}`);
        }),
      ]);

      assert.deepEqual(events, ['authority', 'fetch', 'confirm-enter', 'confirm-done'], `${label}: authority -> fetch -> confirmDispatch order`);
      assert.equal(confirmCalls.length, 1, `${label}: confirmDispatch called exactly once`);
      assert.deepEqual(confirmCalls[0], {
        claimId: `claim-${request.providerRequestId}`,
        attemptId: `att-claim-${request.providerRequestId}`,
        payloadDigest: expectedDigest,
        expectedControlVersion: admission.expectedControlVersion + 2,
        expectedEpoch: admission.expectedEpoch,
      });

      const pendingSnapshot = snapshotOf(statePort, admission.taskId);
      assert.ok(pendingSnapshot, `${label}: snapshot present while pending`);
      assert.equal(pendingSnapshot.claims[0]?.status, 'dispatched', `${label}: claim dispatched while response pending`);
      assert.equal(pendingSnapshot.attempts[0]?.status, 'dispatched', `${label}: attempt dispatched while response pending`);
      assert.equal(pendingSnapshot.controlVersion, admission.expectedControlVersion + 3, `${label}: controlVersion bumped on confirmDispatch`);
      assert.equal(pendingSnapshot.attempts[0]?.outcomeReceiptId, null, `${label}: no outcome recorded before response`);
      if (statePort instanceof MemoryStatePortV02) {
        assert.equal(statePort.getJournalSnapshot().outcomes.length, 0, `${label}: no outcome before response`);
      }

      releaseResponse(jsonMessageResponse('msg-coder-1'));
      const res = await inFlight;
      assert.equal(res.outcome, 'observed', `${label}: settles cleanly when response resolves`);
      assert.equal(confirmCalls.length, 1, `${label}: no second confirmDispatch call after response`);

      const finalSnapshot = snapshotOf(statePort, admission.taskId);
      assert.ok(finalSnapshot);
      assert.equal(finalSnapshot.claims[0]?.status, 'settled');
      assert.equal(finalSnapshot.attempts[0]?.status, 'settled');
    }
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('PROVIDER-LAUNCH: reviewer ingress confirms dispatch with exact bindings while fetch response is pending', async () => {
  const { bugTask, baseState, evidence, request, admission } = makeReviewerFixture(2);
  const expectedDigest = computeRequestContentDigest(request);
  const task = { ...bugTask, initialRevisionDigest: baseState.repositoryRevisionDigest };
  const { baseDir, memory, durable } = await createTwinPorts(admission, baseState);
  try {
    for (const [label, statePort] of [
      ['memory', memory],
      ['durable', durable],
    ] as const) {
      const actor = makeActor(`reviewer-2-${label}`);
      const confirmCalls: DispatchConfirmationRequestV02[] = [];
      let signalConfirmDone!: () => void;
      const confirmDone = new Promise<void>(resolve => {
        signalConfirmDone = resolve;
      });
      const originalConfirm = statePort.confirmDispatch.bind(statePort);
      statePort.confirmDispatch = async req => {
        confirmCalls.push(structuredClone(req));
        const res = await originalConfirm(req);
        signalConfirmDone();
        return res;
      };

      let releaseResponse!: (res: Response) => void;
      const pendingResponse = new Promise<Response>(resolve => {
        releaseResponse = resolve;
      });

      const transport = createDeepSeekTransport({
        endpoint: ENDPOINT,
        apiKey: API_KEY,
        pricing: PRICING,
        reviewPrompt: { ...DEEPSEEK_REVIEW_PROMPT, maxOutputBytes: 16384, maxResponseBytes: 65536 },
        fetch: async () => pendingResponse,
      });
      const model = new HostModelPortV02({
        transport,
        statePort,
        executorIdentity: actor,
        currentExecutorIdentity: () => actor,
        currentDispatchAuthority: () => true,
      });
      const reviewer = createRuntimeReviewer({
        model,
        resolveRepoDigest: () => baseState.repositoryRevisionDigest,
      });

      const inFlight = reviewer.review(task, REVIEW_DIFF, evidence, request, admission);
      await Promise.race([
        confirmDone,
        inFlight.then(early => {
          throw new Error(`${label}: reviewer returned early (${reviewer.lastFailureReason}): ${JSON.stringify(early)}`);
        }),
      ]);

      assert.equal(confirmCalls.length, 1, `${label}: reviewer confirms dispatch once`);
      assert.deepEqual(confirmCalls[0], {
        claimId: `claim-${request.providerRequestId}`,
        attemptId: `att-claim-${request.providerRequestId}`,
        payloadDigest: expectedDigest,
        expectedControlVersion: admission.expectedControlVersion + 2,
        expectedEpoch: admission.expectedEpoch,
      });

      const pendingSnapshot = snapshotOf(statePort, admission.taskId);
      assert.ok(pendingSnapshot);
      assert.equal(pendingSnapshot.claims[0]?.status, 'dispatched');
      assert.equal(pendingSnapshot.attempts[0]?.status, 'dispatched');

      releaseResponse(jsonMessageResponse('msg-rev-1', REVIEW_PROPOSAL_TEXT));
      const result = await inFlight;
      assert.equal(result.status, 'accepted', `${label}: reviewer settles accepted`);

      const finalSnapshot = snapshotOf(statePort, admission.taskId);
      assert.ok(finalSnapshot);
      assert.equal(finalSnapshot.claims[0]?.status, 'settled');
      assert.equal(finalSnapshot.attempts[0]?.status, 'settled');
    }
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('PROVIDER-FAIL: omitted launch callback keeps attempt attempting and never invents dispatched', async () => {
  const { state, evidence, request, admission } = makeProviderFixture('coder', 3);
  const actor = makeActor('omitted-cb');
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-d4-omitted-cb-'));
  try {
    const authorityRef = authorityFor(admission);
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
    await durable.transition(state, 0);

    let confirmCount = 0;
    const originalConfirm = durable.confirmDispatch.bind(durable);
    durable.confirmDispatch = async req => {
      confirmCount += 1;
      return originalConfirm(req);
    };

    let releaseTransport!: (value: unknown) => void;
    let transportStarted!: () => void;
    const started = new Promise<void>(resolve => {
      transportStarted = resolve;
    });
    const pendingTransport = new Promise<unknown>(resolve => {
      releaseTransport = resolve;
    });
    // Custom mock transport that ignores ExecuteTransportOptions (no launch callback invoked).
    const transport: HostModelTransport = {
      async execute() {
        transportStarted();
        return pendingTransport;
      },
    };
    const port = new HostModelPortV02({
      transport,
      statePort: durable,
      executorIdentity: actor,
      currentExecutorIdentity: () => actor,
      currentDispatchAuthority: () => true,
    });

    const inFlight = port.propose(state, evidence, request, admission);
    await started;
    await new Promise(resolve => setImmediate(resolve));

    const pendingSnapshot = journalSnapshotV02(durable.getJournalSnapshot(admission.taskId));
    assert.ok(pendingSnapshot);
    assert.equal(confirmCount, 0, 'result-based fallback must not invent confirmDispatch');
    assert.equal(pendingSnapshot.claims[0]?.status, 'attempting', 'remains attempting without launch callback');
    assert.equal(pendingSnapshot.attempts[0]?.status, 'attempting');

    releaseTransport({
      proposal: { proposalId: 'mock-1', content: CODER_PROPOSAL_TEXT },
      observedUsage: { inputTokens: 80, outputTokens: 20, costUsd: 0.001, billableTokens: 100 },
    });
    const result = await inFlight;
    assert.equal(result.outcome, 'observed', 'genuine observed response settles without inventing dispatched');
    assert.equal(confirmCount, 0, 'confirmDispatch still zero after observed response');
    const finalSnapshot = journalSnapshotV02(durable.getJournalSnapshot(admission.taskId));
    assert.ok(finalSnapshot);
    assert.equal(finalSnapshot.claims[0]?.status, 'settled');
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('PROVIDER-FAIL: refused, malformed, rejecting, or post-commit-lost confirmation settles conservatively with zero retries, zero refunds, and consumed rejections', async () => {
  type FailureMode = 'refused' | 'wrong-ids' | 'extra-key' | 'bad-version' | 'array' | 'throw-precommit' | 'lost-postcommit';
  const modes: readonly FailureMode[] = ['refused', 'wrong-ids', 'extra-key', 'bad-version', 'array', 'throw-precommit', 'lost-postcommit'];

  for (const mode of modes) {
    const { state, evidence, request, admission } = makeProviderFixture('coder', 10 + modes.indexOf(mode));
    const actor = makeActor(`fail-${mode}`);
    const statePort = new MemoryStatePortV02({
      initialTaskState: state,
      initialControlVersion: admission.expectedControlVersion,
      initialEpoch: admission.expectedEpoch,
      initialAuthorityRef: authorityFor(admission),
    });

    const originalConfirm = statePort.confirmDispatch.bind(statePort);
    let confirmCalls = 0;
    statePort.confirmDispatch = async req => {
      confirmCalls += 1;
      switch (mode) {
        case 'refused':
          return { outcome: 'refused', claimId: req.claimId, attemptId: req.attemptId };
        case 'wrong-ids':
          return { outcome: 'dispatched', claimId: 'wrong-claim', attemptId: req.attemptId, controlVersion: req.expectedControlVersion + 1 };
        case 'extra-key':
          return {
            outcome: 'dispatched',
            claimId: req.claimId,
            attemptId: req.attemptId,
            controlVersion: req.expectedControlVersion + 1,
            extra: true,
          } as unknown as DispatchConfirmationResultV02;
        case 'bad-version':
          return { outcome: 'dispatched', claimId: req.claimId, attemptId: req.attemptId, controlVersion: req.expectedControlVersion };
        case 'array':
          return [] as unknown as DispatchConfirmationResultV02;
        case 'throw-precommit':
          throw new Error('CONFIRM_RPC_ERROR');
        case 'lost-postcommit':
          await originalConfirm(req);
          throw new Error('CONFIRM_REPLY_LOST_AFTER_COMMIT');
      }
    };

    const limiter = createRunUsageLimiter({ totalModelCalls: 5, perRunInputTokens: 50000, perRunOutputTokens: 10000 });
    let fetchCalls = 0;
    const rejections: unknown[] = [];
    const onUnhandled = (err: unknown) => rejections.push(err);
    process.on('unhandledRejection', onUnhandled);
    try {
      const transport = createDeepSeekTransport({
        endpoint: ENDPOINT,
        apiKey: API_KEY,
        pricing: PRICING,
        runLimiter: limiter,
        fetch: async () => {
          fetchCalls += 1;
          if (mode === 'bad-version') {
            return jsonMessageResponse(`msg-${mode}`);
          }
          // Delayed rejection from pending fetch: must be consumed cleanly even after confirmDispatch fails.
          return new Promise<Response>((_resolve, reject) => {
            setTimeout(() => reject(new TypeError('pending socket closed')), 10);
          });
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
      assert.equal(res.outcome, 'uncertain', `${mode}: returns conservative uncertain`);
      assert.equal(fetchCalls, 1, `${mode}: never retries fetch`);
      assert.equal(confirmCalls, 1, `${mode}: invokes confirmDispatch once`);

      // RunLimiter retains provisional charge without refunding.
      assert.deepEqual(
        limiter.countersFor(state.taskId, state.runId),
        {
          taskId: state.taskId,
          runId: state.runId,
          calls: 1,
          inputTokensCharged: request.maxInputTokens,
          outputTokensCharged: request.maxOutputTokens,
        },
        `${mode}: provisional usage retained without refund`,
      );

      // Journal records conservative uncertain hold with zero observedUsage.
      const journal = statePort.getJournalSnapshot();
      assert.equal(journal.claims[0]?.status, 'uncertain', `${mode}: claim becomes uncertain`);
      assert.equal(journal.attempts[0]?.status, 'uncertain', `${mode}: attempt becomes uncertain`);
      assert.equal(journal.outcomes.length, 1);
      const recordedOutcome = journal.outcomes[0];
      assert.ok(recordedOutcome);
      assert.equal(recordedOutcome.outcome, 'uncertain');
      assert.equal(Object.hasOwn(recordedOutcome, 'observedUsage'), false);
      const heldTask = await statePort.loadTask(state.taskId);
      const tokenLedger = heldTask?.budgetLedgers?.find(ledger => ledger.scope === 'task' && ledger.kind === 'tokens');
      assert.equal(tokenLedger?.consumed, 0, `${mode}: token ledger remains unconsumed on hold`);

      // Wait longer than the delayed fetch rejection to verify zero unhandled rejections.
      await new Promise(resolve => setTimeout(resolve, 25));
      assert.deepEqual(rejections, [], `${mode}: pending fetch rejection must not surface as unhandledRejection`);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  }
});

test('PROVIDER-FAIL: synchronous fetch throw leaves zero confirmDispatch calls, zero refunds, and conservative uncertain accounting', async () => {
  const { state, evidence, request, admission } = makeProviderFixture('coder', 30);
  const actor = makeActor('sync-throw');
  const statePort = new MemoryStatePortV02({
    initialTaskState: state,
    initialControlVersion: admission.expectedControlVersion,
    initialEpoch: admission.expectedEpoch,
    initialAuthorityRef: authorityFor(admission),
  });
  let confirmCalls = 0;
  const originalConfirm = statePort.confirmDispatch.bind(statePort);
  statePort.confirmDispatch = async req => {
    confirmCalls += 1;
    return originalConfirm(req);
  };
  const limiter = createRunUsageLimiter({ totalModelCalls: 5, perRunInputTokens: 50000, perRunOutputTokens: 10000 });
  let fetchCalls = 0;
  const transport = createDeepSeekTransport({
    endpoint: ENDPOINT,
    apiKey: API_KEY,
    pricing: PRICING,
    runLimiter: limiter,
    fetch: () => {
      fetchCalls += 1;
      throw new TypeError('sync fetch connect failure');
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
  assert.equal(res.outcome, 'uncertain');
  assert.equal(fetchCalls, 1);
  assert.equal(confirmCalls, 0, 'confirmDispatch must not run when synchronous fetch throws');
  assert.equal(limiter.countersFor(state.taskId, state.runId)?.calls, 1, 'provisional limiter charge retained');
  const journal = statePort.getJournalSnapshot();
  assert.equal(journal.claims[0]?.status, 'uncertain');
  assert.equal(journal.attempts[0]?.status, 'uncertain');
});

test('PROVIDER-FAIL: pre-send denials and authority fences make zero sends and zero confirmDispatch calls', async () => {
  const { state, evidence, request, admission } = makeProviderFixture('coder', 31);
  const actor = makeActor('presend-fence');
  const statePort = new MemoryStatePortV02({
    initialTaskState: state,
    initialControlVersion: admission.expectedControlVersion,
    initialEpoch: admission.expectedEpoch,
    initialAuthorityRef: authorityFor(admission),
  });
  let confirmCalls = 0;
  const originalConfirm = statePort.confirmDispatch.bind(statePort);
  statePort.confirmDispatch = async req => {
    confirmCalls += 1;
    return originalConfirm(req);
  };
  let fetchCalls = 0;
  const transport = createDeepSeekTransport({
    endpoint: ENDPOINT,
    apiKey: API_KEY,
    pricing: PRICING,
    fetch: async () => {
      fetchCalls += 1;
      return jsonMessageResponse('never');
    },
  });
  const port = new HostModelPortV02({
    transport,
    statePort,
    executorIdentity: actor,
    currentExecutorIdentity: () => actor,
    currentDispatchAuthority: () => false,
  });

  const res = await port.propose(state, evidence, request, admission);
  assert.equal(res.outcome, 'denied');
  assert.equal(res.reason, 'FENCED_EXECUTOR');
  assert.equal(fetchCalls, 0);
  assert.equal(confirmCalls, 0);
  const journal = statePort.getJournalSnapshot();
  assert.equal(journal.claims[0]?.status, 'uncertain');
});

test('PROVIDER-COMPAT: consumed attempt stays single-use, observed usage on invalid body settles from dispatched, and v0.1 stays unchanged', async () => {
  // 1. Dispatched + invalid body with valid observed usage still settles via recordOutcome
  const { state, evidence, request, admission } = makeProviderFixture('coder', 40);
  const actor = makeActor('compat-usage');
  const statePort = new MemoryStatePortV02({
    initialTaskState: state,
    initialControlVersion: admission.expectedControlVersion,
    initialEpoch: admission.expectedEpoch,
    initialAuthorityRef: authorityFor(admission),
  });
  let confirmCalls = 0;
  const originalClaim = statePort.claim.bind(statePort);
  const originalBegin = statePort.beginAttempt.bind(statePort);
  let capturedClaim: Awaited<ReturnType<typeof originalClaim>> | undefined;
  let capturedAttempt: Awaited<ReturnType<typeof originalBegin>> | undefined;
  statePort.claim = async ctx => {
    const res = await originalClaim(ctx);
    capturedClaim = structuredClone(res);
    return res;
  };
  statePort.beginAttempt = async (cId, exec) => {
    const res = await originalBegin(cId, exec);
    capturedAttempt = structuredClone(res);
    return res;
  };
  const originalConfirm = statePort.confirmDispatch.bind(statePort);
  statePort.confirmDispatch = async req => {
    confirmCalls += 1;
    return originalConfirm(req);
  };
  const transport = createDeepSeekTransport({
    endpoint: ENDPOINT,
    apiKey: API_KEY,
    pricing: PRICING,
    fetch: async () =>
      new Response(
        JSON.stringify({
          id: 'msg-bad-content',
          type: 'message',
          role: 'assistant',
          model: 'deepseek-v4.1',
          content: [{ type: 'tool_use', id: 'toolu_1', name: 'run', input: {} }],
          stop_reason: 'tool_use',
          usage: { input_tokens: 90, output_tokens: 15 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
  });
  const port = new HostModelPortV02({
    transport,
    statePort,
    executorIdentity: actor,
    currentExecutorIdentity: () => actor,
    currentDispatchAuthority: () => true,
  });

  const invalidWithUsage = await port.propose(state, evidence, request, admission);
  assert.equal(invalidWithUsage.outcome, 'invalid');
  assert.equal(invalidWithUsage.observedUsage?.billableTokens, 105);
  assert.equal(confirmCalls, 1);
  const journal = statePort.getJournalSnapshot();
  assert.equal(journal.claims[0]?.status, 'settled');
  assert.equal(journal.outcomes[0]?.outcome, 'observed');
  const settledTask = await statePort.loadTask(state.taskId);
  const tokenLedger = settledTask?.budgetLedgers?.find(ledger => ledger.scope === 'task' && ledger.kind === 'tokens');
  assert.equal(tokenLedger?.consumed, 105);

  // 2. Consumed-attempt single-use guard refuses reuse across reconstructed receiver instances
  assert.ok(capturedClaim);
  assert.ok(capturedAttempt);
  const claimReceipt = capturedClaim;
  const attemptReceipt = capturedAttempt;
  const reconstructedPort = new HostModelPortV02({
    transport,
    statePort: {
      ...statePort,
      claim: async () => claimReceipt,
      beginAttempt: async () => attemptReceipt,
    } as never,
    executorIdentity: actor,
    currentExecutorIdentity: () => actor,
    currentDispatchAuthority: () => true,
  });
  const second = await reconstructedPort.propose(state, evidence, request, admission);
  assert.equal(second.outcome, 'denied');
  assert.equal(second.reason, 'ALREADY_CONSUMED');

  // 3. v0.1 HostModelPort remains 1-argument execute(payload) without dispatch confirmation options
  const v01State = createFixtureTaskState();
  const v01Evidence = [createFixtureSourceEvidence()];
  const v01Request = createFixtureProviderRequest({ contextDigest: computeContextDigest(v01State, v01Evidence) });
  const v01Fixture = createFixtureAdmissionContext({ request: v01Request });
  const argCounts: number[] = [];
  const v01Port = new HostModelPort({
    transport: {
      async execute(...args: unknown[]) {
        argCounts.push(args.length);
        return {
          proposal: { proposalId: 'v01-p1', content: CODER_PROPOSAL_TEXT },
          observedUsage: { inputTokens: 50, outputTokens: 10, costUsd: 0.0001, billableTokens: 60 },
        };
      },
    } as HostModelTransport,
    admissionLoader: () => v01Fixture.context,
  });
  const v01Res = await v01Port.propose(v01State, v01Evidence, v01Fixture.request);
  assert.equal(v01Res.outcome, 'observed');
  assert.deepEqual(argCounts, [1], 'v0.1 HostModelPort invokes 1-arg execute(payload)');
});

test('PROVIDER-FAIL: HTTP 503 response failure after confirmation stays dispatched-accounted uncertain without retry or refund', async () => {
  const { state, evidence, request, admission } = makeProviderFixture('coder', 41);
  const actor = makeActor('http-503-after-confirm');
  const statePort = new MemoryStatePortV02({
    initialTaskState: state,
    initialControlVersion: admission.expectedControlVersion,
    initialEpoch: admission.expectedEpoch,
    initialAuthorityRef: authorityFor(admission),
  });
  let confirmCalls = 0;
  const originalConfirm = statePort.confirmDispatch.bind(statePort);
  statePort.confirmDispatch = async req => {
    confirmCalls += 1;
    return originalConfirm(req);
  };
  let fetchCalls = 0;
  const limiter = createRunUsageLimiter({ totalModelCalls: 5, perRunInputTokens: 50000, perRunOutputTokens: 10000 });
  const transport = createDeepSeekTransport({
    endpoint: ENDPOINT,
    apiKey: API_KEY,
    pricing: PRICING,
    runLimiter: limiter,
    fetch: async () => {
      fetchCalls += 1;
      return new Response('{"error":"upstream"}', { status: 503 });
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
  assert.equal(res.outcome, 'uncertain');
  assert.equal(confirmCalls, 1);
  assert.equal(fetchCalls, 1);
  assert.equal(limiter.countersFor(state.taskId, state.runId)?.calls, 1);
  const journal = statePort.getJournalSnapshot();
  assert.equal(journal.claims[0]?.status, 'uncertain');
  assert.equal(journal.attempts[0]?.status, 'uncertain');
  assert.equal(journal.outcomes[0]?.outcome, 'uncertain');
});

test('PROVIDER-COMPAT: over-cap observed response after launch confirmation settles usage via recordOutcome', async () => {
  const { state, evidence, request, admission } = makeProviderFixture('coder', 42);
  const actor = makeActor('over-cap-compat');
  const statePort = new MemoryStatePortV02({
    initialTaskState: state,
    initialControlVersion: admission.expectedControlVersion,
    initialEpoch: admission.expectedEpoch,
    initialAuthorityRef: authorityFor(admission),
  });
  let confirmCalls = 0;
  const originalConfirm = statePort.confirmDispatch.bind(statePort);
  statePort.confirmDispatch = async req => {
    confirmCalls += 1;
    return originalConfirm(req);
  };
  const transport = createDeepSeekTransport({
    endpoint: ENDPOINT,
    apiKey: API_KEY,
    pricing: PRICING,
    fetch: async () => jsonMessageResponse('msg-over-cap', CODER_PROPOSAL_TEXT, request.maxInputTokens + 50, 10),
  });
  const port = new HostModelPortV02({
    transport,
    statePort,
    executorIdentity: actor,
    currentExecutorIdentity: () => actor,
    currentDispatchAuthority: () => true,
  });

  const res = await port.propose(state, evidence, request, admission);
  assert.equal(res.outcome, 'invalid');
  assert.equal(res.observedUsage?.inputTokens, request.maxInputTokens + 50);
  assert.equal(confirmCalls, 1);
  const journal = statePort.getJournalSnapshot();
  assert.equal(journal.claims[0]?.status, 'settled');
  assert.equal(journal.outcomes[0]?.outcome, 'observed');
});
