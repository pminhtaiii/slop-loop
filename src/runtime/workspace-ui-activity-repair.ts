/** Conversational UC-03 repair & UC-05 approval HTTP/SSE route handler for Studio. */
import { requestTargets, type StructuredSlot } from './studio-targets.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  sendJson,
  sendErr,
  okRes,
  codeOf,
  refusedStart,
  expOf,
  unwrap,
  executeRepair,
  isObj,
  readBody,
  parseStart,
  only,
  txt,
  intOf,
  parseDecision,
  parseContinue,
  parseAnswer,
  idOf,
} from './workspace-ui-repair-request.ts';
import { sanitizeActivityText, type ActivityKind, type WorkspaceActivityRegistry } from './workspace-ui-activity.ts';
import { matchWorkspaceRoute } from './workspace-ui-routes.ts';

const TIMEOUT_MS = 120_000;
const STAGES: Readonly<Record<string, string>> = {
  investigation_completed: 'investigate',
  plan_proposed: 'proposed_plan',
  plan_approved: 'approval_recorded',
  patch_applied: 'patch_applied',
  verification_completed: 'verify',
  review_completed: 'review',
  replan_triggered: 'replan',
  task_completed: 'deliver',
};

export interface ConversationRepairContext {
  readonly activity: WorkspaceActivityRegistry;
  readonly acceptVersion?: ((id: string, version: number | undefined, experiment: Obj) => boolean) | undefined;
  readonly getTargetUrl: () => string | undefined;
  readonly isMissingRepairHost: () => boolean;
  readonly operatorToken: string;
  readonly fetch?: typeof globalThis.fetch | undefined;
  readonly executionTimeoutMs?: number | undefined;
  readonly timeoutMs?: number | undefined;
}

