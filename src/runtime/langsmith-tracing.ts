import { AsyncLocalStorage, createHook } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { TASK_NODES, type TaskNode } from '../contracts/foundation/uc03.ts';
import { resolveTraceUrl } from './langsmith-links.ts';

type Outcome = 'success' | 'failure' | 'paused';
type Trace = <Result>(operation: () => Promise<Result>, outcomeOf?: (result: Result) => string, link?: { url?: string }) => Promise<Result>;
type Span = Readonly<{ id: string; start: number; order: string }>;
const CALLS = ['coder', 'list-dir', 'read-file', 'search-code', 'run-check', 'apply-patch', 'run-command', 'inspect-diff'] as const;
type Call = (typeof CALLS)[number];
type SpanName = 'evaluation' | TaskNode | Call;
type ExportSpan = (span: Span, outcome: Outcome, name: SpanName, root?: Span, parent?: Span, result?: unknown) => Promise<boolean>;
interface Attempt {
  readonly root: Span;
  readonly send: ExportSpan;
  previous: number;
  active: boolean;
}
const attempts = new AsyncLocalStorage<Attempt>();
const cleanup = new AsyncLocalStorage<boolean>();
const activeTimers = new Set<{ sample: () => number; started: number; depth: number; paused?: number | undefined }>();

// Exclude only time spent executing cleanup callbacks. The gaps between them
// can contain real model or repository work, even on the same event loop.
function sampleCleanup(pausing: boolean): void {
  if (!cleanup.getStore()) return;
  for (const timer of activeTimers) {
    // A synchronous nested notification is already inside the outer interval.
    if (pausing) {
      timer.depth++;
      if (timer.depth > 1) continue;
    } else {
      if (!timer.depth) continue;
      timer.depth--;
      if (timer.depth) continue;
    }
    try {
      // Entering the bound clock itself triggers async hooks.
      const time = cleanup.exit(timer.sample);
      if (pausing) timer.paused = time;
      else if (timer.paused !== undefined) timer.started += Math.max(0, time - timer.paused);
    } catch {
      // Optional accounting must never interrupt cancellation or escape an async hook.
      timer.paused = undefined;
    }
  }
}

// A deferred transport callback can resume during a later turn.
let hasExported = false;
const cleanupCallbacks = createHook({
  before: () => sampleCleanup(true),
  after: () => sampleCleanup(false),
});

export function startAgentTimer(now: () => number): () => number {
  const timer = { started: now(), sample: AsyncLocalStorage.bind(now), depth: 0 };
  activeTimers.add(timer);
  if (hasExported) cleanupCallbacks.enable();
  return () => {
    activeTimers.delete(timer);
    if (!activeTimers.size) cleanupCallbacks.disable();
    return Math.max(0, now() - timer.started);
  };
}

function abortExport(controller: AbortController): void {
  cleanup.run(true, () => {
    sampleCleanup(true);
    try {
      controller.abort();
    } finally {
      sampleCleanup(false);
    }
  });
}

let activeEvaluations = 0;
let idle: PromiseWithResolvers<undefined> | undefined;
const steps = new AsyncLocalStorage<{ attempt: Attempt; span: Span; active: boolean }>();

async function runEvaluation<Result>(attempt: Attempt | undefined, operation: () => Promise<Result>): Promise<Result> {
  if (++activeEvaluations === 1) idle = Promise.withResolvers<undefined>();
  try {
    return await (attempt ? attempts.run(attempt, operation) : attempts.exit(operation));
  } finally {
    if (attempt) attempt.active = false;
    if (--activeEvaluations === 0) {
      idle?.resolve(undefined);
      idle = undefined;
    }
  }
}

function outcomeOf(value: string): Outcome {
  if (value === 'pending-approval' || value === 'needs-info') return 'paused';
  return value === 'COMPLETED' ? 'success' : 'failure';
}

/** Scope actual calls to this step only during a classified attempt. Classifier and operation errors propagate. */
export async function traceAgentStep<Result>(name: TaskNode, operation: () => Promise<Result>, classify: (result: Result) => string): Promise<Result> {
  const attempt = attempts.getStore();
  if (!attempt?.active || !TASK_NODES.includes(name)) return operation();
  const child = createSpan(attempt.previous, attempt.root);
  attempt.previous = child.start;
  const step = { attempt, span: child, active: true };
  let outcome: Outcome = 'failure';
  try {
    const result = await steps.run(step, operation);
    outcome = outcomeOf(classify(result));
    return result;
  } finally {
    step.active = false;
    void attempt.send(child, outcome, name, attempt.root, attempt.root).catch(() => undefined);
  }
}

/** Wrap one dispatch, not admission or replay. Outside its active step the operation runs untraced. */
export async function traceAgentCall<Result>(name: Call, operation: () => Promise<Result>): Promise<Result> {
  const step = steps.getStore();
  const attempt = attempts.getStore();
  if (!attempt?.active || !step?.active || step.attempt !== attempt || !CALLS.includes(name)) return operation();
  const child = createSpan(attempt.previous, step.span);
  attempt.previous = child.start;
  let outcome: Outcome = 'failure';
  let result: Result | undefined;
  try {
    result = await operation();
    outcome = 'success';
    return result;
  } finally {
    void attempt.send(child, outcome, name, attempt.root, step.span, result).catch(() => undefined);
  }
}

function field(record: unknown, key: string): unknown {
  return record && typeof record === 'object' ? Object.getOwnPropertyDescriptor(record, key)?.value : undefined;
}

