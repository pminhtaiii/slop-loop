/** Conversational UC-03 repair & UC-05 approval HTTP/SSE route handler for Studio. */
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { sanitizeActivityText, type ActivityKind, type WorkspaceActivityRegistry } from './workspace-ui-activity.ts';
import { matchWorkspaceRoute } from './workspace-ui-routes.ts';

const MAX_BODY = 64 * 1024;
const TIMEOUT_MS = 120_000;
const POLL_MS = 50;
const MAX_POLLS = 1200;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const CODE_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u;
const SHA_RE = /^sha256:[a-f0-9]{64}$/u;
const QD_RE = /^(?:sha256:)?[a-f0-9]{64}$/u;
const STAGES: Readonly<Record<string, string>> = {
  investigation_completed: 'investigate',
  plan_proposed: 'proposed_plan',
  plan_approved: 'approval_recorded',
  verification_completed: 'verify',
  review_completed: 'review',
  replan_triggered: 'replan',
  task_completed: 'deliver',
};

export interface ConversationRepairContext {
  readonly activity: WorkspaceActivityRegistry;
  readonly getTargetUrl: () => string | undefined;
  readonly isMissingRepairHost: () => boolean;
  readonly operatorToken: string;
  readonly fetch?: typeof globalThis.fetch | undefined;
  readonly timeoutMs?: number | undefined;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v) as object | null);
const only = (o: Obj, ks: readonly string[]) => Object.keys(o).every(k => ks.includes(k));
const txt = (v: unknown, max = 4096) => (typeof v === 'string' && v.trim() && Buffer.byteLength(v, 'utf8') <= max ? v.trim() : undefined);
const listOk = (v: unknown, maxI: number, maxB: number) => Array.isArray(v) && v.length <= maxI && v.every(x => txt(x, maxB));
const idOf = (v: unknown) => (typeof v === 'string' && ID_RE.test(v) ? v : undefined);
const intOf = (v: unknown, min: number) => (typeof v === 'number' && Number.isSafeInteger(v) && v >= min ? v : undefined);
const codeOf = (v: unknown, fb = 'UPSTREAM_ERROR') => (typeof v === 'string' && CODE_RE.test(v) ? v : fb);
const unwrap = (b: unknown) => (isObj(b) ? (isObj(b['result']) ? b['result'] : b) : undefined);
const expOf = (b: unknown) => {
  const i = unwrap(b),
    e = i && isObj(i['experiment']) ? i['experiment'] : i;
  return e && idOf(e['id']) ? e : undefined;
};

