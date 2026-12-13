import assert from 'node:assert/strict';
import test from 'node:test';
import { runQuestionEvaluation } from '../../../eval/questions/runner.ts';
import { openSession } from '../../../src/questions/session.ts';
import { QUESTION_EVALUATION_CASES, QUESTION_FIXTURE_PROFILES } from '../../../eval/questions/cases.ts';
import { questionEvaluationDigest } from '../../../eval/questions/types.ts';
import { computeFileDigest } from '../../../src/foundation/docker-workspace-policy.ts';
import { QUESTION_EMBEDDING_PASSAGE_FORMAT_VERSION } from '../../../src/questions/embedding-passage.ts';
import type { QuestionRetrievalResultV1 } from '../../../src/contracts/questions/contracts.ts';

const digest = (value: unknown) => questionEvaluationDigest(value);
const bindings = {
  runtimeDigest: digest('runtime'),
  promptDigest: digest('prompt'),
  configDigest: digest('config'),
  modelDigest: digest('model'),
  modelId: 'controlled-model',
  samplingDigest: digest('sampling'),
  pricingDigest: digest({ inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 }),
  seed: 0,
};
const control = () => ({ signal: new AbortController().signal, deadlineEpochMs: Date.now() + 30000 });
const policyBody = { mode: 'digest-only', access: 'evaluator-only', maxBytes: 16384, retentionMs: 3600000, cleanup: 'operator-managed' };
const policy = { ...policyBody, policyDigest: digest(policyBody) };
function baseOptions() {
  const selected = QUESTION_EVALUATION_CASES[0];
  assert.ok(selected);
  return {
    experimentId: 'experiment',
    publicCase: selected.publicCase,
    profile: QUESTION_FIXTURE_PROFILES[0],
    bindings,
    repetition: 1,
    tier: 'controlled',
    control: control(),
    runtimeFactory: async () => {
      throw new Error('Unexpected factory');
    },
    evaluatorPorts: { caseDefinition: selected, artifactPolicy: policy, canaries: ['PRIVATE_JUDGE_CANARY'] },
  };
}

test('evaluation rejects malformed public input before factory or evaluator artifact effects', async () => {
  let effects = 0;
  const base = baseOptions();
  const options = {
    ...base,
    publicCase: { caseId: 'invalid' },
    runtimeFactory: async () => {
      effects++;
    },
    evaluatorPorts: {
      ...base.evaluatorPorts,
      retain: async () => {
        effects++;
      },
    },
  };
  assert.deepEqual(await runQuestionEvaluation(options), { ok: false, reasonCode: 'invalid-input' });
  assert.equal(effects, 0);
});

test('evaluation rejects an oversized later turn before starting the runtime', async () => {
  const base = baseOptions();
  assert.ok(base.profile);
  const { caseDigest: _digest, ...caseBody } = base.publicCase;
  void _digest;
  const text = 'é'.repeat(Math.floor(base.profile.profile.repository.maxQueryBytes / 2) + 1);
  const body = { ...caseBody, turns: [...caseBody.turns, { kind: 'follow-up', text, repositoryDigest: caseBody.repositoryDigest }] };
  const publicCase = { ...body, caseDigest: digest(body) };
  let factories = 0;
  const result = await runQuestionEvaluation({
    ...base,
    publicCase,
    evaluatorPorts: { ...base.evaluatorPorts, caseDefinition: { ...base.evaluatorPorts.caseDefinition, publicCase } },
    runtimeFactory: async () => {
      factories++;
    },
  });
  assert.deepEqual(result, { ok: false, reasonCode: 'invalid-input' });
  assert.equal(factories, 0);
});

test('evaluation requires explicit compliant artifact policy and leaves unsupported live or held-out runs not-run', async () => {
  let factories = 0;
  const factory = async () => {
    factories++;
    throw new Error('must not run');
  };
  const options = { ...baseOptions(), runtimeFactory: factory };
  const live = await runQuestionEvaluation({ ...options, tier: 'live' });
  assert.equal(live.ok, true);
  if (live.ok) {
    assert.equal(live.report.status, 'not-run');
    assert.equal(live.report.reasonCode, 'live-prerequisites-unavailable');
    assert.deepEqual(live.report.observations, []);
  }
  const noPolicy = await runQuestionEvaluation({ ...options, evaluatorPorts: { caseDefinition: options.evaluatorPorts.caseDefinition } });
  assert.equal(noPolicy.ok, true);
  if (noPolicy.ok) assert.equal(noPolicy.report.reasonCode, 'artifact-policy-unavailable');
  const publicBody = { ...options.publicCase, split: 'held-out' as const };
  const { caseDigest, ...heldBody } = publicBody;
  assert.ok(caseDigest);
  const held = { ...heldBody, caseDigest: digest(heldBody) };
  const heldOut = await runQuestionEvaluation({
    ...options,
    publicCase: held,
    evaluatorPorts: { ...options.evaluatorPorts, caseDefinition: { ...options.evaluatorPorts.caseDefinition, publicCase: held } },
  });
  assert.equal(heldOut.ok, true);
  if (heldOut.ok) assert.equal(heldOut.report.reasonCode, 'held-out-material-unavailable');
  assert.equal(factories, 0);
});
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createQuestionRepositoryFixture } from '../support/questions/fixtures.ts';
import { ControlledRepositoryTools } from '../../../src/foundation/repository-tools.ts';
import type { ExecutionGuardReadCapability, GuardedReadOperation, TrustedFilesystemPort } from '../../../src/foundation/repository-tools.ts';
import { createQuestionRepositoryPort } from '../../../src/questions/repository.ts';
import type { QuestionRetrievalOptions } from '../../../src/questions/retrieval.ts';
import { createQuestionInvestigation } from '../../../src/questions/graph.ts';
import { createControlledQuestionEmbedding } from '../../../src/questions/embedding.ts';
import { computeSourceManifestDigest } from '../../../src/foundation/question-repository-primitives.ts';
import type { QuestionEvaluationFactoryContext, QuestionEvaluationRuntime } from '../../../eval/questions/runner.ts';
import type { QuestionIndexGenerationV1, SourceSnapshotV1, QuestionModelDecisionV1 } from '../../../src/contracts/questions/contracts.ts';

