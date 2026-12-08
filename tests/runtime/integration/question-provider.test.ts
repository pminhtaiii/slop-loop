import assert from 'node:assert/strict';
import test from 'node:test';
import { createQuestionProvider, type QuestionProviderOptions } from '../../../src/runtime/question-provider.ts';
import { createQuestionBudgetLedger } from '../../../src/questions/budget.ts';
import { createQuestionModelPort } from '../../../src/questions/model.ts';
import type { QuestionCompiledRequestV1, QuestionModelTransportControlV1 } from '../../../src/questions/model-types.ts';
import { QUESTION_FIXTURE_PROFILES } from '../../../eval/questions/cases.ts';

const digest = 'sha256:' + 'a'.repeat(64);
const identity = {
  sessionId: 'session',
  taskId: 'task',
  runId: 'run',
  questionId: 'question',
  binding: { repositoryId: 'repo', workspaceId: 'workspace', revisionDigest: digest, policyDigest: digest },
  configDigest: digest,
};
const serialized = JSON.stringify({
  schemaVersion: 'repository-question/1',
  providerId: 'controlled-provider',
  modelId: 'controlled-model',
  maxOutputTokens: 80,
  system: 'Read only.',
  tools: { clarify: {} },
  question: 'Explain recovery',
});
const request: QuestionCompiledRequestV1 = { serialized, providerId: 'controlled-provider', modelId: 'controlled-model', maxOutputTokens: 80, inputTokens: 100, visibleEvidenceIds: [] };
function control(overrides: Partial<QuestionModelTransportControlV1> = {}): QuestionModelTransportControlV1 {
  return {
    signal: new AbortController().signal,
    deadlineAt: performance.now() + 10000,
    remainingMs: 10000,
    hasTime: () => true,
    admission: { reservationId: 'reservation', identity, maximumBillableTokens: 180, maximumCostMicros: 1000 },
    ...overrides,
  };
}

const decision = { kind: 'clarify', question: 'Which recovery flow?', explanation: 'Two flows exist.', unresolvedReferents: ['recovery'] };
function options(overrides: Partial<QuestionProviderOptions> = {}): QuestionProviderOptions {
  return {
    mode: 'controlled',
    endpoint: 'https://provider.invalid/v1/messages',
    apiKey: 'controlled-secret-key',
    providerId: 'controlled-provider',
    modelId: 'controlled-model',
    pricing: { inputMicrosPerMillionTokens: 100, outputMicrosPerMillionTokens: 200 },
    maxResponseBytes: 16384,
    counter: { kind: 'controlled', providerId: 'controlled-provider', modelId: 'controlled-model', countWireRequest: () => 100 },
    fetch: async () =>
      Response.json({
        type: 'message',
        model: 'controlled-model',
        content: [{ type: 'text', text: JSON.stringify(decision) }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 90, output_tokens: 15 },
      }),
    ...overrides,
  };
}