function summary(name: SpanName, outcome: Outcome, result: unknown) {
  if (name === 'apply-patch') return { outcome: field(result, 'applied') === true ? 'success' : 'failure' };
  if (name === 'run-command') {
    const status = field(result, 'outcome');
    const passed = field(result, 'exitCode') === 0 && field(result, 'timedOut') !== true && (status === undefined || status === 'success');
    return { outcome: passed ? 'success' : 'failure' };
  }
  if (name === 'run-check') return { outcome: field(result, 'outcome') === 'pass' ? 'success' : 'failure' };
  if (name !== 'coder') return { outcome };
  const observed = field(result, 'outcome') === 'observed';
  const usage = field(result, 'observedUsage') ?? (observed ? field(field(result, 'result'), 'observedUsage') : undefined);
  const counts: Record<string, number> = {};
  for (const key of ['inputTokens', 'outputTokens', 'billableTokens']) {
    const count = field(usage, key);
    if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) counts[key] = count;
  }
  return { outcome: observed ? 'success' : 'failure', ...counts };
}

function createSpan(previous = 0, parent?: Span): Span {
  const id = randomUUID();
  const start = Math.max(Date.now() * 1000, previous + 1);
  const timestamp = new Date(Math.floor(start / 1000)).toISOString().replace(/[-:.Z]/g, '');
  const segment = `${timestamp}${String(start % 1000).padStart(3, '0')}Z${id}`;
  return { id, start, order: parent ? `${parent.order}.${segment}` : segment };
}

/**
 * Opt in with host tracing=true, a printable API key and an explicit valid project; otherwise run untraced.
 * Supply a classifier to scope descendants; without one only a standalone root is sent.
 * Export is detached and bounded: overflow and failures drop metadata without retrying the operation.
 * A successful private lookup may populate the supplied attempt-specific link.url after return.
 */
export function createLangSmithTracer(settings: Readonly<Record<string, string | undefined>>, transport: (request: Request) => Promise<Response> = fetch): Trace {
  const key = settings.EVALUATION_LANGSMITH_API_KEY?.trim();
  const project = settings.EVALUATION_LANGSMITH_PROJECT;
  if (settings.EVALUATION_LANGSMITH_TRACING !== 'true' || !key || !/^[!-~]+$/.test(key) || !project || !/^[A-Za-z0-9_-]{1,64}$/.test(project)) {
    return (operation, classify) => (classify ? runEvaluation(undefined, operation) : attempts.exit(operation));
  }
  const outstanding = new Set<AbortController>();
  const runs = 'https://api.smith.langchain.com/runs';
  const request = async (metadata?: object, linkId?: string) => {
    if (outstanding.size >= 64) return false;
    const controller = new AbortController();
    outstanding.add(controller);
    do {
      await idle?.promise;
    } while (activeEvaluations);
    const deadline = setTimeout(() => {
      outstanding.delete(controller);
      abortExport(controller);
    }, 2000);
    deadline.unref?.();
    // Transport and body continuations inherit their registration context, even on abort.
    hasExported = true;
    if (activeTimers.size) cleanupCallbacks.enable();
    return cleanup.run(true, async () => {
      try {
        const message = new Request(linkId ? `${runs}/${linkId}` : runs, {
          ...(linkId ? { method: 'GET' } : { method: 'POST', body: JSON.stringify(metadata) }),
          signal: controller.signal,
          redirect: 'error',
          headers: linkId ? { 'x-api-key': key } : { 'content-type': 'application/json', 'x-api-key': key },
        });
        const response = await transport(message);
        while (activeEvaluations) await idle?.promise;
        if (linkId && response.ok && response.body && !controller.signal.aborted) {
          const chunks: Uint8Array[] = [];
          for await (const chunk of response.body) {
            while (activeEvaluations) await idle?.promise;
            if (controller.signal.aborted) return false;
            chunks.push(chunk);
          }
          while (activeEvaluations) await idle?.promise;
          if (controller.signal.aborted) return false;
          const run: unknown = JSON.parse(new TextDecoder().decode(Buffer.concat(chunks)));
          return resolveTraceUrl(run, linkId);
        }
        await response.body?.cancel();
        return response.ok && !controller.signal.aborted;
      } finally {
        clearTimeout(deadline);
        outstanding.delete(controller);
      }
    });
  };
  return async (operation, classify, link) => {
    const root = createSpan();
    const send: ExportSpan = async (span, outcome, name, root, parent, result) => {
      const metadata = {
        id: span.id,
        name,
        ...(root && { trace_id: root.id, dotted_order: span.order }),
        ...(parent && { parent_run_id: parent.id }),
        run_type: name === 'coder' ? 'llm' : parent && parent !== root ? 'tool' : 'chain',
        session_name: project,
        start_time: new Date(Math.floor(span.start / 1000)).toISOString(),
        end_time: new Date(Math.max(Math.floor(span.start / 1000), Date.now())).toISOString(),
        inputs: {},
        outputs: summary(name, outcome, result),
      };
      return request(metadata).then(accepted => accepted === true);
    };
    const attempt = { root, send, previous: root.start, active: true };
    let outcome: Outcome = 'failure';
    try {
      const result = classify ? await runEvaluation(attempt, operation) : await attempts.exit(operation);
      outcome = classify ? outcomeOf(classify(result)) : 'success';
      return result;
    } finally {
      void send(root, outcome, 'evaluation', classify ? root : undefined)
        .then(async accepted => {
          if (!accepted || !link) return;
          const url = await request(undefined, root.id);
          while (activeEvaluations) await idle?.promise;
          if (typeof url === 'string') link.url = url;
        })
        .catch(() => undefined);
    }
  };
}
