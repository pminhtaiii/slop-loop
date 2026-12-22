import { REPAIR_PROGRESS_TYPE } from './repair-progress.ts';
import { randomUUID } from 'node:crypto';
import { sanitizeActivityText } from './workspace-ui-activity.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { text } from 'node:stream/consumers';

type RepairHint = (id: unknown, operation: unknown, tool?: unknown, update?: unknown, admittedRefs?: unknown) => void;
interface RepairResponse {
  readonly status: number;
  text(): Promise<string>;
}

/** Decode bounded progress lines, then preserve the original JSON body and HTTP status. */
export async function readProgress(res: AsyncIterable<string>, admitted: RepairHint): Promise<RepairResponse> {
  let pending = '';
  let status: number | undefined;

  for await (const chunk of res) {
    pending += chunk;
    while (status === undefined) {
      const end = pending.indexOf('\n');
      if (Buffer.byteLength(end < 0 ? pending : pending.slice(0, end)) > 4096) throw new Error('Oversized repair progress');
      if (end < 0) break;
      const line = pending.slice(0, end);
      pending = pending.slice(end + 1);
      if (/^[2-5][0-9]{2}$/u.test(line)) {
        status = Number(line);
        break;
      }
      const frame: unknown = JSON.parse(line);
      if (!isObj(frame)) throw new Error('Invalid repair progress');
      admitted(frame['id'], frame['operation'], frame['tool'], frame['update'], frame['admittedRefs']);
    }
  }
  if (!status) throw new Error('Missing repair result');
  return { status, text: async () => pending };
}

/** Native HTTP exposes 103 hints and keeps the explicit deadline even when execution takes longer than fetch's header timeout. */
export function executeRepair(url: URL, headers: Record<string, string>, body: string, signal: AbortSignal, admitted: RepairHint): Promise<RepairResponse> {
  return new Promise<RepairResponse>((resolve, reject) => {
    const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = request(url, { method: 'POST', headers: { ...headers, 'x-studio-progress': '1', 'x-studio-milestones': '1', 'x-studio-previews': '1' }, signal }, res => {
      if (res.statusCode === 200 && res.headers['content-type'] === REPAIR_PROGRESS_TYPE) {
        res.setEncoding('utf8');
        resolve(
          readProgress(res, admitted).catch(error => {
            signal.throwIfAborted();
            throw error;
          }),
        );
        return;
      }
      resolve({
        status: res.statusCode ?? 502,
        text: async () => {
          try {
            return await text(res);
          } catch (error) {
            // A deadline during a partial body can surface as ECONNRESET.
            signal.throwIfAborted();
            throw error;
          }
        },
      });
    });
    req.on('information', info => {
      const id = info.headers['x-experiment-id'];
      if (info.statusCode === 103 && id) admitted(id, info.headers['x-repair-operation'], info.headers['x-repair-tool']);
    });
    req.on('error', reject);
    req.end(body);
  });
}

const MAX_BODY = 64 * 1024;
type Obj = Record<string, unknown>;
const CODE_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u;
export const codeOf = (v: unknown, fb = 'UPSTREAM_ERROR'): string => (typeof v === 'string' && CODE_RE.test(v) ? v : fb);
export const sendJson = (res: ServerResponse, s: number, body: unknown): void => {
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

export const okRes = (res: ServerResponse, result: unknown): void => sendJson(res, 202, { ok: true, result });
export const sendErr = (res: ServerResponse, s: number, c: string, m: string, aid?: string): void =>
  sendJson(res, s, { ok: false, error: { code: codeOf(c, 'REQUEST_FAILED'), message: sanitizeActivityText(m, 240), ...(aid ? { activityId: aid } : {}) } });

export const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v) as object | null);

