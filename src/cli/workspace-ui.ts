/** Loopback Studio documents, authenticated local operations and console proxy. */
import { createIntake } from '../runtime/studio-intake.ts';
import type { IntakeProvider } from '../runtime/studio-intake-provider.ts';
import { createTargetRegistry, type StudioTargets } from '../runtime/studio-targets.ts';
import { resolveTriageTarget } from '../runtime/workspace-ui-target.ts';
import { resolveCanonicalPath } from '../runtime/uc01-http-support.ts';
import { randomBytes } from 'node:crypto';
import { statSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runEvaluateCli } from './evaluate.ts';
import { createWorkspaceActivityRegistry, type WorkspaceActivityRegistry } from '../runtime/workspace-ui-activity.ts';
import { createConversationTriageRoutes } from '../runtime/workspace-ui-activity-triage.ts';
import { renderConversationUiHtml } from '../runtime/workspace-ui-conversation-html.ts';
import { renderWorkspaceUiHtml, sendWorkspacePage } from '../runtime/workspace-ui-html.ts';
import { selectWorkspaceDestination } from '../runtime/workspace-ui-router.ts';
import { createLiveConsoleUpstream } from '../runtime/workspace-ui-live-console.ts';
import { loadWorkspaceEnv, resolveLiveGeminiConfig } from '../runtime/workspace-ui-live-gemini.ts';
import { createLiveUc02Upstream, type LiveUc02ArtifactOverrides } from '../runtime/workspace-ui-live-questions.ts';
import { tryHandleWorkspaceUc04Uc06Api } from '../runtime/workspace-ui-uc06.ts';
import { questionHeaderRefusal, questionProxyRefusal } from '../runtime/question-proxy-policy.ts';
import { requireWorkspaceOperatorToken, workspaceApiRefusal, workspaceOriginRefusal } from '../runtime/workspace-ui-policy.ts';
import { proxyRequest, requireProxyTimeout, sendQuestionError, sendWorkspaceJsonError, tryDispatchConversationApi } from '../runtime/workspace-ui-proxy.ts';

export { proxyRequest };

import { createStudioActivity, type StudioOwners } from '../runtime/studio-activity.ts';
import { createRecoveryOwner } from '../runtime/studio-recovery.ts';
import { inspectReview, type ReviewHost } from '../runtime/studio-review.ts';

export interface WorkspaceUiCliArgs {
  readonly studio?: { targets?: StudioTargets; intake?: IntakeProvider; auto?: IntakeProvider; recovery?: StudioOwners['recovery']; reviewHost?: ReviewHost };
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
  readonly uc02TargetUrl?: string | undefined;
  readonly activityRegistry?: WorkspaceActivityRegistry | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined;
}

