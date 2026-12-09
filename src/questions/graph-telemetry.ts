/** Cumulative per-run model telemetry across all investigation calls without altering QuestionResultV1. */
import type { QuestionInvestigationRun, QuestionInvestigationTurnUsageV1 } from './graph-types.ts';
import type { QuestionModelOutcomeV1 } from './model-types.ts';

export interface QuestionRunTelemetryAccumulator {
  record(outcome: QuestionModelOutcomeV1): void;
  recordIncomplete(rateLimitWaitMs?: number): void;
  project(): Pick<QuestionInvestigationRun, 'turnUsage' | 'rateLimitWaitMs'>;
}

export function createQuestionRunTelemetry(): QuestionRunTelemetryAccumulator {
  let allComplete = true;
  let calls = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let rateLimitWaitMs = 0;

  return {
    record(outcome) {
      if (typeof outcome.rateLimitWaitMs === 'number' && Number.isSafeInteger(outcome.rateLimitWaitMs) && outcome.rateLimitWaitMs > 0) {
        rateLimitWaitMs += outcome.rateLimitWaitMs;
      }
      if (outcome.usage.status === 'complete') {
        calls += 1;
        inputTokens += outcome.usage.inputTokens;
        outputTokens += outcome.usage.outputTokens;
      } else {
        allComplete = false;
      }
    },
    recordIncomplete(waitMs = 0) {
      allComplete = false;
      if (Number.isSafeInteger(waitMs) && waitMs > 0) rateLimitWaitMs += waitMs;
    },
    project() {
      const turnUsage: QuestionInvestigationTurnUsageV1 | undefined = calls > 0 && allComplete ? Object.freeze({ status: 'complete', calls, inputTokens, outputTokens }) : undefined;
      return {
        ...(turnUsage ? { turnUsage } : {}),
        ...(rateLimitWaitMs > 0 ? { rateLimitWaitMs } : {}),
      };
    },
  };
}
