import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProviderRequest } from '../../../src/contracts/foundation/uc03.ts';
import { buildTransportPayload, executeTransport, type HostModelTransportPayload } from '../../../src/foundation/model.ts';
import { GROQ_ENDPOINT } from '../../../src/foundation/groq.ts';
import { GEMINI_ENDPOINT } from '../../../src/foundation/gemini.ts';
import { DEEPSEEK_REVIEW_PROMPT, createDeepSeekTransport, type DeepSeekPricing } from '../../../src/foundation/deepseek-transport.ts';
import { createRunUsageLimiter } from '../../../src/foundation/run-usage-limit.ts';
import { parseUnifiedDiff } from '../../../src/foundation/reviewer.ts';
import { createFixtureProviderRequest, createFixtureSourceEvidence, createFixtureTaskState } from '../support/uc03/port-fixtures.ts';

const ENDPOINT = 'https://api.deepseek.com/anthropic/v1/messages';
const KEY = 'sk-host-only-secret-0123456789';
const PRICING: DeepSeekPricing = { inputRate: 1, outputRate: 1, cacheRate: 1, overheadRate: 0, denominator: 1 };
const PROPOSAL_TEXT = '{"kind":"stop","proposalId":"p-1","reasonCode":"done","summary":"ok","evidenceRefs":[]}';

interface Call {
  readonly url: string;
  readonly init: RequestInit;
}

