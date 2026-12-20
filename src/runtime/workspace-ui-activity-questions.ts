import { logQuestionFailure } from './workspace-ui-question-log.ts';
import type { StudioExcerpts } from './studio-question-excerpts.ts';
/** UC-02 HTTP admission and sanitized activity streaming. */

import { type Tracked, type AutoQuestionReservation, sessionExpired, trackerFor, questionEvictions, pendingQuestion, questionDigest } from './studio-question-sessions.ts';
import { requestTargets } from './studio-targets.ts';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { buildSnap } from './workspace-ui-question-snapshot.ts';
import { QUESTION_PRODUCT_PROFILES } from '../questions/config.ts';
import { readActivityBody, sendActivityJson as json, type ActivityEventInput, type WorkspaceActivityRegistry } from './workspace-ui-activity.ts';
import { matchWorkspaceRoute } from './workspace-ui-routes.ts';

export interface ConversationQuestionsContext {
  readonly activity: WorkspaceActivityRegistry;
  readonly excerpts?: StudioExcerpts | undefined;
  readonly getUc02TargetUrl: () => string | undefined;
  readonly operatorToken: string;
  readonly fetch?: typeof globalThis.fetch | undefined;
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
const completionMs = Math.max(...Object.values(QUESTION_PRODUCT_PROFILES).map(profile => profile.runtime.maxElapsedMsTask)) + 30_000;
const SESS = '/api/uc02/sessions';
const enc = encodeURIComponent;

const rec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const idOr = (v: unknown, fb: string): string => (typeof v === 'string' && SAFE_ID.test(v) ? v : fb);
const codeOf = (v: unknown, fb: string): string => (typeof v === 'string' && SAFE_CODE.test(v) ? v : fb);
const posInt = (v: unknown, fb: number): number => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 ? v : fb);
const badStr = (v: unknown, re?: RegExp): boolean => v !== undefined && (typeof v !== 'string' || (re !== undefined && !re.test(v)));

function decId(raw: string): string | null {
  try {
    const d = decodeURIComponent(raw);
    return SAFE_ID.test(d) ? d : null;
  } catch {
    return null;
  }
}

function err(res: ServerResponse, st: number, code: string): boolean {
  json(res, st, { ok: false, error: { code, message: code } });
  return true;
}

async function uc02(
  r: Runner,
  path: string,
  method: 'GET' | 'POST' = 'GET',
  body?: unknown,
  idem?: string,
  onRetrieval?: () => void,
): Promise<{ ok: boolean; status: number; code?: string; result?: unknown }> {
  if (!path.startsWith('/api/uc02/')) return { ok: false, status: 403, code: 'FORBIDDEN_ENDPOINT' };
  const origin = new URL(r.targetUrl).origin;
  const headers: Record<string, string> = {
    'x-operator-token': r.ctx.operatorToken,
    origin,
    ...(onRetrieval ? { 'x-studio-wait': 'completion' } : {}),
    ...(method === 'POST' ? { 'content-type': 'application/json', 'idempotency-key': idem ?? `ui-q-${randomUUID()}` } : {}),
  };
  const res = await r
    .fetchFn(`${origin}${path}`, {
      method,
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(onRetrieval ? completionMs : 120_000),
      ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}),
    })
    .catch(() => null);
  if (!res) return { ok: false, status: 502, code: 'UPSTREAM_UNREACHABLE' };
  if (res.headers.get('x-studio-stage') === 'retrieval-started') onRetrieval?.();
  const parsed: unknown = await res.json().catch(() => null);
  if (rec(parsed) && ((!res.ok && parsed['ok'] === true) || ('error' in parsed && 'result' in parsed))) return { ok: false, status: 502, code: 'INVALID_UPSTREAM_RESPONSE' };
  if (!res.ok || (rec(parsed) && parsed['ok'] === false)) {
    const e = rec(parsed) ? parsed['error'] : undefined;
    return { ok: false, status: res.status, code: codeOf(typeof e === 'string' ? e : rec(e) ? e['code'] : undefined, `HTTP_${res.status}`) };
  }
  return { ok: true, status: res.status, result: rec(parsed) && 'result' in parsed ? parsed['result'] : parsed };
}

