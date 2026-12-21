import assert from 'node:assert/strict';
import test from 'node:test';
import { repairInput } from '../../../src/runtime/issue-pilot-admission.ts';
import { createUC01RealModelAdapter } from '../../../src/uc01/real-model.ts';

const { context, invocation } = repairInput(
  {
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
  },
  'task',
  'real',
);

async function assess(destinationIds: string[], classificationIds: string[], reasonId = 'fit') {
  const diagnostics: string[][] = [];
  let body = '';
  const result = {
    kind: 'assessment',
    proposal: {
      classification: { value: 'defect', assertionIds: ['claim'] },
      destination: { value: 'repair', reason: { id: reasonId, basis: 'inference', text: 'Private text', evidenceIds: destinationIds } },
      assertions: [{ id: 'claim', text: 'Defect', basis: 'inference', evidenceIds: classificationIds }],
    },
  };
  const adapter = createUC01RealModelAdapter({
    groq: true,
    pilot: true,
    model: 'openai/gpt-oss-20b',
    apiKey: 'disabled',
    pricing: { pricingId: 'test', denominator: 1, inputRate: 1, outputRate: 1 },
    maxInputTokens: 32768,
    maxOutputTokens: 4096,
    permitsText: text => {
      body = text;
      return true;
    },
    onDiagnostic: (reason, field) => diagnostics.push([reason, field]),
    meter: async (signal, send) => {
      await send(signal);
    },
    fetch: async () =>
      Response.json({
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({ result }) } }],
        usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 },
      }),
  });
  const response = await adapter.proposeAssessment(
    { ...context, invocationId: 'task', operationId: 'op', requestId: 'req', deadlineEpochMs: Date.now() + 10000 },
    { kind: 'admitted', admissionRef: 'a', requestId: 'req', contextDigest: 'a'.repeat(64) },
    {
      role: 'triage',
      invocation,
      evidence: context.evidenceRegistry.map(evidence => ({ evidence, boundedExcerpt: invocation.issue.originalReport })),
      priorQuestions: [],
      catalog: context.catalog,
      reservationRef: 'reserve',
    },
  );
  return { response, diagnostics, fields: JSON.parse(body).response_format.json_schema.schema.properties.result.anyOf[0].properties.proposal.properties };
}

test('Groq can cite only the supplied evidence in assertions, routing and severity', async () => {
  const { fields } = await assess(['report'], ['report']);
  for (const field of [fields.assertions.items, fields.destination.anyOf[0].properties.reason, fields.severity.properties.functionality]) {
    assert.deepEqual(field.properties.evidenceIds.items.enum, ['report']);
  }
});

test('rejected repairs name the failed link without disclosing model text or guessing evidence', async () => {
  for (const [route, claim, id, reason, field] of [
    [['other'], ['report'], 'fit', 'missing-report', 'proposal.destination'],
    [['report'], ['other'], 'fit', 'missing-report', 'proposal.classification'],
    [['report'], ['report'], 'claim', 'duplicate-id', 'proposal.assertions'],
    [['report', 'report'], ['report'], 'fit', 'duplicate-reference', 'proposal.destination'],
  ] as const) {
    const { response, diagnostics } = await assess([...route], [...claim], id);
    assert.match(JSON.stringify(response), /invalid-model-output/);
    assert.deepEqual(diagnostics, [[reason, field]]);
  }
});
