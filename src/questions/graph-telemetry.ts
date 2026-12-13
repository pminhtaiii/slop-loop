/** Cumulative per-run model telemetry across all investigation calls without altering QuestionResultV1. */
import type { QuestionInvestigationRun, QuestionInvestigationTurnUsageV1 } from './graph-types.ts';
import type { QuestionRepositoryOperationControl } from '../foundation/repository-types.ts';
import { withRetrievalControl } from './retrieval-control.ts';
import type { QuestionModelOutcomeV1, QuestionModelContextV1 } from './model-types.ts';

type Dispatch<T> = (context: QuestionModelContextV1, signal: AbortSignal, deadline: number) => Promise<QuestionModelOutcomeV1<T>>;
export interface QuestionRunTelemetryAccumulator {
  invoke<T>(dispatch: Dispatch<T>, context: QuestionModelContextV1, control: QuestionRepositoryOperationControl): Promise<QuestionModelOutcomeV1<T>>;
  record(outcome: QuestionModelOutcomeV1<unknown>): void;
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
    async invoke<T>(dispatch: Dispatch<T>, context: QuestionModelContextV1, control: QuestionRepositoryOperationControl) {
      const response = await withRetrievalControl<QuestionModelOutcomeV1<T>>(
        control,
        bounded => dispatch(context, bounded.signal, bounded.deadlineEpochMs),
        failure => ({
          status: 'stopped',
          reasonCode: failure.reasonCode === 'deadline' ? 'elapsed-deadline' : 'cancelled',
          usage: { status: 'unknown', reasonCode: failure.reasonCode === 'deadline' ? 'timeout' : 'cancelled' },
        }),
      );
      this.record(response);
      return response;
    },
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
