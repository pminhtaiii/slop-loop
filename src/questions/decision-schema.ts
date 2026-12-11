/** Provider-neutral structural projection of the strict decision contract; host validation retains byte, path and authority checks. */
import type { QuestionModelDecisionV1 } from '../contracts/questions/contracts.ts';

export interface QuestionDecisionJsonSchema {
  readonly type?: 'object' | 'array' | 'string' | 'integer';
  readonly description?: string;
  readonly enum?: readonly string[];
  readonly properties?: Readonly<Record<string, QuestionDecisionJsonSchema>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: false;
  readonly items?: QuestionDecisionJsonSchema;
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly minimum?: number;
  readonly anyOf?: readonly QuestionDecisionJsonSchema[];
  readonly $ref?: string;
  readonly $defs?: Readonly<Record<string, QuestionDecisionJsonSchema>>;
}

export const QUESTION_DECISION_SCHEMA_VERSION = 'question-decision-json-schema/1';

const text = (description: string): QuestionDecisionJsonSchema => Object.freeze({ type: 'string', description });
const positiveInteger: QuestionDecisionJsonSchema = Object.freeze({ type: 'integer', minimum: 1, description: 'Positive safe integer; inclusive source line.' });
const reference = (name: string): QuestionDecisionJsonSchema => Object.freeze({ $ref: '#/$defs/' + name });
const list = (items: QuestionDecisionJsonSchema, minItems: number, maxItems: number): QuestionDecisionJsonSchema => Object.freeze({ type: 'array', items, minItems, maxItems });
function object(properties: Readonly<Record<string, QuestionDecisionJsonSchema>>, optional: readonly string[] = []): QuestionDecisionJsonSchema {
  return Object.freeze({
    type: 'object',
    properties: Object.freeze({ ...properties }),
    required: Object.freeze(Object.keys(properties).filter(key => !optional.includes(key))),
    additionalProperties: false,
  });
}
const id = text('ID matching [A-Za-z0-9][A-Za-z0-9._:-]*; at most 128 characters.');
const path = text('Canonical relative file path; never absolute or traversal.');
const directory = text('Canonical relative directory path or . for root.');
const cursor = text('Issued opaque cursor, at most 512 UTF-8 bytes; omit when unused, never null.');
const explanation = text('Nonblank explanation, at most 2048 UTF-8 bytes.');
const defs = Object.freeze({
  range: object({ startLine: positiveInteger, endLine: positiveInteger }),
  evidence: object({ evidenceId: id, range: reference('range') }),
  claim: object({
    claimId: id,
    text: text('Nonblank supported claim, at most 8192 UTF-8 bytes.'),
    kind: Object.freeze({ type: 'string', enum: Object.freeze(['observation', 'inference']) }),
    evidence: list(reference('evidence'), 1, 20),
  }),
});
const branch = (kind: QuestionModelDecisionV1['kind'], properties: Readonly<Record<string, QuestionDecisionJsonSchema>>, optional: readonly string[] = []): QuestionDecisionJsonSchema =>
  object({ kind: Object.freeze({ type: 'string', enum: Object.freeze([kind]) }), ...properties }, optional);
const decisions = Object.freeze({
  list: branch('list', { path: directory, cursor }, ['cursor']),
  search: branch('search', { query: text('Nonblank bounded literal, at most 4096 UTF-8 bytes, without line breaks.'), pathPrefix: directory, cursor }, ['pathPrefix', 'cursor']),
  read: branch('read', { path, startLine: positiveInteger, endLine: positiveInteger }),
  answer: branch('answer', { claims: list(reference('claim'), 1, 20), limitations: list(explanation, 0, 10) }),
  clarify: branch('clarify', {
    question: text('Nonblank clarification question, at most 2048 UTF-8 bytes.'),
    explanation,
    unresolvedReferents: list(text('Nonblank unresolved referent, at most 512 UTF-8 bytes.'), 1, 8),
  }),
  insufficient: branch('insufficient', { explanation, claims: list(reference('claim'), 0, 20) }, ['claims']),
  absence: branch('absence', { explanation }),
} satisfies Record<QuestionModelDecisionV1['kind'], QuestionDecisionJsonSchema>);

function schema(allowAbsence: boolean): QuestionDecisionJsonSchema {
  return Object.freeze({
    type: 'object',
    anyOf: Object.freeze(
      Object.entries(decisions)
        .filter(([kind]) => allowAbsence || kind !== 'absence')
        .map(([, value]) => value),
    ),
    $defs: defs,
  });
}
const standard = schema(false);
const withAbsence = schema(true);

/** Direct decision union: optional fields remain omittable, answer limitations remain required, absence requires host capability. */
export function getQuestionDecisionJsonSchema(allowAbsence?: boolean): QuestionDecisionJsonSchema {
  return allowAbsence ? withAbsence : standard;
}