function emit(r: Runner, id: string, kind: ActivityEventInput['kind'], stage: string, summary: string, extra?: Partial<ActivityEventInput>): void {
  r.ctx.activity.emit(id, { ...(extra ?? {}), kind, stage, summary });
}

function failOp(r: Runner, actId: string, t: Tracked, st: number, code: string, sid: string, taskId: string | null): void {
  const exp = sessionExpired(st, code);
  logQuestionFailure(st, code, exp, Boolean(taskId));
  if (exp) t.expired = true;
  emit(r, actId, 'failed', exp ? 'session-expired' : 'failed', exp ? 'Session expired.' : 'Upstream failed.', {
    outcomeCode: exp ? 'SESSION_EXPIRED' : codeOf(code, 'UPSTREAM_ERROR'),
    optionalFields: { sessionId: t.studioId ?? sid, ...(taskId ? { taskId } : {}), ...(exp ? { expired: true } : {}) },
  });
}

async function finishQuestion(r: Runner, actId: string, t: Tracked, sid: string, taskId: string, opRes: Record<string, unknown>, submissionId?: string): Promise<void> {
  let op = opRes;
  const opId = idOr(op['operationId'], '');
  if (!opId || op['sessionId'] !== sid || op['taskId'] !== taskId) return failOp(r, actId, t, 502, 'INVALID_UPSTREAM_RESPONSE', sid, taskId);
  const accepted = posInt(op['sessionVersion'], 0);
  // Historical receipts are valid for this stream only.
  t.unknown = false;
  if (t.receiptVersion && accepted && accepted < t.receiptVersion) t = { ...t };
  Object.assign(t, { opId, taskId, receiptVersion: accepted, activityId: actId, submissionId });
  const retrieving = opRes['stage'] === 'retrieval-started';
  emit(r, actId, 'progress', retrieving ? 'retrieval-started' : 'accepted', retrieving ? 'Retrieving repository evidence.' : 'Question accepted.', {
    optionalFields: { sessionId: t.studioId ?? sid, taskId },
  });
  const p = await uc02(r, `/api/uc02/operations/${enc(opId)}`, 'GET', undefined, undefined, () => {
    if (!retrieving) emit(r, actId, 'progress', 'retrieval-started', 'Retrieving repository evidence.', { optionalFields: { sessionId: t.studioId ?? sid, taskId } });
  });
  if (!p.ok || !rec(p.result)) return failOp(r, actId, t, p.status, p.code ?? 'INVALID_UPSTREAM_RESPONSE', sid, taskId);
  op = p.result;
  if (!matches(op, sid, taskId, opId)) return failOp(r, actId, t, 502, 'INVALID_UPSTREAM_RESPONSE', sid, taskId);
  if (IN_FLIGHT.has(str(op['status']) ?? '')) return failOp(r, actId, t, 504, 'OPERATION_TIMEOUT', sid, taskId);
  const st = str(op['status']) ?? 'failed';
  const ver = posInt(op['sessionVersion'], t.ver);
  const turnId = str(op['turnId']) ?? t.turnId;
  const snap = buildSnap(sid, ver, false, taskId, turnId, st, rec(op['result']) ? op['result'] : null, r.ctx.operatorToken);
  Object.assign(t, { ver, taskId, turnId, expired: false, clarId: snap.clarification?.clarificationId ?? null });
  const fields = { sessionId: t.studioId ?? sid, taskId, ...(turnId ? { turnId } : {}), sessionVersion: ver };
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
  submissionId?: string,
): Promise<void> {
  emit(r, actId, 'progress', 'submitting', 'Submitting question.');
  const call = async (path: string, method: 'GET' | 'POST' = 'GET', body?: unknown, key?: string, tid: string | null = null) => {
    const res = await uc02(r, path, method, body, key);
    if (res.ok && rec(res.result)) return res.result;
    if (res.status >= 400 && res.status < 500 && res.status !== 408) t.unknown = false;
    failOp(r, actId, t, res.status, res.code ?? 'UPSTREAM_ERROR', t.uc02Id ?? sid, tid);
    return null;
  };
  let activeSid = t.uc02Id ?? (isAsk ? null : sid);
  let ver = isAsk ? t.ver || 1 : (expVer ?? t.ver);
  let turnId = expTurn !== undefined ? expTurn : t.turnId;
  let taskId = t.taskId ?? 'pending';
  if (!activeSid) {
    const cr = await call(SESS, 'POST', {}, `${idem}-s`);
    if (!cr) return;
    activeSid = idOr(cr['sessionId'], '');
    if (!activeSid) return failOp(r, actId, t, 502, 'INVALID_UPSTREAM_RESPONSE', sid, null);
    const bound = t.selectedFetch ? undefined : r.tracker.get(activeSid);
    if (bound && bound.ownerScope !== t.ownerScope) return failOp(r, actId, t, 403, 'SESSION_FORBIDDEN', sid, null);
    ver = posInt(cr['sessionVersion'], ver);
    t.uc02Id = activeSid;
    t.ver = ver;
    if (!bound && !t.selectedFetch) r.tracker.set(activeSid, t);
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
    return finishQuestion(r, actId, t, activeSid, str(st['taskId']) ?? '', st);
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
  await finishQuestion(r, actId, t, activeSid, taskId, posted, submissionId);
}

function matches(op: Record<string, unknown>, sid: string, task: string, id: string) {
  return op['sessionId'] === sid && op['taskId'] === task && op['operationId'] === id;
}

async function handleGetSession(res: ServerResponse, rawId: string, scope: string, r: Runner): Promise<boolean> {
  const sessionId = decId(rawId);
  if (!sessionId) return err(res, 400, 'INVALID_SESSION_ID');
  const t = r.tracker.get(sessionId);
  if (!t || t.ownerScope !== scope) return err(res, 403, 'SESSION_FORBIDDEN');
  const sid = t.uc02Id ?? sessionId;
  if (t.selectedFetch) r = { ...r, fetchFn: t.selectedFetch };
  const { taskId, opId } = t;
  if (t.active) {
    json(res, 200, { ok: true, result: { sessionId: t.studioId ?? sid, status: 'running' } });
    return true;
  }
  if (t.selectedFetch && t.unknown === false && !taskId && !opId) {
    json(res, 200, { ok: true, result: { sessionId, status: 'refused' } });
    return true;
  }
  if (!t.uc02Id && t.unknown) return err(res, 409, 'OUTCOME_UNKNOWN');
  const session = await uc02(r, `${SESS}/${enc(sid)}`);
  if (!session.ok && !sessionExpired(session.status, session.code, Boolean(t.selectedFetch && t.unknown))) return err(res, 502, session.code ?? 'UPSTREAM_ERROR');
  const s = session.result;
  if (session.ok && (!rec(s) || s['sessionId'] !== sid)) return err(res, 502, 'INVALID_UPSTREAM_RESPONSE');
  const expired = t.expired || !session.ok || (rec(s) && (s['expired'] === true || s['closed'] === true));
  let op: Record<string, unknown> = {};
  if (!expired) {
    if (t.unknown || !opId || !taskId) return err(res, 409, 'OUTCOME_UNKNOWN');
    const sub = await uc02(r, `/api/uc02/operations/${enc(opId)}`);
    if (!sub.ok || !rec(sub.result) || !matches(sub.result, sid, taskId, opId)) return err(res, 502, 'INVALID_UPSTREAM_RESPONSE');
    op = sub.result;
  }
  if (t.active || t.opId !== opId) return err(res, 409, 'SESSION_CHANGED');
  if (!expired && t.unknown) return err(res, 409, 'OUTCOME_UNKNOWN');
  const ver = rec(s) ? posInt(s['sessionVersion'], t.ver) : t.ver;
  const turnId = rec(s) && 'turnId' in s ? (str(s['turnId']) ?? null) : (str(op['turnId']) ?? t.turnId);
  const snap = buildSnap(
    t.studioId ?? sid,
    ver,
    expired,
    taskId,
    turnId,
    expired ? 'expired' : (str(op['status']) ?? 'running'),
    rec(op['result']) ? op['result'] : null,
    r.ctx.operatorToken,
    t.selectedFetch ? undefined : r.ctx.excerpts,
  );
  Object.assign(t, { ver, turnId, expired, clarId: snap.clarification?.clarificationId ?? null });
  json(res, 200, { ok: true, result: { ...snap, activityId: t.activityId, submissionId: t.submissionId } });
  return true;
}

export async function handleConversationQuestionsRoute(req: IncomingMessage, res: ServerResponse, urlPath: string, callerScope: string, ctx: ConversationQuestionsContext): Promise<boolean> {
  const route = matchWorkspaceRoute(req.method ?? 'GET', urlPath);
  if (!route || !['questionSessionRefresh', 'questionAskAsync', 'questionTurnAsync'].includes(route.name)) return false;
  const targetUrl = ctx.getUc02TargetUrl();
  if (targetUrl && (!URL.canParse(targetUrl) || !['http:', 'https:'].includes(new URL(targetUrl).protocol))) return err(res, 503, 'INVALID_UC02_TARGET_URL');
  const tracker = trackerFor(ctx.activity);
  let runner: Runner = { ctx, fetchFn: ctx.fetch ?? globalThis.fetch, targetUrl: targetUrl ?? '', tracker };
  if (route.name === 'questionSessionRefresh') return !targetUrl ? err(res, 503, 'UPSTREAM_UNCONFIGURED') : handleGetSession(res, route.params['sessionId'] ?? '', callerScope, runner);
  const parsed = await readActivityBody(req);
  if (!parsed.ok) return err(res, parsed.st, parsed.code);
  const b = parsed.v;
  const q = typeof b['question'] === 'string' ? b['question'].trim() : '';
  if (!q || Buffer.byteLength(q, 'utf8') > 32_768 || badStr(b['idempotencyKey'], SAFE_KEY)) return err(res, 400, 'INVALID_INPUT');
  if (!targetUrl) return err(res, 503, 'UPSTREAM_UNCONFIGURED');

  const isAsk = route.name === 'questionAskAsync';
  if (isAsk && (str(b['idempotencyKey'])?.length ?? 0) > 126) return err(res, 400, 'INVALID_INPUT');
  if (badStr(b['submissionId'], /^[a-f0-9-]{36}$/u)) return err(res, 400, 'INVALID_INPUT');
  const rawSid = isAsk ? str(b['sessionId']) : decId(route.params['sessionId'] ?? '');
  const rawTask = isAsk ? null : decId(route.params['taskId'] ?? '');
  let repo = str(b['repositoryId'])?.trim();
  if (isAsk && Object.keys(b).some(k => !['selection', 'question', 'idempotencyKey', 'sessionId', 'repositoryId', 'submissionId'].includes(k))) return err(res, 400, 'INVALID_INPUT');
  if ('selection' in b) {
    if (!isAsk || Object.keys(b).some(k => !['selection', 'question', 'idempotencyKey'].includes(k))) return err(res, 400, 'INVALID_INPUT');
    const selected = await requestTargets(req)?.resolve(req, b['selection']);
    if (!selected?.target.questionId) return err(res, 400, 'TARGET_UNAVAILABLE');
    repo = selected.target.questionId;
    runner = { ...runner, fetchFn: selected.fetch };
  }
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

  if (isAsk && pendingQuestion(ctx.activity, callerScope, q, str(b['idempotencyKey']))) return err(res, 409, 'ADMISSION_UNKNOWN');
  const existing = rawSid ? tracker.get(rawSid) : undefined;
  if (rawSid && existing?.ownerScope !== callerScope) return err(res, 403, 'SESSION_FORBIDDEN');
  if (isAsk && existing?.selectedFetch) return err(res, 400, 'TARGET_REQUIRED');
  if (existing?.selectedFetch) runner = { ...runner, fetchFn: existing.selectedFetch };
  const sid = isAsk ? (rawSid ?? `qs_${randomUUID()}`) : (existing?.studioId ?? existing?.uc02Id ?? rawSid ?? '');
  const taskId = rawTask === 'pending' && existing?.taskId ? existing.taskId : rawTask;
  if (existing?.active || existing?.unknown || (existing && !isAsk && taskId !== existing.taskId)) return err(res, 409, 'SESSION_CHANGED');
  const evictions = questionEvictions(tracker, 'selection' in b, existing);
  if (!evictions) return err(res, 503, 'QUESTION_CAPACITY_EXHAUSTED');
  const slot = ctx.activity.allocate({ ownerScope: callerScope, workflow: 'questions', bindingKey: sid });
  if (!slot.ok) return err(res, slot.status, slot.code);

  const expVer = typeof b['expectedSessionVersion'] === 'number' ? b['expectedSessionVersion'] : undefined;
  const expTurn = b['expectedTurnId'] === undefined ? undefined : b['expectedTurnId'] === null ? null : str(b['expectedTurnId']);
  const clar = str(b['clarificationId']);
  const t: Tracked = existing ?? {
    ownerScope: callerScope,
    ...('selection' in b ? { selectedFetch: runner.fetchFn, studioId: sid } : {}),
    uc02Id: isAsk ? (rawSid ?? null) : sid,
    ver: expVer ?? 1,
    taskId,
    turnId: expTurn ?? null,
    clarId: clar ?? null,
    opId: null,
    expired: false,
  };
  if (existing && taskId) existing.taskId = taskId;
  const key = str(b['idempotencyKey']) ?? 'q-' + randomUUID();
  if (t.selectedFetch) {
    t.questionDigest = questionDigest(q);
    t.admissionKey = key;
  }
  t.active = true;
  t.unknown = true;
  for (const key of evictions) tracker.delete(key);
  if (!existing) tracker.set(sid, t);
  emit(runner, slot.activityId, 'started', 'admitted', isAsk ? 'Question admitted.' : 'Follow-up admitted.', { optionalFields: { sessionId: t.studioId ?? sid, ...(taskId ? { taskId } : {}) } });
  json(res, 202, { ok: true, result: { activityId: slot.activityId, sessionId: sid, taskId: taskId ?? t.taskId ?? 'pending', ...(isAsk ? { repositoryId: repo ?? 'auto' } : { turnId: t.turnId }) } });
  void runWork(runner, slot.activityId, t, isAsk, q, key, sid, repo, expVer, expTurn, clar, str(b['submissionId']))
    .catch(() => failOp(runner, slot.activityId, t, 502, 'UPSTREAM_ERROR', sid, taskId))
    .finally(() => {
      t.active = false;
    });
  return true;
}

export function startIntakeQuestion(ctx: ConversationQuestionsContext, activityId: string, repo: string, question: string, reservation: AutoQuestionReservation): void {
  const { tracker, sid, t, ownerKey, owner } = reservation;
  const runner = { ctx, targetUrl: ctx.getUc02TargetUrl() ?? '', tracker, fetchFn: owner };
  emit(runner, activityId, 'progress', 'admitted', 'Question admitted.', { optionalFields: { sessionId: sid } });
  void runWork(runner, activityId, t, true, question, ownerKey, sid, repo)
    .catch(() => failOp(runner, activityId, t, 502, 'UPSTREAM_ERROR', sid, null))
    .finally(() => {
      t.active = false;
    });
}
