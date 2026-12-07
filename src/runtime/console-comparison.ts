import { compareWorkflowEvaluations } from '../../eval/uc03/compare.ts';
import type { ConsoleComparisonPort, ConsoleComparisonRequest, ConsoleWorkflowReportLookup } from './console-server.ts';
import { ID } from './evaluation-service.ts';

const COMPARISON_KEYS: readonly string[] = ['idempotencyKey', 'baselineId', 'candidateId', 'policy'];
const COMPARISON_POLICIES: ReadonlySet<string> = new Set(['guarded', 'strict']);

function safeId(value: string | undefined): string | undefined {
  return value !== undefined && ID.test(value) ? value : undefined;
}

/** Exact key set, bounded key and safe ids; anything else leaves the port uncalled. */
export function comparisonRequest(body: Record<string, unknown>): ConsoleComparisonRequest | undefined {
  const keys = Object.keys(body);
  if (keys.length !== COMPARISON_KEYS.length || !COMPARISON_KEYS.every(key => Object.hasOwn(body, key))) return undefined;
  const { idempotencyKey, baselineId, candidateId, policy } = body;
  if (typeof idempotencyKey !== 'string' || idempotencyKey.length === 0 || idempotencyKey.length > 128) return undefined;
  const baseline = safeId(typeof baselineId === 'string' ? baselineId : undefined);
  const candidate = safeId(typeof candidateId === 'string' ? candidateId : undefined);
  if (baseline === undefined || candidate === undefined || typeof policy !== 'string' || !COMPARISON_POLICIES.has(policy)) return undefined;
  return { idempotencyKey, baselineId: baseline, candidateId: candidate, policy: policy as ConsoleComparisonRequest['policy'] };
}

export function storedWorkflowComparison(lookup: ConsoleWorkflowReportLookup): ConsoleComparisonPort {
  return {
    async compare(request) {
      let baseline: unknown | null | undefined;
      let candidate: unknown | null | undefined;
      try {
        [baseline, candidate] = await Promise.all([lookup.getWorkflowReport(request.baselineId), lookup.getWorkflowReport(request.candidateId)]);
      } catch {
        return { ok: false, status: 'blocked', reasonCode: 'WORKFLOW_REPORT_LOOKUP_UNAVAILABLE' };
      }
      if (baseline == null || candidate == null) return { ok: false, status: 'not-found', reasonCode: 'WORKFLOW_REPORT_NOT_FOUND' };
      try {
        return {
          ok: true,
          value: compareWorkflowEvaluations(baseline, candidate, { strictSameConfig: request.policy === 'strict' }),
        };
      } catch {
        return { ok: false, status: 'invalid-input', reasonCode: 'INVALID_WORKFLOW_REPORT' };
      }
    },
  };
}
