/** Product UC-02 composition over admitted source, persistent retrieval and the question provider boundary. */
import type { QuestionRuntimeHost } from './question-service-types.ts';
import type { QuestionSourceRegistry } from './question-source.ts';
import type { QuestionProviderCreation } from './question-provider.ts';
import type { QuestionBudgetProfileV1, QuestionIdentityV1 } from '../contracts/questions/contracts.ts';
import type { QuestionIndexFailure } from '../questions/index-types.ts';
import { loadLocalQuestionEmbedding, type QuestionEmbeddingPort, type LocalQuestionEmbeddingVariant } from '../questions/embedding.ts';
import { loadLocalQuestionReranker, type QuestionRerankerPort, type LocalQuestionRerankerVariant, type LocalQuestionRerankerOnnxPath } from '../questions/reranker.ts';
import { realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import { validateQuestionBudgetProfile, validateQuestionIdentity } from '../contracts/questions/validation.ts';
import { createQuestionBudgetLedger, type QuestionBudgetRefusalCodeV1 } from '../questions/budget.ts';
import { budgetRecordDigest, captureQuestionBudget } from '../questions/budget-recovery.ts';
import { createQuestionIndex } from '../questions/index.ts';
import { createQuestionInvestigation } from '../questions/graph.ts';
import { budgetStop, questionStop, repositoryStop } from '../questions/graph-investigation.ts';
import { composeQuestionModelText, prepareQuestionContinuation } from '../questions/graph-continuation.ts';
import { QUESTION_MODEL_QUESTION_MAX_BYTES } from '../questions/model-compiler.ts';
import { safeSessionText } from '../questions/session-projection.ts';
import { trackRepositoryWork } from '../questions/retrieval-control.ts';
import { waitForIndexControl } from '../questions/index-client.ts';
import { DEFAULT_FUSION_MODE, DEFAULT_FUSION_WEIGHTS } from '../questions/retrieval-ranking.ts';
import { DEFAULT_RERANK_POLICY, DEFAULT_RERANK_TOP_N } from '../questions/retrieval-rerank.ts';
import { QUESTION_EMBEDDING_PASSAGE_FORMAT_VERSION } from '../questions/embedding-passage.ts';
import type { QuestionSessionRunRequest } from '../questions/session-types.ts';
import type { QuestionInvestigationRun } from '../questions/graph-types.ts';
import type { QuestionRepositoryOperationControl } from '../foundation/repository-types.ts';

export interface QuestionHostOptions {
  readonly sourceRegistry: QuestionSourceRegistry;
  readonly repositoryIds: readonly string[];
  readonly indexRoot: string;
  readonly targetRoots: readonly string[];
  readonly refreshProfile: QuestionBudgetProfileV1;
  readonly provider: Extract<QuestionProviderCreation, { ok: true }>['value'];
  readonly tier: 'controlled' | 'host';
  readonly embedding?: QuestionEmbeddingPort;
  readonly reranker?: QuestionRerankerPort;
  readonly onCleanupFailure?: (failure: Readonly<{ repositoryId: string; reasonCode: 'cleanup-unconfirmed'; errors: readonly unknown[] }>) => void;
  readonly artifacts?: Readonly<{
    embedding: Readonly<{ directory: string; digest: string; variant?: LocalQuestionEmbeddingVariant }>;
    reranker: Readonly<{ directory: string; digest: string; variant?: LocalQuestionRerankerVariant; onnxRelativePath?: LocalQuestionRerankerOnnxPath }>;
  }>;
}
export type QuestionHost = QuestionRuntimeHost;

/** Loads only host-pinned local artifacts; controlled callers inject explicit model ports. */
export async function createQuestionHost(options: QuestionHostOptions): Promise<QuestionHost> {
  const refresh = validateQuestionBudgetProfile(options?.refreshProfile),
    provider = options?.provider;
  if (
    !refresh.ok ||
    !['controlled', 'host'].includes(options?.tier) ||
    !Array.isArray(options.repositoryIds) ||
    !options.repositoryIds.length ||
    new Set(options.repositoryIds).size !== options.repositoryIds.length ||
    options.repositoryIds.some(id => !options.sourceRegistry?.binding(id)) ||
    !isAbsolute(options.indexRoot) ||
    !Array.isArray(options.targetRoots) ||
    !options.targetRoots.length ||
    options.targetRoots.some(path => !isAbsolute(path)) ||
    !provider ||
    typeof provider.counter?.countRequest !== 'function' ||
    typeof provider.transport?.send !== 'function' ||
    provider.transport.enforcesOutputTokenCap !== true ||
    provider.transport.kind !== options.tier ||
    (options.tier === 'host' && provider.counter.kind === 'controlled') ||
    (options.onCleanupFailure !== undefined && typeof options.onCleanupFailure !== 'function')
  )
    throw new TypeError('QUESTION_HOST_CONFIG_INVALID');
  const refreshProfile = refresh.value;
  const pricingCheck = createQuestionBudgetLedger(refreshProfile, { pricing: provider.pricing });
  const id = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/u.test(value);
  const artifactId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._/:-]{0,255}$/u.test(value);
  if (
    !pricingCheck.ok ||
    !id(provider.providerId) ||
    !id(provider.modelId) ||
    !['controlled', 'host'].includes(provider.transport.kind) ||
    !['controlled', 'exact-provider', 'certified-upper-bound'].includes(provider.counter.kind) ||
    (provider.counter.kind !== 'controlled' && (provider.counter.providerId !== provider.providerId || provider.counter.modelId !== provider.modelId)) ||
    (provider.counter.kind === 'certified-upper-bound' && !id(provider.counter.certificationId))
  )
    throw new TypeError('QUESTION_HOST_PROVIDER_INVALID');
  const tier = options.tier;
  const indexRoot = await realpath(options.indexRoot),
    targetRoots = await Promise.all(options.targetRoots.map(path => realpath(path)));
  if (
    targetRoots.some(root => {
      const part = relative(root, indexRoot);
      return part === '' || (part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part));
    })
  )
    throw new TypeError('QUESTION_HOST_INDEX_LOCATION_INVALID');
  async function modelDirectory(path: string): Promise<void> {
    if (!isAbsolute(path)) throw new TypeError('QUESTION_HOST_MODEL_LOCATION_INVALID');
    const directory = await realpath(path);
    if (
      targetRoots.some(root => {
        const part = relative(root, directory);
        return part === '' || (part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part));
      })
    )
      throw new TypeError('QUESTION_HOST_MODEL_LOCATION_INVALID');
  }
  if (tier === 'host' && (options.embedding !== undefined || options.reranker !== undefined || !options.artifacts?.embedding || !options.artifacts?.reranker))
    throw new TypeError('QUESTION_HOST_MODELS_INVALID');
  let embedding = options.embedding,
    reranker = options.reranker,
    ownsEmbedding = false,
    ownsReranker = false;
  try {
    if (!embedding && options.artifacts) {
      await modelDirectory(options.artifacts.embedding.directory);
      embedding = await loadLocalQuestionEmbedding(options.artifacts.embedding.directory, options.artifacts.embedding.digest, options.artifacts.embedding.variant);
      ownsEmbedding = true;
    }
    if (!reranker && options.artifacts) {
      await modelDirectory(options.artifacts.reranker.directory);
      reranker = await loadLocalQuestionReranker(
        options.artifacts.reranker.directory,
        options.artifacts.reranker.digest,
        options.artifacts.reranker.variant,
        options.artifacts.reranker.onnxRelativePath,
      );
      ownsReranker = true;
    }
    if (
      !embedding ||
      !reranker ||
      typeof embedding.count !== 'function' ||
      typeof embedding.embed !== 'function' ||
      typeof reranker.score !== 'function' ||
      !artifactId(embedding.profile?.id) ||
      !Number.isSafeInteger(embedding.profile.dimension) ||
      embedding.profile.dimension < 1 ||
      embedding.profile.dimension > refreshProfile.retrieval.maxVectorDimensions ||
      !Number.isSafeInteger(embedding.profile.maxTokens) ||
      embedding.profile.maxTokens < 1 ||
      !artifactId(reranker.profile?.id) ||
      !Number.isSafeInteger(reranker.profile.maxTokens) ||
      reranker.profile.maxTokens < 1
    )
      throw new TypeError('QUESTION_HOST_MODELS_INVALID');
  } catch (error) {
    await waitForIndexControl(Promise.allSettled([ownsEmbedding ? embedding?.release?.() : undefined, ownsReranker ? reranker?.release?.() : undefined]), {
      signal: new AbortController().signal,
      deadlineEpochMs: Date.now() + 1000,
    });
    throw error;
  }
  const admittedEmbedding = embedding,
    admittedReranker = reranker;
  const model = { providerId: provider.providerId, modelId: provider.modelId, counter: provider.counter, transport: provider.transport };
  const pricing = Object.freeze({ ...provider.pricing }),
    repositoryIds = Object.freeze([...options.repositoryIds]);
  const sources = options.sourceRegistry,
    embeddingDigest = computeCanonicalSha256(admittedEmbedding.profile);
  let closed = false,
    closePromise: Promise<void> | undefined;
  const active = new Map<AbortController, Promise<QuestionInvestigationRun>>();
  const configurationDigest = (profile: QuestionBudgetProfileV1): string => {
    const checked = validateQuestionBudgetProfile(profile);
    if (!checked.ok) throw new TypeError('QUESTION_HOST_PROFILE_INVALID');
    return computeCanonicalSha256({
      schema: 'question-host/1',
      tier,
      profile: checked.value,
      refreshProfile,
      providerId: model.providerId,
      modelId: model.modelId,
      providerConfigDigest: provider.configurationDigest,
      pricing,
      counter: { kind: provider.counter.kind, providerId: provider.counter.providerId ?? null, modelId: provider.counter.modelId ?? null, certificationId: provider.counter.certificationId ?? null },
      embedding: admittedEmbedding.profile,
      reranker: admittedReranker.profile,
      passageFormat: QUESTION_EMBEDDING_PASSAGE_FORMAT_VERSION,
      fusionMode: DEFAULT_FUSION_MODE,
      fusionWeights: DEFAULT_FUSION_WEIGHTS,
      rerankTopN: DEFAULT_RERANK_TOP_N,
      rerankPolicy: DEFAULT_RERANK_POLICY,
    });
  };
  const stopped = (identity: QuestionIdentityV1, reason: string): QuestionInvestigationRun => ({
    result: { schemaVersion: 'repository-question/1', identity, usage: { status: 'missing' }, ...questionStop(reason) },
    retrieval: null,
  });
  async function runOne(request: QuestionSessionRunRequest, control: QuestionRepositoryOperationControl): Promise<QuestionInvestigationRun> {
    const identity = validateQuestionIdentity(request?.identity),
      profile = validateQuestionBudgetProfile(request?.profile);
    if (!identity.ok || !profile.ok || !request.budget || !(control?.signal instanceof AbortSignal) || !Number.isFinite(control.deadlineEpochMs)) throw new TypeError('QUESTION_HOST_REQUEST_INVALID');
    if (closed) return stopped(identity.value, 'unavailable');
    if (control.signal.aborted) {
      request.budget.cancel();
      return stopped(identity.value, 'cancelled');
    }
    if (Date.now() >= control.deadlineEpochMs) return stopped(identity.value, 'deadline');
    const ledger = request.budget.snapshot();
    if (ledger.status !== 'open')
      return { result: { schemaVersion: 'repository-question/1', identity: identity.value, usage: { status: 'missing' }, ...budgetStop(ledger.status, ledger.reasonCode) }, retrieval: null };
    if (identity.value.configDigest !== configurationDigest(profile.value) || !repositoryIds.includes(identity.value.binding.repositoryId)) return stopped(identity.value, 'invalid-decision');
    const boundLedger = captureQuestionBudget(request.budget);
    if (!boundLedger || boundLedger.profileDigest !== budgetRecordDigest(profile.value) || boundLedger.pricingDigest !== budgetRecordDigest(pricing))
      return stopped(identity.value, 'invalid-decision');
    if (!safeSessionText(request.question, QUESTION_MODEL_QUESTION_MAX_BYTES)) return stopped(identity.value, 'invalid-decision');
    const continuation = { context: request.context, sourceReferences: request.sourceReferences };
    const prepared = prepareQuestionContinuation(continuation, identity.value, profile.value);
    if (!prepared || Buffer.byteLength(composeQuestionModelText(request.question, prepared.context)) > QUESTION_MODEL_QUESTION_MAX_BYTES) return stopped(identity.value, 'context-limit');
    const source = await sources.admit(
      { repositoryId: identity.value.binding.repositoryId, identity: identity.value, profile: profile.value, indexProfile: refreshProfile, budget: request.budget },
      control,
      options.onCleanupFailure,
    );
    if (source.status !== 'ok') return { result: { schemaVersion: 'repository-question/1', identity: identity.value, usage: { status: 'missing' }, ...repositoryStop(source) }, retrieval: null };
    const refreshBudget = createQuestionBudgetLedger(refreshProfile, { pricing });
    if (!refreshBudget.ok) {
      await source.source.close();
      return stopped(identity.value, 'unavailable');
    }
    let ownedIndex: ReturnType<typeof createQuestionIndex> | undefined;
    try {
      const authBudgetFailure = (reason: QuestionBudgetRefusalCodeV1): QuestionIndexFailure =>
        reason === 'cancelled'
          ? { status: 'cancelled', reasonCode: 'cancelled' }
          : reason === 'elapsed-deadline'
            ? { status: 'exhausted', reasonCode: 'deadline' }
            : reason === 'accounting-unknown' || reason === 'over-reservation'
              ? { status: 'unavailable', reasonCode: 'store-unavailable' }
              : { status: 'exhausted', reasonCode: 'scan-limit' };
      const index = createQuestionIndex({
        databasePath: join(indexRoot, computeCanonicalSha256([identity.value.binding.repositoryId, identity.value.binding.workspaceId, identity.value.configDigest]).slice(7) + '.sqlite'),
        targetRoots,
        limits: refreshProfile.retrieval,
        configDigest: identity.value.configDigest,
        embeddingDigest,
        embedding: admittedEmbedding,
        budget: refreshBudget.value,
        async authorize(snapshot, bounded) {
          if (bounded.work) return source.source.authorize(snapshot, bounded);
          const admission = refreshBudget.value.reserveSnapshotAdmission();
          if (!admission.ok) return authBudgetFailure(admission.reasonCode);
          const work = trackRepositoryWork(admission.value.maximumWork);
          const result = await admission.value.execute(
            ctx =>
              source.source.authorize(snapshot, {
                signal: AbortSignal.any([bounded.signal, ctx.signal]),
                deadlineEpochMs: Math.min(bounded.deadlineEpochMs, Date.now() + ctx.remainingMs),
                work: work.meter,
              }),
            () => ({ kind: 'work', work: work.consumed }),
          );
          if (!result.ok) return authBudgetFailure(result.reasonCode);
          return result.value;
        },
      });
      ownedIndex = index;
      if (!index.inspectCurrent) return stopped(identity.value, 'unavailable');
      const inspectCurrent = index.inspectCurrent.bind(index);
      const inspection = refreshBudget.value.reserveSnapshotAdmission();
      if (!inspection.ok) return stopped(identity.value, inspection.reasonCode);
      const work = trackRepositoryWork(inspection.value.maximumWork);
      const predecessor = await inspection.value.execute(
        ctx =>
          inspectCurrent(source.source.snapshot, {
            signal: AbortSignal.any([control.signal, ctx.signal]),
            deadlineEpochMs: Math.min(control.deadlineEpochMs, Date.now() + ctx.remainingMs),
            work: work.meter,
          }),
        () => ({ kind: 'work', work: work.consumed }),
      );
      if (!predecessor.ok) return stopped(identity.value, predecessor.reasonCode);
      if (predecessor.value.status !== 'ok')
        return { result: { schemaVersion: 'repository-question/1', identity: identity.value, usage: { status: 'missing' }, ...repositoryStop(predecessor.value) }, retrieval: null };
      const synchronized = await index.synchronize(
        { snapshot: source.source.snapshot, sources: source.source.sources, readmitCurrent: true, expectedGenerationId: predecessor.value.generationId },
        control,
      );
      if (synchronized.status !== 'ok')
        return { result: { schemaVersion: 'repository-question/1', identity: identity.value, usage: { status: 'missing' }, ...repositoryStop(synchronized) }, retrieval: null };
      const investigation = createQuestionInvestigation({
        identity: identity.value,
        snapshot: source.source.snapshot,
        profile: profile.value,
        budget: request.budget,
        repository: source.source.repository,
        index,
        embedding: admittedEmbedding,
        embeddingDigest,
        generationId: synchronized.generation.generationId,
        model,
        continuation,
        reranker: admittedReranker,
      });
      return investigation.ok ? await investigation.value.run(request.question, control) : stopped(identity.value, 'unavailable');
    } catch {
      return stopped(identity.value, control.signal.aborted ? 'cancelled' : Date.now() >= control.deadlineEpochMs ? 'deadline' : 'unavailable');
    } finally {
      const cleanup = await Promise.allSettled([ownedIndex?.close(), source.source.close()]);
      const errors = cleanup.filter((row): row is PromiseRejectedResult => row.status === 'rejected').map(row => row.reason);
      if (errors.length) {
        try {
          void Promise.resolve(
            options.onCleanupFailure?.(Object.freeze({ repositoryId: identity.value.binding.repositoryId, reasonCode: 'cleanup-unconfirmed', errors: Object.freeze(errors) })),
          ).catch(() => undefined);
        } catch {
          // Observer errors cannot overwrite a completed run or settled accounting.
        }
      }
    }
  }
  const host: QuestionHost = {
    repositoryIds,
    providerId: model.providerId,
    modelId: model.modelId,
    pricing,
    tier,
    binding: id => (typeof id === 'string' && repositoryIds.includes(id) ? sources.binding(id) : undefined),
    configurationDigest,
    run(request, control) {
      const controller = new AbortController();
      const pending = runOne(request, { ...control, signal: AbortSignal.any([control.signal, controller.signal]) });
      active.set(controller, pending);
      void pending.finally(() => active.delete(controller)).catch(() => undefined);
      return pending;
    },
    close() {
      if (closePromise) return closePromise;
      closed = true;
      for (const controller of active.keys()) controller.abort();
      closePromise = (async () => {
        const completion = await waitForIndexControl(Promise.allSettled([...active.values()]), { signal: new AbortController().signal, deadlineEpochMs: Date.now() + 2000 });
        const models = await waitForIndexControl(Promise.allSettled([admittedEmbedding.release?.(), admittedReranker.release?.()]), {
          signal: new AbortController().signal,
          deadlineEpochMs: Date.now() + 1000,
        });
        if (!Array.isArray(completion) || completion.some(row => row.status === 'rejected') || !Array.isArray(models) || models.some(row => row.status === 'rejected'))
          throw new Error('QUESTION_HOST_CLEANUP_UNCONFIRMED');
      })();
      return closePromise;
    },
  };
  return Object.freeze(host);
}