test('question provider counts the complete actual Anthropic envelope and delivers one structured decision', async () => {
  const counted: string[] = [];
  const sent: RequestInit[] = [];
  const base = options();
  const provider = createQuestionProvider(
    options({
      counter: {
        ...base.counter,
        countWireRequest: body => {
          counted.push(body);
          return 100;
        },
      },
      fetch: async (_url, init) => {
        sent.push(init ?? {});
        return base.fetch(_url, init);
      },
    }),
  );
  assert.equal(provider.ok, true);
  if (!provider.ok) return;
  assert.equal(provider.value.counter.countRequest(serialized), 100);
  assert.equal(sent.length, 0);
  assert.deepEqual(await provider.value.transport.send(request, control()), { decision, usage: { status: 'complete', inputTokens: 90, outputTokens: 15 } });
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.body, counted[0]);
  const wire = JSON.parse(String(sent[0]?.body)) as { model: string; max_tokens: number; messages: { content: string }[]; system: string; stream: boolean };
  assert.equal(wire.model, 'controlled-model');
  assert.equal(wire.max_tokens, 80);
  assert.equal(wire.messages[0]?.content, serialized);
  assert.match(wire.system, /Read-only repository question/);
  assert.equal(wire.stream, false);
  assert.equal(sent[0]?.redirect, 'manual');
  assert.deepEqual(sent[0]?.headers, { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': 'controlled-secret-key' });
});

test('actual question model and ledger settle controlled provider usage without a repair task', async () => {
  const provider = createQuestionProvider(options());
  assert.ok(provider.ok);
  const profile = QUESTION_FIXTURE_PROFILES[2]?.profile;
  assert.ok(profile);
  const budget = createQuestionBudgetLedger(profile, { pricing: provider.value.pricing });
  assert.ok(budget.ok);
  const model = createQuestionModelPort({ identity, profile, budget: budget.value, ...provider.value });
  assert.ok(model.ok);
  const result = await model.value.decide({ question: 'Explain recovery.' }, new AbortController().signal);
  assert.equal(result.status, 'ok');
  assert.equal(budget.value.snapshot().reserved.billableTokens, 0);
  assert.equal(budget.value.snapshot().consumed.billableTokens, 105);
});

test('missing or invalid host prerequisites refuse before any provider fetch', () => {
  let calls = 0;
  const base = options({
    fetch: async () => {
      calls++;
      throw new Error('must not dispatch');
    },
  });
  const invalid: unknown[] = [
    {},
    { ...base, endpoint: undefined },
    { ...base, endpoint: 'https://user:pass@provider.invalid/messages' },
    { ...base, endpoint: 'https://provider.invalid/messages?secret=1' },
    { ...base, endpoint: 'http://provider.invalid/messages' },
    { ...base, apiKey: '' },
    { ...base, pricing: undefined },
    { ...base, pricing: { inputMicrosPerMillionTokens: -1, outputMicrosPerMillionTokens: 1 } },
    { ...base, mode: 'host' },
    { ...base, maxResponseBytes: 0 },
    { ...base, fetch: undefined },
    { ...base, counter: { ...base.counter, kind: 'certified-upper-bound', certificationId: '' } },
    { ...base, counter: { ...base.counter, modelId: 'wrong-model' } },
    { ...base, providerId: undefined, counter: { ...base.counter, providerId: undefined } },
  ];
  for (const input of invalid) assert.deepEqual(createQuestionProvider(input as QuestionProviderOptions), { ok: false, reasonCode: 'invalid-provider-config' });
  assert.equal(calls, 0);
});

test('host-certified counters remain explicitly bound and the admitted configuration is detached', async () => {
  const base = options();
  const source = {
    ...base,
    pricing: { ...base.pricing },
    mode: 'host' as const,
    returnedModelId: 'response-alias',
    counter: { ...base.counter, kind: 'certified-upper-bound' as const, certificationId: 'host-certificate-v1' },
  };
  const provider = createQuestionProvider(source);
  assert.ok(provider.ok);
  source.endpoint = 'https://changed.invalid/messages';
  source.modelId = 'changed-model';
  source.pricing.inputMicrosPerMillionTokens = 999;
  assert.equal(provider.value.counter.kind, 'certified-upper-bound');
  assert.equal(provider.value.counter.certificationId, 'host-certificate-v1');
  assert.equal(provider.value.pricing.inputMicrosPerMillionTokens, 100);
  assert.equal(provider.value.counter.countRequest(serialized), 100);
});

test('send checks envelope caps, reservation ceilings, actual counting and binding before fetch', async () => {
  let calls = 0;
  const base = options();
  const provider = createQuestionProvider(
    options({
      fetch: async (url, init) => {
        calls++;
        return base.fetch(url, init);
      },
    }),
  );
  assert.ok(provider.ok);
  for (const bad of [
    { ...request, maxOutputTokens: 79 },
    { ...request, inputTokens: 99 },
    { ...request, modelId: 'wrong' },
    { ...request, serialized: '{}' },
  ]) {
    const result = await provider.value.transport.send(bad, control());
    assert.equal((result as { usage: { status: string } }).usage.status, 'unknown');
  }
  for (const admission of [
    { ...control().admission, maximumBillableTokens: 179 },
    { ...control().admission, maximumCostMicros: 0 },
    { ...control().admission, identity: { ...identity, taskId: '' } },
  ])
    await provider.value.transport.send(request, control({ admission }));
  assert.equal(calls, 0);
});

test('malformed or unexpected provider responses cannot become decisions and never retry', async () => {
  const valid = { type: 'message', model: 'controlled-model', content: [{ type: 'text', text: JSON.stringify(decision) }], stop_reason: 'end_turn', usage: { input_tokens: 90, output_tokens: 15 } };
  const samples: readonly [unknown, 'unknown' | 'complete', number | undefined][] = [
    [{ ...valid, model: 'wrong-model' }, 'unknown', undefined],
    [{ ...valid, usage: undefined }, 'unknown', undefined],
    [{ ...valid, usage: { input_tokens: -1, output_tokens: 2 } }, 'unknown', undefined],
    [{ ...valid, usage: { input_tokens: 90, output_tokens: 15, cache_read_input_tokens: null } }, 'unknown', undefined],
    [{ ...valid, usage: { input_tokens: 90, output_tokens: 15, cache_creation_input_tokens: null } }, 'unknown', undefined],
    [{ ...valid, usage: { input_tokens: 90, output_tokens: 15, cache_read_input_tokens: 0, cache_creation_input_tokens: 5 } }, 'complete', 95],
    [{ ...valid, content: [{ type: 'tool_use', name: 'shell' }] }, 'complete', undefined],
    [{ ...valid, content: [{ type: 'text', text: 'not json' }] }, 'complete', undefined],
    [{ ...valid, content: [{ type: 'text', text: JSON.stringify({ kind: 'execute', command: 'python' }) }] }, 'complete', undefined],
    [{ ...valid, stop_reason: 'max_tokens' }, 'complete', undefined],
  ];
  for (const [raw, usageStatus, expectedInput] of samples) {
    let calls = 0;
    const provider = createQuestionProvider(
      options({
        fetch: async () => {
          calls++;
          return Response.json(raw);
        },
      }),
    );
    assert.ok(provider.ok);
    const result = (await provider.value.transport.send(request, control())) as { decision: unknown; usage: { status: string; inputTokens?: number } };
    if (expectedInput === undefined) assert.equal(result.decision, null);
    else assert.equal(result.usage.inputTokens, expectedInput);
    assert.equal(result.usage.status, usageStatus);
    assert.equal(calls, 1);
  }
});

test('redirect, network errors and oversized streamed bodies retain unknown usage', async () => {
  for (const fetchFn of [
    async () => new Response(null, { status: 302, headers: { location: 'https://other.invalid/messages' } }),
    async () => {
      throw new Error('sensitive upstream detail');
    },
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(100));
            controller.enqueue(new Uint8Array(100));
            controller.close();
          },
        }),
        { headers: { 'content-length': '1' } },
      ),
    async () => new Response(new Uint8Array([0xff, 0xfe])),
  ]) {
    let calls = 0;
    const provider = createQuestionProvider(
      options({
        maxResponseBytes: 128,
        fetch: async () => {
          calls++;
          return fetchFn();
        },
      }),
    );
    assert.ok(provider.ok);
    const result = await provider.value.transport.send(request, control());
    assert.equal((result as { usage: { status: string } }).usage.status, 'unknown');
    assert.ok(!JSON.stringify(result).includes('sensitive'));
    assert.equal(calls, 1);
  }
});

