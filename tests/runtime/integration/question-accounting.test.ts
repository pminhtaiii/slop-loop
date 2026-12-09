import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createQuestionStore } from '../../../src/persistence/adapters/question-store.ts';
import { createQuestionService } from '../../../src/runtime/question-service.ts';
import { reconcileQuestionServiceAccounting } from '../../../src/runtime/question-service-accounting.ts';
import { budgetRecordDigest } from '../../../src/questions/budget-recovery.ts';
import type { StoredQuestionSession } from '../../../src/runtime/question-service-state.ts';
import type { QuestionRuntimeHost } from '../../../src/runtime/question-service-types.ts';
import { recoveryHost } from '../support/questions/recovery-process.ts';

test('shutdown immediately after durable acceptance prevents a queued investigation from dispatching', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'question-shutdown-')));
  let calls = 0;
  const base = recoveryHost(root),
    host: QuestionRuntimeHost = {
      ...base,
      async run(request, control) {
        calls++;
        return base.run(request, control);
      },
    };
  const store = await createQuestionStore({ root: join(root, 'store'), targetRoots: [], quotas: { maxRecords: 10, maxRecordBytes: 1_000_000, maxTotalBytes: 20_000_000 } });
  const service = createQuestionService({ store, host, maxOperationsPerSession: 50, maxTasksPerSession: 10, maxOperationMs: 10000 });
  try {
    const created = await service.command({ kind: 'create-session', idempotencyKey: 'session', input: {} });
    assert.ok(created.ok);
    const sessionId = (created.value as { sessionId: string }).sessionId;
    const asked = await service.command({ kind: 'start-task', sessionId, idempotencyKey: 'ask', input: { expectedSessionVersion: 1, repositoryId: 'repo', question: 'Explain flow' } });
    assert.ok(asked.ok);
    await service.close();
    assert.equal(calls, 0);
    const operation = await service.operation((asked.value as { operationId: string }).operationId);
    assert.ok(operation.ok);
    assert.equal((operation.value as { result: { kind: string } }).result.kind, 'cancelled');
  } finally {
    await service.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('host reconciliation binds the persisted operation, provider and reservation before changing durable accounting', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'question-accounting-')));
  const base = recoveryHost(root);
  let calls = 0;
  const host: QuestionRuntimeHost = {
    ...base,
    async run(request) {
      calls++;
      const admission = request.budget.reserveModelCall(10);
      assert.ok(admission.ok);
      await admission.value.execute(
        async () => {
          throw new Error('uncertain controlled dispatch');
        },
        () => assert.fail('no response available'),
      );
      return assert.fail('unknown dispatch must not complete');
    },
  };
  const store = await createQuestionStore({ root: join(root, 'store'), targetRoots: [], quotas: { maxRecords: 10, maxRecordBytes: 1_000_000, maxTotalBytes: 20_000_000 } });
  const service = createQuestionService({ store, host, maxOperationsPerSession: 50, maxTasksPerSession: 10, maxOperationMs: 10000 });
  try {
    const created = await service.command({ kind: 'create-session', idempotencyKey: 'session', input: {} });
    assert.ok(created.ok);
    const sessionId = (created.value as { sessionId: string }).sessionId;
    const asked = await service.command({ kind: 'start-task', sessionId, idempotencyKey: 'ask', input: { expectedSessionVersion: 1, repositoryId: 'repo', question: 'Explain flow' } });
    assert.ok(asked.ok);
    await service.drain();
    const saved = await store.load(sessionId);
    assert.ok(saved);
    const record = saved.payload as StoredQuestionSession,
      op = record.operations[0],
      task = record.tasks[0];
    assert.ok(op && task?.checkpoint && op.runId && op.turnId);
    const reservation = task.checkpoint.budget.reservations.find(row => row.kind === 'model-call');
    assert.ok(reservation);
    const request = {
      sessionId,
      operationId: op.operationId,
      taskId: task.taskId,
      runId: op.runId,
      turnId: op.turnId,
      reservationId: reservation.id,
      providerId: host.providerId,
      modelId: host.modelId,
      configDigest: task.configDigest,
      pricingDigest: budgetRecordDigest(host.pricing),
      receipt: { kind: 'model-usage', usage: { status: 'complete', inputTokens: 9, outputTokens: 1 } } as const,
      elapsedMs: 1,
    };
    for (const wrong of [
      { providerId: 'other' },
      { modelId: 'other' },
      { configDigest: budgetRecordDigest('wrong') },
      { operationId: op.operationId + 'x' },
      { runId: 'run:999' },
      { reservationId: 'qb-999' },
    ]) {
      const result = await reconcileQuestionServiceAccounting({ store, host }, { ...request, ...wrong });
      assert.equal(result.ok, false);
      assert.deepEqual(await store.load(sessionId), saved);
    }
    assert.ok((await reconcileQuestionServiceAccounting({ store, host }, request)).ok);
    const settled = await store.load(sessionId);
    assert.ok(settled);
    const checkpoint = (settled.payload as StoredQuestionSession).tasks[0]?.checkpoint;
    assert.ok(checkpoint);
    const budget = checkpoint.budget;
    assert.equal(budget.consumed.billableTokens, 10);
    assert.equal(budget.reserved.billableTokens, 0);
    assert.ok((await reconcileQuestionServiceAccounting({ store, host }, request)).ok);
    const repeated = await store.load(sessionId);
    assert.ok(repeated);
    assert.equal((repeated.payload as StoredQuestionSession).tasks[0]?.checkpoint?.budget.consumed.billableTokens, 10);
    const beforeConflict = await store.load(sessionId);
    assert.equal((await reconcileQuestionServiceAccounting({ store, host }, { ...request, receipt: { ...request.receipt, usage: { ...request.receipt.usage, outputTokens: 2 } } })).ok, false);
    assert.deepEqual(await store.load(sessionId), beforeConflict);
    assert.equal(calls, 1);
  } finally {
    await service.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('service recovers idle failed admissions, preserves committed results on observer failure, attributes compact reservations, avoids attributing refused turns, and fences close', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'question-service-hardening-')));
  const base = recoveryHost(root);
  const rawStore = await createQuestionStore({ root: join(root, 'store'), targetRoots: [], quotas: { maxRecords: 10, maxRecordBytes: 1_000_000, maxTotalBytes: 20_000_000 } });
  let failNextWrite = false;
  let holdLoad = false;
  const enteredLoad = Promise.withResolvers<undefined>();
  const releaseLoad = Promise.withResolvers<undefined>();
  const store: typeof rawStore = {
    async load(id) {
      if (holdLoad) {
        holdLoad = false;
        enteredLoad.resolve(undefined);
        await releaseLoad.promise;
      }
      return rawStore.load(id);
    },
    list: input => rawStore.list(input),
    async compareAndSet(id, expectedVersion, payload, opts) {
      if (failNextWrite) {
        failNextWrite = false;
        return { ok: false, reasonCode: 'quota-exhausted' };
      }
      return rawStore.compareAndSet(id, expectedVersion, payload, opts);
    },
  };
  let failCompletedHook = true;
  const service = createQuestionService({
    store,
    host: base,
    maxOperationsPerSession: 50,
    maxTasksPerSession: 10,
    maxOperationMs: 10000,
    async checkpoint(stage) {
      if (stage === 'completed' && failCompletedHook) {
        failCompletedHook = false;
        throw new Error('observer crashed');
      }
    },
  });
  try {
    const created = await service.command({ kind: 'create-session', idempotencyKey: 's1', input: {} });
    assert.ok(created.ok);
    const sessionId = (created.value as { sessionId: string }).sessionId;

    failNextWrite = true;
    const failedAsk = await service.command({ kind: 'start-task', sessionId, idempotencyKey: 'ask-fail', input: { expectedSessionVersion: 1, repositoryId: 'repo', question: 'Explain flow' } });
    assert.equal(failedAsk.ok, false);

    const ask = await service.command({ kind: 'start-task', sessionId, idempotencyKey: 'ask-ok', input: { expectedSessionVersion: 1, repositoryId: 'repo', question: 'Explain flow' } });
    assert.ok(ask.ok);
    await service.drain();
    const askOpId = (ask.value as { operationId: string }).operationId;
    const taskId = String((ask.value as { taskId: string }).taskId);
    const completedOp = await service.operation(askOpId);
    assert.ok(completedOp.ok);
    assert.equal((completedOp.value as { status: string }).status, 'completed');

    const compact = await service.command({ kind: 'compact', sessionId, taskId, idempotencyKey: 'compact-1', input: { expectedSessionVersion: 2 } });
    assert.ok(compact.ok);
    await service.drain();
    const saved = await rawStore.load(sessionId);
    assert.ok(saved);
    const compactOp = (saved.payload as StoredQuestionSession).operations.find(o => o.kind === 'compact');
    assert.ok(compactOp && compactOp.turnId === null && compactOp.runId === null && compactOp.reservationIds.length > 0);

    // Exact settlement retry must not restore or rewrite the task ledger when an operation already settled (#17), and must preserve recoverable results (#20).
    const firstAskOp = (saved.payload as StoredQuestionSession).operations[0];
    assert.ok(firstAskOp);
    const heldLedgerStore = await createQuestionStore({ root: join(root, 'held-store'), targetRoots: [], quotas: { maxRecords: 10, maxRecordBytes: 1_000_000, maxTotalBytes: 20_000_000 } });
    let holdCall = true;
    const heldHost: QuestionRuntimeHost = {
      ...base,
      async run(req, ctrl) {
        if (holdCall) {
          holdCall = false;
          const call = req.budget.reserveModelCall(10);
          assert.ok(call.ok);
          await call.value.execute(
            async () => {
              throw new Error('crash');
            },
            () => assert.fail('no response'),
          );
        }
        return base.run(req, ctrl);
      },
    };
    const heldService = createQuestionService({ store: heldLedgerStore, host: heldHost, maxOperationsPerSession: 50, maxTasksPerSession: 10, maxOperationMs: 10000 });
    const s2 = await heldService.command({ kind: 'create-session', idempotencyKey: 's2', input: {} });
    assert.ok(s2.ok);
    const s2Id = (s2.value as { sessionId: string }).sessionId;
    const ask2 = await heldService.command({ kind: 'start-task', sessionId: s2Id, idempotencyKey: 'ask2', input: { expectedSessionVersion: 1, repositoryId: 'repo', question: 'Explain flow' } });
    assert.ok(ask2.ok);
    await heldService.drain();
    const s2Loaded = await heldLedgerStore.load(s2Id);
    assert.ok(s2Loaded);
    const s2Payload = s2Loaded.payload as StoredQuestionSession;
    const heldOp = s2Payload.operations[0];
    const heldTask = s2Payload.tasks[0];
    const heldRes = heldTask?.checkpoint?.budget.reservations.find(r => r.kind === 'model-call');
    assert.ok(heldOp && heldTask && heldRes);
    const recReq = {
      sessionId: s2Id,
      operationId: heldOp.operationId,
      taskId: heldTask.taskId,
      runId: heldOp.runId,
      turnId: heldOp.turnId,
      reservationId: heldRes.id,
      providerId: base.providerId,
      modelId: base.modelId,
      configDigest: heldTask.configDigest,
      pricingDigest: budgetRecordDigest(base.pricing),
      receipt: { kind: 'model-usage', usage: { status: 'complete', inputTokens: 10, outputTokens: 1 } } as const,
      elapsedMs: 1,
    };
    assert.ok((await reconcileQuestionServiceAccounting({ store: heldLedgerStore, host: heldHost }, recReq)).ok);
    const afterFirstReconcile = await heldLedgerStore.load(s2Id);
    assert.ok(afterFirstReconcile);
    assert.ok((await reconcileQuestionServiceAccounting({ store: heldLedgerStore, host: heldHost }, recReq)).ok);
    assert.equal((await heldLedgerStore.load(s2Id))?.version, afterFirstReconcile.version);
    await heldService.close();
    assert.ok(firstAskOp.operationId);

    // In-flight admission must be fenced before close() finishes.
    holdLoad = true;
    const lateCommand = service.command({ kind: 'compact', sessionId, taskId, idempotencyKey: 'late-compact', input: { expectedSessionVersion: (saved.payload as StoredQuestionSession).version } });
    await enteredLoad.promise;
    const closing = service.close();
    releaseLoad.resolve(undefined);
    const [lateResult] = await Promise.all([lateCommand, closing]);
    assert.deepEqual(lateResult, { ok: false, status: 'blocked', reasonCode: 'SERVICE_CLOSED' });
  } finally {
    await service.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('a live peer fences a running job and durably recovers its receipt once the job exits', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'question-exited-')));
  const raw = await createQuestionStore({ root: join(root, 'store'), targetRoots: [], quotas: { maxRecords: 5, maxRecordBytes: 1_000_000, maxTotalBytes: 20_000_000 } });
  const entered = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  let offline = false;
  const store: typeof raw = { ...raw, compareAndSet: (...args) => (offline ? Promise.resolve({ ok: false, reasonCode: 'quota-exhausted' }) : raw.compareAndSet(...args)) };
  const options = { store, host: recoveryHost(root), maxOperationsPerSession: 3, maxTasksPerSession: 5, maxOperationMs: 10000 };
  const peer = createQuestionService(options);
  const service = createQuestionService({
    ...options,
    async checkpoint(stage, core) {
      if (stage === 'ledger' && core?.task?.budget.reserved.billableTokens) {
        entered.resolve(undefined);
        await release.promise;
        throw new Error('storage unavailable');
      }
    },
  });
  try {
    const created = await service.command({ kind: 'create-session', idempotencyKey: 'session', input: {} });
    assert.ok(created.ok);
    const sessionId = (created.value as { sessionId: string }).sessionId;
    const ask = { kind: 'start-task' as const, sessionId, idempotencyKey: 'ask', input: { expectedSessionVersion: 1, repositoryId: 'repo', question: 'Explain flow' } };
    const receipt = await service.command(ask);
    assert.ok(receipt.ok);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const state = await Promise.race([
        entered.promise.then(() => 'entered' as const),
        service.drain().then(() => 'drained' as const),
        new Promise<'timeout'>(resolve => {
          timer = setTimeout(() => resolve('timeout'), 5000);
        }),
      ]);
      assert.equal(state, 'entered', 'Ask job exited or timed out before hitting ledger checkpoint');
    } finally {
      clearTimeout(timer);
    }
    const cancel = { kind: 'cancel' as const, sessionId, idempotencyKey: 'cancel', input: { expectedSessionVersion: 2 } };
    assert.deepEqual(await peer.command(cancel), { ok: false, status: 'busy', reasonCode: 'SESSION_OWNED' });
    offline = true;
    release.resolve(undefined);
    await service.drain();
    const persisted = async () => (await raw.load(sessionId))?.payload as StoredQuestionSession;
    assert.equal((await persisted()).operations[0]?.status, 'running');
    offline = false;
    assert.deepEqual(await peer.command(ask), receipt);
    assert.equal((await persisted()).operations[0]?.status, 'running');
    const projectedOp = await peer.operation((receipt.value as { operationId: string }).operationId);
    assert.ok(projectedOp.ok);
    assert.equal((projectedOp.value as { status: string }).status, 'accounting-pending');
    assert.deepEqual(await peer.command({ kind: 'compact', sessionId, idempotencyKey: 'compact', input: { expectedSessionVersion: 2 } }), {
      ok: false,
      status: 'blocked',
      reasonCode: 'SESSION_QUOTA_EXHAUSTED',
    });
    const cancelled = await peer.command(cancel);
    assert.ok(cancelled.ok);
    const recovered = await persisted();
    assert.equal(recovered.operations[0]?.status, 'accounting-pending');
    assert.ok((recovered.core.task?.budget.reserved.billableTokens ?? 0) > 0);
    await peer.drain();
    const close = { kind: 'close' as const, sessionId, idempotencyKey: 'close', input: { expectedSessionVersion: 3 } };
    const closed = await peer.command(close);
    assert.ok(closed.ok);
    await peer.drain();
    assert.deepEqual(await service.command(cancel), cancelled);
    assert.deepEqual(await service.command(close), closed);
    assert.equal((await persisted()).operations.length, 3);
  } finally {
    release.resolve(undefined);
    await service.close();
    await peer.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('settled operations allow exact idempotent settlement retries during active continuations and report elapsed-only pending accounting', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'question-accounting-retry-')));
  const raw = await createQuestionStore({ root: join(root, 'store'), targetRoots: [], quotas: { maxRecords: 10, maxRecordBytes: 1_000_000, maxTotalBytes: 20_000_000 } });
  const enteredFollow = Promise.withResolvers<undefined>();
  const releaseFollow = Promise.withResolvers<undefined>();
  let holdCall = 0;
  let heldReservationId = '';
  const host: QuestionRuntimeHost = {
    ...recoveryHost(root),
    async run(req, ctrl) {
      holdCall++;
      if (holdCall === 1) {
        const call = req.budget.reserveModelCall(10);
        assert.ok(call.ok);
        heldReservationId = call.value.id;
        await call.value.execute(
          async () => true,
          () => ({ kind: 'model-usage', usage: { status: 'unknown', reasonCode: 'timeout' } }),
        );
        return {
          result: {
            schemaVersion: 'repository-question/1',
            identity: req.identity,
            kind: 'insufficient-evidence',
            usage: { status: 'unknown', reasonCode: 'timeout' },
            explanation: 'Controlled fixture held reservation for settlement.',
            claims: [],
            citations: [],
            limitations: [],
          },
          retrieval: null,
        };
      }
      if (holdCall === 2) {
        enteredFollow.resolve(undefined);
        await releaseFollow.promise;
      }
      return recoveryHost(root).run(req, ctrl);
    },
  };
  const service = createQuestionService({ store: raw, host, maxOperationsPerSession: 20, maxTasksPerSession: 5, maxOperationMs: 10000 });
  try {
    const created = await service.command({ kind: 'create-session', idempotencyKey: 's', input: {} });
    assert.ok(created.ok);
    const sessionId = (created.value as { sessionId: string }).sessionId;
    const ask1 = await service.command({ kind: 'start-task', sessionId, idempotencyKey: 'ask1', input: { expectedSessionVersion: 1, repositoryId: 'repo', question: 'First' } });
    assert.ok(ask1.ok);
    await service.drain();
    const afterCrash = await raw.load(sessionId);
    assert.ok(afterCrash);
    const crashed = afterCrash.payload as StoredQuestionSession;
    const firstOp = crashed.operations[0];
    const firstTask = crashed.tasks[0];
    assert.ok(firstOp && firstTask && heldReservationId);
    const req = {
      sessionId,
      operationId: firstOp.operationId,
      taskId: firstTask.taskId,
      runId: firstOp.runId,
      turnId: firstOp.turnId,
      reservationId: heldReservationId,
      providerId: host.providerId,
      modelId: host.modelId,
      configDigest: firstTask.configDigest,
      pricingDigest: budgetRecordDigest(host.pricing),
      receipt: { kind: 'model-usage' as const, usage: { status: 'complete' as const, inputTokens: 10, outputTokens: 1 } },
      elapsedMs: 1,
    };
    assert.ok((await reconcileQuestionServiceAccounting({ store: raw, host }, req)).ok);

    // Start continuation B and hold it active; retrying A's exact settlement stays idempotent without OPERATION_ACTIVE (#26).
    const afterSettle = await raw.load(sessionId);
    assert.ok(afterSettle);
    const ask2 = await service.command({
      kind: 'continue-task',
      sessionId,
      taskId: firstTask.taskId,
      idempotencyKey: 'ask2',
      input: { expectedSessionVersion: (afterSettle.payload as StoredQuestionSession).version, expectedTurnId: firstOp.turnId, question: 'Second' },
    });
    assert.ok(ask2.ok);
    const entered = await Promise.race([enteredFollow.promise.then(() => 'entered' as const), new Promise<'timeout'>(resolve => setTimeout(() => resolve('timeout'), 5000))]);
    assert.equal(entered, 'entered');
    assert.deepEqual(await reconcileQuestionServiceAccounting({ store: raw, host }, req), {
      ok: true,
      value: { operationId: firstOp.operationId, reservationId: heldReservationId, accountingStatus: 'settled' },
    });
    assert.deepEqual(await reconcileQuestionServiceAccounting({ store: raw, host }, { ...req, elapsedMs: 2 }), {
      ok: false,
      status: 'blocked',
      reasonCode: 'duplicate-settlement',
    });
    releaseFollow.resolve(undefined);
    await service.drain();

    // Elapsed-only model-compilation reservation (all reserved counters 0) still projects accounting-pending (#30).
    const loaded = await raw.load(sessionId);
    assert.ok(loaded);
    const zeroCounterSession = structuredClone(loaded.payload) as {
      core: { task: { budget: { nextReservation: number; consumed: Record<string, number>; reservations: Record<string, unknown>[] } } };
      tasks: { checkpoint: { budget: { nextReservation: number; consumed: Record<string, number>; reservations: Record<string, unknown>[] } } }[];
      operations: { status: string; ownerPid: number; leaseExpiresAt: number; reservationIds: string[] }[];
    };
    const firstZeroTask = zeroCounterSession.tasks[0];
    const firstZeroOp = zeroCounterSession.operations[0];
    assert.ok(firstZeroTask && firstZeroOp);
    const zeroCounters = Object.fromEntries(Object.keys(firstZeroTask.checkpoint.budget.consumed).map(k => [k, 0]));
    const compileReservation = {
      id: 'qb-99',
      kind: 'model-compilation',
      counters: zeroCounters,
      maximumWork: {},
      maximumInputTokens: null,
      maximumOutputTokens: null,
      status: 'running',
      holdReason: null,
      maxElapsedMs: 1000,
      settlementDigest: null,
    };
    firstZeroOp.status = 'running';
    firstZeroOp.ownerPid = 999_999_999;
    firstZeroOp.leaseExpiresAt = Date.now() + 60_000;
    firstZeroOp.reservationIds.push('qb-99');
    for (const b of [firstZeroTask.checkpoint.budget, zeroCounterSession.core.task.budget]) {
      b.nextReservation = 100;
      b.reservations.push(structuredClone(compileReservation));
    }
    const zeroStore = await createQuestionStore({ root: join(root, 'zero-store'), targetRoots: [], quotas: { maxRecords: 5, maxRecordBytes: 1_000_000, maxTotalBytes: 20_000_000 } });
    await zeroStore.compareAndSet(sessionId, 0, zeroCounterSession);
    const zeroService = createQuestionService({ store: zeroStore, host, maxOperationsPerSession: 20, maxTasksPerSession: 5, maxOperationMs: 10000 });
    try {
      const opView = await zeroService.operation(firstOp.operationId);
      assert.ok(opView.ok, JSON.stringify(opView));
      const val = opView.value as { status: string; budget: { accountingStatus: string } };
      assert.equal(val.status, 'accounting-pending');
      assert.equal(val.budget.accountingStatus, 'pending');
    } finally {
      await zeroService.close();
    }
  } finally {
    releaseFollow.resolve(undefined);
    await service.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('service enforces cross-task reconciliation lock, checkpoint agreement, lease recovery, control headroom, post-rename recovery, and accepted cancel/input checks', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'question-r3-service-')));
  const raw = await createQuestionStore({ root: join(root, 'store'), targetRoots: [], quotas: { maxRecords: 10, maxRecordBytes: 1_000_000, maxTotalBytes: 20_000_000 } });
  const enteredAccepted = Promise.withResolvers<undefined>();
  const releaseAccepted = Promise.withResolvers<undefined>();
  let holdAccepted = false;
  let hostCalls = 0;
  const base = recoveryHost(root);
  const host: QuestionRuntimeHost = {
    ...base,
    async run(req, ctrl) {
      hostCalls++;
      return base.run(req, ctrl);
    },
  };
  let injectPostRenameError = false;
  const postRenameStore: typeof raw = {
    load: id => raw.load(id),
    list: input => raw.list(input),
    async compareAndSet(id, expectedVersion, payload, opts) {
      const res = await raw.compareAndSet(id, expectedVersion, payload, opts);
      if (injectPostRenameError && res.ok) {
        injectPostRenameError = false;
        return { ok: false, reasonCode: 'store-unavailable' };
      }
      return res;
    },
  };
  const service = createQuestionService({
    store: postRenameStore,
    host,
    maxOperationsPerSession: 20,
    maxTasksPerSession: 5,
    maxOperationMs: 10000,
    async checkpoint(stage) {
      if (holdAccepted && stage === 'accepted') {
        enteredAccepted.resolve(undefined);
        await releaseAccepted.promise;
      }
    },
  });
  try {
    // M-06: malformed expectedSessionVersion returns invalid-input (400), stale returns conflict (409).
    const created = await service.command({ kind: 'create-session', idempotencyKey: 's-r3', input: {} });
    assert.ok(created.ok);
    const sessionId = (created.value as { sessionId: string }).sessionId;
    assert.deepEqual(await service.command({ kind: 'compact', sessionId, idempotencyKey: 'bad-ver-missing', input: {} }), {
      ok: false,
      status: 'invalid-input',
      reasonCode: 'INVALID_COMMAND',
    });
    assert.deepEqual(await service.command({ kind: 'compact', sessionId, idempotencyKey: 'bad-ver-str', input: { expectedSessionVersion: '1' } }), {
      ok: false,
      status: 'invalid-input',
      reasonCode: 'INVALID_COMMAND',
    });
    assert.deepEqual(await service.command({ kind: 'compact', sessionId, idempotencyKey: 'stale-ver', input: { expectedSessionVersion: 99 } }), {
      ok: false,
      status: 'conflict',
      reasonCode: 'SESSION_VERSION_CONFLICT',
    });

    // I-15: post-rename error schedules durable accepted op and returns 202 matching stored state.
    injectPostRenameError = true;
    const postRenameAsk = await service.command({
      kind: 'start-task',
      sessionId,
      idempotencyKey: 'ask-post-rename',
      input: { expectedSessionVersion: 1, repositoryId: 'repo', question: 'Explain rename recovery' },
    });
    assert.equal(postRenameAsk.ok && postRenameAsk.httpStatus, 202);
    await service.drain();
    assert.equal(hostCalls, 1);

    // M-05: cancel while Ask is held at accepted checkpoint prevents host.run launch.
    const afterFirst = await raw.load(sessionId);
    assert.ok(afterFirst);
    const versionAfterFirst = (afterFirst.payload as StoredQuestionSession).version;
    holdAccepted = true;
    const heldAsk = await service.command({
      kind: 'start-task',
      sessionId,
      idempotencyKey: 'ask-cancel-accepted',
      input: { expectedSessionVersion: versionAfterFirst, repositoryId: 'repo', question: 'Should not run' },
    });
    assert.ok(heldAsk.ok, JSON.stringify(heldAsk));
    const heldOpId = (heldAsk.value as { operationId: string }).operationId;
    await enteredAccepted.promise;
    const cancelHeld = await service.command({
      kind: 'cancel',
      sessionId,
      idempotencyKey: 'cancel-held-accepted',
      input: { expectedSessionVersion: (heldAsk.value as { sessionVersion: number }).sessionVersion },
    });
    assert.ok(cancelHeld.ok);
    holdAccepted = false;
    releaseAccepted.resolve(undefined);
    await service.drain();
    assert.equal(hostCalls, 1);
    const heldOpView = await service.operation(heldOpId);
    assert.ok(heldOpView.ok);
    const heldVal = heldOpView.value as { status: string; result: { kind?: string } | null };
    assert.ok(heldVal.status === 'cancelled' || (heldVal.status === 'completed' && heldVal.result?.kind === 'cancelled'), JSON.stringify(heldVal));

    // I-10, I-11/I-14, I-12: divergent core vs task checkpoint rejects; expired lease with settled result recovers completed.
    const saved = await raw.load(sessionId);
    assert.ok(saved);
    const divergent = structuredClone(saved.payload) as {
      core: { task: { id: string; turnId: string } };
      tasks: { taskId: string; checkpoint: { turnId: string } }[];
    };
    const divTask = divergent.tasks.find(t => t.taskId === divergent.core.task.id);
    assert.ok(divTask);
    divTask.checkpoint.turnId = 'divergent-turn';
    const divStore = await createQuestionStore({ root: join(root, 'div-store'), targetRoots: [], quotas: { maxRecords: 5, maxRecordBytes: 1_000_000, maxTotalBytes: 20_000_000 } });
    await divStore.compareAndSet(sessionId, 0, divergent);
    const divService = createQuestionService({ store: divStore, host, maxOperationsPerSession: 20, maxTasksPerSession: 5, maxOperationMs: 10000 });
    try {
      assert.deepEqual(await divService.session(sessionId), { ok: false, status: 'blocked', reasonCode: 'STATE_UNAVAILABLE' });
    } finally {
      await divService.close();
    }

    // I-09: mutating reconciliation for task 1 is blocked with OPERATION_ACTIVE while task 2 is active.
    let crossHeldResId = '';
    const crossHost: QuestionRuntimeHost = {
      ...recoveryHost(root),
      async run(req) {
        const call = req.budget.reserveModelCall(10);
        assert.ok(call.ok);
        crossHeldResId = call.value.id;
        await call.value.execute(
          async () => true,
          () => ({ kind: 'model-usage', usage: { status: 'unknown', reasonCode: 'timeout' } }),
        );
        return {
          result: {
            schemaVersion: 'repository-question/1',
            identity: req.identity,
            kind: 'insufficient-evidence',
            usage: { status: 'unknown', reasonCode: 'timeout' },
            explanation: 'Held reservation for cross-task reconciliation check.',
            claims: [],
            citations: [],
            limitations: [],
          },
          retrieval: null,
        };
      },
    };
    const crossEntered = Promise.withResolvers<undefined>();
    const crossRelease = Promise.withResolvers<undefined>();
    let holdCross = false;
    const crossStore = await createQuestionStore({ root: join(root, 'cross-store'), targetRoots: [], quotas: { maxRecords: 5, maxRecordBytes: 1_000_000, maxTotalBytes: 20_000_000 } });
    const crossService = createQuestionService({
      store: crossStore,
      host: crossHost,
      maxOperationsPerSession: 20,
      maxTasksPerSession: 5,
      maxOperationMs: 10000,
      async checkpoint(stage) {
        if (holdCross && stage === 'accepted') {
          crossEntered.resolve(undefined);
          await crossRelease.promise;
        }
      },
    });
    try {
      const sCross = await crossService.command({ kind: 'create-session', idempotencyKey: 'cross-s', input: {} });
      assert.ok(sCross.ok);
      const crossId = (sCross.value as { sessionId: string }).sessionId;
      const crossAsk1 = await crossService.command({
        kind: 'start-task',
        sessionId: crossId,
        idempotencyKey: 'cross-ask1',
        input: { expectedSessionVersion: 1, repositoryId: 'repo', question: 'Task 1' },
      });
      assert.ok(crossAsk1.ok);
      await crossService.drain();
      const afterCross1 = await crossStore.load(crossId);
      assert.ok(afterCross1);
      const crossPayload1 = afterCross1.payload as StoredQuestionSession;
      const crossOp1 = crossPayload1.operations[0];
      const crossTask1 = crossPayload1.tasks[0];
      assert.ok(crossOp1 && crossTask1 && crossHeldResId);
      holdCross = true;
      const crossClose = await crossService.command({ kind: 'close', sessionId: crossId, idempotencyKey: 'cross-close', input: { expectedSessionVersion: crossPayload1.version } });
      assert.ok(crossClose.ok, JSON.stringify(crossClose));
      await crossEntered.promise;
      assert.deepEqual(
        await reconcileQuestionServiceAccounting(
          { store: crossStore, host: crossHost },
          {
            sessionId: crossId,
            operationId: crossOp1.operationId,
            taskId: crossTask1.taskId,
            runId: crossOp1.runId,
            turnId: crossOp1.turnId,
            reservationId: crossHeldResId,
            providerId: crossHost.providerId,
            modelId: crossHost.modelId,
            configDigest: crossTask1.configDigest,
            pricingDigest: budgetRecordDigest(crossHost.pricing),
            receipt: { kind: 'model-usage', usage: { status: 'complete', inputTokens: 10, outputTokens: 1 } },
            elapsedMs: 1,
          },
        ),
        { ok: false, status: 'blocked', reasonCode: 'OPERATION_ACTIVE' },
      );
    } finally {
      crossRelease.resolve(undefined);
      await crossService.close();
    }

    // I-13: tight store quota sized near reserved ceiling still admits in-flight cancel and close.
    const tightRoot = join(root, 'tight-i13');
    const tightStore = await createQuestionStore({ root: tightRoot, targetRoots: [], quotas: { maxRecords: 5, maxRecordBytes: 1_000_000, maxTotalBytes: 700_000 } });
    let holdTight = false;
    const tightEntered = Promise.withResolvers<undefined>();
    const tightRelease = Promise.withResolvers<undefined>();
    const tightService = createQuestionService({
      store: tightStore,
      host,
      maxOperationsPerSession: 10,
      maxTasksPerSession: 5,
      maxOperationMs: 10000,
      async checkpoint(stage) {
        if (holdTight && stage === 'running') {
          tightEntered.resolve(undefined);
          await tightRelease.promise;
        }
      },
    });
    try {
      const sTight = await tightService.command({ kind: 'create-session', idempotencyKey: 'tight-s', input: {} });
      assert.ok(sTight.ok);
      const tightId = (sTight.value as { sessionId: string }).sessionId;
      holdTight = true;
      const askTight = await tightService.command({
        kind: 'start-task',
        sessionId: tightId,
        idempotencyKey: 'tight-ask',
        input: { expectedSessionVersion: 1, repositoryId: 'repo', question: 'Headroom test' },
      });
      assert.ok(askTight.ok);
      await tightEntered.promise;
      const cancelTight = await tightService.command({ kind: 'cancel', sessionId: tightId, idempotencyKey: 'tight-cancel', input: { expectedSessionVersion: 2 } });
      assert.ok(cancelTight.ok);
      const closeTight = await tightService.command({ kind: 'close', sessionId: tightId, idempotencyKey: 'tight-close', input: { expectedSessionVersion: 3 } });
      assert.ok(closeTight.ok);
    } finally {
      tightRelease.resolve(undefined);
      await tightService.close();
    }

    const leasePayload = structuredClone(saved.payload) as {
      operations: { operationId: string; status: string; ownerPid: number; leaseExpiresAt: number; result: unknown; reasonCode: string | null }[];
    };
    const firstCompletedOp = leasePayload.operations[0];
    assert.ok(firstCompletedOp);
    firstCompletedOp.status = 'running';
    firstCompletedOp.ownerPid = process.pid + 12345;
    firstCompletedOp.leaseExpiresAt = 1; // expired
    firstCompletedOp.result = null;
    firstCompletedOp.reasonCode = null;
    const leaseStore = await createQuestionStore({ root: join(root, 'lease-store'), targetRoots: [], quotas: { maxRecords: 5, maxRecordBytes: 1_000_000, maxTotalBytes: 20_000_000 } });
    await leaseStore.compareAndSet(sessionId, 0, leasePayload);
    const leaseService = createQuestionService({ store: leaseStore, host, maxOperationsPerSession: 20, maxTasksPerSession: 5, maxOperationMs: 10000 });
    try {
      const recoveredCompleted = await leaseService.operation(firstCompletedOp.operationId);
      assert.ok(recoveredCompleted.ok);
      assert.equal((recoveredCompleted.value as { status: string }).status, 'completed');
    } finally {
      await leaseService.close();
    }
  } finally {
    releaseAccepted.resolve(undefined);
    await service.close();
    await rm(root, { recursive: true, force: true });
  }
});
