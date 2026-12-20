import assert from 'node:assert/strict';
import test from 'node:test';
import { buildGeminiWireRequest, createGeminiQuestionProvider, DEFAULT_GEMINI_MODEL_ID, GEMINI_PROVIDER_ID } from '../../../src/runtime/question-provider-gemini.ts';
import { getQuestionDecisionJsonSchema, type QuestionDecisionJsonSchema } from '../../../src/questions/decision-schema.ts';
import { getGeminiQuestionDecisionSchema } from '../../../src/runtime/question-provider-gemini-schema.ts';
import { validateQuestionDecision } from '../../../src/contracts/questions/validation.ts';
import { validStructuredDecisions } from '../support/questions/structured-decisions.ts';

function arrayBounds(node: QuestionDecisionJsonSchema): number {
  return (
    (node.maxItems === undefined ? 0 : 1) +
    [...Object.values(node.properties ?? {}), ...Object.values(node.$defs ?? {}), ...(node.anyOf ?? []), ...(node.items ? [node.items] : [])].reduce((sum, child) => sum + arrayBounds(child), 0)
  );
}

function removeOnlyMaxItems(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(removeOnlyMaxItems);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== 'maxItems')
      .map(([key, item]) => [key, removeOnlyMaxItems(item)]),
  );
}

test('Studio English prose guidance goes in the Gemini system instruction without rewriting the question', () => {
  const serialized = JSON.stringify({
    schemaVersion: 'repository-question/1',
    providerId: GEMINI_PROVIDER_ID,
    modelId: DEFAULT_GEMINI_MODEL_ID,
    maxOutputTokens: 2000,
    question: 'Hàm này làm gì?',
    system: 'Answer only the repository question.',
  });
  const english = buildGeminiWireRequest(serialized, DEFAULT_GEMINI_MODEL_ID, 'en');
  const defaultWire = buildGeminiWireRequest(serialized, DEFAULT_GEMINI_MODEL_ID);
  assert.match(english.systemInstruction.parts[0]?.text ?? '', /response language is English only/u);
  assert.doesNotMatch(defaultWire.systemInstruction.parts[0]?.text ?? '', /response language is English only/u);
  assert.deepEqual(english.contents, defaultWire.contents);
  assert.deepEqual(english.generationConfig, defaultWire.generationConfig);
  const rewrite = buildGeminiWireRequest(JSON.stringify({ ...(JSON.parse(serialized) as object), phase: 'rewrite' }), DEFAULT_GEMINI_MODEL_ID, 'en');
  assert.deepEqual(rewrite.systemInstruction, defaultWire.systemInstruction, 'The search rewrite retains its original language policy');
});

for (const allowAbsence of [false, true]) {
  test('Gemini grammar avoids bounded-array expansion while the canonical contract retains maxima: ' + allowAbsence, () => {
    const wire = buildGeminiWireRequest(
      JSON.stringify({ schemaVersion: 'repository-question/1', providerId: GEMINI_PROVIDER_ID, modelId: DEFAULT_GEMINI_MODEL_ID, maxOutputTokens: 2000, tools: allowAbsence ? { absence: {} } : {} }),
      DEFAULT_GEMINI_MODEL_ID,
    );
    assert.ok(arrayBounds(getQuestionDecisionJsonSchema(allowAbsence)) > 0, 'domain schema maxima must remain intact');
    assert.equal(arrayBounds(wire.generationConfig.responseJsonSchema), 0, 'provider-only array maxima exceed the observed Gemini grammar complexity budget');
    assert.deepEqual(
      wire.generationConfig.responseJsonSchema,
      removeOnlyMaxItems(getQuestionDecisionJsonSchema(allowAbsence)),
      'only decoder upper bounds change; structural and lower-bound constraints are preserved',
    );
  });
}

test('Gemini projection is immutable and cannot mutate the canonical decision contract', () => {
  const original = JSON.stringify(getQuestionDecisionJsonSchema(true));
  const inspect = (schema: QuestionDecisionJsonSchema): void => {
    assert.ok(Object.isFrozen(schema));
    if (schema.enum) assert.ok(Object.isFrozen(schema.enum));
    if (schema.required) assert.ok(Object.isFrozen(schema.required));
    if (schema.properties) assert.ok(Object.isFrozen(schema.properties));
    if (schema.$defs) assert.ok(Object.isFrozen(schema.$defs));
    if (schema.anyOf) assert.ok(Object.isFrozen(schema.anyOf));
    for (const child of [...Object.values(schema.properties ?? {}), ...Object.values(schema.$defs ?? {}), ...(schema.anyOf ?? []), ...(schema.items ? [schema.items] : [])]) inspect(child);
  };
  inspect(getGeminiQuestionDecisionSchema());
  inspect(getGeminiQuestionDecisionSchema(true));
  assert.equal(JSON.stringify(getQuestionDecisionJsonSchema(true)), original);
});

test('domain validator keeps rejecting native-permitted array overflows without truncation or repair', () => {
  for (const decision of [
    { kind: 'answer', claims: Array.from({ length: 21 }, () => validStructuredDecisions[7].claims[0]), limitations: [] },
    { kind: 'answer', claims: validStructuredDecisions[7].claims, limitations: Array.from({ length: 11 }, () => 'Uninspected source.') },
    { kind: 'clarify', question: 'Which channels?', explanation: 'Missing channel context.', unresolvedReferents: Array.from({ length: 9 }, () => 'channel') },
  ]) {
    const before = JSON.stringify(decision);
    assert.equal(validateQuestionDecision(decision).ok, false);
    assert.equal(JSON.stringify(decision), before);
  }
});

test('Gemini provider grammar changes invalidate the former native-schema configuration identity', () => {
  const provider = createGeminiQuestionProvider({
    mode: 'controlled',
    apiKey: 'controlled-projection-key',
    modelId: DEFAULT_GEMINI_MODEL_ID,
    maxResponseBytes: 65536,
    fetch: async () => {
      throw new Error('No network expected in digest check');
    },
  });
  assert.ok(provider.ok);
  // Captured from the isolated 3a10c968 provider using the same non-secret options and unchanged canonical schema.
  assert.notEqual(provider.value.configurationDigest, 'sha256:cb73d00f429f1057355af93e90499a7e536ec14a400d07a362ff00d7ae0c326d');
});
