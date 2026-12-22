import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openSession } from '../../../src/questions/session.ts';
import type { QuestionSessionRunRequest } from '../../../src/questions/session-types.ts';
import type { QuestionBudgetReservation } from '../../../src/questions/budget.ts';
import { captureQuestionSession, flushQuestionSession } from '../../../src/questions/session-recovery.ts';

const digest = 'sha256:' + 'a'.repeat(64);
const binding = { repositoryId: 'repo', workspaceId: 'workspace', revisionDigest: digest, policyDigest: digest };
const profile = {
  schemaVersion: 'question-budget/1',
  runtime: {
    maxToolCalls: 50,
    maxModelCalls: 20,
    maxScannedFiles: 100,
    maxScannedBytes: 1000000,
    maxReturnedBytes: 100000,
    maxInputTokensPerCall: 20000,
    maxOutputTokensPerCall: 1000,
    maxBillableTokensTask: 100000,
    maxCostMicrosTask: 1000000,
    maxElapsedMsTask: 30000,
    maxClarificationRounds: 3,
    maxConversationBytes: 4000,
    maxFinalBytes: 4000,
  },
  repository: { maxFileBytes: 20000, maxSpanBytes: 4000, maxSpanLines: 60, maxPageEntries: 100, maxSearchHits: 20, maxQueryBytes: 2000, maxPathBytes: 500 },
  retrieval: {
    maxFiles: 100,
    maxChunks: 200,
    maxVectorDimensions: 16,
    maxBatchSize: 8,
    maxConcurrentIndexWriters: 1,
    maxConcurrentRetrievalWorkers: 1,
    maxIndexDiskBytes: 50000,
    maxSqliteCacheBytes: 4000,
    maxWorkerMemoryBytes: 100000,
    maxExactScanVectors: 50,
    maxIndexDeadlineMs: 1000,
    maxRetrievalDeadlineMs: 500,
  },
} as const;
const task = (taskId = 'task') => ({ taskId, question: 'Explain recovery', constraints: ['Inspect source only'], binding, configDigest: digest, profile });
const control = () => ({ signal: new AbortController().signal, deadlineEpochMs: Date.now() + 10000 });
const reply = (request: QuestionSessionRunRequest) => ({
  result: {
    schemaVersion: 'repository-question/1' as const,
    identity: request.identity,
    usage: { status: 'missing' as const },
    kind: 'insufficient-evidence' as const,
    explanation: 'More source is required.',
    claims: [],
    citations: [],
    limitations: [],
  },
  retrieval: null,
});

test('session budget verdict prevents a successful answer after exhaustion and charges each started operation once', async () => {
  let sends = 0;
  const made = openSession({
    sessionId: 'budget-verdict',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    now: () => 0,
    run: async request => {
      const retrieval = request.budget.reserveRetrievalQuery();
      assert.ok(retrieval.ok);
      assert.ok(
        (
          await retrieval.value.execute(
            async () => true,
            () => ({ kind: 'work', work: {} }),
          )
        ).ok,
      );
      const model = request.budget.reserveModelCall(10);
      assert.ok(model.ok);
      assert.ok(
        (
          await model.value.execute(
            async () => ++sends,
            () => ({ kind: 'model-usage', usage: { status: 'complete', inputTokens: 10, outputTokens: 1 } }),
          )
        ).ok,
      );
      assert.deepEqual(
        await model.value.execute(
          async () => ++sends,
          () => ({ kind: 'model-usage', usage: { status: 'complete', inputTokens: 10, outputTokens: 1 } }),
        ),
        { ok: false, reasonCode: 'duplicate-settlement' },
      );
      assert.deepEqual(request.budget.reserveModelCall(10), { ok: false, reasonCode: 'model-limit' });
      return reply(request);
    },
  });
  assert.ok(made.ok);
  const result = await made.value.startTask({ ...task(), profile: { ...profile, runtime: { ...profile.runtime, maxModelCalls: 1 } } }, control());
  assert.ok(result.status === 'completed' && result.result.kind === 'budget-exhausted');
  assert.equal(result.result.reasonCode, 'model-limit');
  assert.equal(result.retrieval, null);
  const budget = made.value.snapshot().budget;
  assert.equal(budget?.consumed.modelCalls, 1);
  assert.equal(budget?.consumed.retrievalQueries, 1);
  assert.equal(budget?.consumed.billableTokens, 11);
  assert.equal(budget?.reserved.modelCalls, 0);
  assert.equal(sends, 1);
  assert.deepEqual(await made.value.continueTask({ taskId: 'task', turnId: result.turnId, question: 'More?' }, control()), { status: 'refused', reasonCode: 'budget-closed' });
  assert.equal(sends, 1);
});

test('cancellation during retrieval retains a typed stop and prevents model dispatch or a late retrieval charge', async () => {
  const caller = new AbortController();
  let retrievals = 0;
  let sends = 0;
  const finished = Promise.withResolvers<undefined>();
  const made = openSession({
    sessionId: 'cancel-retrieval',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    now: () => 0,
    run: async request => {
      const reservation = request.budget.reserveRetrievalQuery();
      assert.ok(reservation.ok);
      const retrieved = await reservation.value.execute(
        async () => {
          retrievals++;
          caller.abort();
          return true;
        },
        () => ({ kind: 'work', work: {} }),
      );
      assert.equal(retrieved.ok, false);
      const model = request.budget.reserveModelCall(10);
      if (model.ok)
        await model.value.execute(
          async () => ++sends,
          () => ({ kind: 'model-usage', usage: { status: 'complete', inputTokens: 10, outputTokens: 1 } }),
        );
      finished.resolve(undefined);
      return reply(request);
    },
  });
  assert.ok(made.ok);
  const result = await made.value.startTask(task(), { ...control(), signal: caller.signal });
  await finished.promise;
  assert.ok(result.status === 'completed' && result.result.kind === 'cancelled');
  assert.equal(result.retrieval, null);
  assert.ok(!('claims' in result.result));
  assert.equal(retrievals, 1);
  assert.equal(sends, 0);
  assert.equal(made.value.snapshot().budget?.consumed.retrievalQueries, 0);
  assert.equal(made.value.snapshot().budget?.reserved.retrievalQueries, 1);
  assert.equal(made.value.snapshot().budget?.consumed.modelCalls, 0);
});

test('expiry before runner dispatch leaves all operations unstarted and uncharged', async t => {
  let clock = 1000;
  t.mock.method(Date, 'now', () => clock);
  let calls = 0;
  const made = openSession({
    sessionId: 'expire-before-send',
    expiresAtEpochMs: 1010,
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    now: () => clock,
    durability: {
      persist: async () => {
        clock = 1010;
      },
    },
    run: async request => {
      calls++;
      return reply(request);
    },
  });
  assert.ok(made.ok);
  assert.deepEqual(await made.value.startTask(task(), { signal: new AbortController().signal, deadlineEpochMs: 2000 }), { status: 'refused', reasonCode: 'closed' });
  const state = captureQuestionSession(made.value);
  assert.ok(state?.task);
  assert.ok(Object.values(state.task.budget.consumed).every(value => value === 0));
  assert.ok(Object.values(state.task.budget.reserved).every(value => value === 0));
  assert.equal(calls, 0);
});

test('a controlled deadline after unknown provider usage leaves a late answer claim-free and its hold unresolved', async t => {
  let clock = 1000;
  t.mock.method(Date, 'now', () => clock);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const unknown = Promise.withResolvers<undefined>();
  const late = Promise.withResolvers<undefined>();
  const finished = Promise.withResolvers<undefined>();
  let sends = 0;
  const made = openSession({
    sessionId: 'unknown-late',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    now: () => clock,
    run: async request => {
      const reservation = request.budget.reserveModelCall(10);
      assert.ok(reservation.ok);
      const sent = await reservation.value.execute(
        async () => ++sends,
        () => ({ kind: 'model-usage', usage: { status: 'unknown', reasonCode: 'provider-unreported' } }),
      );
      assert.deepEqual(sent, { ok: false, reasonCode: 'accounting-unknown' });
      unknown.resolve(undefined);
      await late.promise;
      finished.resolve(undefined);
      return {
        result: {
          schemaVersion: 'repository-question/1',
          identity: request.identity,
          usage: { status: 'complete', inputTokens: 10, outputTokens: 1 },
          kind: 'answered',
          claims: [{ claimId: 'claim', text: 'Late source claim.', kind: 'observation', evidence: [{ evidenceId: 'evidence', range: { startLine: 1, endLine: 1 } }] }],
          citations: [{ evidenceId: 'evidence', path: 'entry.py', range: { startLine: 1, endLine: 1 }, originalByteDigest: digest, excerptDigest: digest }],
          limitations: [],
        },
        retrieval: null,
      };
    },
  });
  assert.ok(made.ok);
  t.after(() => {
    late.resolve(undefined);
    made.value.closeSession();
  });
  const pending = made.value.startTask(task(), { signal: new AbortController().signal, deadlineEpochMs: 1100 });
  await unknown.promise;
  const held = made.value.snapshot().budget;
  assert.equal(held?.status, 'blocked');
  assert.equal(held?.consumed.modelCalls, 0);
  assert.equal(held?.reserved.modelCalls, 1);
  assert.equal(held?.reserved.billableTokens, 1010);
  clock = 1100;
  t.mock.timers.tick(100);
  const result = await pending;
  assert.ok(result.status === 'completed' && result.result.kind === 'budget-exhausted');
  assert.equal(result.result.reasonCode, 'elapsed-deadline');
  assert.ok(!('claims' in result.result));
  assert.ok(!('citations' in result.result));
  assert.equal(result.retrieval, null);
  const stopped = made.value.snapshot();
  late.resolve(undefined);
  await finished.promise;
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(made.value.snapshot(), stopped);
  assert.deepEqual(captureQuestionSession(made.value)?.task?.result, result.result);
  assert.deepEqual(captureQuestionSession(made.value)?.task?.sourceReferences, []);
  assert.equal(made.value.snapshot().budget?.reserved.modelCalls, 1);
  assert.equal(made.value.snapshot().budget?.consumed.billableTokens, 0);
  assert.deepEqual(await made.value.startTask(task('replay'), control()), { status: 'refused', reasonCode: 'accounting-pending' });
  assert.equal(sends, 1);
});

test('session question input is independent of the literal search query cap while preserving context admission', async () => {
  let calls = 0;
  const created = openSession({
    sessionId: 'independent-input',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    run: async request => {
      calls++;
      return reply(request);
    },
  });
  assert.ok(created.ok);
  const request = { ...task(), question: 'Explain '.repeat(50), profile: { ...profile, repository: { ...profile.repository, maxQueryBytes: 256 } } };
  const first = await created.value.startTask(request, control());
  assert.equal(first.status, 'completed');
  assert.equal(calls, 1);
  if (first.status !== 'completed') return;
  const next = await created.value.continueTask({ taskId: 'task', turnId: first.turnId, question: 'Clarify '.repeat(45) }, control());
  assert.equal(next.status, 'completed');
  assert.equal(calls, 2);
  assert.deepEqual(await created.value.startTask({ ...request, taskId: 'oversized', question: 'a'.repeat(65537) }, control()), { status: 'refused', reasonCode: 'invalid-request' });
  assert.equal(calls, 2);
});

test('trusted session restore preserves exact turns and settled task allowance without replaying the runner', async () => {
  let calls = 0,
    writes = 0;
  const run = async (request: QuestionSessionRunRequest) => {
    calls++;
    const reservation = request.budget.reserveModelCall(10);
    assert.ok(reservation.ok);
    await reservation.value.execute(
      async () => true,
      () => ({ kind: 'model-usage', usage: { status: 'complete', inputTokens: 10, outputTokens: 1 } }),
    );
    return reply(request);
  };
  const made = openSession({
    sessionId: 'restorable',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    run,
    now: () => 10,
    durability: {
      persist: async () => {
        writes++;
      },
    },
  });
  assert.ok(made.ok);
  const first = await made.value.startTask(task(), control());
  assert.equal(first.status, 'completed');
  assert.ok(writes >= 4);
  const saved = captureQuestionSession(made.value);
  assert.ok(saved);
  const restored = openSession({
    sessionId: 'restorable',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    run,
    now: () => 1_000_000,
    durability: {
      restore: saved,
      persist: async () => {
        writes++;
      },
    },
  });
  assert.ok(restored.ok);
  assert.equal(calls, 1);
  assert.equal(restored.value.snapshot().budget?.consumed.billableTokens, 11);
  assert.equal(restored.value.snapshot().turnId, first.status === 'completed' ? first.turnId : null);
  assert.equal((await restored.value.continueTask({ taskId: 'task', turnId: 'wrong', question: 'Again' }, control())).status, 'refused');
  if (first.status !== 'completed') return;
  assert.equal((await restored.value.continueTask({ taskId: 'task', turnId: first.turnId, question: 'Explain the next step' }, control())).status, 'completed');
  assert.equal(calls, 2);
  assert.equal(restored.value.snapshot().budget?.consumed.billableTokens, 22);
  restored.value.closeSession();
  await flushQuestionSession(restored.value);
  const closed = captureQuestionSession(restored.value);
  assert.equal(closed?.closed, true);
  assert.equal(closed?.task?.budget.consumed.billableTokens, 22);
  const invalid = openSession({
    sessionId: 'different-session',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    run,
    durability: { restore: saved, persist: async () => undefined },
  });
  assert.equal(invalid.ok, false);
});

test('session validates one captured binding and refuses invalid snapshots without replacing the current task', async () => {
  let reads = 0;
  let calls = 0;
  let retained: QuestionSessionRunRequest | undefined;
  const supplied = { ...binding };
  Object.defineProperty(supplied, 'workspaceId', { enumerable: true, get: () => (++reads === 1 ? 'workspace' : 'unchecked-workspace') });
  const made = openSession({
    sessionId: 'session',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    run: async request => {
      calls++;
      retained = request;
      return reply(request);
    },
  });
  assert.ok(made.ok);
  assert.equal((await made.value.startTask({ ...task(), binding: supplied }, control())).status, 'completed');
  assert.equal(reads, 1);
  assert.equal(retained?.identity.binding.workspaceId, 'workspace');
  const before = made.value.snapshot();
  let invalidReads = 0;
  const invalid = { ...binding };
  Object.defineProperty(invalid, 'workspaceId', { enumerable: true, get: () => (++invalidReads === 1 ? '' : 'workspace') });
  assert.deepEqual(await made.value.startTask({ ...task('next'), binding: invalid }, control()), { status: 'refused', reasonCode: 'invalid-request' });
  assert.equal(invalidReads, 1);
  assert.equal(calls, 1);
  assert.deepEqual(made.value.snapshot(), before);
});

test('repository switching refuses during compaction without reading input or cancelling the task', async () => {
  let calls = 0;
  const made = openSession({
    sessionId: 'session',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    now: () => 0,
    run: async request => {
      calls++;
      return reply(request);
    },
  });
  assert.ok(made.ok);
  await made.value.startTask(task(), control());
  const compacting = made.value.compactSession();
  const before = made.value.snapshot();
  let reads = 0;
  const replacement = { ...task('next'), binding: { ...binding, repositoryId: 'other' } };
  Object.defineProperty(replacement, 'question', {
    enumerable: true,
    get: () => {
      reads++;
      return 'Explain other';
    },
  });
  assert.deepEqual(await made.value.switchRepository(replacement, control()), { status: 'refused', reasonCode: 'busy' });
  assert.equal(reads, 0);
  assert.equal(calls, 1);
  assert.deepEqual(made.value.snapshot(), before);
  assert.equal((await compacting).status, 'compacted');
  assert.equal(made.value.snapshot().budget?.status, 'open');
  assert.equal((await made.value.switchRepository(replacement, control())).status, 'completed');
  assert.equal(calls, 2);
});

for (const operation of ['startTask', 'switchRepository'] as const) {
  test(operation + ' fences re-entrant input preparation and releases the fence after a thrown getter', async () => {
    let calls = 0;
    const made = openSession({
      sessionId: 'session',
      pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
      run: async request => {
        calls++;
        return reply(request);
      },
    });
    assert.ok(made.ok);
    let nested: ReturnType<typeof made.value.startTask> | undefined;
    const supplied = task();
    Object.defineProperty(supplied, 'question', {
      enumerable: true,
      get() {
        nested = made.value[operation](task('reentrant'), control());
        return 'Explain recovery';
      },
    });
    assert.equal((await made.value[operation](supplied, control())).status, 'completed');
    assert.deepEqual(await nested, { status: 'refused', reasonCode: 'busy' });
    assert.equal(calls, 1);
    assert.equal(made.value.snapshot().taskId, 'task');
    const throwing = task('throws');
    Object.defineProperty(throwing, 'question', {
      enumerable: true,
      get() {
        throw new Error('input-probe');
      },
    });
    await assert.rejects(made.value[operation](throwing, control()), /input-probe/);
    assert.equal((await made.value.startTask(task('after-throw'), control())).status, 'completed');
    assert.equal(calls, 2);
  });
}

test('session snapshots constraint elements once before validation and retained projection', async () => {
  let reads = 0;
  let retained: readonly string[] | undefined;
  const constraints: string[] = [];
  Object.defineProperty(constraints, 0, { enumerable: true, get: () => (++reads === 1 ? 'Inspect source only' : 'MARKER_SECRET_CONSTRAINT') });
  const made = openSession({
    sessionId: 'session',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    run: async request => {
      retained = request.context.constraints;
      return reply(request);
    },
  });
  assert.ok(made.ok);
  const outcome = await made.value.startTask({ ...task(), constraints }, control());
  assert.ok(outcome.status === 'completed' && outcome.result.kind === 'insufficient-evidence');
  assert.equal(reads, 1);
  assert.deepEqual(retained, ['Inspect source only']);
  assert.deepEqual(made.value.snapshot().projection?.constraints, ['Inspect source only']);
});

test('caller cancellation during task preparation prevents runner dispatch and closes the retained ledger', async () => {
  const caller = new AbortController();
  let calls = 0;
  const made = openSession({
    sessionId: 'session',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    now: () => {
      caller.abort();
      return 0;
    },
    run: async request => {
      calls++;
      return reply(request);
    },
  });
  assert.ok(made.ok);
  const outcome = await made.value.startTask(task(), { ...control(), signal: caller.signal });
  assert.equal(calls, 0);
  assert.ok(outcome.status === 'completed' && outcome.result.kind === 'cancelled');
  assert.equal(made.value.snapshot().budget?.status, 'cancelled');
});

test('a runner outcome after the caller deadline cannot deliver source claims or citations', async t => {
  const release = Promise.withResolvers<undefined>();
  let runnerSignal: AbortSignal | undefined;
  const made = openSession({
    sessionId: 'session',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    run: async (request, execution) => {
      runnerSignal = execution.signal;
      await release.promise;
      return {
        result: {
          schemaVersion: 'repository-question/1',
          identity: request.identity,
          usage: { status: 'missing' },
          kind: 'answered',
          claims: [{ claimId: 'claim', text: 'The source returns one.', kind: 'observation', evidence: [{ evidenceId: 'evidence', range: { startLine: 1, endLine: 1 } }] }],
          citations: [{ evidenceId: 'evidence', path: 'entry.py', range: { startLine: 1, endLine: 1 }, originalByteDigest: digest, excerptDigest: digest }],
          limitations: [],
        },
        retrieval: null,
      };
    },
  });
  assert.ok(made.ok);
  t.after(() => {
    release.resolve(undefined);
    made.value.closeSession();
  });
  const pending = made.value.startTask(task(), { ...control(), deadlineEpochMs: Date.now() + 20 });
  await new Promise(resolve => setTimeout(resolve, 40));
  release.resolve(undefined);
  const outcome = await pending;
  assert.ok(outcome.status === 'completed' && outcome.result.kind === 'budget-exhausted', JSON.stringify(outcome));
  assert.ok(!('claims' in outcome.result));
  assert.ok(!('citations' in outcome.result));
  assert.equal(runnerSignal?.aborted, true);
  assert.equal(made.value.snapshot().budget?.status, 'cancelled');
});

test('session expiry bounds an in-flight runner and prevents its later effect', async t => {
  const release = Promise.withResolvers<undefined>();
  let effects = 0;
  let effectiveDeadline = Infinity;
  let runnerSignal: AbortSignal | undefined;
  const expiry = Date.now() + 30;
  const made = openSession({
    sessionId: 'session',
    expiresAtEpochMs: expiry,
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    run: async (request, execution) => {
      effectiveDeadline = execution.deadlineEpochMs;
      runnerSignal = execution.signal;
      await release.promise;
      if (!execution.signal.aborted && Date.now() < execution.deadlineEpochMs) effects++;
      return reply(request);
    },
  });
  assert.ok(made.ok);
  t.after(() => {
    release.resolve(undefined);
    made.value.closeSession();
  });
  const pending = made.value.startTask(task(), control());
  await new Promise(resolve => setTimeout(resolve, 45));
  release.resolve(undefined);
  assert.deepEqual(await pending, { status: 'refused', reasonCode: 'closed' });
  assert.equal(effectiveDeadline, expiry);
  assert.equal(runnerSignal?.aborted, true);
  assert.equal(effects, 0);
});

test('explicit continuation retains one ledger and task while a new task receives a new ledger', async () => {
  const seen: QuestionSessionRunRequest[] = [];
  const created = openSession({
    sessionId: 'session',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    run: async (request: QuestionSessionRunRequest) => {
      seen.push(request);
      return reply(request);
    },
  });
  assert.ok(created.ok);
  const first = await created.value.submitQuestion(task(), control());
  assert.equal(first.status, 'completed');
  if (first.status !== 'completed') return;
  assert.equal(first.result.kind, 'insufficient-evidence');
  const continued = await created.value.continueTask({ taskId: 'task', turnId: first.turnId, question: 'What happens next?' }, control());
  assert.equal(continued.status, 'completed');
  assert.equal(seen[0]?.budget, seen[1]?.budget);
  assert.notEqual(seen[0]?.identity.runId, seen[1]?.identity.runId);
  assert.equal(seen[1]?.context.intent, 'Explain recovery');
  assert.deepEqual(seen[1]?.context.constraints, ['Inspect source only']);
  assert.equal((await created.value.startTask(task('other'), control())).status, 'completed');
  assert.notEqual(seen[1]?.budget, seen[2]?.budget);
});

test('unresolved clarification cannot disappear when mandatory projection exceeds its byte limit', async () => {
  const created = openSession({
    sessionId: 'session',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    run: async (request: QuestionSessionRunRequest) => ({
      result: {
        schemaVersion: 'repository-question/1',
        identity: request.identity,
        usage: { status: 'missing' },
        kind: 'awaiting-clarification',
        clarification: { clarificationId: 'clarify:1', round: 1, question: 'Which recovery? '.repeat(35), explanation: 'Two mechanisms exist.', unresolvedReferents: ['retry', 'restore'] },
      },
      retrieval: null,
    }),
  });
  assert.ok(created.ok);
  const first = await created.value.startTask({ ...task(), profile: { ...profile, runtime: { ...profile.runtime, maxConversationBytes: 450 } } }, control());
  assert.equal(first.status, 'completed');
  if (first.status !== 'completed') return;
  assert.equal(first.result.kind, 'blocked');
  assert.deepEqual(await created.value.continueTask({ taskId: 'task', turnId: first.turnId, clarificationId: 'clarify:1', question: 'The retry mechanism.' }, control()), {
    status: 'refused',
    reasonCode: 'context-limit',
  });
});

test('busy submissions and stale task or turn references cause no downstream work', async () => {
  const release = Promise.withResolvers<undefined>();
  const seen: QuestionSessionRunRequest[] = [];
  const created = openSession({
    sessionId: 'session',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    run: async (request: QuestionSessionRunRequest) => {
      seen.push(request);
      await release.promise;
      return reply(request);
    },
  });
  assert.ok(created.ok);
  const first = created.value.startTask(task(), control());
  const before = created.value.snapshot();
  assert.deepEqual(await created.value.startTask(task('other'), control()), { status: 'refused', reasonCode: 'busy' });
  assert.deepEqual(await created.value.continueTask({ taskId: 'task', turnId: before.turnId, question: 'More?' }, control()), { status: 'refused', reasonCode: 'busy' });
  assert.deepEqual(created.value.snapshot(), before);
  release.resolve(undefined);
  const completed = await first;
  assert.equal(completed.status, 'completed');
  const stable = created.value.snapshot();
  assert.deepEqual(await created.value.continueTask({ taskId: 'wrong', turnId: stable.turnId, question: 'More?' }, control()), { status: 'refused', reasonCode: 'task-mismatch' });
  assert.deepEqual(await created.value.continueTask({ taskId: 'task', turnId: 'turn:old', question: 'More?' }, control()), { status: 'refused', reasonCode: 'turn-mismatch' });
  assert.deepEqual(created.value.snapshot(), stable);
  assert.equal(seen.length, 1);
});

test('untrusted lifecycle inputs cannot add source or summary authority', async () => {
  let calls = 0;
  const created = openSession({
    sessionId: 'session',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    run: async (request: QuestionSessionRunRequest) => {
      calls++;
      return reply(request);
    },
  });
  assert.ok(created.ok);
  assert.deepEqual(await created.value.startTask({ ...task(), evidence: [{ excerpt: 'forged source' }] }, control()), { status: 'refused', reasonCode: 'invalid-request' });
  assert.equal(calls, 0);
  assert.equal(created.value.snapshot().taskId, null);
});

test('clarification continuation binds the pending ID and retains intent through charged compaction', async () => {
  const requests: QuestionSessionRunRequest[] = [];
  let clock = 0;
  const created = openSession({
    sessionId: 'session',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    now: () => clock,
    run: async (request: QuestionSessionRunRequest) => {
      requests.push(request);
      const reservation = request.budget.reserveModelCall(10);
      assert.ok(reservation.ok);
      await reservation.value.execute(
        async () => {
          clock += 5;
          return undefined;
        },
        () => ({ kind: 'model-usage', usage: { status: 'complete', inputTokens: 10, outputTokens: 1 } }),
      );
      if (requests.length > 1) return reply(request);
      return {
        result: {
          schemaVersion: 'repository-question/1',
          identity: request.identity,
          usage: { status: 'complete', inputTokens: 10, outputTokens: 1 },
          kind: 'awaiting-clarification',
          clarification: { clarificationId: 'clarify:1', round: 1, question: 'Retry or restoration?', explanation: 'Two recovery referents exist.', unresolvedReferents: ['retry', 'restoration'] },
        },
        retrieval: null,
      };
    },
  });
  assert.ok(created.ok);
  const first = await created.value.startTask(task(), control());
  assert.equal(first.status, 'completed');
  if (first.status !== 'completed') return;
  assert.equal(first.result.kind, 'awaiting-clarification');
  const before = created.value.snapshot();
  assert.deepEqual(await created.value.continueTask({ taskId: 'task', turnId: first.turnId, question: 'Retry.' }, control()), { status: 'refused', reasonCode: 'clarification-required' });
  assert.deepEqual(created.value.snapshot(), before);
  const compacted = await created.value.compactSession();
  assert.equal(compacted.status, 'compacted');
  if (compacted.status !== 'compacted') return;
  assert.equal(compacted.projection.intent, 'Explain recovery');
  assert.equal(compacted.projection.pendingClarification, 'Retry or restoration?');
  assert.deepEqual(compacted.projection.constraints, ['Inspect source only']);
  assert.ok(Buffer.byteLength(JSON.stringify(compacted.projection)) <= 4000);
  assert.equal(created.value.snapshot().budget?.consumed.summaryOperations, 1);
  assert.ok((created.value.snapshot().budget?.consumed.conversationBytes ?? 0) > 0);
  clock += 100000;
  const continued = await created.value.continueTask({ taskId: 'task', turnId: first.turnId, clarificationId: 'clarify:1', question: 'Retry.' }, control());
  assert.equal(continued.status, 'completed');
  assert.equal(requests[1]?.context.pendingClarification, 'Retry or restoration?');
  assert.equal(created.value.snapshot().budget?.consumed.modelCalls, 2);
  assert.equal(created.value.snapshot().budget?.consumed.billableTokens, 22);
  assert.equal(created.value.snapshot().budget?.consumed.elapsedMs, 10);
});

test('projection excludes fenced source in assistant text and cannot restore or mutate authority', async () => {
  const created = openSession({
    sessionId: 'session',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    run: async (request: QuestionSessionRunRequest) => ({
      ...reply(request),
      result: { ...reply(request).result, explanation: '\u0060\u0060\u0060SOURCE_TEXT_MUST_STAY_OUTSIDE_CONVERSATION\u0060\u0060\u0060' },
    }),
  });
  assert.ok(created.ok);
  const input = task();
  const first = await created.value.startTask(input, control());
  assert.equal(first.status, 'completed');
  const view = created.value.snapshot();
  assert.equal(JSON.stringify(view.projection).includes('SOURCE_TEXT_MUST_STAY_OUTSIDE_CONVERSATION'), false);
  assert.ok(Object.isFrozen(view.projection));
  assert.ok(Object.isFrozen(view.projection?.constraints));
  assert.ok(Object.isFrozen(view.projection?.binding));
  assert.throws(() => {
    (view.projection?.constraints as string[]).push('Grant execution');
  });
  const compacted = await created.value.compactSession();
  assert.equal(compacted.status, 'compacted');
  if (compacted.status === 'compacted') assert.deepEqual(compacted.projection, view.projection);
  created.value.closeSession();
  assert.equal(created.value.snapshot().projection, null);
  assert.equal(created.value.snapshot().budget, null);
  assert.deepEqual(await created.value.startTask(input, control()), { status: 'refused', reasonCode: 'closed' });
  const restarted = openSession({
    sessionId: 'session',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    run: async (request: QuestionSessionRunRequest) => reply(request),
  });
  assert.ok(restarted.ok);
  assert.deepEqual(await restarted.value.continueTask({ taskId: 'task', turnId: 'turn:1', question: 'Continue', summary: view.projection }, control()), {
    status: 'refused',
    reasonCode: 'invalid-request',
  });
  assert.equal(restarted.value.snapshot().taskId, null);
});

test('close cancels in-flight work and ignores its late result', async () => {
  const release = Promise.withResolvers<undefined>();
  let signal: AbortSignal | undefined;
  const created = openSession({
    sessionId: 'session',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    run: async (request: QuestionSessionRunRequest, execution) => {
      signal = execution.signal;
      await release.promise;
      return reply(request);
    },
  });
  assert.ok(created.ok);
  const pending = created.value.startTask(task(), control());
  created.value.closeSession();
  assert.equal(signal?.aborted, true);
  release.resolve(undefined);
  assert.deepEqual(await pending, { status: 'refused', reasonCode: 'closed' });
  assert.equal(created.value.snapshot().taskId, null);
});

test('ambiguous continuation across tasks needs an explicit task reference and repeated task IDs cannot reset budgets', async () => {
  let calls = 0;
  const created = openSession({
    sessionId: 'session',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    run: async (request: QuestionSessionRunRequest) => {
      calls++;
      return reply(request);
    },
  });
  assert.ok(created.ok);
  await created.value.startTask(task(), control());
  const next = await created.value.startTask(task('next'), control());
  assert.equal(next.status, 'completed');
  if (next.status !== 'completed') return;
  assert.deepEqual(await created.value.continueTask({ turnId: next.turnId, question: 'And its recovery?' }, control()), { status: 'refused', reasonCode: 'clarification-required' });
  assert.deepEqual(await created.value.startTask(task(), control()), { status: 'refused', reasonCode: 'invalid-request' });
  assert.equal(calls, 2);
});

test('lifecycle snapshots top-level input values once before using task authority', async () => {
  const seen: QuestionSessionRunRequest[] = [];
  const created = openSession({
    sessionId: 'session',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    run: async (request: QuestionSessionRunRequest) => {
      seen.push(request);
      return reply(request);
    },
  });
  assert.ok(created.ok);
  let reads = 0;
  const supplied = {
    ...task(),
    get question() {
      return ++reads === 1 ? 'Original user intent' : 'Changed user intent';
    },
  };
  const first = await created.value.startTask(supplied, control());
  assert.equal(first.status, 'completed');
  assert.equal(reads, 1);
  assert.equal(seen[0]?.question, 'Original user intent');
  assert.equal(seen[0]?.context.intent, 'Original user intent');
});

test('expired session capabilities refuse operations instead of accepting reconstructed context', async () => {
  let calls = 0;
  const created = openSession({
    sessionId: 'session',
    expiresAtEpochMs: Date.now() + 25,
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    run: async (request: QuestionSessionRunRequest) => {
      calls++;
      return reply(request);
    },
  });
  assert.ok(created.ok);
  await new Promise(resolve => setTimeout(resolve, 35));
  assert.deepEqual(await created.value.startTask(task(), control()), { status: 'refused', reasonCode: 'closed' });
  assert.equal(created.value.snapshot().closed, true);
  assert.equal(calls, 0);
});

test('explicit stale rebind preserves task ledger and clears old source context without automatic retries', async () => {
  const seen: QuestionSessionRunRequest[] = [];
  const created = openSession({
    sessionId: 'session',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    run: async (request: QuestionSessionRunRequest) => {
      seen.push(request);
      if (seen.length === 1)
        return {
          ...reply(request),
          result: { schemaVersion: 'repository-question/1', identity: request.identity, usage: { status: 'missing' }, kind: 'stale-repository', reasonCode: 'binding-mismatch' },
        };
      return reply(request);
    },
  });
  assert.ok(created.ok);
  const first = await created.value.startTask(task(), control());
  assert.equal(first.status, 'completed');
  if (first.status !== 'completed') return;
  assert.deepEqual(await created.value.continueTask({ taskId: 'task', turnId: first.turnId, question: 'Retry' }, control()), { status: 'refused', reasonCode: 'rebind-required' });
  assert.equal(seen.length, 1);
  const rebound = await created.value.continueTask(
    { taskId: 'task', turnId: first.turnId, question: 'Inspect current revision', rebind: { binding: { ...binding, revisionDigest: 'sha256:' + 'b'.repeat(64) } } },
    control(),
  );
  assert.equal(rebound.status, 'completed');
  assert.equal(seen[0]?.budget, seen[1]?.budget);
  assert.equal(seen[1]?.profile, seen[0]?.profile);
  assert.equal(seen[1]?.identity.taskId, 'task');
  assert.equal(seen[1]?.identity.binding.revisionDigest, 'sha256:' + 'b'.repeat(64));
  assert.equal(seen[1]?.context.intent, 'Explain recovery');
  assert.deepEqual(seen[1]?.sourceReferences, []);
});

test('repository switch cancels work but cannot replace an unknown held ledger until trusted reconciliation', async t => {
  const provider = Promise.withResolvers<undefined>();
  const seen: QuestionSessionRunRequest[] = [];
  let held: QuestionBudgetReservation | undefined;
  const created = openSession({
    sessionId: 'session',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    run: async (request: QuestionSessionRunRequest) => {
      seen.push(request);
      if (seen.length === 1) {
        const admission = request.budget.reserveModelCall(10);
        assert.ok(admission.ok);
        held = admission.value;
        await admission.value.execute(
          async () => provider.promise,
          () => ({ kind: 'model-usage', usage: { status: 'complete', inputTokens: 10, outputTokens: 1 } }),
        );
      }
      return reply(request);
    },
  });
  assert.ok(created.ok);
  t.after(() => {
    created.value.closeSession();
    provider.resolve(undefined);
  });
  const initial = created.value.startTask(task(), control());
  const other = { ...task('new'), binding: { ...binding, repositoryId: 'other-repo' }, question: 'Inspect other source' };
  const switched = await created.value.switchRepository(other, control());
  assert.deepEqual(switched, { status: 'refused', reasonCode: 'accounting-pending' });
  const old = await initial;
  assert.equal(old.status, 'completed');
  assert.ok(old.status === 'completed' && old.result.kind === 'cancelled');
  assert.equal(seen.length, 1);
  assert.deepEqual(await created.value.startTask(task('same-repo-new-task'), control()), { status: 'refused', reasonCode: 'accounting-pending' });
  assert.ok(held);
  assert.ok(held.reconcile({ kind: 'model-usage', usage: { status: 'complete', inputTokens: 10, outputTokens: 1 } }).ok);
  assert.deepEqual(await created.value.startTask(other, control()), { status: 'refused', reasonCode: 'switch-required' });
  assert.equal((await created.value.switchRepository(other, control())).status, 'completed');
  assert.equal(seen.length, 2);
  assert.notEqual(seen[0]?.budget, seen[1]?.budget);
  assert.deepEqual(seen[1]?.sourceReferences, []);
  assert.deepEqual(seen[1]?.context.conversation, []);
  provider.resolve(undefined);
});

test('closing during start preparation does not install a task', async () => {
  const made = openSession({
    sessionId: 'session',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    run: async () => assert.fail('closed session must not run'),
  });
  assert.ok(made.ok);
  const input = {
    ...task(),
    get question() {
      made.value.closeSession();
      return 'Explain recovery';
    },
  };
  assert.deepEqual(await made.value.startTask(input, control()), { status: 'refused', reasonCode: 'closed' });
  assert.equal(made.value.snapshot().taskId, null);
});

for (const stop of ['abort', 'deadline'] as const) {
  test('a switch stopped during preparation leaves the current ledger open: ' + stop, async t => {
    const made = openSession({ sessionId: 'session', pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 }, run: async request => reply(request) });
    assert.ok(made.ok);
    assert.equal((await made.value.startTask(task(), control())).status, 'completed');
    const cancellation = new AbortController();
    const deadlineEpochMs = Date.now() + 10000;
    let time = deadlineEpochMs - 1;
    t.mock.method(Date, 'now', () => time);
    const constraints: string[] = [];
    Object.defineProperty(constraints, 0, {
      get() {
        if (stop === 'abort') cancellation.abort();
        else time = deadlineEpochMs;
        return 'Inspect source only';
      },
    });
    const replacement = { ...task('next'), constraints };
    assert.deepEqual(await made.value.switchRepository(replacement, { deadlineEpochMs, signal: cancellation.signal }), { status: 'refused', reasonCode: 'invalid-request' });
    assert.equal(made.value.snapshot().budget?.status, 'open');
    assert.equal(made.value.snapshot().taskId, 'task');
  });
}

