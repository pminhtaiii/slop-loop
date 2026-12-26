import type { QuestionOwner } from './issue-pilot-answer.ts';
import { logQuestionInitializationFailure } from './workspace-ui-question-log.ts';
import type { StudioExcerpts } from './studio-question-excerpts.ts';
/**
 * Live UC-02 (Ask Codebase) HTTP upstream for `workspace-ui --live`.
 * Lazily initializes the Mục 5 index, Gemini provider, and UC-02 HTTP server on first request.
 */

import { createHash } from 'node:crypto';
import { mkdir, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { RepositoryBindingV1 } from '../contracts/questions/contracts.ts';
import { WorkspaceFilesystemPort } from '../foundation/host-filesystem-port.ts';
import { createQuestionStore } from '../persistence/adapters/question-store.ts';
import { QUESTION_DEFAULT_PROFILE_ID, QUESTION_PRODUCT_PROFILES } from '../questions/config.ts';
import { createControlledQuestionEmbedding, type LocalQuestionEmbeddingVariant, type QuestionEmbeddingPort } from '../questions/embedding.ts';
import { createControlledQuestionReranker, type LocalQuestionRerankerOnnxPath, type LocalQuestionRerankerVariant, type QuestionRerankerPort } from '../questions/reranker.ts';
import { createQuestionHost, type QuestionHostOptions } from './question-host.ts';
import { createQuestionHttpServer } from './question-http.ts';
import { createGeminiQuestionProvider } from './question-provider-gemini.ts';
import { createQuestionRateLimiter } from './question-rate-limiter.ts';
import { createQuestionService } from './question-service.ts';
import type { QuestionService, QuestionServiceResult } from './question-service-types.ts';
import { createQuestionSourceRegistry } from './question-source.ts';
import { createQuestionWorkspaceSnapshotOwner } from './question-workspace-snapshot.ts';
import { createWorkspaceRegistration } from '../cli/question-cli-shared.ts';
import { buildTrackedWorkspaceMirror, resolveLiveGeminiConfig } from './workspace-ui-live-gemini.ts';

export type LiveUc02Artifacts = NonNullable<QuestionHostOptions['artifacts']>;

export interface LiveUc02ArtifactOverrides {
  readonly embedDir?: string | undefined;
  readonly embedDigest?: string | undefined;
  readonly embedVariant?: string | undefined;
  readonly rerankDir?: string | undefined;
  readonly rerankDigest?: string | undefined;
  readonly rerankVariant?: string | undefined;
  readonly rerankOnnxPath?: string | undefined;
}

export type LiveUc02ArtifactResolution = { readonly mode: 'host'; readonly artifacts: LiveUc02Artifacts } | { readonly mode: 'fallback' } | { readonly mode: 'invalid'; readonly reasonCode: string };

export function resolveLiveUc02Artifacts(options: {
  readonly repoRoot: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly overrides?: LiveUc02ArtifactOverrides;
}): LiveUc02ArtifactResolution {
  const env = options.env ?? process.env;
  const ov = options.overrides ?? {};
  const embedDir = (ov.embedDir ?? env['UC02_EMBED_DIR'] ?? '').trim();
  const embedDigest = (ov.embedDigest ?? env['UC02_EMBED_DIGEST'] ?? '').trim();
  const rawEmbedVariant = (ov.embedVariant ?? env['UC02_EMBED_VARIANT'] ?? '').trim();
  const rerankDir = (ov.rerankDir ?? env['UC02_RERANK_DIR'] ?? '').trim();
  const rerankDigest = (ov.rerankDigest ?? env['UC02_RERANK_DIGEST'] ?? '').trim();
  const rawRerankVariant = (ov.rerankVariant ?? env['UC02_RERANK_VARIANT'] ?? '').trim();
  const rawOnnxPath = (ov.rerankOnnxPath ?? env['UC02_RERANK_ONNX_PATH'] ?? '').trim();

  const anySet = Boolean(embedDir || embedDigest || rawEmbedVariant || rerankDir || rerankDigest || rawRerankVariant || rawOnnxPath);
  if (!anySet) return { mode: 'fallback' };
  if (!embedDir || !embedDigest || !rerankDir || !rerankDigest) {
    return { mode: 'invalid', reasonCode: 'UC02_INCOMPLETE_ARTIFACTS' };
  }
  if (!/^[0-9a-f]{64}$/u.test(embedDigest)) {
    return { mode: 'invalid', reasonCode: 'UC02_INVALID_EMBED_DIGEST' };
  }
  if (!/^[0-9a-f]{64}$/u.test(rerankDigest)) {
    return { mode: 'invalid', reasonCode: 'UC02_INVALID_RERANK_DIGEST' };
  }

  let embedVariant: LocalQuestionEmbeddingVariant | undefined;
  if (rawEmbedVariant) {
    if (rawEmbedVariant !== 'multilingual-e5-small' && rawEmbedVariant !== 'multilingual-e5-base') {
      return { mode: 'invalid', reasonCode: 'UC02_INVALID_EMBED_VARIANT' };
    }
    embedVariant = rawEmbedVariant;
  }

  let rerankVariant: LocalQuestionRerankerVariant | undefined;
  if (rawRerankVariant) {
    if (rawRerankVariant !== 'jina-reranker-v2-base-multilingual' && rawRerankVariant !== 'bge-reranker-v2-m3') {
      return { mode: 'invalid', reasonCode: 'UC02_INVALID_RERANK_VARIANT' };
    }
    rerankVariant = rawRerankVariant;
  }

  let rerankOnnxPath: LocalQuestionRerankerOnnxPath | undefined;
  if (rawOnnxPath) {
    if (rawOnnxPath !== 'onnx/model_quantized.onnx' && rawOnnxPath !== 'onnx/model_int8.onnx') {
      return { mode: 'invalid', reasonCode: 'UC02_INVALID_RERANK_ONNX_PATH' };
    }
    rerankOnnxPath = rawOnnxPath;
  }

  return {
    mode: 'host',
    artifacts: {
      embedding: {
        directory: resolve(options.repoRoot, embedDir),
        digest: embedDigest,
        ...(embedVariant ? { variant: embedVariant } : {}),
      },
      reranker: {
        directory: resolve(options.repoRoot, rerankDir),
        digest: rerankDigest,
        ...(rerankVariant ? { variant: rerankVariant } : {}),
        ...(rerankOnnxPath ? { onnxRelativePath: rerankOnnxPath } : {}),
      },
    },
  };
}

export interface LiveUc02Upstream {
  readonly openOwner: () => Promise<QuestionOwner>;
  readonly url: string;
  readonly retrievalMode: 'host-onnx' | 'fallback-lexical';
  readonly close: () => Promise<void>;
}

function tokenizeWords(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9_]+/u)
    .filter(Boolean);
}

