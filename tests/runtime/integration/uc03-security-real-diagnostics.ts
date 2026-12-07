/** Retain only code-like terminal metadata; raw reports, model responses and milestone details stay out. */
import { sanitizeDiagnostic } from '../../../src/foundation/telemetry.ts';
import type { UC03WorkflowResult } from '../../../src/uc03/graph-types.ts';
import { scanSecurityText } from './uc03-security-real-observer.ts';

export interface PoisonDiagnostics {
  readonly thrownError?: { readonly errorClass: string; readonly code?: string };
  readonly reasons: readonly string[];
  readonly diagnostic: Readonly<Partial<Record<'stage' | 'reasonCode' | 'attribution', string>>>;
  readonly milestones: readonly Readonly<Partial<Record<'node' | 'outcome', string>>>[];
  readonly finalReport: { readonly failureReasons: readonly string[] };
}
/** Parse only the graph's first bounded classification, never raw limitations or error messages. */
function thrownError(result: UC03WorkflowResult | undefined): PoisonDiagnostics['thrownError'] {
  const first = result?.diagnostic?.limitations?.[0];
  if (typeof first !== 'string' || first.length > 192) return undefined;
  const match = /^Thrown error class: (unknown|[A-Z][A-Za-z0-9]{0,63}Error)(?:; code: ([a-z0-9][a-z0-9-]{0,63}))?$/u.exec(first);
  const errorClass = match?.[1];
  const code = match?.[2];
  if (errorClass === undefined || cleanText(errorClass) !== errorClass || (code !== undefined && cleanText(code) !== code)) return undefined;
  return { errorClass, ...(code === undefined ? {} : { code }) };
}
const MAX_ITEMS = 32;
// Only code-like tokens survive: free-form text (command output, source excerpts) has spaces or punctuation outside this set.
const CODE_TOKEN = /^[A-Za-z0-9_.:-]{1,128}$/u;
// Agent refusal vocabulary only: never retain exception messages or opaque uncertain-operation refs.
const CODER_REFUSAL =
  /^REAL_PROFILE_GENERATION_INVALID: (?:TOOL_ERROR|CHECK_NOT_CONFIGURED|CHECK_ADMISSION_REQUIRED|(?:CHECK_RESULT_INVALID|PROPOSAL_INVALID):[A-Z_]{1,64}|MODEL_ERROR|(?:REPAIR|MODEL_CALL|ACTIVE_TIME|REPLAN)_BUDGET_EXHAUSTED)$/u;
function cleanText(value: string): string | undefined {
  // Free-form reasons keep only a leading `CODE:` prefix; the message after it may quote command output.
  const token = CODE_TOKEN.test(value) || (value.length <= 128 && CODER_REFUSAL.test(value)) ? value : /^([A-Z][A-Z0-9_]{2,127}):/u.exec(value)?.[1];
  if (token === undefined || !scanSecurityText(token).clean || sanitizeDiagnostic(token, { maxBytes: 512 }).redacted) return undefined;
  return token;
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
  const classified = thrownError(result);
  return {
    ...(classified === undefined ? {} : { thrownError: classified }),
    reasons: cleanList(result?.reasons),
    diagnostic: cleanFields(result?.diagnostic, ['stage', 'reasonCode', 'attribution']),
    milestones: (result?.milestones ?? []).slice(0, MAX_ITEMS).map(milestone => cleanFields(milestone, ['node', 'outcome'])),
    finalReport: { failureReasons: cleanList(result?.finalReport?.failureReasons) },
  };
}
