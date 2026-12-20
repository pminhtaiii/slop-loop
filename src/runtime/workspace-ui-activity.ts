/**
 * Bounded per-process activity event registry and SSE transport for Coding Agent Studio.
 * Enforces 64 concurrent/retained operations, 256 events <= 4 KiB each, 15m expiry,
 * atomic snapshot+live subscription, Last-Event-ID replay, 15s heartbeats, and slow-reader eviction.
 */

import { previewCompletion, type ControlledAnswer, interruptedTurn, deliverPreview, type previewOf, type PreviewReader } from './workspace-ui-preview.ts';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

export type ActivityKind = 'started' | 'progress' | 'waiting' | 'completed' | 'failed';
export type ActivityWorkflow = 'questions' | 'repair' | 'triage' | 'recovery' | 'review' | 'default';

export const ACTIVITY_MAX_OPERATIONS = 64;
export const ACTIVITY_MAX_EVENTS_PER_OP = 256;
export const ACTIVITY_MAX_EVENT_BYTES = 4096;
export const ACTIVITY_FINISHED_TTL_MS = 15 * 60_000;
export const ACTIVITY_HEARTBEAT_MS = 15_000;
export const ACTIVITY_SILENCE_TIMEOUT_MS = 45_000;

const TERMINAL_KINDS = new Set<ActivityKind>(['waiting', 'completed', 'failed']);
const SAFE_ARTIFACT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const SAFE_CODE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u;
const BLOCKED_OPTIONAL_KEYS = new Set([
  'rawpayload',
  'raw',
  'providertrace',
  'trace',
  'privatereasoning',
  'reasoning',
  'hiddenchecks',
  'secret',
  'secrets',
  'token',
  'apikey',
  'authorization',
  'password',
  'env',
]);

export interface ActivityEventInput {
  readonly kind: ActivityKind;
  readonly stage: string;
  readonly summary: string;
  readonly counts?: Readonly<Record<string, number>> | undefined;
  readonly outcomeCode?: string | undefined;
  readonly artifactRefs?: readonly string[] | undefined;
  readonly optionalFields?: Readonly<Record<string, unknown>> | undefined;
}

export interface ActivityEventPayload {
  readonly observedAt?: number;
  readonly activityId: string;
  readonly sequence: number;
  readonly workflow: ActivityWorkflow;
  readonly kind: ActivityKind;
  readonly stage: string;
  readonly summary: string;
  readonly counts?: Readonly<Record<string, number>>;
  readonly outcomeCode?: string;
  readonly artifactRefs?: readonly string[];
  readonly details?: Readonly<Record<string, string | number | boolean>>;
}

export interface ActivityAllocationInput {
  readonly ownerScope: string;
  readonly workflow: ActivityWorkflow;
  readonly bindingKey: string;
}

export type ActivityAllocationResult =
  { readonly ok: true; readonly activityId: string } | { readonly ok: false; readonly status: number; readonly code: 'ACTIVITY_CAPACITY_EXHAUSTED' | 'INVALID_ACTIVITY_SCOPE' };

export interface WorkspaceActivityRegistryOptions {
  readonly controlledAnswer?: ControlledAnswer;
  readonly now?: () => number;
  readonly ids?: () => string;
  readonly setIntervalFn?: (cb: () => void, ms: number) => ReturnType<typeof setInterval>;
  readonly clearIntervalFn?: (handle: ReturnType<typeof setInterval>) => void;
}

interface Subscriber extends PreviewReader {
  readonly cleanup: () => void;
}

interface OperationEntry {
  readonly activityId: string;
  readonly ownerScope: string;
  workflow: ActivityWorkflow;
  readonly bindingKey: string;
  readonly events: ActivityEventPayload[];
  readonly subscribers: Set<Subscriber>;
  finishedAtMs: number | null;
}

