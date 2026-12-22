import type { StudioExcerpts } from './studio-question-excerpts.ts';
/**
 * Loopback HTTP reverse proxy and JSON error responses for Coding Agent Studio.
 * Preserves host/origin boundaries and delegates conversational local endpoints.
 */

import { createHash } from 'node:crypto';
import { request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { WorkspaceActivityRegistry } from './workspace-ui-activity.ts';
import { handleConversationQuestionsRoute } from './workspace-ui-activity-questions.ts';
import { handleConversationRepairRoute } from './workspace-ui-activity-repair.ts';

export const PROXY_UPSTREAM_TIMEOUT_MS = 960_000;

export function requireProxyTimeout(value: number = PROXY_UPSTREAM_TIMEOUT_MS): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > 2_147_483_647) throw new Error('INVALID_PROXY_TIMEOUT');
  return value;
}

export function sendWorkspaceJsonError(res: ServerResponse, status: number, code: string, message: string): void {
  if (res.headersSent) return;
  const body = JSON.stringify({ ok: false, error: { code, message } });
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

export function sendQuestionError(res: ServerResponse, status: number, code: string): void {
  if (res.headersSent) return;
  const body = JSON.stringify({ ok: false, error: code });
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(body);
}

export function proxyRequest(
  targetOrigin: string,
  req: IncomingMessage,
  res: ServerResponse,
  overridePath?: string,
  proxyToken?: string,
  uc02Errors = false,
  timeoutMs = PROXY_UPSTREAM_TIMEOUT_MS,
  preserveOrigin = false,
): void {
  const configuredTimeout = requireProxyTimeout(timeoutMs);
  const target = new URL(targetOrigin);
  const incomingPath = overridePath ?? req.url ?? '/';
  const requester = target.protocol === 'https:' ? httpsRequest : httpRequest;

  const headers: Record<string, string | string[] | undefined> = { ...req.headers };
  delete headers['host'];
  headers['host'] = target.host;
  if (!preserveOrigin && headers['origin'] !== undefined) {
    headers['origin'] = target.origin;
  }
  if (proxyToken) {
    headers['x-operator-token'] = proxyToken;
  } else {
    delete headers['x-operator-token'];
  }

  const fail = (): void => {
    if (res.destroyed || res.writableEnded) return;
    if (res.headersSent) res.destroy();
    else if (uc02Errors) sendQuestionError(res, 502, 'UPSTREAM_UNREACHABLE');
    else sendWorkspaceJsonError(res, 502, 'UPSTREAM_UNREACHABLE', 'The configured console could not complete the request.');
  };
  const upstream = requester(
    {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (target.protocol === 'https:' ? 443 : 80),
      method: req.method ?? 'GET',
      path: incomingPath,
      headers,
    },
    upstreamRes => {
      upstreamRes.on('error', fail);
      upstreamRes.on('aborted', fail);
      upstreamRes.on('close', () => {
        if (!upstreamRes.complete) fail();
      });
      if (res.destroyed) {
        upstreamRes.destroy();
        return;
      }
      const outHeaders: Record<string, string | string[] | undefined> = { ...upstreamRes.headers };
      delete outHeaders['transfer-encoding'];
      res.writeHead(upstreamRes.statusCode ?? 502, outHeaders);
      upstreamRes.pipe(res);
    },
  );

  upstream.setTimeout(configuredTimeout, () => upstream.destroy(new Error('UPSTREAM_TIMEOUT')));
  upstream.on('error', fail);
  req.on('aborted', () => upstream.destroy());
  res.on('close', () => {
    if (!res.writableFinished) upstream.destroy();
  });

  req.pipe(upstream);
}

export interface ConversationDispatchOptions {
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
  readonly urlPath: string;
  readonly proxyToken: string;
  readonly activityRegistry: WorkspaceActivityRegistry;
  readonly triageRoute: (req: IncomingMessage, res: ServerResponse, path: string, scope: string) => Promise<boolean>;
  readonly excerpts?: StudioExcerpts | undefined;
  readonly getUc02TargetUrl: () => string | undefined;
  readonly repairTimeoutMs?: number;
  readonly getRepairTargetUrl: () => string | undefined;
  readonly isMissingRepairHost: () => boolean;
  readonly fetch?: typeof globalThis.fetch | undefined;
}

export function studioScope(req: IncomingMessage, proxyToken: string): string {
  const caller = req.headers['x-studio-caller'];
  return createHash('sha256')
    .update(proxyToken + ':' + (typeof caller === 'string' ? caller.trim() : ''))
    .digest('hex');
}

export function tryDispatchConversationApi(opts: ConversationDispatchOptions): boolean {
  const { req, res, urlPath, proxyToken, activityRegistry } = opts;
  const callerScope = studioScope(req, proxyToken);

  if (urlPath.startsWith('/api/activity/')) {
    const activityId = urlPath.slice('/api/activity/'.length);
    if (!activityId || activityId.includes('/')) {
      sendWorkspaceJsonError(res, 400, 'INVALID_ACTIVITY_ID', 'Invalid activity ID.');
      return true;
    }
    activityRegistry.stream(req, res, activityId, callerScope);
    return true;
  }
  if (urlPath === '/api/conversations/triage' || urlPath.startsWith('/api/conversations/triage/')) {
    void opts.triageRoute(req, res, urlPath, callerScope).catch(() => sendWorkspaceJsonError(res, 500, 'INTERNAL_ERROR', 'Triage unavailable.'));
    return true;
  }
  if (urlPath === '/api/conversations/questions' || urlPath.startsWith('/api/conversations/questions/')) {
    void handleConversationQuestionsRoute(req, res, urlPath, callerScope, {
      activity: activityRegistry,
      getUc02TargetUrl: opts.getUc02TargetUrl,
      excerpts: opts.excerpts,
      operatorToken: proxyToken,
      fetch: opts.fetch,
    })
      .then(handled => {
        if (!handled) sendWorkspaceJsonError(res, 404, 'NOT_FOUND', `Route not found: ${urlPath}`);
      })
      .catch(() => {
        sendWorkspaceJsonError(res, 500, 'INTERNAL_ERROR', 'The workspace operation could not be completed.');
      });
    return true;
  }
  if (urlPath === '/api/conversations/repairs' || urlPath.startsWith('/api/conversations/repairs/')) {
    void handleConversationRepairRoute(req, res, urlPath, callerScope, {
      activity: activityRegistry,
      getTargetUrl: opts.getRepairTargetUrl,
      executionTimeoutMs: opts.repairTimeoutMs,
      isMissingRepairHost: opts.isMissingRepairHost,
      operatorToken: proxyToken,
    })
      .then(handled => {
        if (!handled) sendWorkspaceJsonError(res, 404, 'NOT_FOUND', `Route not found: ${urlPath}`);
      })
      .catch(() => {
        sendWorkspaceJsonError(res, 500, 'INTERNAL_ERROR', 'The workspace operation could not be completed.');
      });
    return true;
  }
  return false;
}
