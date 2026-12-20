/** UC-01 preview recommendations never authorize execution or replace assessment. */
import type { DecisionScores } from './studio-decision.ts';
import { explicitRepair, uncertain } from './studio-routing.ts';
const withdrawn = /\b(cancel(?:led|ed)?|withdraw(?:n)?|never mind|nevermind|disregard|retract(?:ed)?|no longer|stop|instead of fixing)\b/iu;
export function recommend(text: string, comments: readonly string[], s: DecisionScores): 'question' | 'assessment' | 'repair-candidate' | 'unsupported' {
  const report = text.normalize('NFKC').trim();
  if (
    s.confidence < 0.9 ||
    s.scope.probability < 0.9 ||
    withdrawn.test(report) ||
    comments.some(c => withdrawn.test(c.normalize('NFKC')) || uncertain(c) || /\b(implement|add|deploy|revert)\b/iu.test(c))
  )
    return 'assessment';
  if (!s.scope.answer) return s.answer === 'other' && !uncertain(report) && !/\b(explain|why|how)\b/iu.test(report) ? 'unsupported' : 'assessment';
  if (!s.complete.answer) return 'assessment';
  if (s.answer === 'question' && s.complete.probability >= 0.7 && !uncertain(report) && !/\b(implement|add|deploy|revert)\b/iu.test(report)) return 'question';
  if (s.answer === 'repair' && s.complete.probability >= 0.9 && explicitRepair(report) && !/\b(why|describe|how|implement|add|deploy|revert)\b/iu.test(report)) return 'repair-candidate';
  return 'assessment';
}
