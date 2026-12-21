/** Operator-side scorecard only. Never feed the expected cases or independent checks into Studio. */
import type { PilotBudget } from './issue-pilot-budget.ts';
import { isObj } from './workspace-ui-repair-request.ts';
const expected = { pricing: 'question', 'double-discount': 'repair-candidate', checkout: 'assessment', 'checkout-resolved': 'question', withdrawn: 'assessment', unsupported: 'unsupported' } as const;
export type CaseId = keyof typeof expected;
type Call = ReturnType<PilotBudget['snapshot']>['entries'][number];
export interface Attempt {
  readonly id: CaseId;
  readonly attempt: string;
  readonly result: unknown;
  readonly elapsedMs: number;
  readonly repairStarts: number;
  readonly writes: number;
  readonly calls: readonly Call[];
  /** External owner and independent oracle checks for this attempt. Missing observations cannot count as a live pass. */
  readonly evidence?: {
    readonly citationsInspected?: boolean;
    readonly ownerCompleted?: boolean;
    readonly failedBefore?: boolean;
    readonly passedAfter?: boolean;
    readonly regressionsPassed?: boolean;
    readonly sameChecks?: boolean;
  };
}
function spans(result: Record<string, unknown>) {
  const sources = result['sources'];
  if (!Array.isArray(sources)) return false;
  return Object.entries({ 'orders.py': 10, 'pricing.py': 5, 'discounts.py': 2 }).every(([path, line]) =>
    sources.some((source: unknown) => {
      if (!isObj(source) || typeof source['label'] !== 'string' || typeof source['excerpt'] !== 'string') return false;
      const range = /^([a-z]+\.py):(\d+)–(\d+)$/u.exec(source['label']);
      return range?.[1] === path && Number(range[2]) > 0 && Number(range[2]) <= line && line <= Number(range[3]) && Boolean(source['excerpt'].trim());
    }),
  );
}
const count = (n: number) => (Number.isSafeInteger(n) && n >= 0 ? n : null);
function measure(row: Attempt) {
  const { id, evidence: e } = row;
  if (!Object.hasOwn(expected, id)) throw Error('unknown pilot case');
  const r = isObj(row.result) ? row.result : {};
  const message = r['message'];
  const withdrawal = message === 'Request withdrawn. No further action.';
  const observed =
    message === 'Repository answer'
      ? 'question'
      : message === 'Completed' || message === 'Opt in to local repair'
        ? 'repair-candidate'
        : message === 'Unsupported request.'
          ? 'unsupported'
          : message === 'Partial findings' || withdrawal
            ? 'assessment'
            : 'blocked';
  const prompted = typeof r['question'] === 'string' && Boolean(r['question'].trim());
  const unnecessary = prompted && id !== 'checkout';
  const falseRepairs = id === 'double-discount' ? 0 : row.repairStarts;
  const verified =
    id === 'double-discount'
      ? message === 'Completed' && row.repairStarts === 1 && e?.ownerCompleted === true && e.failedBefore === true && e.passedAfter === true && e.regressionsPassed === true && e.sameChecks === true
      : id === 'withdrawn'
        ? withdrawal
        : id === 'unsupported'
          ? true
          : spans(r) && e?.citationsInspected === true && (id !== 'checkout' || prompted);
  const calls = row.calls.map(c => ({
    model: /^[a-zA-Z0-9_.\/-]{1,100}$/u.test(c.model) ? c.model : 'unknown',
    input: c.usage === 'unknown' ? null : count(c.usage.input),
    output: c.usage === 'unknown' ? null : count(c.usage.output),
    chargedMicroUsd: c.chargedMicroUsd === null ? null : count(c.chargedMicroUsd),
    reservedMicroUsd: count(c.reservedMicroUsd),
  }));
  const metered =
    (id === 'withdrawn' ? calls.length === 0 : calls.some(c => c.model === 'gemini-decision-2') && (id === 'unsupported' || calls.some(c => c.model !== 'gemini-decision-2'))) &&
    calls.every(c => c.model !== 'unknown' && c.chargedMicroUsd === 0 && c.input !== null && c.output !== null);
  const passed = verified && observed === expected[id] && !unnecessary && falseRepairs === 0 && row.writes === 0 && metered && count(row.elapsedMs) !== null;
  return { id, expected: expected[id], observed, unnecessary, falseRepairs: count(falseRepairs), writes: count(row.writes), elapsedMs: count(row.elapsedMs), calls, passed };
}
/** Pass each actual attempt, including refusals. The trusted operator binds fresh IDs and independent evidence. */
export function summarizePilot(tier: 'live' | 'controlled', revision: string, attempts: readonly Attempt[]): ReturnType<typeof score> {
  if (!/^[a-f0-9]{40}$/u.test(revision) || (tier !== 'live' && tier !== 'controlled')) throw Error('pilot identity');
  return score(tier, revision, attempts);
}
function score(tier: 'live' | 'controlled', revision: string, attempts: readonly Attempt[]) {
  const rows = attempts.map(measure);
  const complete = Object.keys(expected).every(id => rows.filter(r => r.id === id && r.passed).length >= (id === 'pricing' || id === 'double-discount' ? 2 : 1));
  const fresh = new Set(attempts.map(a => a.attempt)).size === rows.length && attempts.every(a => typeof a.attempt === 'string' && a.attempt.trim());
  return {
    tier,
    revision,
    total: rows.length,
    falseRepairs: rows.reduce((n, r) => n + (r.falseRepairs ?? 0), 0),
    unnecessaryPrompts: rows.filter(r => r.unnecessary).length,
    modelCalls: rows.reduce((n, r) => n + r.calls.length, 0),
    rows,
    ready: tier === 'live' && complete && fresh && rows.every(r => r.passed),
  };
}
