import assert from 'node:assert/strict';
import test from 'node:test';
import { buildGeminiWireRequest, createGeminiQuestionProvider, DEFAULT_GEMINI_MODEL_ID, GEMINI_PROVIDER_ID } from '../../../src/runtime/question-provider-gemini.ts';
import { selectQuestionProductProfile } from '../../../src/questions/config.ts';
import { createQuestionBudgetLedger } from '../../../src/questions/budget.ts';
import { createQuestionModelPort } from '../../../src/questions/model.ts';
import { createQuestionProvider } from '../../../src/runtime/question-provider.ts';
import { validStructuredDecisions } from '../support/questions/structured-decisions.ts';
import { getGeminiQuestionDecisionSchema } from '../../../src/runtime/question-provider-gemini-schema.ts';

const selected = selectQuestionProductProfile('large');
assert.ok(selected.ok);
const profile = selected.value.profile;
const digest = 'sha256:' + '6'.repeat(64);
const identity = {
  sessionId: 'notifications',
  taskId: 'trace',
  runId: 'run',
  questionId: 'question',
  binding: { repositoryId: 'notifications', workspaceId: 'workspace', revisionDigest: digest, policyDigest: digest },
  configDigest: digest,
};

test('Gemini wire constrains the direct decision union rather than JSON syntax alone', () => {
  const wire = buildGeminiWireRequest(
    JSON.stringify({ schemaVersion: 'repository-question/1', providerId: GEMINI_PROVIDER_ID, modelId: DEFAULT_GEMINI_MODEL_ID, maxOutputTokens: 200 }),
    DEFAULT_GEMINI_MODEL_ID,
  );
  const config: Readonly<Record<string, unknown>> = wire.generationConfig;
  const schema = config['responseJsonSchema'];
  assert.ok(schema && typeof schema === 'object', 'native JSON Schema is required in addition to JSON MIME');
  const union = schema as { type: string; anyOf: { required: string[]; properties: { kind: { enum: string[] } }; additionalProperties: boolean }[] };
  assert.equal(union.type, 'object');
  assert.deepEqual(union.anyOf.map(branch => branch.properties.kind.enum[0]).sort(), ['answer', 'clarify', 'insufficient', 'list', 'read', 'search']);
  for (const branch of union.anyOf) {
    assert.ok(branch.required.includes('kind'));
    assert.equal(branch.additionalProperties, false);
  }
  assert.ok(union.anyOf.find(branch => branch.properties.kind.enum[0] === 'answer')?.required.includes('limitations'));
  assert.equal(config['responseSchema'], undefined, 'use exactly one native schema dialect');
});

test('Gemini authoritative counting includes the exact generation configuration sent for generation', async () => {
  let counted: Record<string, unknown> | undefined;
  let generated: Record<string, unknown> | undefined;
  const provider = createGeminiQuestionProvider({
    mode: 'controlled',
    apiKey: 'controlled-schema-key',
    maxResponseBytes: 65_536,
    fetch: async (url, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      if (String(url).endsWith(':countTokens')) {
        counted = body['generateContentRequest'] as Record<string, unknown>;
        return Response.json({ totalTokens: 120 });
      }
      generated = body;
      return Response.json({
        modelVersion: DEFAULT_GEMINI_MODEL_ID,
        usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 20, totalTokenCount: 140 },
        candidates: [
          {
            finishReason: 'STOP',
            content: {
              parts: [
                { text: JSON.stringify({ kind: 'clarify', question: 'Which delivery channel?', explanation: 'The requested channel is unspecified.', unresolvedReferents: ['delivery channel'] }) },
              ],
            },
          },
        ],
      });
    },
  });
  assert.ok(provider.ok);
  const budget = createQuestionBudgetLedger(profile, { pricing: provider.value.pricing });
  assert.ok(budget.ok);
  const model = createQuestionModelPort({
    identity,
    profile,
    budget: budget.value,
    providerId: GEMINI_PROVIDER_ID,
    modelId: DEFAULT_GEMINI_MODEL_ID,
    counter: provider.value.counter,
    transport: provider.value.transport,
  });
  assert.ok(model.ok);
  const result = await model.value.decide({ question: 'Trace delivery handling.' }, new AbortController().signal);
  assert.equal(result.status, 'ok');
  assert.ok(counted && generated);
  assert.deepEqual(counted, { model: `models/${DEFAULT_GEMINI_MODEL_ID}`, ...generated }, 'schema and every generation field must reach authoritative counting');
  assert.equal(budget.value.snapshot().consumed.modelCalls, 1);
  assert.equal(budget.value.snapshot().consumed.billableTokens, 140);
});

