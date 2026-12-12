import assert from 'node:assert/strict';
import test from 'node:test';
import { getQuestionDecisionJsonSchema, type QuestionDecisionJsonSchema } from '../../../src/questions/decision-schema.ts';
import { validateQuestionDecision } from '../../../src/contracts/questions/validation.ts';
import { structuredEvidence as evidence, structuredClaim as claim, validStructuredDecisions as validDecisions } from '../support/questions/structured-decisions.ts';

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Independent test-only interpreter for the documented JSON Schema subset, not a production validator. */
function schemaAccepts(value: unknown, node: QuestionDecisionJsonSchema, root = node): boolean {
  if (node.$ref) {
    assert.ok(node.$ref.startsWith('#/$defs/'));
    const target = root.$defs?.[node.$ref.slice('#/$defs/'.length)];
    assert.ok(target);
    return schemaAccepts(value, target, root);
  }
  if (node.anyOf && !node.anyOf.some(branch => schemaAccepts(value, branch, root))) return false;
  if (node.enum && !node.enum.some(item => item === value)) return false;
  if (node.type === 'object') {
    if (!record(value) || node.required?.some(key => !Object.hasOwn(value, key))) return false;
    if (node.additionalProperties === false && Object.keys(value).some(key => !Object.hasOwn(node.properties ?? {}, key))) return false;
    if (Object.entries(node.properties ?? {}).some(([key, child]) => Object.hasOwn(value, key) && !schemaAccepts(value[key], child, root))) return false;
  }
  if (node.type === 'string' && typeof value !== 'string') return false;
  if (node.type === 'integer' && (typeof value !== 'number' || !Number.isInteger(value) || (node.minimum !== undefined && value < node.minimum))) return false;
  if (node.type === 'array') {
    if (!Array.isArray(value) || value.length < (node.minItems ?? 0) || value.length > (node.maxItems ?? Number.POSITIVE_INFINITY)) return false;
    if (node.items && value.some(item => !schemaAccepts(item, node.items as QuestionDecisionJsonSchema, root))) return false;
  }
  return true;
}

for (const [index, decision] of validDecisions.entries()) {
  test('decision schema admits strict valid variant ' + index + ': ' + decision.kind, () => {
    assert.equal(validateQuestionDecision(decision).ok, true);
    assert.equal(schemaAccepts(decision, getQuestionDecisionJsonSchema(true)), true);
    assert.equal(schemaAccepts(decision, getQuestionDecisionJsonSchema()), decision.kind !== 'absence');
  });
}

test('every required field stays required and every object rejects extra fields', () => {
  for (const decision of validDecisions) {
    const schema = getQuestionDecisionJsonSchema(true);
    const branch = schema.anyOf?.find(item => item.properties?.['kind']?.enum?.[0] === decision.kind);
    assert.ok(branch);
    for (const key of branch.required ?? []) {
      const changed = Object.fromEntries(Object.entries(decision).filter(([field]) => field !== key));
      assert.equal(schemaAccepts(changed, schema), false, decision.kind + ': missing ' + key);
      assert.equal(validateQuestionDecision(changed).ok, false);
    }
    assert.equal(schemaAccepts({ ...decision, envelope: {} }, schema), false);
    assert.equal(validateQuestionDecision({ ...decision, envelope: {} }).ok, false);
    for (const optional of ['cursor', 'pathPrefix', 'claims']) {
      if (!branch.required?.includes(optional) && branch.properties?.[optional]) assert.equal(schemaAccepts({ ...decision, [optional]: null }, schema), false);
    }
  }
});