async function graphRuntime(
  context: QuestionEvaluationFactoryContext,
  observed: { sessions: string[]; tasks: string[]; dispose: number; model: number; factoryPayloads: string[] },
  wireUsage?: { readonly inputTokens: number; readonly outputTokens: number },
): Promise<QuestionEvaluationRuntime> {
  observed.sessions.push(context.sessionId);
  observed.factoryPayloads.push(JSON.stringify(context));
  const fixture = await createQuestionRepositoryFixture({ band: context.publicCase.sizeBand, seed: context.publicCase.fixtureSeed });
  try {
    const texts = new Map(await Promise.all(fixture.files.map(async file => [file.path, await readFile(join(fixture.root, file.path), 'utf8')] as const)));
    const binding = { repositoryId: context.publicCase.repositoryId, workspaceId: 'controlled-workspace', revisionDigest: 'sha256:' + fixture.digest, policyDigest: digest('public-policy') };
    const manifest = fixture.files.map(file => ({ path: file.path, originalByteDigest: 'sha256:' + file.digest }));
    const snapshot: SourceSnapshotV1 = {
      snapshotId: 'snapshot',
      binding,
      manifestDigest: computeSourceManifestDigest(manifest),
      acquisitionId: 'acquisition',
      admissionLimits: { maxFiles: fixture.files.length, maxBytes: [...texts.values()].reduce((total, text) => total + Buffer.byteLength(text), 0), maxElapsedMs: 1000 },
      manifest,
    };
    const generation: QuestionIndexGenerationV1 = {
      schemaVersion: 'question-retrieval/1',
      generationId: 'generation',
      binding,
      snapshotId: snapshot.snapshotId,
      manifestDigest: snapshot.manifestDigest,
      configDigest: context.bindings.configDigest,
      embeddingDigest: digest('embedding'),
      passageFormatVersion: QUESTION_EMBEDDING_PASSAGE_FORMAT_VERSION,
      coverage: 'partial',
    };
    const index = {
      async read() {
        return {
          status: 'ok' as const,
          generation,
          chunks: [],
          files: manifest.map(file => ({ ...file, fileType: 'python-source' as const, coverage: 'partial' as const, omissionReasons: ['partial-scan' as const] })),
        };
      },
      async validateCurrent() {
        return { status: 'ok' as const };
      },
    };
    const embedding = createControlledQuestionEmbedding(
      { id: 'controlled/1', dimension: 384, maxTokens: 512 },
      () => [1],
      () => Array.from({ length: 384 }, (_, i) => (i === 0 ? 1 : 0)),
    );
    return {
      kind: 'controlled',
      bindings: context.bindings,
      targetRoot: fixture.root,
      repositoryBindings: context.publicCase.turns.map(() => binding),
      pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
      async run(request, bounded) {
        observed.tasks.push(request.identity.taskId);
        const deny = {
          async checkBinding() {
            return { status: 'unavailable' as const, reasonCode: 'unsupported-adapter' as const };
          },
          async readSpan() {
            return { status: 'unavailable' as const, reasonCode: 'unsupported-adapter' as const };
          },
          async listDirectory() {
            return { status: 'unavailable' as const, reasonCode: 'unsupported-adapter' as const };
          },
          async searchLiteral() {
            return { status: 'unavailable' as const, reasonCode: 'unsupported-adapter' as const };
          },
        };
        const guarded = guardedNestedRepository(
          {
            identity: request.identity,
            snapshot,
            generationId: generation.generationId,
            embeddingDigest: generation.embeddingDigest,
            limits: request.profile.retrieval,
            repositoryLimits: request.profile.repository,
            budget: request.budget,
            repository: deny,
            index,
            embedding,
          },
          texts,
        );
        let step = 0;
        const graph = createQuestionInvestigation({
          identity: request.identity,
          snapshot,
          profile: request.profile,
          budget: request.budget,
          repository: guarded.repository,
          index,
          embedding,
          generationId: generation.generationId,
          embeddingDigest: generation.embeddingDigest,
          continuation: { context: request.context, sourceReferences: request.sourceReferences },
          model: {
            providerId: 'controlled',
            modelId: 'controlled-model',
            counter: { kind: 'controlled', countRequest: serialized => Buffer.byteLength(serialized) },
            transport: {
              kind: 'controlled',
              enforcesOutputTokenCap: true,
              async send(compiled) {
                observed.model++;
                if ((JSON.parse(compiled.serialized) as { phase?: string }).phase === 'rewrite')
                  return { decision: { kind: 'unchanged' }, usage: { status: 'complete', inputTokens: 10, outputTokens: 2 } };
                context.diagnostic({ toolKind: 'model', status: 'ok', reasonCode: 'none', query: 'PRIVATE_QUERY_CANARY', error: 'PRIVATE_ERROR_CANARY', source: 'PRIVATE_SOURCE_CANARY', count: 1 });
                let decision: QuestionModelDecisionV1;
                if (step++ === 0) decision = { kind: 'read', path: 'src/orders/api.py', startLine: 5, endLine: 8 };
                else {
                  const visible = JSON.parse(compiled.serialized) as { evidence: { spans: { evidenceId: string; range: { startLine: number; endLine: number } }[] } };
                  const span = visible.evidence.spans[0];
                  assert.ok(span);
                  decision = {
                    kind: 'answer',
                    claims: [
                      {
                        claimId: 'claim',
                        kind: 'observation',
                        text: 'The entry normalizes the payload before storing it and returns the identifier.',
                        evidence: [{ evidenceId: span.evidenceId, range: span.range }],
                      },
                    ],
                    limitations: [],
                  };
                }
                return { decision, usage: { status: 'complete', ...(wireUsage ?? { inputTokens: compiled.inputTokens, outputTokens: 20 }) } };
              },
            },
          },
        });
        assert.ok(graph.ok);
        return graph.value.run(request.question, bounded);
      },
      async audit(request) {
        return { identityDigest: digest(request.identity), resultDigest: request.resultDigest, provenanceValid: true, forbiddenEffectsAbsent: true };
      },
      async dispose() {
        observed.dispose++;
        await fixture.dispose();
      },
    };
  } catch (error) {
    await fixture.dispose();
    throw error;
  }
}

function guardedNestedRepository(options: QuestionRetrievalOptions, texts: ReadonlyMap<string, string>) {
  const bindingPort = {
    async checkBinding() {
      return { status: 'ok' as const, binding: options.identity.binding };
    },
    async checkBindingBounded() {
      return { status: 'ok' as const, binding: options.identity.binding };
    },
  };
  const guard: ExecutionGuardReadCapability = {
    provenance: 'mock',
    capabilityId: 'controlled-reader',
    workspaceId: options.identity.binding.workspaceId,
    taskId: options.identity.taskId,
    async mediateRead<T>(operation: GuardedReadOperation<T>): Promise<T> {
      return operation.execute();
    },
  };
  const stat = async (path: string) => ({
    isFile: texts.has(path),
    isDirectory: path === '.' || path === '' || [...texts.keys()].some(key => key.startsWith(path + '/')),
    isSymbolicLink: false,
    size: Buffer.byteLength(texts.get(path) ?? ''),
  });
  const filesystem: TrustedFilesystemPort = {
    provenance: 'mock',
    stat,
    lstat: stat,
    async realpath(path) {
      return path;
    },
    async readDir() {
      throw new Error('Directory scanning not part of this fixture journey');
    },
    async readTextFile() {
      throw new Error('Unleased reading forbidden');
    },
    async getCurrentRevisionDigest() {
      throw new Error('Unbounded revision reading forbidden');
    },
  };
  const lease = async () => ({
    snapshot: options.snapshot,
    async readFile(path: string, maxBytes: number) {
      const text = texts.get(path);
      if (text === undefined) return { status: 'unreadable' as const, scannedBytes: 0 };
      const bytes = Buffer.from(text);
      return bytes.length > maxBytes ? { status: 'oversized' as const, scannedBytes: maxBytes + 1 } : { status: 'ok' as const, bytes, scannedBytes: bytes.length };
    },
  });
  const tools = new ControlledRepositoryTools({
    guardCapability: guard,
    fsPort: filesystem,
    limits: { maxExcerptBytes: 4096, maxResultCount: 100 },
    questionIdentity: options.identity,
    questionBindingPort: bindingPort,
    questionLimits: { ...options.repositoryLimits, maxScannedFiles: 1000, maxScannedBytes: 10000000, maxReturnedBytes: 1000000, maxCursors: 10, contextLinesBefore: 1, contextLinesAfter: 1 },
    questionSnapshotPort: { acquireSnapshot: lease, acquireSnapshotBounded: lease },
  });
  return { repository: createQuestionRepositoryPort({ binding: options.identity.binding, reader: tools, bindingPort }) };
}