function createLightweightEmbeddingPort(): QuestionEmbeddingPort {
  const dimension = 64;
  return createControlledQuestionEmbedding(
    { id: 'live-lexical-hash-64', dimension, maxTokens: 512 },
    text => {
      const words = tokenizeWords(text).slice(0, 512);
      return (words.length ? words : ['empty']).map(word => {
        let h = 2166136261;
        for (let i = 0; i < word.length; i++) {
          h = Math.imul(h ^ word.charCodeAt(i), 16777619);
        }
        return (h >>> 0) % 65536;
      });
    },
    tokenIds => {
      const vec = new Array<number>(dimension).fill(0);
      for (const id of tokenIds) {
        const idx = id % dimension;
        vec[idx] = (vec[idx] ?? 0) + 1;
      }
      const norm = Math.sqrt(vec.reduce((sum, v) => sum + v * v, 0)) || 1;
      return vec.map(v => v / norm);
    },
  );
}

function createLightweightRerankerPort(): QuestionRerankerPort {
  return createControlledQuestionReranker({ id: 'live-lexical-overlap', maxTokens: 512 }, (query, candidates) => {
    const qTerms = new Set(tokenizeWords(query));
    return candidates.map(candidate => {
      if (qTerms.size === 0) return 0;
      const cTerms = new Set(tokenizeWords(candidate.text));
      let hits = 0;
      for (const term of qTerms) {
        if (cTerms.has(term)) hits += 1;
      }
      return (hits / qTerms.size) * 4 - 2;
    });
  });
}