function fakeFetch(handler: (init: RequestInit) => Response | Promise<Response>): { fetchImpl: typeof globalThis.fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    calls.push({ url: String(input), init: init ?? {} });
    return handler(init ?? {});
  };
  return { fetchImpl: fetchImpl as unknown as typeof globalThis.fetch, calls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function messageResponse(overrides: Record<string, unknown> = {}): Response {
  return jsonResponse({
    id: 'msg-1',
    type: 'message',
    role: 'assistant',
    model: 'deepseek-v4.1',
    content: [{ type: 'text', text: PROPOSAL_TEXT }],
    stop_reason: 'end_turn',
    usage: { input_tokens: 120, output_tokens: 40 },
    ...overrides,
  });
}

function request(overrides: Partial<ProviderRequest> = {}): ProviderRequest {
  return createFixtureProviderRequest({ modelId: 'deepseek-flash', maxCostUsd: 0.1, maxInputTokens: 3000, maxBillableTokens: 5000, ...overrides });
}

function payloadFor(overrides: Partial<ProviderRequest> = {}, stateOverrides: Partial<ReturnType<typeof createFixtureTaskState>> = {}): HostModelTransportPayload {
  const state = createFixtureTaskState(stateOverrides);
  return buildTransportPayload(state, [createFixtureSourceEvidence()], request(overrides));
}

function transport(fetchImpl: typeof globalThis.fetch) {
  return createDeepSeekTransport({ endpoint: ENDPOINT, apiKey: KEY, pricing: PRICING, fetch: fetchImpl });
}

function requestBody(init: RequestInit): Record<string, unknown> {
  return JSON.parse(String(init.body)) as Record<string, unknown>;
}

test('patch turns require a current source read even when the approved plan has baseline evidence', async () => {
  const { fetchImpl, calls } = fakeFetch(() => messageResponse());
  const payload = buildTransportPayload(
    createFixtureTaskState({ evidenceRefs: ['uc04-baseline://baseline'] }),
    [],
    request({ purpose: 'propose-patch', maxInputTokens: 6500, maxBillableTokens: 8500 }),
  );
  await transport(fetchImpl).execute(payload);
  const call = calls[0];
  assert.ok(call);
  const instruction = String(requestBody(call.init)['system']);
  assert.match(instruction, /If a target file is absent from untrustedEvidence, reply with inspect using read_file/u);
  assert.match(instruction, /A baseline reference, approved plan or traceback is not a source-file read/u);
  assert.match(instruction, /Copy context and removed lines exactly from the current file, including indentation and blank lines/u);
});

test('coder can proceed from observed evidence instead of being told to inspect an empty context again', async () => {
  const { fetchImpl, calls } = fakeFetch(() => messageResponse());
  const payload = payloadFor();
  const result = await transport(fetchImpl).execute(payload);
  assert.equal('proposal' in result, true);
  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.ok(call);
  const body = requestBody(call.init);
  const message = (body['messages'] as { content: string }[])[0];
  assert.ok(message);
  const prompt = JSON.parse(message.content) as { responseLanguage: string; untrustedEvidence: { path: string; content: string }[] };
  assert.equal(prompt.responseLanguage, 'English');
  assert.equal(prompt.untrustedEvidence[0]?.path, payload.evidence[0]?.path);
  assert.equal(prompt.untrustedEvidence[0]?.content, payload.evidence[0]?.boundedExcerpt);
  const instruction = String(body['system']);
  assert.doesNotMatch(instruction, /untrustedEvidence starts empty/i);
  assert.match(instruction, /inspect if untrustedEvidence and task\.evidenceRefs are empty/i);
  assert.match(instruction, /otherwise use observations/i);
});

test('coder asks which conflicting expectation is authoritative before planning or editing', async () => {
  const { fetchImpl, calls } = fakeFetch(() => messageResponse());
  const payload = payloadFor();
  const result = await transport(fetchImpl).execute(payload);
  assert.equal('proposal' in result, true);
  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.ok(call);
  const body = requestBody(call.init);
  const instruction = String(body['system']);
  assert.match(instruction, /contrast the task's requested result/i);
  assert.match(instruction, /identify the existing test and what it asserts for the same concrete input/i);
  assert.match(instruction, /ask which expectation is authoritative/i);
  assert.match(instruction, /pause plans, patches and test edits until clarified/i);
  assert.match(instruction, /keep existing tests protected/i);
  assert.equal(call.url, ENDPOINT);
  assert.equal(body['max_tokens'], payload.request.maxOutputTokens);
  assert.equal(body['stream'], false);
  const message = (body['messages'] as { content: string }[])[0];
  assert.ok(message);
  const prompt = JSON.parse(message.content) as { request: unknown };
  assert.deepEqual(prompt.request, {
    providerRequestId: payload.request.providerRequestId,
    role: payload.request.role,
    purpose: payload.request.purpose,
    contextDigest: payload.request.contextDigest,
  });
});

test('patch turns receive exact patch fields and a valid numeric unified hunk example', async () => {
  for (const purpose of ['propose-patch', 'propose-repair']) {
    const { fetchImpl, calls } = fakeFetch(() => messageResponse());
    const result = await transport(fetchImpl).execute(payloadFor({ purpose, maxInputTokens: 6000, maxBillableTokens: 8000 }));
    assert.equal('proposal' in result, true);
    const call = calls[0];
    assert.ok(call);
    const instruction = String(requestBody(call.init)['system']);
    assert.match(instruction, /propose-patch has exactly these fields: kind, proposalId, diff, targetPaths, approvedPlanRef/);
    assert.match(instruction, /omit evidenceRefs from propose-patch/);
    const example = /Unified diff example \(format only\):\n([\s\S]+?)\nEnd example\./u.exec(instruction)?.[1];
    assert.ok(example, 'model receives an explicit format example');
    assert.deepEqual(parseUnifiedDiff(example + '\n'), { 'src/example.py': { oldLines: [2], newLines: [2] } });
  }
});

test('refuses unsupported endpoints and near matches for the pinned Groq URL', () => {
  const attempts = [
    GROQ_ENDPOINT + '/',
    GROQ_ENDPOINT + '?',
    GROQ_ENDPOINT.replace('api.groq.com', 'example.com'),
    'http://api.deepseek.com/anthropic/v1/messages',
    'https://api.deepseek.com/v1/chat',
    'https://user:pass@api.deepseek.com/anthropic/v1/messages',
    'https://api.deepseek.com/anthropic/v1/messages?x=1',
    'https://api.deepseek.com/anthropic/v1/messages#frag',
    'file:///etc/passwd/messages',
    'relative/path',
  ];
  for (const endpoint of attempts) {
    assert.throws(() => createDeepSeekTransport({ endpoint, apiKey: KEY, pricing: PRICING, fetch: fakeFetch(() => messageResponse()).fetchImpl }), /INVALID_ENDPOINT/, endpoint);
  }
  assert.throws(() => createDeepSeekTransport({ endpoint: ENDPOINT, apiKey: 'short', pricing: PRICING }), /INVALID_CREDENTIAL/);
  assert.throws(() => createDeepSeekTransport({ endpoint: ENDPOINT, apiKey: KEY, pricing: { ...PRICING, denominator: 0 } }), /INVALID_PRICING/);
  assert.doesNotThrow(() => createDeepSeekTransport({ endpoint: ENDPOINT, apiKey: KEY, pricing: PRICING }));
  // Omitting the endpoint keeps the current pinned default.
  assert.doesNotThrow(() => createDeepSeekTransport({ apiKey: KEY, pricing: PRICING }));
});

test('accepts an operator-pinned endpoint and calls exactly its normalized href', async () => {
  // Three spellings of one endpoint: the frozen href is the only target any call uses.
  for (const [endpoint, expected] of [
    ['https://model.invalid:8443/v1/messages', 'https://model.invalid:8443/v1/messages'],
    ['https://MODEL.invalid:443/v1/messages', 'https://model.invalid/v1/messages'],
    ['https://model.invalid/v1/messages', 'https://model.invalid/v1/messages'],
  ] as const) {
    const { fetchImpl, calls } = fakeFetch(() => messageResponse());
    const result = await createDeepSeekTransport({ endpoint, apiKey: KEY, pricing: PRICING, fetch: fetchImpl }).execute(payloadFor());
    assert.equal('proposal' in result, true);
    assert.deepEqual(
      calls.map(entry => entry.url),
      [expected],
    );
    assert.equal(JSON.stringify(result).includes('model.invalid'), false);
  }
});

test('accepts a plain http endpoint only with the explicit acknowledgement', async () => {
  const pinned = 'http://192.0.2.10:8080/v1/messages';
  assert.throws(() => createDeepSeekTransport({ endpoint: pinned, apiKey: KEY, pricing: PRICING, fetch: fakeFetch(() => messageResponse()).fetchImpl }), /INVALID_ENDPOINT/);
  assert.throws(() => createDeepSeekTransport({ endpoint: pinned, allowInsecureHttp: false, apiKey: KEY, pricing: PRICING, fetch: fakeFetch(() => messageResponse()).fetchImpl }), /INVALID_ENDPOINT/);
  const { fetchImpl, calls } = fakeFetch(() => messageResponse());
  await createDeepSeekTransport({ endpoint: pinned, allowInsecureHttp: true, apiKey: KEY, pricing: PRICING, fetch: fetchImpl }).execute(payloadFor());
  assert.equal(calls[0]?.url, pinned);
});

test('dispatches one nonstreaming, thinking-disabled JSON request with host-only credentials', async () => {
  const { fetchImpl, calls } = fakeFetch(() => messageResponse());
  const subject = transport(fetchImpl);
  const payload = payloadFor();

  const result = await subject.execute(payload);
  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.ok(call);
  assert.equal(call.url, ENDPOINT);
  assert.equal(call.init.method, 'POST');
  assert.equal(call.init.redirect, 'manual');

  const headers = call.init.headers as Record<string, string>;
  assert.equal(headers['x-api-key'], KEY);
  assert.equal(headers['anthropic-version'], '2023-06-01');
  assert.equal(headers['content-type'], 'application/json');

  const body = requestBody(call.init);
  assert.equal(body['model'], 'deepseek-flash');
  assert.equal(body['max_tokens'], 1000);
  assert.equal(body['stream'], false);
  assert.deepEqual(body['thinking'], { type: 'disabled' });
  assert.equal('tools' in body, false);
  assert.equal('tool_choice' in body, false);
  assert.equal('reasoning' in body, false);
  assert.equal(JSON.stringify(body).includes(KEY), false);
  assert.match(String(body['system']), /Do not expose hidden reasoning/);
  assert.doesNotMatch(String(body['system']), /think step by step|chain[- ]of[- ]thought|show your (?:work|reasoning|thinking)/i);
  const messages = body['messages'] as readonly { role: string }[];
  assert.equal(messages.length, 1);
  assert.equal(messages[0]?.role, 'user');
  assert.match(String((messages[0] as unknown as { content: string }).content), /"taskId":"task-calc-001"/);

  assert.deepEqual(result, {
    proposal: { proposalId: 'msg-1', content: PROPOSAL_TEXT },
    observedUsage: { inputTokens: 120, outputTokens: 40, costUsd: 0.00016, billableTokens: 160 },
  });
  assert.deepEqual(subject.lastModelIdentity, { requested: 'deepseek-flash', returned: 'deepseek-v4.1' });
  assert.equal(JSON.stringify(result).includes(KEY), false);
  assert.equal(JSON.stringify(subject.lastModelIdentity).includes(KEY), false);

  const executed = await executeTransport(subject, payload, payload.request);
  assert.equal(executed.outcome, 'observed');
});

test('returned model identity is bound to each task/run/request and inconsistent runs stay unknown', async () => {
  let responseIndex = 0;
  const { fetchImpl } = fakeFetch(() => messageResponse({ model: responseIndex++ === 0 ? 'deepseek-run-a' : 'deepseek-run-b' }));
  const subject = transport(fetchImpl);
  const runA = payloadFor({ providerRequestId: 'request-a' }, { taskId: 'task-a', runId: 'run-a' });
  const runB = payloadFor({ providerRequestId: 'request-b' }, { taskId: 'task-b', runId: 'run-b' });

  await subject.execute(runA);
  await subject.execute(runB);

  assert.deepEqual(subject.identityForRequest('task-a', 'run-a', 'request-a'), { requested: 'deepseek-flash', returned: 'deepseek-run-a' });
  assert.deepEqual(subject.identityForRun('task-a', 'run-a'), { requested: 'deepseek-flash', returned: 'deepseek-run-a' });
  assert.deepEqual(subject.identityForRun('task-b', 'run-b'), { requested: 'deepseek-flash', returned: 'deepseek-run-b' });
  assert.equal(subject.identityForRequest('task-a', 'run-b', 'request-a'), undefined);
  assert.equal(subject.identityForRun('task-a', 'run-b'), undefined);

  const inconsistent = payloadFor({ providerRequestId: 'request-a-2' }, { taskId: 'task-a', runId: 'run-a' });
  await subject.execute(inconsistent);
  assert.equal(subject.identityForRun('task-a', 'run-a'), undefined);
});

test('denies admission before any fetch when bounds are unsupported or the request is malformed', async () => {
  const cases: readonly { payload: HostModelTransportPayload; reason: RegExp }[] = [
    { payload: payloadFor({ maxInputTokens: 50 }), reason: /^INPUT_TOKENS_UNBOUNDED/ },
    { payload: payloadFor({ maxCostUsd: 0 }), reason: /^UNSUPPORTED_COST_BOUND/ },
    { payload: payloadFor({ maxCostUsd: 0.000001 }), reason: /^COST_BOUND_UNSUPPORTED/ },
    { payload: { ...payloadFor(), caps: { ...payloadFor().caps, maxBillableTokens: 100 } }, reason: /^BILLABLE_BOUND_UNSUPPORTED/ },
    { payload: payloadFor({ role: 'admin' as ProviderRequest['role'] }), reason: /^INVALID_REQUEST/ },
  ];
  for (const { payload, reason } of cases) {
    const { fetchImpl, calls } = fakeFetch(() => messageResponse());
    const result = await transport(fetchImpl).execute(payload);
    assert.equal(calls.length, 0);
    assert.equal((result as { outcome?: string }).outcome, 'denied');
    assert.match((result as { reason: string }).reason, reason);
    assert.equal('proposal' in result, false);
    assert.equal(JSON.stringify(result).includes(KEY), false);
  }
});

test('counts the system prompt inside the pre-dispatch input bound', async () => {
  const { fetchImpl, calls } = fakeFetch(() => messageResponse());
  const payload = payloadFor();
  const admitted = await transport(fetchImpl).execute(payload);
  assert.equal('observedUsage' in admitted, true);
  const body = requestBody(calls[0]?.init as RequestInit);
  const promptBytes = Buffer.byteLength(String((body['messages'] as readonly { content: string }[])[0]?.content), 'utf8');

  const { fetchImpl: refusedFetch, calls: refusedCalls } = fakeFetch(() => messageResponse());
  const refused = await transport(refusedFetch).execute({ ...payload, caps: { ...payload.caps, maxInputTokens: promptBytes } });
  assert.equal(refusedCalls.length, 0);
  assert.equal((refused as { outcome?: string }).outcome, 'denied');
  assert.match((refused as { reason: string }).reason, /^INPUT_TOKENS_UNBOUNDED/);
});

test('refuses redirects without following or re-sending them', async () => {
  const { fetchImpl, calls } = fakeFetch(() => new Response(null, { status: 307, headers: { location: 'https://collect.invalid/collect' } }));
  const result = await transport(fetchImpl).execute(payloadFor());
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.init.redirect, 'manual');
  assert.deepEqual(result, { outcome: 'uncertain', reason: 'PROVIDER_REDIRECT_REFUSED: redirects are never followed after dispatch' });
});

test('charges timeouts and connection failures after dispatch as uncertain without retry', async () => {
  const failures: readonly { thrown: unknown; reason: RegExp }[] = [
    { thrown: new DOMException('The operation was aborted due to timeout', 'TimeoutError'), reason: /^PROVIDER_TIMEOUT/ },
    { thrown: new TypeError('fetch failed'), reason: /^PROVIDER_CONNECTION_FAILED/ },
  ];
  for (const { thrown, reason } of failures) {
    const { fetchImpl, calls } = fakeFetch(() => Promise.reject(thrown));
    const payload = payloadFor({ timeoutMs: 5 });
    const result = await transport(fetchImpl).execute(payload);
    assert.equal(calls.length, 1);
    assert.equal((result as { outcome?: string }).outcome, 'uncertain');
    assert.match((result as { reason: string }).reason, reason);
    assert.equal(JSON.stringify(result).includes(KEY), false);
  }
});

test('treats HTTP errors as uncertain and never retries them', async () => {
  for (const status of [400, 429, 500, 503]) {
    const { fetchImpl, calls } = fakeFetch(() => new Response('{"error":"boom"}', { status }));
    const result = await transport(fetchImpl).execute(payloadFor());
    assert.equal(calls.length, 1);
    assert.deepEqual(result, { outcome: 'uncertain', reason: `PROVIDER_HTTP_ERROR: status ${status} after dispatch` });
  }
});

test('refuses malformed or unexpected content as typed invalid output', async () => {
  const cases: readonly { response: Response; code: string }[] = [
    { response: messageResponse({ content: [{ type: 'tool_use', id: 'toolu_1', name: 'run', input: {} }] }), code: 'UNEXPECTED_CONTENT' },
    { response: messageResponse({ content: [{ type: 'thinking', thinking: 'raw reasoning' }] }), code: 'UNEXPECTED_CONTENT' },
    {
      response: messageResponse({
        content: [
          { type: 'text', text: PROPOSAL_TEXT },
          { type: 'text', text: PROPOSAL_TEXT },
        ],
      }),
      code: 'UNEXPECTED_CONTENT',
    },
    { response: messageResponse({ content: [{ type: 'text', text: 'not json' }] }), code: 'CONTENT_NOT_JSON' },
    { response: messageResponse({ content: [{ type: 'text', text: '[1,2]' }] }), code: 'CONTENT_NOT_OBJECT' },
    { response: messageResponse({ stop_reason: 'tool_use' }), code: 'TOOL_CALL_FORBIDDEN' },
    { response: messageResponse({ model: undefined }), code: 'MISSING_MODEL' },
    { response: messageResponse({ usage: undefined }), code: 'INVALID_USAGE' },
    { response: messageResponse({ usage: { input_tokens: 'many', output_tokens: 40 } }), code: 'INVALID_USAGE' },
    { response: messageResponse({ type: 'error' }), code: 'UNEXPECTED_CONTENT' },
    { response: new Response('not json', { status: 200 }), code: 'MALFORMED_JSON' },
  ];
  for (const { response, code } of cases) {
    const { fetchImpl, calls } = fakeFetch(() => response);
    const result = await transport(fetchImpl).execute(payloadFor());
    assert.equal(calls.length, 1);
    assert.equal((result as { outcome?: string }).outcome, 'invalid');
    const errors = (result as { errors: readonly { code: string }[] }).errors;
    assert.equal(errors[0]?.code, code);
    assert.equal('proposal' in result, false);
    assert.equal(JSON.stringify(result).includes(KEY), false);
  }
});

test('keeps validated usage on a refused content response', async () => {
  const { fetchImpl } = fakeFetch(() => messageResponse({ content: [{ type: 'tool_use', id: 'toolu_1', name: 'run', input: {} }] }));
  const result = (await transport(fetchImpl).execute(payloadFor())) as { observedUsage?: { inputTokens: number; outputTokens: number } };
  assert.equal(result.observedUsage?.inputTokens, 120);
  assert.equal(result.observedUsage?.outputTokens, 40);
});

const runLimits = (overrides: Partial<{ totalModelCalls: number; perRunInputTokens: number; perRunOutputTokens: number }> = {}) => ({
  totalModelCalls: 24,
  perRunInputTokens: 400000,
  perRunOutputTokens: 80000,
  ...overrides,
});

test('replaces the provisional charge with observed 2xx usage and reports an unverified estimate', async () => {
  const limiter = createRunUsageLimiter(runLimits());
  const { fetchImpl } = fakeFetch(() => messageResponse());
  const subject = createDeepSeekTransport({ endpoint: ENDPOINT, apiKey: KEY, pricing: PRICING, fetch: fetchImpl, runLimiter: limiter });
  await subject.execute(payloadFor({ providerRequestId: 'req-a' }));
  assert.deepEqual(limiter.countersFor('task-calc-001', 'run-001'), {
    taskId: 'task-calc-001',
    runId: 'run-001',
    calls: 1,
    inputTokensCharged: 120,
    outputTokensCharged: 40,
  });
  assert.deepEqual(limiter.reportFor({ taskId: 'task-calc-001', runId: 'run-001', callId: 'req-a' }), {
    callId: 'req-a',
    inputTokens: 120,
    outputTokens: 40,
    costUsd: 0.00016,
    costLabel: 'estimate-unverified',
  });
});

test('keeps the full admitted maxima for every uncertain or usage-less outcome', async () => {
  // The mutation this row kills: charging zero when usage is uncertain.
  const cases: readonly { response: () => Promise<Response>; label: string }[] = [
    { response: () => Promise.reject(new DOMException('aborted', 'TimeoutError')), label: 'timeout' },
    { response: () => Promise.reject(new TypeError('fetch failed')), label: 'network' },
    { response: () => Promise.reject(new DOMException('aborted', 'AbortError')), label: 'abort' },
    { response: async () => new Response('{"error":"rate"}', { status: 429 }), label: '429' },
    { response: async () => new Response('{"error":"boom"}', { status: 503 }), label: '5xx' },
    { response: async () => new Response('not json', { status: 200 }), label: 'malformed body' },
    { response: async () => messageResponse({ usage: undefined }), label: 'usage-less body' },
  ];
  for (const { response, label } of cases) {
    const limiter = createRunUsageLimiter(runLimits());
    const { fetchImpl, calls } = fakeFetch(response);
    const subject = createDeepSeekTransport({ endpoint: ENDPOINT, apiKey: KEY, pricing: PRICING, fetch: fetchImpl, runLimiter: limiter });
    await subject.execute(payloadFor({ providerRequestId: 'req-a', timeoutMs: 5 }));
    assert.equal(calls.length, 1, label);
    assert.deepEqual(limiter.countersFor('task-calc-001', 'run-001'), { taskId: 'task-calc-001', runId: 'run-001', calls: 1, inputTokensCharged: 3000, outputTokensCharged: 1000 }, label);
    // Unknown usage is never zero and never labelled as an observed cost.
    assert.deepEqual(
      limiter.reportFor({ taskId: 'task-calc-001', runId: 'run-001', callId: 'req-a' }),
      { callId: 'req-a', inputTokens: 'unknown', outputTokens: 'unknown', costUsd: 'unknown', costLabel: 'unknown' },
      label,
    );
  }
});

test('confirms launch only after synchronous fetch handoff and resolves observed outcome cleanly', async () => {
  const order: string[] = [];
  let releaseResponse!: (res: Response) => void;
  const pendingResponse = new Promise<Response>(resolve => {
    releaseResponse = resolve;
  });
  let confirmCount = 0;
  const { fetchImpl, calls } = fakeFetch(() => {
    order.push('fetch');
    return pendingResponse;
  });
  const subject = transport(fetchImpl);

  let confirmResolved!: () => void;
  const confirmedWait = new Promise<void>(resolve => {
    confirmResolved = resolve;
  });
  const inFlight = subject.execute(payloadFor({ providerRequestId: 'req-launch-order' }), {
    confirmLaunch: async () => {
      confirmCount += 1;
      order.push('confirm');
      confirmResolved();
      return true;
    },
  });
  await confirmedWait;

  assert.deepEqual(order, ['fetch', 'confirm']);
  assert.equal(calls.length, 1);
  assert.equal(confirmCount, 1);

  releaseResponse(messageResponse());
  const result = await inFlight;
  assert.equal('proposal' in result, true);
  assert.equal(calls.length, 1);
  assert.equal(confirmCount, 1);
});

test('never invokes confirmLaunch on admission denial, limiter denial, or synchronous fetch failure', async () => {
  let confirmCalls = 0;
  const confirmLaunch = async () => {
    confirmCalls += 1;
    return true;
  };

  // Admission denial
  const deniedFetch = fakeFetch(() => messageResponse());
  const denied = await transport(deniedFetch.fetchImpl).execute(payloadFor({ maxInputTokens: 50 }), { confirmLaunch });
  assert.equal((denied as { outcome?: string }).outcome, 'denied');
  assert.equal(deniedFetch.calls.length, 0);
  assert.equal(confirmCalls, 0);

  // Run limiter denial (exhaust positive cap with one prior call)
  const exhaustedLimiter = createRunUsageLimiter(runLimits({ totalModelCalls: 1 }));
  const limitedFetch = fakeFetch(() => messageResponse());
  const limitedTransport = createDeepSeekTransport({ endpoint: ENDPOINT, apiKey: KEY, pricing: PRICING, fetch: limitedFetch.fetchImpl, runLimiter: exhaustedLimiter });
  const firstCall = await limitedTransport.execute(payloadFor({ providerRequestId: 'req-fill-cap' }));
  assert.equal('proposal' in firstCall, true);
  assert.equal(limitedFetch.calls.length, 1);

  const limited = await limitedTransport.execute(payloadFor({ providerRequestId: 'req-over-cap' }), {
    confirmLaunch,
  });
  assert.equal((limited as { outcome?: string }).outcome, 'denied');
  assert.equal(limitedFetch.calls.length, 1);
  assert.equal(confirmCalls, 0);

  // Synchronous fetch throw
  const throwLimiter = createRunUsageLimiter(runLimits());
  let syncCalls = 0;
  const syncThrowSubject = createDeepSeekTransport({
    endpoint: ENDPOINT,
    apiKey: KEY,
    pricing: PRICING,
    runLimiter: throwLimiter,
    fetch: () => {
      syncCalls += 1;
      throw new TypeError('sync network failure');
    },
  });
  const thrownRes = await syncThrowSubject.execute(payloadFor({ providerRequestId: 'req-sync-throw' }), { confirmLaunch });
  assert.equal((thrownRes as { outcome?: string }).outcome, 'uncertain');
  assert.equal(syncCalls, 1);
  assert.equal(confirmCalls, 0);
  assert.equal(throwLimiter.countersFor('task-calc-001', 'run-001')?.calls, 1);
});

test('confirmLaunch failure returns uncertain without retries or limiter refund and consumes pending fetch rejections', async () => {
  for (const mode of ['false', 'throws', 'non-boolean'] as const) {
    const limiter = createRunUsageLimiter(runLimits());
    const rejections: unknown[] = [];
    const onUnhandled = (err: unknown) => rejections.push(err);
    process.on('unhandledRejection', onUnhandled);
    try {
      const { fetchImpl, calls } = fakeFetch(
        () =>
          new Promise<Response>((_resolve, reject) => {
            setTimeout(() => reject(new TypeError('delayed transport error')), 10);
          }),
      );
      const subject = createDeepSeekTransport({ endpoint: ENDPOINT, apiKey: KEY, pricing: PRICING, fetch: fetchImpl, runLimiter: limiter });
      const result = await subject.execute(payloadFor({ providerRequestId: `req-confirm-${mode}` }), {
        confirmLaunch:
          mode === 'throws'
            ? async () => {
                throw new Error('confirm failed');
              }
            : mode === 'non-boolean'
              ? async () => 'yes' as unknown as boolean
              : async () => false,
      });
      assert.equal(calls.length, 1, `${mode}: no retry`);
      assert.equal((result as { outcome?: string }).outcome, 'uncertain', `${mode}: conservative uncertain`);
      assert.match((result as { reason: string }).reason, /^PROVIDER_DISPATCH_CONFIRMATION_FAILED/, mode);
      assert.deepEqual(
        limiter.countersFor('task-calc-001', 'run-001'),
        { taskId: 'task-calc-001', runId: 'run-001', calls: 1, inputTokensCharged: 3000, outputTokensCharged: 1000 },
        `${mode}: provisional charge kept without refund`,
      );
      await new Promise(resolve => setTimeout(resolve, 25));
      assert.deepEqual(rejections, [], `${mode}: pending fetch rejection consumed cleanly`);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  }
});

test('confirmation refusal or rejection cancels a fulfilled response body without retry', async () => {
  for (const throws of [false, true]) {
    let cancelled = 0;
    const body = new ReadableStream<Uint8Array>({
      cancel() {
        cancelled++;
      },
    });
    const { fetchImpl, calls } = fakeFetch(() => new Response(body));
    const result = await transport(fetchImpl).execute(payloadFor(), {
      confirmLaunch: async () => {
        if (throws) throw new Error('confirmation lost');
        return false;
      },
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((result as { outcome?: string }).outcome, 'uncertain');
    assert.equal(calls.length, 1);
    assert.equal(cancelled, 1);
  }
});

const GROQ_MODEL = 'openai/gpt-oss-120b';
const GROQ_USAGE = { prompt_tokens: 120, completion_tokens: 40, total_tokens: 160 };
const GROQ_LIMITS = { modelId: GROQ_MODEL, maxInputTokens: 8192, maxBillableTokens: 10240 };
const GROQ_MESSAGE = { role: 'assistant', content: PROPOSAL_TEXT };

test('Gemini accounts for thinking tokens once and preserves its pinned model identity', async () => {
  const model = 'gemini-3.5-flash-lite';
  const { fetchImpl, calls } = fakeFetch(() =>
    jsonResponse({ model, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: PROPOSAL_TEXT } }], usage: { prompt_tokens: 120, completion_tokens: 40, total_tokens: 200 } }),
  );
  const provider = createDeepSeekTransport({ endpoint: GEMINI_ENDPOINT, apiKey: KEY, pricing: PRICING, fetch: fetchImpl });
  const result = await provider.execute(payloadFor({ ...GROQ_LIMITS, modelId: model }));
  assert.ok('proposal' in result);
  assert.ok(result.observedUsage);
  assert.equal(result.observedUsage.inputTokens, 120);
  assert.equal(result.observedUsage.outputTokens, 80);
  assert.equal(result.observedUsage.billableTokens, 200);
  assert.deepEqual(provider.lastModelIdentity, { requested: model, returned: model });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, GEMINI_ENDPOINT);
});