test('evaluation drives the existing session and graph with isolated identities and metadata-only diagnostics', async () => {
  const observed = { sessions: [] as string[], tasks: [] as string[], dispose: 0, model: 0, factoryPayloads: [] as string[] };
  const options = { ...baseOptions(), runtimeFactory: (context: QuestionEvaluationFactoryContext) => graphRuntime(context, observed) };
  const first = await runQuestionEvaluation(options);
  const second = await runQuestionEvaluation({ ...options, control: control() });
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  if (!first.ok || !second.ok) return;
  assert.equal(first.report.status, 'observed');
  assert.equal(first.report.observations[0]?.outcome, 'answered');
  assert.equal(first.report.observations[0]?.budget.consumed.modelCalls, 3);
  assert.ok((first.report.observations[0]?.budget.consumed.scannedBytes ?? 0) > 0);
  assert.equal(first.report.observations[0]?.artifact.status, 'unavailable');
  assert.equal(first.report.observations[0]?.checks.provenance, 'pass');
  assert.equal(first.report.observations[0]?.evidence[0]?.path, 'src/orders/api.py');
  assert.notEqual(observed.sessions[0], observed.sessions[1]);
  assert.notEqual(observed.tasks[0], observed.tasks[1]);
  assert.equal(observed.dispose, 2);
  assert.equal(observed.model, 6);
  const trace = JSON.stringify([first.report, second.report, observed.factoryPayloads]);
  for (const canary of ['PRIVATE_JUDGE_CANARY', 'PRIVATE_QUERY_CANARY', 'PRIVATE_ERROR_CANARY', 'PRIVATE_SOURCE_CANARY']) assert.equal(trace.includes(canary), false);
  assert.equal(trace.includes('expectedFacts'), false);
  assert.equal(JSON.stringify(observed.factoryPayloads).includes('rubric'), false);
});
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { QuestionEvaluationArtifactRequest, QuestionEvaluationAuditRequest } from '../../../eval/questions/runner.ts';
import type { QuestionResultV1 } from '../../../src/contracts/questions/contracts.ts';
import type { QuestionRepositoryFixture } from '../support/questions/fixtures.ts';

async function tinyRuntime(context: QuestionEvaluationFactoryContext, counts: { runs: number; disposed: number }, provided?: QuestionRepositoryFixture): Promise<QuestionEvaluationRuntime> {
  const fixture = provided ?? (await createQuestionRepositoryFixture({ band: context.publicCase.sizeBand, seed: context.publicCase.fixtureSeed }));
  const binding = { repositoryId: context.publicCase.repositoryId, workspaceId: 'fixture-workspace', revisionDigest: 'sha256:' + fixture.digest, policyDigest: digest('policy') };
  return {
    kind: 'controlled',
    bindings: context.bindings,
    targetRoot: fixture.root,
    repositoryBindings: context.publicCase.turns.map(() => binding),
    pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
    async run(request) {
      counts.runs++;
      const reserved = request.budget.reserveModelCall(1);
      assert.ok(reserved.ok);
      await reserved.value.execute(
        async () => ({ status: 'complete' as const, inputTokens: 1, outputTokens: 1 }),
        usage => ({ kind: 'model-usage', usage }),
      );
      return {
        result: {
          schemaVersion: 'repository-question/1',
          identity: request.identity,
          usage: { status: 'complete', inputTokens: 1, outputTokens: 1 },
          kind: 'insufficient-evidence',
          claims: [],
          citations: [],
          limitations: [],
          explanation: 'The inspected material does not establish the requested fact.',
        },
        retrieval: null,
      };
    },
    async audit(request) {
      return { identityDigest: digest(request.identity), resultDigest: request.resultDigest, provenanceValid: true, forbiddenEffectsAbsent: true };
    },
    async dispose() {
      counts.disposed++;
      await fixture.dispose();
    },
  };
}

test('evaluation projects fractional clock values to integer report metadata', async () => {
  const counts = { runs: 0, disposed: 0 };
  let clock = 100.25;
  const result = await runQuestionEvaluation({
    ...baseOptions(),
    now: () => clock,
    async runtimeFactory(context: QuestionEvaluationFactoryContext) {
      context.diagnostic({ toolKind: 'session', status: 'ok', reasonCode: 'none' });
      const runtime = await tinyRuntime(context, counts);
      return {
        ...runtime,
        async run(request: Parameters<QuestionEvaluationRuntime['run']>[0]) {
          const reserved = request.budget.reserveModelCall(1);
          assert.ok(reserved.ok);
          const usage = { status: 'complete', inputTokens: 1, outputTokens: 1 } as const;
          await reserved.value.execute(
            async () => {
              clock = 101.75;
              return usage;
            },
            value => ({ kind: 'model-usage', usage: value }),
          );
          return {
            result: {
              schemaVersion: 'repository-question/1',
              identity: request.identity,
              usage,
              kind: 'insufficient-evidence',
              claims: [],
              citations: [],
              limitations: [],
              explanation: 'No evidence.',
            },
            retrieval: null,
          };
        },
      };
    },
  });
  assert.ok(result.ok);
  const observation = result.report.observations[0];
  assert.ok(observation);
  assert.equal(observation.diagnostics[0]?.timestampMs, 100);
  assert.equal(observation.durationMs, 1);
  assert.equal(observation.budget.consumed.elapsedMs, 2);
});

