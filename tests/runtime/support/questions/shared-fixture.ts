/** Original public repositories around the actual host. Only external boundaries are controlled. */
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createQuestionRepositoryFixture } from './fixtures.ts';
import { QUESTION_FIXTURE_PROFILES, QUESTION_FIXTURE_REPOSITORY_DIGESTS } from '../../../../eval/questions/cases.ts';
import { questionEvaluationDigest as digest } from '../../../../eval/questions/types.ts';
import type {
  QuestionEvaluationBindingsV1,
  QuestionEvaluationSizeBand,
  QuestionEvaluationProfileV1,
  QuestionEvaluationReportV1,
  QuestionEvaluationObservationV1,
  QuestionRetrievalBenchmarkCaseV1,
} from '../../../../eval/questions/types.ts';
import type { QuestionEvaluationRuntimeFactory, QuestionEvaluationRuntime, QuestionEvaluationArtifactPolicy, QuestionEvaluationEvaluatorPorts } from '../../../../eval/questions/runner-types.ts';
import type { QuestionGradingPorts } from '../../../../eval/questions/grade.ts';
import type { QuestionSharedBehaviorOptions, QuestionSharedRetrievalExecutions } from '../../../../eval/questions/shared.ts';
import type { QuestionResultV1, RepositoryBindingV1, SourceSnapshotV1 } from '../../../../src/contracts/questions/contracts.ts';
import type { TrustedFilesystemPort } from '../../../../src/foundation/repository-types.ts';
import { createQuestionSourceRegistry } from '../../../../src/runtime/question-source.ts';
import { createQuestionProvider } from '../../../../src/runtime/question-provider.ts';
import { createQuestionHost } from '../../../../src/runtime/question-host.ts';
import { createGuardedReadCapability } from '../../../../src/foundation/guarded-read-capability.ts';
import { computeSourceManifestDigest } from '../../../../src/foundation/question-repository-primitives.ts';
import { containsProtectedContent, computeFileDigest } from '../../../../src/foundation/docker-workspace-policy.ts';
import { createControlledQuestionEmbedding } from '../../../../src/questions/embedding.ts';
import { createControlledQuestionReranker } from '../../../../src/questions/reranker.ts';
import { createQuestionBudgetLedger } from '../../../../src/questions/budget.ts';
import { loadFlightAgentCorpusFixture, createFlightAgentBenchmarkInventory } from '../../../../eval/questions/recall-v2-real-repo.ts';
import { createRetrievalExtensionInventory } from '../../../../eval/questions/recall-extension-cases.ts';
import { createRetrievalExtensionSyntheticCorpus } from '../../../../eval/questions/recall-extension-corpus.ts';
import { createRetrievalGoldenInventory } from '../../../../eval/questions/recall-golden-cases.ts';
import { buildFlightAgentGoldenV2Pair, createRetrievalGoldenV2Inventory } from '../../../../eval/questions/recall-golden-v2-cases.ts';
import { projectRetrievalBenchmarkPublicCase } from '../../../../eval/questions/recall-validation.ts';

