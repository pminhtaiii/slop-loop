/** Preserve UC-02 ingress checks before a workspace proxy rewrites Host/Origin or injects its operator token. */
import type { IncomingMessage } from 'node:http';

const SINGLE_HEADERS = ['host', 'origin', 'content-type', 'x-operator-token', 'idempotency-key'] as const;
const JSON_MEDIA = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?\s*$/iu;

const MAX_HEADERS_COUNT = 100;

export function questionHeaderRefusal(req: IncomingMessage, port: number): { readonly status: number; readonly code: string } | undefined {
  const counts = new Map<string, number>();
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const key = req.rawHeaders[i]?.toLowerCase();
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  if (SINGLE_HEADERS.some(key => (counts.get(key) ?? 0) > 1)) return { status: 400, code: 'AMBIGUOUS_HEADERS' };
  if (req.rawHeaders.length > MAX_HEADERS_COUNT * 2) return { status: 431, code: 'TOO_MANY_HEADERS' };
  const host = req.headers.host;
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return { status: 403, code: 'FORBIDDEN_HOST' };
  return undefined;
}

export function questionOriginMediaRefusal(req: IncomingMessage, originAllowed: (origin: string) => boolean): { readonly status: number; readonly code: string } | undefined {
  const origin = req.headers.origin;
  if (origin !== undefined && (typeof origin !== 'string' || !originAllowed(origin))) return { status: 403, code: 'FORBIDDEN_ORIGIN' };
  if (req.method === 'POST') {
    if (typeof origin !== 'string' || !originAllowed(origin)) return { status: 403, code: 'FORBIDDEN_ORIGIN' };
    const type = req.headers['content-type'];
    if (typeof type !== 'string' || !JSON_MEDIA.test(type.trim())) return { status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' };
  }
  return undefined;
}

export function questionProxyRefusal(req: IncomingMessage, port: number): { readonly status: number; readonly code: string } | undefined {
  return questionHeaderRefusal(req, port) ?? questionOriginMediaRefusal(req, origin => origin === `http://${req.headers.host}`);
}