const malformed = [
  null,
  [],
  'answer',
  {},
  { kind: 'unsupported' },
  { decision: validDecisions[7] },
  { kind: 'answer', claims: [claim] },
  { kind: 'answer', claims: [], limitations: [] },
  { kind: 'answer', claims: Array.from({ length: 21 }, () => claim), limitations: [] },
  { kind: 'answer', claims: [claim], limitations: Array.from({ length: 11 }, () => 'limitation') },
  { kind: 'answer', claims: [{ ...claim, evidence: [] }], limitations: [] },
  { kind: 'answer', claims: [{ ...claim, evidence: Array.from({ length: 21 }, () => evidence) }], limitations: [] },
  { kind: 'answer', claims: [{ ...claim, evidence: [{ ...evidence, raw: 'extra' }] }], limitations: [] },
  { kind: 'answer', claims: [{ ...claim, evidence: [{ ...evidence, range: { ...evidence.range, extra: 1 } }] }], limitations: [] },
  { kind: 'answer', claims: [{ ...claim, kind: 'unclassified' }], limitations: [] },
  { kind: 'read', path: 'src/notifications.py', startLine: 1.5, endLine: 2 },
  { kind: 'read', path: 'src/notifications.py', startLine: 0, endLine: 2 },
  { kind: 'clarify', question: 'Which channel?', explanation: 'Missing channel.', unresolvedReferents: [] },
  { kind: 'clarify', question: 'Which channel?', explanation: 'Missing channel.', unresolvedReferents: Array.from({ length: 9 }, () => 'channel') },
  { kind: 'insufficient', explanation: 'Unavailable source.', claims: [claim], limitations: [] },
];
for (const [index, decision] of malformed.entries()) {
  test('schema and strict validator reject structural corruption ' + index, () => {
    assert.equal(schemaAccepts(decision, getQuestionDecisionJsonSchema(true)), false);
    assert.equal(validateQuestionDecision(decision).ok, false);
  });
}

test('host retains stricter text, canonical path and cross-field range validation', () => {
  for (const decision of [
    { kind: 'insufficient', explanation: ' ' },
    { kind: 'insufficient', explanation: 'é'.repeat(1025) },
    { kind: 'list', path: '../private' },
    { kind: 'read', path: 'src/notifications.py', startLine: 20, endLine: 19 },
  ]) {
    assert.equal(schemaAccepts(decision, getQuestionDecisionJsonSchema()), true, 'native structural grammar alone cannot establish the complete contract');
    assert.equal(validateQuestionDecision(decision).ok, false, 'host validation must remain authoritative');
  }
});

test('schema retains valid maximum array boundaries and safe inclusive lines', () => {
  const references = Array.from({ length: 20 }, () => evidence);
  const claims = Array.from({ length: 20 }, (_, index) => ({ ...claim, claimId: 'notification-' + index, evidence: references }));
  for (const decision of [
    { kind: 'answer', claims, limitations: Array.from({ length: 10 }, () => 'The downstream source remains uninspected.') },
    { kind: 'insufficient', explanation: 'Only part of the flow was inspected.', claims },
    { kind: 'clarify', question: 'Which channels?', explanation: 'The requested channels are unspecified.', unresolvedReferents: Array.from({ length: 8 }, (_, index) => 'channel-' + index) },
    { kind: 'read', path: 'src/notifications.py', startLine: Number.MAX_SAFE_INTEGER, endLine: Number.MAX_SAFE_INTEGER },
  ]) {
    assert.equal(validateQuestionDecision(decision).ok, true);
    assert.equal(schemaAccepts(decision, getQuestionDecisionJsonSchema()), true);
  }
});

test('shared schemas are deeply immutable and contain only supported native keywords', () => {
  const keywords = new Set(['type', 'description', 'enum', 'properties', 'required', 'additionalProperties', 'items', 'minItems', 'maxItems', 'minimum', 'anyOf', '$ref', '$defs']);
  const inspect = (node: QuestionDecisionJsonSchema): void => {
    assert.ok(Object.isFrozen(node));
    for (const key of Object.keys(node)) assert.ok(keywords.has(key), key);
    for (const key of ['enum', 'required', 'properties', '$defs', 'anyOf'] as const) if (node[key]) assert.ok(Object.isFrozen(node[key]));
    for (const child of [...Object.values(node.properties ?? {}), ...Object.values(node.$defs ?? {}), ...(node.anyOf ?? []), ...(node.items ? [node.items] : [])]) inspect(child);
  };
  inspect(getQuestionDecisionJsonSchema());
  inspect(getQuestionDecisionJsonSchema(true));
});