function controlledProvider(protocol: 'gemini' | 'anthropic', decision: unknown, options: { count?: number; actualInput?: number; httpError?: boolean } = {}) {
  let counts = 0,
    generations = 0;
  let counted: Record<string, unknown> | undefined, generated: Record<string, unknown> | undefined;
  const providerId = protocol === 'gemini' ? GEMINI_PROVIDER_ID : 'controlled-anthropic';
  const modelId = protocol === 'gemini' ? DEFAULT_GEMINI_MODEL_ID : 'notification-model';
  const fetch: typeof globalThis.fetch = async (url, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    if (String(url).endsWith(':countTokens')) {
      counts++;
      counted = body['generateContentRequest'] as Record<string, unknown>;
      return Response.json({ totalTokens: options.count ?? 120 });
    }
    generations++;
    generated = body;
    if (options.httpError) return Response.json({ error: { status: 'INVALID_ARGUMENT', message: 'Rejected schema.' } }, { status: 400 });
    const input = options.actualInput ?? 120;
    return protocol === 'gemini'
      ? Response.json({
          modelVersion: modelId,
          usageMetadata: { promptTokenCount: input, candidatesTokenCount: 20, totalTokenCount: input + 20 },
          candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(decision) }] } }],
        })
      : Response.json({
          type: 'message',
          model: modelId,
          role: 'assistant',
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: JSON.stringify(decision) }],
          usage: { input_tokens: input, output_tokens: 20 },
        });
  };
  const provider =
    protocol === 'gemini'
      ? createGeminiQuestionProvider({ mode: 'controlled', apiKey: 'controlled-grammar-key', maxResponseBytes: 65_536, fetch })
      : createQuestionProvider({
          mode: 'controlled',
          endpoint: 'https://example.invalid/messages',
          apiKey: 'controlled-grammar-key',
          providerId,
          modelId,
          maxResponseBytes: 65_536,
          fetch,
          pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
          counter: { kind: 'controlled', providerId, modelId, countWireRequest: () => 120 },
        });
  assert.ok(provider.ok);
  const budget = createQuestionBudgetLedger(profile, { pricing: provider.value.pricing });
  assert.ok(budget.ok);
  const model = createQuestionModelPort({ identity, profile, budget: budget.value, providerId, modelId, counter: provider.value.counter, transport: provider.value.transport, allowAbsence: true });
  assert.ok(model.ok);
  return { provider: provider.value, model: model.value, budget: budget.value, calls: () => ({ counts, generations }), wire: () => ({ counted, generated }) };
}

for (const protocol of ['gemini', 'anthropic'] as const) {
  for (const [index, decision] of validStructuredDecisions.entries()) {
    test(`${protocol}: complete decision variant ${index}/${decision.kind} survives wire/parser/strict validation`, async () => {
      const f = controlledProvider(protocol, decision);
      const result = await f.model.decide({ question: 'Trace notification handling.' }, new AbortController().signal);
      assert.equal(result.status, 'ok');
      if (result.status === 'ok') assert.deepEqual(result.decision, decision, 'no conversion, filling or envelope unwrapping');
      assert.deepEqual(f.calls(), { counts: protocol === 'gemini' ? 1 : 0, generations: 1 });
      assert.equal(f.budget.snapshot().reserved.modelCalls, 0);
      assert.equal(f.budget.snapshot().consumed.billableTokens, 140);
      const wire = f.wire();
      if (protocol === 'gemini') {
        assert.ok(wire.counted && wire.generated);
        assert.deepEqual(wire.counted, { model: `models/${DEFAULT_GEMINI_MODEL_ID}`, ...wire.generated });
        const generation = wire.generated['generationConfig'] as Record<string, unknown>;
        assert.deepEqual(generation['responseJsonSchema'], getGeminiQuestionDecisionSchema(true));
      } else {
        assert.equal(wire.generated?.['generationConfig'], undefined, 'Anthropic REST must not receive Gemini options');
        const messages = wire.generated?.['messages'] as { content: string }[];
        const context = JSON.parse(messages[0]?.content ?? '{}') as { system: string };
        assert.match(context.system, /root kind/);
        assert.match(context.system, /limitations/);
      }
    });
  }

  for (const [index, decision] of [
    { decision: validStructuredDecisions[7] },
    { kind: 'answer', claims: validStructuredDecisions[7].claims },
    { kind: 'answer', claims: validStructuredDecisions[7].claims, limitations: null },
    { kind: 'answer', claims: validStructuredDecisions[7].claims, limitations: [], extra: 'forbidden' },
    { kind: 'clarify', question: 'Which channel?', explanation: 'Missing channel.', unresolvedReferents: [] },
    { kind: 'read', path: 'src/notifications.py', startLine: 19, endLine: 17 },
    { kind: 'answer', claims: Array.from({ length: 21 }, () => validStructuredDecisions[7].claims[0]), limitations: [] },
    { kind: 'answer', claims: [{ ...validStructuredDecisions[7].claims[0], evidence: Array.from({ length: 21 }, () => validStructuredDecisions[7].claims[0].evidence[0]) }], limitations: [] },
    { kind: 'answer', claims: validStructuredDecisions[7].claims, limitations: Array.from({ length: 11 }, () => 'The downstream source remains uninspected.') },
    { kind: 'clarify', question: 'Which channels?', explanation: 'The requested channels are unspecified.', unresolvedReferents: Array.from({ length: 9 }, (_, index) => 'channel-' + index) },
  ].entries()) {
    test(`${protocol}: malformed structural/value variant ${index} fails once with settled known usage`, async () => {
      const f = controlledProvider(protocol, decision);
      const result = await f.model.decide({ question: 'Trace notification handling.' }, new AbortController().signal);
      assert.ok(result.status === 'stopped');
      assert.equal(result.reasonCode, 'invalid-decision');
      assert.deepEqual(result.usage, { status: 'complete', inputTokens: 120, outputTokens: 20 });
      assert.deepEqual(f.calls(), { counts: protocol === 'gemini' ? 1 : 0, generations: 1 }, 'no automatic corrective retry');
      assert.equal(f.budget.snapshot().consumed.billableTokens, 140);
      assert.equal(f.budget.snapshot().reserved.modelCalls, 0);
    });
  }
}

