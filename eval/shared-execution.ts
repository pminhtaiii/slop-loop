import type { Json } from '../src/uc01/contracts.ts';
import { fail } from './shared-validation.ts';
import type * as ST from './shared-types.ts';
import { gradeSharedEvaluation as grade } from './shared-grading.ts';

export const freeze = <T>(v: T): T => {
  if (v && typeof v === 'object' && !(v instanceof AbortSignal)) {
    for (const item of Object.values(v)) freeze(item);
    Object.freeze(v);
  }
  return v;
};

export const snapshot = <T>(v: T): T => freeze(structuredClone(v));

export async function timed<T>(operation: (signal: AbortSignal, canContinue: () => boolean) => Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  const controller = new AbortController();
  const deadline = performance.now() + timeoutMs;
  try {
    return await Promise.race([
      operation(controller.signal, () => !expired && !controller.signal.aborted && performance.now() < deadline),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          expired = true;
          controller.abort();
          reject(new Error('Evaluation deadline'));
        }, timeoutMs);
      }),
    ]);
  } finally {
    expired = true;
    controller.abort();
    if (timer) clearTimeout(timer);
  }
}

export type TimedExecutionResult =
  | (ST.SharedGrade & { readonly reasonCode: 'criteria-satisfied' | 'criteria-violation'; readonly durationMs: number })
  | { readonly status: 'error'; readonly reasonCode: 'execution-or-grading-error'; readonly durationMs: number };

export async function runTimedExecution(
  handler: ST.EvaluationCallbacks | ST.EvaluationCallbacksV2,
  payload: unknown,
  baseContext: Omit<ST.SharedExecutionContextV2, 'signal'>,
  caseId: string,
  registration: ST.RegisteredEvaluation,
  timeoutMs: number,
  oraclePins: WeakMap<ST.RegisteredEvaluation, Readonly<Record<string, string>>>,
): Promise<TimedExecutionResult> {
  const started = performance.now();
  try {
    const graded = await timed(async (signal, canContinue) => {
      const ctx = Object.freeze({ ...freeze({ ...baseContext }), signal }) as ST.SharedExecutionContextV2;
      const observed = await (handler.execute as (p: Json, c: ST.SharedExecutionContextV2) => Promise<unknown>)(snapshot(payload as Json), ctx);
      if (!canContinue()) throw new Error('Evaluation deadline');
      const g = await handler.grade(caseId, observed);
      if (!canContinue()) throw new Error('Evaluation deadline');
      const validated = grade(g);
      const expectedDigest = oraclePins.get(registration)?.[caseId];
      if (expectedDigest !== undefined && validated.oracleDigest !== expectedDigest) fail();
      return validated;
    }, timeoutMs);
    return { ...graded, reasonCode: graded.status === 'pass' ? 'criteria-satisfied' : 'criteria-violation', durationMs: performance.now() - started };
  } catch {
    return { status: 'error' as const, reasonCode: 'execution-or-grading-error', durationMs: performance.now() - started };
  }
}
