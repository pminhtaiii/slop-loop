import { sourceAnswer, sourceQuestion } from './studio-source-choice.ts';
import { createIntakeCall, type IntakeProvider } from './studio-intake-provider.ts';
import { isObj, only } from './workspace-ui-repair-request.ts';

/** Controlled Decision 2 adapter. Only fixed decisions and this request cross the boundary. */
function encode(input: string, local: boolean) {
  return JSON.stringify({
    model: 'gemini-decision-2',
    input,
    questions: [
      {
        id: 'choice',
        question:
          'Which single workflow is requested? Requests for explanation, location or diagnosis are questions even when describing a bug. Repair requires an explicit instruction to fix a bug. Choose other for mixed, withdrawn, ambiguous or unrelated requests.',
        choices: ['question', 'repair', 'other'],
      },
      {
        id: 'inScope',
        question:
          'The user is in a coding workspace with a repository selected. Treat questions about functions, errors, behavior, architecture, configuration, tests and tooling as referring to this repository by default, even without a file or project name. Is this solely a request to understand that code or explicitly repair a bug in it? Exclude unrelated, mixed, negated and withdrawn requests.',
      },
      {
        id: 'complete',
        question:
          'For a question, can investigation BEGIN in the selected repository? A clear topic and information need suffice. Repository-wide overviews count. Do not require filenames, code snippets, a known answer or reproduction steps. Unresolved references without a subject are incomplete. For repair require a goal, observed behavior and expected behavior.',
      },
      ...(local ? [sourceQuestion] : []),
    ],
  });
}
// Both local and ordinary Auto intake spend the same reservations.
export function createClassifier(config: IntakeProvider | undefined): { standard: ReturnType<typeof createIntakeCall>; local: ReturnType<typeof createIntakeCall> } {
  const budget = { active: 0, calls: 0, tokens: 0 };
  return {
    standard: createIntakeCall(config, input => encode(input, false), decision, budget),
    local: createIntakeCall(
      config,
      input => encode(input, true),
      raw => {
        if (!isObj(raw)) return;
        const { source, ...workflow } = raw;
        return decision(workflow) === 'repair' ? sourceAnswer(source) : undefined;
      },
      budget,
    ),
  };
}

function score(n: unknown): n is number {
  return typeof n === 'number' && n >= 0 && n <= 1;
}
function yes(v: unknown) {
  return isObj(v) && only(v, ['answer', 'probability']) && v['answer'] === true && score(v['probability']) && v['probability'] >= 0.9;
}
function decision(raw: unknown) {
  if (!isObj(raw) || !only(raw, ['choice', 'inScope', 'complete']) || !yes(raw['inScope'])) return;
  const complete = raw['complete'];
  if (!isObj(complete) || !only(complete, ['answer', 'probability']) || typeof complete['answer'] !== 'boolean' || !score(complete['probability'])) return;
  const c = raw['choice'];
  if (!isObj(c) || !only(c, ['answer', 'probabilities'])) return;
  const p = c['probabilities'];
  if (!isObj(p) || !only(p, ['question', 'repair', 'other'])) return;
  const { question, repair, other } = p;
  if (!score(question) || !score(repair) || !score(other) || Math.abs(question + repair + other - 1) > 1e-9) return;
  if (c['answer'] === 'question' && question >= 0.9 && complete['answer'] && complete['probability'] >= 0.7) return 'question';
  if (c['answer'] === 'repair' && repair >= 0.9) return yes(complete) ? 'repair' : 'draft';
  return 'manual';
}

function normalize(input: string) {
  return input.normalize('NFKC').replace(/[‘’]/gu, "'").replace(/\s+/gu, ' ').toLowerCase();
}

/** Bounded veto, independent of the model scores. Clarifications retain the original imperative. */
export function explicitRepair(input: string): boolean {
  const text = normalize(input);
  return (
    /^(?:fix|repair)(?![\p{L}\p{M}\p{N}_])/u.test(text) &&
    !/^(?:fix|repair)(?: (?:it|this|that))?[.!]*$/u.test(text) &&
    !/\?|(?<![\p{L}\p{M}\p{N}_])(?:no|not|never|don't|do not|explain|review|only|or|then|and also)(?![\p{L}\p{M}\p{N}_])/u.test(text)
  );
}

export function uncertain(input: string): boolean {
  // Permit comparisons and descriptive verbs in read-only questions, keeping command clauses visible.
  const text = normalize(input)
    .replace(/^(which|what) ([\p{L}\p{N}_-]+) change\b/u, '$1 $2')
    .replace(/^(does|do) ([^?.!;,]+ use [^?.!;,]+) or ((?:(?:a|an|the) (?:[\w-]+ )?)?[\w-]+)\?$/u, '$1 $2 $3?');
  return /\b(?:fix|repair|no|not|never|don't|do not|won't|can't|shouldn't|then|and also|or|change|modify|edit|delete)\b/u.test(text);
}

/** A follow-up may supply intent, never the subject or repair facts. */
export function affirmativeRepair(input: string): boolean {
  return /^(?:(?:ok(?:ay)?|yes)[, ]+)?(?:please )?(?:fix|repair) (?:it|this|that)[.!]*$/u.test(normalize(input));
}
export function singleSubject(input: string): boolean {
  return !uncertain(input) && !/[?].*[?]|\b(?:and|also|both|another|either|these|those|they|them|issues|bugs)\b/u.test(normalize(input));
}
