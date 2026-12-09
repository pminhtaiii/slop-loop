/** Live evaluation validation helpers extracted to keep validation.ts modular and bounded. */
import type { QuestionHeldOutBindingV1, QuestionTurnUsageV1 } from './types.ts';

export const LIVE_REPORT_NOT_RUN_REASONS = [
  'live-prerequisites-unavailable',
  'held-out-material-unavailable',
  'held-out-isolation-unavailable',
  'budget-exhaustion-controlled-only',
  'invalid-input',
  'runtime-unavailable',
  'artifact-policy-unavailable',
] as const;

export function validateTurnUsage(
  input: unknown,
  requireValue: (v: unknown) => asserts v,
  objectFn: (v: unknown, keys: readonly string[]) => Record<string, unknown>,
  integerFn: (v: unknown, positive?: boolean) => number,
): QuestionTurnUsageV1 {
  const item = objectFn(input, ['status', 'calls', 'inputTokens', 'outputTokens']);
  requireValue(item['status'] === 'complete');
  const calls = integerFn(item['calls'], true);
  const inputTokens = integerFn(item['inputTokens'], false);
  const outputTokens = integerFn(item['outputTokens'], false);
  requireValue(Number.isSafeInteger(inputTokens + outputTokens));
  return Object.freeze({ status: 'complete' as const, calls, inputTokens, outputTokens });
}

export function validateHeldOutBinding(
  input: unknown,
  requireValue: (v: unknown) => asserts v,
  objectFn: (v: unknown, keys: readonly string[]) => Record<string, unknown>,
  digestFn: (v: unknown) => string,
  integerFn: (v: unknown, positive?: boolean) => number,
): QuestionHeldOutBindingV1 {
  const item = objectFn(input, ['storageBoundary', 'sourceDigest', 'caseCount']);
  requireValue(item['storageBoundary'] === 'off-repo-off-target');
  const sourceDigest = digestFn(item['sourceDigest']);
  const caseCount = integerFn(item['caseCount'], true);
  requireValue(caseCount >= 9);
  return Object.freeze({ storageBoundary: 'off-repo-off-target' as const, sourceDigest, caseCount });
}
