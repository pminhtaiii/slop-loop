import { requestTargets } from './studio-targets.ts';
import { permitted } from './studio-extraction.ts';
/** Independent UC-01 conversation transport. Wraps canonical HTTP operations; never grants repair or consent. */
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { workspaceApiRefusal } from './workspace-ui-policy.ts';
import { sanitizeActivityText, type WorkspaceActivityRegistry } from './workspace-ui-activity.ts';

export const CONVERSATION_TRIAGE_ROUTES = {
  conversationTriage: { method: 'POST', path: '/api/conversations/triage' },
  conversationTriageAnswers: { method: 'POST', path: '/api/conversations/triage/:id/answers' },
  conversationTriageOperation: { method: 'GET', path: '/api/conversations/triage/operations/:id' },
  conversationTriageSession: { method: 'GET', path: '/api/conversations/triage/:id' },
} as const;
export interface ConversationTriageContext {
  readonly activity: WorkspaceActivityRegistry;
  readonly operatorToken: string;
  readonly getUc01TargetUrl: () => string | undefined;
  readonly fetch?: typeof globalThis.fetch;
  readonly timeoutMs?: number;
  readonly now?: () => number;
}
type ObjectValue = Record<string, unknown>;
interface Operation {
  readonly scope: string;
  readonly target: string;
  readonly selection?: string;
  readonly created: number;
  finished: number | undefined;
  taskId: string | undefined;
  done: boolean;
  result: ObjectValue | undefined;
}
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const DIGEST = /^[a-f0-9]{64}$/u;
const failures = new Set(['invalid-input', 'denied', 'pending-approval', 'conflict', 'exhausted', 'timeout', 'uncertain', 'error']);
function object(value: unknown): ObjectValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as ObjectValue) : {};
}
function text(value: unknown, max = 16384): string {
  return typeof value === 'string' ? sanitizeActivityText(value, max) : '';
}
// Only restore line breaks if full-text filtering made no other change.
// Per-line filtering could expose a value split from its credential label.
function codePreview(value: string): string {
  const safe = sanitizeActivityText(value, 16384, false);
  if (safe.length !== value.length || safe !== value.replace(/[\r\n]/gu, ' ')) return safe.trim();
  return value.replace(/\r\n?/gu, '\n');
}
function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value
        .filter((v): v is string => typeof v === 'string')
        .slice(0, 128)
        .map(v => text(v))
    : [];
}
function send(res: ServerResponse, status: number, result: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
  res.end(JSON.stringify(status >= 400 ? { ok: false, error: { code: result } } : { ok: true, result }));
}
async function parseBody(req: IncomingMessage): Promise<ObjectValue | undefined> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += bytes.length;
    if (size > 65536) return undefined;
    parts.push(bytes);
  }
  try {
    return object(JSON.parse(Buffer.concat(parts).toString('utf8')));
  } catch {
    return undefined;
  } // Malformed JSON is a caller refusal, never an owner effect.
}
function failure(status: string, code?: string): ObjectValue {
  return {
    status,
    reasonCode: code ?? (status === 'timeout' || status === 'uncertain' ? 'OUTCOME_UNKNOWN' : 'ASSESSMENT_UNAVAILABLE'),
    message:
      status === 'timeout' || status === 'uncertain'
        ? 'Assessment outcome is unknown. Inspect current task state before another action. No automatic retry.'
        : 'Assessment unavailable. Reload current task state before acting.',
  };
}
/** Whitelist display facts from the authoritative owner; raw invocation, traces and controls never cross this boundary. */
function project(value: unknown): ObjectValue {
  const root = object(value);
  const out = object(root['outcome']);
  const status = root['status'];
  const taskId = root['triageId'];
  const version = root['version'];
  if (typeof taskId !== 'string' || !ID.test(taskId) || !Number.isSafeInteger(version) || Number(version) < 1) throw new Error('INVALID_OWNER_RESULT');
  const base = { triageId: taskId, version };
  if (typeof status === 'string' && failures.has(status)) return { ...base, ...failure(status) };
  if ((status !== 'assessed' && status !== 'needs-info') || out['status'] !== status) throw new Error('INVALID_OWNER_RESULT');
  const assessment = object(out['assessment']);
  const evidenceIds = strings(assessment['evidenceIds']);
  const rawCitations = root['citations'];
  const citations = (Array.isArray(rawCitations) ? rawCitations : []).slice(0, 128).map(raw => {
    const citation = object(raw);
    const id = citation['id'];
    const kind = citation['kind'];
    if (typeof id !== 'string' || !ID.test(id) || !['reporter', 'answer', 'repository'].includes(String(kind))) throw new Error('INVALID_EVIDENCE');
    if (kind !== 'repository') return { id, kind, ...(kind === 'answer' ? { questionId: text(citation['questionId'], 128) } : {}) };
    const loc = object(citation['repository']);
    const path = loc['path'];
    const start = loc['startLine'];
    const end = loc['endLine'];
    if (
      typeof path !== 'string' ||
      path.length > 512 ||
      /[\\:\u0000-\u001f]/u.test(path) ||
      path.startsWith('/') ||
      path.split('/').some(p => !p || p === '.' || p === '..') ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      Number(start) < 1 ||
      Number(end) < Number(start) ||
      !DIGEST.test(String(loc['fileDigest'])) ||
      !DIGEST.test(String(loc['snapshotDigest'])) ||
      loc['repositoryId'] !== assessment['repositoryId'] ||
      loc['snapshotDigest'] !== assessment['repositorySnapshotDigest']
    )
      throw new Error('INVALID_EVIDENCE');
    return { id, kind, repository: { path, startLine: start, endLine: end }, ...(typeof citation['preview'] === 'string' ? { preview: codePreview(citation['preview']) } : {}) };
  });
  const admitted = new Set(citations.map(c => c.id));
  if (admitted.size !== citations.length) throw new Error('INVALID_EVIDENCE');
  const refs = (raw: unknown): string[] => {
    if (!Array.isArray(raw) || raw.some(id => typeof id !== 'string' || !ID.test(id))) throw new Error('INVALID_EVIDENCE');
    const ids = strings(raw);
    if (new Set(ids).size !== ids.length || ids.some(id => !admitted.has(id))) throw new Error('INVALID_EVIDENCE');
    return ids;
  };
  refs(evidenceIds);
  const assertions = (Array.isArray(assessment['assertions']) ? assessment['assertions'] : []).slice(0, 48).map(raw => {
    const a = object(raw);
    return { id: text(a['id'], 128), text: text(a['text']), basis: ['fact', 'inference', 'unknown'].includes(String(a['basis'])) ? a['basis'] : 'unknown', evidenceIds: refs(a['evidenceIds']) };
  });
  const decision = (raw: unknown): ObjectValue => {
    const d = object(raw);
    return { value: text(d['value'], 128) || 'undetermined', rationale: assertions.filter(a => strings(d['assertionIds']).includes(a.id)).map(a => a.text) };
  };
  const severity = object(assessment['severity']);
  const dimension = (key: string): ObjectValue => {
    const d = object(severity[key]);
    return { known: d['known'] === true, summary: text(d['summary']) || 'Unknown', evidenceIds: refs(d['evidenceIds']) };
  };
  const questions = (Array.isArray(assessment['questions']) ? assessment['questions'] : []).slice(0, 48).map(raw => {
    const q = object(raw);
    if (typeof q['id'] !== 'string' || !ID.test(q['id']) || !text(q['text'])) throw new Error('INVALID_OWNER_RESULT');
    return { id: q['id'], text: text(q['text']), reason: text(q['reason']) };
  });
  if (status === 'needs-info' && !questions.length) throw new Error('INVALID_OWNER_RESULT');
  return {
    ...base,
    status,
    controlled: assessment['provenance'] === 'mock',
    classification: decision(assessment['classification']),
    destination: decision(assessment['destination']),
    severity: {
      value: ['P0', 'P1', 'P2', 'P3'].includes(String(severity['value'])) ? severity['value'] : 'undetermined',
      functionality: dimension('functionality'),
      affectedUsers: dimension('affectedUsers'),
      workaround: dimension('workaround'),
    },
    assertions,
    questions,
    uncertainties: strings(assessment['uncertainties']),
    citations,
  };
}

