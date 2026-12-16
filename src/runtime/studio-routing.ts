import { createIntakeCall, type IntakeProvider } from './studio-intake-provider.ts';
import { isObj, only } from './workspace-ui-repair-request.ts';

/** Controlled Decision 2 adapter. Only fixed decisions and this request cross the boundary. */
export function createClassifier(config: IntakeProvider | undefined): ReturnType<typeof createIntakeCall> {
  return createIntakeCall(
    config,
    input =>
      JSON.stringify({
        model: 'gemini-decision-2',
        input,
        questions: [
          { id: 'choice', question: 'Which workflow is requested?', choices: ['question', 'repair', 'other'] },
          { id: 'inScope', question: 'Is this solely a repository question or a bug repair?' },
          { id: 'complete', question: 'Is the request complete without further context?' },
        ],
      }),
    decision,
  );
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
  if (c['answer'] === 'question' && question >= 0.9 && yes(complete)) return 'question';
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
  const text = normalize(input);
  return /\b(?:fix|repair|no|not|never|don't|do not|won't|can't|shouldn't|then|and also|or|change|modify|edit|delete)\b/u.test(text);
}
