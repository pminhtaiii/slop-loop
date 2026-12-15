/** Conversational UC-02 HTTP & SSE adapter: admission, capacity before dispatch, server polling, and sanitization. */

import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { sanitizeActivityText, type ActivityEventInput, type WorkspaceActivityRegistry } from './workspace-ui-activity.ts';
import { matchWorkspaceRoute } from './workspace-ui-routes.ts';

export interface ConversationQuestionsContext {
  readonly activity: WorkspaceActivityRegistry;
  readonly getUc02TargetUrl: () => string | undefined;
  readonly operatorToken: string;
  readonly fetch?: typeof globalThis.fetch | undefined;
}

interface Tracked {
  readonly ownerScope: string;
  uc02Id: string | null;
  ver: number;
  taskId: string | null;
  turnId: string | null;
  clarId: string | null;
  opId: string | null;
  expired: boolean;
}

interface Runner {
  readonly ctx: ConversationQuestionsContext;
  readonly fetchFn: typeof globalThis.fetch;
  readonly targetUrl: string;
  readonly tracker: Map<string, Tracked>;
}

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;
const SAFE_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const SAFE_CODE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u;
const IN_FLIGHT = new Set(['accepted', 'queued', 'running']);
const EXPIRED = new Set(['SESSION_EXPIRED', 'SESSION_NOT_FOUND', 'SESSION_CLOSED']);
const trackers = new WeakMap<WorkspaceActivityRegistry, Map<string, Tracked>>();
const SESS = '/api/uc02/sessions';
const enc = encodeURIComponent;

const rec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const idOr = (v: unknown, fb: string): string => (typeof v === 'string' && SAFE_ID.test(v) ? v : fb);
const codeOf = (v: unknown, fb: string): string => (typeof v === 'string' && SAFE_CODE.test(v) ? v : fb);
const posInt = (v: unknown, fb: number): number => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 ? v : fb);
const expErr = (st: number, c?: string): boolean => st === 410 || (c !== undefined && EXPIRED.has(c)) || (st === 404 && c === 'NOT_FOUND');
const badStr = (v: unknown, re?: RegExp): boolean => v !== undefined && (typeof v !== 'string' || (re !== undefined && !re.test(v)));

function trackerFor(act: WorkspaceActivityRegistry): Map<string, Tracked> {
  let m = trackers.get(act);
  if (!m) trackers.set(act, (m = new Map()));
  return m;
}

function remember(m: Map<string, Tracked>, entry: Tracked, key: string): void {
  if (!m.has(key) && m.size >= 256) {
    const first = m.keys().next().value;
    if (first !== undefined) m.delete(first);
  }
  m.set(key, entry);
}

function decId(raw: string): string | null {
  try {
    const d = decodeURIComponent(raw);
    return SAFE_ID.test(d) ? d : null;
  } catch {
    return null;
  }
}

function json(res: ServerResponse, status: number, body: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
  res.end(JSON.stringify(body));
}

function err(res: ServerResponse, st: number, code: string): boolean {
  json(res, st, { ok: false, error: { code, message: code } });
  return true;
}

function scrub(raw: string, tok: string, max = 1000, multi = false): string {
  const s = tok.length >= 6 ? raw.replaceAll(tok, '[redacted]') : raw;
  if (!multi) return sanitizeActivityText(s, max);
  const out = s
    .replaceAll('\r\n', '\n')
    .split('\n')
    .map(l => sanitizeActivityText(l, max))
    .join('\n')
    .trim();
  return out.length <= max ? out : `${out.slice(0, Math.max(0, max - 1))}…`;
}

const scrubPath = (raw: string, tok: string): string => (/^(?:[A-Za-z]:\\|\/)/u.test(scrub(raw, tok, 240)) ? '[path]' : scrub(raw, tok, 240));

async function readBody(req: IncomingMessage): Promise<{ ok: true; v: Record<string, unknown> } | { ok: false; st: number; code: string }> {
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
    return rec(p) ? { ok: true, v: p } : { ok: false, st: 400, code: 'INVALID_JSON' };
  } catch {
    return { ok: false, st: 400, code: 'INVALID_JSON' };
  }
}