export async function createLiveUc02Upstream(options: {
  readonly excerpts?: StudioExcerpts | undefined;
  readonly repoRoot: string;
  readonly storeRoot: string;
  readonly disposableState?: boolean;
  readonly operatorToken: string;
  readonly allowedOrigins?: readonly string[];
  readonly artifactOverrides?: LiveUc02ArtifactOverrides;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetch?: typeof globalThis.fetch;
}): Promise<LiveUc02Upstream> {
  const env = options.env ?? process.env;
  const artifactResolution = resolveLiveUc02Artifacts({
    repoRoot: options.repoRoot,
    env,
    ...(options.artifactOverrides ? { overrides: options.artifactOverrides } : {}),
  });
  if (artifactResolution.mode === 'invalid') {
    throw new Error(`${artifactResolution.reasonCode}: provide all four of UC02_EMBED_DIR, UC02_EMBED_DIGEST, UC02_RERANK_DIR, UC02_RERANK_DIGEST (or matching CLI flags).`);
  }
  const hostTier = artifactResolution.mode === 'host' ? ('host' as const) : ('controlled' as const);
  const repositoryId = 'workspace';
  const repoDigest = createHash('sha256').update(options.repoRoot).digest('hex').slice(0, 16);
  const stateDir = options.disposableState ? options.storeRoot : join(tmpdir(), 'slop-loop-uc02-live', repoDigest);

  let initPromise: Promise<{ readonly service: QuestionService; readonly close: () => Promise<void> } | { readonly error: string }> | undefined;
  let initialized: { readonly service: QuestionService; readonly close: () => Promise<void> } | undefined;
  let ownerView: QuestionOwner | undefined;
  let closed = false;

  async function ensureInner(): Promise<{ readonly service: QuestionService } | { readonly error: string }> {
    if (closed) return { error: 'UPSTREAM_CLOSED' };
    const gemini = resolveLiveGeminiConfig(env);
    if (!gemini) return { error: 'GEMINI_API_KEY_MISSING' };
    if (initialized) return initialized;
    if (!initPromise) {
      const pending = (async () => {
        let owner: ReturnType<typeof createQuestionWorkspaceSnapshotOwner> | undefined;
        let baseHost: Awaited<ReturnType<typeof createQuestionHost>> | undefined;
        let service: QuestionService | undefined;
        try {
          const workspace = await realpath(options.repoRoot);
          await mkdir(stateDir, { recursive: true });
          const realStateDir = await realpath(stateDir);
          const realIndexRoot = join(realStateDir, 'index');
          const realStoreRoot = join(realStateDir, 'store');
          await mkdir(realIndexRoot, { recursive: true });

          const rateLimiter = createQuestionRateLimiter({ rpdStorePath: join(realStateDir, 'rpd-state.json') });
          const provider = createGeminiQuestionProvider({
            mode: hostTier,
            apiKey: gemini.apiKey,
            modelId: gemini.modelId,
            responseLanguage: 'en',
            endpointBase: gemini.endpointBase,
            maxResponseBytes: 65_536,
            ...(options.excerpts ? { onRequestObserved: options.excerpts.observe } : {}),
            rateLimiter,
            fetch: options.fetch ?? globalThis.fetch,
          });
          if (!provider.ok) {
            return { error: provider.reasonCode };
          }

          const profile = QUESTION_PRODUCT_PROFILES[QUESTION_DEFAULT_PROFILE_ID];
          if (!profile) {
            return { error: 'QUESTION_PROFILE_MISSING' };
          }

          const policyDigest = 'sha256:' + createHash('sha256').update('workspace-ui-live-uc02-policy').digest('hex');
          let activeWorkspace = workspace;
          let fsPort = new WorkspaceFilesystemPort({ root: activeWorkspace, provenance: 'real' });
          owner = createQuestionWorkspaceSnapshotOwner({ repositoryId, workspaceId: 'workspace-ui-live', policyDigest, filesystem: fsPort });
          let currentBinding: RepositoryBindingV1;
          try {
            currentBinding = await owner.inspectBinding();
          } catch (error) {
            if (error instanceof Error && error.message === 'WORKSPACE_SNAPSHOT_SCAN-LIMIT') {
              const mirrorRoot = buildTrackedWorkspaceMirror(options.repoRoot);
              if (mirrorRoot) {
                owner.revoke();
                activeWorkspace = await realpath(mirrorRoot);
                fsPort = new WorkspaceFilesystemPort({ root: activeWorkspace, provenance: 'real' });
                owner = createQuestionWorkspaceSnapshotOwner({ repositoryId, workspaceId: 'workspace-ui-live', policyDigest, filesystem: fsPort });
                currentBinding = await owner.inspectBinding();
              } else {
                throw error;
              }
            } else {
              throw error;
            }
          }

          const registry = createQuestionSourceRegistry({
            repositories: [
              createWorkspaceRegistration({
                repositoryId,
                workspaceRoot: activeWorkspace,
                filesystem: fsPort,
                bindingPort: owner.bindingPort,
                snapshotPort: owner.snapshotPort,
                capabilityId: 'workspace-ui-live',
                currentBinding: () => currentBinding,
              }),
            ],
          });

          baseHost = await createQuestionHost({
            sourceRegistry: registry,
            repositoryIds: [repositoryId],
            indexRoot: realIndexRoot,
            targetRoots: [activeWorkspace],
            refreshProfile: profile,
            provider: provider.value,
            tier: hostTier,
            responseLanguage: 'en',
            ...(artifactResolution.mode === 'host' ? { artifacts: artifactResolution.artifacts } : { embedding: createLightweightEmbeddingPort(), reranker: createLightweightRerankerPort() }),
          });

          const store = await createQuestionStore({
            root: realStoreRoot,
            targetRoots: [activeWorkspace],
            quotas: { maxRecords: 200, maxRecordBytes: 2_000_000, maxTotalBytes: 20_000_000 },
          });

          const activeHost = baseHost;
          const activeOwner = owner;
          service = createQuestionService({
            host: {
              ...activeHost,
              async run(request, control, onRetrieval) {
                currentBinding = await activeOwner.inspectBinding();
                return activeHost.run(request, control, onRetrieval);
              },
            },
            store,
            profiles: { [QUESTION_DEFAULT_PROFILE_ID]: profile },
            maxOperationsPerSession: 32,
            maxTasksPerSession: 32,
            maxOperationMs: profile.runtime.maxElapsedMsTask,
          });

          const activeService = service;
          ownerView = { service: activeService, binding: currentBinding, profileId: QUESTION_DEFAULT_PROFILE_ID, configDigest: activeHost.configurationDigest(profile) };
          const bundle = {
            service: activeService,
            close: async () => {
              await activeService.drain().catch(() => undefined);
              await activeService.close().catch(() => undefined);
              await activeHost.close().catch(() => undefined);
              activeOwner.revoke();
            },
          };
          if (closed) {
            await bundle.close();
            return { error: 'UPSTREAM_CLOSED' };
          }
          initialized = bundle;
          return bundle;
        } catch (error) {
          logQuestionInitializationFailure(error);
          await service?.drain().catch(() => undefined);
          await service?.close().catch(() => undefined);
          await baseHost?.close().catch(() => undefined);
          owner?.revoke();
          throw error;
        }
      })();
      initPromise = pending;
    }
    const pending = initPromise;
    try {
      const res = await pending;
      if ('error' in res && initPromise === pending) initPromise = undefined;
      return res;
    } catch (error) {
      if (initPromise === pending) initPromise = undefined;
      throw error;
    }
  }

  const lazyService: QuestionService = {
    capabilities(): QuestionServiceResult {
      if (initialized) return initialized.service.capabilities();
      return { ok: true, value: { apiVersion: 'question-http/1', repositories: [repositoryId] } };
    },
    async command(request) {
      const inner = await ensureInner();
      if ('error' in inner) return { ok: false, status: 'blocked', reasonCode: inner.error };
      return inner.service.command(request);
    },
    async listSessions(input) {
      const inner = await ensureInner();
      if ('error' in inner) return { ok: false, status: 'blocked', reasonCode: inner.error };
      return inner.service.listSessions(input);
    },
    async session(sessionId) {
      const inner = await ensureInner();
      if ('error' in inner) return { ok: false, status: 'blocked', reasonCode: inner.error };
      return inner.service.session(sessionId);
    },
    async task(sessionId, taskId, input) {
      const inner = await ensureInner();
      if ('error' in inner) return { ok: false, status: 'blocked', reasonCode: inner.error };
      return inner.service.task(sessionId, taskId, input);
    },
    async operation(operationId, wait, onRetrieval) {
      const inner = await ensureInner();
      if ('error' in inner) return { ok: false, status: 'blocked', reasonCode: inner.error };
      return inner.service.operation(operationId, wait, onRetrieval);
    },
    async drain() {
      if (initialized) await initialized.service.drain();
    },
    async close() {
      closed = true;
      if (initPromise) {
        await initPromise.catch(() => undefined);
      }
      if (initialized) {
        await initialized.close();
        initialized = undefined;
      }
    },
  };

  const httpServer = await createQuestionHttpServer({
    service: lazyService,
    operatorToken: options.operatorToken,
    port: 0,
    ...(options.allowedOrigins ? { allowedOrigins: options.allowedOrigins } : {}),
  });

  if (resolveLiveGeminiConfig(env)) {
    void ensureInner().catch(() => undefined);
  }

  return {
    url: httpServer.origin,
    openOwner: async () => {
      const current = await ensureInner();
      if ('error' in current || !ownerView || closed) throw Error('question owner unavailable');
      return ownerView;
    },
    retrievalMode: hostTier === 'host' ? 'host-onnx' : 'fallback-lexical',
    close: async () => {
      await httpServer.close().catch(() => undefined);
      await lazyService.close().catch(() => undefined);
    },
  };
}
