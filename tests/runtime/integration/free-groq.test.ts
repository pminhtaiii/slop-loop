import { rmSync } from 'node:fs';
import { confirmedFreeProfile, loadRealTierProfile } from '../../../src/runtime/real-tier-profile.ts';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { FREE_GROQ, permitsProviderCost, zeroCostLedgers } from '../../../src/contracts/foundation/free-groq.ts';
import { pricingOf } from '../../../src/runtime/evaluation-profile-primitives.ts';
import { buildTransportPayload } from '../../../src/foundation/model.ts';
import { GROQ_ENDPOINT } from '../../../src/foundation/groq.ts';
import { admit, DEFAULT_ENDPOINT } from '../../../src/foundation/deepseek-transport-request.ts';
import { createFixtureProviderRequest, createFixtureSourceEvidence, createFixtureTaskState } from '../support/uc03/port-fixtures.ts';

const rates = { pricingId: FREE_GROQ, inputRate: 0, outputRate: 0, cacheRate: 0, overheadRate: 0, denominator: 1_000_000 };
test('only an explicitly confirmed all-zero tariff can use the free price identity', () => {
  assert.deepEqual(pricingOf(rates, '$.pricing', true), rates);
  assert.throws(() => pricingOf(rates, '$.pricing'));
  for (const key of ['inputRate', 'outputRate', 'overheadRate', 'cacheRate']) assert.throws(() => pricingOf({ ...rates, [key]: 1 }, '$.pricing', true));
  assert.throws(() => pricingOf({ ...rates, pricingId: 'other' }, '$.pricing', true));
  assert.throws(() => pricingOf({ ...rates, denominator: 0 }, '$.pricing', true));
});

test('a zero ceiling requires two empty cost ledgers bound to the same free configuration', () => {
  const cost = { kind: 'cost', scope: 'task', configurationId: FREE_GROQ, limit: 0, consumed: 0, reservations: [] };
  const run = { ...cost, scope: 'run' };
  assert.equal(zeroCostLedgers(FREE_GROQ, 0, [cost, run]), true);
  for (const wrong of [cost, { ...run, limit: 1, consumed: 1 }, { ...run, reservations: [{}] }, { ...run, configurationId: 'other' }])
    assert.equal(zeroCostLedgers(FREE_GROQ, 0, [cost, wrong]), false);
  assert.equal(zeroCostLedgers(FREE_GROQ, 1, [cost, run]), false);
  assert.equal(zeroCostLedgers('other', 0, [cost, run]), false);
});

test('zero-dollar transport admission binds endpoint, provider, model, request, cap and tariff', () => {
  const payload = buildTransportPayload(
    createFixtureTaskState(),
    [createFixtureSourceEvidence()],
    createFixtureProviderRequest({
      configId: FREE_GROQ,
      providerId: 'provider-groq',
      modelId: 'openai/gpt-oss-120b',
      maxInputTokens: 16384,
      maxBillableTokens: 20480,
      maxCostUsd: 0,
    }),
  );
  const valid = admit(payload, rates, GROQ_ENDPOINT);
  assert.ok(valid.ok, valid.ok ? '' : valid.reason);
  assert.equal(admit(payload, rates, DEFAULT_ENDPOINT).ok, false);
  assert.equal(admit(payload, { ...rates, inputRate: 1 }, GROQ_ENDPOINT).ok, false);
  for (const changes of [{ providerId: 'other' }, { modelId: 'other' }, { configId: 'other' }, { maxCostUsd: 1 }])
    assert.equal(admit({ ...payload, request: { ...payload.request, ...changes } }, rates, GROQ_ENDPOINT).ok, false);
  for (const changes of [{ maxCostUsd: 1 }, { maxInputTokens: 0 }, { maxBillableTokens: 1 }])
    assert.equal(admit({ ...payload, caps: { ...payload.caps, ...changes } }, rates, GROQ_ENDPOINT).ok, false);
});

test('paid plans retain positive limits and cannot use zero-cost task or owner identities', () => {
  const provider = { providerId: 'provider-groq', modelId: 'openai/gpt-oss-120b' };
  const ledgers = ['task', 'run'].map(scope => ({ kind: 'cost', scope, configurationId: FREE_GROQ, limit: 0, consumed: 0, reservations: [] }));
  const task = { configId: FREE_GROQ, budgetLimits: { maxCostUsd: 0 } };
  const paid = { configId: 'paid', budgetLimits: { maxCostUsd: 1 } };
  const tariff = { ...rates, pricingId: 'paid', inputRate: 1, outputRate: 2 };
  assert.equal(permitsProviderCost(0, task, ledgers, rates, provider, FREE_GROQ), true);
  assert.equal(permitsProviderCost(0, task, ledgers, rates, provider, 'paid'), false);
  assert.equal(permitsProviderCost(0, task, ledgers, tariff, provider, FREE_GROQ), false);
  assert.equal(permitsProviderCost(0, paid, ledgers, tariff, provider, 'paid'), false);
  assert.equal(permitsProviderCost(1, paid, ledgers, tariff, provider, 'paid'), true);
  assert.equal(permitsProviderCost(1, task, ledgers, rates, provider, FREE_GROQ), false);
});

test('a real host must confirm a free Groq profile and the confirmation cannot be copied', t => {
  const f = createScanFixture('store-free-', 'free host profile binding');
  t.after(() => {
    for (const path of [f.OUTSIDE, f.REPO, f.BASE]) rmSync(path, { recursive: true, force: true });
  });
  const provider = { ...f.PROVIDER, allowInsecureHttp: false, endpoint: GROQ_ENDPOINT, model: 'openai/gpt-oss-120b' };
  const env = f.envOf({ provider, pricing: rates }, { GROQ_API_KEY: f.KEY });
  const load = (values: typeof env) => loadRealTierProfile(values, { repositoryRoot: f.REPO });
  assert.equal(load(env).ok, false);
  assert.equal(load({ ...env, UC03_GROQ_FREE_ONLY_CONFIRMED: 'no' }).ok, false);
  const admitted = load({ ...env, UC03_GROQ_FREE_ONLY_CONFIRMED: 'yes' });
  assert.ok(admitted.ok, admitted.ok ? '' : admitted.reasonCode);
  assert.ok(Object.isFrozen(admitted.value));
  assert.equal(confirmedFreeProfile(admitted.value), true);
  assert.equal(confirmedFreeProfile(Object.create(Object.getPrototypeOf(admitted.value), Object.getOwnPropertyDescriptors(admitted.value))), false);
  assert.equal(load(f.envOf({ pricing: rates }, { UC03_GROQ_FREE_ONLY_CONFIRMED: 'yes' })).ok, false);
});