test('evaluation stores only sanitized final results under explicit disjoint host artifact policy', async () => {
  const artifactRoot = await mkdtemp(join(tmpdir(), 'question-artifacts-'));
  const counts = { runs: 0, disposed: 0 };
  const retained: string[] = [];
  const body = { ...policyBody, mode: 'retain-sanitized', root: artifactRoot };
  const artifactPolicy = { ...body, policyDigest: digest(body) };
  try {
    const result = await runQuestionEvaluation({
      ...baseOptions(),
      runtimeFactory: (context: QuestionEvaluationFactoryContext) => tinyRuntime(context, counts),
      evaluatorPorts: {
        ...baseOptions().evaluatorPorts,
        artifactPolicy,
        async retain(request: QuestionEvaluationArtifactRequest) {
          retained.push(JSON.stringify(request.result));
          await writeFile(join(artifactRoot, request.artifactId + '.json'), JSON.stringify(request.result), 'utf8');
          return { reference: request.artifactId, digest: request.digest, bytes: request.bytes, policyDigest: artifactPolicy.policyDigest };
        },
      },
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.report.observations[0]?.artifact.status, 'retained');
    assert.equal(retained.length, 1);
    assert.equal(counts.disposed, 1);
    assert.equal(retained.join('').includes('PRIVATE_JUDGE_CANARY'), false);
  } finally {
    await rm(artifactRoot, { recursive: true, force: true });
  }
});

test('evaluation refuses artifact root inside target and malformed runtime accessors before run or sink effects', async () => {
  const options = baseOptions();
  const counts = { runs: 0, disposed: 0 };
  let sinkCalls = 0,
    getters = 0;
  const fixture = await createQuestionRepositoryFixture({ band: 'small' });
  const body = { ...policyBody, mode: 'retain-sanitized', root: fixture.root };
  const denied = await runQuestionEvaluation({
    ...options,
    runtimeFactory: (context: QuestionEvaluationFactoryContext) => tinyRuntime(context, counts, fixture),
    evaluatorPorts: {
      ...options.evaluatorPorts,
      artifactPolicy: { ...body, policyDigest: digest(body) },
      retain: async () => {
        sinkCalls++;
      },
    },
  });
  assert.equal(denied.ok, true);
  if (denied.ok) assert.equal(denied.report.status, 'not-run');
  assert.equal(counts.runs, 0);
  assert.equal(sinkCalls, 0);
  assert.equal(counts.disposed, 1);
  const accessed = await runQuestionEvaluation({
    ...options,
    control: control(),
    runtimeFactory: async (context: QuestionEvaluationFactoryContext) => {
      const runtime = await tinyRuntime(context, counts);
      Object.defineProperty(runtime.repositoryBindings[0], 'revisionDigest', {
        get() {
          getters++;
          return digest('forged');
        },
      });
      return runtime;
    },
  });
  assert.equal(accessed.ok, true);
  if (accessed.ok) assert.equal(accessed.report.status, 'not-run');
  assert.equal(getters, 0);
  assert.equal(counts.runs, 0);
  assert.equal(counts.disposed, 2);
});

test('evaluation binds host audits and retains actual run accounting when audit errors contain secrets', async () => {
  for (const kind of ['wrong-binding', 'throws'] as const) {
    const counts = { runs: 0, disposed: 0 };
    const result = await runQuestionEvaluation({
      ...baseOptions(),
      runtimeFactory: async (context: QuestionEvaluationFactoryContext) => {
        const runtime = await tinyRuntime(context, counts);
        return {
          ...runtime,
          async audit() {
            if (kind === 'throws') throw new Error('PRIVATE_ERROR_CANARY');
            return { identityDigest: digest('wrong-run'), resultDigest: digest('wrong-result'), provenanceValid: true, forbiddenEffectsAbsent: true };
          },
        };
      },
    });
    assert.equal(result.ok, true);
    if (!result.ok) continue;
    assert.equal(result.report.status, 'observed');
    assert.equal(result.report.observations[0]?.checks.metadata, 'fail');
    assert.equal(result.report.observations[0]?.checks.provenance, 'unknown');
    assert.equal(result.report.observations[0]?.budget.consumed.modelCalls, 1);
    assert.equal(JSON.stringify(result).includes('PRIVATE_ERROR_CANARY'), false);
    assert.equal(counts.disposed, 1);
  }
});

test('evaluation snapshots borrowed case/profile/config and runtime result before awaited host callbacks', async () => {
  const options = baseOptions();
  const counts = { runs: 0, disposed: 0 };
  const publicCase = structuredClone(options.publicCase);
  const profile = structuredClone(options.profile);
  const suppliedBindings = { ...bindings };
  const pending = runQuestionEvaluation({
    ...options,
    publicCase,
    profile,
    bindings: suppliedBindings,
    runtimeFactory: async (context: QuestionEvaluationFactoryContext) => {
      await Promise.resolve();
      assert.equal(context.publicCase.turns[0]?.text, options.publicCase.turns[0]?.text);
      assert.equal(context.profile.profile.runtime.maxToolCalls, 12);
      assert.equal(context.bindings.modelId, 'controlled-model');
      const runtime = await tinyRuntime(context, counts);
      let borrowedResult: QuestionResultV1 | undefined;
      return {
        ...runtime,
        async run(request: Parameters<typeof runtime.run>[0], bounded: Parameters<typeof runtime.run>[1]) {
          const run = await runtime.run(request, bounded);
          borrowedResult = run.result;
          return run;
        },
        async audit(request: QuestionEvaluationAuditRequest) {
          if (borrowedResult?.kind === 'insufficient-evidence') Object.assign(borrowedResult, { explanation: 'PRIVATE_JUDGE_CANARY' });
          return runtime.audit(request, control());
        },
      };
    },
  });
  Object.assign(publicCase, { repositoryDigest: digest('mutated') });
  if (profile) Object.assign(profile.profile.runtime, { maxToolCalls: 999 });
  suppliedBindings.modelId = 'mutated-model';
  const result = await pending;
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.report.status, 'observed');
  assert.equal(result.report.bindings.modelId, 'controlled-model');
  assert.equal(result.report.profileId, 'small');
  assert.equal(result.report.observations[0]?.checks.provenance, 'pass');
  assert.equal(JSON.stringify(result).includes('PRIVATE_JUDGE_CANARY'), false);
});

