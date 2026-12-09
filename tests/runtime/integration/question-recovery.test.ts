import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createQuestionStore } from '../../../src/persistence/adapters/question-store.ts';
import { createQuestionService } from '../../../src/runtime/question-service.ts';
import type { QuestionRuntimeHost, QuestionServiceResult } from '../../../src/runtime/question-service-types.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { recoveryService } from '../support/questions/recovery-process.ts';

const digest = computeCanonicalSha256;
const binding = { repositoryId: 'repo', workspaceId: 'workspace', revisionDigest: digest('revision'), policyDigest: digest('policy') };
const value = (response: QuestionServiceResult): Record<string, unknown> => {
  assert.ok(response.ok, JSON.stringify(response));
  return response.value as Record<string, unknown>;
};

test('durable acceptance precedes effects and exact retries after reconstruction return the original receipt without budget reset', async () => {
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'question-recovery-')));
  let calls = 0;
  const host: QuestionRuntimeHost = {
    repositoryIds: ['repo'],
    providerId: 'controlled',
    modelId: 'scripted',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    tier: 'controlled',
    binding: id => (id === 'repo' ? binding : undefined),
    configurationDigest: profile => digest({ profile, model: 'scripted' }),
    close: async () => undefined,
    async run(request) {
      calls++;
      const call = request.budget.reserveModelCall(10);
      assert.ok(call.ok);
      await call.value.execute(
        async () => true,
        () => ({ kind: 'model-usage', usage: { status: 'complete', inputTokens: 10, outputTokens: 1 } }),
      );
      return {
        result: {
          schemaVersion: 'repository-question/1',
          identity: request.identity,
          kind: 'insufficient-evidence',
          usage: { status: 'complete', inputTokens: 10, outputTokens: 1 },
          explanation: 'Controlled fixture needs more evidence.',
          claims: [],
          citations: [],
          limitations: [],
        },
        retrieval: null,
      };
    },
  };
  try {
    const options = { root: join(temp, 'store'), targetRoots: [], quotas: { maxRecords: 10, maxRecordBytes: 1_000_000, maxTotalBytes: 20_000_000 } };
    const rawStore = await createQuestionStore(options);
    const enteredAskWrite = Promise.withResolvers<undefined>();
    const releaseAskWrite = Promise.withResolvers<undefined>();
    const releaseJob = Promise.withResolvers<undefined>();
    let holdAsk = true;
    const gatedStore: typeof rawStore = {
      load: id => rawStore.load(id),
      list: input => rawStore.list(input),
      async compareAndSet(id, expectedVersion, payload, opts) {
        if (holdAsk && expectedVersion === 1) {
          holdAsk = false;
          enteredAskWrite.resolve(undefined);
          await releaseAskWrite.promise;
        }
        return rawStore.compareAndSet(id, expectedVersion, payload, opts);
      },
    };
    const first = createQuestionService({
      store: gatedStore,
      host,
      maxOperationsPerSession: 50,
      maxTasksPerSession: 10,
      maxOperationMs: 10000,
      async checkpoint(stage) {
        if (stage === 'accepted') await releaseJob.promise;
      },
    });
    const created = value(await first.command({ kind: 'create-session', idempotencyKey: 'session-key', input: {} })),
      sessionId = String(created['sessionId']);
    const request = { kind: 'start-task' as const, sessionId, idempotencyKey: 'ask-1', input: { expectedSessionVersion: 1, repositoryId: 'repo', question: 'Explain the flow' } };
    const pendingAsk = first.command(request);
    try {
      const entered = await Promise.race([
        enteredAskWrite.promise.then(() => 'entered' as const),
        pendingAsk.then(() => 'responded' as const),
        new Promise<'timeout'>(resolve => setTimeout(() => resolve('timeout'), 5000)),
      ]);
      assert.equal(entered, 'entered');
      const whileHeld = await Promise.race([pendingAsk.then(() => 'responded'), new Promise<string>(resolve => setTimeout(() => resolve('blocked'), 25))]);
      assert.equal(whileHeld, 'blocked');
    } finally {
      releaseAskWrite.resolve(undefined);
    }
    const accepted = await pendingAsk,
      receipt = value(accepted),
      operationId = String(receipt['operationId']);
    assert.equal(accepted.ok && accepted.httpStatus, 202);
    assert.equal(calls, 0);
    const persisted = await (await createQuestionStore(options)).load(sessionId);
    const savedOp = (persisted?.payload as { operations?: { operationId: string; status: string; receipt: unknown }[] } | undefined)?.operations?.find(op => op.operationId === operationId);
    assert.equal(savedOp?.status, 'accepted');
    assert.deepEqual(savedOp?.receipt, receipt);
    releaseJob.resolve(undefined);
    await first.drain();
    assert.equal(calls, 1);
    const result = value(await first.operation(operationId));
    assert.equal(result['status'], 'completed');
    assert.equal((result['budget'] as { consumed: { billableTokens: number } }).consumed.billableTokens, 11);
    const second = createQuestionService({ store: await createQuestionStore(options), host, maxOperationsPerSession: 50, maxTasksPerSession: 10, maxOperationMs: 10000 });
    assert.deepEqual(value(await second.command(request)), receipt);
    const conflicting = await second.command({ ...request, input: { ...request.input, question: 'Different question' } });
    assert.equal(!conflicting.ok && conflicting.status, 'conflict');
    for (let i = 0; i < 5; i++) assert.equal(value(await second.operation(operationId))['status'], 'completed');
    assert.equal(calls, 1);
    const continued = await second.command({
      kind: 'continue-task',
      sessionId,
      taskId: String(receipt['taskId']),
      idempotencyKey: 'follow-1',
      input: { expectedSessionVersion: 2, expectedTurnId: result['turnId'], question: 'Explain the next step' },
    });
    const next = value(continued);
    await second.drain();
    const follow = value(await second.operation(String(next['operationId'])));
    assert.equal(follow['status'], 'completed', JSON.stringify(follow));
    assert.equal((follow['budget'] as { consumed: { billableTokens: number } }).consumed.billableTokens, 22);
    assert.equal(calls, 2);
    await first.close();
    await second.close();
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

for (const stage of ['accepted', 'reservation', 'dispatch', 'response', 'settlement', 'result', 'completed'])
  test(`separate-process recovery at ${stage} never replays a provider and preserves durable accounting/result identity`, async () => {
    const temp = await realpath(await mkdtemp(join(tmpdir(), 'question-crash-')));
    try {
      const script = new URL(import.meta.url.endsWith('.ts') ? '../support/questions/recovery-process.ts' : '../support/questions/recovery-process.js', import.meta.url);
      const child = spawn(process.execPath, [fileURLToPath(script), temp, stage], { stdio: 'pipe', windowsHide: true });
      let stderr = '';
      child.stderr.on('data', chunk => {
        stderr += String(chunk);
      });
      const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', (code, signal) => resolve({ code, signal }));
      });
      assert.ok(exit.signal !== null || exit.code !== 0, `Expected crash exit at ${stage}: ${stderr}`);
      const saved = JSON.parse(await readFile(join(temp, 'receipt.json'), 'utf8')) as {
        request: Parameters<ReturnType<typeof createQuestionService>['command']>[0];
        receipt: Record<string, unknown>;
        pid: number;
      };
      const marker = JSON.parse(await readFile(join(temp, 'checkpoint.json'), 'utf8')) as { stage: string; pid: number };
      assert.deepEqual(marker, { stage, pid: saved.pid });
      assert.notEqual(saved.pid, process.pid);
      const count = async () => {
        const text = await readFile(join(temp, 'dispatches.txt'), 'utf8').catch(error => {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
          throw error;
        });
        return text.trim() ? text.trim().split('\n').length : 0;
      };
      const before = await count();
      assert.equal(before, ['accepted', 'reservation'].includes(stage) ? 0 : 1, stderr);
      const scheduled: string[] = [];
      const service = await recoveryService(temp, '', event => scheduled.push(event));
      assert.deepEqual(value(await service.command(saved.request)), saved.receipt);
      const operation = value(await service.operation(String(saved.receipt['operationId'])));
      await service.drain();
      assert.deepEqual(scheduled, []);
      assert.equal(await count(), before);
      const budget = operation['budget'] as { consumed: { billableTokens: number }; reserved: Record<string, number>; accountingStatus: string };
      if (['reservation', 'dispatch', 'response'].includes(stage)) {
        assert.equal(budget.accountingStatus, 'pending');
        assert.ok((budget.reserved['billableTokens'] ?? 0) > 0);
        assert.equal(operation['status'], 'accounting-pending');
      } else {
        assert.equal(budget.accountingStatus, 'settled');
        assert.ok(Object.values(budget.reserved).every(value => value === 0));
        if (stage !== 'accepted') assert.equal(budget.consumed.billableTokens, 11);
      }
      if (stage === 'result' || stage === 'completed') {
        assert.equal(operation['status'], 'completed');
        assert.equal((operation['result'] as { kind: string }).kind, 'insufficient-evidence');
      } else assert.ok(['interrupted', 'accounting-pending'].includes(String(operation['status'])));
      await service.close();
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });
