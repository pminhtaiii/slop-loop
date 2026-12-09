import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createQuestionBudgetLedger } from '../../../src/questions/budget.ts';
import type { QuestionBudgetAccountingReceiptV1 } from '../../../src/questions/budget.ts';
import { captureQuestionBudget, reconcileQuestionBudget, type QuestionBudgetCheckpoint } from '../../../src/questions/budget-recovery.ts';

const validRuntime = {
  maxToolCalls: 5,
  maxModelCalls: 3,
  maxScannedFiles: 20,
  maxScannedBytes: 100_000,
  maxReturnedBytes: 20_000,
  maxInputTokensPerCall: 2_000,
  maxOutputTokensPerCall: 500,
  maxBillableTokensTask: 7_500,
  maxCostMicrosTask: 100_000,
  maxElapsedMsTask: 30_000,
  maxClarificationRounds: 2,
  maxConversationBytes: 10_000,
  maxFinalBytes: 4_000,
} as const;

const validRepository = {
  maxFileBytes: 20_000,
  maxSpanBytes: 4_000,
  maxSpanLines: 60,
  maxPageEntries: 100,
  maxSearchHits: 20,
  maxQueryBytes: 1_000,
  maxPathBytes: 500,
} as const;

const validRetrieval = {
  maxFiles: 7,
  maxChunks: 200,
  maxVectorDimensions: 16,
  maxBatchSize: 8,
  maxConcurrentIndexWriters: 1,
  maxConcurrentRetrievalWorkers: 1,
  maxIndexDiskBytes: 50_000,
  maxSqliteCacheBytes: 4_000,
  maxWorkerMemoryBytes: 100_000,
  maxExactScanVectors: 50,
  maxIndexDeadlineMs: 1_000,
  maxRetrievalDeadlineMs: 500,
} as const;

test('durable ledger persists reservation before adapter effects and restores charges without replay or replenishment', async () => {
  const records: QuestionBudgetCheckpoint[] = [];
  const pricing = { inputMicrosPerMillionTokens: 100, outputMicrosPerMillionTokens: 200 };
  const made = createQuestionBudgetLedger(validProfile(), {
    pricing,
    now: () => 10,
    durability: {
      persist: async record => {
        records.push(record);
      },
    },
  });
  assert.ok(made.ok);
  const call = made.value.reserveModelCall(100);
  assert.ok(call.ok);
  await call.value.execute(
    async () => {
      assert.equal(records.at(-1)?.reservations.at(-1)?.status, 'running');
      return { inputTokens: 80, outputTokens: 12 };
    },
    usage => ({ kind: 'model-usage', usage: { status: 'complete', ...usage } }),
  );
  const saved = captureQuestionBudget(made.value);
  assert.ok(saved);
  assert.equal(saved.consumed.billableTokens, 92);
  const restored = createQuestionBudgetLedger(validProfile(), { pricing, now: () => 1000000, durability: { restore: saved, persist: async () => undefined } });
  assert.ok(restored.ok);
  assert.deepEqual(restored.value.snapshot().consumed, made.value.snapshot().consumed);
  assert.equal(restored.value.snapshot().consumed.modelCalls, 1);
  const next = restored.value.reserveModelCall(100);
  assert.ok(next.ok);
  assert.notEqual(next.value.id, call.value.id);
  next.value.releaseBeforeDispatch();
});

test('durable uncertain dispatch keeps its exact reservation after restore and only bound owner reconciliation settles it once', async () => {
  let running: QuestionBudgetCheckpoint | undefined;
  const pricing = { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 };
  const made = createQuestionBudgetLedger(validProfile(), {
    pricing,
    now: () => 10,
    durability: {
      persist: async record => {
        running = record;
      },
    },
  });
  assert.ok(made.ok);
  const call = made.value.reserveModelCall(100);
  assert.ok(call.ok);
  await assert.rejects(
    call.value.execute(
      async () => {
        throw new Error('controlled disconnect');
      },
      () => ({ kind: 'model-usage', usage: { status: 'unknown', reasonCode: 'timeout' } }),
    ),
  );
  assert.ok(running);
  const restored = createQuestionBudgetLedger(validProfile(), { pricing, now: () => 1000000, durability: { restore: running, persist: async () => undefined } });
  assert.ok(restored.ok);
  assert.equal(restored.value.snapshot().status, 'blocked');
  assert.equal(restored.value.reserveModelCall(100).ok, false);
  assert.equal(restored.value.snapshot().reserved.billableTokens, 600);
  const receipt = { kind: 'model-usage', usage: { status: 'complete', inputTokens: 90, outputTokens: 10 } } as const;
  assert.equal((await reconcileQuestionBudget(restored.value, call.value.id, receipt, 50)).ok, true);
  assert.equal(restored.value.snapshot().consumed.billableTokens, 100);
  assert.equal((await reconcileQuestionBudget(restored.value, call.value.id, receipt, 50)).ok, true);
  assert.equal(restored.value.snapshot().consumed.billableTokens, 100);
  assert.equal((await reconcileQuestionBudget(restored.value, call.value.id, { ...receipt, usage: { ...receipt.usage, outputTokens: 11 } }, 50)).ok, false);
});

test('durable checkpoints use integer conservative active-time bounds with a fractional monotonic clock', async () => {
  let tick = 10;
  const made = createQuestionBudgetLedger(validProfile(), { pricing, now: () => tick, durability: { persist: async () => undefined } });
  assert.ok(made.ok);
  const call = made.value.reserveModelCall(100);
  assert.ok(call.ok);
  tick = 11.5;
  await call.value.execute(
    async () => null,
    () => ({ kind: 'model-usage', usage: { status: 'complete', inputTokens: 80, outputTokens: 12 } }),
  );
  const saved = captureQuestionBudget(made.value);
  assert.ok(saved);
  assert.ok(saved.reservations.every(row => Number.isSafeInteger(row.maxElapsedMs)));
  assert.ok(createQuestionBudgetLedger(validProfile(), { pricing, durability: { restore: saved, persist: async () => undefined } }).ok);
});

function validProfile(runtimeOverrides: Partial<Record<keyof typeof validRuntime, number>> = {}, retrievalOverrides: Partial<Record<keyof typeof validRetrieval, number>> = {}) {
  return {
    schemaVersion: 'question-budget/1',
    runtime: { ...validRuntime, ...runtimeOverrides },
    repository: validRepository,
    retrieval: { ...validRetrieval, ...retrievalOverrides },
  };
}

const pricing = {
  inputMicrosPerMillionTokens: 100_000,
  outputMicrosPerMillionTokens: 200_000,
} as const;

test('same-task follow-up snapshot and final validation reserve only remaining finite capacity', async () => {
  const created = createQuestionBudgetLedger(validProfile(), { pricing, now: () => 0 });
  assert.ok(created.ok);
  const first = created.value.reserveSnapshotAdmission();
  assert.ok(first.ok);
  assert.ok(
    (
      await first.value.execute(
        async () => undefined,
        () => ({ kind: 'work', work: { scannedFiles: 1, scannedBytes: 100 } }),
      )
    ).ok,
  );
  const second = created.value.reserveSnapshotAdmission();
  assert.ok(second.ok, 'prior scans cannot prevent admission when remaining capacity suffices');
  assert.equal(second.value.maximumWork.scannedBytes, 99900);
  assert.ok(
    (
      await second.value.execute(
        async () => undefined,
        () => ({ kind: 'work', work: { scannedFiles: 1, scannedBytes: 100 } }),
      )
    ).ok,
  );
  const firstFinal = created.value.reserveFinalValidation();
  assert.ok(firstFinal.ok);
  assert.ok(
    (
      await firstFinal.value.execute(
        async () => undefined,
        () => ({ kind: 'work', work: { finalBytes: 100 } }),
      )
    ).ok,
  );
  const secondFinal = created.value.reserveFinalValidation();
  assert.ok(secondFinal.ok, 'later delivery uses remaining task output capacity');
  assert.equal(secondFinal.value.maximumWork.finalBytes, 3900);
  assert.ok(
    (
      await secondFinal.value.execute(
        async () => undefined,
        () => ({ kind: 'work', work: { finalBytes: 3900 } }),
      )
    ).ok,
  );
  assert.equal(created.value.snapshot().consumed.scannedBytes, 200);
  assert.equal(created.value.snapshot().consumed.finalBytes, 4000);
  const exhausted = created.value.reserveFinalValidation();
  assert.deepEqual(exhausted, { ok: false, reasonCode: 'output-limit' });
});

test('no-dispatch accounting requires the exact private host result and a model reservation', async () => {
  for (const scenario of ['missing-identity', 'copied-identity', 'repository', 'extra-receipt-key', 'valid'] as const) {
    let clock = 0;
    const created = createQuestionBudgetLedger(validProfile(), { pricing, now: () => clock });
    assert.ok(created.ok);
    const admission = scenario === 'repository' ? created.value.reserveRepositoryOperation('read') : created.value.reserveModelCall(100);
    assert.ok(admission.ok);
    const privateResult = Object.freeze({});
    const actualResult = scenario === 'copied-identity' ? {} : privateResult;
    const result = await admission.value.execute(
      async () => {
        clock = 3;
        return actualResult;
      },
      () => (scenario === 'extra-receipt-key' ? { kind: 'model-not-dispatched', extra: true } : { kind: 'model-not-dispatched' }),
      scenario === 'missing-identity' ? undefined : privateResult,
    );
    const state = created.value.snapshot();
    if (scenario === 'valid') {
      assert.deepEqual(result, { ok: true, value: privateResult });
      assert.equal(state.status, 'open');
      assert.equal(state.consumed.elapsedMs, 3);
      assert.equal(state.consumed.modelCalls, 0);
      assert.equal(state.reserved.modelCalls, 0);
      assert.equal(state.reserved.billableTokens, 0);
      assert.deepEqual(admission.value.reconcile({ kind: 'model-not-dispatched' }), { ok: false, reasonCode: 'accounting-unknown' });
    } else {
      assert.deepEqual(result, { ok: false, reasonCode: 'accounting-unknown' });
      assert.equal(state.status, 'blocked');
      if (scenario !== 'repository') assert.equal(state.reserved.billableTokens, 600);
    }
  }
});

test('a held actual model dispatch cannot be refunded using a no-dispatch reconciliation receipt', async () => {
  const created = createQuestionBudgetLedger(validProfile(), { pricing, now: () => 0 });
  assert.ok(created.ok);
  const admission = created.value.reserveModelCall(100);
  assert.ok(admission.ok);
  await assert.rejects(
    admission.value.execute(
      async () => {
        throw new Error('Controlled actual dispatch failure');
      },
      () => ({ kind: 'model-usage', usage: { status: 'missing' } }),
    ),
  );
  const held = created.value.snapshot();
  assert.deepEqual(admission.value.reconcile({ kind: 'model-not-dispatched' }), { ok: false, reasonCode: 'accounting-unknown' });
  assert.deepEqual(created.value.snapshot(), held);
  assert.equal(held.reserved.billableTokens, 600);
  assert.equal(held.status, 'blocked');
});

test('malformed accounting after an actual dispatch retains the hold instead of bypassing runtime validation', async () => {
  const created = createQuestionBudgetLedger(validProfile(), { pricing, now: () => 0 });
  assert.ok(created.ok);
  const admission = created.value.reserveModelCall(100);
  assert.ok(admission.ok);
  // Exercise a malformed external accounting callback despite its static return type.
  const result = await admission.value.execute(
    async () => 'actual-response',
    () => null as unknown as QuestionBudgetAccountingReceiptV1,
  );
  assert.deepEqual(result, { ok: false, reasonCode: 'accounting-unknown' });
  assert.equal(created.value.snapshot().status, 'blocked');
  assert.equal(created.value.snapshot().reserved.billableTokens, 600);
});

test('public compiler exceptions preserve the original error and release nonprovider work after charging time', async () => {
  for (const elapsed of [4, 20]) {
    let clock = 0;
    const created = createQuestionBudgetLedger(validProfile({ maxElapsedMsTask: 10 }), { pricing, now: () => clock });
    assert.ok(created.ok);
    const error = new Error('Original controlled compiler error');
    await assert.rejects(
      created.value.runModelCompilation(() => {
        clock = elapsed;
        throw error;
      }),
      actual => actual === error,
    );
    const state = created.value.snapshot();
    assert.equal(state.status, elapsed < 10 ? 'open' : 'exhausted');
    assert.equal(state.consumed.elapsedMs, Math.min(elapsed, 10));
    assert.equal(state.reserved.billableTokens, 0);
    assert.equal(state.reserved.modelCalls, 0);
    assert.equal(state.consumed.modelCalls, 0);
    assert.equal(created.value.reserveModelCall(100).ok, elapsed < 10);
  }
});

test('compiler activity at the exact task deadline exhausts admission with zero provider accounting', async () => {
  let clock = 0;
  const created = createQuestionBudgetLedger(validProfile({ maxElapsedMsTask: 10 }), { pricing, now: () => clock });
  assert.ok(created.ok);
  const result = await created.value.runModelCompilation(() => {
    clock = 10;
    return 'compiled';
  });
  assert.deepEqual(result, { ok: false, reasonCode: 'elapsed-deadline' });
  const state = created.value.snapshot();
  assert.equal(state.consumed.elapsedMs, 10);
  assert.equal(state.consumed.modelCalls, 0);
  assert.equal(state.consumed.billableTokens, 0);
  assert.equal(state.consumed.costMicros, 0);
  assert.equal(state.reserved.billableTokens, 0);
  let invoked = false;
  assert.deepEqual(
    await created.value.runModelCompilation(() => {
      invoked = true;
    }),
    { ok: false, reasonCode: 'elapsed-deadline' },
  );
  assert.equal(invoked, false);
  assert.deepEqual(created.value.reserveModelCall(100), { ok: false, reasonCode: 'elapsed-deadline' });
});

test('budget admission rejects missing retrieval limits before any operation can be reserved', () => {
  const result = createQuestionBudgetLedger({ schemaVersion: 'question-budget/1', runtime: validRuntime, repository: validRepository }, { pricing, now: () => 0 });

  assert.equal(result.ok, false);
  if (result.ok) throw new Error('invalid budget profile was admitted');
  assert.equal(result.reasonCode, 'invalid-config');
  assert.deepEqual(
    result.errors.map(error => error.path),
    ['budgetProfile'],
  );
});

test('snapshot admission reserves its finite file, byte, and deadline bounds before the adapter runs', async () => {
  const created = createQuestionBudgetLedger(validProfile(), { pricing, now: () => 10 });
  assert.ok(created.ok);
  const reservation = created.value.reserveSnapshotAdmission();
  assert.ok(reservation.ok);
  assert.deepEqual(reservation.value.maximumWork, {
    scannedFiles: 7,
    scannedBytes: 100_000,
  });
  assert.equal(reservation.value.deadlineAt, 1_010);

  let ioCount = 0;
  const execution = await reservation.value.execute(
    async ({ signal }) => {
      assert.equal(signal.aborted, false);
      ioCount += 1;
      return { scannedFiles: 2, scannedBytes: 400 };
    },
    work => ({ kind: 'work', work }),
  );

  assert.ok(execution.ok);
  assert.equal(ioCount, 1);
  assert.equal(created.value.snapshot().consumed.scannedFiles, 2);
  assert.equal(created.value.snapshot().consumed.scannedBytes, 400);
  assert.equal(created.value.snapshot().reserved.scannedBytes, 0);
});

test('a known pre-dispatch refusal releases its reservation without charging a call', async () => {
  const created = createQuestionBudgetLedger(validProfile(), { pricing, now: () => 10 });
  assert.ok(created.ok);
  const read = created.value.reserveRepositoryOperation('read');
  assert.ok(read.ok);
  assert.equal(created.value.snapshot().reserved.scannedBytes, validRuntime.maxScannedBytes);

  assert.deepEqual(read.value.releaseBeforeDispatch(), { ok: true, value: undefined });
  assert.equal(created.value.snapshot().reserved.scannedBytes, 0);
  assert.equal(created.value.snapshot().consumed.toolCalls, 0);
  let ioCount = 0;
  assert.deepEqual(
    await read.value.execute(
      async () => {
        ioCount += 1;
        return {};
      },
      work => ({ kind: 'work', work }),
    ),
    { ok: false, reasonCode: 'duplicate-settlement' },
  );
  assert.equal(ioCount, 0);
});

test('an exact tool-call boundary denies final validation before its IO callback runs', async () => {
  const created = createQuestionBudgetLedger(validProfile({ maxToolCalls: 1 }), { pricing, now: () => 10 });
  assert.ok(created.ok);
  const read = created.value.reserveRepositoryOperation('read');
  assert.ok(read.ok);
  const readResult = await read.value.execute(
    async () => ({ scannedFiles: 1, scannedBytes: 500, returnedBytes: 40 }),
    work => ({ kind: 'work', work }),
  );
  assert.ok(readResult.ok);
  assert.equal(created.value.snapshot().consumed.toolCalls, 1);

  let finalIoCount = 0;
  const final = created.value.reserveFinalValidation();
  if (final.ok) {
    await final.value.execute(
      async () => {
        finalIoCount += 1;
        return {};
      },
      work => ({ kind: 'work', work }),
    );
  } else assert.equal(final.reasonCode, 'tool-limit');

  assert.equal(finalIoCount, 0);
  assert.equal(created.value.snapshot().status, 'exhausted');
});

test('exact scan limits deny final validation without invoking its adapter', async () => {
  const cases = [
    { profile: validProfile({ maxScannedBytes: 20_000 }), sourceRead: true, work: { scannedFiles: 1, scannedBytes: 20_000 } },
    { profile: validProfile({ maxScannedFiles: 1 }), sourceRead: false, work: { scannedFiles: 1, scannedBytes: 100 } },
  ];

  for (const { profile, sourceRead, work } of cases) {
    const created = createQuestionBudgetLedger(profile, { pricing, now: () => 10 });
    assert.ok(created.ok);
    const ledger = created.value;
    const scan = sourceRead ? ledger.reserveRepositoryOperation('read') : ledger.reserveSnapshotAdmission();
    assert.ok(scan.ok);
    assert.ok(
      (
        await scan.value.execute(
          async () => work,
          actual => ({ kind: 'work', work: actual }),
        )
      ).ok,
    );

    let finalIoCount = 0;
    const final = ledger.reserveFinalValidation();
    if (final.ok) {
      await final.value.execute(
        async () => {
          finalIoCount += 1;
          return { finalBytes: 2 };
        },
        actual => ({ kind: 'work', work: actual }),
      );
    }
    assert.equal(finalIoCount, 0);
    assert.deepEqual(final, { ok: false, reasonCode: 'scan-limit' });
    assert.equal(ledger.snapshot().status, 'exhausted');
  }
});

test('cancellation aborts the adapter signal and ignores a late result while retaining its hold', async () => {
  const created = createQuestionBudgetLedger(validProfile(), { pricing, now: () => 10 });
  assert.ok(created.ok);
  const read = created.value.reserveRepositoryOperation('read');
  assert.ok(read.ok);
  let resolveLate: ((value: { scannedFiles: number; scannedBytes: number; returnedBytes: number }) => void) | undefined;
  let accountCalls = 0;
  const pending = read.value.execute(
    ({ signal }) => {
      assert.equal(signal.aborted, false);
      return new Promise(resolve => {
        resolveLate = resolve;
      });
    },
    work => {
      accountCalls += 1;
      return { kind: 'work', work };
    },
  );

  created.value.cancel();
  assert.equal(read.value.signal.aborted, true);
  assert.ok(resolveLate);
  resolveLate({ scannedFiles: 1, scannedBytes: 10, returnedBytes: 5 });
  const result = await pending;

  assert.deepEqual(result, { ok: false, reasonCode: 'cancelled' });
  assert.equal(accountCalls, 0);
  assert.equal(created.value.snapshot().status, 'cancelled');
  assert.equal(created.value.snapshot().reserved.scannedBytes, validRuntime.maxScannedBytes);
});

test('model reservations settle trusted usage once at exact integer micro-cost', async () => {
  const created = createQuestionBudgetLedger(validProfile(), { pricing, now: () => 10 });
  assert.ok(created.ok);
  const call = created.value.reserveModelCall(100);
  assert.ok(call.ok);
  assert.equal(call.value.maximumBillableTokens, 600);
  assert.equal(call.value.maximumCostMicros, 110);

  let dispatches = 0;
  const response = {
    decision: { kind: 'insufficient', explanation: 'The inspected source does not establish this.' },
    usage: { status: 'complete', inputTokens: 80, outputTokens: 12 },
  } as const;
  const result = await call.value.execute(
    async () => {
      dispatches += 1;
      return response;
    },
    value => ({ kind: 'model-usage', usage: value.usage }),
  );

  assert.ok(result.ok);
  assert.equal(created.value.snapshot().consumed.modelCalls, 1);
  assert.equal(created.value.snapshot().consumed.billableTokens, 92);
  assert.equal(created.value.snapshot().consumed.costMicros, 11);
  assert.equal(created.value.snapshot().reserved.costMicros, 0);
  assert.deepEqual(
    await call.value.execute(
      async () => {
        dispatches += 1;
        return response;
      },
      value => ({ kind: 'model-usage', usage: value.usage }),
    ),
    { ok: false, reasonCode: 'duplicate-settlement' },
  );
  assert.equal(dispatches, 1);
});

test('a pre-reserved model call stays reserved when another call is running', async () => {
  let now = 10;
  const created = createQuestionBudgetLedger(validProfile(), { pricing, now: () => now });
  assert.ok(created.ok);
  const ledger = created.value;
  const first = ledger.reserveModelCall(100);
  const second = ledger.reserveModelCall(100);
  assert.ok(first.ok);
  assert.ok(second.ok);

  const usage = { status: 'complete', inputTokens: 80, outputTokens: 12 } as const;
  const response = Promise.withResolvers<typeof usage>();
  const running = first.value.execute(
    () => response.promise,
    value => ({ kind: 'model-usage', usage: value }),
  );
  now = 20;
  let secondIoCount = 0;
  try {
    const attempted = await second.value.execute(
      async () => {
        secondIoCount += 1;
        return usage;
      },
      value => ({ kind: 'model-usage', usage: value }),
    );

    assert.equal(secondIoCount, 0);
    assert.deepEqual(attempted, { ok: false, reasonCode: 'busy' });
    assert.equal(ledger.snapshot().consumed.modelCalls, 0);
    assert.equal(ledger.snapshot().consumed.elapsedMs, 10);
    assert.equal(ledger.snapshot().reserved.modelCalls, 2);
    assert.deepEqual(second.value.releaseBeforeDispatch(), { ok: true, value: undefined });
    assert.equal(ledger.snapshot().reserved.modelCalls, 1);
  } finally {
    response.resolve(usage);
    assert.ok((await running).ok);
  }
  assert.equal(ledger.snapshot().consumed.modelCalls, 1);
  assert.equal(ledger.snapshot().consumed.billableTokens, 92);
  assert.equal(ledger.snapshot().reserved.modelCalls, 0);
});

test('unknown model usage holds the full reservation and blocks the next dispatch', async () => {
  const created = createQuestionBudgetLedger(validProfile(), { pricing, now: () => 10 });
  assert.ok(created.ok);
  const call = created.value.reserveModelCall(100);
  assert.ok(call.ok);
  const result = await call.value.execute(
    async () => ({ usage: { status: 'unknown', reasonCode: 'timeout' } }),
    value => ({ kind: 'model-usage', usage: value.usage }),
  );

  assert.deepEqual(result, { ok: false, reasonCode: 'accounting-unknown' });
  assert.equal(created.value.snapshot().status, 'blocked');
  assert.equal(created.value.snapshot().reserved.modelCalls, 1);
  assert.equal(created.value.snapshot().reserved.billableTokens, 600);
  assert.equal(created.value.snapshot().reserved.costMicros, 110);
  assert.deepEqual(created.value.reserveModelCall(10), { ok: false, reasonCode: 'accounting-unknown' });

  const reconciled = call.value.reconcile({
    kind: 'model-usage',
    usage: { status: 'complete', inputTokens: 80, outputTokens: 12 },
  });
  assert.ok(reconciled.ok);
  assert.equal(created.value.snapshot().status, 'open');
  assert.equal(created.value.snapshot().reserved.billableTokens, 0);
  assert.equal(created.value.snapshot().consumed.billableTokens, 92);
  assert.deepEqual(
    call.value.reconcile({
      kind: 'model-usage',
      usage: { status: 'complete', inputTokens: 80, outputTokens: 12 },
    }),
    { ok: false, reasonCode: 'duplicate-settlement' },
  );
});

test('usage beyond the reserved input bound is rejected and held without admitting a response', async () => {
  const created = createQuestionBudgetLedger(validProfile(), { pricing, now: () => 10 });
  assert.ok(created.ok);
  const call = created.value.reserveModelCall(100);
  assert.ok(call.ok);
  const result = await call.value.execute(
    async () => ({ usage: { status: 'complete', inputTokens: 101, outputTokens: 1 } }),
    value => ({ kind: 'model-usage', usage: value.usage }),
  );

  assert.deepEqual(result, { ok: false, reasonCode: 'over-reservation' });
  assert.equal(created.value.snapshot().status, 'blocked');
  assert.equal(created.value.snapshot().reserved.billableTokens, 600);
});

test('retrieval queries and index batches settle against finite retrieval and task work limits', async () => {
  const created = createQuestionBudgetLedger(validProfile(), { pricing, now: () => 10 });
  assert.ok(created.ok);
  const query = created.value.reserveRetrievalQuery();
  assert.ok(query.ok);
  assert.equal(query.value.maximumWork.scannedVectors, validRetrieval.maxExactScanVectors);
  const queryResult = await query.value.execute(
    async () => ({ scannedVectors: 40 }),
    work => ({ kind: 'work', work }),
  );
  assert.ok(queryResult.ok);
  const nextQuery = created.value.reserveRetrievalQuery();
  assert.ok(nextQuery.ok);
  assert.equal(nextQuery.value.maximumWork.scannedVectors, 10);
  const nextQueryResult = await nextQuery.value.execute(
    async () => ({ scannedVectors: 10 }),
    work => ({ kind: 'work', work }),
  );
  assert.ok(nextQueryResult.ok);
  assert.deepEqual(created.value.reserveRetrievalQuery(), { ok: false, reasonCode: 'scan-limit' });

  const indexed = createQuestionBudgetLedger(validProfile(), { pricing, now: () => 10 });
  assert.ok(indexed.ok);
  const batch = indexed.value.reserveIndexBatch({
    files: 2,
    chunks: 20,
    diskBytes: 2_000,
    scannedFiles: 2,
    scannedBytes: 10_000,
    batchSize: 4,
    workerMemoryBytes: 50_000,
    cacheBytes: 1_000,
    vectorDimensions: 16,
  });
  assert.ok(batch.ok);
  const batchResult = await batch.value.execute(
    async () => ({ indexedFiles: 1, indexedChunks: 8, indexDiskBytes: 800, scannedFiles: 1, scannedBytes: 4_000 }),
    work => ({ kind: 'work', work }),
  );
  assert.ok(batchResult.ok);
  assert.equal(indexed.value.snapshot().consumed.indexedFiles, 1);
  assert.equal(indexed.value.snapshot().consumed.indexedChunks, 8);
  assert.equal(indexed.value.snapshot().consumed.indexDiskBytes, 800);
});

test('the same ledger carries tool charges across follow-up operations without a reset', async () => {
  const created = createQuestionBudgetLedger(validProfile({ maxToolCalls: 2 }), { pricing, now: () => 10 });
  assert.ok(created.ok);

  const firstRunRead = created.value.reserveRepositoryOperation('read');
  assert.ok(firstRunRead.ok);
  assert.ok(
    (
      await firstRunRead.value.execute(
        async () => ({ scannedFiles: 1, scannedBytes: 300, returnedBytes: 20 }),
        work => ({ kind: 'work', work }),
      )
    ).ok,
  );

  const followUpList = created.value.reserveRepositoryOperation('list');
  assert.ok(followUpList.ok);
  assert.ok(
    (
      await followUpList.value.execute(
        async () => ({ returnedBytes: 100 }),
        work => ({ kind: 'work', work }),
      )
    ).ok,
  );

  assert.equal(created.value.snapshot().consumed.toolCalls, 2);
  assert.deepEqual(created.value.reserveRepositoryOperation('read'), { ok: false, reasonCode: 'tool-limit' });
});

test('the exact elapsed deadline consumes time and rejects the response before accounting or later IO', async () => {
  let currentTime = 10;
  const created = createQuestionBudgetLedger(validProfile({ maxElapsedMsTask: 5 }), {
    pricing,
    now: () => currentTime,
  });
  assert.ok(created.ok);
  const read = created.value.reserveRepositoryOperation('read');
  assert.ok(read.ok);
  let accountingCalls = 0;
  const result = await read.value.execute(
    async () => {
      currentTime = 15;
      return { scannedFiles: 1, scannedBytes: 100, returnedBytes: 10 };
    },
    work => {
      accountingCalls += 1;
      return { kind: 'work', work };
    },
  );

  assert.deepEqual(result, { ok: false, reasonCode: 'elapsed-deadline' });
  assert.equal(accountingCalls, 0);
  assert.equal(created.value.snapshot().status, 'exhausted');
  assert.equal(created.value.snapshot().consumed.elapsedMs, 5);
  let finalIoCount = 0;
  const final = created.value.reserveFinalValidation();
  if (final.ok) {
    await final.value.execute(
      async () => {
        finalIoCount += 1;
        return {};
      },
      work => ({ kind: 'work', work }),
    );
  } else assert.equal(final.reasonCode, 'elapsed-deadline');
  assert.equal(finalIoCount, 0);
});

test('summary projection and clarification rounds consume their task-wide byte and round limits', async () => {
  const created = createQuestionBudgetLedger(validProfile(), { pricing, now: () => 10 });
  assert.ok(created.ok);

  const summary = created.value.reserveSummary(1_000);
  assert.ok(summary.ok);
  assert.deepEqual(summary.value.maximumWork, { conversationBytes: 1_000 });
  assert.ok(
    (
      await summary.value.execute(
        async () => ({ conversationBytes: 800 }),
        work => ({ kind: 'work', work }),
      )
    ).ok,
  );
  assert.equal(created.value.snapshot().consumed.conversationBytes, 800);
  assert.equal(created.value.snapshot().consumed.summaryOperations, 1);

  const clarification = created.value.reserveClarification();
  assert.ok(clarification.ok);
  assert.ok(
    (
      await clarification.value.execute(
        async () => ({ clarificationRounds: 1 }),
        work => ({ kind: 'work', work }),
      )
    ).ok,
  );
  assert.equal(created.value.snapshot().consumed.clarificationRounds, 1);
});

test('cancel resolves an in-flight operation before the adapter settles', async () => {
  const created = createQuestionBudgetLedger(validProfile(), { pricing, now: () => 10 });
  assert.ok(created.ok);
  const read = created.value.reserveRepositoryOperation('read');
  assert.ok(read.ok);
  const response = Promise.withResolvers<{ scannedFiles: number }>();
  let accountCalls = 0;
  const running = read.value.execute(
    () => response.promise,
    work => {
      accountCalls += 1;
      return { kind: 'work', work };
    },
  );
  created.value.cancel();
  const observed = await Promise.race([running, new Promise(resolve => setImmediate(() => resolve('still pending')))]);
  response.reject(new Error('adapter failed after cancellation'));
  assert.deepEqual(observed, { ok: false, reasonCode: 'cancelled' });
  assert.equal(accountCalls, 0);
  assert.equal(created.value.snapshot().reserved.scannedBytes, validRuntime.maxScannedBytes);
});

test('a deadline resolves an in-flight operation before the adapter settles', async () => {
  const created = createQuestionBudgetLedger(validProfile({ maxElapsedMsTask: 50 }), { pricing });
  assert.ok(created.ok);
  const read = created.value.reserveRepositoryOperation('read');
  assert.ok(read.ok);
  const response = Promise.withResolvers<{ scannedFiles: number }>();
  let accountCalls = 0;
  const running = read.value.execute(
    () => response.promise,
    work => {
      accountCalls += 1;
      return { kind: 'work', work };
    },
  );
  assert.equal(read.value.signal.aborted, false);
  const observed = Promise.race([running, new Promise(resolve => read.value.signal.addEventListener('abort', () => setImmediate(() => resolve('still pending')), { once: true }))]);
  const result = await observed;
  response.resolve({ scannedFiles: 1 });
  assert.deepEqual(result, { ok: false, reasonCode: 'elapsed-deadline' });
  assert.equal(accountCalls, 0);
  assert.equal(created.value.snapshot().reserved.scannedBytes, validRuntime.maxScannedBytes);
});

test('a busy admission cannot exhaust the ledger even when the planner would refuse', async () => {
  const created = createQuestionBudgetLedger(validProfile({ maxToolCalls: 1 }), { pricing, now: () => 10 });
  assert.ok(created.ok);
  const read = created.value.reserveRepositoryOperation('read');
  assert.ok(read.ok);
  const response = Promise.withResolvers<{ scannedFiles: number }>();
  const running = read.value.execute(
    () => response.promise,
    work => ({ kind: 'work', work }),
  );
  try {
    assert.deepEqual(created.value.reserveRepositoryOperation('read'), { ok: false, reasonCode: 'busy' });
    assert.equal(created.value.snapshot().status, 'open');
  } finally {
    response.resolve({ scannedFiles: 1 });
    await running;
  }
  assert.equal(created.value.snapshot().consumed.toolCalls, 1);
});

test('authoritative usage settles a cancelled ledger without permitting another dispatch', async () => {
  const created = createQuestionBudgetLedger(validProfile(), { pricing, now: () => 10 });
  assert.ok(created.ok);
  const summary = created.value.reserveSummary(4);
  assert.ok(summary.ok);
  const call = created.value.reserveModelCall(100);
  assert.ok(call.ok);
  assert.deepEqual(
    await call.value.execute(
      async () => ({ status: 'unknown', reasonCode: 'timeout' }),
      usage => ({ kind: 'model-usage', usage }),
    ),
    { ok: false, reasonCode: 'accounting-unknown' },
  );
  created.value.cancel();
  assert.equal(created.value.snapshot().status, 'cancelled');
  assert.equal(created.value.snapshot().reserved.billableTokens, 600);
  assert.deepEqual(call.value.reconcile({ kind: 'model-usage', usage: { status: 'complete', inputTokens: 101, outputTokens: 12 } }), { ok: false, reasonCode: 'over-reservation' });
  assert.equal(created.value.snapshot().reserved.billableTokens, 600);
  const receipt = { kind: 'model-usage', usage: { status: 'complete', inputTokens: 80, outputTokens: 12 } } as const;
  assert.deepEqual(call.value.reconcile(receipt), { ok: true, value: undefined });
  const settled = created.value.snapshot();
  assert.equal(settled.status, 'cancelled');
  assert.equal(settled.reserved.modelCalls, 0);
  assert.equal(settled.reserved.billableTokens, 0);
  assert.equal(settled.reserved.costMicros, 0);
  assert.equal(settled.consumed.modelCalls, 1);
  assert.equal(settled.consumed.billableTokens, 92);
  assert.equal(settled.consumed.costMicros, 11);
  assert.deepEqual(call.value.reconcile(receipt), { ok: false, reasonCode: 'duplicate-settlement' });
  assert.deepEqual(created.value.snapshot(), settled);
  assert.deepEqual(created.value.reserveModelCall(100), { ok: false, reasonCode: 'cancelled' });
  assert.deepEqual(
    await summary.value.execute(
      () => assert.fail('cancelled reservation dispatched'),
      () => assert.fail('cancelled reservation accounted for an adapter response'),
    ),
    { ok: false, reasonCode: 'cancelled' },
  );
});

test('complete usage reconciles a call cancelled in flight while subsequent starts remain refused', async () => {
  const created = createQuestionBudgetLedger(validProfile(), { pricing, now: () => 10 });
  assert.ok(created.ok);
  const summary = created.value.reserveSummary(4);
  assert.ok(summary.ok);
  const call = created.value.reserveModelCall(100);
  assert.ok(call.ok);
  const response = Promise.withResolvers<{ status: 'complete'; inputTokens: number; outputTokens: number }>();
  const running = call.value.execute(
    () => response.promise,
    usage => ({ kind: 'model-usage', usage }),
  );
  created.value.cancel();
  assert.deepEqual(await running, { ok: false, reasonCode: 'cancelled' });
  assert.equal(created.value.snapshot().reserved.billableTokens, 600);
  const receipt = { kind: 'model-usage', usage: { status: 'complete', inputTokens: 80, outputTokens: 12 } } as const;
  assert.deepEqual(call.value.reconcile(receipt), { ok: true, value: undefined });
  const settled = created.value.snapshot();
  assert.equal(settled.status, 'cancelled');
  assert.equal(settled.reserved.modelCalls, 0);
  assert.equal(settled.reserved.billableTokens, 0);
  assert.equal(settled.reserved.costMicros, 0);
  assert.equal(settled.consumed.modelCalls, 1);
  assert.equal(settled.consumed.billableTokens, 92);
  assert.equal(settled.consumed.costMicros, 11);
  response.resolve(receipt.usage);
  await Promise.resolve();
  assert.deepEqual(created.value.snapshot(), settled);
  assert.deepEqual(created.value.reserveModelCall(100), { ok: false, reasonCode: 'cancelled' });
  assert.deepEqual(
    await summary.value.execute(
      () => assert.fail('cancelled ledger dispatched another call'),
      () => assert.fail('cancelled ledger accounted for another response'),
    ),
    { ok: false, reasonCode: 'cancelled' },
  );
});

test('checkpoint validation rejects non-string discriminants and inconsistent work or token maxima', () => {
  const created = createQuestionBudgetLedger(validProfile(), { pricing, now: () => 10, durability: { persist: async () => undefined } });
  assert.ok(created.ok);
  const call = created.value.reserveModelCall(100);
  assert.ok(call.ok);
  const heldCall = call.value.execute(
    async () => ({ status: 'unknown', reasonCode: 'timeout' }),
    usage => ({ kind: 'model-usage', usage }),
  );
  return heldCall.then(() => {
    const saved = captureQuestionBudget(created.value);
    assert.ok(saved);
    const badStatus = { ...saved, status: ['open'] };
    assert.equal(createQuestionBudgetLedger(validProfile(), { pricing, durability: { restore: badStatus, persist: async () => undefined } }).ok, false);
    const badMaxWork = {
      ...saved,
      reservations: saved.reservations.map(row => ({ ...row, maximumWork: { scannedBytes: 100 } })),
    };
    assert.equal(createQuestionBudgetLedger(validProfile(), { pricing, durability: { restore: badMaxWork, persist: async () => undefined } }).ok, false);
  });
});

test('recovery owner persists work-exhausted settlements and releases restored non-dispatched model calls while public reconcile keeps refusal', async () => {
  const snapshots: QuestionBudgetCheckpoint[] = [];
  const created = createQuestionBudgetLedger(validProfile(), {
    pricing,
    now: () => 10,
    durability: {
      persist: async record => {
        snapshots.push(record);
      },
    },
  });
  assert.ok(created.ok);
  const read = created.value.reserveRepositoryOperation('read');
  assert.ok(read.ok);
  let readCheckpoint: QuestionBudgetCheckpoint | undefined;
  await read.value
    .execute(
      async () => {
        readCheckpoint = captureQuestionBudget(created.value);
        throw new Error('crash');
      },
      () => ({ kind: 'work', work: { scannedBytes: 10 } }),
    )
    .catch(() => undefined);
  assert.ok(readCheckpoint);
  const persistedRead: QuestionBudgetCheckpoint[] = [];
  const restoredRead = createQuestionBudgetLedger(validProfile(), {
    pricing,
    now: () => 20,
    durability: {
      restore: readCheckpoint,
      persist: async record => {
        persistedRead.push(record);
      },
    },
  });
  assert.ok(restoredRead.ok);
  const readRowId = readCheckpoint.reservations[0]?.id ?? '';
  assert.ok(readRowId);
  const workReceipt: QuestionBudgetAccountingReceiptV1 = { kind: 'work-exhausted', work: { scannedBytes: validRepository.maxSpanBytes }, reasonCode: 'scan-limit' };
  assert.deepEqual(await reconcileQuestionBudget(restoredRead.value, readRowId, workReceipt, 5), { ok: true, value: undefined });
  assert.equal(restoredRead.value.snapshot().status, 'exhausted');
  assert.equal(restoredRead.value.snapshot().reasonCode, 'scan-limit');
  const savedRead = persistedRead.at(-1);
  const savedReservation = savedRead?.reservations.find(row => row.id === readRowId);
  const capturedReservation = captureQuestionBudget(restoredRead.value)?.reservations.find(row => row.id === readRowId);
  assert.ok(savedRead && savedReservation && capturedReservation);
  assert.equal(typeof savedReservation.settlementDigest, 'string');
  assert.equal(savedReservation.settlementDigest, capturedReservation.settlementDigest);
  assert.deepEqual(await reconcileQuestionBudget(restoredRead.value, readRowId, workReceipt, 5), { ok: true, value: undefined });

  const modelLedger = createQuestionBudgetLedger(validProfile(), { pricing, now: () => 10, durability: { persist: async () => undefined } });
  assert.ok(modelLedger.ok);
  const modelCall = modelLedger.value.reserveModelCall(100);
  assert.ok(modelCall.ok);
  let modelCheckpoint: QuestionBudgetCheckpoint | undefined;
  await modelCall.value
    .execute(
      async () => {
        modelCheckpoint = captureQuestionBudget(modelLedger.value);
        throw new Error('crash before dispatch');
      },
      () => ({ kind: 'model-usage', usage: { status: 'unknown', reasonCode: 'timeout' } }),
    )
    .catch(() => undefined);
  assert.ok(modelCheckpoint);
  const restoredModel = createQuestionBudgetLedger(validProfile(), { pricing, now: () => 20, durability: { restore: modelCheckpoint, persist: async () => undefined } });
  assert.ok(restoredModel.ok);
  const nextModel = restoredModel.value.reserveModelCall(100);
  assert.equal(nextModel.ok, false);
  const modelResId = modelCheckpoint.reservations[0]?.id ?? '';
  assert.ok(modelResId);
  assert.deepEqual(await reconcileQuestionBudget(restoredModel.value, modelResId, { kind: 'model-not-dispatched' }, 2), { ok: true, value: undefined });
  assert.equal(restoredModel.value.snapshot().status, 'open');
  assert.equal(restoredModel.value.snapshot().consumed.modelCalls, 0);
  assert.equal(restoredModel.value.snapshot().reserved.billableTokens, 0);
});
