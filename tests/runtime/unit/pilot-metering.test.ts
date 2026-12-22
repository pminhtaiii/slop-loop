import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import test from 'node:test';
import { GROQ_ENDPOINT, groqUsage } from '../../../src/foundation/groq.ts';
import { requirePilotTariff } from '../../../src/runtime/issue-pilot-live-experiment.ts';
import { loadRealTierProfile } from '../../../src/runtime/real-tier-profile.ts';
import { repairInput } from '../../../src/runtime/issue-pilot-admission.ts';
import { createUC01RealModelAdapter } from '../../../src/uc01/real-model.ts';
import { buildTriagePrompt } from '../../../src/triage/triage-prompt.ts';
import { createScanFixture } from './real-tier-scan-fixtures.ts';

const model = 'openai/gpt-oss-120b';
test('free pilot refuses an ordinary Groq profile even with the same endpoint and model', t => {
  const f = createScanFixture('pilot-rate-', 'pilot tariff');
  t.after(() => {
    for (const path of [f.OUTSIDE, f.REPO, f.BASE]) rmSync(path, { recursive: true, force: true });
  });
  const provider = { ...f.PROVIDER, allowInsecureHttp: false, endpoint: GROQ_ENDPOINT, model };
  const paid = loadRealTierProfile(f.envOf({ provider }, { GROQ_API_KEY: f.KEY }), { repositoryRoot: f.REPO });
  assert.ok(paid.ok);
  assert.throws(() => requirePilotTariff({ input: 0, output: 0 }, paid.value), /tariff mismatch/);
  assert.equal(requirePilotTariff({ input: 1, output: 1 }, paid.value), false);
});

test('Groq counters reject inconsistent totals and only repair tolerates an omitted total', () => {
  const usage = { prompt_tokens: 4, completion_tokens: 2 };
  assert.deepEqual(groqUsage(usage, 'optional-total'), { input: 4, output: 2 });
  assert.equal(groqUsage(usage, 'required-total'), undefined);
  assert.equal(groqUsage({ ...usage, total_tokens: 5 }, 'optional-total'), undefined);
  assert.equal(groqUsage({ ...usage, completion_tokens: -1 }, 'optional-total'), undefined);
});

test('a prompt that fits without the Groq schema is refused before transport or metering', async () => {
  const { invocation, context } = repairInput(
    {
      title: 'Checkout',
      body: 'Double discount',
      comments: [],
      digest: 'b'.repeat(64),
      issueId: '33',
      url: 'https://github.com/demo/store/issues/1',
      project: 'demo/store',
      revision: 'c'.repeat(64),
      commit: 'd'.repeat(40),
      repositoryId: '123',
    },
    'task',
    'real',
  );
  const request = { role: 'triage' as const, invocation, evidence: [], priorQuestions: [], catalog: context.catalog, reservationRef: 'reserve' };
  const maxInputTokens = Buffer.byteLength(buildTriagePrompt(request, 'en', true, true)) + 256;
  let dispatched = false;
  const adapter = createUC01RealModelAdapter({
    model,
    groq: true,
    pilot: true,
    responseLanguage: 'en',
    apiKey: 'disabled',
    maxInputTokens,
    maxOutputTokens: 4096,
    pricing: { pricingId: 'test', denominator: 1, inputRate: 1, outputRate: 1 },
    permitsText: () => true,
    meter: async () => {
      dispatched = true;
    },
    fetch: async () => assert.fail('Unexpected transport'),
  });
  const result = await adapter.proposeAssessment(
    { ...context, invocationId: 'task', operationId: 'op', requestId: 'req', deadlineEpochMs: Date.now() + 10000 },
    { kind: 'admitted', admissionRef: 'a', requestId: 'req', contextDigest: 'a'.repeat(64) },
    request,
  );
  assert.match(JSON.stringify(result), /prompt-budget-exhausted/);
  assert.equal(dispatched, false);
});