async function uc02(r: Runner, path: string, method: 'GET' | 'POST' = 'GET', body?: unknown, idem?: string): Promise<{ ok: boolean; status: number; code?: string; result?: unknown }> {
  if (!path.startsWith('/api/uc02/')) return { ok: false, status: 403, code: 'FORBIDDEN_ENDPOINT' };
  const origin = new URL(r.targetUrl).origin;
  const headers: Record<string, string> = {
    'x-operator-token': r.ctx.operatorToken,
    origin,
    ...(method === 'POST' ? { 'content-type': 'application/json', 'idempotency-key': idem ?? `ui-q-${randomUUID()}` } : {}),
  };
  const res = await r.fetchFn(`${origin}${path}`, { method, headers, ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}) }).catch(() => null);
  if (!res) return { ok: false, status: 502, code: 'UPSTREAM_UNREACHABLE' };
  const parsed: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const e = rec(parsed) ? parsed['error'] : undefined;
    return { ok: false, status: res.status, code: codeOf(typeof e === 'string' ? e : rec(e) ? e['code'] : undefined, `HTTP_${res.status}`) };
  }
  return { ok: true, status: res.status, result: rec(parsed) && 'result' in parsed ? parsed['result'] : parsed };
}

function buildSnap(sid: string, ver: number, expired: boolean, taskId: string | null, turnId: string | null, status: string, d: Record<string, unknown> | null, tok: string) {
  const arr = (k: string): unknown[] => (d && Array.isArray(d[k]) ? d[k] : []);
  const sc = (v: unknown, m = 1000, nl = false): string | undefined => (typeof v === 'string' ? scrub(v, tok, m, nl) : undefined);
  const kind = d ? codeOf(d['kind'], '') || null : null;
  const claims = arr('claims').flatMap((c, i) =>
    rec(c) && typeof c['text'] === 'string'
      ? [{ claimId: idOr(c['claimId'], `c-${i + 1}`), text: scrub(c['text'], tok, 1200), kind: c['kind'] === 'inference' ? ('inference' as const) : ('observation' as const) }]
      : [],
  );
  const citations = arr('citations').flatMap(c => {
    if (!rec(c)) return [];
    const p = str(c['path']) ?? str(c['file']) ?? '';
    if (!p) return [];
    const rng = rec(c['range']) ? c['range'] : c;
    const s = posInt(Number(rng['startLine'] ?? c['startLine'] ?? c['line'] ?? 1), 1);
    const e = Math.max(s, posInt(Number(rng['endLine'] ?? c['endLine'] ?? s), s));
    const ex = sc(c['excerpt'] ?? c['snippet'], 1200, true);
    const sym = sc(c['symbol'], 160);
    const evId = idOr(c['evidenceId'], '');
    return [{ ...(evId ? { evidenceId: evId } : {}), path: scrubPath(p, tok), startLine: s, endLine: e, ...(sym ? { symbol: sym } : {}), ...(ex ? { excerpt: ex } : {}) }];
  });
  const limitations = arr('limitations').flatMap(v => (typeof v === 'string' ? [scrub(v, tok, 500)] : []));
  const rc = d && rec(d['clarification']) && typeof d['clarification']['question'] === 'string' ? d['clarification'] : null;
  const clarExp = rc ? sc(rc['explanation'], 600) : undefined;
  const clarification = rc
    ? {
        clarificationId: idOr(rc['clarificationId'], 'clarification-1'),
        round: posInt(rc['round'], 1),
        question: scrub(String(rc['question']), tok, 600),
        ...(clarExp ? { explanation: clarExp } : {}),
      }
    : null;
  const answer = claims.length ? claims.map(c => c.text).join('\n\n') : (d && (sc(d['answer'], 2000) || sc(d['explanation'], 800) || sc(d['message'], 400))) || clarification?.question || '';
  return { sessionId: sid, sessionVersion: ver, expired, taskId, turnId, status, kind, answer, claims, citations, limitations, clarification };
}

function emit(r: Runner, id: string, kind: ActivityEventInput['kind'], stage: string, summary: string, extra?: Partial<ActivityEventInput>): void {
  r.ctx.activity.emit(id, { ...(extra ?? {}), kind, stage, summary });
}

function failOp(r: Runner, actId: string, t: Tracked, st: number, code: string, sid: string, taskId: string | null): void {
  const exp = expErr(st, code);
  if (exp) t.expired = true;
  emit(r, actId, 'failed', exp ? 'session-expired' : 'failed', exp ? 'Session expired.' : 'Upstream failed.', {
    outcomeCode: exp ? 'SESSION_EXPIRED' : codeOf(code, 'UPSTREAM_ERROR'),
    optionalFields: { sessionId: sid, ...(taskId ? { taskId } : {}), ...(exp ? { expired: true } : {}) },
  });
}

async function pollAndFinish(r: Runner, actId: string, t: Tracked, sid: string, taskId: string, opRes: Record<string, unknown>): Promise<void> {
  let op = opRes;
  const opId = str(op['operationId']);
  if (opId) {
    t.opId = opId;
    const deadline = Date.now() + 120_000;
    let lastStage = '';
    for (let n = 1; Date.now() < deadline; n++) {
      const p = await uc02(r, `/api/uc02/operations/${enc(opId)}`);
      if (!p.ok || !rec(p.result)) return failOp(r, actId, t, p.status, p.code ?? 'INVALID_UPSTREAM_RESPONSE', sid, taskId);
      op = p.result;
      const st = str(op['status']) ?? '';
      if (!IN_FLIGHT.has(st)) break;
      const stage = st === 'running' ? 'searching-repository' : 'operation-queued';
      if (stage !== lastStage || n % 20 === 0) {
        lastStage = stage;
        emit(r, actId, 'progress', stage, st === 'running' ? 'Searching spans.' : 'Queued.', { counts: { pollCount: n }, optionalFields: { sessionId: sid, taskId } });
      }
      await new Promise(resolve => setTimeout(resolve, n < 15 ? 30 : 150));
    }
    if (IN_FLIGHT.has(str(op['status']) ?? '')) return failOp(r, actId, t, 504, 'OPERATION_TIMEOUT', sid, taskId);
  }
  const st = str(op['status']) ?? 'failed';
  const ver = posInt(op['sessionVersion'], t.ver);
  const turnId = str(op['turnId']) ?? t.turnId;
  const snap = buildSnap(sid, ver, false, taskId, turnId, st, rec(op['result']) ? op['result'] : null, r.ctx.operatorToken);
  if (t) Object.assign(t, { ver, taskId, turnId, expired: false, clarId: snap.clarification?.clarificationId ?? null });
  const fields = { sessionId: sid, taskId, ...(turnId ? { turnId } : {}), sessionVersion: ver };
  if (snap.kind === 'awaiting-clarification' || st === 'completed') {
    const wait = snap.kind === 'awaiting-clarification';
    emit(r, actId, wait ? 'waiting' : 'completed', wait ? 'awaiting-clarification' : 'answered', wait ? 'Clarification needed.' : 'Answer ready.', {
      outcomeCode: wait ? 'AWAITING_CLARIFICATION' : (snap.kind ?? 'completed'),
      ...(wait ? {} : { counts: { claims: snap.claims.length, citations: snap.citations.length, limitations: snap.limitations.length } }),
      optionalFields: fields,
    });
  } else failOp(r, actId, t, 500, codeOf(op['reasonCode'], 'OPERATION_FAILED'), sid, taskId);
}