/** Mount after normal Studio admission. This handler also enforces its loopback, origin and operator boundaries. */
export function createConversationTriageRoutes(ctx: ConversationTriageContext): (req: IncomingMessage, res: ServerResponse, path: string, scope: string) => Promise<boolean> {
  const operations = new Map<string, Operation>();
  const tasks = new Map<string, { scope: string; target: string; selection?: string }>();
  const now = ctx.now ?? Date.now;
  const request = ctx.fetch ?? globalThis.fetch;
  function removeOperation(id: string): void {
    const taskId = operations.get(id)?.taskId;
    operations.delete(id);
    if (taskId && ![...operations.values()].some(op => op.taskId === taskId)) tasks.delete(taskId);
  }
  async function owner(target: string, path: string, body?: ObjectValue): Promise<ObjectValue> {
    const response = await request(target.replace(/\/$/u, '') + path, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      headers: { 'x-operator-token': ctx.operatorToken, ...(body ? { 'content-type': 'application/json', origin: new URL(target).origin } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(ctx.timeoutMs ?? 28 * 60_000),
    });
    const reader = response.body?.getReader();
    let size = 0;
    const parts: Uint8Array[] = [];
    if (reader)
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.length;
        if (size > 1024 * 1024) {
          await reader.cancel();
          throw new Error('INVALID_OWNER_RESULT');
        }
        parts.push(chunk.value);
      }
    const parsed = object(JSON.parse(Buffer.concat(parts).toString('utf8')));
    if (!response.ok || parsed['ok'] !== true) {
      const rawCode = object(parsed['error'])['code'] ?? parsed['error'];
      const code =
        typeof rawCode === 'string' &&
        [
          'STALE_VERSION',
          'STALE_SNAPSHOT',
          'NOT_WAITING_FOR_ANSWERS',
          'UNKNOWN_TRIAGE',
          'provider-timeout',
          'deadline-exceeded',
          'usage-uncertain',
          'provider-request-failed',
          'invalid-evidence-reference',
          'invalid-model-output',
        ].includes(rawCode)
          ? rawCode
          : 'ASSESSMENT_UNAVAILABLE';
      return { error: code, status: response.status };
    }
    return object(parsed['result']);
  }
  async function run(id: string, op: Operation, path: string, body: ObjectValue, taskId?: string): Promise<void> {
    try {
      const pending = owner(op.target, path, body);
      ctx.activity.emit(id, { kind: 'progress', stage: 'submission', summary: 'Assessment submission observed. Awaiting the triage owner.' });
      const raw = await pending;
      if (raw['error']) {
        const code = String(raw['error']);
        const status = ['provider-timeout', 'deadline-exceeded'].includes(code)
          ? 'timeout'
          : ['STALE_VERSION', 'STALE_SNAPSHOT'].includes(code)
            ? 'conflict'
            : ['invalid-evidence-reference', 'invalid-model-output'].includes(code)
              ? 'error'
              : 'uncertain';
        op.result = { ...failure(status), reasonCode: code, error: code };
      } else {
        const result = project(raw);
        if (taskId && (result['triageId'] !== taskId || result['version'] !== Number(body['expectedVersion']) + 1)) throw new Error('INVALID_OWNER_BINDING');
        op.taskId = String(result['triageId']);
        op.result = result;
        const prior = tasks.get(op.taskId);
        if (prior && (prior.scope !== op.scope || prior.target !== op.target)) throw new Error('INVALID_OWNER_BINDING');
        tasks.set(op.taskId, { scope: op.scope, target: op.target, ...(op.selection ? { selection: op.selection } : {}) });
      }
    } catch (error) {
      op.result = failure(error instanceof Error && error.message === 'INVALID_EVIDENCE' ? 'error' : 'uncertain');
    }
    op.done = true;
    op.finished = now();
    const status = op.result['status'];
    ctx.activity.emit(id, {
      kind: status === 'needs-info' ? 'waiting' : status === 'assessed' ? 'completed' : 'failed',
      stage: 'assessment',
      summary:
        status === 'needs-info'
          ? 'The triage owner requested clarification.'
          : status === 'assessed'
            ? 'The triage owner returned an assessment.'
            : 'Assessment unavailable or outcome unknown. Inspect current state before acting.',
    });
  }
  return async (req, res, path, scope) => {
    if (path !== '/api/conversations/triage' && !path.startsWith('/api/conversations/triage/')) return false;
    const localPort = req.socket.localPort;
    if ((req.headers.host !== `127.0.0.1:${localPort}` && req.headers.host !== `localhost:${localPort}`) || !['127.0.0.1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')) {
      send(res, 403, 'FORBIDDEN_HOST');
      return true;
    }
    const refusal = workspaceApiRefusal(req, ctx.operatorToken);
    if (refusal) {
      send(res, refusal.status, refusal.code);
      return true;
    }
    const match = /^\/api\/conversations\/triage(?:\/(operations\/)?([A-Za-z0-9._:-]+)(\/answers)?)?$/u.exec(path);
    if (!match) {
      send(res, 404, 'NOT_FOUND');
      return true;
    }
    const id = match[2];
    const answer = !!match[3];
    const operationRead = !!match[1];
    if (operationRead && answer) {
      send(res, 404, 'NOT_FOUND');
      return true;
    }
    if (req.method !== (id && !answer ? 'GET' : 'POST')) {
      send(res, 405, 'METHOD_NOT_ALLOWED');
      return true;
    }
    const target = ctx.getUc01TargetUrl();
    if (
      !target ||
      !URL.canParse(target) ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(target).hostname) ||
      new URL(target).protocol !== 'http:' ||
      new URL(target).username ||
      new URL(target).password ||
      new URL(target).search ||
      new URL(target).hash
    ) {
      send(res, 503, 'UC01_UNAVAILABLE');
      return true;
    }
    for (const [key, op] of operations) if (op.finished !== undefined && now() - op.finished > 15 * 60_000) removeOperation(key);
    if (operationRead) {
      const op = operations.get(id ?? '');
      if (!op || op.scope !== scope || op.target !== target) {
        send(res, 404, 'OPERATION_UNAVAILABLE');
        return true;
      }
      if (!op.done) {
        send(res, 200, { state: 'pending' });
        return true;
      }
      // Recheck current scoped owner state on every evidence read. Never serve an unchecked cached excerpt.
      if (op.taskId) {
        try {
          const raw = await owner(target, `/api/uc01/triage/${encodeURIComponent(op.taskId)}`);
          if (raw['error'] || raw['triageId'] !== op.taskId || raw['version'] !== op.result?.['version']) send(res, 409, 'STATE_CHANGED');
          else send(res, 200, { state: 'completed', result: project(raw) });
        } catch {
          send(res, 503, 'STATE_UNAVAILABLE');
        }
      } else send(res, 200, { state: 'completed', result: op.result });
      return true;
    }
    const binding = id ? tasks.get(id) : undefined;
    if (id && (!binding || binding.scope !== scope || binding.target !== target)) {
      send(res, 404, 'TRIAGE_UNAVAILABLE');
      return true;
    }
    if (id && !answer) {
      try {
        const raw = await owner(target, `/api/uc01/triage/${encodeURIComponent(id)}`);
        if (raw['error'] || raw['triageId'] !== id) send(res, 409, 'STATE_UNAVAILABLE');
        else send(res, 200, project(raw));
      } catch {
        send(res, 503, 'STATE_UNAVAILABLE');
      }
      return true;
    }
    const body = await parseBody(req);
    const issue = object(body?.['issue']);
    const selection = body?.['selection'];
    if (body && (req.headers['x-studio-thread'] === '1' || selection !== undefined || binding?.selection)) {
      const input = answer && Array.isArray(body['answers']) ? body['answers'][0] : issue['body'];
      const selected = await requestTargets(req)
        ?.resolve(req, selection)
        .catch(() => undefined);
      const repo = selected?.target.repair?.repositoryId ?? selected?.target.questionId;
      if (typeof selection !== 'string' || (answer && selection !== binding?.selection) || !repo || !permitted(input) || String(input).includes(ctx.operatorToken)) {
        send(res, 409, 'STALE_SNAPSHOT');
        return true;
      }
      body['repositoryId'] = repo;
      issue['title'] = String(input).slice(0, 120);
    }
    if (
      !body ||
      typeof body['idempotencyKey'] !== 'string' ||
      !ID.test(body['idempotencyKey']) ||
      (answer
        ? !Number.isSafeInteger(body['expectedVersion']) ||
          !Array.isArray(body['answers']) ||
          body['answers'].length !== 1 ||
          !text(body['answers'][0]) ||
          typeof body['questionId'] !== 'string' ||
          !ID.test(body['questionId'])
        : typeof body['repositoryId'] !== 'string' || !ID.test(body['repositoryId']) || !text(issue['title']) || !text(issue['body']))
    ) {
      send(res, 400, 'INVALID_REQUEST');
      return true;
    }
    if (operations.size >= 64) {
      const oldest = [...operations].find(([, op]) => op.done);
      if (!oldest) {
        send(res, 503, 'ACTIVITY_CAPACITY_EXHAUSTED');
        return true;
      }
      removeOperation(oldest[0]);
    }
    const allocation = ctx.activity.allocate({ ownerScope: scope, workflow: 'triage', bindingKey: id ?? randomUUID() });
    if (!allocation.ok) {
      send(res, allocation.status, allocation.code);
      return true;
    }
    const activityId = allocation.activityId;
    const op: Operation = { scope, target, ...(typeof selection === 'string' ? { selection } : {}), created: now(), finished: undefined, taskId: undefined, done: false, result: undefined };
    operations.set(activityId, op);
    ctx.activity.emit(activityId, { kind: 'started', stage: 'admitted', summary: 'Triage operation admitted.' });
    send(res, 202, { activityId });
    const payload = answer
      ? { idempotencyKey: body['idempotencyKey'], expectedVersion: body['expectedVersion'], questionId: body['questionId'], answers: body['answers'] }
      : { idempotencyKey: body['idempotencyKey'], repositoryId: body['repositoryId'], issue: { title: issue['title'], body: issue['body'] } };
    void run(activityId, op, `/api/uc01/triage${answer ? '/' + encodeURIComponent(id ?? '') + '/answers' : ''}`, payload, answer ? id : undefined);
    return true;
  };
}