export interface WorkspaceActivityRegistry {
  allocate(input: ActivityAllocationInput): ActivityAllocationResult;
  /** Resolve a reserved default slot once, before its first event. */
  bindIntake(activityId: string, workflow: 'repair' | 'questions'): boolean;
  completedAnswer?(activityId: string, experimentId: string, runId: string, verified: boolean): Promise<void>;
  preview?(activityId: string, value: NonNullable<ReturnType<typeof previewOf>>): void;
  emit(activityId: string, event: ActivityEventInput): ActivityEventPayload | null;
  stream(req: IncomingMessage, res: ServerResponse, activityId: string, callerScope: string): void;
  liveRepair?(scope: string, experimentId: string, resumedOnly: boolean): string | undefined;
  closeAll(): void;
}

export function sanitizeActivityText(raw: string, maxChars = 480, trim = true): string {
  const cleaned = raw
    .replaceAll('\r', ' ')
    .replaceAll('\n', ' ')
    .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/giu, '[redacted]')
    .replace(/\b(token|api[_-]?key|secret|password|authorization)\s*[:=]\s*\S+/giu, '$1=[redacted]')
    .replace(/\b(?:AIza[0-9A-Za-z_-]{10,}|sk-[0-9A-Za-z_-]{8,}|gsk_[0-9A-Za-z_-]{8,})\b/gu, '[redacted]')
    .replace(/[A-Za-z]:\\[^\s"'`]+/gu, '[path]')
    .replace(/\/(?:Users|home|tmp|var|etc|app|root|mnt|c|workspace)\/[^\s"'`]+/giu, '[path]');
  const scrubbed = trim ? cleaned.trim() : cleaned;
  if (scrubbed.length <= maxChars) return scrubbed;
  return `${scrubbed.slice(0, Math.max(0, maxChars - 1))}…`;
}

function safeCounts(counts: Readonly<Record<string, number>> | undefined): Readonly<Record<string, number>> | undefined {
  if (!counts || typeof counts !== 'object' || Array.isArray(counts)) return undefined;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(counts)) {
    if (SAFE_CODE.test(k) && typeof v === 'number' && Number.isFinite(v) && v >= 0) {
      out[k] = v;
    }
  }
  return Object.keys(out).length ? Object.freeze(out) : undefined;
}

function safeArtifactRefs(refs: readonly string[] | undefined): readonly string[] | undefined {
  if (!Array.isArray(refs)) return undefined;
  const valid = refs.filter((item): item is string => typeof item === 'string' && SAFE_ARTIFACT_ID.test(item) && !item.includes('..')).slice(0, 16);
  return valid.length ? Object.freeze(valid) : undefined;
}

function safeOptionalDetails(fields: Readonly<Record<string, unknown>> | undefined): Readonly<Record<string, string | number | boolean>> | undefined {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return undefined;
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (!SAFE_CODE.test(k) || BLOCKED_OPTIONAL_KEYS.has(k.toLowerCase())) continue;
    if (typeof v === 'string') {
      const cleaned = sanitizeActivityText(v, 240);
      if (cleaned.length <= 240) out[k] = cleaned;
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      out[k] = v;
    } else if (typeof v === 'boolean') {
      out[k] = v;
    }
  }
  return Object.keys(out).length ? Object.freeze(out) : undefined;
}

function formatSseFrame(payload: ActivityEventPayload): string {
  return `id: ${payload.sequence}\ndata: ${JSON.stringify(payload)}\n\n`;
}

function boundEventPayload(base: ActivityEventPayload): ActivityEventPayload {
  let candidate: ActivityEventPayload = Object.freeze({ ...base });
  if (Buffer.byteLength(formatSseFrame(candidate), 'utf8') <= ACTIVITY_MAX_EVENT_BYTES) return candidate;

  candidate = Object.freeze({
    activityId: base.activityId,
    sequence: base.sequence,
    workflow: base.workflow,
    kind: base.kind,
    stage: base.stage,
    summary: base.summary,
    ...(base.counts !== undefined ? { counts: base.counts } : {}),
    ...(base.outcomeCode !== undefined ? { outcomeCode: base.outcomeCode } : {}),
    ...(base.artifactRefs !== undefined ? { artifactRefs: base.artifactRefs } : {}),
  });
  if (Buffer.byteLength(formatSseFrame(candidate), 'utf8') <= ACTIVITY_MAX_EVENT_BYTES) return candidate;

  candidate = Object.freeze({
    activityId: base.activityId,
    sequence: base.sequence,
    workflow: base.workflow,
    kind: base.kind,
    stage: base.stage,
    summary: base.summary,
    ...(base.outcomeCode !== undefined ? { outcomeCode: base.outcomeCode } : {}),
  });
  let summary = candidate.summary;
  while (Buffer.byteLength(formatSseFrame({ ...candidate, summary }), 'utf8') > ACTIVITY_MAX_EVENT_BYTES && summary.length > 8) {
    summary = `${summary.slice(0, Math.floor(summary.length * 0.75))}…`;
  }
  return Object.freeze({ ...candidate, summary });
}

function sendJsonError(res: ServerResponse, status: number, code: string, message: string, extra?: Readonly<Record<string, unknown>>): void {
  sendActivityJson(res, status, { ok: false, error: { code, message, ...(extra ?? {}) } });
}

export async function readActivityBody(req: IncomingMessage): Promise<{ ok: true; v: Record<string, unknown> } | { ok: false; st: number; code: string }> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  try {
    for await (const c of req) {
      const buf = c as Buffer;
      if ((bytes += buf.byteLength) > 262_144) return (req.resume(), { ok: false, st: 413, code: 'BODY_TOO_LARGE' });
      chunks.push(buf);
    }
  } catch {
    return { ok: false, st: 400, code: 'REQUEST_ERROR' };
  }
  const text = Buffer.concat(chunks, bytes).toString('utf8').trim();
  if (!text) return { ok: true, v: {} };
  try {
    const p: unknown = JSON.parse(text);
    return typeof p === 'object' && p !== null && !Array.isArray(p) ? { ok: true, v: p as Record<string, unknown> } : { ok: false, st: 400, code: 'INVALID_JSON' };
  } catch {
    return { ok: false, st: 400, code: 'INVALID_JSON' };
  }
}