async function runWork(
  r: Runner,
  actId: string,
  t: Tracked,
  isAsk: boolean,
  q: string,
  idem: string,
  sid: string,
  repo?: string,
  expVer?: number,
  expTurn?: string | null,
  clar?: string,
): Promise<void> {
  emit(r, actId, 'progress', 'retrieval-started', 'Starting retrieval.');
  const call = async (path: string, method: 'GET' | 'POST' = 'GET', body?: unknown, key?: string, tid: string | null = null) => {
    const res = await uc02(r, path, method, body, key);
    if (res.ok && rec(res.result)) return res.result;
    failOp(r, actId, t, res.status, res.code ?? 'UPSTREAM_ERROR', t.uc02Id ?? sid, tid);
    return null;
  };
  let activeSid = isAsk ? t.uc02Id : sid;
  let ver = isAsk ? t.ver || 1 : (expVer ?? t.ver);
  let turnId = expTurn !== undefined ? expTurn : t.turnId;
  let taskId = t.taskId ?? 'pending';
  if (!activeSid) {
    const cr = await call(SESS, 'POST', {}, `${idem}-s`);
    if (!cr || typeof cr['sessionId'] !== 'string') return;
    activeSid = cr['sessionId'];
    ver = posInt(cr['sessionVersion'], ver);
    t.uc02Id = activeSid;
    t.ver = ver;
    remember(r.tracker, t, activeSid);
  } else if (isAsk || !ver || turnId === undefined) {
    const ex = await call(`${SESS}/${enc(activeSid)}`, 'GET', undefined, undefined, isAsk ? null : taskId);
    if (!ex) return;
    if (ex['closed'] === true || ex['expired'] === true) return failOp(r, actId, t, 410, 'SESSION_EXPIRED', activeSid, isAsk ? null : taskId);
    ver = posInt(ex['sessionVersion'], ver || 1);
    turnId = str(ex['turnId']) ?? null;
    if (!isAsk && taskId === 'pending' && typeof ex['taskId'] === 'string') taskId = ex['taskId'];
  }
  const sBase = `${SESS}/${enc(activeSid)}`;
  if (isAsk) {
    let repoId = repo;
    if (!repoId) {
      const caps = await uc02(r, '/api/uc02/capabilities');
      const ids = caps.ok && rec(caps.result) ? (caps.result['repositoryIds'] ?? caps.result['repositories']) : undefined;
      repoId = Array.isArray(ids) && typeof ids[0] === 'string' && ids[0].trim() ? ids[0].trim() : 'workspace';
    }
    const st = await call(`${sBase}/tasks`, 'POST', { expectedSessionVersion: ver, repositoryId: repoId, question: q }, `${idem}-t`);
    if (!st) return;
    t.taskId = str(st['taskId']) ?? 't-1';
    t.ver = posInt(st['sessionVersion'], t.ver);
    return pollAndFinish(r, actId, t, activeSid, t.taskId, st);
  }
  const clarId = clar ?? t.clarId ?? undefined;
  const posted = await call(
    `${sBase}/tasks/${enc(taskId)}/turns`,
    'POST',
    { expectedSessionVersion: ver, expectedTurnId: turnId, question: q, ...(clarId ? { clarificationId: clarId } : {}) },
    idem,
    taskId,
  );
  if (!posted) return;
  t.ver = posInt(posted['sessionVersion'], t.ver);
  await pollAndFinish(r, actId, t, activeSid, taskId, posted);
}

async function handleGetSession(req: IncomingMessage, res: ServerResponse, rawId: string, scope: string, r: Runner): Promise<boolean> {
  const sessionId = decId(rawId);
  if (!sessionId) return err(res, 400, 'INVALID_SESSION_ID');
  const t = r.tracker.get(sessionId);
  if (t && t.ownerScope !== scope) return err(res, 403, 'SESSION_FORBIDDEN');
  const sid = t?.uc02Id ?? sessionId;
  const q = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams;
  const sBase = `${SESS}/${enc(sid)}`;
  const sessRes = await uc02(r, sBase);
  if (!sessRes.ok) {
    if (t || expErr(sessRes.status, sessRes.code)) {
      if (t) t.expired = true;
      json(res, 200, { ok: true, result: buildSnap(sid, t?.ver ?? 0, true, t?.taskId ?? null, t?.turnId ?? null, 'expired', { kind: 'session-expired' }, r.ctx.operatorToken) });
      return true;
    }
    return err(res, sessRes.status === 404 ? 404 : 502, sessRes.code ?? 'UPSTREAM_ERROR');
  }
  if (!rec(sessRes.result)) return err(res, 502, 'INVALID_UPSTREAM_RESPONSE');
  const s = sessRes.result;
  const expired = s['closed'] === true || s['expired'] === true || Boolean(t?.expired);
  const ver = posInt(s['sessionVersion'], t?.ver ?? 1);
  const taskId = idOr(q.get('taskId'), '') || str(s['taskId']) || t?.taskId || null;
  let turnId = str(s['turnId']) ?? t?.turnId ?? null;
  let opSt = expired ? 'expired' : 'completed';
  let resObj: Record<string, unknown> | null = rec(s['result']) ? s['result'] : Array.isArray(s['claims']) || typeof s['answer'] === 'string' ? s : null;
  const opId = idOr(q.get('opId'), '') || t?.opId;
  for (const path of [opId ? `/api/uc02/operations/${enc(opId)}` : '', taskId ? `${sBase}/tasks/${enc(taskId)}` : '']) {
    if (!path || resObj) continue;
    const sub = await uc02(r, path);
    if (sub.ok && rec(sub.result)) {
      opSt = str(sub.result['status']) ?? opSt;
      turnId = str(sub.result['turnId']) ?? turnId;
      if (rec(sub.result['result'])) resObj = sub.result['result'];
    }
  }
  const snap = buildSnap(sid, ver, expired, taskId, turnId, expired ? 'expired' : opSt, resObj, r.ctx.operatorToken);
  if (t) Object.assign(t, { ver, taskId, turnId, expired, clarId: snap.clarification?.clarificationId ?? null });
  json(res, 200, { ok: true, result: snap });
  return true;
}

