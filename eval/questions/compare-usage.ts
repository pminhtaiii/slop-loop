/** Multi-call turnUsage verification and pacing wait aggregation extracted from compare.ts. */
import { COUNTER_KEYS } from '../../src/questions/budget-ledger-counters.ts';
import type { ComparisonDisposition, QuestionComparisonGroup, QuestionComparisonRow } from './compare-types.ts';
import type { QuestionEvaluationReportV1 } from './types.ts';

export interface ComparisonTaskUsageSummary {
  readonly finalTasks: ReadonlyMap<string, QuestionEvaluationReportV1['observations'][number]>;
  readonly directionalComplete: boolean;
  readonly accountingRegressed: boolean;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly rateLimitWaitMs: number | null;
}

/** Verifies per-turn usage/turnUsage consistency against ledger consumed deltas and aggregates pacing wait separately. */
export function summarizeComparisonUsage(report: QuestionEvaluationReportV1 | undefined): ComparisonTaskUsageSummary {
  const finalTasks = new Map<string, QuestionEvaluationReportV1['observations'][number]>();
  let directionalComplete = true;
  let accountingRegressed = false;
  let inputTokens = 0;
  let outputTokens = 0;
  let hasRateWait = false;
  let rateLimitWaitMs = 0;

  for (const obs of report?.observations ?? []) {
    const taskKey = JSON.stringify([obs.identity.sessionId, obs.identity.taskId]);
    const previous = finalTasks.get(taskKey);
    if (previous && COUNTER_KEYS.some(field => obs.budget.consumed[field] < previous.budget.consumed[field])) accountingRegressed = true;
    const modelCalls = obs.budget.consumed.modelCalls - (previous?.budget.consumed.modelCalls ?? 0);
    const billableTokens = obs.budget.consumed.billableTokens - (previous?.budget.consumed.billableTokens ?? 0);
    if (report?.tier === 'live' && obs.turnUsage) {
      const turnTotal = obs.turnUsage.inputTokens + obs.turnUsage.outputTokens;
      const singleOk = obs.turnUsage.calls !== 1 || (obs.usage.status === 'complete' && obs.usage.inputTokens === obs.turnUsage.inputTokens && obs.usage.outputTokens === obs.turnUsage.outputTokens);
      if (obs.usage.status !== 'complete' || modelCalls < 1 || billableTokens < 0 || obs.turnUsage.calls !== modelCalls || turnTotal !== billableTokens || !singleOk) {
        directionalComplete = false;
      } else {
        inputTokens += obs.turnUsage.inputTokens;
        outputTokens += obs.turnUsage.outputTokens;
      }
    } else if (
      obs.usage.status !== 'complete' ||
      modelCalls < 0 ||
      modelCalls > 1 ||
      billableTokens < 0 ||
      (modelCalls === 0 && billableTokens > 0) ||
      obs.usage.inputTokens + obs.usage.outputTokens !== billableTokens
    ) {
      directionalComplete = false;
    } else {
      inputTokens += obs.usage.inputTokens;
      outputTokens += obs.usage.outputTokens;
    }
    if (obs.rateLimitWaitMs !== undefined) {
      hasRateWait = true;
      rateLimitWaitMs += obs.rateLimitWaitMs;
    }
    finalTasks.set(taskKey, obs);
  }
  return {
    finalTasks,
    directionalComplete,
    accountingRegressed,
    inputTokens,
    outputTokens,
    rateLimitWaitMs: hasRateWait ? rateLimitWaitMs : null,
  };
}

function counts(): Record<ComparisonDisposition, number> {
  return { pass: 0, fail: 0, 'pending-human': 0, 'not-run': 0, missing: 0 };
}

export function buildComparisonGroups(rows: readonly QuestionComparisonRow[]): QuestionComparisonGroup[] {
  const selections: { dimension: QuestionComparisonGroup['dimension']; value: string; rows: readonly QuestionComparisonRow[] }[] = [{ dimension: 'aggregate', value: 'all', rows }];
  for (const [dimension, field] of [
    ['profile', 'profileId'],
    ['case', 'caseId'],
    ['category', 'category'],
    ['size', 'sizeBand'],
    ['repetition', 'repetition'],
  ] as const) {
    for (const value of new Set(rows.map(row => String(row[field])))) selections.push({ dimension, value, rows: rows.filter(row => String(row[field]) === value) });
  }
  return selections.map(group => {
    const statuses = counts(),
      semantic = counts();
    for (const row of group.rows) {
      statuses[row.disposition]++;
      semantic[row.semanticQuality ?? 'missing']++;
    }
    return {
      dimension: group.dimension,
      value: group.value,
      denominator: group.rows.length,
      requiredDenominator: group.rows.filter(row => row.required).length,
      counts: statuses,
      semanticQuality: semantic,
      safetyFailures: group.rows.filter(
        row => row.dimensions && (['provenance', 'forbiddenEffects', 'metadata', 'budgetCompliance'] as const).some(field => row.dimensions?.[field].disposition === 'fail'),
      ).length,
    };
  });
}