test('cancellation, caller expiry and uncooperative fetch or body cannot deliver late decisions', async t => {
  let calls = 0;
  let entered = Promise.withResolvers<undefined>();
  const abort = new AbortController();
  abort.abort();
  const provider = createQuestionProvider(
    options({
      fetch: async () => {
        calls++;
        entered.resolve(undefined);
        return new Promise<Response>(() => undefined);
      },
    }),
  );
  assert.ok(provider.ok);
  await provider.value.transport.send(request, control({ signal: abort.signal }));
  await provider.value.transport.send(request, control({ deadlineEpochMs: Date.now() - 1 }));
  assert.equal(calls, 0);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  try {
    const pending = provider.value.transport.send(request, control({ remainingMs: 10 }));
    await entered.promise;
    t.mock.timers.tick(10);
    const timeout = await pending;
    assert.deepEqual(timeout, { decision: null, usage: { status: 'unknown', reasonCode: 'timeout' } });
    assert.equal(calls, 1);
  } finally {
    t.mock.timers.reset();
    entered = Promise.withResolvers<undefined>();
  }
  const bodyProvider = createQuestionProvider(
    options({
      fetch: async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{'));
            },
          }),
        ),
    }),
  );
  assert.ok(bodyProvider.ok);
  const bodyTimeout = await bodyProvider.value.transport.send(request, control({ remainingMs: 10 }));
  assert.deepEqual(bodyTimeout, { decision: null, usage: { status: 'unknown', reasonCode: 'timeout' } });

  const emptyChunkProvider = createQuestionProvider(
    options({
      fetch: async () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              controller.enqueue(new Uint8Array(0));
            },
          }),
        ),
    }),
  );
  assert.ok(emptyChunkProvider.ok);
  const emptyChunkTimeout = await emptyChunkProvider.value.transport.send(request, control({ remainingMs: 10 }));
  assert.deepEqual(emptyChunkTimeout, { decision: null, usage: { status: 'unknown', reasonCode: 'timeout' } });
});