type Obj = Record<string, unknown>;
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

  let executionId: string | undefined;
  async function callUp(m: 'GET' | 'POST', p: string, b?: unknown, aid?: string, remember?: (id: string, provisional: boolean) => void) {
    let status = 502;
    try {
      const execution = m === 'POST' && (p === '/api/experiments' || p.endsWith('/continue'));
      const signal = AbortSignal.timeout((execution ? ctx.executionTimeoutMs : undefined) ?? ctx.timeoutMs ?? TIMEOUT_MS);
      const headers = { 'x-operator-token': ctx.operatorToken, origin: o, ...(m === 'POST' ? { 'content-type': 'application/json' } : {}) };
      const body = JSON.stringify(b ?? {});
      const r =
        execution && (!ctx.fetch || ctx.fetch === globalThis.fetch)
          ? await executeRepair(new URL(o + p), headers, body, signal, hint => {
              const id = idOf(hint);
              if (id && aid && p === '/api/experiments' && !executionId) {
                executionId = id;
                remember?.(id, true);
                emit(aid, 'progress', 'investigating', 'Experiment started.', id);
              }
            })
          : await (ctx.fetch ?? globalThis.fetch)(o + p, { method: m, redirect: 'error', headers, signal, ...(m === 'POST' ? { body } : {}) });
      status = r.status;
      const t = await r.text();
      const result: unknown = t ? JSON.parse(t) : null;
      if (executionId && status < 300 && expOf(result)?.['id'] !== executionId) return { ok: false as const, status: 502, c: 'INVALID_EXPERIMENT_RESPONSE', m: 'Wrong experiment.' };
      return { ok: true as const, status, body: result };
    } catch (err) {
      if (err instanceof SyntaxError) return { ok: false as const, status: status >= 400 ? status : 502, c: 'UPSTREAM_INVALID_JSON', m: 'Non-JSON.' };
      const to = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      return { ok: false as const, status: to ? 504 : 502, c: to ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_UNREACHABLE', m: to ? 'Timed out.' : 'Unreachable.' };
    }
  }

  async function callOk(aid: string, m: 'GET' | 'POST', p: string, b?: unknown, res?: ServerResponse) {
    const up = await callUp(m, p, b, aid);
    if (up.ok && up.status >= 200 && up.status < 300) return up.body;
    const e = upErr(up);
    if (executionId && !up.ok && up.c === 'UPSTREAM_TIMEOUT') {
      emit(aid, 'waiting', 'status_unknown', 'Wait expired. Reload owner state before taking action.', executionId, up.c);
      return undefined;
    }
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
        st = STAGES[k] ?? 'stage_update',
        out = typeof m['outcome'] === 'string' ? m['outcome'] : 'info',
        sum = txt(m['summary']) ?? st;
      if (out === 'failure' || (k === 'investigation_completed' && /fail/iu.test(sum))) tr.fc = true;
      emit(aid, 'progress', st, 'Milestone recorded.', eid, undefined, { outcome: out === 'success' || out === 'failure' ? out : 'info' });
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

  async function projectResult(aid: string, init: Obj, fcInit = false) {
    const tr = { idx: 0, fc: fcInit, diff: false };
    const id = String(init['id']);
    const stale = () => emit(aid, 'waiting', 'status_unknown', 'Stale experiment state. Reload before continuing.', id);
    const version = intOf(init['version'], 0);
    if (ctx.acceptVersion && !ctx.acceptVersion(id, version, init)) return void stale();
    let cur = init;
    project(aid, cur, tr);
    if (cur['status'] === 'running') {
      const b = await callOk(aid, 'GET', `/api/experiments/${encodeURIComponent(String(cur['id']))}`);
      if (b === undefined) return;
      const next = expOf(b);
      if (!next || next['id'] !== cur['id']) return void fail(aid, 'INVALID_EXPERIMENT_RESPONSE', 'Invalid state.');
      const nextVersion = intOf(next['version'], 0);
      if ((version !== undefined && (nextVersion ?? -1) < version) || (ctx.acceptVersion && !ctx.acceptVersion(id, nextVersion, next))) return void stale();
      cur = next;
      project(aid, cur, tr);
    }
    if (cur['status'] === 'running') return void emit(aid, 'waiting', 'running', 'Still running. Reload owner state.', String(cur['id']));
    const eid = String(cur['id']),
      st = typeof cur['status'] === 'string' ? cur['status'] : 'incomplete',
      ver = intOf(cur['version'], 0),
      code = st.toUpperCase().replace(/-/g, '_'),
      d = { status: st, ...(ver !== undefined ? { version: ver } : {}) };
    if (st === 'waiting-approval' || st === 'waiting-info') emit(aid, 'waiting', st === 'waiting-approval' ? 'approval_pending' : 'clarification_pending', 'Awaiting input.', eid, code, d);
    else if (st === 'completed') {
      const milestones: unknown[] = Array.isArray(cur['milestones']) ? cur['milestones'] : [];
      const latest = milestones.findLast(m => isObj(m) && (m['kind'] === 'verification_completed' || m['kind'] === 'patch_applied'));
      if (isObj(latest) && latest['kind'] === 'verification_completed' && latest['outcome'] === 'failure') fail(aid, 'VERIFICATION_FAILED', 'Verification failed.', eid);
      else emit(aid, 'completed', 'deliver', 'Completed.', eid, code, d);
    } else fail(aid, code, 'Ended without completion.', eid);
  }

  async function contDir(aid: string, eid: string, dr: Obj, pfx: string) {
    const rcpt = isObj(dr['receipt']) ? dr['receipt'] : undefined,
      de = expOf(dr, true),
      ref = rcpt ? idOf(rcpt['receiptRef']) : undefined,
      ver = de ? intOf(de['version'], 1) : undefined;
    if (!ref || ver === undefined) return void fail(aid, 'CONTINUATION_UNAVAILABLE', 'Missing receipt.', eid);
    executionId = eid;
    const b = await callOk(aid, 'POST', `/api/experiments/${encodeURIComponent(eid)}/continue`, { idempotencyKey: `${pfx}-cont`, expectedVersion: ver, directionRef: ref });
    const exp = b === undefined ? undefined : expOf(b);
    if (b !== undefined && exp?.['id'] !== eid) return void fail(aid, 'INVALID_EXPERIMENT_RESPONSE', 'Invalid continuation.', eid);
    if (exp) await projectResult(aid, exp, true);
  }

  async function admit<T>(req: IncomingMessage, res: ServerResponse, scope: string, bind: (v: T) => string, parse: (b: Obj) => T | undefined | Promise<T | undefined>, eid?: string) {
    const body = await readBody(req);
    if (Array.isArray(body)) return void sendErr(res, ...body);
    const registry = !eid ? requestTargets(req) : undefined;
    const targets = 'selection' in body ? registry : undefined;
    const key = targets && idOf(body['idempotencyKey']);
    if (targets && !key) return void sendErr(res, 400, 'INVALID_REQUEST', 'Invalid request payload.');
    const prior = key && targets?.structuredStart(scope, 'rep-s:' + key, body);
    if (prior) {
      if (!prior.ok) return void sendErr(res, prior.status, prior.code, 'Cannot admit request.');
      return void okRes(res, { activityId: prior.activityId });
    }
    if (registry?.pendingRepairs.has(scope)) return void sendErr(res, 409, 'ADMISSION_UNKNOWN', 'Reconcile the current repair with the operator.');
    const v = await parse(body);
    if (!v) return void sendErr(res, 400, 'INVALID_REQUEST', 'Invalid request payload.');
    const bindingKey = bind(v);
    const allocate = () => ctx.activity.allocate({ ownerScope: scope, workflow: 'repair', bindingKey });
    const slot: StructuredSlot = targets?.structuredStart(scope, bindingKey, body, allocate) ?? allocate();
    if (!slot.ok) return void sendErr(res, slot.status, slot.code, 'Cannot admit request.');
    if (slot.replay) return void okRes(res, { activityId: slot.activityId });
    emit(slot.activityId, 'started', 'admitted', 'Admitted.', eid);
    return { v, id: slot.activityId, release: slot.release };
  }

  async function start(aid: string, body: NonNullable<ReturnType<typeof parseStart>>, remember: (id: string, provisional: boolean) => void, release?: () => Promise<void>): Promise<true | undefined> {
    emit(aid, 'progress', 'investigating', 'Starting investigation.');
    const up = await callUp('POST', '/api/experiments', body, aid, remember);
    const exp = up.ok && up.status >= 200 && up.status < 300 ? expOf(up.body) : undefined;
    if (exp) {
      remember(String(exp['id']), false);
      await projectResult(aid, exp);
      return;
    }
    // Only a definitive refusal without an earlier admission hint permits cleanup and retry.
    if (!executionId && up.ok && refusedStart(up.status, up.body)) {
      await release?.();
      const error = upErr(up);
      fail(aid, error.c, error.m);
      return true;
    }
    emit(aid, 'waiting', 'status_unknown', 'Outcome unknown. Reconcile with the operator.', executionId, up.ok ? undefined : up.c);
    return;
  }

  return { emit, fail, callUp, callOk, projectResult, contDir, admit, start };
}

/** Dispatch exactly once after intake reservation. Lost owner receipts are ambiguous. */
export async function startIntakeRepair(
  ctx: ConversationRepairContext,
  aid: string,
  body: NonNullable<ReturnType<typeof parseStart>>,
  remember: (id: string, provisional: boolean) => void,
  discard: () => Promise<void>,
): Promise<true | undefined> {
  const origin = originOf(ctx);
  if (!origin) return;
  return makeOps(ctx, origin).start(aid, body, remember, discard);
}

export async function handleConversationRepairRoute(req: IncomingMessage, res: ServerResponse, urlPath: string, callerScope: string, ctx: ConversationRepairContext): Promise<boolean> {
  const route = matchWorkspaceRoute(req.method ?? 'GET', urlPath);
  if (!route || !route.name.startsWith('repair')) return false;
  const origin = originOf(ctx);
  if (!origin) return (sendErr(res, 503, 'REAL_REPAIR_HOST_REQUIRED', 'Configure --host or --target.'), true);
  const targets = requestTargets(req);
  const owner = targets?.owner(callerScope, route.params['id'] ?? '');
  if (targets && route.name !== 'repairStartAsync' && !owner) return (sendErr(res, 409, 'OWNER_UNAVAILABLE', 'No unique repair owner. Reconcile with the operator.'), true);
  const acceptVersion = targets?.acceptVersion.bind(targets, callerScope);
  let ops = makeOps({ ...ctx, fetch: owner ?? ctx.fetch, acceptVersion }, origin);
  let selected: Awaited<ReturnType<NonNullable<typeof targets>['resolve']>>;

  if (route.name === 'repairStartAsync') {
    const a = await ops.admit<NonNullable<ReturnType<typeof parseStart>>>(
      req,
      res,
      callerScope,
      v => `rep-s:${v.idempotencyKey}`,
      async body => {
        if (!('selection' in body)) return parseStart(body);
        const bugInput = body['bugInput'];
        if (!only(body, ['selection', 'idempotencyKey', 'bugInput']) || !isObj(bugInput) || 'reproduction' in bugInput) return;
        selected = await targets?.resolve(req, body['selection']);
        if (!selected?.target.repair) return;
        const { profileId, repositoryId, checkSetId } = selected.target.repair;
        const { reproduction } = selected.target.repair;
        return parseStart({ profileId, idempotencyKey: body['idempotencyKey'], source: { kind: 'bug', repositoryId, checkSetId, bugInput: reproduction ? { ...bugInput, reproduction } : bugInput } });
      },
    );
    if (!a) return true;
    const selectedOwner = await selected?.prepareRepair().catch(() => undefined);
    if ((selected && !selectedOwner) || targets?.pendingRepairs.has(callerScope)) {
      a.release?.();
      await selected?.discard();
      const code = selected && !selectedOwner ? 'TARGET_UNAVAILABLE' : 'ADMISSION_UNKNOWN';
      ops.fail(a.id, code, 'Repair was not dispatched.');
      sendErr(res, 409, code, 'Repair was not dispatched.', a.id);
      return true;
    }
    if (selectedOwner) ops = makeOps({ ...ctx, fetch: selectedOwner, acceptVersion }, origin);
    targets?.pendingRepairs.add(callerScope);
    okRes(res, { activityId: a.id });
    void ops.start(
      a.id,
      a.v,
      (id, provisional) => {
        if (!provisional) targets?.pendingRepairs.delete(callerScope);
        targets?.remember(callerScope, id, selectedOwner ?? ctx.fetch ?? globalThis.fetch);
      },
      async () => {
        targets?.pendingRepairs.delete(callerScope);
        a.release?.();
        await selected?.discard();
      },
    );
    return true;
  }

  const rawId = idOf(route.params['id']);
  if (!rawId) return (sendErr(res, 400, 'INVALID_ID', 'Invalid ID.'), true);
  const enc = encodeURIComponent(rawId);
  const rej = (aid: string, s: number, code: string, msg: string) => (ops.fail(aid, code, msg, rawId), sendErr(res, s, code, msg, aid), true);

  if (route.name === 'repairStateRefresh' || route.name === 'repairApprovalRead') {
    const up = await ops.callUp('GET', `/api/experiments/${enc}${route.name === 'repairApprovalRead' ? '/approval' : ''}`);
    if (up.ok && up.status < 400 && route.name === 'repairStateRefresh') {
      const exp = expOf(up.body);
      if (exp?.['id'] !== rawId || (acceptVersion && !acceptVersion(rawId, intOf(exp['version'], 0), exp)))
        return (sendErr(res, 502, 'INVALID_EXPERIMENT_RESPONSE', 'Invalid or stale experiment.'), true);
    }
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
    ops.emit(op.id, 'waiting', 'approval_recorded', 'Approved. Choose whether to continue.', rawId, 'APPROVED');
    okRes(res, { activityId: op.id, decision: r });
    return true;
  }

  if (route.name === 'repairContinueAsync') {
    const op = await postOp('rep-c', 'directions', parseContinue);
    if (!op) return true;
    const dr = unwrap(op.up);
    const direction = expOf(dr, true);
    const version = direction && intOf(direction['version'], 1);
    if (!dr || direction?.['id'] !== rawId || version === undefined || (acceptVersion && !acceptVersion(rawId, version, direction)))
      return rej(op.id, 502, 'INVALID_DIRECTION_RESPONSE', 'Bad direction.');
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
    if (exp?.['id'] !== rawId) return rej(op.id, 502, 'INVALID_EXPERIMENT_RESPONSE', 'Bad state.');
    okRes(res, { activityId: op.id, experiment: exp });
    ops.emit(op.id, 'progress', 'answers_recorded', 'Answers recorded.', rawId);
    await ops.projectResult(op.id, exp);
    return true;
  }
  return false;
}
