/**
 * Standalone HTTP server & reverse proxy for the 3-pane Agent Workspace UI.
 * Serves the Workspace UI at `/` with strict CSP and proxies `/api/*` and `/classic`
 * to an existing console-server (`--target`) or an embedded one (`--host`).
 */

import { resolveTriageTarget } from '../runtime/workspace-ui-target.ts';
import { resolveCanonicalPath } from '../runtime/uc01-http-support.ts';
import { randomBytes } from 'node:crypto';
import { statSync } from 'node:fs';
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runEvaluateCli } from './evaluate.ts';
import { renderWorkspaceUiHtml, sendWorkspacePage } from '../runtime/workspace-ui-html.ts';
import { selectWorkspaceDestination } from '../runtime/workspace-ui-router.ts';
import { createLiveConsoleUpstream } from '../runtime/workspace-ui-live-console.ts';
import { loadWorkspaceEnv, resolveLiveGeminiConfig } from '../runtime/workspace-ui-live-gemini.ts';
import { createLiveUc02Upstream, type LiveUc02ArtifactOverrides } from '../runtime/workspace-ui-live-questions.ts';
import { tryHandleWorkspaceUc04Uc06Api } from '../runtime/workspace-ui-uc06.ts';
import { questionHeaderRefusal, questionProxyRefusal } from '../runtime/question-proxy-policy.ts';
import { requireWorkspaceOperatorToken, workspaceApiRefusal, workspaceOriginRefusal } from '../runtime/workspace-ui-policy.ts';

import { createStudioActivity, type StudioOwners } from '../runtime/studio-activity.ts';
import { createRecoveryOwner } from '../runtime/studio-recovery.ts';
import { conversationPage } from '../runtime/studio-conversation.ts';
import { inspectReview, type ReviewHost } from '../runtime/studio-review.ts';

export interface WorkspaceUiCliArgs {
  readonly studio?: { recovery?: StudioOwners['recovery']; reviewHost?: ReviewHost };
  readonly targetUrl?: string | undefined;
  readonly hostPath?: string | undefined;
  readonly standalone?: boolean | undefined;
  readonly live?: boolean | undefined;
  readonly token?: string | undefined;
  readonly uc02Artifacts?: LiveUc02ArtifactOverrides | undefined;
  /** Socket inactivity bound; configure to cover the backend's admitted operation bounds. */
  readonly proxyTimeoutMs?: number | undefined;
  readonly port: number;
  readonly harnessRoot?: string;
  readonly triageRoot?: string;
  readonly repoRoot?: string | undefined;
  readonly storeRoot?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined;
}

export interface WorkspaceUiServer {
  readonly host: string;
  readonly port: number;
  readonly url: string;
  readonly targetUrl: string;
  readonly operatorTokenHint?: string | undefined;
  readonly geminiConfigured?: boolean | undefined;
  readonly uc02RetrievalMode?: 'host-onnx' | 'fallback-lexical' | undefined;
  readonly close: () => Promise<void>;
}

const DEFAULT_PORT = 4173;