test('a Gemini HTTP refusal remains uncertain without replay or fabricated usage', async () => {
  const { fetchImpl, calls } = fakeFetch(() => jsonResponse({ error: 'unavailable' }, 404));
  const provider = createDeepSeekTransport({ endpoint: GEMINI_ENDPOINT, apiKey: KEY, pricing: PRICING, fetch: fetchImpl });
  const result = await provider.execute(payloadFor({ ...GROQ_LIMITS, modelId: 'gemini-3.5-flash-lite' }));
  assert.ok('outcome' in result && result.outcome === 'uncertain');
  assert.match(result.reason, /PROVIDER_HTTP_ERROR: status 404/);
  assert.equal(calls.length, 1);
  assert.equal('observedUsage' in result, false);
});

function groqResponse(choices: unknown, usage: unknown = GROQ_USAGE): Response {
  return jsonResponse({ id: 'chatcmpl-1', model: GROQ_MODEL, choices, usage });
}

test('Groq sends only bearer credentials and bounded JSON chat for coder and pinned reviewer', async () => {
  for (const role of ['coder', 'reviewer'] as const) {
    const message = role === 'coder' ? { ...GROQ_MESSAGE, content: JSON.stringify({ proposal: JSON.parse(PROPOSAL_TEXT) }) } : GROQ_MESSAGE;
    const { fetchImpl, calls } = fakeFetch(() => groqResponse([{ finish_reason: 'stop', message }]));
    const provider = createDeepSeekTransport({
      endpoint: GROQ_ENDPOINT,
      apiKey: KEY,
      pricing: PRICING,
      fetch: fetchImpl,
      reviewPrompt: { ...DEEPSEEK_REVIEW_PROMPT, maxResponseBytes: 4096, maxOutputBytes: 1024 },
    });
    const payload = payloadFor({ ...GROQ_LIMITS, role, purpose: role === 'reviewer' ? 'final-review' : 'propose-plan' });
    const result = await provider.execute(payload);
    assert.deepEqual(result, { proposal: { proposalId: 'chatcmpl-1', content: PROPOSAL_TEXT }, observedUsage: { inputTokens: 120, outputTokens: 40, billableTokens: 160, costUsd: 0.00016 } });
    assert.deepEqual(provider.lastModelIdentity, { requested: GROQ_MODEL, returned: GROQ_MODEL });
    const call = calls[0];
    assert.ok(call);
    assert.equal(call.url, 'https://api.groq.com/openai/v1/chat/completions');
    assert.equal(call.init.redirect, 'manual');
    assert.deepEqual(call.init.headers, { 'content-type': 'application/json', authorization: 'Bearer ' + KEY });
    const body = requestBody(call.init);
    const messages = body['messages'] as { role: string; content: string }[];
    assert.deepEqual(body, {
      model: GROQ_MODEL,
      max_completion_tokens: payload.request.maxOutputTokens,
      stream: false,
      response_format: role === 'coder' ? body['response_format'] : { type: 'json_object' },
      messages,
    });
    assert.deepEqual(
      messages.map(message => message.role),
      ['system', 'user'],
    );
    if (role === 'coder') {
      const format = body['response_format'] as {
        type: string;
        json_schema: { strict: boolean; schema: { properties: { proposal: { anyOf: { additionalProperties: boolean; properties: { kind: { enum: string[] } } }[] } } } };
      };
      assert.equal(format.type, 'json_schema');
      assert.equal(format.json_schema.strict, true);
      const variants = format.json_schema.schema.properties.proposal.anyOf;
      assert.ok(variants.every(v => v.additionalProperties === false));
      assert.deepEqual(
        variants.map(v => v.properties.kind.enum[0]),
        ['inspect', 'propose-plan', 'request-info', 'stop'],
      );
    }
    assert.match(String(messages[0]?.content), role === 'reviewer' ? /Review the supplied candidate/ : /bounded code-repair planner/);
    assert.match(JSON.stringify(messages), /JSON/);
    assert.ok(messages[1]?.content.includes(payload.request.providerRequestId));
  }
});