test('Gemini rejects native schema errors without retry or JSON-only fallback and retains unknown generation accounting', async () => {
  const f = controlledProvider('gemini', validStructuredDecisions[9], { httpError: true });
  const first = await f.model.decide({ question: 'Trace notification handling.' }, new AbortController().signal);
  assert.ok(first.status === 'stopped');
  assert.equal(first.reasonCode, 'accounting-unknown');
  assert.deepEqual(f.calls(), { counts: 1, generations: 1 });
  await f.model.decide({ question: 'Continue.' }, new AbortController().signal);
  assert.deepEqual(f.calls(), { counts: 1, generations: 1 });
  assert.equal(f.budget.snapshot().reserved.modelCalls, 1);
});

test('Gemini exact-count overflow prevents generation and underreported actual usage cannot silently bypass reservation', async () => {
  const overflow = controlledProvider('gemini', validStructuredDecisions[9], { count: profile.runtime.maxInputTokensPerCall + 1 });
  const refused = await overflow.model.decide({ question: 'Trace notification handling.' }, new AbortController().signal);
  assert.ok(refused.status === 'stopped');
  assert.equal(refused.reasonCode, 'context-limit');
  assert.deepEqual(overflow.calls(), { counts: 1, generations: 0 });
  const underestimated = controlledProvider('gemini', validStructuredDecisions[9], { actualInput: profile.runtime.maxOutputTokensPerCall + 1000 });
  const stopped = await underestimated.model.decide({ question: 'Trace notification handling.' }, new AbortController().signal);
  assert.ok(stopped.status === 'stopped');
  assert.equal(underestimated.budget.snapshot().status, 'blocked');
  await underestimated.model.decide({ question: 'Continue.' }, new AbortController().signal);
  assert.deepEqual(underestimated.calls(), { counts: 1, generations: 1 });
});

test('Gemini configuration invalidates the historical JSON-only protocol while remaining independent of credentials', () => {
  const create = (apiKey: string) =>
    createGeminiQuestionProvider({
      mode: 'controlled',
      apiKey,
      modelId: DEFAULT_GEMINI_MODEL_ID,
      maxResponseBytes: 65_536,
      fetch: async () => {
        throw new Error('No provider IO expected');
      },
    });
  const first = create('controlled-first-key');
  const second = create('controlled-second-key');
  assert.ok(first.ok && second.ok);
  // Same controlled options at 5a70ea36, captured from the isolated historical provider without any provider IO.
  assert.notEqual(first.value.configurationDigest, 'sha256:8bab841a6108dff58804d291ca48148838fee062deef2adae1e22dd688808579');
  assert.equal(first.value.configurationDigest, second.value.configurationDigest);
});