export async function handleConversationQuestionsRoute(req: IncomingMessage, res: ServerResponse, urlPath: string, callerScope: string, ctx: ConversationQuestionsContext): Promise<boolean> {
  const route = matchWorkspaceRoute(req.method ?? 'GET', urlPath);
  if (!route || !['questionSessionRefresh', 'questionAskAsync', 'questionTurnAsync'].includes(route.name)) return false;
  const targetUrl = ctx.getUc02TargetUrl();
  const tracker = trackerFor(ctx.activity);
  const runner: Runner = { ctx, fetchFn: ctx.fetch ?? globalThis.fetch, targetUrl: targetUrl ?? '', tracker };
  if (route.name === 'questionSessionRefresh') return !targetUrl ? err(res, 503, 'UPSTREAM_UNCONFIGURED') : handleGetSession(req, res, route.params['sessionId'] ?? '', callerScope, runner);
  const parsed = await readBody(req);
  if (!parsed.ok) return err(res, parsed.st, parsed.code);
  const b = parsed.v;
  const q = typeof b['question'] === 'string' ? b['question'].trim() : '';
  if (!q || Buffer.byteLength(q, 'utf8') > 32_768 || badStr(b['idempotencyKey'], SAFE_KEY)) return err(res, 400, 'INVALID_INPUT');
  if (!targetUrl) return err(res, 503, 'UPSTREAM_UNCONFIGURED');

  const isAsk = route.name === 'questionAskAsync';
  const rawSid = isAsk ? str(b['sessionId']) : decId(route.params['sessionId'] ?? '');
  const rawTask = isAsk ? null : decId(route.params['taskId'] ?? '');
  const repo = str(b['repositoryId'])?.trim();
  if (
    isAsk
      ? (b['repositoryId'] !== undefined && (!repo || repo.length > 128)) || badStr(b['sessionId'], SAFE_ID)
      : !rawSid ||
        !rawTask ||
        (b['expectedSessionVersion'] !== undefined && posInt(b['expectedSessionVersion'], 0) === 0) ||
        (b['expectedTurnId'] !== undefined && b['expectedTurnId'] !== null && typeof b['expectedTurnId'] !== 'string') ||
        badStr(b['clarificationId'])
  )
    return err(res, 400, 'INVALID_INPUT');

  const existing = rawSid ? tracker.get(rawSid) : undefined;
  if (existing && existing.ownerScope !== callerScope) return err(res, 403, 'SESSION_FORBIDDEN');
  const sid = isAsk ? (rawSid ?? `qs_${randomUUID()}`) : (existing?.uc02Id ?? rawSid ?? '');
  const taskId = rawTask === 'pending' && existing?.taskId ? existing.taskId : rawTask;
  const slot = ctx.activity.allocate({ ownerScope: callerScope, workflow: 'questions', bindingKey: sid });
  if (!slot.ok) return err(res, slot.status, slot.code);

  const expVer = typeof b['expectedSessionVersion'] === 'number' ? b['expectedSessionVersion'] : undefined;
  const expTurn = b['expectedTurnId'] === undefined ? undefined : b['expectedTurnId'] === null ? null : str(b['expectedTurnId']);
  const clar = str(b['clarificationId']);
  const t: Tracked = existing ?? {
    ownerScope: callerScope,
    uc02Id: isAsk ? (rawSid ?? null) : sid,
    ver: expVer ?? 1,
    taskId,
    turnId: expTurn ?? null,
    clarId: clar ?? null,
    opId: null,
    expired: false,
  };
  if (existing && taskId) existing.taskId = taskId;
  remember(tracker, t, sid);
  emit(runner, slot.activityId, 'started', 'admitted', isAsk ? 'Question admitted.' : 'Follow-up admitted.', { optionalFields: { sessionId: sid, ...(taskId ? { taskId } : {}) } });
  json(res, 202, { ok: true, result: { activityId: slot.activityId, sessionId: sid, taskId: taskId ?? t.taskId ?? 'pending', ...(isAsk ? { repositoryId: repo ?? 'auto' } : { turnId: t.turnId }) } });
  void runWork(runner, slot.activityId, t, isAsk, q, str(b['idempotencyKey']) ?? `q-${randomUUID()}`, sid, repo, expVer, expTurn, clar);
  return true;
}
