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
