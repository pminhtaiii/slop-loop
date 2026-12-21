import { unwrapGroqTriage } from '../../../src/triage/triage-groq.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { GROQ_ENDPOINT } from '../../../src/foundation/groq.ts';
import { createUC01RealModelAdapter, getTrustedUC01ModelDelivery } from '../../../src/uc01/real-model.ts';
import { repairInput } from '../../../src/runtime/issue-pilot-admission.ts';
import { createLiveInvestigation } from '../../../src/runtime/issue-pilot-live-investigation.ts';
import { createPilotBudget } from '../../../src/runtime/issue-pilot-budget.ts';

const report = {
  title: 'Checkout',
  body: 'Discount applied twice',
  comments: [],
  digest: 'b'.repeat(64),
  issueId: '33',
  url: 'https://github.com/demo/store/issues/1',
  project: 'demo/store',
  revision: 'c'.repeat(64),
  commit: 'd'.repeat(40),
  repositoryId: '123',
};
const { context, invocation } = repairInput(report, 'task', 'real');
const answer = { kind: 'tool-request', request: { kind: 'search', query: 'checkout' } };
for (const model of ['openai/gpt-oss-120b', 'openai/gpt-oss-20b']) {
  test('Groq native ' + model + ' binds the disclosed payload and freezes on uncertain usage', async () => {
    let result: unknown = answer;
    let allowed = false,
      seen = '',
      calls = 0,
      metered = 0;
    let status = 200,
      finish = 'stop',
      total = 22;
    const options = { groq: true, model, apiKey: 'disabled-test', pricing: { pricingId: 'test', denominator: 1, inputRate: 1, outputRate: 1 }, maxInputTokens: 32768, maxOutputTokens: 4096 };
    const budget = createPilotBudget({
      released: true,
      rehearsed: true,
      models: true,
      docker: true,
      credentials: true,
      maxMs: 30000,
      maxCalls: 7,
      maxMicroUsd: 0,
      freeOnly: true,
      prices: { [model]: { input: 0, output: 0 } },
    });
    const registration = { ...report, source: 'unused', storeRoot: 'unused', apiKey: options.apiKey, model, budget, permitsText: () => false };
    assert.equal(createLiveInvestigation(registration).investigation.provenance, 'real');
    assert.throws(() => createLiveInvestigation({ ...registration, model: 'openai/gpt-oss-7b' }), /unavailable/);
    const diagnostics: string[][] = [];
    const transport = {
      diagnosticContext: context,
      onDiagnostic: (reason: string, field: string) => diagnostics.push([reason, field]),
      ...options,
      permitsText: (text: string) => {
        seen = text;
        return allowed;
      },
      async meter(parent: AbortSignal, send: (signal: AbortSignal) => Promise<{ input: number; output: number } | undefined>) {
        metered++;
        await budget.dispatch(model, { input: 32768, output: 4096 }, parent, async signal => ({ value: undefined, usage: await send(signal) }));
      },
    };
    assert.equal(getTrustedUC01ModelDelivery(createUC01RealModelAdapter(transport))?.evidenceRef, 'uc01-groq');
    const adapter = createUC01RealModelAdapter({
      ...transport,
      fetch: async (url, init) => {
        calls++;
        assert.equal(String(url), GROQ_ENDPOINT);
        assert.equal(init?.body, seen);
        assert.equal(init?.redirect, 'error');
        assert.equal(init?.signal?.aborted, false);
        const headers = new Headers(init?.headers);
        assert.equal(headers.get('Authorization'), 'Bearer disabled-test');
        assert.equal(headers.has('x-api-key'), false);
        return Response.json(
          {
            choices: [{ finish_reason: finish, message: { role: 'assistant', content: JSON.stringify({ result }) } }],
            usage: { prompt_tokens: 15, completion_tokens: 7, total_tokens: total },
          },
          { status },
        );
      },
    });
    assert.equal(getTrustedUC01ModelDelivery(adapter), undefined);
    const run = () =>
      adapter.proposeAssessment(
        { ...context, invocationId: 'task', operationId: 'op', requestId: 'request', deadlineEpochMs: Date.now() + 10000 },
        { kind: 'admitted', admissionRef: 'test', requestId: 'request', contextDigest: 'a'.repeat(64) },
        {
          role: 'triage',
          invocation,
          evidence: context.evidenceRegistry.map(evidence => ({ evidence, boundedExcerpt: invocation.issue.originalReport })),
          priorQuestions: [],
          catalog: context.catalog,
          reservationRef: 'reserve',
        },
      );
    assert.match(JSON.stringify(await run()), /disclosure-denied/);
    assert.equal(metered, 0);
    assert.equal(calls, 0);
    allowed = true;
    assert.deepEqual(await run(), { ...answer, usage: { inputTokens: 15, outputTokens: 7, totalTokens: 22, costUnits: 22, state: 'settled', reservationRef: 'reserve' } });
    const body = JSON.parse(seen);
    assert.equal(body.model, model);
    assert.equal(body.stream, false);
    assert.equal(body.max_completion_tokens, 4096);
    assert.equal(body.response_format.json_schema.strict, true);
    assert.ok(body.messages[1].content.includes(report.body));
    assert.equal(seen.includes(options.apiKey), false);
    const dimension = { summary: 'Unknown', known: false, evidenceIds: [] };
    result = {
      kind: 'assessment',
      proposal: {
        classification: { value: 'defect', assertionIds: ['claim'] },
        destination: { value: 'repair', assertionIds: ['claim'] },
        severity: { value: 'undetermined', functionality: dimension, affectedUsers: dimension, workaround: dimension, assertionIds: ['claim'] },
        assertions: [{ id: 'claim', text: 'Forged', basis: 'inference', evidenceIds: ['not-admitted'] }],
        questions: [],
        uncertainties: [],
      },
    };
    assert.match(JSON.stringify(await run()), /invalid-evidence-reference/);
    assert.deepEqual(diagnostics, [
      ['valid', 'tool'],
      ['invalid-evidence-reference', 'proposal.evidenceIds'],
    ]);
    const claim = { id: 'claim', text: 'Investigate the report', basis: 'fact', evidenceIds: ['report'] };
    result = {
      kind: 'assessment',
      proposal: {
        classification: { value: 'defect', assertionIds: ['claim'] },
        destination: { value: 'repair', assertionIds: ['claim'] },
        severity: { value: 'undetermined', functionality: dimension, affectedUsers: dimension, workaround: dimension, assertionIds: ['claim'] },
        assertions: [claim],
        questions: [],
        uncertainties: [],
      },
    };
    await run();
    assert.deepEqual(diagnostics.at(-1), ['invalid-recommendation', 'proposal.destination']);
    claim.basis = 'inference';
    await run();
    assert.deepEqual(diagnostics.at(-1), ['valid', 'assessment']);
    result = { kind: 'tool-request', request: { kind: 'search', query: 'x', private_123: 'never-log' } };
    await run();
    assert.deepEqual(diagnostics.at(-1), ['invalid-schema', 'request']);
    result = answer;
    finish = 'length';
    assert.match(JSON.stringify(await run()), /invalid-model-output/);
    assert.deepEqual(diagnostics.at(-1), ['truncated', 'choices']);
    assert.equal(budget.snapshot().unknown, false);
    status = model.endsWith('120b') ? 503 : 200;
    total = 12;
    assert.match(JSON.stringify(await run()), status === 503 ? /provider-http-503/ : /usage-uncertain/);
    assert.equal(budget.snapshot().unknown, true);
    await run();
    assert.equal(calls, 7);
  });
}

