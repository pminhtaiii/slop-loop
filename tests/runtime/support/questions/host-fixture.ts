/** Controlled external boundaries around the real UC-02 host/source/index/graph; no alternate fake host. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createQuestionSourceRegistry, type QuestionSourceRegistry } from '../../../../src/runtime/question-source.ts';
import { createQuestionProvider } from '../../../../src/runtime/question-provider.ts';
import { createQuestionHost, type QuestionHost, type QuestionHostOptions } from '../../../../src/runtime/question-host.ts';
import { createGuardedReadCapability } from '../../../../src/foundation/guarded-read-capability.ts';
import { computeSourceManifestDigest } from '../../../../src/foundation/question-repository-primitives.ts';
import { createControlledQuestionEmbedding } from '../../../../src/questions/embedding.ts';
import { createControlledQuestionReranker } from '../../../../src/questions/reranker.ts';
import { QUESTION_PRODUCT_PROFILES } from '../../../../src/questions/config.ts';
import type { QuestionIdentityV1, SourceSnapshotV1, QuestionBudgetProfileV1, RepositoryBindingV1 } from '../../../../src/contracts/questions/contracts.ts';
import type { QuestionRepositoryOperationControl, TrustedFilesystemPort } from '../../../../src/foundation/repository-types.ts';

export const CONTROLLED_HOST_CONFIG_IDENTITY = 'controlled-question-host/1';
export const hostDigest = (value: string): string => 'sha256:' + createHash('sha256').update(value).digest('hex');
export interface ControlledHostFixtureOptions {
  readonly rewrite?: (envelope: Record<string, unknown>) => unknown;
  readonly onQuery?: (query: string) => void;
  readonly onWire?: (wire: Record<string, unknown>) => void;
  readonly root?: string;
  readonly decision?: (envelope: Record<string, unknown>) => unknown | Promise<unknown>;
  readonly onFetch?: () => void;
  readonly chargeBinding?: boolean;
  readonly onClose?: () => Promise<void>;
  readonly onRelease?: () => Promise<void>;
  readonly onCleanupFailure?: QuestionHostOptions['onCleanupFailure'];
  readonly signal?: AbortSignal | undefined;
}

export interface ControlledQuestionHostFixture {
  readonly root: string;
  readonly targetRoot: string;
  readonly indexRoot: string;
  readonly host: QuestionHost;
  readonly hostOptions: QuestionHostOptions;
  readonly sourceRegistry: QuestionSourceRegistry;
  readonly binding: RepositoryBindingV1;
  readonly texts: Map<string, string>;
  readonly profile: QuestionBudgetProfileV1;
  readonly provider: QuestionHostOptions['provider'];
  revoke(): void;
  counts(): {
    rewriteCalls: number;
    lastRewriteTokens: number;
    fetchCalls: number;
    passageEmbeds: number;
    queryEmbeds: number;
    rerankCalls: number;
    released: number;
    passageCounts: number;
    queryCounts: number;
  };
  dispose(): Promise<void>;
}

/** Use an existing root only when owned by the calling fixture; disposal never deletes supplied roots. */
export async function createControlledQuestionHostFixture(options: ControlledHostFixtureOptions = {}): Promise<ControlledQuestionHostFixture> {
  const createdRoot = options.root ? undefined : await mkdtemp(join(tmpdir(), 'question-host-'));
  try {
    const root = await realpath(options.root ?? (createdRoot as string));
    const targetRoot = join(root, 'target'),
      indexRoot = join(root, 'index');
    await mkdir(targetRoot, { recursive: true });
    await mkdir(indexRoot, { recursive: true });
    const texts = new Map([
      ['recovery.py', 'def recover():\n    return "ready"\n'],
      ['helper.py', 'def helper():\n    return 7\n'],
    ]);
    const binding = { repositoryId: 'python', workspaceId: 'workspace', revisionDigest: hostDigest('working-revision'), policyDigest: hostDigest('source-policy') };
    const manifest = [...texts].map(([path, body]) => ({ path, originalByteDigest: hostDigest(body) })).sort((a, b) => (a.path < b.path ? -1 : 1));
    const snapshot: SourceSnapshotV1 = {
      snapshotId: 'host-snapshot',
      binding,
      manifest,
      manifestDigest: computeSourceManifestDigest(manifest),
      acquisitionId: 'controlled-owner',
      admissionLimits: { maxFiles: 20, maxBytes: 100000, maxElapsedMs: 5000 },
    };
    const secondaryTexts = new Map([['secondary.py', 'def secondary():\n    return "switched"\n']]);
    const secondaryBinding = { repositoryId: 'python-secondary', workspaceId: 'workspace-secondary', revisionDigest: hostDigest('secondary-revision'), policyDigest: hostDigest('source-policy') };
    const secondaryManifest = [...secondaryTexts].map(([path, body]) => ({ path, originalByteDigest: hostDigest(body) }));
    const secondarySnapshot: SourceSnapshotV1 = {
      snapshotId: 'host-snapshot-secondary',
      binding: secondaryBinding,
      manifest: secondaryManifest,
      manifestDigest: computeSourceManifestDigest(secondaryManifest),
      acquisitionId: 'controlled-owner-secondary',
      admissionLimits: { maxFiles: 20, maxBytes: 100000, maxElapsedMs: 5000 },
    };
    let revoked = false,
      rewriteCalls = 0,
      lastRewriteTokens = 0,
      fetchCalls = 0,
      passageEmbeds = 0,
      queryEmbeds = 0,
      rerankCalls = 0,
      released = 0;
    const checkBindingFor = (targetBinding: RepositoryBindingV1) => async (_current: unknown, control?: QuestionRepositoryOperationControl) => {
      if (options.chargeBinding && control?.work) {
        if (!control.work.charge({ scannedFiles: 1 }) || !control.work.charge({ scannedBytes: 64 })) return { status: 'exhausted' as const, reasonCode: 'scan-limit' as const };
      }
      return revoked ? { status: 'denied' as const } : { status: 'ok' as const, binding: targetBinding };
    };
    const acquireFor = (targetSnapshot: SourceSnapshotV1, files: Map<string, string>) => async () => ({
      snapshot: targetSnapshot,
      async readFile(path: string, limit: number) {
        const body = files.get(path);
        if (body === undefined) return { status: 'unreadable' as const, scannedBytes: 0 };
        const bytes = Buffer.from(body);
        return bytes.length > limit ? { status: 'oversized' as const, scannedBytes: limit + 1 } : { status: 'ok' as const, bytes, scannedBytes: bytes.length };
      },
      ...(options.onClose ? { close: options.onClose } : {}),
    });
    const filesystemFor = (files: Map<string, string>): TrustedFilesystemPort => ({
      provenance: 'mock',
      async stat(path) {
        return { isFile: files.has(path), isDirectory: !files.has(path), isSymbolicLink: false, size: Buffer.byteLength(files.get(path) ?? '') };
      },
      async lstat(path) {
        return this.stat(path);
      },
      async realpath(path) {
        return path;
      },
      async readDir() {
        throw new Error('mutable source forbidden');
      },
      async readTextFile() {
        throw new Error('mutable source forbidden');
      },
      async getCurrentRevisionDigest() {
        throw new Error('mutable source forbidden');
      },
    });
    const repoEntry = (targetBinding: RepositoryBindingV1, targetSnapshot: SourceSnapshotV1, files: Map<string, string>) => ({
      repositoryId: targetBinding.repositoryId,
      binding: targetBinding,
      filesystem: filesystemFor(files),
      bindingPort: { checkBinding: checkBindingFor(targetBinding), checkBindingBounded: checkBindingFor(targetBinding) },
      snapshotPort: { acquireSnapshot: acquireFor(targetSnapshot, files), acquireSnapshotBounded: acquireFor(targetSnapshot, files) },
      guardFor(identity: QuestionIdentityV1) {
        return createGuardedReadCapability({
          capabilityId: 'host-read-' + targetBinding.repositoryId,
          taskId: identity.taskId,
          repositoryId: targetBinding.repositoryId,
          workspaceId: targetBinding.workspaceId,
          expectedRevisionDigest: targetBinding.revisionDigest,
          policyDigest: targetBinding.policyDigest,
          provenance: 'mock',
          bounds: { maxPathLength: 1024, maxQueryLength: 256 },
          owner: {
            observeReadControl() {
              return { ...targetBinding, taskId: identity.taskId, controlVersion: 1, mode: 'runnable' as const, holdRef: null, fencingGeneration: 1, readAllowed: !revoked };
            },
            fenceReadControl(observation) {
              return { ...observation, receiptId: 'host-fence' };
            },
          },
        });
      },
    });
    const sourceRegistry = createQuestionSourceRegistry({
      repositories: [repoEntry(binding, snapshot, texts), repoEntry(secondaryBinding, secondarySnapshot, secondaryTexts)],
    });
    const embedding = createControlledQuestionEmbedding(
      { id: 'controlled-e5/1:' + hostDigest('controlled-embedding').slice(7), dimension: 2, maxTokens: 512 },
      text => {
        if (text.startsWith('passage:')) passageEmbeds++;
        else queryEmbeds++;
        return text.split(/\s+/u).map((_, i) => i + 1);
      },
      () => [1, 0],
    );
    // Tokenizer/count calls are not embeddings; count infer calls separately below.
    let actualPassages = 0,
      actualQueries = 0;
    const countedEmbedding = {
      ...embedding,
      async embed(input: Parameters<typeof embedding.embed>[0], signal?: AbortSignal) {
        if (input.kind === 'passage') actualPassages++;
        else {
          actualQueries++;
          options.onQuery?.(input.text);
        }
        return embedding.embed(input, signal);
      },
    };
    const reranker = createControlledQuestionReranker(
      { id: 'controlled-jina/1', maxTokens: 1024 },
      (_query, candidates) => {
        rerankCalls++;
        return candidates.map(() => 1);
      },
      () => {
        released++;
        return options.onRelease?.();
      },
    );
    const provider = createQuestionProvider({
      mode: 'controlled',
      endpoint: 'https://controlled.invalid/v1/messages',
      apiKey: 'controlled-host-key',
      providerId: 'controlled-provider',
      modelId: 'controlled-model',
      pricing: { inputMicrosPerMillionTokens: 100, outputMicrosPerMillionTokens: 200 },
      maxResponseBytes: 16384,
      counter: { kind: 'controlled', providerId: 'controlled-provider', modelId: 'controlled-model', countWireRequest: () => 100 },
      fetch: async (_url, init) => {
        fetchCalls++;
        options.onFetch?.();
        const wire = JSON.parse(String(init?.body)) as { messages: { content: string }[] };
        const envelope = JSON.parse(wire.messages[0]?.content ?? '{}') as Record<string, unknown>;
        options.onWire?.(envelope);
        const usage = { input_tokens: 90, output_tokens: 10 };
        if (envelope['phase'] === 'rewrite') {
          rewriteCalls++;
          lastRewriteTokens = usage.input_tokens + usage.output_tokens;
        }
        const decision =
          envelope['phase'] === 'rewrite' ? (options.rewrite ? await options.rewrite(envelope) : { kind: 'unchanged' }) : options.decision ? await options.decision(envelope) : fixtureAnswer(envelope);
        return Response.json({
          type: 'message',
          model: 'controlled-model',
          content: [{ type: 'text', text: JSON.stringify(decision) }],
          stop_reason: 'end_turn',
          usage,
        });
      },
    });
    assert.ok(provider.ok);
    const refreshProfile = QUESTION_PRODUCT_PROFILES['large'];
    assert.ok(refreshProfile);
    const hostOptions: QuestionHostOptions = {
      sourceRegistry,
      repositoryIds: ['python', 'python-secondary'],
      indexRoot,
      targetRoots: [targetRoot],
      refreshProfile,
      provider: provider.value,
      tier: 'controlled' as const,
      embedding: countedEmbedding,
      reranker,
      ...(options.onCleanupFailure ? { onCleanupFailure: options.onCleanupFailure } : {}),
    };
    const host = await createQuestionHost(hostOptions);
    return {
      root,
      targetRoot,
      indexRoot,
      host,
      hostOptions,
      sourceRegistry,
      binding,
      texts,
      profile: refreshProfile,
      provider: provider.value,
      revoke() {
        revoked = true;
      },
      counts: () => ({
        rewriteCalls,
        lastRewriteTokens,
        fetchCalls,
        passageEmbeds: actualPassages,
        queryEmbeds: actualQueries,
        rerankCalls,
        released,
        passageCounts: passageEmbeds,
        queryCounts: queryEmbeds,
      }),
      async dispose() {
        try {
          await host.close();
        } finally {
          if (!options.root) await rm(root, { recursive: true, force: true });
        }
      },
    };
  } catch (error) {
    if (createdRoot) await rm(createdRoot, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

function fixtureAnswer(envelope: Record<string, unknown>): unknown {
  const evidence = envelope['evidence'] as { spans?: { evidenceId: string; path: string; range: { startLine: number; endLine: number } }[] };
  const primary = evidence.spans?.find(row => row.path === 'recovery.py');
  if (primary) {
    return {
      kind: 'answer',
      claims: [{ claimId: 'recovery-result', text: 'recover returns ready.', kind: 'observation', evidence: [{ evidenceId: primary.evidenceId, range: primary.range }] }],
      limitations: [],
    };
  }
  const secondary = evidence.spans?.find(row => row.path === 'secondary.py');
  if (secondary) {
    return {
      kind: 'answer',
      claims: [{ claimId: 'secondary-result', text: 'secondary returns switched.', kind: 'observation', evidence: [{ evidenceId: secondary.evidenceId, range: secondary.range }] }],
      limitations: [],
    };
  }
  return { kind: 'insufficient', explanation: 'Inspected evidence unavailable.' };
}
