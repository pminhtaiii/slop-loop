import { AsyncLocalStorage, AsyncResource, createHook, executionAsyncResource } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { promiseHooks } from 'node:v8';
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
const activeTimers = new Set<{ sample: () => number; started: number; paused?: number | undefined }>();
interface Transport {
  active: boolean;
}
interface TransportScope {
  transport: Transport;
  callback: number | Promise<unknown> | undefined;
  previous: TransportScope | undefined;
  aborting: boolean;
}
interface Settlement {
  transport?: Transport;
}
const transportResources = new WeakMap<object, Transport>();
const transportPromises = new WeakMap<Promise<unknown>, Transport>();
const pendingSettlements = new WeakMap<Promise<unknown>, Settlement>();
const reactionSources = new WeakMap<Promise<unknown>, Settlement>();
let transportScope: TransportScope | undefined;

function sampleCleanup(pausing: boolean): void {
  for (const timer of activeTimers) {
    try {
      const time = timer.sample();
      if (pausing) timer.paused = time;
      else if (timer.paused !== undefined) timer.started += Math.max(0, time - timer.paused);
    } catch {
      // Optional accounting must never interrupt cancellation or escape an async hook.
      timer.paused = undefined;
    }
  }
}

function enterTransport(transport: Transport, callback?: number | Promise<unknown>, aborting = false): TransportScope {
  const previous = transportScope;
  const scope = { transport, callback, previous, aborting };
  transportScope = scope;
  if (!previous) sampleCleanup(true);
  return scope;
}

function leaveTransport(scope: TransportScope): void {
  if (!scope.previous) sampleCleanup(false);
  transportScope = scope.previous;
}

const cleanupCallbacks = createHook({
  init(_id, type, _trigger, resource) {
    // Manually entered resources, such as shared emitters, run in their caller's transport scope.
    if (type !== 'PROMISE' && !(resource instanceof AsyncResource) && transportScope?.transport.active) transportResources.set(resource, transportScope.transport);
  },
  before(id) {
    const transport = transportResources.get(executionAsyncResource());
    if (transport?.active) enterTransport(transport, id);
  },
  after(id) {
    if (transportScope?.callback === id) leaveTransport(transportScope);
  },
});

// Observe registration before the first request: abort can resolve a promise
// whose worker was already waiting. Share only its settlement token with
// pre-registered reactions, without retaining the promise or its ancestry.
promiseHooks.createHook({
  init(promise, parent) {
    if (transportScope?.transport.active) transportPromises.set(promise, transportScope.transport);
    if (!parent) return;
    const pending = pendingSettlements.get(parent);
    const source = pending ?? {};
    if (!pending) pendingSettlements.set(parent, source);
    reactionSources.set(promise, source);
  },
  settled(promise) {
    const source = pendingSettlements.get(promise);
    if (!source) return;
    pendingSettlements.delete(promise);
    // Seed workers directly notified by abort, then follow callbacks they create.
    // Settlements from those workers can also wake unrelated application waiters.
    if (transportScope?.aborting) source.transport = transportScope.transport;
  },
  before(promise) {
    const registered = transportPromises.get(promise);
    const transport = registered?.active ? registered : reactionSources.get(promise)?.transport;
    if (transport?.active) enterTransport(transport, promise);
  },
  after(promise) {
    if (transportScope?.callback === promise) leaveTransport(transportScope);
  },
});

function runTransport<T>(transport: Transport, operation: () => T, aborting = false): T {
  cleanupCallbacks.enable();
  const scope = enterTransport(transport, undefined, aborting);
  try {
    return operation();
  } finally {
    leaveTransport(scope);
  }
}

/** Invoke the returned finalizer once on every exit to release the bound request context.
 * Only the optional passive clock is sampled around transport callbacks. */
export function startAgentTimer(now: () => number, cleanupNow?: () => number): () => number {
  const started = now();
  if (!cleanupNow) return () => Math.max(0, now() - started);
  const timer = { started, sample: AsyncLocalStorage.bind(cleanupNow) };
  activeTimers.add(timer);
  return () => {
    activeTimers.delete(timer);
    return Math.max(0, now() - timer.started);
  };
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
    const transportWork: Transport = { active: true };
    const deadline = setTimeout(() => {
      outstanding.delete(controller);
      // Queued abort callbacks can outlive the request's finalizer.
      runTransport({ active: true }, () => controller.abort(), true);
    }, 2000);
    deadline.unref?.();
    return runTransport(transportWork, async () => {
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
        transportWork.active = false;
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
