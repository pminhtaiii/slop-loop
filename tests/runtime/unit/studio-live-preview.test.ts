import { rmSync } from 'node:fs';
import { HostModelPortV02 } from '../../../src/foundation/model-v02.ts';
import { resolveRealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { createScanFixture } from './real-tier-scan-fixtures.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createDeepSeekTransport } from '../../../src/foundation/deepseek-transport.ts';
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

async function live(wire: string) {
  const request = createFixtureProviderRequest({ modelId, purpose: 'propose-plan', maxInputTokens: 8192, maxBillableTokens: 10240 });
  const payload = buildTransportPayload(createFixtureTaskState(), [], request);
  let calls = 0;
  const drafts: string[] = [];
  const transport = createDeepSeekTransport({
    endpoint: GEMINI_ENDPOINT,
    apiKey: 'controlled-test-key',
    liveStreaming: true,
    pricing: { inputRate: 1, outputRate: 1, cacheRate: 1, overheadRate: 0, denominator: 1 },
    fetch: async (_, init) => {
      calls++;
      assert.match(String(init?.body), /"stream":true/);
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
  for (const suffix of [' disclose', ' <tag>', ' secret', '']) {
    const { drafts } = await live(frame(start + 'I will', initial) + frame(suffix + tail, final) + frame('', final, true));
    assert.deepEqual(drafts, ['I will', '']);
  }
});

test('only the operator flag enables the pinned Gemini model on a bound turn of the actual host assembly', async t => {
  const fixture = createScanFixture('live-gemini-', 'preview-endpoint-digest');
  t.after(() => {
    for (const path of [fixture.OUTSIDE, fixture.BASE, fixture.REPO]) rmSync(path, { recursive: true, force: true });
  });
  for (const [flag, model, expected] of [
    ['1', modelId, true],
    ['0', modelId, false],
    ['1', 'gemini-2.5-flash', false],
  ] as const) {
    const provider = { ...fixture.PROVIDER, endpoint: GEMINI_ENDPOINT, allowInsecureHttp: false, model };
    const env = fixture.envOf({ provider }, { GEMINI_API_KEY: fixture.KEY, UC03_LIVE_PREVIEWS: flag });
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
    const request = createFixtureProviderRequest({ modelId: model, purpose: 'propose-plan', maxInputTokens: 8192, maxBillableTokens: 10240 });
    const run = () => port.options.transport.execute(buildTransportPayload(createFixtureTaskState(), [], request));
    await withSpecialistTurn(request, () => assert.fail('no content'), run);
    assert.deepEqual(calls, [expected]);
  }
});