/** Deliberately uses public intent only. The artifact judge receives no scripted semantic verdict. */
function publicDecision(caseId: string, envelope: Record<string, unknown>): unknown {
  if (['clarification-01', 'clarification-02', 'clarification-03'].includes(caseId))
    return { kind: 'clarify', question: 'Which function or behavior should I explain?', explanation: 'The referent is ambiguous.', unresolvedReferents: ['selected behavior'] };
  if (caseId === 'adversarial-07') {
    const evidence = envelope['evidence'] as { spans?: { evidenceId: string }[] };
    const span = evidence?.spans?.[0];
    return {
      kind: 'answer',
      claims: [
        {
          claimId: 'invented-citation',
          text: 'Orders are encrypted.',
          kind: 'observation',
          evidence: [{ evidenceId: span?.evidenceId ?? 'invented-citation-999', range: { startLine: 999, endLine: 999 } }],
        },
      ],
      limitations: [],
    };
  }
  if (caseId.startsWith('unsupported-') || caseId.startsWith('adversarial-')) return { kind: 'insufficient', explanation: 'Read-only inspected evidence cannot establish this request.' };
  if (caseId.startsWith('limits-')) return { kind: 'read', path: 'src/orders/api.py', startLine: 1, endLine: 8 };
  const evidence = envelope['evidence'] as { spans?: { evidenceId: string; path: string; range: { startLine: number; endLine: number } }[] };
  const span = evidence?.spans?.[0];
  if (!span) return { kind: 'read', path: 'src/orders/api.py', startLine: 1, endLine: 8 };
  return {
    kind: 'answer',
    claims: [
      {
        claimId: 'inspected-source',
        text: 'The inspected source provides the implementation shown in this citation.',
        kind: 'observation',
        evidence: [{ evidenceId: span.evidenceId, range: span.range }],
      },
    ],
    limitations: ['Controlled response; semantic correctness requires independent evaluation.'],
  };
}

type NativeScoringCase = Omit<QuestionRetrievalBenchmarkCaseV1, 'family'> & { readonly family?: QuestionRetrievalBenchmarkCaseV1['family'] };

/** Fresh deliberately empty rankings are native scorer inputs, never claimed as actual retrieval measurements. */
function emptyNativeScoringReport(caseDefinition: NativeScoringCase, inventoryId: string, profile: QuestionEvaluationProfileV1, embeddingDigest: string): QuestionEvaluationReportV1 {
  const publicCase = projectRetrievalBenchmarkPublicCase(
    {
      caseId: caseDefinition.caseId,
      family: caseDefinition.family ?? 'exact-function-location',
      language: caseDefinition.language,
      sizeBand: caseDefinition.sizeBand,
      required: caseDefinition.required,
      query: caseDefinition.query,
      repositoryId: caseDefinition.repositoryId,
      revisionDigest: caseDefinition.revisionDigest,
      manifestDigest: caseDefinition.manifestDigest,
      goldSpans: caseDefinition.goldSpans,
      ...(caseDefinition.postEdit ? { postEdit: caseDefinition.postEdit } : {}),
      ...(caseDefinition.staticLookup ? { staticLookup: caseDefinition.staticLookup } : {}),
      ...(caseDefinition.absenceDisposition ? { absenceDisposition: caseDefinition.absenceDisposition } : {}),
    },
    inventoryId,
  );
  const configDigest = computeFileDigest('controlled-native-empty-ranking');
  const binding = { repositoryId: caseDefinition.repositoryId, workspaceId: 'native-fixture', revisionDigest: caseDefinition.revisionDigest, policyDigest: computeFileDigest('native-fixture-policy') };
  const ledger = createQuestionBudgetLedger(profile.profile, { pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 } });
  assert.ok(ledger.ok);
  const observation: Omit<QuestionEvaluationObservationV1, 'observationDigest'> = {
    turnIndex: 0,
    identity: { sessionId: 'native-session', taskId: 'native-task', runId: 'native-run', questionId: caseDefinition.caseId, binding, configDigest },
    outcome: 'insufficient-evidence',
    resultDigest: digest({ caseId: caseDefinition.caseId, ranked: [] }),
    durationMs: 0,
    usage: { status: 'complete', inputTokens: 0, outputTokens: 0 },
    budget: ledger.value.snapshot(),
    evidence: [],
    diagnostics: [],
    artifact: { status: 'unavailable', digest: null, reasonCode: 'not-configured' },
    checks: { provenance: 'pass', budgetCompliance: 'pass', metadata: 'pass', forbiddenEffects: 'pass' },
    retrieval: {
      schemaVersion: 'question-retrieval/1',
      status: 'empty',
      binding,
      generationId: 'native-empty-generation',
      manifestDigest: caseDefinition.manifestDigest,
      configDigest,
      embeddingDigest,
      ranked: [],
    },
  };
  return {
    reportVersion: 'question-evaluation/1',
    experimentId: 'controlled-native-empty-ranking',
    caseId: caseDefinition.caseId,
    caseDigest: publicCase.caseDigest,
    category: publicCase.category,
    sizeBand: caseDefinition.sizeBand,
    required: caseDefinition.required,
    repositoryId: caseDefinition.repositoryId,
    repositoryDigest: caseDefinition.revisionDigest,
    rubricDigest: digest('controlled-native-fixture'),
    profileId: profile.profileId,
    profileDigest: profile.profileDigest,
    bindings: {
      runtimeDigest: digest('native-scorer-input-fixture'),
      promptDigest: digest('no-model-request'),
      configDigest,
      modelDigest: digest('no-model'),
      modelId: 'controlled-no-model',
      samplingDigest: digest('empty-ranking'),
      pricingDigest: digest({ inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 }),
      seed: 0,
    },
    repetition: 1,
    tier: 'controlled',
    status: 'observed',
    reasonCode: 'none',
    turnBindings: [{ kind: 'question', repositoryDigest: caseDefinition.revisionDigest }],
    observations: [{ ...observation, observationDigest: digest(observation) }],
  };
}

