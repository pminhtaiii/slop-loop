/**
 * Bounded, redacted workflow reasons for real-tier case records.
 *
 * Owns the projection of a non-complete graph result's `reasons` into one short fact string, so a
 * campaign row explains why a case stopped without retaining model text, paths or secrets. Input is
 * the graph result only; the output is derived text, never an authority.
 */
import { boundedText } from '../uc03/report/sanitize.ts';
import type { UC03WorkflowResult } from '../uc03/graph-types.ts';

const MAX_REASONS = 4;
const MAX_REASON_BYTES = 160;

/** Replaces quoted fragments, path-like tokens and digests, which can carry model or repository text. */
function scrub(reason: string): string {
  const plain = reason
    .replace(/(['"`])(?:(?!\1)[^\r\n])*\1/gu, '[quoted]')
    .replace(/\S*[\\/]\S*/gu, '[path]')
    .replace(/sha256:[0-9a-f]{16,}/giu, 'sha256:[digest]')
    .replace(/[^\x20-\x7e]/gu, '?')
    .replace(/\s+/gu, ' ')
    .trim();
  return boundedText(plain, MAX_REASON_BYTES);
}

/**
 * The graph's reasons for a result that neither completed nor paused for approval, joined as one
 * bounded string; `undefined` when there is nothing to explain.
 */
export function boundedCaseReasons(result: Pick<UC03WorkflowResult, 'outcome' | 'reasons'> | undefined): string | undefined {
  if (result === undefined || result.outcome === 'COMPLETED' || result.outcome === 'pending-approval') return undefined;
  const reasons = result.reasons
    .slice(0, MAX_REASONS)
    .map(scrub)
    .filter(reason => reason.length > 0);
  return reasons.length === 0 ? undefined : reasons.join(' | ');
}
