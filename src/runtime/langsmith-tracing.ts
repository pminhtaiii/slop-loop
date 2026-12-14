import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { TASK_NODES, type TaskNode } from '../contracts/foundation/uc03.ts';

type Outcome = 'success' | 'failure' | 'paused';
type Trace = <Result>(operation: () => Promise<Result>, outcomeOf?: (result: Result) => string) => Promise<Result>;
type Span = Readonly<{ id: string; start: number; order: string }>;
const CALLS = ['coder', 'list-dir', 'read-file', 'search-code', 'run-check', 'apply-patch', 'run-command', 'inspect-diff'] as const;
type Call = (typeof CALLS)[number];
type SpanName = 'evaluation' | TaskNode | Call;
type ExportSpan = (span: Span, outcome: Outcome, name: SpanName, root?: Span, parent?: Span, result?: unknown) => Promise<void>;
interface Attempt {
  readonly root: Span;
  readonly send: ExportSpan;
  previous: number;
  active: boolean;
}
const attempts = new AsyncLocalStorage<Attempt>();
const steps = new AsyncLocalStorage<{ attempt: Attempt; span: Span; active: boolean }>();

function outcomeOf(value: string): Outcome {
  if (value === 'pending-approval' || value === 'needs-info') return 'paused';
  return value === 'COMPLETED' ? 'success' : 'failure';
}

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

export function createLangSmithTracer(settings: Readonly<Record<string, string | undefined>>, transport: (request: Request) => Promise<Response> = fetch): Trace {
  const key = settings.EVALUATION_LANGSMITH_API_KEY?.trim();
  const project = settings.EVALUATION_LANGSMITH_PROJECT;
  if (settings.EVALUATION_LANGSMITH_TRACING !== 'true' || !key || !/^[!-~]+$/.test(key) || !project || !/^[A-Za-z0-9_-]{1,64}$/.test(project)) {
    return operation => attempts.exit(operation);
  }
  const outstanding = new Set<AbortController>();
  const send: ExportSpan = async (span, outcome, name, root, parent, result) => {
    if (outstanding.size >= 64) return;
    const controller = new AbortController();
    const request = new Request('https://api.smith.langchain.com/runs', {
      signal: controller.signal,
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json', 'x-api-key': key },
      body: JSON.stringify({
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
      }),
    });
    const deadline = setTimeout(() => {
      outstanding.delete(controller);
      controller.abort();
    }, 2000);
    deadline.unref?.();
    outstanding.add(controller);
    try {
      const response = await transport(request);
      await response.body?.cancel();
    } finally {
      clearTimeout(deadline);
      outstanding.delete(controller);
    }
  };

  return async (operation, classify) => {
    const root = createSpan();
    const attempt = { root, send, previous: root.start, active: true };
    let outcome: Outcome = 'failure';
    try {
      const result = classify ? await attempts.run(attempt, operation) : await operation();
      outcome = classify ? outcomeOf(classify(result)) : 'success';
      return result;
    } finally {
      attempt.active = false;
      void send(root, outcome, 'evaluation', classify ? root : undefined).catch(() => undefined);
    }
  };
}