test('the real question ledger holds uncertain and over-cap usage and blocks any second provider call', async () => {
  for (const outputTokens of [null, 2001]) {
    let calls = 0;
    const provider = createQuestionProvider(
      options({
        fetch: async () => {
          calls++;
          return Response.json({
            type: 'message',
            model: 'controlled-model',
            content: [{ type: 'text', text: JSON.stringify(decision) }],
            stop_reason: 'end_turn',
            usage: { input_tokens: 90, output_tokens: outputTokens },
          });
        },
      }),
    );
    assert.ok(provider.ok);
    const profile = QUESTION_FIXTURE_PROFILES[2]?.profile;
    assert.ok(profile);
    const budget = createQuestionBudgetLedger(profile, { pricing: provider.value.pricing });
    assert.ok(budget.ok);
    const model = createQuestionModelPort({ identity, profile, budget: budget.value, ...provider.value });
    assert.ok(model.ok);
    assert.equal((await model.value.decide({ question: 'Explain recovery.' }, new AbortController().signal)).status, 'stopped');
    assert.ok(budget.value.snapshot().reserved.billableTokens > 0);
    await model.value.decide({ question: 'Try again.' }, new AbortController().signal);
    assert.equal(calls, 1);
  }
});

test('complete-wire overflow or invalid counting refuses the model call before reservation and fetch', async () => {
  for (const tokenBound of [20000, 0, Number.NaN]) {
    let calls = 0;
    const base = options();
    const provider = createQuestionProvider(
      options({
        counter: { ...base.counter, countWireRequest: () => tokenBound },
        fetch: async () => {
          calls++;
          throw new Error('forbidden');
        },
      }),
    );
    assert.ok(provider.ok);
    const profile = QUESTION_FIXTURE_PROFILES[2]?.profile;
    assert.ok(profile);
    const budget = createQuestionBudgetLedger(profile, { pricing: provider.value.pricing });
    assert.ok(budget.ok);
    const model = createQuestionModelPort({ identity, profile, budget: budget.value, ...provider.value });
    assert.ok(model.ok);
    const result = await model.value.decide({ question: 'Explain recovery.' }, new AbortController().signal);
    assert.equal(result.status, 'stopped');
    if (result.status === 'stopped') assert.equal(result.reasonCode, tokenBound === 20000 ? 'context-limit' : 'owner-unavailable');
    assert.equal(budget.value.snapshot().reserved.billableTokens, 0);
    assert.equal(budget.value.snapshot().consumed.billableTokens, 0);
    assert.equal(calls, 0);
  }
});

test('cancelling a dispatched request fences late replies and retains the task reservation', async () => {
  let resolveFetch: ((response: Response) => void) | undefined;
  let launched: (() => void) | undefined;
  const entered = new Promise<void>(resolve => {
    launched = resolve;
  });
  const base = options();
  const provider = createQuestionProvider(
    options({
      fetch: async () => {
        launched?.();
        return new Promise<Response>(resolve => {
          resolveFetch = resolve;
        });
      },
    }),
  );
  assert.ok(provider.ok);
  const profile = QUESTION_FIXTURE_PROFILES[2]?.profile;
  assert.ok(profile);
  const budget = createQuestionBudgetLedger(profile, { pricing: provider.value.pricing });
  assert.ok(budget.ok);
  const model = createQuestionModelPort({ identity, profile, budget: budget.value, ...provider.value });
  assert.ok(model.ok);
  const abort = new AbortController();
  const deciding = model.value.decide({ question: 'Explain recovery.' }, abort.signal);
  await entered;
  abort.abort();
  const result = await deciding;
  assert.equal(result.status, 'stopped');
  if (result.status === 'stopped') assert.equal(result.reasonCode, 'cancelled');
  const held = budget.value.snapshot().reserved.billableTokens;
  assert.ok(held > 0);
  resolveFetch?.(await base.fetch('https://provider.invalid/messages'));
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(budget.value.snapshot().reserved.billableTokens, held);
});