export interface WorkspaceUiServer {
  readonly host: string;
  readonly port: number;
  readonly url: string;
  readonly targetUrl: string;
  readonly activityRegistry: WorkspaceActivityRegistry;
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

export async function startWorkspaceUiServer(options: WorkspaceUiCliArgs): Promise<WorkspaceUiServer> {
  const proxyTimeoutMs = requireProxyTimeout(options.proxyTimeoutMs);
  // Legacy callers pass the harness through repoRoot.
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
  let uc02TargetUrl: string | undefined = options.uc02TargetUrl;
  if (uc02TargetUrl !== undefined && (!URL.canParse(uc02TargetUrl) || !['http:', 'https:'].includes(new URL(uc02TargetUrl).protocol))) throw new Error('INVALID_UC02_TARGET_URL');
  let closeEmbedded: (() => Promise<void>) | undefined;
  const activityRegistry = options.activityRegistry ?? createWorkspaceActivityRegistry();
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

  const triageRoute = createConversationTriageRoutes({
    activity: activityRegistry,
    operatorToken: proxyToken,
    getUc01TargetUrl: () => liveTargetUrl ?? targetUrl,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  const resolvedTarget = targetUrl ?? 'standalone';
  const ucCtx = {
    repoRoot,
    storeRoot,
    fetch: options.fetch,
  };
  const studio = createStudioActivity(
    {
      recovery: options.studio?.recovery ?? createRecoveryOwner(ucCtx),
      review: input => inspectReview(options.studio?.reviewHost, input),
    },
    proxyTimeoutMs,
  );
  const missingHost = Boolean(options.live) && !options.hostPath && !options.targetUrl;
  const repairTimeoutMs = options.proxyTimeoutMs ?? 90 * 60_000;
  const getUc02TargetUrl = () => (options.live ? uc02TargetUrl : (uc02TargetUrl ?? targetUrl));
  const targets = options.studio?.targets ? createTargetRegistry(options.studio.targets, proxyToken, getUc02TargetUrl, targetUrl) : undefined;
  const intake = createIntake(options.studio?.intake, activityRegistry, proxyToken, missingHost ? undefined : targetUrl, options.studio?.auto, getUc02TargetUrl, repairTimeoutMs);
  const server = createServer((req, res) => {
    const urlPath = (req.url ?? '/').split('?')[0] ?? '/';
    const method = req.method ?? 'GET';
    const address = server.address();
    const port = address && typeof address === 'object' ? address.port : 0;
    const isUc02 = urlPath === '/api/uc02' || urlPath.startsWith('/api/uc02/');
    const headerRefusal = questionHeaderRefusal(req, port);
    if (headerRefusal) {
      if (isUc02) sendQuestionError(res, headerRefusal.status, headerRefusal.code);
      else sendWorkspaceJsonError(res, headerRefusal.status, headerRefusal.code, 'Request headers do not match the bound workspace server.');
      return;
    }
    if (isUc02) {
      const refusal = questionProxyRefusal(req, port);
      if (refusal) {
        sendQuestionError(res, refusal.status, refusal.code);
        return;
      }
    }
    if (urlPath.startsWith('/api/') || urlPath === '/classic') {
      const refusal = urlPath === '/classic' ? workspaceOriginRefusal(req) : workspaceApiRefusal(req, proxyToken);
      if (refusal) {
        if (isUc02) sendQuestionError(res, refusal.status, refusal.code);
        else sendWorkspaceJsonError(res, refusal.status, refusal.code, 'Workspace request admission refused.');
        return;
      }
    }

    if (targets) targets.attach(req);
    if (urlPath === '/api/conversations/intake') {
      void intake.handle(req, res).catch(() => sendWorkspaceJsonError(res, 500, 'UNKNOWN', 'Check intake status.'));
      return;
    }
    if (intake.blockRetry(req, res, urlPath)) return;
    if (urlPath === '/api/conversations/targets') {
      if (!targets || method !== 'GET') return sendWorkspaceJsonError(res, 404, 'UNAVAILABLE', 'Targets unavailable.');
      void targets
        .list(req)
        .then(result => {
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ ok: true, result }));
        })
        .catch(() => sendWorkspaceJsonError(res, 503, 'UNAVAILABLE', 'Targets unavailable.'));
      return;
    }
    if (urlPath === '/api/studio' || /^\/api\/activity\/[a-f0-9-]{36}(?:\/result)?$/.test(urlPath)) {
      void studio.handle(req, res, urlPath).catch(() => sendWorkspaceJsonError(res, 500, 'UNAVAILABLE', 'Inspect current state.'));
      return;
    }
    if (options.live && !options.hostPath && !options.targetUrl && (urlPath === '/api/experiments' || urlPath.startsWith('/api/experiments/'))) {
      sendWorkspaceJsonError(res, 503, 'REAL_REPAIR_HOST_REQUIRED', 'Configure --host or --target for repair and human approval.');
      return;
    }

    const destination = selectWorkspaceDestination(method, urlPath, resolvedTarget !== 'standalone');
    switch (destination.kind) {
      case 'page':
        sendWorkspacePage(req, res, renderWorkspaceUiHtml(target));
        return;
      case 'conversation':
        sendWorkspacePage(req, res, renderConversationUiHtml(destination.workflow, !!options.studio, target?.id, target?.name, !!targets, !!targets && options.studio?.auto?.allowed === true));
        return;
      case 'local': {
        if (
          tryDispatchConversationApi({
            req,
            res,
            urlPath,
            proxyToken,
            activityRegistry,
            triageRoute,
            getUc02TargetUrl,
            repairTimeoutMs,
            getRepairTargetUrl: () => (resolvedTarget === 'standalone' ? undefined : resolvedTarget),
            isMissingRepairHost: () => resolvedTarget === 'standalone' || missingHost,
            fetch: options.fetch,
          })
        ) {
          return;
        }
        void tryHandleWorkspaceUc04Uc06Api(req, res, urlPath, ucCtx)
          .then(handled => {
            if (!handled) sendWorkspaceJsonError(res, 404, 'NOT_FOUND', `Route not found: ${urlPath}`);
          })
          .catch(() => {
            sendWorkspaceJsonError(res, 500, 'INTERNAL_ERROR', 'The workspace operation could not be completed.');
          });
        return;
      }
      case 'proxy': {
        const auxiliary = liveTargetUrl && (urlPath === '/api/uc01' || urlPath.startsWith('/api/uc01/') || urlPath === '/api/uc06/review') ? liveTargetUrl : undefined;
        const internalTarget = isUc02 ? uc02TargetUrl : auxiliary;
        const timeout = urlPath.startsWith('/api/uc01/') && options.proxyTimeoutMs === undefined ? 1_680_000 : proxyTimeoutMs;
        proxyRequest(internalTarget ?? resolvedTarget, req, res, destination.path, destination.operatorToken ? proxyToken : undefined, isUc02, timeout, Boolean(isUc02 && internalTarget));

        return;
      }
      case 'error':
        if (isUc02) sendQuestionError(res, destination.status, destination.code);
        else sendWorkspaceJsonError(res, destination.status, destination.code, destination.message);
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
      activityRegistry,
      ...(options.live
        ? {
            operatorTokenHint: generatedToken ? proxyToken : 'from UC03_CONSOLE_OPERATOR_TOKEN/--token',
            geminiConfigured: Boolean(resolveLiveGeminiConfig(liveEnv)),
            uc02RetrievalMode,
          }
        : {}),
      close: async () => {
        activityRegistry.closeAll();
        studio.close();
        await new Promise<void>(resolveClose => server.close(() => resolveClose()));
        await targets?.close();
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
