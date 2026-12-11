/** Gemini grammar projection: array upper bounds stay in the domain validator instead of multiplying decoder states. */
import { getQuestionDecisionJsonSchema, type QuestionDecisionJsonSchema } from '../questions/decision-schema.ts';

export const GEMINI_DECISION_GRAMMAR_VERSION = 'gemini-decision-grammar/1';

function project(input: QuestionDecisionJsonSchema): QuestionDecisionJsonSchema {
  const output = {
    ...input,
    ...(input.properties ? { properties: projectProperties(input.properties) } : {}),
    ...(input.$defs ? { $defs: projectProperties(input.$defs) } : {}),
    ...(input.anyOf ? { anyOf: Object.freeze(input.anyOf.map(project)) } : {}),
    ...(input.items ? { items: project(input.items) } : {}),
  };
  // This is a fresh local object. Never remove bounds from the borrowed canonical schema.
  delete output.maxItems;
  return Object.freeze(output);
}

function projectProperties(input: Readonly<Record<string, QuestionDecisionJsonSchema>>): Readonly<Record<string, QuestionDecisionJsonSchema>> {
  return Object.freeze(Object.fromEntries(Object.entries(input).map(([key, value]) => [key, project(value)])));
}

const standard = project(getQuestionDecisionJsonSchema());
const withAbsence = project(getQuestionDecisionJsonSchema(true));

/** Keeps kind/required/closed-object/type/enum/ref/minimum constraints; host retains every domain array ceiling. */
export function getGeminiQuestionDecisionSchema(allowAbsence?: boolean): QuestionDecisionJsonSchema {
  return allowAbsence ? withAbsence : standard;
}
