/** Authenticated UC-02 loopback transport; workflow and durable effects belong to QuestionService. */
import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { QuestionCommandKind, QuestionService, QuestionServiceResult } from './question-service-types.ts';
export interface QuestionHttpServerOptions {
  readonly service: QuestionService;
  readonly operatorToken: string;
  readonly port?: number;
  readonly allowedOrigins?: readonly string[];
}
export interface QuestionHttpServer {
  readonly origin: string;
  close(): Promise<void>;
}
const BASE = '/api/uc02';
const MAX_BODY = 512 * 1024;
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;
const KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const STATUS = { 'invalid-input': 400, 'not-found': 404, conflict: 409, busy: 409, blocked: 503 } as const;
class RequestFailure extends Error {
  readonly status: number;
  readonly reason: string;
  constructor(status: number, reason: string) {
    super(reason);
    this.status = status;
    this.reason = reason;
  }
}
function send(res: ServerResponse, status: number, body: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(text);
}
function serviceResult(res: ServerResponse, result: QuestionServiceResult): void {
  if (result.ok) send(res, result.httpStatus ?? 200, { ok: true, result: result.value });
  else send(res, STATUS[result.status], { ok: false, error: result.reasonCode });
}
function allowedOrigin(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return ['http:', 'https:'].includes(url.protocol) && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && url.origin === value;
}
function pagination(query: URLSearchParams): { cursor?: string; limit: number } {
  const keys = [...query.keys()];
  if (new Set(keys).size !== keys.length || keys.some(key => key !== 'cursor' && key !== 'limit')) throw new RequestFailure(400, 'INVALID_PAGE');
  const cursor = query.get('cursor') ?? undefined,
    raw = query.get('limit') ?? '20',
    limit = Number(raw);
  if (!/^[1-9][0-9]*$/u.test(raw) || !Number.isSafeInteger(limit) || limit > 100 || (cursor !== undefined && !ID.test(cursor))) throw new RequestFailure(400, 'INVALID_PAGE');
  return { ...(cursor === undefined ? {} : { cursor }), limit };
}
async function readBody(req: IncomingMessage): Promise<unknown> {
  const length = req.headers['content-length'];
  if (typeof length === 'string' && Number(length) > MAX_BODY) {
    req.resume();
    throw new RequestFailure(413, 'BODY_TOO_LARGE');
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bytes = 0,
      finished = false;
    const cleanup = () => {
      req.off('data', data);
      req.off('end', end);
      req.off('aborted', aborted);
      req.off('error', error);
    };
    const fail = (failure: RequestFailure) => {
      if (finished) return;
      finished = true;
      cleanup();
      req.resume();
      reject(failure);
    };
    const data = (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_BODY) fail(new RequestFailure(413, 'BODY_TOO_LARGE'));
      else chunks.push(chunk);
    };
    const end = () => {
      if (finished) return;
      finished = true;
      cleanup();
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes));
        resolve(JSON.parse(text));
      } catch {
        reject(new RequestFailure(400, 'INVALID_JSON'));
      }
    };
    const aborted = () => fail(new RequestFailure(400, 'REQUEST_ABORTED'));
    const error = () => fail(new RequestFailure(400, 'REQUEST_ERROR'));
    req.on('data', data);
    req.once('end', end);
    req.once('aborted', aborted);
    req.once('error', error);
  });
}

