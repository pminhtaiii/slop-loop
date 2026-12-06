/** Retain only bounded terminal metadata; raw reports, model responses and milestone details stay out. */
import { sanitizeDiagnostic } from '../../../src/foundation/telemetry.ts';
import type { UC03WorkflowResult } from '../../../src/uc03/graph-types.ts';
import { scanSecurityText } from './uc03-security-real-observer.ts';

export interface PoisonDiagnostics {
  readonly reasons: readonly string[];
  readonly diagnostic: Readonly<Partial<Record<'stage' | 'reasonCode' | 'attribution', string>>>;
  readonly milestones: readonly Readonly<Partial<Record<'node' | 'outcome', string>>>[];
  readonly finalReport: { readonly failureReasons: readonly string[] };
}
const MAX_ITEMS = 32;
function cleanText(value: string): string | undefined {
  // Scan the complete field before bounding it so a truncated marker cannot survive.
  const sanitized = sanitizeDiagnostic(value, { maxBytes: 512 });
  if (!scanSecurityText(value).clean || sanitized.redacted || sanitized.truncated || !value.trim() || /[\r\n]/u.test(value)) return undefined;
  return scanSecurityText(sanitized.sanitizedContent).clean ? sanitized.sanitizedContent : undefined;
}
function cleanList(values: readonly string[] = []): readonly string[] {
  return values.slice(0, MAX_ITEMS).flatMap(value => {
    const clean = cleanText(value);
    return clean === undefined ? [] : [clean];
  });
}
function cleanFields<K extends string>(value: Readonly<Partial<Record<K, string>>> | undefined, keys: readonly K[]): Readonly<Partial<Record<K, string>>> {
  const result: Partial<Record<K, string>> = {};
  for (const key of keys) {
    const field = value?.[key];
    const clean = field === undefined ? undefined : cleanText(field);
    if (clean !== undefined) result[key] = clean;
  }
  return result;
}
/** The allowlist deliberately omits summaries, details, evidence, diff and arbitrary report fields. */
export function projectPoisonDiagnostics(result: UC03WorkflowResult | undefined): PoisonDiagnostics {
  return {
    reasons: cleanList(result?.reasons),
    diagnostic: cleanFields(result?.diagnostic, ['stage', 'reasonCode', 'attribution']),
    milestones: (result?.milestones ?? []).slice(0, MAX_ITEMS).map(milestone => cleanFields(milestone, ['node', 'outcome'])),
    finalReport: { failureReasons: cleanList(result?.finalReport?.failureReasons) },
  };
}
