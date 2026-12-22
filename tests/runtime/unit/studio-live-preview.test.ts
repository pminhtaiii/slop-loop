import { rmSync } from 'node:fs';
import { HostModelPortV02 } from '../../../src/foundation/model-v02.ts';
import { resolveRealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { createScanFixture } from './real-tier-scan-fixtures.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createDeepSeekTransport } from '../../../src/foundation/deepseek-transport.ts';
import { GROQ_ENDPOINT } from '../../../src/foundation/groq.ts';
import { GEMINI_ENDPOINT } from '../../../src/foundation/gemini.ts';
import { withSpecialistTurn } from '../../../src/foundation/specialist-preview.ts';
import { buildTransportPayload } from '../../../src/foundation/model.ts';
import { createFixtureProviderRequest, createFixtureTaskState } from '../support/uc03/port-fixtures.ts';

const modelId = 'gemini-3.5-flash-lite';
const start = '{"commentary":{"purpose":"intention","text":"';
const tail = '"},"kind":"stop","proposalId":"p1","reasonCode":"blocked","summary":"ok","evidenceRefs":[]}';
const final = { prompt_tokens: 37, completion_tokens: 153, total_tokens: 190 };
const initial = { prompt_tokens: 37, completion_tokens: 4, total_tokens: 41 };

function frame(content: string | null, usage: unknown, stop = false) {
  const choices = content == null ? [] : [{ index: 0, delta: { role: 'assistant', content }, finish_reason: stop ? 'stop' : null }];
  return 'data: ' + JSON.stringify({ model: modelId, choices, usage }) + '\n\n';
}

async function live(wire: string, modelId = 'gemini-3.5-flash-lite') {
  const groq = modelId.startsWith('openai/');
  const request = createFixtureProviderRequest({ modelId, purpose: 'propose-plan', maxInputTokens: 16384, maxBillableTokens: 20000 });
  const payload = buildTransportPayload(createFixtureTaskState(), [], request);
  let calls = 0;
  const drafts: string[] = [];
  const transport = createDeepSeekTransport({
    endpoint: groq ? GROQ_ENDPOINT : GEMINI_ENDPOINT,
    apiKey: 'controlled-test-key',
    liveStreaming: true,
    pricing: { inputRate: 1, outputRate: 1, cacheRate: 1, overheadRate: 0, denominator: 1 },
    fetch: async (_, init) => {
      calls++;
      assert.match(String(init?.body), /"stream":true/);
      assert.match(String(init?.body), /Every reply, including inspect, must start/);
      assert.doesNotMatch(String(init?.body), /Optional exception/);
      if (groq) {
        const body = JSON.parse(String(init?.body)) as { response_format: { json_schema: { strict: boolean; schema: { required: string[] } } } };
        assert.equal(body.response_format.json_schema.strict, true);
        assert.deepEqual(body.response_format.json_schema.schema.required, ['commentary', 'proposal']);
      }
      return new Response(wire + 'data: [DONE]\n\n');
    },
  });
  const result = await withSpecialistTurn(
    request,
    text => drafts.push(text),
    () => transport.execute(payload),
  );
  assert.equal(calls, 1);
  return { result, drafts };
}

test('Gemini live deltas publish safe prefixes, accept a closed field and count only final usage', async () => {
  const first = frame(start + 'I will', initial);
  const rest = frame(' inspect', final) + frame(' the failure.' + tail, final) + frame('', final, true);
  for (const trailing of ['', frame(null, final)]) {
    const { result, drafts } = await live(first + rest + trailing);
    assert.deepEqual(drafts, ['I will', 'I will inspect', 'I will inspect the failure.']);
    assert.ok('proposal' in result);
    assert.equal(result.observedUsage.billableTokens, 190);
  }
});

test('Gemini cannot use partial, decreasing or conflicting counts for settlement', async () => {
  const answer = frame(start + 'I will inspect the failure.' + tail, final);
  for (const rest of [frame('', undefined, true), frame('', initial, true), frame('', { ...final, prompt_tokens: 36 }, true), frame('', final, true) + frame(null, { ...final, total_tokens: 191 })]) {
    const { result } = await live(answer + rest);
    assert.ok(!('proposal' in result));
  }
});

test('Gemini retracts diverging, incomplete and unsafe prefixes without forwarding provider data', async () => {
  for (const suffix of [' disclose', ' <tag>', ' secret', '', ' inspect the failure. I will inspect the failure.', ' trace the cause. I will inspect the failure.']) {
    const { drafts } = await live(frame(start + 'I will', initial) + frame(suffix + tail, final) + frame('', final, true));
    assert.deepEqual(drafts, ['I will', '']);
  }
});

test('only the operator flag enables pinned Gemini and Groq models on a bound turn of the actual host assembly', async t => {
  const fixture = createScanFixture('live-gemini-', 'preview-endpoint-digest');
  t.after(() => {
    for (const path of [fixture.OUTSIDE, fixture.BASE, fixture.REPO]) rmSync(path, { recursive: true, force: true });
  });
  for (const [flag, model, expected, endpoint] of [
    ['1', modelId, true, GEMINI_ENDPOINT],
    ['1', 'openai/gpt-oss-120b', true, GROQ_ENDPOINT],
    ['0', 'openai/gpt-oss-20b', false, GROQ_ENDPOINT],
    ['0', modelId, false, GEMINI_ENDPOINT],
    ['1', 'gemini-2.5-flash', false, GEMINI_ENDPOINT],
  ] as const) {
    const provider = { ...fixture.PROVIDER, endpoint, allowInsecureHttp: false, model };
    const env = fixture.envOf({ provider }, { GEMINI_API_KEY: fixture.KEY, GROQ_API_KEY: fixture.KEY, UC03_LIVE_PREVIEWS: flag });
    const calls: boolean[] = [];
    const assembly = resolveRealTierAssembly({
      env,
      revision: 'a'.repeat(40),
      fetch: async (_, init) => {
        calls.push((JSON.parse(String(init?.body)) as { stream: boolean }).stream);
        return new Response(null, { status: 403 });
      },
    });
    assert.equal(assembly.status, 'assembly-ready');
    const port = assembly.components.modelPort;
    assert.ok(port instanceof HostModelPortV02);
    const request = createFixtureProviderRequest({ modelId: model, purpose: 'propose-plan', maxInputTokens: 16384, maxBillableTokens: 20000 });
    const run = () => port.options.transport.execute(buildTransportPayload(createFixtureTaskState(), [], request));
    await withSpecialistTurn(request, () => assert.fail('no content'), run);
    assert.deepEqual(calls, [expected]);
  }
});

test('Groq strict streams preserve the proposal, ignoring reasoning and counting duplicate usage once', async () => {
  for (const model of ['openai/gpt-oss-120b', 'openai/gpt-oss-20b']) {
    const send = (content: string, stop = false, duplicate: unknown = final) =>
      'data: ' +
      JSON.stringify({
        model,
        choices: [{ index: 0, delta: { content, reasoning: 'private patch' }, finish_reason: stop ? 'stop' : null }],
        ...(stop ? { usage: final, x_groq: { usage: duplicate } } : {}),
      }) +
      '\n\n';
    const phrase = 'I will inspect the failure.';
    const end = tail.replace('"kind"', '"proposal":{"kind"') + '}';
    const single = send(start + phrase + end);
    const split = send(start + 'I will') + send(' inspect') + send(' the failure.' + end);
    for (const wire of [single, split]) {
      const { result, drafts } = await live(wire + send('', true), model);
      assert.deepEqual(drafts, wire === single ? [phrase] : ['I will', 'I will inspect', phrase]);
      assert.ok('proposal' in result);
      assert.equal(result.observedUsage.billableTokens, 190);
      assert.equal((JSON.parse(result.proposal.content) as { kind: string }).kind, 'stop');
    }
    const action = JSON.parse(start + phrase + end) as { proposal: unknown };
    for (const commentary of [null, 'private patch']) {
      const { result, drafts } = await live(send(JSON.stringify({ commentary, proposal: action.proposal })) + send('', true), model);
      assert.ok('proposal' in result);
      assert.deepEqual(JSON.parse(result.proposal.content), action.proposal);
      assert.deepEqual(drafts, []);
      assert.equal(result.observedUsage.billableTokens, 190);
    }
    const extra = send(JSON.stringify({ unknown: null, proposal: action.proposal })) + send('', true);
    for (const wire of [extra, single, single + send('', true, initial), send(start + phrase + tail) + send('', true)]) {
      const { result } = await live(wire, model);
      assert.ok(!('proposal' in result));
    }
  }
});
