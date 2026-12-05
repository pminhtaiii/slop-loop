/**
 * Standalone HTTP server & reverse proxy for the 3-pane Agent Workspace UI.
 * Serves the Workspace UI at `/` with strict CSP and proxies `/api/*` and `/classic`
 * to an existing console-server (`--target`) or an embedded one (`--host`).
 */

import { randomBytes } from 'node:crypto';
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runEvaluateCli } from './evaluate.ts';
import { renderWorkspaceUiHtml, WORKSPACE_UI_CSP } from '../runtime/workspace-ui-html.ts';

export interface WorkspaceUiCliArgs {
  readonly targetUrl?: string | undefined;
  readonly hostPath?: string | undefined;
  readonly token?: string | undefined;
  readonly port: number;
}

export interface WorkspaceUiServer {
  readonly host: string;
  readonly port: number;
  readonly url: string;
  readonly targetUrl: string;
  readonly close: () => Promise<void>;
}

const DEFAULT_PORT = 4173;

export function parseWorkspaceUiArgs(args: readonly string[]): WorkspaceUiCliArgs {
  let targetUrl: string | undefined;
  let hostPath: string | undefined;
  let token: string | undefined;
  let port = DEFAULT_PORT;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--target' && i + 1 < args.length) {
      targetUrl = args[++i];
    } else if (arg === '--host' && i + 1 < args.length) {
      hostPath = args[++i];
    } else if (arg === '--token' && i + 1 < args.length) {
      token = args[++i];
    } else if (arg === '--port' && i + 1 < args.length) {
      const parsed = Number(args[++i]);
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
        throw new Error('INVALID_PORT');
      }
      port = parsed;
    } else {
      throw new Error(`UNKNOWN_ARGUMENT:${arg ?? ''}`);
    }
  }

  if (!targetUrl && !hostPath) {
    throw new Error('MISSING_TARGET_OR_HOST');
  }
  if (targetUrl && hostPath) {
    throw new Error('CONFLICTING_TARGET_AND_HOST');
  }
  return { targetUrl, hostPath, token, port };
}

function sendJsonError(res: ServerResponse, status: number, code: string, message: string): void {
  if (res.headersSent) return;
  const body = JSON.stringify({ ok: false, error: { code, message } });
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

export function proxyRequest(targetOrigin: string, req: IncomingMessage, res: ServerResponse, overridePath?: string, proxyToken?: string): void {
  const target = new URL(targetOrigin);
  const incomingPath = overridePath ?? req.url ?? '/';
  const requester = target.protocol === 'https:' ? httpsRequest : httpRequest;

  const headers: Record<string, string | string[] | undefined> = { ...req.headers };
  delete headers['host'];
  headers['host'] = target.host;
  if (headers['origin'] !== undefined) {
    headers['origin'] = target.origin;
  }
  if (proxyToken && !headers['x-operator-token']) {
    headers['x-operator-token'] = proxyToken;
  }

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
      const outHeaders: Record<string, string | string[] | undefined> = { ...upstreamRes.headers };
      delete outHeaders['transfer-encoding'];
      res.writeHead(upstreamRes.statusCode ?? 502, outHeaders);
      upstreamRes.pipe(res);
    },
  );

  upstream.on('error', err => {
    sendJsonError(res, 502, 'UPSTREAM_UNREACHABLE', err.message);
  });

  req.pipe(upstream);
}

function sendWorkspacePage(req: IncomingMessage, res: ServerResponse): void {
  const html = renderWorkspaceUiHtml();
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': WORKSPACE_UI_CSP,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  res.end(html);
}

export async function startWorkspaceUiServer(options: WorkspaceUiCliArgs): Promise<WorkspaceUiServer> {
  let targetUrl = options.targetUrl;
  let closeEmbedded: (() => Promise<void>) | undefined;
  let proxyToken = options.token ?? process.env['UC03_CONSOLE_OPERATOR_TOKEN'];

  if (options.hostPath !== undefined) {
    if (!proxyToken) {
      proxyToken = randomBytes(24).toString('hex');
      process.env['UC03_CONSOLE_OPERATOR_TOKEN'] = proxyToken;
    } else if (!process.env['UC03_CONSOLE_OPERATOR_TOKEN']) {
      process.env['UC03_CONSOLE_OPERATOR_TOKEN'] = proxyToken;
    }
    const cliResult = await runEvaluateCli(['serve', '--host', options.hostPath]);
    if (cliResult.exitCode !== 0) {
      throw new Error(`EMBEDDED_CONSOLE_FAILED:${cliResult.output}`);
    }
    const parsed = JSON.parse(cliResult.output) as { host?: string; port?: number };
    if (!parsed.host || !parsed.port) {
      await cliResult.close?.();
      throw new Error('EMBEDDED_CONSOLE_INVALID_ADDRESS');
    }
    targetUrl = `http://${parsed.host}:${parsed.port}`;
    closeEmbedded = cliResult.close;
  }

  if (!targetUrl) {
    throw new Error('MISSING_TARGET_URL');
  }

  const resolvedTarget = targetUrl;
  const server = createServer((req, res) => {
    const urlPath = (req.url ?? '/').split('?')[0] ?? '/';
    const method = req.method ?? 'GET';

    if ((method === 'GET' || method === 'HEAD') && (urlPath === '/' || urlPath === '/index.html')) {
      sendWorkspacePage(req, res);
      return;
    }

    if (urlPath === '/classic') {
      proxyRequest(resolvedTarget, req, res, '/', proxyToken);
      return;
    }

    if (urlPath.startsWith('/api/')) {
      proxyRequest(resolvedTarget, req, res, undefined, proxyToken);
      return;
    }

    sendJsonError(res, 404, 'NOT_FOUND', `Route not found: ${urlPath}`);
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(options.port, '127.0.0.1', () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });

  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    server.close();
    await closeEmbedded?.();
    throw new Error('SERVER_ADDRESS_UNAVAILABLE');
  }

  const host = '127.0.0.1';
  const url = `http://${host}:${addr.port}`;

  return {
    host,
    port: addr.port,
    url,
    targetUrl: resolvedTarget,
    close: async () => {
      await new Promise<void>(resolveClose => server.close(() => resolveClose()));
      if (closeEmbedded) await closeEmbedded();
    },
  };
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && resolve(fileURLToPath(import.meta.url)) === resolve(entry);
}

if (isDirectExecution()) {
  void (async () => {
    try {
      const parsed = parseWorkspaceUiArgs(process.argv.slice(2));
      const started = await startWorkspaceUiServer(parsed);
      process.stdout.write(`${JSON.stringify({ outcome: 'listening', url: started.url, targetUrl: started.targetUrl })}\n`);
      const shutdown = (): void => {
        void started.close().finally(() => {
          process.exit(0);
        });
      };
      process.once('SIGINT', shutdown);
      process.once('SIGTERM', shutdown);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`${JSON.stringify({ outcome: 'error', message: msg })}\n`);
      process.exitCode = 2;
    }
  })();
}
