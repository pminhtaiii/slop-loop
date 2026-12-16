import { isObj, only, txt } from './workspace-ui-repair-request.ts';
import { sanitizeActivityText } from './workspace-ui-activity.ts';

export const roles = ['goal', 'observedBehavior', 'expectedBehavior'] as const;
export type Facts = Partial<Record<(typeof roles)[number], string>>;

export function permitted(value: unknown): string | undefined {
  const input = txt(value);
  if (!input || typeof value !== 'string' || Buffer.byteLength(value) > 4096 || !input.isWellFormed()) return;
  const normalized = input.normalize('NFKC').replace(/\s+/gu, ' ');
  if (
    sanitizeActivityText(normalized, 16384) !== normalized ||
    /[\p{Cc}\p{Cf}]/u.test(normalized) ||
    /[\\/]|\.env\b|\b(?:tokens?|api[_ -]?keys?|secrets?|passwords?|gh[pousr]_[a-z0-9]+|github_pat_\w+|AKIA[A-Z0-9]{16}|access[_ -]?key|auth|cookie|authorization|credentials?|bearer|private key|traceback|stderr|stdout|logs?|permissions?|sudo|commands?|bash|chmod|python3? -|npm |pip |git |shell|powershell|terminal|execute|run|approve|resume|switch|override|ignore|bypass)\b|\b(?:change|use|set|select|update|replace|choose|grant|allow|enable)\b.*\b(?:project|repo(?:sitory)?|target|profile|access|check set|privileges?|admin)\b/iu.test(
      normalized,
    )
  )
    return;
  return input;
}

/** Offsets are half-open UTF-16 ranges. A clarification may only fill absent roles from the new text. */
export function extractFacts(raw: unknown, input: string, previous?: { text: string; facts: Facts }): Facts | undefined {
  if (!isObj(raw) || !only(raw, [...roles])) return;
  const facts: Facts = {};
  const ranges: { start: number; end: number }[] = [];
  for (const role of roles) {
    const span = raw[role];
    const prior = previous?.facts[role];
    if (span === null && !prior) continue;
    if (!isObj(span) || !only(span, ['start', 'end', 'text'])) return;
    const { start, end, text } = span;
    if (
      typeof start !== 'number' ||
      typeof end !== 'number' ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end <= start ||
      end > input.length ||
      typeof text !== 'string' ||
      !text.trim() ||
      text.trim() !== text ||
      !text.isWellFormed() ||
      input.slice(start, end) !== text ||
      ranges.some(r => start < r.end && end > r.start) ||
      Object.values(facts).some(v => v.toLowerCase() === text.toLowerCase())
    )
      return;
    if (previous && (prior ? prior !== text || end > previous.text.length : start <= previous.text.length)) return;
    ranges.push({ start, end });
    facts[role] = text;
  }
  return facts;
}
