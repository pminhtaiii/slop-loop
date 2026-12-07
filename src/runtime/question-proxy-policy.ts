/** Preserve UC-02 ingress checks before a workspace proxy rewrites Host/Origin or injects its operator token. */
import type { IncomingMessage } from 'node:http';
export function questionProxyRefusal(req: IncomingMessage, port: number): { readonly status: number; readonly code: string } | undefined {
  const counts = new Map<string, number>();
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const key = req.rawHeaders[i]?.toLowerCase();
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  if (['host', 'origin', 'content-type', 'x-operator-token', 'idempotency-key'].some(key => (counts.get(key) ?? 0) > 1)) return { status: 400, code: 'AMBIGUOUS_HEADERS' };
  const host = req.headers.host,
    origin = req.headers.origin;
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return { status: 403, code: 'FORBIDDEN_HOST' };
  if (origin !== undefined && origin !== `http://${host}`) return { status: 403, code: 'FORBIDDEN_ORIGIN' };
  if (req.method === 'POST') {
    if (origin !== `http://${host}`) return { status: 403, code: 'FORBIDDEN_ORIGIN' };
    const type = req.headers['content-type'];
    if (typeof type !== 'string' || !/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?\s*$/iu.test(type.trim())) return { status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' };
  }
  return undefined;
}
