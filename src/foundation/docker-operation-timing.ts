/** Opt-in diagnostics. Only fixed labels, check ordinals and monotonic timings leave the process context. */
import { AsyncLocalStorage } from 'node:async_hooks';
import { channel } from 'node:diagnostics_channel';

type Phase = 'baseline' | 'verify';
type Operation = 'snapshot' | 'validation' | 'volume' | 'helper' | 'execution' | 'cleanup' | 'materialize' | 'create' | 'start' | 'wait' | 'inspect' | 'rm';
const checks = new AsyncLocalStorage<{ phase: Phase; check: number }>();
const stream = channel('slop-loop.docker.operation');

export async function inDockerCheck<T>(phase: Phase, check: number, run: () => T | Promise<T>): Promise<T> {
  return checks.run({ phase, check }, run);
}

export async function timeDocker<T>(operation: Operation, run: () => T | Promise<T>): Promise<T> {
  const context = checks.getStore();
  if (!context || !stream.hasSubscribers) return run();
  const startMs = performance.now();
  let outcome = 'failure';
  try {
    const result = await run();
    outcome = 'success';
    if (result === null) outcome = 'failure';
    else if (typeof result === 'object') {
      if ('timedOut' in result && result.timedOut === true) outcome = 'timeout';
      else if (('exitCode' in result && result.exitCode !== 0) || ('cancelled' in result && result.cancelled === true)) outcome = 'failure';
    }
    return result;
  } catch (error) {
    if (error instanceof Error && /^(SNAPSHOT_READ_TIMEOUT|TIMEOUT)\b/u.test(error.message)) outcome = 'timeout';
    throw error;
  } finally {
    stream.publish({ ...context, operation, startMs, durationMs: performance.now() - startMs, outcome });
  }
}

export function beginValidation() {
  const context = checks.getStore();
  const startMs = performance.now();
  return (success: boolean) => {
    if (context && stream.hasSubscribers) stream.publish({ ...context, operation: 'validation', startMs, durationMs: performance.now() - startMs, outcome: success ? 'success' : 'failure' });
  };
}

interface Interval {
  readonly startMs: number;
  readonly durationMs: number;
}

/** Clip to one monotonic window. Overlaps count once, with approval then model waits taking precedence. */
export function reconcileDockerTime(start: number, end: number, docker: readonly Interval[], approvals: readonly Interval[], models: readonly Interval[]) {
  const covered = (spans: readonly Interval[]) => {
    let cursor = start,
      total = 0;
    for (const span of [...spans].sort((a, b) => a.startMs - b.startMs)) {
      const right = Math.min(end, span.startMs + span.durationMs);
      total += Math.max(0, right - Math.max(cursor, span.startMs));
      cursor = Math.max(cursor, right);
    }
    return total;
  };
  const approvalMs = covered(approvals);
  const waits = covered([...approvals, ...models]);
  const measured = covered([...approvals, ...models, ...docker]);
  return { dockerMs: measured - waits, approvalMs, modelMs: waits - approvalMs, unmeasuredMs: end - start - measured };
}