const sendJson = (res: ServerResponse, s: number, body: unknown) => {
  if (res.writableEnded || res.destroyed) return;
  const raw = JSON.stringify(body);
  res.writeHead(s, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(raw, 'utf8'),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(raw);
};

const okRes = (res: ServerResponse, result: unknown) => sendJson(res, 202, { ok: true, result });
const sendErr = (res: ServerResponse, s: number, c: string, m: string, aid?: string) =>
  sendJson(res, s, { ok: false, error: { code: codeOf(c, 'REQUEST_FAILED'), message: sanitizeActivityText(m, 240), ...(aid ? { activityId: aid } : {}) } });

async function readBody(req: IncomingMessage): Promise<Obj | [number, string, string]> {
  const buf: Buffer[] = [];
  let n = 0;
  try {
    for await (const c of req) {
      const ch = Buffer.from(c as Uint8Array);
      if ((n += ch.byteLength) > MAX_BODY) return [413, 'REQUEST_TOO_LARGE', 'Too large.'];
      buf.push(ch);
    }
    const raw = Buffer.concat(buf).toString('utf8').trim(),
      p: unknown = raw ? JSON.parse(raw) : null;
    return isObj(p) ? p : [400, 'INVALID_REQUEST', 'Object required.'];
  } catch {
    return [400, 'INVALID_JSON', 'Invalid JSON.'];
  }
}

function parseStart(b: Obj) {
  if (!only(b, ['profileId', 'source', 'idempotencyKey'])) return;
  const pid = b['profileId'] === undefined ? undefined : txt(b['profileId'], 128),
    key = b['idempotencyKey'] === undefined ? `rep-${randomUUID()}` : idOf(b['idempotencyKey']),
    s = b['source'];
  if ((b['profileId'] !== undefined && !pid) || !key || !isObj(s)) return;
  if (s['kind'] === 'catalog') {
    return only(s, ['kind', 'caseIds']) && Array.isArray(s['caseIds']) && s['caseIds'].length && listOk(s['caseIds'], 128, 128)
      ? { ...(pid ? { profileId: pid } : {}), idempotencyKey: key, source: s }
      : undefined;
  }
  if (s['kind'] !== 'bug' || !only(s, ['kind', 'repositoryId', 'checkSetId', 'bugInput']) || !txt(s['repositoryId'], 128) || !txt(s['checkSetId'], 128) || !isObj(s['bugInput'])) return;
  const bug = s['bugInput'];
  if (!only(bug, ['goal', 'observedBehavior', 'expectedBehavior', 'reproduction', 'acceptanceCriteria', 'constraints'])) return;
  if (!txt(bug['goal']) || !txt(bug['observedBehavior']) || !txt(bug['expectedBehavior']) || (bug['reproduction'] !== undefined && typeof bug['reproduction'] !== 'string')) return;
  if ((bug['acceptanceCriteria'] !== undefined && !listOk(bug['acceptanceCriteria'], 16, 1024)) || (bug['constraints'] !== undefined && !listOk(bug['constraints'], 16, 1024))) return;
  return { ...(pid ? { profileId: pid } : {}), idempotencyKey: key, source: s };
}

function parseDecision(b: Obj) {
  if (!only(b, ['presentationDigest', 'expectedVersion', 'decision', 'idempotencyKey'])) return;
  const pd = b['presentationDigest'],
    ev = intOf(b['expectedVersion'], 1),
    dec = b['decision'],
    key = idOf(b['idempotencyKey']);
  return typeof pd === 'string' && SHA_RE.test(pd) && ev !== undefined && (dec === 'approve' || dec === 'reject') && key
    ? { presentationDigest: pd, expectedVersion: ev, decision: dec, idempotencyKey: key }
    : undefined;
}

function parseContinue(b: Obj) {
  if (!only(b, ['kind', 'expectedTaskVersion', 'expectedControlVersion', 'feedback', 'decisionRef', 'idempotencyKey'])) return;
  const k = b['kind'],
    tv = intOf(b['expectedTaskVersion'], 1),
    cv = intOf(b['expectedControlVersion'], 0),
    fb = b['feedback'] === undefined ? undefined : txt(b['feedback'], 4096),
    dr = b['decisionRef'] === undefined ? undefined : idOf(b['decisionRef']),
    key = b['idempotencyKey'] === undefined ? `dir-${randomUUID()}` : idOf(b['idempotencyKey']);
  return (k === 'resume' || k === 'revise' || k === 'end') && tv !== undefined && cv !== undefined && (b['feedback'] === undefined || fb) && (b['decisionRef'] === undefined || dr) && key
    ? { kind: k, expectedTaskVersion: tv, expectedControlVersion: cv, feedback: fb, decisionRef: dr, idempotencyKey: key }
    : undefined;
}

function parseAnswer(b: Obj) {
  if (!only(b, ['questionId', 'questionDigest', 'experimentVersion', 'expectedVersion', 'answers', 'idempotencyKey'])) return;
  const qid = idOf(b['questionId']),
    qd = b['questionDigest'],
    ev = intOf(b['expectedVersion'] ?? b['experimentVersion'], 1),
    key = b['idempotencyKey'] === undefined ? `ans-${randomUUID()}` : idOf(b['idempotencyKey']),
    raw = b['answers'];
  return qid && typeof qd === 'string' && QD_RE.test(qd) && ev !== undefined && key && Array.isArray(raw) && raw.length && listOk(raw, 16, 1024)
    ? { questionId: qid, questionDigest: qd, expectedVersion: ev, answers: (raw as string[]).map(s => s.trim()), idempotencyKey: key }
    : undefined;
}

function originOf(c: ConversationRepairContext) {
  const raw = c.isMissingRepairHost() ? undefined : c.getTargetUrl();
  if (!raw) return undefined;
  try {
    return new URL(raw).origin;
  } catch {
    return undefined;
  }
}

function upErr(up: { ok: true; status: number; body: unknown } | { ok: false; status: number; c: string; m: string }) {
  if (!up.ok) return { c: up.c, m: up.m };
  const fb = `HTTP_${up.status}`,
    e = isObj(up.body) ? up.body['error'] : undefined,
    c = codeOf(isObj(e) ? e['code'] : e, fb),
    raw = isObj(e) && typeof e['message'] === 'string' ? e['message'] : typeof e === 'string' ? e : c;
  return { c, m: sanitizeActivityText(raw, 240) };
}

function makeOps(ctx: ConversationRepairContext, o: string) {
  const emit = (id: string, kind: ActivityKind, stage: string, summary: string, eid?: string, code?: string, extra?: Obj) =>
    ctx.activity.emit(id, { kind, stage, summary, ...(code ? { outcomeCode: codeOf(code) } : {}), ...(eid || extra ? { optionalFields: { ...(eid ? { experimentId: eid } : {}), ...extra } } : {}) });
  const fail = (id: string, code: string, msg: string, eid?: string) => emit(id, 'failed', 'failed', msg, eid, code);

  async function callUp(m: 'GET' | 'POST', p: string, b?: unknown) {
    let status = 502;
    try {
      const r = await (ctx.fetch ?? globalThis.fetch)(`${o}${p}`, {
        method: m,
        headers: { 'x-operator-token': ctx.operatorToken, origin: o, ...(m === 'POST' ? { 'content-type': 'application/json' } : {}) },
        signal: AbortSignal.timeout(ctx.timeoutMs ?? TIMEOUT_MS),
        ...(m === 'POST' ? { body: JSON.stringify(b ?? {}) } : {}),
      });
      status = r.status;
      const t = await r.text();
      return { ok: true as const, status, body: t ? (JSON.parse(t) as unknown) : null };
    } catch (err) {
      if (err instanceof SyntaxError) return { ok: false as const, status: status >= 400 ? status : 502, c: 'UPSTREAM_INVALID_JSON', m: 'Non-JSON.' };
      const to = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      return { ok: false as const, status: to ? 504 : 502, c: to ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_UNREACHABLE', m: to ? 'Timed out.' : 'Unreachable.' };
    }
  }

  async function callOk(aid: string, m: 'GET' | 'POST', p: string, b?: unknown, res?: ServerResponse) {
    const up = await callUp(m, p, b);
    if (up.ok && up.status < 400) return up.body;
    const e = upErr(up);
    fail(aid, e.c, e.m);
    if (res) sendErr(res, up.status, e.c, e.m, aid);
    return undefined;
  }

  function project(aid: string, exp: Obj, tr: { idx: number; fc: boolean; diff: boolean }) {
    const eid = String(exp['id']),
      ms = Array.isArray(exp['milestones']) ? exp['milestones'] : [];
    for (; tr.idx < ms.length; tr.idx += 1) {
      const m = ms[tr.idx];
      if (!isObj(m)) continue;
      const k = typeof m['kind'] === 'string' ? m['kind'] : 'stage_update',
        st = STAGES[k] ?? k,
        out = typeof m['outcome'] === 'string' ? m['outcome'] : 'info',
        sum = txt(m['summary']) ?? st;
      if (out === 'failure' || (k === 'investigation_completed' && /fail/iu.test(sum))) tr.fc = true;
      emit(aid, 'progress', st, sum, eid, undefined, { outcome: out });
    }
    const st = typeof exp['status'] === 'string' ? exp['status'] : '';
    if (!tr.fc && ['waiting-approval', 'completed', 'implemented-unverified'].includes(st)) {
      tr.fc = true;
      emit(aid, 'progress', 'failing_check', 'No failing check.', eid, undefined, { failingCheckObserved: false });
    }
    const rep = isObj(exp['workflowReport']) ? exp['workflowReport'] : undefined,
      diff = rep && isObj(rep['diff']) ? rep['diff'] : undefined,
      cnt = diff && Array.isArray(diff['changedFiles']) ? diff['changedFiles'].length : 0;
    if (!tr.diff && diff && (typeof diff['patch'] === 'string' || cnt > 0)) {
      tr.diff = true;
      ctx.activity.emit(aid, { kind: 'progress', stage: 'diff_available', summary: 'Diff available.', ...(cnt > 0 ? { counts: { changedFiles: cnt } } : {}), optionalFields: { experimentId: eid } });
    }
  }

  async function pollSettled(aid: string, init: Obj, fcInit = false) {
    const tr = { idx: 0, fc: fcInit, diff: false };
    let cur = init;
    project(aid, cur, tr);
    for (let i = 0; cur['status'] === 'running' && i < MAX_POLLS; i += 1) {
      await new Promise<void>(r => setTimeout(r, POLL_MS));
      const b = await callOk(aid, 'GET', `/api/experiments/${encodeURIComponent(String(cur['id']))}`);
      if (b === undefined) return;
      const next = expOf(b);
      if (!next) return void fail(aid, 'INVALID_EXPERIMENT_RESPONSE', 'Invalid state.');
      cur = next;
      project(aid, cur, tr);
    }
    if (cur['status'] === 'running') return void fail(aid, 'POLL_TIMEOUT', 'Poll timeout.');
    const eid = String(cur['id']),
      st = typeof cur['status'] === 'string' ? cur['status'] : 'incomplete',
      ver = intOf(cur['version'], 0),
      code = st.toUpperCase().replace(/-/g, '_'),
      d = { status: st, ...(ver !== undefined ? { version: ver } : {}) };
    if (st === 'waiting-approval' || st === 'waiting-info') emit(aid, 'waiting', st === 'waiting-approval' ? 'approval_pending' : 'clarification_pending', 'Awaiting input.', eid, code, d);
    else if (st === 'completed') emit(aid, 'completed', 'deliver', 'Completed.', eid, code, d);
    else fail(aid, code, 'Ended without completion.', eid);
  }

  async function contDir(aid: string, eid: string, dr: Obj, pfx: string) {
    const rcpt = isObj(dr['receipt']) ? dr['receipt'] : undefined,
      de = expOf(dr),
      ref = rcpt ? idOf(rcpt['receiptRef']) : undefined,
      ver = de ? intOf(de['version'], 1) : undefined;
    if (!ref || ver === undefined) return void fail(aid, 'CONTINUATION_UNAVAILABLE', 'Missing receipt.', eid);
    const b = await callOk(aid, 'POST', `/api/experiments/${encodeURIComponent(eid)}/continue`, { idempotencyKey: `${pfx}-cont`, expectedVersion: ver, directionRef: ref });
    const exp = b === undefined ? undefined : expOf(b);
    if (b !== undefined && !exp) return void fail(aid, 'INVALID_EXPERIMENT_RESPONSE', 'Invalid continuation.', eid);
    if (exp) await pollSettled(aid, exp, true);
  }

  async function resumeApp(aid: string, eid: string, decRef: string, pfx: string) {
    const f = await callUp('GET', `/api/experiments/${encodeURIComponent(eid)}`);
    if (!f.ok || f.status >= 400) {
      if (f.ok && f.status === 404) return void emit(aid, 'completed', 'approval_recorded', 'Approved.', eid, 'APPROVED');
      const e = upErr(f);
      return void fail(aid, e.c, e.m, eid);
    }
    const ctrl = expOf(f.body)?.['control'],
      tv = isObj(ctrl) ? intOf(ctrl['taskVersion'], 1) : undefined,
      cv = isObj(ctrl) ? intOf(ctrl['controlVersion'], 0) : undefined;
    if (tv === undefined || cv === undefined) return void emit(aid, 'completed', 'approval_recorded', 'Approved.', eid, 'APPROVED');
    const db = await callOk(aid, 'POST', `/api/experiments/${encodeURIComponent(eid)}/directions`, {
      idempotencyKey: `${pfx}-dir`,
      kind: 'resume',
      expectedTaskVersion: tv,
      expectedControlVersion: cv,
      decisionRef: decRef,
    });
    const dr = db === undefined ? undefined : unwrap(db);
    if (db !== undefined && !dr) return void fail(aid, 'INVALID_DIRECTION_RESPONSE', 'Bad direction.', eid);
    if (dr) await contDir(aid, eid, dr, pfx);
  }

  async function admit<T>(req: IncomingMessage, res: ServerResponse, scope: string, bind: (v: T) => string, parse: (b: Obj) => T | undefined, eid?: string) {
    const body = await readBody(req);
    if (Array.isArray(body)) return void sendErr(res, ...body);
    const v = parse(body);
    if (!v) return void sendErr(res, 400, 'INVALID_REQUEST', 'Invalid request payload.');
    const slot = ctx.activity.allocate({ ownerScope: scope, workflow: 'repair', bindingKey: bind(v) });
    if (!slot.ok) return void sendErr(res, slot.status, slot.code, 'Capacity exhausted.');
    emit(slot.activityId, 'started', 'admitted', 'Admitted.', eid);
    return { v, id: slot.activityId };
  }

  return { emit, fail, callUp, callOk, pollSettled, contDir, resumeApp, admit };
}

export async function handleConversationRepairRoute(req: IncomingMessage, res: ServerResponse, urlPath: string, callerScope: string, ctx: ConversationRepairContext): Promise<boolean> {
  const route = matchWorkspaceRoute(req.method ?? 'GET', urlPath);
  if (!route || !route.name.startsWith('repair')) return false;
  const origin = originOf(ctx);
  if (!origin) return (sendErr(res, 503, 'REAL_REPAIR_HOST_REQUIRED', 'Configure --host or --target.'), true);
  const ops = makeOps(ctx, origin);

  if (route.name === 'repairStartAsync') {
    const a = await ops.admit(req, res, callerScope, v => `rep-s:${v.idempotencyKey}`, parseStart);
    if (!a) return true;
    okRes(res, { activityId: a.id });
    void (async () => {
      ops.emit(a.id, 'progress', 'investigating', 'Starting investigation.');
      const b = await ops.callOk(a.id, 'POST', '/api/experiments', { ...(a.v.profileId ? { profileId: a.v.profileId } : {}), idempotencyKey: a.v.idempotencyKey, source: a.v.source });
      const exp = b === undefined ? undefined : expOf(b);
      if (b !== undefined && !exp) return void ops.fail(a.id, 'INVALID_EXPERIMENT_RESPONSE', 'Invalid response.');
      if (exp) await ops.pollSettled(a.id, exp);
    })();
    return true;
  }

  const rawId = idOf(route.params['id']);
  if (!rawId) return (sendErr(res, 400, 'INVALID_ID', 'Invalid ID.'), true);
  const enc = encodeURIComponent(rawId);
  const rej = (aid: string, s: number, code: string, msg: string) => (ops.fail(aid, code, msg, rawId), sendErr(res, s, code, msg, aid), true);

  if (route.name === 'repairStateRefresh' || route.name === 'repairApprovalRead') {
    const up = await ops.callUp('GET', `/api/experiments/${enc}${route.name === 'repairApprovalRead' ? '/approval' : ''}`);
    if (up.ok && up.status < 400) sendJson(res, up.status, up.body ?? { ok: true, result: null });
    else {
      const e = upErr(up);
      sendErr(res, up.status, e.c, e.m);
    }
    return true;
  }

  const postOp = async <T extends { idempotencyKey: string }>(p: string, sub: string, parse: (b: Obj) => T | undefined) => {
    const a = await ops.admit(req, res, callerScope, v => `${p}:${rawId}:${v.idempotencyKey}`, parse, rawId);
    const up = a ? await ops.callOk(a.id, 'POST', `/api/experiments/${enc}/${sub}`, a.v, res) : undefined;
    return a && up !== undefined ? { v: a.v, id: a.id, up } : undefined;
  };

  if (route.name === 'repairDecisionAsync') {
    const op = await postOp('rep-d', 'decision', parseDecision);
    if (!op) return true;
    const r = unwrap(op.up),
      out = r?.['outcome'],
      ref = idOf(r?.['eventRef']);
    if (op.v.decision === 'reject') {
      return (out !== 'paused' && out !== 'ok') || !ref
        ? rej(op.id, 409, codeOf(r?.['safeReasonCode'], 'DECISION_NOT_CONFIRMED'), 'Not confirmed.')
        : (ops.emit(op.id, 'waiting', 'rejected', 'Rejected.', rawId, 'REJECTED'), okRes(res, { activityId: op.id, decision: r }), true);
    }
    if (out !== 'ok' || !ref) {
      const s = out === 'stale' || out === 'conflict' || out === 'paused' ? 409 : 503;
      return rej(op.id, s, codeOf(r?.['safeReasonCode'], out === 'uncertain' ? 'DECISION_UNCERTAIN' : 'DECISION_NOT_CONFIRMED'), 'Not confirmed.');
    }
    ops.emit(op.id, 'progress', 'approval_recorded', 'Approved.', rawId);
    okRes(res, { activityId: op.id, decision: r });
    void ops.resumeApp(op.id, rawId, ref, op.v.idempotencyKey);
    return true;
  }

  if (route.name === 'repairContinueAsync') {
    const op = await postOp('rep-c', 'directions', parseContinue);
    if (!op) return true;
    const dr = unwrap(op.up);
    if (!dr) return rej(op.id, 502, 'INVALID_DIRECTION_RESPONSE', 'Bad direction.');
    okRes(res, { activityId: op.id, direction: dr });
    if (op.v.kind === 'end') ops.emit(op.id, 'completed', 'ended', 'Stopped.', rawId, 'ENDED');
    else {
      ops.emit(op.id, 'progress', 'direction_recorded', `Direction ${op.v.kind} accepted.`, rawId);
      void ops.contDir(op.id, rawId, dr, op.v.idempotencyKey);
    }
    return true;
  }

  if (route.name === 'repairAnswerAsync') {
    const op = await postOp('rep-a', 'answers', parseAnswer);
    if (!op) return true;
    const exp = expOf(op.up);
    if (!exp) return rej(op.id, 502, 'INVALID_EXPERIMENT_RESPONSE', 'Bad state.');
    okRes(res, { activityId: op.id, experiment: exp });
    ops.emit(op.id, 'progress', 'answers_recorded', 'Answers recorded.', rawId);
    await ops.pollSettled(op.id, exp);
    return true;
  }
  return false;
}
