import { isObj, only } from './workspace-ui-repair-request.ts';
import type { Source } from './task-start-source.ts';
const choices = ['main', 'current', 'working', 'unspecified'] as const;
type Answer = Source | 'unspecified';
export const sourceQuestion = {
  id: 'source',
  question:
    'Which starting point is explicitly requested for this repair? main means local main. current means the current committed branch excluding edits. working includes pending edits. Choose unspecified if no starting point is requested. Never infer from a bug location.',
  choices,
};
export function sourceAnswer(raw: unknown): Answer | undefined {
  if (!isObj(raw) || !only(raw, ['answer', 'probabilities'])) return;
  const p = raw.probabilities;
  if (!isObj(p) || !only(p, [...choices])) return;
  let total = 0,
    winner: Answer | undefined;
  for (const choice of choices) {
    const n = p[choice];
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 1) return;
    total += n;
    if (n >= 0.9) winner = choice;
  }
  return Math.abs(total - 1) <= 1e-9 && winner === raw.answer ? winner : undefined;
}

// Accept only affirmative, unambiguous source instructions corroborated by the classifier.
export function requestedSource(text: string, answer: unknown): Answer | undefined {
  const prompt = text.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ');
  const rules = [
    ['main', /\b(?:(?:start (?:fresh )?)?from|use|using|on|start at) (?:the )?(?:local )?main(?: branch)?\b/u],
    ['current', /\b(?:from|use|using|on) (?:my |the )?(?:committed )?current branch(?: commit)?\b/u],
    ['working', /\b(?:(?:include|keep|use|using|with|from) (?:my |the )?(?:current work|working (?:state|tree|changes)|uncommitted (?:work|changes)|pending (?:work|edits|changes)))\b/u],
  ] as const;
  for (const [source, pattern] of rules) {
    const match = pattern.exec(prompt);
    if (match) {
      // A word boundary can split a revision such as main~2 or main:topic.
      // Allow sentence punctuation only when it terminates the entire token.
      const suffix = prompt.slice(match.index + match[0].length);
      if (answer !== source || !/^[.,;:!]?(?: |$)/u.test(suffix)) return;
      return ambiguous(prompt.replace(pattern, '')) ? undefined : source;
    }
  }
  return answer === 'unspecified' && !ambiguous(prompt) ? 'unspecified' : undefined;
}
function ambiguous(text: string) {
  return /\b(?:no|not|never|main|heads?|branch(?:es)?|working|staged|unstaged|uncommitted|pending|checkout|from|based on|start|use|include|without|except|avoid|exclude|instead|rather|unless|ignore|skip|maybe|possibly|if)\b|n['’]t\b/u.test(
    text,
  );
}