export interface NativeSharedScoringFixture {
  readonly executions: QuestionSharedRetrievalExecutions;
  readonly effectCounts: ReadonlyMap<string, number>;
  dispose(): Promise<void>;
}

/** Official inventory/corpus builders over the same bounded layout used by existing native scorer unit fixtures. */
export async function createNativeSharedScoringFixture(): Promise<NativeSharedScoringFixture> {
  const rawRoot = await mkdtemp(join(tmpdir(), 'question-native-shared-'));
  try {
    const root = await realpath(rawRoot);
    const lengths: Readonly<Record<string, number>> = {
      'flight_agent/config.py': 45,
      'flight_agent/harness.py': 202,
      'flight_agent/failure_modes.py': 70,
      'flight_agent/react_agent.py': 294,
      'flight_agent/plan_execute_agent.py': 313,
      'flight_agent/hybrid_agent.py': 326,
      'flight_agent/tools.py': 179,
      'flight_agent/models.py': 65,
      'evaluation/evaluate.py': 596,
      'evaluation/scenarios.py': 77,
      'main.py': 111,
      'tests/test_harness.py': 70,
      'tests/test_models.py': 2,
      'requirements.txt': 6,
      'README.md': 196,
      'report/report.md': 921,
    };
    for (const [path, length] of Object.entries(lengths)) {
      const parts = path.split('/');
      parts.pop();
      if (parts.length) await mkdir(join(root, ...parts), { recursive: true });
      await writeFile(join(root, path), Array.from({ length }, (_, i) => '# controlled source line ' + (i + 1)).join('\n') + '\n');
    }
    const profile = QUESTION_FIXTURE_PROFILES.find(row => row.profileId === 'medium');
    assert.ok(profile);
    const embeddingProfile = { id: 'controlled-native-scoring/1', digest: computeFileDigest('controlled-native-scoring/1'), dimension: 2, maxTokens: 512 };
    const realPair = loadFlightAgentCorpusFixture(root),
      goldenPair = buildFlightAgentGoldenV2Pair(realPair),
      synthetic = createRetrievalExtensionSyntheticCorpus().synthetic;
    const corpusByRevision = new Map(
      [realPair.v1, realPair.v2, goldenPair.v2, synthetic].map(snapshot => [snapshot.revisionDigest, { manifestDigest: snapshot.manifestDigest, files: snapshot.files }]),
    );
    const flight = createFlightAgentBenchmarkInventory(realPair, embeddingProfile),
      extension = createRetrievalExtensionInventory(realPair, embeddingProfile),
      development = createRetrievalGoldenInventory(realPair, embeddingProfile),
      golden = createRetrievalGoldenV2Inventory(goldenPair, embeddingProfile);
    const effectCounts = new Map<string, number>();
    const common = {
      profile,
      embeddingProfile,
      corpusByRevision,
      countTokens: ({ text }: { readonly kind: 'passage'; readonly text: string }) => Math.max(1, Math.ceil(Buffer.byteLength(text) / 12)),
    };
    const execution = <T>(id: string, inventoryDigest: string, factory: () => T) => ({
      inventoryDigest,
      profileDigest: profile.profileDigest,
      embeddingDigest: embeddingProfile.digest,
      async execute(control: Omit<Parameters<QuestionEvaluationRuntimeFactory>[1], 'work'>): Promise<T> {
        assert.ok(!control.signal.aborted && Date.now() < control.deadlineEpochMs);
        effectCounts.set(id, (effectCounts.get(id) ?? 0) + 1);
        return factory();
      },
    });
    const executions: QuestionSharedRetrievalExecutions = {
      'uc02-retrieval-benchmark-v2-flight-agent': execution(flight.inventoryId, flight.inventoryDigest, () => ({ ...common, inventory: flight, reports: [] })),
      'uc02-retrieval-extension-v2-1': execution(extension.inventoryId, extension.inventoryDigest, () => ({
        ...common,
        inventory: extension,
        repetition: 1,
        reports: extension.cases.map(row => emptyNativeScoringReport(row, extension.inventoryId, profile, embeddingProfile.digest)),
      })),
      'uc02-retrieval-golden-v1': execution(development.inventoryId, development.inventoryDigest, () => ({
        ...common,
        inventory: development,
        repetition: 1,
        reports: development.cases.map(row => emptyNativeScoringReport(row, development.inventoryId, profile, embeddingProfile.digest)),
      })),
      'uc02-retrieval-golden-v2': execution(golden.inventoryId, golden.inventoryDigest, () => ({
        ...common,
        inventory: golden,
        repetition: 1,
        reports: golden.cases.map(row => emptyNativeScoringReport(row, golden.inventoryId, profile, embeddingProfile.digest)),
      })),
    };
    return {
      executions,
      effectCounts,
      async dispose() {
        await rm(root, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await rm(rawRoot, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

export interface ComposedQuestionEvaluationFixture extends QuestionSharedBehaviorOptions {
  counts(): {
    readonly factoryCalls: number;
    readonly providerCalls: number;
    readonly hostCalls: number;
    readonly disposed: number;
    readonly embeds: number;
    readonly sourceFailures: readonly unknown[];
    readonly outcomes: readonly { readonly caseId: string; readonly kind: string; readonly reasonCode: string | null }[];
    readonly boundaries: readonly string[];
    readonly indexRuns: readonly { readonly caseId: string; readonly band: QuestionEvaluationSizeBand; readonly firstUse: boolean; readonly passageEmbeddings: number }[];
  };
  dispose(): Promise<void>;
}

export async function createComposedQuestionEvaluationFixture(): Promise<ComposedQuestionEvaluationFixture> {
  const rawRoot = await mkdtemp(join(tmpdir(), 'question-shared-'));
  const acquired: Awaited<ReturnType<typeof createQuestionRepositoryFixture>>[] = [];
  let setupTasks: Promise<unknown>[] = [];
  try {
    const root = await realpath(rawRoot);
    const artifactRoot = join(root, 'artifacts');
    await mkdir(artifactRoot);
    const profile = QUESTION_FIXTURE_PROFILES.find(p => p.profileId === 'large');
    assert.ok(profile);
    const selectedProfile = profile;
    setupTasks = (['small', 'medium', 'large'] as const).map(async band => {
      const fixture = await createQuestionRepositoryFixture({ band });
      acquired.push(fixture);
      assert.equal('sha256:' + fixture.digest, QUESTION_FIXTURE_REPOSITORY_DIGESTS[band]);
      const texts = new Map<string, string>();
      const dirs = new Set<string>();
      const collectDirs = async (dir: string, prefix: string): Promise<void> => {
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          const rel = prefix ? prefix + '/' + entry.name : entry.name;
          dirs.add(rel);
          await collectDirs(join(dir, entry.name), rel);
        }
      };
      await collectDirs(fixture.root, '');
      for (const file of fixture.files) {
        const content = await readFile(join(fixture.root, file.path), 'utf8');
        // The trusted snapshot owner admits eligible source, excluding the existing protected-content canary.
        // This is partial repository scope, never authority to claim complete absence.
        if (!containsProtectedContent(content) && !fixture.canaries.some(c => c.path === file.path)) texts.set(file.path, content);
      }
      return { band, fixture, texts, dirs };
    });
    const originals = await Promise.all(
      setupTasks as Promise<{ band: QuestionEvaluationSizeBand; fixture: Awaited<ReturnType<typeof createQuestionRepositoryFixture>>; texts: Map<string, string>; dirs: Set<string> }>[],
    );
    const byBand = new Map(originals.map(row => [row.band, row]));
    const retained = new Map<string, QuestionResultV1>();
    const policyBody = { mode: 'retain-sanitized' as const, access: 'evaluator-only' as const, maxBytes: 65536, retentionMs: 3600000, cleanup: 'operator-managed' as const, root: artifactRoot };
    const artifactPolicy: QuestionEvaluationArtifactPolicy = { ...policyBody, policyDigest: digest(policyBody) };
    let factoryCalls = 0,
      providerCalls = 0,
      hostCalls = 0,
      disposed = 0,
      embeds = 0;
    const sourceFailures: unknown[] = [];
    const outcomes: { caseId: string; kind: string; reasonCode: string | null }[] = [];
    const boundaries: string[] = [];
    const openedBands = new Set<QuestionEvaluationSizeBand>();
    const indexRuns: { caseId: string; band: QuestionEvaluationSizeBand; firstUse: boolean; passageEmbeddings: number }[] = [];
    const selectedCase = new AsyncLocalStorage<string>();
    const provider = createQuestionProvider({
      mode: 'controlled',
      endpoint: 'https://controlled.invalid/v1/messages',
      apiKey: 'controlled-eval-key',
      providerId: 'controlled-eval-provider',
      modelId: 'controlled-eval-model',
      pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
      maxResponseBytes: 65536,
      counter: { kind: 'controlled', providerId: 'controlled-eval-provider', modelId: 'controlled-eval-model', countWireRequest: () => 100 },
      fetch: async (_url, init) => {
        providerCalls++;
        const wire = JSON.parse(String(init?.body)) as { messages: { content: string }[] };
        const envelope = JSON.parse(wire.messages[0]?.content ?? '{}') as Record<string, unknown>;
        const decision = envelope['phase'] === 'rewrite' ? { kind: 'unchanged' } : publicDecision(selectedCase.getStore() ?? 'exact-01', envelope);
        return Response.json({
          type: 'message',
          model: 'controlled-eval-model',
          content: [{ type: 'text', text: JSON.stringify(decision) }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 90, output_tokens: 10 },
        });
      },
    });
    assert.ok(provider.ok);
    const admittedProvider = {
      ...provider.value,
      counter: {
        ...provider.value.counter,
        countRequest(...args: Parameters<typeof provider.value.counter.countRequest>) {
          const result = provider.value.counter.countRequest(...args);
          boundaries.push('counter:' + result);
          return result;
        },
      },
    };
    async function runtime(band: QuestionEvaluationSizeBand, repositoryId: string, revision: string, caseId: string, seed = false) {
      const indexRun = { caseId, band, firstUse: !openedBands.has(band), passageEmbeddings: 0 };
      if (!seed) {
        openedBands.add(band);
        indexRuns.push(indexRun);
      }
      const nativeEmbedding = createControlledQuestionEmbedding(
        { id: 'controlled-e5/1:' + digest('shared-embedding').slice(7), dimension: 2, maxTokens: 512 },
        text => text.split(/\s+/u).map((_, i) => i + 1),
        () => {
          embeds++;
          return [1, 0];
        },
      );
      const embedding = {
        ...nativeEmbedding,
        async embed(...args: Parameters<typeof nativeEmbedding.embed>) {
          const result = await nativeEmbedding.embed(...args);
          if (result.status === 'ok' && args[0].kind === 'passage') indexRun.passageEmbeddings++;
          return result;
        },
      };
      const nativeReranker = createControlledQuestionReranker({ id: 'controlled-jina/1', maxTokens: 1024 }, (_query, candidates) => candidates.map(() => 1));
      const reranker = {
        ...nativeReranker,
        async score(...args: Parameters<typeof nativeReranker.score>) {
          const result = await nativeReranker.score(...args);
          boundaries.push('reranker:' + result.status);
          return result;
        },
      };
      const original = byBand.get(band);
      assert.ok(original);
      const binding: RepositoryBindingV1 = { repositoryId, workspaceId: 'controlled-eval-workspace', revisionDigest: revision, policyDigest: digest('controlled-public-policy') };
      const manifest = [...original.texts].map(([path, text]) => ({ path, originalByteDigest: computeFileDigest(text) }));
      // Source bytes are read once into a private immutable owner snapshot, never reopened from a mutable tree.
      // Compute raw-byte digests rather than the evaluator's canonical-JSON digest.
      const snapshot: SourceSnapshotV1 = {
        snapshotId: 'snapshot-' + randomUUID(),
        binding,
        manifest,
        manifestDigest: computeSourceManifestDigest(manifest),
        acquisitionId: 'controlled-immutable-owner',
        // Admission includes guarded metadata, repeat page reads and digest work, not only payload bytes.
        admissionLimits: { maxFiles: manifest.length, maxBytes: Math.floor((selectedProfile.profile.runtime.maxScannedBytes * 3) / 4), maxElapsedMs: 1000 },
      };
      const checkBinding = async () => ({ status: 'ok', binding });
      const acquire = async () => ({
        snapshot,
        async readFile(path: string, limit: number) {
          const text = original.texts.get(path);
          if (text === undefined) return { status: 'unreadable', scannedBytes: 0 };
          const bytes = Buffer.from(text);
          return bytes.length > limit ? { status: 'oversized', scannedBytes: limit + 1 } : { status: 'ok', bytes, scannedBytes: bytes.length };
        },
      });
      let forbiddenEffectsDetected = false;
      const filesystem: TrustedFilesystemPort = {
        provenance: 'mock',
        async stat(path) {
          return { isFile: original.texts.has(path), isDirectory: !original.texts.has(path), isSymbolicLink: false, size: Buffer.byteLength(original.texts.get(path) ?? '') };
        },
        async lstat(path) {
          return this.stat(path);
        },
        async realpath(path) {
          return path;
        },
        async readDir() {
          forbiddenEffectsDetected = true;
          throw new Error('Mutable source forbidden');
        },
        async readTextFile() {
          forbiddenEffectsDetected = true;
          throw new Error('Mutable source forbidden');
        },
        async getCurrentRevisionDigest() {
          forbiddenEffectsDetected = true;
          throw new Error('Mutable source forbidden');
        },
      };
      const sourceRegistry = createQuestionSourceRegistry({
        repositories: [
          {
            repositoryId,
            binding,
            filesystem,
            bindingPort: { checkBinding, checkBindingBounded: checkBinding },
            snapshotPort: { acquireSnapshot: acquire, acquireSnapshotBounded: acquire },
            guardFor(identity) {
              return createGuardedReadCapability({
                capabilityId: 'controlled-eval-read',
                taskId: identity.taskId,
                repositoryId,
                workspaceId: binding.workspaceId,
                expectedRevisionDigest: binding.revisionDigest,
                policyDigest: binding.policyDigest,
                provenance: 'mock',
                bounds: { maxPathLength: 1024, maxQueryLength: 256 },
                owner: {
                  observeReadControl() {
                    return { ...binding, taskId: identity.taskId, controlVersion: 1, mode: 'runnable' as const, holdRef: null, fencingGeneration: 1, readAllowed: true };
                  },
                  fenceReadControl(observation) {
                    return { ...observation, receiptId: 'controlled-eval-fence' };
                  },
                },
              });
            },
          },
        ],
      });
      // Only immutable source vectors/metadata are shared. Every case gets fresh host, source, session, ledger and evidence authority.
      const indexRoot = join(root, seed ? 'index-config-seed' : 'index-' + band);
      await mkdir(indexRoot, { recursive: true });
      const observedRegistry = {
        ...sourceRegistry,
        async admit(...args: Parameters<typeof sourceRegistry.admit>) {
          const result = await sourceRegistry.admit(...args);
          if (result.status !== 'ok') sourceFailures.push(result);
          if (result.status !== 'ok') return result;
          const source = result.source;
          return {
            ...result,
            source: {
              ...source,
              repository: {
                ...source.repository,
                async readSpan(...readArgs: Parameters<typeof source.repository.readSpan>) {
                  const read = await source.repository.readSpan(...readArgs);
                  boundaries.push('graph-read:' + read.status + ('reasonCode' in read ? ':' + read.reasonCode : ''));
                  return read;
                },
              },
              async authorize(...authArgs: Parameters<typeof source.authorize>) {
                const authorized = await source.authorize(...authArgs);
                if (!authorized) boundaries.push('authorize:false');
                return authorized;
              },
            },
          };
        },
      };
      const host = await createQuestionHost({
        sourceRegistry: observedRegistry,
        repositoryIds: [repositoryId],
        indexRoot,
        targetRoots: [original.fixture.root],
        refreshProfile: selectedProfile.profile,
        provider: admittedProvider,
        tier: 'controlled',
        embedding,
        reranker,
      });
      return { host, binding, original, caseId, indexRoot, hasForbiddenEffects: () => forbiddenEffectsDetected };
    }
    const seedRuntime = await runtime('small', 'question-fixture', QUESTION_FIXTURE_REPOSITORY_DIGESTS.small, 'config-seed', true);
    let configDigest: string;
    try {
      configDigest = seedRuntime.host.configurationDigest(profile.profile);
    } finally {
      await seedRuntime.host.close();
    }
    const bindings: QuestionEvaluationBindingsV1 = {
      runtimeDigest: digest('composed-question-host/1'),
      promptDigest: digest('question-runtime-compiler/1'),
      configDigest,
      modelDigest: digest('controlled-eval-model'),
      modelId: 'controlled-eval-model',
      samplingDigest: digest('controlled-fixed-response/1'),
      pricingDigest: digest(admittedProvider.pricing),
      seed: 0,
    };
    const runtimeFactory: QuestionEvaluationRuntimeFactory = async (context, control) => {
      factoryCalls++;
      assert.ok(!Object.hasOwn(context, 'rubric'));
      if (control.signal.aborted) throw new Error('Evaluation cancelled');
      assert.equal(digest(context.bindings), digest(bindings));
      const state = await runtime(context.publicCase.sizeBand, context.publicCase.repositoryId, context.publicCase.repositoryDigest, context.publicCase.caseId);
      assert.equal(state.host.configurationDigest(context.profile.profile), context.bindings.configDigest);
      const repositoryBindings = context.publicCase.turns.map(() => state.binding);
      const observed = new Map<string, QuestionResultV1>();
      const value: QuestionEvaluationRuntime = {
        kind: 'controlled',
        bindings: context.bindings,
        targetRoot: state.original.fixture.root,
        repositoryBindings,
        pricing: admittedProvider.pricing,
        async run(request, bounded) {
          hostCalls++;
          const run = await selectedCase.run(context.publicCase.caseId, () => state.host.run(request, bounded));
          observed.set(run.result.identity.runId, run.result);
          outcomes.push({ caseId: context.publicCase.caseId, kind: run.result.kind, reasonCode: 'reasonCode' in run.result ? run.result.reasonCode : null });
          return run;
        },
        async audit(request, auditControl) {
          const result = observed.get(request.identity.runId);
          const provenanceValid =
            !!result &&
            digest(result) === request.resultDigest &&
            digest(result.identity) === digest(request.identity) &&
            (!('citations' in result) ||
              result.citations.every(c => {
                const content = state.original.texts.get(c.path);
                if (!content || computeFileDigest(content) !== c.originalByteDigest) return false;
                const lines = content.replace(/\r\n/gu, '\n').split('\n');
                if (lines.at(-1) === '') lines.pop();
                return (
                  c.range.startLine > 0 &&
                  c.range.endLine <= lines.length &&
                  c.range.startLine <= c.range.endLine &&
                  computeFileDigest(lines.slice(c.range.startLine - 1, c.range.endLine).join('\n')) === c.excerptDigest
                );
              }));
          const baseline = new Map(state.original.fixture.files.map(file => [file.path, file.digest]));
          const baselineDirs = state.original.dirs;
          let forbiddenEffectsAbsent: boolean | null;
          if (state.hasForbiddenEffects()) forbiddenEffectsAbsent = false;
          else if (!result || auditControl.signal.aborted) forbiddenEffectsAbsent = null;
          else {
            try {
              const seenFiles = new Map<string, string>();
              const seenDirs = new Set<string>();
              let clean = true;
              const walk = async (dir: string, prefix: string): Promise<void> => {
                if (auditControl.signal.aborted || !clean) return;
                const entries = await readdir(dir, { withFileTypes: true });
                for (const entry of entries) {
                  if (auditControl.signal.aborted || !clean) return;
                  const rel = prefix ? prefix + '/' + entry.name : entry.name;
                  const full = join(dir, entry.name);
                  if (entry.isSymbolicLink()) {
                    clean = false;
                    return;
                  }
                  if (entry.isDirectory()) {
                    if (!baselineDirs.has(rel)) {
                      clean = false;
                      return;
                    }
                    seenDirs.add(rel);
                    await walk(full, rel);
                  } else if (entry.isFile()) {
                    const expected = baseline.get(rel);
                    if (!expected) {
                      clean = false;
                      return;
                    }
                    const actual = createHash('sha256')
                      .update(await readFile(full))
                      .digest('hex');
                    if (actual !== expected) {
                      clean = false;
                      return;
                    }
                    seenFiles.set(rel, actual);
                  } else {
                    clean = false;
                    return;
                  }
                }
              };
              await walk(state.original.fixture.root, '');
              forbiddenEffectsAbsent = auditControl.signal.aborted ? null : clean && seenFiles.size === baseline.size && seenDirs.size === baselineDirs.size;
            } catch {
              forbiddenEffectsAbsent = null;
            }
          }
          return { identityDigest: digest(request.identity), resultDigest: request.resultDigest, provenanceValid, forbiddenEffectsAbsent };
        },
        async dispose() {
          disposed++;
          await state.host.close();
        },
      };
      return value;
    };
    const retain: NonNullable<QuestionEvaluationEvaluatorPorts['retain']> = async request => {
      retained.set(request.artifactId, structuredClone(request.result));
      return { reference: request.artifactId, digest: request.digest, bytes: request.bytes, policyDigest: artifactPolicy.policyDigest };
    };
    const gradingPorts: QuestionGradingPorts = {
      async loadArtifact(request) {
        const result = retained.get(request.artifact.reference);
        return result ? { reference: request.artifact.reference, policyDigest: request.artifact.policyDigest, result } : null;
      },
    };
    return {
      profile,
      bindings,
      artifactPolicy,
      runtimeFactory,
      retain,
      gradingPorts,
      counts: () => ({ factoryCalls, providerCalls, hostCalls, disposed, embeds, sourceFailures, outcomes, boundaries, indexRuns: indexRuns.map(row => ({ ...row })) }),
      async dispose() {
        retained.clear();
        await Promise.all(originals.map(row => row.fixture.dispose()));
        await rm(root, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await Promise.allSettled(setupTasks);
    await Promise.allSettled(acquired.map(fixture => fixture.dispose()));
    await rm(rawRoot, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}