/** Starts a transport-only server; the caller continues to own service/host shutdown and durable operation supervision. */
export async function createQuestionHttpServer(options: QuestionHttpServerOptions): Promise<QuestionHttpServer> {
  const { service, operatorToken } = options,
    port = options.port ?? 0;
  if (
    !service ||
    typeof service.command !== 'function' ||
    typeof operatorToken !== 'string' ||
    !operatorToken.trim() ||
    operatorToken.length > 4096 ||
    /[\r\n]/u.test(operatorToken) ||
    !Number.isInteger(port) ||
    port < 0 ||
    port > 65535 ||
    !Array.isArray(options.allowedOrigins ?? []) ||
    (options.allowedOrigins ?? []).some(origin => !allowedOrigin(origin))
  )
    throw new TypeError('Invalid question HTTP configuration');
  const token = createHash('sha256').update(operatorToken).digest(),
    origins = new Set(options.allowedOrigins ?? []);
  let origin = '',
    boundPort = 0,
    closed = false;
  const server = createServer({ maxHeaderSize: 16384 }, (req, res) => {
    void route(req, res).catch(error => {
      if (error instanceof RequestFailure) send(res, error.status, { ok: false, error: error.reason });
      else send(res, 500, { ok: false, error: 'SERVICE_ERROR' });
    });
  });
  server.requestTimeout = 10000;
  server.headersTimeout = 5000;
  server.keepAliveTimeout = 1000;
  server.maxHeadersCount = 100;
  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const counts = new Map<string, number>();
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const name = req.rawHeaders[i]?.toLowerCase();
      if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    if (['host', 'origin', 'x-operator-token', 'content-type', 'idempotency-key'].some(name => (counts.get(name) ?? 0) > 1)) throw new RequestFailure(400, 'AMBIGUOUS_HEADERS');
    if (req.headers.host !== `127.0.0.1:${boundPort}` && req.headers.host !== `localhost:${boundPort}`) throw new RequestFailure(403, 'FORBIDDEN_HOST');
    const supplied = req.headers['x-operator-token'];
    if (typeof supplied !== 'string' || !timingSafeEqual(createHash('sha256').update(supplied).digest(), token)) throw new RequestFailure(403, 'FORBIDDEN_TOKEN');
    const requestOrigin = req.headers.origin;
    if (requestOrigin !== undefined && (typeof requestOrigin !== 'string' || !origins.has(requestOrigin))) throw new RequestFailure(403, 'FORBIDDEN_ORIGIN');
    if (req.method === 'POST') {
      if (typeof requestOrigin !== 'string' || !origins.has(requestOrigin)) throw new RequestFailure(403, 'FORBIDDEN_ORIGIN');
      const type = req.headers['content-type'];
      if (typeof type !== 'string' || !/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?\s*$/iu.test(type.trim())) throw new RequestFailure(415, 'UNSUPPORTED_MEDIA_TYPE');
    }
    if (!req.url?.startsWith('/') || req.url.startsWith('//')) throw new RequestFailure(400, 'INVALID_PATH');
    const url = new URL(req.url, origin);
    if (url.pathname !== BASE && !url.pathname.startsWith(BASE + '/')) throw new RequestFailure(404, 'NOT_FOUND');
    let parts: string[];
    try {
      parts = url.pathname.slice(BASE.length).split('/').filter(Boolean).map(decodeURIComponent);
    } catch {
      throw new RequestFailure(400, 'INVALID_PATH');
    }
    if (parts.some(part => !ID.test(part))) throw new RequestFailure(400, 'INVALID_PATH');
    const resource = parts[0],
      group = parts[2],
      action = parts[4];
    const part = (index: number): string => {
      const value = parts[index];
      if (value === undefined) throw new RequestFailure(400, 'INVALID_PATH');
      return value;
    };
    if (req.method === 'GET') {
      if (resource === 'sessions' && parts.length === 1) {
        serviceResult(res, await service.listSessions(pagination(url.searchParams)));
        return;
      }
      if (resource === 'sessions' && group === 'tasks' && parts.length === 4) {
        serviceResult(res, await service.task(part(1), part(3), pagination(url.searchParams)));
        return;
      }
      if (url.search) throw new RequestFailure(400, 'INVALID_QUERY');
      if (resource === 'capabilities' && parts.length === 1) {
        serviceResult(res, service.capabilities());
        return;
      }
      if (resource === 'operations' && parts.length === 2) {
        serviceResult(res, await service.operation(part(1)));
        return;
      }
      if (resource === 'sessions' && parts.length === 2) {
        serviceResult(res, await service.session(part(1)));
        return;
      }
      throw new RequestFailure(404, 'NOT_FOUND');
    }
    if (req.method !== 'POST') throw new RequestFailure(405, 'METHOD_NOT_ALLOWED');
    if (url.search) throw new RequestFailure(400, 'INVALID_QUERY');
    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string' || !KEY.test(key)) throw new RequestFailure(400, 'INVALID_IDEMPOTENCY_KEY');
    let kind: QuestionCommandKind | undefined;
    if (resource === 'sessions') {
      if (parts.length === 1) kind = 'create-session';
      else if (group === 'tasks' && parts.length === 3) kind = 'start-task';
      else if (group === 'tasks' && parts.length === 5) kind = action === 'turns' ? 'continue-task' : action === 'rebind' ? 'rebind' : action === 'cancel' ? 'cancel' : undefined;
      else if (parts.length === 3) kind = group === 'compact' ? 'compact' : group === 'close' ? 'close' : group === 'switch-repository' ? 'switch-repository' : undefined;
    }
    if (!kind) throw new RequestFailure(404, 'NOT_FOUND');
    const input = await readBody(req);
    serviceResult(res, await service.command({ kind, idempotencyKey: key, ...(parts.length > 1 ? { sessionId: part(1) } : {}), ...(parts.length >= 4 ? { taskId: part(3) } : {}), input }));
  }
  await new Promise<void>((resolve, reject) => {
    const error = () => reject(new Error('QUESTION_HTTP_LISTEN_FAILED'));
    server.once('error', error);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', error);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('QUESTION_HTTP_ADDRESS_UNAVAILABLE');
  boundPort = address.port;
  origin = `http://127.0.0.1:${boundPort}`;
  origins.add(origin);
  origins.add(`http://localhost:${boundPort}`);
  return Object.freeze({
    origin,
    async close() {
      if (closed) return;
      closed = true;
      await new Promise<void>((resolve, reject) => {
        server.close(error => (error ? reject(new Error('QUESTION_HTTP_CLOSE_FAILED')) : resolve()));
        server.closeAllConnections();
      });
    },
  });
}
