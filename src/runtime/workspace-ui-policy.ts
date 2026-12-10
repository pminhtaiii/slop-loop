/** Request admission for the loopback workspace. Caller authority is checked before local IO or proxy rewriting. */
import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

const JSON_MEDIA = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?\s*$/iu;

export interface WorkspaceRequestRefusal {
  readonly status: number;
  readonly code: string;
}

/** Resolve explicit operator configuration. The public page never contains or issues the capability. */
export function requireWorkspaceOperatorToken(token: unknown): string {
  if (typeof token !== 'string' || token.length === 0 || token.length > 512 || !/^[\u0021-\u007e]+$/u.test(token)) {
    throw new Error('WORKSPACE_OPERATOR_TOKEN_REQUIRED: set --token or UC03_CONSOLE_OPERATOR_TOKEN to 1–512 printable ASCII characters without spaces.');
  }
  return token;
}

/** Host was already checked against the bound port. Public documents confer no operator authority. */
export function workspaceOriginRefusal(req: IncomingMessage): WorkspaceRequestRefusal | undefined {
  const origin = req.headers.origin;
  if (origin !== undefined && origin !== `http://${req.headers.host}`) return { status: 403, code: 'FORBIDDEN_ORIGIN' };
  return undefined;
}

/** An absent Origin supports authenticated non-browser API clients. */
export function workspaceApiRefusal(req: IncomingMessage, token: string): WorkspaceRequestRefusal | undefined {
  const originRefusal = workspaceOriginRefusal(req);
  if (originRefusal) return originRefusal;
  if (req.method === 'POST' && !JSON_MEDIA.test(req.headers['content-type'] ?? '')) return { status: 415, code: 'UNSUPPORTED_MEDIA_TYPE' };
  const supplied = req.headers['x-operator-token'];
  if (typeof supplied !== 'string' || Buffer.byteLength(supplied) !== Buffer.byteLength(token) || !timingSafeEqual(Buffer.from(supplied), Buffer.from(token))) {
    return { status: 401, code: 'OPERATOR_TOKEN_REQUIRED' };
  }
  return undefined;
}
