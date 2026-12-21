/** UC-01 preview recommendations never authorize execution or replace assessment. */
import type { DecisionScores } from './studio-decision.ts';
import { explicitRepair, uncertain } from './studio-routing.ts';
const withdrawn = /\b(cancel(?:led|ed)?|withdraw(?:n)?|never mind|nevermind|disregard|retract(?:ed)?|no longer|stop|instead of fixing)\b/iu;
const changeRequest = /\b(?:implement|add|deploy|revert|delete|remove|edit|modify|change)\b/iu;
const asksForExplanation = /\?|\b(?:why|describe|how|explain|what|where|instead)\b/iu;
export function recommend(text: string, comments: readonly string[], s: DecisionScores): 'question' | 'assessment' | 'repair-candidate' | 'unsupported' {
  const report = text.normalize('NFKC').trim();
  if (
    s.confidence < 0.9 ||
    s.scope.probability < 0.9 ||
    withdrawn.test(s.answer === 'question' ? report.replace(/\b(cancel|withdraw) (?:an?|the|my|our) (?:order|payment|subscription|item)\b/giu, '') : report) ||
    comments.some(comment => {
      const c = comment.normalize('NFKC');
      return withdrawn.test(c) || uncertain(c) || changeRequest.test(c) || (s.answer === 'repair' && asksForExplanation.test(c));
    })
  )
    return 'assessment';
  if (!s.scope.answer) return s.answer === 'other' && !uncertain(report) && !/\b(explain|why|how)\b/iu.test(report) ? 'unsupported' : 'assessment';
  if (!s.complete.answer) return 'assessment';
  // A usage question can name an action. Still inspect every subsequent clause.
  const remainder = report.replace(/^how\s+(?:do|can|should)\s+(?:i|we)\s+(\w+)\b/iu, (phrase: string, verb: string) => (changeRequest.test(verb) ? '' : phrase));
  if (s.answer === 'question' && s.complete.probability >= 0.7 && !uncertain(remainder) && !changeRequest.test(remainder)) return 'question';
  if (s.answer === 'repair' && s.complete.probability >= 0.9 && explicitRepair(report) && !changeRequest.test(report) && !/\b(why|describe|how|what|where)\b/iu.test(report)) return 'repair-candidate';
  return 'assessment';
}