test('Groq requires inspection on the first repair turn only and constrains assessment to the active catalog', async () => {
  const model = 'openai/gpt-oss-20b';
  const bodies: string[] = [];
  const activation = (repair: boolean) =>
    createUC01RealModelAdapter({
      repair,
      groq: true,
      pilot: true,
      model,
      apiKey: 'disabled',
      pricing: { pricingId: 'test', denominator: 1, inputRate: 1, outputRate: 1 },
      maxInputTokens: 32768,
      maxOutputTokens: 4096,
      permitsText: text => {
        bodies.push(text);
        return true;
      },
      meter: async (parent, send) => {
        await send(parent);
      },
      fetch: async () =>
        Response.json({
          choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ result: answer }) } }],
          usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 },
        }),
    });
  const invoke = async (adapter: ReturnType<typeof activation>, modelCalls = 4) => {
    await adapter.proposeAssessment(
      { ...context, limits: { ...context.limits, modelCalls }, invocationId: 'task', operationId: 'op', requestId: 'req', deadlineEpochMs: Date.now() + 10000 },
      { kind: 'admitted', admissionRef: 'a', requestId: 'req', contextDigest: 'a'.repeat(64) },
      { role: 'triage', invocation, evidence: [], priorQuestions: [], catalog: context.catalog, reservationRef: 'reserve' },
    );
    return JSON.parse(bodies.at(-1) ?? '{}').response_format.json_schema.schema.properties.result;
  };
  const repair = activation(true);
  const first = await invoke(repair);
  assert.deepEqual(first.properties.kind.enum, ['tool-request']);
  const next = await invoke(repair);
  assert.deepEqual(next, await invoke(activation(false)));
  assert.deepEqual(next, await invoke(activation(true), 1));
  const fields = next.anyOf[0].properties.proposal.properties;
  assert.deepEqual(fields.classification.properties.value.enum, ['defect', 'undetermined']);
  assert.deepEqual(fields.destination.anyOf[0].properties.value.enum, ['repair']);
  assert.deepEqual(fields.destination.anyOf[0].properties.reason.properties.basis.enum, ['inference']);
  assert.deepEqual(fields.destination.anyOf[1].properties.value.enum, ['undetermined']);
  assert.deepEqual(fields.destination.anyOf[1].properties.reason.properties.basis.enum, ['unknown']);
});