export async function readBody(req: IncomingMessage): Promise<Obj | [number, string, string]> {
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

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
export const only = (o: Obj, ks: readonly string[]): boolean => Object.keys(o).every(k => ks.includes(k));
export const txt = (v: unknown, max = 4096): string | undefined => (typeof v === 'string' && v.trim() && Buffer.byteLength(v, 'utf8') <= max ? v.trim() : undefined);
export const listOk = (v: unknown, maxI: number, maxB: number): boolean => Array.isArray(v) && v.length <= maxI && v.every(x => txt(x, maxB));
export const idOf = (v: unknown): string | undefined => (typeof v === 'string' && ID_RE.test(v) ? v : undefined);

export function refusedStart(status: number, body: unknown): boolean {
  if (!isObj(body) || !only(body, ['ok', 'error']) || ('ok' in body && body['ok'] !== false)) return false;
  const error = body['error'];
  if (isObj(error) && (!only(error, ['code', 'message']) || ('message' in error && typeof error['message'] !== 'string'))) return false;
  const code = isObj(error) ? error['code'] : error;
  return (status === 409 && (code === 'EXPERIMENT_ACTIVE' || code === 'CONFLICTING_REPLAY')) || (status === 503 && code === 'PROFILE_MISMATCH');
}

// Owners can return a raw snapshot or a success envelope. Never unwrap a refusal as success.
export function unwrap(body: unknown): Obj | undefined {
  if (!isObj(body) || 'error' in body || ('ok' in body && body['ok'] !== true)) return;
  if (!('result' in body)) return 'ok' in body ? undefined : body;
  const result = body['result'];
  return body['ok'] === true && isObj(result) && !('error' in result) && !('ok' in result) ? result : undefined;
}

const statuses = new Set(['running', 'waiting-info', 'waiting-approval', 'completed', 'failed', 'incomplete', 'implemented-unverified']);

export function expOf(body: unknown, direction = false): Obj | undefined {
  const result = unwrap(body);
  if (!result) return;
  const exp = 'experiment' in result ? result['experiment'] : result;
  if (!isObj(exp) || !idOf(exp['id']) || 'error' in exp || 'ok' in exp) return;
  if ('version' in exp && intOf(exp['version'], 0) === undefined) return;
  // Direction receipts may carry only the experiment identity and version.
  if (direction && !('status' in exp)) return exp;
  return typeof exp['status'] === 'string' && statuses.has(exp['status']) ? exp : undefined;
}

export function parseStart(b: Obj): { profileId?: string; source: Obj; idempotencyKey: string } | undefined {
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

const SHA_RE = /^sha256:[a-f0-9]{64}$/u;
const QD_RE = /^(?:sha256:)?[a-f0-9]{64}$/u;
export const intOf = (v: unknown, min: number): number | undefined => (typeof v === 'number' && Number.isSafeInteger(v) && v >= min ? v : undefined);
export function parseDecision(b: Obj): { presentationDigest: string; expectedVersion: number; decision: 'approve' | 'reject'; idempotencyKey: string } | undefined {
  if (!only(b, ['presentationDigest', 'expectedVersion', 'decision', 'idempotencyKey'])) return;
  const pd = b['presentationDigest'],
    ev = intOf(b['expectedVersion'], 1),
    dec = b['decision'],
    key = idOf(b['idempotencyKey']);
  return typeof pd === 'string' && SHA_RE.test(pd) && ev !== undefined && (dec === 'approve' || dec === 'reject') && key
    ? { presentationDigest: pd, expectedVersion: ev, decision: dec, idempotencyKey: key }
    : undefined;
}

export function parseContinue(
  b: Obj,
):
  | { kind: 'resume' | 'revise' | 'end'; expectedTaskVersion: number; expectedControlVersion: number; feedback: string | undefined; decisionRef: string | undefined; idempotencyKey: string }
  | undefined {
  if (!only(b, ['kind', 'expectedTaskVersion', 'expectedControlVersion', 'feedback', 'decisionRef', 'idempotencyKey'])) return;
  const k = b['kind'],
    tv = intOf(b['expectedTaskVersion'], k === 'end' ? 0 : 1),
    cv = intOf(b['expectedControlVersion'], 0),
    fb = b['feedback'] === undefined ? undefined : txt(b['feedback'], 4096),
    dr = b['decisionRef'] === undefined ? undefined : idOf(b['decisionRef']),
    key = b['idempotencyKey'] === undefined ? `dir-${randomUUID()}` : idOf(b['idempotencyKey']);
  return (k === 'resume' || k === 'revise' || k === 'end') && tv !== undefined && cv !== undefined && (b['feedback'] === undefined || fb) && (b['decisionRef'] === undefined || dr) && key
    ? { kind: k, expectedTaskVersion: tv, expectedControlVersion: cv, feedback: fb, decisionRef: dr, idempotencyKey: key }
    : undefined;
}

export function parseAnswer(b: Obj): { questionId: string; questionDigest: string; expectedVersion: number; answers: string[]; idempotencyKey: string } | undefined {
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

export function upErr(up: { ok: true; status: number; body: unknown } | { ok: false; status: number; c: string; m: string }): { c: string; m: string } {
  if (!up.ok) return { c: up.c, m: up.m };
  const fb = `HTTP_${up.status}`,
    e = isObj(up.body) ? up.body['error'] : undefined,
    c = codeOf(isObj(e) ? e['code'] : e, fb),
    raw = isObj(e) && typeof e['message'] === 'string' ? e['message'] : typeof e === 'string' ? e : c;
  return { c, m: sanitizeActivityText(raw, 240) };
}