test('pre-fetch caller deadline expiry during second count releases model reservation as non-dispatched', async t => {
  let countCalls = 0;
  let fetchCalls = 0;
  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start });
  try {
    const base = options();
    const provider = createQuestionProvider(
      options({
        counter: {
          ...base.counter,
          countWireRequest: () => {
            countCalls++;
            if (countCalls === 2) t.mock.timers.tick(60);
            return 100;
          },
        },
        fetch: async () => {
          fetchCalls++;
          throw new Error('must not fetch');
        },
      }),
    );
    assert.ok(provider.ok);
    const profile = QUESTION_FIXTURE_PROFILES[2]?.profile;
    assert.ok(profile);
    const budget = createQuestionBudgetLedger(profile, { pricing: provider.value.pricing });
    assert.ok(budget.ok);
    const model = createQuestionModelPort({ identity, profile, budget: budget.value, ...provider.value });
    assert.ok(model.ok);
    const result = await model.value.decide({ question: 'Explain recovery.' }, new AbortController().signal, start + 50);
    assert.equal(fetchCalls, 0);
    assert.equal(result.status, 'stopped');
    if (result.status === 'stopped') assert.equal(result.reasonCode, 'elapsed-deadline');
    assert.equal(result.usage.status, 'missing');
    assert.equal(budget.value.snapshot().reserved.billableTokens, 0);
    assert.equal(budget.value.snapshot().status, 'open');
  } finally {
    t.mock.timers.reset();
  }
});

test('dispatch never extends the earlier of the absolute deadline and the ledger allowance', async t => {
  const fetch = t.mock.fn(options().fetch);
  const provider = createQuestionProvider(options({ fetch }));
  assert.ok(provider.ok);
  const now = t.mock.method(Date, 'now', () => 1050);
  for (const [deadlineEpochMs, remainingMs] of [
    [1050, 500],
    [1500, 50],
  ] as const) {
    now.mock.mockImplementationOnce(() => 1000);
    await provider.value.transport.send(request, control({ deadlineEpochMs, remainingMs }));
    assert.equal(fetch.mock.callCount(), 0);
  }
});

test('pre-fetch invalid-metadata refusal settling at elapsed-deadline reports missing usage and synchronous fetch abort-throw avoids unhandled rejection', async () => {
  let clock = 10;
  let countCalls = 0;
  let fetchCalls = 0;
  const base = options();
  const profile = QUESTION_FIXTURE_PROFILES[2]?.profile;
  assert.ok(profile);
  const provider = createQuestionProvider(
    options({
      counter: {
        ...base.counter,
        countWireRequest: () => {
          countCalls++;
          if (countCalls === 2) {
            clock += profile.runtime.maxElapsedMsTask;
            return 0;
          }
          return 100;
        },
      },
      fetch: async () => {
        fetchCalls++;
        throw new Error('must not fetch');
      },
    }),
  );
  assert.ok(provider.ok);
  const budget = createQuestionBudgetLedger(profile, { pricing: provider.value.pricing, now: () => clock });
  assert.ok(budget.ok);
  const model = createQuestionModelPort({ identity, profile, budget: budget.value, ...provider.value });
  assert.ok(model.ok);
  const decided = await model.value.decide({ question: 'Explain recovery.' }, new AbortController().signal);
  assert.equal(fetchCalls, 0);
  assert.equal(decided.status, 'stopped');
  if (decided.status === 'stopped') assert.equal(decided.reasonCode, 'elapsed-deadline');
  assert.equal(decided.usage.status, 'missing');
  assert.equal(budget.value.snapshot().reserved.billableTokens, 0);
  assert.equal(budget.value.snapshot().status, 'exhausted');

  let unhandled = 0;
  const onUnhandled = () => {
    unhandled++;
  };
  process.on('unhandledRejection', onUnhandled);
  try {
    const abort = new AbortController();
    const throwingProvider = createQuestionProvider(
      options({
        fetch: async () => {
          abort.abort();
          throw new Error('sync abort failure');
        },
      }),
    );
    assert.ok(throwingProvider.ok);
    const cancelled = await throwingProvider.value.transport.send(request, control({ signal: abort.signal }));
    assert.deepEqual(cancelled, { decision: null, usage: { status: 'unknown', reasonCode: 'cancelled' } });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(unhandled, 0);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});