test('continuation holds the preparation guard across caller access and releases it after a throw', async () => {
  let calls = 0;
  const made = openSession({
    sessionId: 'session',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    run: async request => {
      calls++;
      return reply(request);
    },
  });
  assert.ok(made.ok);
  const first = await made.value.startTask(task(), control());
  assert.equal(first.status, 'completed');
  const input = { taskId: 'task', turnId: first.turnId, question: 'What next?' };
  let nested: ReturnType<typeof made.value.continueTask> | undefined;
  await assert.rejects(
    made.value.continueTask(input, {
      ...control(),
      get work(): never {
        nested = made.value.continueTask(input, control());
        throw new Error('control accessor');
      },
    }),
    /control accessor/,
  );
  assert.deepEqual(await nested, { status: 'refused', reasonCode: 'busy' });
  assert.equal((await made.value.continueTask(input, control())).status, 'completed');
  assert.equal(calls, 2);
});

for (const change of ['close', 'replace'] as const) {
  test('cancel refuses when reading taskId causes ' + change, async () => {
    const made = openSession({ sessionId: 'session', pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 }, run: async request => reply(request) });
    assert.ok(made.ok);
    assert.equal((await made.value.startTask(task(), control())).status, 'completed');
    let replacement: ReturnType<typeof made.value.startTask> | undefined;
    const result = made.value.cancelTask({
      get taskId() {
        if (change === 'close') made.value.closeSession();
        else replacement = made.value.startTask(task('next'), control());
        return change === 'close' ? 'task' : 'next';
      },
    });
    assert.deepEqual(result, { status: 'refused', reasonCode: change === 'close' ? 'closed' : 'task-mismatch' });
    if (replacement) {
      assert.equal((await replacement).status, 'completed');
      assert.equal(made.value.snapshot().budget?.status, 'open');
    }
  });
}

test('cancelled turns persist terminal state before returning completed and route persist failure to accounting-pending', async () => {
  const saved: unknown[] = [];
  let persistCount = 0;
  let failSecondPersist = false;
  const enteredSecond = Promise.withResolvers<undefined>();
  const releaseSecond = Promise.withResolvers<undefined>();
  const abort = new AbortController();
  const made = openSession({
    sessionId: 'durable-cancel',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    durability: {
      persist: async record => {
        persistCount++;
        if (persistCount === 1) abort.abort();
        if (persistCount === 2) {
          enteredSecond.resolve(undefined);
          await releaseSecond.promise;
          if (failSecondPersist) throw new Error('disk full');
        }
        saved.push(record);
      },
    },
    run: async request => reply(request),
  });
  assert.ok(made.ok);
  const pending = made.value.startTask(task(), { signal: abort.signal, deadlineEpochMs: Date.now() + 10_000 });
  const gate = await Promise.race([
    enteredSecond.promise.then(() => 'entered' as const),
    pending.then(() => 'resolved-early' as const),
    new Promise<'timeout'>(resolve => setTimeout(() => resolve('timeout'), 1000)),
  ]);
  assert.equal(gate, 'entered');
  const whileHeld = await Promise.race([pending.then(() => 'resolved-early'), new Promise<string>(resolve => setTimeout(() => resolve('held'), 25))]);
  assert.equal(whileHeld, 'held');
  releaseSecond.resolve(undefined);
  const outcome = await pending;
  assert.equal(outcome.status, 'completed');
  if (outcome.status === 'completed') assert.equal(outcome.result.kind, 'cancelled');
  const lastSaved = saved.at(-1) as { task?: { result?: { kind: string } } };
  assert.equal(lastSaved.task?.result?.kind, 'cancelled');

  persistCount = 0;
  failSecondPersist = true;
  const abort2 = new AbortController();
  const made2 = openSession({
    sessionId: 'durable-cancel-fail',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    durability: {
      persist: async record => {
        persistCount++;
        if (persistCount === 1) abort2.abort();
        if (persistCount >= 2 && failSecondPersist) throw new Error('disk full');
        saved.push(record);
      },
    },
    run: async request => reply(request),
  });
  assert.ok(made2.ok);
  assert.deepEqual(await made2.value.startTask(task(), { signal: abort2.signal, deadlineEpochMs: Date.now() + 10_000 }), { status: 'refused', reasonCode: 'accounting-pending' });
});

test('paired checkpoints reject orphaned or mixed rows and recover validated v1 data without replay', async () => {
  let calls = 0;
  const options = {
    sessionId: 'legacy',
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    run: async (request: QuestionSessionRunRequest) => {
      calls++;
      return reply(request);
    },
  };
  const made = openSession(options);
  assert.ok(made.ok);
  await made.value.startTask(task(), control());
  const saved = captureQuestionSession(made.value);
  assert.ok(saved?.task);
  const restore = (version: number, conversation: unknown[]) =>
    openSession({
      ...options,
      durability: {
        persist: async () => undefined,
        restore: { ...saved, schemaVersion: 'question-session-checkpoint/' + version, task: { ...saved.task, projection: { ...saved.task?.projection, conversation } } },
      },
    });
  const rows = saved.task.projection.conversation;
  assert.deepEqual(rows, [
    { role: 'user', text: 'Explain recovery' },
    { role: 'assistant', outcome: 'insufficient-evidence', text: 'More source is required.' },
  ]);
  const old = restore(1, [rows[0]]);
  assert.ok(old.ok);
  assert.deepEqual(old.value.snapshot().projection?.conversation, []);
  assert.equal(restore(1, [...rows]).ok, false);
  assert.equal(restore(1, [{ role: 'user', text: 'MARKER_SECRET_PRIVATE' }]).ok, false);
  for (const corrupt of [[rows[0]], [rows[1]], [rows[1], rows[0]], [rows[0], { ...rows[1], outcome: 'failed' }], [rows[0], { ...rows[1], evidenceId: 'fake' }]])
    assert.equal(restore(2, corrupt).ok, false);
  assert.equal(calls, 1);
});