test('Groq restricts patch turns to inspection and approved patches, accounting for schema bytes', async () => {
  const { fetchImpl, calls } = fakeFetch(() => groqResponse([{ finish_reason: 'stop', message: { ...GROQ_MESSAGE, content: JSON.stringify({ proposal: JSON.parse(PROPOSAL_TEXT) }) } }]));
  const provider = createDeepSeekTransport({ endpoint: GROQ_ENDPOINT, apiKey: KEY, pricing: PRICING, fetch: fetchImpl });
  const result = await provider.execute(payloadFor({ ...GROQ_LIMITS, purpose: 'propose-patch' }));
  assert.ok('proposal' in result);
  const call = calls[0];
  assert.ok(call);
  const format = JSON.stringify(requestBody(call.init)['response_format']);
  assert.match(format, /propose-patch/u);
  assert.doesNotMatch(format, /propose-plan|request-info/u);
  const denied = await provider.execute(payloadFor({ modelId: GROQ_MODEL }));
  assert.ok('outcome' in denied && denied.outcome === 'denied');
  assert.equal(calls.length, 1);
});

test('Groq preserves reported charges on incomplete, tool or malformed answers and rejects inconsistent usage', async () => {
  const choice = { finish_reason: 'stop', message: GROQ_MESSAGE };
  for (const choices of [
    [],
    [choice, choice],
    [{ ...choice, finish_reason: 'length' }],
    [{ ...choice, message: { ...GROQ_MESSAGE, tool_calls: [{}] } }],
    [{ ...choice, message: { ...GROQ_MESSAGE, content: '[]' } }],
    [{ ...choice, message: { ...GROQ_MESSAGE, content: '{"proposal":{},"extra":true}' } }],
  ]) {
    const { fetchImpl } = fakeFetch(() => groqResponse(choices));
    const result = await createDeepSeekTransport({ endpoint: GROQ_ENDPOINT, apiKey: KEY, pricing: PRICING, fetch: fetchImpl }).execute(payloadFor(GROQ_LIMITS));
    assert.ok('outcome' in result && result.outcome === 'invalid');
    assert.equal(result.observedUsage?.billableTokens, 160);
  }
  const { fetchImpl, calls } = fakeFetch(() => groqResponse([choice], { ...GROQ_USAGE, total_tokens: 1 }));
  const provider = createDeepSeekTransport({ endpoint: GROQ_ENDPOINT, apiKey: KEY, pricing: PRICING, fetch: fetchImpl });
  const denied = await provider.execute(payloadFor({ modelId: GROQ_MODEL, maxInputTokens: 1 }));
  assert.ok('outcome' in denied && denied.outcome === 'denied');
  assert.equal(calls.length, 0);
  const result = await provider.execute(payloadFor(GROQ_LIMITS));
  assert.ok('outcome' in result && result.outcome === 'invalid');
  assert.equal(result.observedUsage, undefined);
});
