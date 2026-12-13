/** Independent acceptance probes for the composed question host and durable public service. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { createQuestionBudgetLedger } from '../../../src/questions/budget.ts';
import { budgetRecordDigest, captureQuestionBudget, reconcileQuestionBudget, type QuestionBudgetCheckpoint } from '../../../src/questions/budget-recovery.ts';
import { QUESTION_PRODUCT_PROFILES } from '../../../src/questions/config.ts';
import { createQuestionStore } from '../../../src/persistence/adapters/question-store.ts';
import { createQuestionService } from '../../../src/runtime/question-service.ts';
import { estimateOperationStorageBytes } from '../../../src/runtime/question-service-admission.ts';
import type { QuestionServiceResult } from '../../../src/runtime/question-service-types.ts';
import { createControlledQuestionHostFixture, hostDigest } from '../support/questions/host-fixture.ts';
import { restoreQuestionSessionState, type QuestionSessionCheckpoint } from '../../../src/questions/session-recovery.ts';
import { reconcileQuestionServiceAccounting } from '../../../src/runtime/question-service-accounting.ts';
import type { StoredQuestionSession } from '../../../src/runtime/question-service-state.ts';
import { createQuestionHost } from '../../../src/runtime/question-host.ts';
import { request as httpRequest } from 'node:http';
import { createQuestionHttpServer } from '../../../src/runtime/question-http.ts';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import type { QuestionBudgetProfileV1, QuestionIdentityV1 } from '../../../src/contracts/questions/contracts.ts';

function value(response: QuestionServiceResult): Record<string, unknown> {
  assert.ok(response.ok, JSON.stringify(response));
  assert.ok(response.value && typeof response.value === 'object' && !Array.isArray(response.value));
  return response.value as Record<string, unknown>;
}

test('merger: identical reconciliation retries persist a settlement again after its first durable write failed', async () => {
  const profile = QUESTION_PRODUCT_PROFILES['large'];
  assert.ok(profile);
  let failWrite = false;
  let writes = 0;
  let saved: QuestionBudgetCheckpoint | undefined;
  const created = createQuestionBudgetLedger(profile, {
    pricing: { inputMicrosPerMillionTokens: 100, outputMicrosPerMillionTokens: 100 },
    now: () => 10,
    durability: {
      async persist(record) {
        writes++;
        if (failWrite) throw new Error('controlled write failure');
        saved = structuredClone(record);
      },
    },
  });
  assert.ok(created.ok);
  const reservation = created.value.reserveModelCall(100);
  assert.ok(reservation.ok);
  assert.deepEqual(
    await reservation.value.execute(
      async () => null,
      () => ({ kind: 'model-usage', usage: { status: 'unknown', reasonCode: 'timeout' } }),
    ),
    { ok: false, reasonCode: 'accounting-unknown' },
  );
  assert.ok(saved);
  assert.equal(saved.reservations[0]?.status, 'held');
  failWrite = true;
  const receipt = { kind: 'model-usage', usage: { status: 'complete', inputTokens: 80, outputTokens: 12 } } as const;
  await assert.rejects(reconcileQuestionBudget(created.value, reservation.value.id, receipt, 0), /controlled write failure/u);
  assert.equal(saved.reservations[0]?.status, 'held');
  const failedWrites = writes;
  failWrite = false;
  assert.deepEqual(await reconcileQuestionBudget(created.value, reservation.value.id, receipt, 0), { ok: true, value: undefined });
  assert.equal(writes, failedWrites + 1);
  const checkpoint = captureQuestionBudget(created.value);
  assert.deepEqual(saved, checkpoint);
  assert.equal(saved.consumed.billableTokens, 92);
  assert.equal(saved.reservations[0]?.status, 'settled');
  assert.equal(saved.status, 'open');
  const beforeConflict = structuredClone(checkpoint);
  assert.deepEqual(await reconcileQuestionBudget(created.value, reservation.value.id, { kind: 'model-usage', usage: { status: 'complete', inputTokens: 81, outputTokens: 12 } }, 0), {
    ok: false,
    reasonCode: 'duplicate-settlement',
  });
  assert.deepEqual(captureQuestionBudget(created.value), beforeConflict);
});

test('merger: pending clarification survives service reconstruction, stale continuation has no model effect, and exact continuation keeps task allowance', async () => {
  let clarify = true;
  const fixture = await createControlledQuestionHostFixture({
    decision: envelope => {
      if (clarify) return { kind: 'clarify', question: 'Which recovery mechanism?', explanation: 'The reference is ambiguous.', unresolvedReferents: ['recovery'] };
      const evidence = envelope['evidence'] as { spans?: { evidenceId: string; range: { startLine: number; endLine: number }; path: string }[] };
      const span = evidence.spans?.find(row => row.path === 'recovery.py');
      assert.ok(span);
      return {
        kind: 'answer',
        claims: [{ claimId: 'return-ready', text: 'recover returns ready.', kind: 'observation', evidence: [{ evidenceId: span.evidenceId, range: span.range }] }],
        limitations: [],
      };
    },
  });
  const storeOptions = { root: join(fixture.root, 'sessions'), targetRoots: [fixture.targetRoot], quotas: { maxRecords: 10, maxRecordBytes: 2_000_000, maxTotalBytes: 20_000_000 } };
  const options = { host: fixture.host, maxOperationsPerSession: 50, maxTasksPerSession: 10, maxOperationMs: 30000 };
  const first = createQuestionService({ ...options, store: await createQuestionStore(storeOptions) });
  const second = createQuestionService({ ...options, store: await createQuestionStore(storeOptions) });
  try {
    const session = value(await first.command({ kind: 'create-session', idempotencyKey: 'merger-session', input: {} }));
    const sessionId = String(session['sessionId']);
    const request = { kind: 'start-task' as const, sessionId, idempotencyKey: 'merger-ask', input: { expectedSessionVersion: 1, repositoryId: 'python', question: 'Explain recovery' } };
    const receipt = value(await first.command(request));
    assert.equal(fixture.counts().fetchCalls, 0);
    await first.drain();
    const clarification = value(await first.operation(String(receipt['operationId'])));
    const result = clarification['result'] as { kind: string; clarification: { clarificationId: string } };
    assert.equal(result.kind, 'awaiting-clarification');
    assert.equal(fixture.counts().fetchCalls, 2);
    const before = value(await second.session(sessionId));
    assert.equal((before['projection'] as { pendingClarification: string }).pendingClarification, 'Which recovery mechanism?');
    assert.deepEqual(value(await second.command(request)), receipt);
    assert.equal(fixture.counts().fetchCalls, 2);
    const stale = await second.command({
      kind: 'continue-task',
      sessionId,
      taskId: String(receipt['taskId']),
      idempotencyKey: 'merger-stale',
      input: { expectedSessionVersion: 1, expectedTurnId: clarification['turnId'], clarificationId: result.clarification.clarificationId, question: 'The recover function' },
    });
    assert.equal(stale.ok, false);
    assert.deepEqual(value(await second.session(sessionId)), before);
    assert.equal(fixture.counts().fetchCalls, 2);
    clarify = false;
    const stored = await (await createQuestionStore(storeOptions)).load(sessionId);
    assert.ok(stored);
    const core = (stored.payload as { core: QuestionSessionCheckpoint }).core;
    assert.ok(core.task);
    assert.equal(core.task.configDigest, fixture.host.configurationDigest(core.task.profile), 'configuration identity changed');
    assert.deepEqual(
      core.task.budget.reservations.filter(row => !Number.isSafeInteger(row.maxElapsedMs)).map(row => ({ id: row.id, maxElapsedMs: row.maxElapsedMs })),
      [],
      'durable elapsed allowances must be integral and restorable',
    );
    let ledgerReached = false;
    const restoredState = restoreQuestionSessionState(core, sessionId, (profile, record) => {
      ledgerReached = true;
      const ledger = createQuestionBudgetLedger(profile, { pricing: fixture.host.pricing, durability: { restore: record, persist: async () => undefined } });
      assert.ok(ledger.ok, JSON.stringify(ledger));
      return ledger.value;
    });
    assert.ok(restoredState, 'full session checkpoint refused; ledger reached=' + ledgerReached);
    const follow = value(
      await second.command({
        kind: 'continue-task',
        sessionId,
        taskId: String(receipt['taskId']),
        idempotencyKey: 'merger-follow',
        input: { expectedSessionVersion: 2, expectedTurnId: clarification['turnId'], clarificationId: result.clarification.clarificationId, question: 'The recover function' },
      }),
    );
    await second.drain();
    const answer = value(await second.operation(String(follow['operationId'])));
    assert.equal((answer['result'] as { kind: string }).kind, 'answered');
    assert.equal(answer['taskId'], receipt['taskId']);
    assert.equal((answer['budget'] as { consumed: { billableTokens: number } }).consumed.billableTokens, 400);
    assert.equal(fixture.counts().fetchCalls, 4);
    assert.notEqual(answer['turnId'], clarification['turnId']);
    const original = value(await second.operation(String(receipt['operationId'])));
    assert.equal(original['turnId'], clarification['turnId'], 'polling an earlier operation must retain its own turn identity');
    assert.deepEqual(original['result'], clarification['result']);
  } finally {
    await first.close();
    await second.close();
    await fixture.dispose();
  }
});

test('merger: changed provider configuration refuses restored continuation before IO; closed-session retries keep original receipts without reopening', async () => {
  const fixture = await createControlledQuestionHostFixture();
  const storeOptions = { root: join(fixture.root, 'sessions'), targetRoots: [fixture.targetRoot], quotas: { maxRecords: 10, maxRecordBytes: 2_000_000, maxTotalBytes: 20_000_000 } };
  const options = { host: fixture.host, maxOperationsPerSession: 50, maxTasksPerSession: 10, maxOperationMs: 30000 };
  const service = createQuestionService({ ...options, store: await createQuestionStore(storeOptions) });
  try {
    const sessionId = String(value(await service.command({ kind: 'create-session', idempotencyKey: 'config-session', input: {} }))['sessionId']);
    const receipt = value(
      await service.command({ kind: 'start-task', sessionId, idempotencyKey: 'config-ask', input: { expectedSessionVersion: 1, repositoryId: 'python', question: 'Explain recover' } }),
    );
    await service.drain();
    const answer = value(await service.operation(String(receipt['operationId'])));
    const changed = createQuestionService({ ...options, store: await createQuestionStore(storeOptions), host: { ...fixture.host, configurationDigest: () => 'sha256:' + 'a'.repeat(64) } });
    const counts = fixture.counts();
    const refusal = await changed.command({
      kind: 'continue-task',
      sessionId,
      taskId: String(receipt['taskId']),
      idempotencyKey: 'changed-config',
      input: { expectedSessionVersion: 2, expectedTurnId: answer['turnId'], question: 'Explain again' },
    });
    assert.deepEqual(refusal, { ok: false, status: 'blocked', reasonCode: 'STATE_OR_CONFIG_UNAVAILABLE' });
    assert.deepEqual(fixture.counts(), counts);
    const closeRequest = { kind: 'close' as const, sessionId, idempotencyKey: 'close-session', input: { expectedSessionVersion: 2 } };
    const closeReceipt = value(await service.command(closeRequest));
    await service.drain();
    const restored = createQuestionService({ ...options, store: await createQuestionStore(storeOptions) });
    assert.equal(value(await restored.session(sessionId))['closed'], true);
    assert.deepEqual(value(await restored.command(closeRequest)), closeReceipt);
    const denied = await restored.command({ kind: 'start-task', sessionId, idempotencyKey: 'after-close', input: { expectedSessionVersion: 3, repositoryId: 'python', question: 'Explain recover' } });
    assert.deepEqual(denied, { ok: false, status: 'conflict', reasonCode: 'SESSION_CLOSED' });
    assert.deepEqual(fixture.counts(), counts);
  } finally {
    await service.close();
    await fixture.dispose();
  }
});

test('merger: a historical operation retains its examined revision after the current task explicitly rebinds', async () => {
  const fixture = await createControlledQuestionHostFixture();
  let currentBinding = fixture.binding;
  const service = createQuestionService({
    host: { ...fixture.host, binding: repositoryId => (repositoryId === currentBinding.repositoryId ? currentBinding : undefined) },
    store: await createQuestionStore({ root: join(fixture.root, 'sessions'), targetRoots: [fixture.targetRoot], quotas: { maxRecords: 10, maxRecordBytes: 2_000_000, maxTotalBytes: 20_000_000 } }),
    maxOperationsPerSession: 50,
    maxTasksPerSession: 10,
    maxOperationMs: 30000,
  });
  try {
    const sessionId = String(value(await service.command({ kind: 'create-session', idempotencyKey: 'revision-session', input: {} }))['sessionId']);
    const receipt = value(
      await service.command({ kind: 'start-task', sessionId, idempotencyKey: 'revision-ask', input: { expectedSessionVersion: 1, repositoryId: 'python', question: 'Explain recover' } }),
    );
    await service.drain();
    const original = value(await service.operation(String(receipt['operationId'])));
    assert.equal((original['result'] as { kind: string }).kind, 'answered');
    const calls = fixture.counts().fetchCalls;
    currentBinding = { ...currentBinding, revisionDigest: hostDigest('new-owner-revision') };
    const rebound = value(
      await service.command({
        kind: 'rebind',
        sessionId,
        taskId: String(receipt['taskId']),
        idempotencyKey: 'revision-rebind',
        input: { expectedSessionVersion: 2, expectedTurnId: original['turnId'], question: 'Explain current recover' },
      }),
    );
    await service.drain();
    const newOperation = value(await service.operation(String(rebound['operationId'])));
    assert.notEqual((newOperation['result'] as { kind: string }).kind, 'answered', 'old immutable source cannot answer a newly bound revision');
    assert.equal(fixture.counts().fetchCalls, calls);
    const historical = value(await service.operation(String(receipt['operationId'])));
    assert.deepEqual(historical['examinedBinding'], fixture.binding, 'historical answer must keep the source revision actually examined');
    assert.equal(historical['turnId'], original['turnId']);
    assert.deepEqual(historical['result'], original['result']);
  } finally {
    await service.close();
    await fixture.dispose();
  }
});

test('merger: accounting-owner reconciliation rejects wrong bindings without writes and settles the original model reservation once without replay', async () => {
  const fixture = await createControlledQuestionHostFixture({
    decision: () => {
      throw new Error('controlled transport lost response');
    },
  });
  const store = await createQuestionStore({
    root: join(fixture.root, 'sessions'),
    targetRoots: [fixture.targetRoot],
    quotas: { maxRecords: 10, maxRecordBytes: 2_000_000, maxTotalBytes: 20_000_000 },
  });
  const service = createQuestionService({ host: fixture.host, store, maxOperationsPerSession: 50, maxTasksPerSession: 10, maxOperationMs: 30000 });
  try {
    const sessionId = String(value(await service.command({ kind: 'create-session', idempotencyKey: 'accounting-session', input: {} }))['sessionId']);
    const receipt = value(
      await service.command({ kind: 'start-task', sessionId, idempotencyKey: 'accounting-ask', input: { expectedSessionVersion: 1, repositoryId: 'python', question: 'Explain recover' } }),
    );
    await service.drain();
    const saved = await store.load(sessionId);
    assert.ok(saved);
    const record = saved.payload as StoredQuestionSession;
    const op = record.operations.find(row => row.operationId === receipt['operationId']);
    const task = record.tasks.find(row => row.taskId === receipt['taskId']);
    assert.ok(op?.turnId && op.runId && task?.checkpoint);
    const reservation = task.checkpoint.budget.reservations.find(row => row.kind === 'model-call' && row.status === 'held');
    assert.ok(reservation, JSON.stringify(task.checkpoint.budget));
    const bound = {
      sessionId,
      operationId: op.operationId,
      taskId: task.taskId,
      runId: op.runId,
      turnId: op.turnId,
      reservationId: reservation.id,
      providerId: fixture.host.providerId,
      modelId: fixture.host.modelId,
      configDigest: task.configDigest,
      pricingDigest: budgetRecordDigest(fixture.host.pricing),
      elapsedMs: 0,
      receipt: { kind: 'model-usage', usage: { status: 'complete', inputTokens: 80, outputTokens: 12 } } as const,
    };
    for (const wrong of [
      { ...bound, operationId: 'op_wrong' },
      { ...bound, reservationId: 'qb-999' },
      { ...bound, providerId: 'wrong-provider' },
      { ...bound, modelId: 'wrong-model' },
      { ...bound, configDigest: hostDigest('wrong-config') },
      { ...bound, pricingDigest: hostDigest('wrong-pricing') },
      { ...bound, runId: 'wrong-run' },
      { ...bound, turnId: 'wrong-turn' },
    ]) {
      const refusal = await reconcileQuestionServiceAccounting({ store, host: fixture.host }, wrong);
      assert.equal(refusal.ok, false);
      assert.deepEqual(await store.load(sessionId), saved, 'rejected accounting evidence must not write state');
    }
    const fetchCalls = fixture.counts().fetchCalls;
    assert.equal(value(await reconcileQuestionServiceAccounting({ store, host: fixture.host }, bound))['accountingStatus'], 'settled');
    const settled = value(await service.operation(op.operationId));
    assert.equal((settled['budget'] as { consumed: { billableTokens: number } }).consumed.billableTokens, 192);
    assert.equal(value(await reconcileQuestionServiceAccounting({ store, host: fixture.host }, bound))['accountingStatus'], 'settled');
    assert.equal((value(await service.operation(op.operationId))['budget'] as { consumed: { billableTokens: number } }).consumed.billableTokens, 192);
    assert.equal(fixture.counts().fetchCalls, fetchCalls);
  } finally {
    await service.close();
    await fixture.dispose();
  }
});

test('merger: the composed host rejects a mismatched task allowance or pricing before source admission', async () => {
  const fixture = await createControlledQuestionHostFixture();
  let admissions = 0;
  const host = await createQuestionHost({
    ...fixture.hostOptions,
    sourceRegistry: {
      ...fixture.sourceRegistry,
      async admit(input, control) {
        admissions++;
        return fixture.sourceRegistry.admit(input, control);
      },
    },
  });
  try {
    const small = QUESTION_PRODUCT_PROFILES['small'];
    assert.ok(small);
    for (const mismatch of ['profile', 'pricing']) {
      const profile: QuestionBudgetProfileV1 = mismatch === 'profile' ? small : fixture.profile;
      const budget = createQuestionBudgetLedger(fixture.profile, {
        pricing: mismatch === 'pricing' ? { inputMicrosPerMillionTokens: 999, outputMicrosPerMillionTokens: 999 } : host.pricing,
      });
      assert.ok(budget.ok);
      const before = budget.value.snapshot();
      const identity: QuestionIdentityV1 = {
        sessionId: 'merger-session',
        taskId: 'merger-task',
        runId: 'merger-run',
        questionId: 'merger-question',
        binding: fixture.binding,
        configDigest: host.configurationDigest(profile),
      };
      const result = await host.run(
        {
          identity,
          question: 'Explain recover',
          profile,
          budget: budget.value,
          context: { taskId: identity.taskId, binding: fixture.binding, intent: 'Explain recover', constraints: [], pendingClarification: null, conversation: [] },
          sourceReferences: [],
        },
        { signal: new AbortController().signal, deadlineEpochMs: Date.now() + 30000 },
      );
      assert.deepEqual(result.result, { schemaVersion: 'repository-question/1', identity, usage: { status: 'missing' }, kind: 'failed', reasonCode: 'invalid-decision' });
      assert.deepEqual(budget.value.snapshot(), before);
      assert.equal(admissions, 0);
      assert.equal(fixture.counts().fetchCalls, 0);
      assert.equal(fixture.counts().passageEmbeds, 0);
      assert.equal(fixture.counts().queryEmbeds, 0);
    }
  } finally {
    await host.close();
    await fixture.dispose();
  }
});

for (const normalizedPath of ['/api/ignored/../uc02/sessions', '/api/ignored/%2e%2e/uc02/sessions', '/api/ignored\\..\\uc02/sessions'])
  test('merger: normalized workspace proxy paths cannot bypass UC02 browser Origin checks: ' + normalizedPath, async () => {
    const fixture = await createControlledQuestionHostFixture();
    const store = await createQuestionStore({
      root: join(fixture.root, 'sessions'),
      targetRoots: [fixture.targetRoot],
      quotas: { maxRecords: 10, maxRecordBytes: 2_000_000, maxTotalBytes: 20_000_000 },
    });
    const service = createQuestionService({ host: fixture.host, store, maxOperationsPerSession: 50, maxTasksPerSession: 10, maxOperationMs: 30000 });
    const token = 'controlled-merger-proxy-token';
    const backend = await createQuestionHttpServer({ service, operatorToken: token, port: 0 });
    const proxy = await startWorkspaceUiServer({ targetUrl: backend.origin, token, port: 0 });
    try {
      const address = new URL(proxy.url);
      const response = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = httpRequest(
          {
            hostname: address.hostname,
            port: address.port,
            path: normalizedPath,
            method: 'POST',
            headers: { Origin: 'https://untrusted.invalid', 'Content-Type': 'application/json', 'Idempotency-Key': 'merger-normalized-path', 'Content-Length': 2 },
          },
          res => {
            let body = '';
            res.on('data', chunk => {
              body += String(chunk);
            });
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
          },
        );
        req.once('error', reject);
        req.end('{}');
      });
      assert.equal(response.status, 403, JSON.stringify(response));
      assert.deepEqual((await store.list({ limit: 10 })).records, []);
      assert.equal(fixture.counts().fetchCalls, 0);
    } finally {
      await proxy.close();
      await backend.close();
      await service.close();
      await fixture.dispose();
    }
  });

test('merger: service omits raw op.input, returns null budget for queued switches, keeps non-completed op examinedBinding, and rejects malformed core checkpoints', async () => {
  const fixture = await createControlledQuestionHostFixture();
  const storeOptions = { root: join(fixture.root, 'sessions'), targetRoots: [fixture.targetRoot], quotas: { maxRecords: 10, maxRecordBytes: 2_000_000, maxTotalBytes: 20_000_000 } };
  const rawStore = await createQuestionStore(storeOptions);
  let holdSwitch = false;
  const releaseSwitch = Promise.withResolvers<undefined>();
  const service = createQuestionService({
    host: fixture.host,
    store: rawStore,
    maxOperationsPerSession: 50,
    maxTasksPerSession: 10,
    maxOperationMs: 30000,
    async checkpoint(stage) {
      if (holdSwitch && stage === 'accepted') await releaseSwitch.promise;
    },
  });
  try {
    const sessionId = String(value(await service.command({ kind: 'create-session', idempotencyKey: 'm-s', input: {} }))['sessionId']);
    const ask = value(await service.command({ kind: 'start-task', sessionId, idempotencyKey: 'm-ask', input: { expectedSessionVersion: 1, repositoryId: 'python', question: 'Explain recover' } }));
    await service.drain();
    const stored = await rawStore.load(sessionId);
    assert.ok(stored);
    const storedPayload = stored.payload as StoredQuestionSession;
    const rawOp = storedPayload.operations[0] as unknown as Record<string, unknown>;
    assert.equal('input' in rawOp, false);

    // Second start-task creates a fresh task and reserves full profile headroom regardless of prior task consumption (#31).
    const priorTask = storedPayload.core.task;
    assert.ok(priorTask && priorTask.budget.consumed.billableTokens > 0);
    const depleted: StoredQuestionSession = {
      ...storedPayload,
      core: {
        ...storedPayload.core,
        task: {
          ...priorTask,
          budget: {
            ...priorTask.budget,
            consumed: { ...priorTask.budget.consumed, toolCalls: 10, modelCalls: 10 },
          },
        },
      },
    };
    const secondStartReserve = estimateOperationStorageBytes(
      'start-task',
      {
        input: { expectedSessionVersion: storedPayload.version, repositoryId: 'python', question: 'Next task' },
        taskId: 'next-task',
        selected: { profileId: 'large', profile: fixture.profile, configDigest: fixture.host.configurationDigest(fixture.profile), binding: fixture.binding },
      },
      depleted,
    );
    const freshStartReserve = estimateOperationStorageBytes(
      'start-task',
      {
        input: { expectedSessionVersion: 1, repositoryId: 'python', question: 'First task' },
        taskId: 'first-task',
        selected: { profileId: 'large', profile: fixture.profile, configDigest: fixture.host.configurationDigest(fixture.profile), binding: fixture.binding },
      },
      { ...depleted, core: { ...depleted.core, task: null } },
    );
    assert.equal(secondStartReserve, freshStartReserve);

    // Queued switch-repository without checkpoint must report budget: null before it starts (#29).
    holdSwitch = true;
    const sw = value(
      await service.command({
        kind: 'switch-repository',
        sessionId,
        idempotencyKey: 'm-sw',
        input: { expectedSessionVersion: storedPayload.version, repositoryId: 'python-secondary', question: 'Explain secondary' },
      }),
    );
    try {
      const queuedSwitch = value(await service.operation(String(sw['operationId'])));
      assert.equal(queuedSwitch['budget'], null);
      assert.equal(queuedSwitch['examinedBinding'], null);
    } finally {
      holdSwitch = false;
      releaseSwitch.resolve(undefined);
    }
    await service.drain();
    assert.ok(ask['operationId']);

    // Malformed core.closed ('false' string) must fail stored session validation.
    const badStoreDir = join(fixture.root, 'bad-sessions');
    const badStore = await createQuestionStore({ root: badStoreDir, targetRoots: [fixture.targetRoot], quotas: { maxRecords: 10, maxRecordBytes: 2_000_000, maxTotalBytes: 20_000_000 } });
    const latest = await rawStore.load(sessionId);
    assert.ok(latest);
    const corrupted = structuredClone(latest.payload) as Record<string, unknown>;
    (corrupted['core'] as Record<string, unknown>)['closed'] = 'false';
    await badStore.compareAndSet(sessionId, 0, corrupted);
    const badService = createQuestionService({ host: fixture.host, store: badStore, maxOperationsPerSession: 50, maxTasksPerSession: 10, maxOperationMs: 30000 });
    assert.deepEqual(await badService.session(sessionId), { ok: false, status: 'blocked', reasonCode: 'STATE_UNAVAILABLE' });
    await badService.close();
  } finally {
    releaseSwitch.resolve(undefined);
    await service.close();
    await fixture.dispose();
  }
});