test('nested Groq destination evidence is preserved without inventing a recommendation', () => {
  const claim = { id: 'classification1', basis: 'fact', text: 'A defect was reported.', evidenceIds: ['report'] };
  const classification = { value: 'defect', assertionIds: [claim.id] };
  const fit = { id: 'fit1', basis: 'inference', text: 'The confirmed defect fits the repair team.', evidenceIds: ['report', 'code'] };
  const run = (reason: typeof fit, value = 'repair', assertions = [claim]) =>
    unwrapGroqTriage(JSON.stringify({ result: { kind: 'assessment', proposal: { classification, destination: { value, reason }, assertions } } }), false);
  assert.deepEqual(run(fit), { kind: 'assessment', proposal: { classification, destination: { value: 'repair', assertionIds: ['fit1'] }, assertions: [claim, fit] } });
  for (const wrong of [
    { ...fit, id: claim.id },
    { ...fit, id: '' },
    { ...fit, basis: 'fact' },
    { ...fit, evidenceIds: ['code'] },
    { ...fit, evidenceIds: ['report', 'report'] },
  ])
    assert.equal(run(wrong), undefined);
  assert.equal(run(fit, 'repair', [{ ...claim, evidenceIds: ['code'] }]), undefined);
  assert.equal(run(fit, 'repair', [claim, claim]), undefined);
  assert.equal(run(fit, 'undetermined'), undefined);
  const unknown = { ...fit, basis: 'unknown', text: 'Not enough evidence.', evidenceIds: [] };
  assert.ok(run(unknown, 'undetermined'));
  assert.equal(run({ ...unknown, evidenceIds: ['report'] }, 'undetermined'), undefined);
});