export function parseWorkspaceUiArgs(args: readonly string[]): WorkspaceUiCliArgs {
  let targetUrl: string | undefined;
  let hostPath: string | undefined;
  let standalone = false;
  let live = false;
  let token: string | undefined;
  let embedDir: string | undefined;
  let embedDigest: string | undefined;
  let embedVariant: string | undefined;
  let rerankDir: string | undefined;
  let rerankDigest: string | undefined;
  let rerankVariant: string | undefined;
  let rerankOnnxPath: string | undefined;
  let proxyTimeoutMs: number | undefined;
  let repoRoot: string | undefined;
  let port = DEFAULT_PORT;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--target' && i + 1 < args.length) {
      targetUrl = args[++i];
    } else if (arg === '--host' && i + 1 < args.length) {
      hostPath = args[++i];
    } else if (arg === '--repo-root') {
      const value = args[++i];
      if (repoRoot !== undefined || !value?.trim() || value.startsWith('--')) throw new Error('INVALID_REPO_ROOT: expected one --repo-root directory');
      repoRoot = value;
    } else if (arg === '--standalone') {
      standalone = true;
    } else if (arg === '--live') {
      live = true;
    } else if (arg === '--token' && i + 1 < args.length) {
      token = args[++i];
    } else if (arg === '--embed-dir' && i + 1 < args.length) {
      embedDir = args[++i];
    } else if (arg === '--embed-digest' && i + 1 < args.length) {
      embedDigest = args[++i];
    } else if (arg === '--embed-variant' && i + 1 < args.length) {
      embedVariant = args[++i];
    } else if (arg === '--rerank-dir' && i + 1 < args.length) {
      rerankDir = args[++i];
    } else if (arg === '--rerank-digest' && i + 1 < args.length) {
      rerankDigest = args[++i];
    } else if (arg === '--rerank-variant' && i + 1 < args.length) {
      rerankVariant = args[++i];
    } else if (arg === '--rerank-onnx-path' && i + 1 < args.length) {
      rerankOnnxPath = args[++i];
    } else if (arg === '--proxy-timeout-ms' && i + 1 < args.length) {
      const value = args[++i];
      proxyTimeoutMs = requireProxyTimeout(value === '' ? NaN : Number(value));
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

  if (!targetUrl && !hostPath && !standalone && !live) {
    throw new Error('MISSING_TARGET_OR_HOST');
  }
  if ((targetUrl && hostPath) || (live && standalone)) {
    throw new Error('CONFLICTING_TARGET_AND_HOST');
  }
  const uc02Artifacts: LiveUc02ArtifactOverrides | undefined =
    embedDir !== undefined ||
    embedDigest !== undefined ||
    embedVariant !== undefined ||
    rerankDir !== undefined ||
    rerankDigest !== undefined ||
    rerankVariant !== undefined ||
    rerankOnnxPath !== undefined
      ? { embedDir, embedDigest, embedVariant, rerankDir, rerankDigest, rerankVariant, rerankOnnxPath }
      : undefined;
  return {
    targetUrl,
    hostPath,
    standalone,
    live,
    token,
    port,
    ...(repoRoot !== undefined ? { repoRoot, harnessRoot: process.cwd() } : {}),
    ...(uc02Artifacts ? { uc02Artifacts } : {}),
    ...(proxyTimeoutMs === undefined ? {} : { proxyTimeoutMs }),
  };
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

function sendUc02Error(res: ServerResponse, status: number, code: string): void {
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

const PROXY_UPSTREAM_TIMEOUT_MS = 960_000;
function requireProxyTimeout(value: number = PROXY_UPSTREAM_TIMEOUT_MS): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > 2_147_483_647) throw new Error('INVALID_PROXY_TIMEOUT');
  return value;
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
    else if (uc02Errors) sendUc02Error(res, 502, 'UPSTREAM_UNREACHABLE');
    else sendJsonError(res, 502, 'UPSTREAM_UNREACHABLE', 'The configured console could not complete the request.');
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

export async function startWorkspaceUiServer(options: WorkspaceUiCliArgs): Promise<WorkspaceUiServer> {
  const proxyTimeoutMs = requireProxyTimeout(options.proxyTimeoutMs);
  // Programmatic callers historically supplied the harness through repoRoot.
  const harness = resolve(options.harnessRoot ?? options.repoRoot ?? process.cwd());
  const repoRoot = resolve(options.harnessRoot ?? process.cwd(), options.repoRoot ?? '.');
  if (!statSync(repoRoot, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error('INVALID_REPO_ROOT');
  }
  const storeRoot = options.storeRoot ?? resolve(process.cwd(), '.slop-loop', 'store');
  const target = options.live ? resolveTriageTarget(harness, await resolveCanonicalPath(storeRoot), options.triageRoot ?? repoRoot) : undefined;
  const liveEnv: Record<string, string | undefined> = options.env ? { ...options.env } : { ...process.env };
  if (options.live && !options.env) {
    loadWorkspaceEnv(harness, liveEnv);
  }

  let targetUrl = options.targetUrl;
  let liveTargetUrl: string | undefined;
  let uc02TargetUrl: string | undefined;
  let closeEmbedded: (() => Promise<void>) | undefined;
  let generatedToken = false;
  const rawToken = options.token ?? liveEnv['UC03_CONSOLE_OPERATOR_TOKEN'];
  const proxyToken = options.live && !rawToken ? ((generatedToken = true), randomBytes(16).toString('hex')) : requireWorkspaceOperatorToken(rawToken);
  if (options.live && proxyToken.length < 16) {
    throw new Error('LIVE_OPERATOR_TOKEN_TOO_SHORT: --live requires an operator token of at least 16 characters.');
  }

  if (options.hostPath !== undefined) {
    if (proxyToken.length < 16) {
      throw new Error('EMBEDDED_OPERATOR_TOKEN_TOO_SHORT: --host requires an operator token of at least 16 characters.');
    }
    if (process.env['UC03_CONSOLE_OPERATOR_TOKEN'] && process.env['UC03_CONSOLE_OPERATOR_TOKEN'] !== proxyToken) {
      throw new Error('EMBEDDED_OPERATOR_TOKEN_MISMATCH');
    }
    const cliResult = await runEvaluateCli(['serve', '--host', options.hostPath], undefined, { operatorToken: proxyToken });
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
  if (options.live) {
    try {
      const consoleUpstream = await createLiveConsoleUpstream({
        target,
        repoRoot,
        storeRoot,
        operatorToken: proxyToken,
        env: liveEnv,
        ...(options.fetch ? { fetch: options.fetch } : {}),
      });
      liveTargetUrl = consoleUpstream.url;
      targetUrl ??= liveTargetUrl;
      const closeRepair = closeEmbedded;
      closeEmbedded = async () => {
        await consoleUpstream.close().catch(() => undefined);
        await closeRepair?.();
      };
    } catch (error) {
      await closeEmbedded?.().catch(() => undefined);
      throw error;
    }
  }

  if (!targetUrl && !options.standalone) {
    throw new Error('MISSING_TARGET_URL');
  }

  const resolvedTarget = targetUrl ?? 'standalone';
  const ucCtx = {
    repoRoot,
    storeRoot,
    fetch: options.fetch,
  };
  const studio = createStudioActivity({
    recovery: options.studio?.recovery ?? createRecoveryOwner(ucCtx),
    review: input => inspectReview(options.studio?.reviewHost, input),
  });
  const server = createServer((req, res) => {
    const urlPath = (req.url ?? '/').split('?')[0] ?? '/';
    const method = req.method ?? 'GET';
    const address = server.address();
    const port = address && typeof address === 'object' ? address.port : 0;
    const isUc02 = urlPath === '/api/uc02' || urlPath.startsWith('/api/uc02/');
    const headerRefusal = questionHeaderRefusal(req, port);
    if (headerRefusal) {
      if (isUc02) sendUc02Error(res, headerRefusal.status, headerRefusal.code);
      else sendJsonError(res, headerRefusal.status, headerRefusal.code, 'Request headers do not match the bound workspace server.');
      return;
    }
    if (isUc02) {
      const refusal = questionProxyRefusal(req, port);
      if (refusal) {
        sendUc02Error(res, refusal.status, refusal.code);
        return;
      }
    }
    if (urlPath.startsWith('/api/') || urlPath === '/classic') {
      const refusal = urlPath === '/classic' ? workspaceOriginRefusal(req) : workspaceApiRefusal(req, proxyToken);
      if (refusal) {
        if (isUc02) sendUc02Error(res, refusal.status, refusal.code);
        else sendJsonError(res, refusal.status, refusal.code, 'Workspace request admission refused.');
        return;
      }
    }

    if (urlPath === '/conversation' && (method === 'GET' || method === 'HEAD')) {
      sendWorkspacePage(req, res, conversationPage(!!options.studio));
      return;
    }
    if (urlPath === '/api/studio' || urlPath.startsWith('/api/activity/')) {
      void studio.handle(req, res, urlPath).catch(() => sendJsonError(res, 500, 'UNAVAILABLE', 'Inspect current state.'));
      return;
    }
    if (options.live && !options.hostPath && !options.targetUrl && (urlPath === '/api/experiments' || urlPath.startsWith('/api/experiments/'))) {
      sendJsonError(res, 503, 'REAL_REPAIR_HOST_REQUIRED', 'Configure --host or --target for repair and human approval.');
      return;
    }

    const destination = selectWorkspaceDestination(method, urlPath, resolvedTarget !== 'standalone');
    switch (destination.kind) {
      case 'page':
        sendWorkspacePage(req, res, renderWorkspaceUiHtml(target));
        return;
      case 'local':
        void tryHandleWorkspaceUc04Uc06Api(req, res, urlPath, ucCtx)
          .then(handled => {
            if (!handled) sendJsonError(res, 404, 'NOT_FOUND', `Route not found: ${urlPath}`);
          })
          .catch(() => {
            sendJsonError(res, 500, 'INTERNAL_ERROR', 'The workspace operation could not be completed.');
          });
        return;
      case 'proxy': {
        const auxiliary = liveTargetUrl && (urlPath === '/api/uc01' || urlPath.startsWith('/api/uc01/') || urlPath === '/api/uc06/review') ? liveTargetUrl : undefined;
        const internalTarget = isUc02 ? uc02TargetUrl : auxiliary;
        const timeout = urlPath.startsWith('/api/uc01/') && options.proxyTimeoutMs === undefined ? 1_680_000 : proxyTimeoutMs;
        proxyRequest(internalTarget ?? resolvedTarget, req, res, destination.path, destination.operatorToken ? proxyToken : undefined, isUc02, timeout, Boolean(isUc02 && internalTarget));

        return;
      }
      case 'error':
        if (isUc02) sendUc02Error(res, destination.status, destination.code);
        else sendJsonError(res, destination.status, destination.code, destination.message);
        return;
    }
  });

  try {
    await new Promise<void>((resolveListen, rejectListen) => {
      server.once('error', rejectListen);
      server.listen(options.port, '127.0.0.1', () => {
        server.off('error', rejectListen);
        resolveListen();
      });
    });

    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('SERVER_ADDRESS_UNAVAILABLE');
    }

    const host = '127.0.0.1';
    const url = `http://${host}:${addr.port}`;

    let uc02RetrievalMode: 'host-onnx' | 'fallback-lexical' | undefined;
    if (options.live) {
      const uc02Upstream = await createLiveUc02Upstream({
        repoRoot,
        storeRoot,
        operatorToken: proxyToken,
        allowedOrigins: [url, `http://localhost:${addr.port}`],
        ...(options.uc02Artifacts ? { artifactOverrides: options.uc02Artifacts } : {}),
        env: liveEnv,
        ...(options.fetch ? { fetch: options.fetch } : {}),
      });
      uc02TargetUrl = uc02Upstream.url;
      uc02RetrievalMode = uc02Upstream.retrievalMode;
      const prevClose = closeEmbedded;
      closeEmbedded = async () => {
        await uc02Upstream.close().catch(() => undefined);
        if (prevClose) await prevClose();
      };
    }

    return {
      host,
      port: addr.port,
      url,
      targetUrl: resolvedTarget,
      ...(options.live
        ? {
            operatorTokenHint: generatedToken ? proxyToken : 'from UC03_CONSOLE_OPERATOR_TOKEN/--token',
            geminiConfigured: Boolean(resolveLiveGeminiConfig(liveEnv)),
            uc02RetrievalMode,
          }
        : {}),
      close: async () => {
        studio.close();
        await new Promise<void>(resolveClose => server.close(() => resolveClose()));
        if (closeEmbedded) await closeEmbedded();
      },
    };
  } catch (error) {
    await new Promise<void>(resolveClose => server.close(() => resolveClose())).catch(() => undefined);
    await closeEmbedded?.().catch(() => undefined);
    throw error;
  }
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
      process.stdout.write(
        `${JSON.stringify({
          outcome: 'listening',
          url: started.url,
          targetUrl: started.targetUrl,
          ...(started.geminiConfigured !== undefined ? { geminiConfigured: started.geminiConfigured } : {}),
          ...(started.uc02RetrievalMode ? { uc02RetrievalMode: started.uc02RetrievalMode } : {}),
          ...(started.operatorTokenHint ? { operatorToken: started.operatorTokenHint } : {}),
        })}\n`,
      );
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
