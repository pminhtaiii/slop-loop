/** Per-operator Studio operations. Only fixed observations enter replay, never owner content. */
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isSafeStorageId } from '../persistence/store.ts';

interface Recovery {
  workflow: 'UC-04';
  taskId: string;
  action: 'inspect' | 'pause' | 'resume' | 'compact';
  version?: string;
}
interface Review {
  workflow: 'UC-06';
  taskId: string;
  action: 'review';
  version: string;
}
type Command = Recovery | Review;
interface View {
  summary: string;
  details: readonly string[];
  version: string;
  actions: readonly string[];
  failed?: boolean;
}
export interface StudioOwners {
  recovery(input: Recovery): Promise<View>;
  review(input: Review): Promise<View>;
}
interface Operation {
  id: string;
  input: Command;
  frames: string[];
  readers: Set<ServerResponse>;
  finished?: number;
  view?: View;
}

function json(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(data));
}

async function command(req: IncomingMessage): Promise<Command | undefined> {
  let body = '';
  req.setEncoding('utf8');
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 4096) return;
  }
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !['workflow', 'taskId', 'action', 'version'].includes(k))) return;
  const { workflow, taskId, action, version } = value as Record<string, unknown>;
  if (typeof taskId !== 'string' || !isSafeStorageId(taskId)) return;
  if (workflow === 'UC-04' && action === 'inspect' && version === undefined) return { workflow, taskId, action };
  if (typeof version !== 'string' || !/^[a-zA-Z0-9._:-]{1,256}$/u.test(version)) return;
  if (workflow === 'UC-06' && action === 'review') return { workflow, taskId, action, version };
  if (workflow === 'UC-04' && (action === 'pause' || action === 'resume' || action === 'compact')) return { workflow, taskId, action, version };
  return;
}

function send(res: ServerResponse, frame: string) {
  if (!res.write(frame)) res.destroy();
}

// Three bounded frames at most per operation. A result is a separate authorized read.
function emit(op: Operation, kind: 'started' | 'progress' | 'completed' | 'failed') {
  const sequence = op.frames.length + 1;
  const frame = 'id: ' + sequence + '\ndata: ' + JSON.stringify({ activityId: op.id, sequence, workflow: op.input.workflow, kind }) + '\n\n';
  op.frames.push(frame);
  for (const reader of op.readers) {
    send(reader, frame);
    if (op.finished !== undefined) reader.end();
  }
}

function subscribe(op: Operation, res: ServerResponse, cursor: string) {
  if (!/^(0|[1-9]\d*)$/u.test(cursor) || Number(cursor) > op.frames.length) return json(res, 400, { error: 'Invalid cursor' });
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  for (const frame of op.frames.slice(Number(cursor))) send(res, frame);
  if (op.finished !== undefined || res.destroyed) {
    res.end();
    return;
  }
  op.readers.add(res);
  const heartbeat = setInterval(() => send(res, ': heartbeat\n\n'), 15000);
  res.once('close', () => {
    clearInterval(heartbeat);
    op.readers.delete(res);
  });
}

const unavailable = { summary: 'Outcome unknown. Inspect current state before trying again.', details: [], actions: [], version: '', failed: true };

export function createStudioActivity(owners: StudioOwners, timeoutMs: number, now = Date.now): { handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<void>; close(): void } {
  const operations = new Map<string, Operation>();
  // Timing out detaches observation only. The owner may still complete the command.
  async function observe(pending: Promise<View>): Promise<View> {
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<View>(resolve => {
      timer = setTimeout(() => resolve(unavailable), timeoutMs);
    });
    try {
      return await Promise.race([pending, deadline]);
    } finally {
      clearTimeout(timer);
    }
  }
  async function dispatch(op: Operation) {
    const input = op.input;
    try {
      const pending = input.workflow === 'UC-04' ? owners.recovery(input) : owners.review(input);
      emit(op, 'progress');
      op.view = await observe(pending);
    } catch {
      op.view = unavailable;
    }
    op.finished = now();
    emit(op, op.view.failed ? 'failed' : 'completed');
  }
  async function handle(req: IncomingMessage, res: ServerResponse, path: string) {
    const input = path === '/api/studio' && req.method === 'POST' ? await command(req) : undefined;
    const finished = [...operations.values()].filter(op => op.finished !== undefined).sort((a, b) => Number(a.finished) - Number(b.finished));
    for (const op of finished) if (now() - Number(op.finished) >= 900000) operations.delete(op.id);
    if (path === '/api/studio') {
      if (!input) return json(res, 400, { error: 'Invalid selection' });
      if ([...operations.values()].some(op => op.finished === undefined && op.input.workflow === input.workflow && op.input.taskId === input.taskId))
        return json(res, 409, { error: 'Operation pending' });
      if (operations.size >= 64 && finished[0]) operations.delete(finished[0].id);
      if (operations.size >= 64) return json(res, 503, { error: 'Busy' });
      const op: Operation = { id: randomUUID(), input, frames: [], readers: new Set() };
      operations.set(op.id, op);
      emit(op, 'started');
      json(res, 202, { activityId: op.id });
      void dispatch(op);
      return;
    }
    const match = /^\/api\/activity\/([a-f0-9-]+)(\/result)?$/u.exec(path);
    const op = operations.get(match?.[1] ?? '');
    if (!op || req.method !== 'GET') return json(res, 404, { error: 'History unavailable' });
    const cursor = req.headers['last-event-id'] ?? '0';
    if (typeof cursor !== 'string') return json(res, 400, { error: 'Invalid cursor' });
    if (!match?.[2]) return subscribe(op, res, cursor);
    if (!op.view) return json(res, 409, { error: 'Operation pending' });
    if (op.view.failed) return json(res, 200, op.view);
    if (op.input.workflow === 'UC-06') return json(res, 200, await observe(owners.review(op.input)));
    const current = await observe(owners.recovery({ workflow: 'UC-04', taskId: op.input.taskId, action: 'inspect' }));
    // A compact summary belongs only to the inspected version. Never replay its command.
    const compact = op.input.action === 'compact' && !current.failed && current.version === op.view.version;
    return json(res, 200, compact ? { ...current, details: op.view.details } : current);
  }
  return {
    handle,
    close() {
      for (const op of operations.values()) for (const res of op.readers) res.end();
    },
  };
}