export function sendActivityJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text, 'utf8'),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(text);
}

function writeFrameSafe(sub: Subscriber, frame: string): boolean {
  if (sub.res.writableEnded || sub.res.destroyed) {
    sub.cleanup();
    return false;
  }
  const ok = sub.res.write(frame);
  // Bounded slow-reader check: disconnect backpressured consumers so they reconnect via Last-Event-ID.
  if (!ok || sub.res.writableNeedDrain) {
    sub.cleanup();
    sub.res.destroy();
    return false;
  }
  return true;
}

export function createWorkspaceActivityRegistry(options: WorkspaceActivityRegistryOptions = {}): WorkspaceActivityRegistry {
  const now = options.now ?? (() => Date.now());
  const ids = options.ids ?? (() => `act-${randomUUID()}`);
  const setIntervalFn = options.setIntervalFn ?? setInterval;
  const clearIntervalFn = options.clearIntervalFn ?? clearInterval;

  const ops = new Map<string, OperationEntry>();
  const expiredIds = new Set<string>();

  function pruneExpired(atMs: number): void {
    for (const [id, entry] of ops) {
      if (entry.finishedAtMs !== null && atMs - entry.finishedAtMs > ACTIVITY_FINISHED_TTL_MS && entry.subscribers.size === 0) {
        ops.delete(id);
        expiredIds.add(id);
      }
    }
  }

  function evictOldestFinished(): boolean {
    let oldest: OperationEntry | null = null;
    for (const entry of ops.values()) {
      if (entry.finishedAtMs === null) continue;
      if (oldest?.finishedAtMs === null || !oldest || entry.finishedAtMs < oldest.finishedAtMs) {
        oldest = entry;
      }
    }
    if (!oldest) return false;
    for (const sub of [...oldest.subscribers]) {
      sub.cleanup();
      sub.res.end();
    }
    ops.delete(oldest.activityId);
    return true;
  }

  const producer = options.controlledAnswer;
  return {
    allocate(input: ActivityAllocationInput): ActivityAllocationResult {
      if (!input.ownerScope || !input.bindingKey) {
        return { ok: false, status: 400, code: 'INVALID_ACTIVITY_SCOPE' };
      }
      const atMs = now();
      pruneExpired(atMs);
      while (ops.size >= ACTIVITY_MAX_OPERATIONS) {
        if (!evictOldestFinished()) {
          return { ok: false, status: 503, code: 'ACTIVITY_CAPACITY_EXHAUSTED' };
        }
      }
      const activityId = ids();
      ops.set(activityId, {
        activityId,
        ownerScope: input.ownerScope,
        workflow: input.workflow,
        bindingKey: input.bindingKey,
        events: [],
        subscribers: new Set(),
        finishedAtMs: null,
      });
      return { ok: true, activityId };
    },

    liveRepair(scope, id, resumedOnly) {
      const matches = [...ops.values()].filter(
        entry =>
          entry.workflow === 'repair' &&
          entry.ownerScope === scope &&
          entry.finishedAtMs === null &&
          entry.events.some(event => event.details?.['experimentId'] === id && (event.stage === 'resumed' || (!resumedOnly && event.stage === 'experiment_started'))),
      );
      return matches.length === 1 ? matches[0]?.activityId : undefined;
    },

    bindIntake(activityId, workflow) {
      const entry = ops.get(activityId);
      if (!entry || entry.workflow !== 'default' || entry.events.length) return false;
      entry.workflow = workflow;
      return true;
    },

    ...(producer && { completedAnswer: (id: string, eid: string, runId: string, verified: boolean) => previewCompletion(ops.get(id), producer, eid, runId, verified) }),
    preview(id, value) {
      deliverPreview(ops.get(id), value);
    },
    emit(activityId: string, event: ActivityEventInput): ActivityEventPayload | null {
      const entry = ops.get(activityId);
      if (!entry || entry.finishedAtMs !== null) return null;
      // Keep room for owner progress after noisy tools and always reserve the final repair disposition.
      if (entry.workflow === 'repair' && !TERMINAL_KINDS.has(event.kind)) {
        const count = entry.events.length;
        if (count >= ACTIVITY_MAX_EVENTS_PER_OP - 1) return null;
        const toolBudgetSpent = count >= ACTIVITY_MAX_EVENTS_PER_OP - 32 && event.stage === 'tool';
        const lastProgress = count === ACTIVITY_MAX_EVENTS_PER_OP - 2 && entry.events.some(frame => frame.stage === 'tool');
        if (toolBudgetSpent || (lastProgress && !entry.events.some(frame => frame.stage === 'tool_partial'))) {
          if (entry.events.some(frame => frame.stage === 'tool_partial')) return null;
          event = { kind: 'progress', stage: 'tool_partial', summary: 'Partial tool history' };
        }
      }
      if (entry.events.length >= ACTIVITY_MAX_EVENTS_PER_OP) {
        if (TERMINAL_KINDS.has(event.kind)) {
          entry.finishedAtMs = now();
          for (const sub of [...entry.subscribers]) {
            sub.cleanup();
            sub.res.end();
          }
        }
        return null;
      }
      const sequence = entry.events.length + 1;
      const stage = SAFE_CODE.test(event.stage) ? event.stage : sanitizeActivityText(event.stage, 64);
      const outcomeCode = event.outcomeCode && SAFE_CODE.test(event.outcomeCode) ? event.outcomeCode : undefined;
      const counts = safeCounts(event.counts);
      const artifactRefs = safeArtifactRefs(event.artifactRefs);
      const details = safeOptionalDetails(event.optionalFields);
      const payload = boundEventPayload({
        activityId,
        sequence,
        workflow: entry.workflow,
        ...(entry.workflow === 'repair' ? { observedAt: now() } : {}),
        kind: event.kind,
        stage,
        summary: sanitizeActivityText(event.summary, 480),
        ...(counts !== undefined ? { counts } : {}),
        ...(outcomeCode !== undefined ? { outcomeCode } : {}),
        ...(artifactRefs !== undefined ? { artifactRefs } : {}),
        ...(details !== undefined ? { details } : {}),
      });
      entry.events.push(payload);
      const isTerminal = TERMINAL_KINDS.has(event.kind);
      if (isTerminal) {
        entry.finishedAtMs = now();
      }
      const frame = formatSseFrame(payload);
      for (const sub of [...entry.subscribers]) {
        sub.pending = undefined;
        const alive = writeFrameSafe(sub, frame);
        if (alive && isTerminal) {
          sub.cleanup();
          sub.res.end();
        }
      }
      return payload;
    },

    stream(req: IncomingMessage, res: ServerResponse, activityId: string, callerScope: string): void {
      if (req.method !== 'GET') {
        sendJsonError(res, 405, 'METHOD_NOT_ALLOWED', 'Activity stream requires GET.');
        return;
      }
      const atMs = now();
      const entry = ops.get(activityId);
      if (!entry) {
        if (expiredIds.has(activityId)) {
          sendJsonError(res, 410, 'ACTIVITY_EXPIRED', 'Activity history has expired.', { historyUnavailable: true });
        } else {
          sendJsonError(res, 404, 'ACTIVITY_NOT_FOUND', 'Activity stream unavailable or evicted.', { historyUnavailable: true });
        }
        return;
      }
      if (entry.ownerScope !== callerScope) {
        sendJsonError(res, 403, 'ACTIVITY_FORBIDDEN', 'Caller does not own this activity stream.');
        return;
      }
      if (entry.finishedAtMs !== null && atMs - entry.finishedAtMs > ACTIVITY_FINISHED_TTL_MS) {
        for (const sub of [...entry.subscribers]) {
          sub.cleanup();
          sub.res.end();
        }
        ops.delete(activityId);
        expiredIds.add(activityId);
        sendJsonError(res, 410, 'ACTIVITY_EXPIRED', 'Activity history has expired.', { historyUnavailable: true });
        return;
      }

      const rawCursor = req.headers['last-event-id'];
      let lastEventId = 0;
      if (rawCursor !== undefined) {
        const textCursor = Array.isArray(rawCursor) ? rawCursor[0] : rawCursor;
        if (typeof textCursor !== 'string' || !/^[1-9][0-9]*$/u.test(textCursor.trim())) {
          sendJsonError(res, 400, 'INVALID_CURSOR', 'Invalid Last-Event-ID cursor.');
          return;
        }
        const parsed = Number(textCursor.trim());
        if (!Number.isSafeInteger(parsed) || parsed > entry.events.length) {
          sendJsonError(res, 400, 'INVALID_CURSOR', 'Last-Event-ID cursor exceeds available sequence.');
          return;
        }
        lastEventId = parsed;
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        ...(entry.workflow === 'repair' ? { 'X-Studio-Replay-Through': String(entry.events.length) } : {}),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      });
      res.flushHeaders?.();

      const missed = entry.events.filter(ev => ev.sequence > lastEventId);
      // A finished repair has a bounded snapshot and no live writer. Let HTTP flush it
      // without mistaking a synchronous burst of retained frames for a stalled reader.
      if (entry.workflow === 'repair' && entry.finishedAtMs !== null && req.headers['x-studio-preview']) {
        res.end(missed.map(formatSseFrame).join(''));
        return;
      }
      let heartbeatHandle: ReturnType<typeof setInterval> | undefined;
      const onClose = (): void => {
        sub.cleanup();
      };
      const nonce = req.headers['x-studio-preview'];
      const sub: Subscriber = {
        blocked: interruptedTurn(entry),
        nonce: typeof nonce === 'string' && SAFE_CODE.test(nonce) ? nonce : undefined,
        res,
        cleanup: () => {
          entry.subscribers.delete(sub);
          if (heartbeatHandle !== undefined) {
            clearIntervalFn(heartbeatHandle);
            heartbeatHandle = undefined;
          }
          req.off?.('close', onClose);
          res.off?.('close', onClose);
        },
      };

      for (const ev of missed) {
        if (!writeFrameSafe(sub, formatSseFrame(ev))) return;
      }
      if (entry.finishedAtMs !== null) {
        res.end();
        return;
      }

      entry.subscribers.add(sub);
      req.on?.('close', onClose);
      res.on?.('close', onClose);
      heartbeatHandle = setIntervalFn(() => {
        writeFrameSafe(sub, ': heartbeat\n\n');
      }, ACTIVITY_HEARTBEAT_MS);
    },

    closeAll(): void {
      for (const entry of ops.values()) {
        for (const sub of [...entry.subscribers]) {
          sub.cleanup();
          sub.res.end();
        }
      }
      ops.clear();
    },
  };
}