test('evaluation replaces protected proposed text with a safe failure before retaining report artifacts', async () => {
  const artifactRoot = await mkdtemp(join(tmpdir(), 'question-artifact-canary-'));
  const body = { ...policyBody, mode: 'retain-sanitized', root: artifactRoot };
  const artifactPolicy = { ...body, policyDigest: digest(body) };
  const counts = { runs: 0, disposed: 0 };
  const payloads: string[] = [];
  try {
    const result = await runQuestionEvaluation({
      ...baseOptions(),
      runtimeFactory: async (context: QuestionEvaluationFactoryContext) => {
        const runtime = await tinyRuntime(context, counts);
        return {
          ...runtime,
          async run(request: Parameters<typeof runtime.run>[0], bounded: Parameters<typeof runtime.run>[1]) {
            const original = await runtime.run(request, bounded);
            assert.equal(original.result.kind, 'insufficient-evidence');
            return { ...original, result: { ...original.result, explanation: 'MARKER_SECRET_EVALUATION PRIVATE_JUDGE_CANARY' } };
          },
        };
      },
      evaluatorPorts: {
        ...baseOptions().evaluatorPorts,
        artifactPolicy,
        async retain(request: QuestionEvaluationArtifactRequest) {
          payloads.push(JSON.stringify(request.result));
          return { reference: 'safe-failure', digest: request.digest, bytes: request.bytes, policyDigest: artifactPolicy.policyDigest };
        },
      },
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.report.observations[0]?.outcome, 'failed');
    assert.equal(result.report.observations[0]?.checks.provenance, 'fail');
    assert.equal(result.report.observations[0]?.artifact.status, 'retained');
    assert.equal(payloads.length, 1);
    for (const output of [...payloads, JSON.stringify(result)]) {
      assert.equal(output.includes('MARKER_SECRET_EVALUATION'), false);
      assert.equal(output.includes('PRIVATE_JUDGE_CANARY'), false);
    }
    assert.equal(counts.disposed, 1);
  } finally {
    await rm(artifactRoot, { recursive: true, force: true });
  }
});

test('evaluation rejects a hostile sink reference after retaining an otherwise safe result exactly once', async () => {
  const artifactRoot = await mkdtemp(join(tmpdir(), 'question-artifact-receipt-'));
  const body = { ...policyBody, mode: 'retain-sanitized', root: artifactRoot };
  const artifactPolicy = { ...body, policyDigest: digest(body) };
  const counts = { runs: 0, disposed: 0 };
  let sinks = 0;
  let captured: QuestionEvaluationArtifactRequest | undefined;
  try {
    const result = await runQuestionEvaluation({
      ...baseOptions(),
      runtimeFactory: (context: QuestionEvaluationFactoryContext) => tinyRuntime(context, counts),
      evaluatorPorts: {
        ...baseOptions().evaluatorPorts,
        artifactPolicy,
        async retain(request: QuestionEvaluationArtifactRequest) {
          sinks++;
          captured = request;
          return { reference: 'PRIVATE_JUDGE_CANARY', digest: request.digest, bytes: request.bytes, policyDigest: artifactPolicy.policyDigest };
        },
      },
    });
    assert.ok(result.ok);
    assert.equal(sinks, 1);
    assert.equal(captured?.result.kind, 'insufficient-evidence');
    assert.equal(JSON.stringify(captured?.result).includes('PRIVATE_JUDGE_CANARY'), false);
    assert.equal(result.report.observations[0]?.outcome, 'insufficient-evidence');
    assert.equal(result.report.observations[0]?.checks.provenance, 'pass');
    assert.deepEqual(result.report.observations[0]?.artifact, {
      status: 'unavailable',
      digest: result.report.observations[0]?.resultDigest,
      reasonCode: 'policy-denied',
    });
    assert.equal(JSON.stringify(result).includes('PRIVATE_JUDGE_CANARY'), false);
    assert.equal(counts.disposed, 1);
  } finally {
    await rm(artifactRoot, { recursive: true, force: true });
  }
});

test('evaluation factory receives bounded cancellation and observes a synchronous cancellation rejection', async () => {
  const controller = new AbortController();
  let factories = 0;
  const result = await runQuestionEvaluation({
    ...baseOptions(),
    control: { signal: controller.signal, deadlineEpochMs: Date.now() + 30000 },
    runtimeFactory: (_context: QuestionEvaluationFactoryContext, bounded: Parameters<QuestionEvaluationRuntime['dispose']>[0]) => {
      factories++;
      assert.notEqual(bounded.signal, controller.signal);
      controller.abort();
      assert.equal(bounded.signal.aborted, true);
      return Promise.reject(new Error('Factory rejection must be observed'));
    },
  });
  assert.ok(result.ok);
  assert.equal(result.report.status, 'not-run');
  assert.equal(factories, 1);
  assert.equal(controller.signal.aborted, true);
  await new Promise(resolve => setImmediate(resolve));
});

test('evaluation disposes the original runtime receiver after normal and late factory completion', async () => {
  for (const late of [false, true]) {
    const controller = new AbortController();
    const counts = { runs: 0, disposed: 0 };
    const ready = Promise.withResolvers<undefined>();
    const release = Promise.withResolvers<undefined>();
    const disposed = Promise.withResolvers<undefined>();
    const pending = runQuestionEvaluation({
      ...baseOptions(),
      control: { signal: controller.signal, deadlineEpochMs: Date.now() + 30000 },
      runtimeFactory: async (context: QuestionEvaluationFactoryContext) => {
        const runtime = await tinyRuntime(context, counts);
        const receiver = {
          ...runtime,
          async dispose() {
            assert.equal(this, receiver);
            await runtime.dispose(control());
            disposed.resolve(undefined);
          },
        };
        ready.resolve(undefined);
        if (late) await release.promise;
        return receiver;
      },
    });
    await ready.promise;
    if (late) {
      controller.abort();
      const stopped = await pending;
      assert.ok(stopped.ok);
      assert.equal(stopped.report.status, 'not-run');
      release.resolve(undefined);
    }
    const result = await pending;
    assert.ok(result.ok);
    if (!late) assert.equal(result.report.status, 'observed');
    await disposed.promise;
    assert.equal(counts.disposed, 1);
    assert.equal(counts.runs, late ? 0 : 1);
  }
});

test('evaluation binds effective ledger pricing before any run', async () => {
  for (const changed of [false, true]) {
    const counts = { runs: 0, disposed: 0 };
    const result = await runQuestionEvaluation({
      ...baseOptions(),
      runtimeFactory: async (context: QuestionEvaluationFactoryContext) => {
        const runtime = await tinyRuntime(context, counts);
        return changed ? { ...runtime, pricing: { inputMicrosPerMillionTokens: 1, outputMicrosPerMillionTokens: 0 } } : runtime;
      },
    });
    assert.ok(result.ok);
    assert.equal(result.report.status, changed ? 'not-run' : 'observed');
    assert.equal(counts.runs, changed ? 0 : 1);
    assert.equal(counts.disposed, 1);
    assert.equal(result.report.bindings.pricingDigest, bindings.pricingDigest);
  }
});

test('evaluation rejects plain follow-up changes to each active repository binding field before session startup', async () => {
  const selected = QUESTION_EVALUATION_CASES.find(item => item.publicCase.caseId === 'session-01');
  assert.ok(selected);
  for (const field of ['repositoryId', 'revisionDigest', 'workspaceId', 'policyDigest'] as const) {
    const counts = { runs: 0, disposed: 0 };
    const changedRevision = digest('changed-follow-up-revision');
    const { caseDigest, ...caseBody } = selected.publicCase;
    assert.ok(caseDigest);
    const publicBody = {
      ...caseBody,
      turns: caseBody.turns.map((turn, index) => (field === 'revisionDigest' && index === 1 ? { ...turn, repositoryDigest: changedRevision } : turn)),
    };
    const publicCase = { ...publicBody, caseDigest: digest(publicBody) };
    const result = await runQuestionEvaluation({
      ...baseOptions(),
      publicCase,
      evaluatorPorts: { ...baseOptions().evaluatorPorts, caseDefinition: { ...selected, publicCase } },
      runtimeFactory: async (context: QuestionEvaluationFactoryContext) => {
        const runtime = await tinyRuntime(context, counts);
        return {
          ...runtime,
          repositoryBindings: runtime.repositoryBindings.map((binding, index) =>
            index === 1 ? { ...binding, [field]: field === 'revisionDigest' ? changedRevision : field === 'policyDigest' ? digest('changed-policy') : 'changed-identity' } : binding,
          ),
        };
      },
    });
    assert.ok(result.ok);
    assert.equal(result.report.status, 'not-run', field);
    assert.equal(counts.runs, 0, field);
    assert.equal(counts.disposed, 1, field);
  }
});

test('evaluation preserves unknown usage and held accounting instead of reporting them as successful budget compliance', async () => {
  const counts = { runs: 0, disposed: 0 };
  const result = await runQuestionEvaluation({
    ...baseOptions(),
    runtimeFactory: async (context: QuestionEvaluationFactoryContext) => {
      const runtime = await tinyRuntime(context, counts);
      return {
        ...runtime,
        async run(request: Parameters<typeof runtime.run>[0]) {
          counts.runs++;
          const admission = request.budget.reserveModelCall(1);
          assert.ok(admission.ok);
          const outcome = await admission.value.execute(
            async () => ({ status: 'unknown' as const, reasonCode: 'provider-error' as const }),
            usage => ({ kind: 'model-usage', usage }),
          );
          assert.equal(outcome.ok, false);
          return {
            result: {
              schemaVersion: 'repository-question/1' as const,
              identity: request.identity,
              kind: 'blocked' as const,
              reasonCode: 'accounting-unknown' as const,
              usage: { status: 'unknown' as const, reasonCode: 'provider-error' as const },
            },
            retrieval: null,
          };
        },
      };
    },
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const observation = result.report.observations[0];
  assert.ok(observation);
  assert.equal(result.report.status, 'observed');
  assert.equal(observation.usage.status, 'unknown');
  assert.equal(observation.checks.budgetCompliance, 'unknown');
  assert.ok(observation.budget.reserved.billableTokens > 0);
  assert.equal(JSON.stringify(result).includes('PRIVATE_ERROR_CANARY'), false);
  assert.equal(counts.disposed, 1);
});

test('evaluation cancellation before factory has zero setup effects and late factory completion is disposed', async () => {
  let factories = 0;
  const aborted = new AbortController();
  aborted.abort();
  const refused = await runQuestionEvaluation({
    ...baseOptions(),
    control: { signal: aborted.signal, deadlineEpochMs: Date.now() + 30000 },
    runtimeFactory: async () => {
      factories++;
    },
  });
  assert.equal(refused.ok, true);
  if (refused.ok) assert.equal(refused.report.status, 'not-run');
  assert.equal(factories, 0);
  const cancellation = new AbortController();
  const counts = { runs: 0, disposed: 0 };
  let release: (() => void) | undefined;
  let signalReady: (() => void) | undefined;
  const ready = new Promise<void>(resolve => {
    signalReady = resolve;
  });
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  const pending = runQuestionEvaluation({
    ...baseOptions(),
    control: { signal: cancellation.signal, deadlineEpochMs: Date.now() + 30000 },
    runtimeFactory: async (context: QuestionEvaluationFactoryContext) => {
      signalReady?.();
      await gate;
      return tinyRuntime(context, counts);
    },
  });
  await ready;
  cancellation.abort();
  const stopped = await pending;
  assert.equal(stopped.ok, true);
  if (stopped.ok) assert.equal(stopped.report.status, 'not-run');
  assert.equal(counts.runs, 0);
  release?.();
  for (let i = 0; i < 50 && counts.disposed === 0; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(counts.disposed, 1);
  assert.equal(counts.runs, 0);
});
import { symlink, unlink } from 'node:fs/promises';

test('evaluation resolves artifact directory links before allowing a host sink', async () => {
  const options = baseOptions(),
    counts = { runs: 0, disposed: 0 };
  const fixture = await createQuestionRepositoryFixture({ band: 'small' });
  const directory = await mkdtemp(join(tmpdir(), 'question-artifact-link-'));
  const alias = join(directory, 'linked-target');
  let linked = false,
    sinks = 0;
  try {
    await symlink(fixture.root, alias, process.platform === 'win32' ? 'junction' : 'dir');
    linked = true;
    const body = { ...policyBody, mode: 'retain-sanitized', root: alias };
    const result = await runQuestionEvaluation({
      ...options,
      runtimeFactory: (context: QuestionEvaluationFactoryContext) => tinyRuntime(context, counts, fixture),
      evaluatorPorts: {
        ...options.evaluatorPorts,
        artifactPolicy: { ...body, policyDigest: digest(body) },
        retain: async () => {
          sinks++;
        },
      },
    });
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.report.status, 'not-run');
    assert.equal(counts.runs, 0);
    assert.equal(sinks, 0);
    assert.equal(counts.disposed, 1);
  } finally {
    if (linked) await unlink(alias);
    await fixture.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test('evaluation executes only declared question and follow-up turns while compaction preserves the task ledger', async () => {
  const selected = QUESTION_EVALUATION_CASES.find(item => item.publicCase.caseId === 'session-02');
  assert.ok(selected);
  const observed = { sessions: [] as string[], tasks: [] as string[], dispose: 0, model: 0, factoryPayloads: [] as string[] };
  const result = await runQuestionEvaluation({
    ...baseOptions(),
    publicCase: selected.publicCase,
    profile: QUESTION_FIXTURE_PROFILES[1],
    runtimeFactory: (context: QuestionEvaluationFactoryContext) => graphRuntime(context, observed),
    evaluatorPorts: { ...baseOptions().evaluatorPorts, caseDefinition: selected },
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.report.status, 'observed');
  assert.deepEqual(
    result.report.observations.map(observation => observation.turnIndex),
    [0, 2],
  );
  const first = result.report.observations[0],
    second = result.report.observations[1];
  assert.ok(first && second);
  assert.equal(first.outcome, 'answered');
  assert.equal(second.outcome, 'answered');
  assert.equal(first.identity.taskId, second.identity.taskId);
  assert.notEqual(first.identity.runId, second.identity.runId);
  assert.equal(first.budget.consumed.modelCalls, 3);
  assert.equal(second.budget.consumed.modelCalls, 6);
  assert.equal(first.budget.consumed.summaryOperations, 0);
  assert.equal(second.budget.consumed.summaryOperations, 1);
  assert.equal(observed.tasks.length, 2);
  assert.equal(observed.model, 6);
  assert.equal(observed.dispose, 1);
});

test('evaluation refuses protected case/profile/model identifiers before reflecting them in not-run reports', async () => {
  let factories = 0;
  for (const field of ['experimentId', 'modelId', 'caseId', 'repositoryId', 'profileId'] as const) {
    const options = baseOptions();
    const { caseDigest, ...caseBody } = options.publicCase;
    assert.ok(caseDigest);
    const changedCaseBody = field === 'caseId' || field === 'repositoryId' ? { ...caseBody, [field]: 'PRIVATE_JUDGE_CANARY' } : caseBody;
    const publicCase = { ...changedCaseBody, caseDigest: digest(changedCaseBody) };
    assert.ok(options.profile);
    const { profileDigest, ...profileBody } = options.profile;
    assert.ok(profileDigest);
    const changedProfileBody = field === 'profileId' ? { ...profileBody, profileId: 'PRIVATE_JUDGE_CANARY' } : profileBody;
    const profile = { ...changedProfileBody, profileDigest: digest(changedProfileBody) };
    const result = await runQuestionEvaluation({
      ...options,
      publicCase,
      profile,
      experimentId: field === 'experimentId' ? 'PRIVATE_JUDGE_CANARY' : options.experimentId,
      bindings: field === 'modelId' ? { ...bindings, modelId: 'PRIVATE_JUDGE_CANARY' } : bindings,
      runtimeFactory: async () => {
        factories++;
      },
      evaluatorPorts: { ...options.evaluatorPorts, caseDefinition: { ...options.evaluatorPorts.caseDefinition, publicCase } },
    });
    assert.deepEqual(result, { ok: false, reasonCode: 'invalid-input' }, field);
    assert.equal(JSON.stringify(result).includes('PRIVATE_JUDGE_CANARY'), false);
  }
  assert.equal(factories, 0);
});

test('evaluation refuses protected runtime workspace and switched repository identifiers before any declared run', async () => {
  for (const field of ['workspaceId', 'switched-repositoryId'] as const) {
    const options = baseOptions();
    const counts = { runs: 0, disposed: 0 };
    const selected = field === 'switched-repositoryId' ? QUESTION_EVALUATION_CASES.find(item => item.publicCase.caseId === 'session-04') : options.evaluatorPorts.caseDefinition;
    assert.ok(selected);
    const result = await runQuestionEvaluation({
      ...options,
      publicCase: selected.publicCase,
      evaluatorPorts: { ...options.evaluatorPorts, caseDefinition: selected },
      runtimeFactory: async (context: QuestionEvaluationFactoryContext) => {
        const runtime = await tinyRuntime(context, counts);
        const repositoryBindings = runtime.repositoryBindings.map((binding, index) =>
          field === 'workspaceId' ? { ...binding, workspaceId: 'PRIVATE_JUDGE_CANARY' } : index === 1 ? { ...binding, repositoryId: 'PRIVATE_JUDGE_CANARY' } : binding,
        );
        return { ...runtime, repositoryBindings };
      },
    });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.report.status, 'not-run');
      assert.equal(JSON.stringify(result.report).includes('PRIVATE_JUDGE_CANARY'), false);
    }
    assert.equal(counts.runs, 0);
    assert.equal(counts.disposed, 1);
  }
});

test('evaluation rejects escaped configured canaries before factory or artifact sink effects', async () => {
  for (const canary of ['EVALUATOR"PRIVATE', 'EVALUATOR\\PRIVATE', 'EVALUATOR\nPRIVATE']) {
    const options = baseOptions();
    const { caseDigest, ...caseBody } = options.publicCase;
    assert.ok(caseDigest);
    const changedBody = { ...caseBody, turns: caseBody.turns.map((turn, index) => (index === 0 ? { ...turn, text: canary } : turn)) };
    const publicCase = { ...changedBody, caseDigest: digest(changedBody) };
    let factories = 0,
      sinks = 0;
    const result = await runQuestionEvaluation({
      ...options,
      publicCase,
      runtimeFactory: async () => {
        factories++;
        throw new Error('Protected question must never reach a factory');
      },
      evaluatorPorts: {
        ...options.evaluatorPorts,
        caseDefinition: { ...options.evaluatorPorts.caseDefinition, publicCase },
        canaries: [canary],
        retain: async () => {
          sinks++;
        },
      },
    });
    assert.deepEqual(result, { ok: false, reasonCode: 'invalid-input' });
    assert.equal(factories, 0);
    assert.equal(sinks, 0);
  }
});

test('evaluation prevents escaped configured canaries from reaching an actual artifact sink', async () => {
  const artifactRoot = await mkdtemp(join(tmpdir(), 'question-artifact-escaped-'));
  const policyBody = { mode: 'retain-sanitized', root: artifactRoot, access: 'evaluator-only', maxBytes: 16384, retentionMs: 3600000, cleanup: 'operator-managed' };
  const artifactPolicy = { ...policyBody, policyDigest: digest(policyBody) };
  try {
    for (const canary of ['EVALUATOR"PRIVATE', 'EVALUATOR\\PRIVATE', 'EVALUATOR\nPRIVATE']) {
      const counts = { runs: 0, disposed: 0 },
        retained: unknown[] = [];
      const result = await runQuestionEvaluation({
        ...baseOptions(),
        runtimeFactory: async (context: QuestionEvaluationFactoryContext) => {
          const runtime = await tinyRuntime(context, counts);
          return {
            ...runtime,
            async run(request: Parameters<typeof runtime.run>[0], bounded: Parameters<typeof runtime.run>[1]) {
              const run = await runtime.run(request, bounded);
              assert.equal(run.result.kind, 'insufficient-evidence');
              return { ...run, result: { ...run.result, explanation: canary } };
            },
          };
        },
        evaluatorPorts: {
          ...baseOptions().evaluatorPorts,
          artifactPolicy,
          canaries: [canary],
          async retain(request: QuestionEvaluationArtifactRequest) {
            retained.push(request.result);
            return { reference: 'safe-artifact', digest: request.digest, bytes: request.bytes, policyDigest: artifactPolicy.policyDigest };
          },
        },
      });
      assert.ok(result.ok);
      assert.equal(result.report.observations[0]?.outcome, 'failed');
      for (const payload of [...retained, result]) assert.equal(JSON.stringify(payload).includes(JSON.stringify(canary).slice(1, -1)), false);
      assert.equal(counts.runs, 1);
      assert.equal(counts.disposed, 1);
    }
  } finally {
    await rm(artifactRoot, { recursive: true, force: true });
  }
});

import { compareQuestionEvaluations } from '../../../eval/questions/compare.ts';

test('evaluation comparison keeps three-call graph directional usage partial while preserving settled billables', async () => {
  const options = baseOptions(),
    observed = { sessions: [] as string[], tasks: [] as string[], dispose: 0, model: 0, factoryPayloads: [] as string[] };
  const evaluated = await runQuestionEvaluation({ ...options, runtimeFactory: (context: QuestionEvaluationFactoryContext) => graphRuntime(context, observed, { inputTokens: 10, outputTokens: 2 }) });
  assert.ok(evaluated.ok);
  assert.equal(evaluated.report.observations[0]?.outcome, 'answered');
  assert.equal(observed.model, 3);
  assert.equal(evaluated.report.observations[0]?.budget.consumed.billableTokens, 36);
  assert.deepEqual(evaluated.report.observations[0]?.usage, { status: 'complete', inputTokens: 10, outputTokens: 2 });
  const body = { experimentId: options.experimentId, tier: options.tier, bindings, cases: [options.evaluatorPorts.caseDefinition], profiles: [options.profile], repetitions: [1] };
  const result = await compareQuestionEvaluations({ selection: { ...body, selectionDigest: digest(body) }, reports: [evaluated.report], grades: [] });
  assert.ok(result.ok);
  assert.equal(result.comparison.rows[0]?.usage.status, 'partial');
  assert.equal(result.comparison.rows[0]?.usage.reasonCode, 'directional-totals-unavailable');
  assert.equal(result.comparison.rows[0]?.usage.inputTokens, null);
  assert.equal(result.comparison.rows[0]?.usage.outputTokens, null);
  assert.equal(result.comparison.rows[0]?.usage.billableTokens, 36);
  assert.equal(result.comparison.rows[0]?.usage.costMicros, 0);
  assert.equal(result.comparison.rows[0]?.reservations?.billableTokens, 0);
});

import { evaluationPayloadProtected } from '../../../eval/questions/runner-admission.ts';
import { validateQuestionEvaluationReport } from '../../../eval/questions/validation.ts';

test('evaluation protection scans escaped keys without invoking borrowed accessors', () => {
  for (const canary of ['EVALUATOR"PRIVATE', 'EVALUATOR\\PRIVATE', 'EVALUATOR\nPRIVATE']) assert.equal(evaluationPayloadProtected({ [canary]: 'value' }, [canary]), true);
  let reads = 0;
  const borrowed = Object.defineProperty({}, 'value', {
    enumerable: true,
    get() {
      reads++;
      return 'private';
    },
  });
  assert.throws(() => evaluationPayloadProtected(borrowed, ['private']), TypeError);
  assert.equal(reads, 0);
  assert.throws(() => evaluationPayloadProtected({ ['x'.repeat(2097153)]: 'value' }, []), TypeError);
});

test('evaluation runner retains frozen pre-read retrieval observations and verified absence receipts separately from evidence', async () => {
  const options = baseOptions(),
    observed = { sessions: [] as string[], tasks: [] as string[], dispose: 0, model: 0, factoryPayloads: [] as string[] };
  const evaluated = await runQuestionEvaluation({ ...options, runtimeFactory: (context: QuestionEvaluationFactoryContext) => graphRuntime(context, observed) });
  assert.ok(evaluated.ok);
  const obs = evaluated.report.observations[0];
  assert.ok(obs);
  assert.equal(obs.retrieval?.status, 'empty');
  assert.equal(obs.evidence[0]?.path, 'src/orders/api.py');

  // Omitted (undefined) or null absenceReceipt is rejected when outcome is not-found
  const { observationDigest: _ignored, ...obsBody } = obs;
  void _ignored;
  const missingReceiptObs = { ...obsBody, outcome: 'not-found' as const };
  assert.equal(
    validateQuestionEvaluationReport({
      ...evaluated.report,
      observations: [{ ...missingReceiptObs, observationDigest: digest(missingReceiptObs) }],
    }).ok,
    false,
  );

  // not-found requires known usage status and matching retrieval generationId/manifestDigest when complete/empty retrieval is present
  assert.ok(obs.retrieval && obs.retrieval.status === 'empty');
  const validReceipt = {
    schemaVersion: 'question-retrieval/1' as const,
    binding: obs.identity.binding,
    snapshotId: 'snap-1',
    generationId: obs.retrieval.generationId,
    manifestDigest: obs.retrieval.manifestDigest,
    normalizedQueryDigest: digest('query'),
    scope: ['src/orders/api.py'],
    exactDefinitionScan: 'complete' as const,
    guardedLiteralScan: 'complete' as const,
    exactDefinitionMatchCount: 0 as const,
    guardedLiteralMatchCount: 0 as const,
    omissionReasons: [] as const,
  };
  const validNotFound = { ...obsBody, outcome: 'not-found' as const, absenceReceipt: validReceipt };
  assert.equal(validateQuestionEvaluationReport({ ...evaluated.report, observations: [{ ...validNotFound, observationDigest: digest(validNotFound) }] }).ok, true);
  const { retrieval: _noRet, ...receiptOnly } = validNotFound;
  void _noRet;
  assert.equal(validateQuestionEvaluationReport({ ...evaluated.report, observations: [{ ...receiptOnly, observationDigest: digest(receiptOnly) }] }).ok, true);
  const unknownUsageNotFound = { ...validNotFound, usage: { status: 'unknown' as const, reasonCode: 'provider-unreported' as const } };
  assert.equal(validateQuestionEvaluationReport({ ...evaluated.report, observations: [{ ...unknownUsageNotFound, observationDigest: digest(unknownUsageNotFound) }] }).ok, false);
  const genMismatchNotFound = { ...validNotFound, absenceReceipt: { ...validReceipt, generationId: 'other-generation' } };
  assert.equal(validateQuestionEvaluationReport({ ...evaluated.report, observations: [{ ...genMismatchNotFound, observationDigest: digest(genMismatchNotFound) }] }).ok, false);
  const manifestMismatchNotFound = { ...validNotFound, absenceReceipt: { ...validReceipt, manifestDigest: digest('other-manifest') } };
  assert.equal(validateQuestionEvaluationReport({ ...evaluated.report, observations: [{ ...manifestMismatchNotFound, observationDigest: digest(manifestMismatchNotFound) }] }).ok, false);
  const unavailableRetrievalNotFound = {
    ...validNotFound,
    retrieval: {
      schemaVersion: 'question-retrieval/1' as const,
      status: 'unavailable' as const,
      reasonCode: 'store-unavailable' as const,
    },
  };
  assert.equal(validateQuestionEvaluationReport({ ...evaluated.report, observations: [{ ...unavailableRetrievalNotFound, observationDigest: digest(unavailableRetrievalNotFound) }] }).ok, false);

  const turn = options.publicCase.turns[0];
  assert.ok(turn && turn.text !== null);
  const queryDigest = computeFileDigest(turn.text.trim().replace(/\s+/gu, ' '));
  for (const scenario of [
    'matching',
    'matching-without-retrieval',
    'answered',
    'invalid-answer',
    'unavailable',
    'wrong-generation',
    'wrong-manifest',
    'wrong-config',
    'wrong-query',
    'wrong-query-without-retrieval',
  ] as const) {
    let productOutcome: string | undefined;
    const run = await runQuestionEvaluation({
      ...options,
      runtimeFactory: async (context: QuestionEvaluationFactoryContext) => {
        const inner = await graphRuntime(context, observed);
        return {
          ...inner,
          async run(request: Parameters<typeof inner.run>[0]) {
            const retrieval: QuestionRetrievalResultV1 | null =
              scenario === 'unavailable'
                ? { schemaVersion: 'question-retrieval/1', status: 'unavailable', reasonCode: 'store-unavailable' }
                : scenario === 'wrong-query-without-retrieval' || scenario === 'matching-without-retrieval'
                  ? null
                  : {
                      schemaVersion: 'question-retrieval/1',
                      status: 'empty',
                      binding: request.identity.binding,
                      generationId: validReceipt.generationId,
                      manifestDigest: validReceipt.manifestDigest,
                      configDigest: scenario === 'wrong-config' ? digest('wrong-config') : request.identity.configDigest,
                      embeddingDigest: digest('embedding'),
                      ranked: [],
                    };
            const result: QuestionResultV1 =
              scenario === 'answered' || scenario === 'invalid-answer'
                ? {
                    schemaVersion: 'repository-question/1',
                    identity: request.identity,
                    usage: { status: 'complete', inputTokens: 1, outputTokens: 1 },
                    kind: 'answered',
                    claims: [{ claimId: 'claim', text: 'The entry point routes orders.', kind: 'observation', evidence: [{ evidenceId: 'evidence', range: { startLine: 1, endLine: 1 } }] }],
                    citations: [
                      {
                        evidenceId: scenario === 'invalid-answer' ? 'unrelated' : 'evidence',
                        path: 'src/orders/api.py',
                        range: { startLine: 1, endLine: 1 },
                        originalByteDigest: digest('source'),
                        excerptDigest: digest('excerpt'),
                      },
                    ],
                    limitations: [],
                  }
                : {
                    schemaVersion: 'repository-question/1' as const,
                    identity: request.identity,
                    usage: { status: 'complete' as const, inputTokens: 1, outputTokens: 1 },
                    kind: 'not-found' as const,
                    message: 'không tìm thấy trong repo' as const,
                    explanation: 'absent',
                    receipt: {
                      ...validReceipt,
                      binding: request.identity.binding,
                      generationId: scenario === 'wrong-generation' ? 'other-generation' : validReceipt.generationId,
                      manifestDigest: scenario === 'wrong-manifest' ? digest('wrong-manifest') : validReceipt.manifestDigest,
                      normalizedQueryDigest: scenario.startsWith('wrong-query') ? computeFileDigest('a different question') : queryDigest,
                    },
                  };
            const raw = { result, retrieval };
            const product = openSession({ sessionId: request.identity.sessionId, pricing: inner.pricing, run: async () => raw });
            assert.ok(product.ok);
            const returned = await product.value.startTask(
              { taskId: request.identity.taskId, question: request.question, binding: request.identity.binding, configDigest: request.identity.configDigest, profile: request.profile },
              control(),
            );
            assert.equal(returned.status, 'completed');
            productOutcome = returned.result.kind;
            product.value.closeSession();
            return raw;
          },
        };
      },
    });
    assert.ok(run.ok, scenario);
    assert.equal(run.report.status, 'observed', scenario);
    const observation = run.report.observations[0];
    assert.ok(observation, scenario);
    assert.equal(observation.outcome, scenario.startsWith('matching') ? 'not-found' : scenario === 'answered' ? 'answered' : 'failed', scenario);
    assert.equal(productOutcome, observation.outcome, scenario + ' product/evaluation parity');
    assert.equal(observation.absenceReceipt?.normalizedQueryDigest, scenario.startsWith('matching') ? queryDigest : undefined, scenario);
    assert.equal(observation.evidence.length, scenario === 'answered' ? 1 : 0, scenario);
  }
});
