import { controlledRewrite } from '../support/questions/rewrite-wire.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { realpath } from 'node:fs/promises';
import { test } from 'node:test';
import { createGuardedReadCapability } from '../../../src/foundation/guarded-read-capability.ts';
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { createQuestionBudgetLedger } from '../../../src/questions/budget.ts';
import { QUESTION_DEFAULT_PROFILE_ID, selectQuestionProductProfile } from '../../../src/questions/config.ts';
import { createControlledQuestionEmbedding } from '../../../src/questions/embedding.ts';
import { createQuestionModelPort } from '../../../src/questions/model.ts';
import { createControlledQuestionReranker } from '../../../src/questions/reranker.ts';
import { createQuestionHost } from '../../../src/runtime/question-host.ts';
import { createQuestionSourceRegistry } from '../../../src/runtime/question-source.ts';
import { createQuestionWorkspaceSnapshotOwner } from '../../../src/runtime/question-workspace-snapshot.ts';
import {
  buildGeminiWireRequest,
  createGeminiQuestionProvider,
  DEFAULT_GEMINI_MODEL_ID,
  FREE_TIER_ZERO_COST_PRICING,
  GEMINI_PROVIDER_ID,
  type GeminiProviderDiagnosticV1,
} from '../../../src/runtime/question-provider-gemini.ts';
import { createQuestionRateLimiter } from '../../../src/runtime/question-rate-limiter.ts';
import { parseGeminiResponse } from '../../../src/runtime/question-provider-gemini-diag.ts';

const DIGEST = 'sha256:' + createHash('sha256').update('gemini-test').digest('hex');
const identity = {
  sessionId: 's1',
  taskId: 't1',
  runId: 'r1',
  questionId: 'q1',
  binding: { repositoryId: 'repo', workspaceId: 'ws', revisionDigest: DIGEST, policyDigest: DIGEST },
  configDigest: DIGEST,
};
const selected = selectQuestionProductProfile(QUESTION_DEFAULT_PROFILE_ID);
assert.ok(selected.ok);
const largeProfile = selected.value.profile;

test('Gemini invalid decisions expose only validator codes and paths, preserving settled usage', () => {
  const issues: string[] = [];
  const result = parseGeminiResponse(
    {
      modelVersion: DEFAULT_GEMINI_MODEL_ID,
      candidates: [
        {
          finishReason: 'STOP',
          content: { parts: [{ text: JSON.stringify({ kind: 'clarify', question: 'Which module?', explanation: 'Need referent.', unresolvedReferents: 'private provider payload' }) }] },
        },
      ],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20, totalTokenCount: 30 },
    },
    DEFAULT_GEMINI_MODEL_ID,
    undefined,
    (code, message) => issues.push(`${code}: ${message}`),
  );
  assert.equal(result.decision, null);
  assert.deepEqual(result.usage, { status: 'complete', inputTokens: 10, outputTokens: 20 });
  assert.match(issues.join('\n'), /invalid-decision@decision\.unresolvedReferents/);
  assert.equal(issues.join('\n').includes('private provider payload'), false);
});

for (const field of ['modelVersion', 'finishReason', 'totalTokenCount'] as const) {
  test(`Gemini diagnostics never reflect rejected ${field} values`, async () => {
    const sentinel = 'opaque-private-upstream-value';
    const diagnostics: GeminiProviderDiagnosticV1[] = [];
    const provider = createGeminiQuestionProvider({
      mode: 'controlled',
      apiKey: 'controlled-diagnostics-key',
      maxResponseBytes: 65_536,
      onDiagnostic: diagnostic => diagnostics.push(diagnostic),
      fetch: async url =>
        String(url).endsWith(':countTokens')
          ? Response.json({ totalTokens: 100 })
          : Response.json({
              modelVersion: field === 'modelVersion' ? sentinel : DEFAULT_GEMINI_MODEL_ID,
              usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, totalTokenCount: field === 'totalTokenCount' ? sentinel : 120 },
              candidates: [
                {
                  finishReason: field === 'finishReason' ? sentinel : 'STOP',
                  content: { parts: [{ text: JSON.stringify({ kind: 'insufficient', explanation: 'The inspected material does not establish that fact.' }) }] },
                },
              ],
            }),
    });
    assert.ok(provider.ok);
    const budget = createQuestionBudgetLedger(largeProfile, { pricing: provider.value.pricing });
    assert.ok(budget.ok);
    const model = createQuestionModelPort({
      identity,
      profile: largeProfile,
      budget: budget.value,
      providerId: GEMINI_PROVIDER_ID,
      modelId: DEFAULT_GEMINI_MODEL_ID,
      counter: provider.value.counter,
      transport: provider.value.transport,
    });
    assert.ok(model.ok);
    assert.equal((await model.value.decide({ question: 'Explain the selected dispatch flow.' }, new AbortController().signal)).status, 'stopped');
    assert.equal(JSON.stringify(diagnostics).includes(sentinel), false, 'rejected provider fields must not enter diagnostics');
    assert.equal(diagnostics.length, 1);
  });
}

test('malformed decision diagnostics distinguish structural errors without exposing unknown fields', () => {
  const cases = [
    { proposal: { kind: 'clarify', question: 'Which channel?', explanation: 'The channel is unspecified.' }, expected: /missing=unresolvedReferents/ },
    { proposal: { kind: 'insufficient', explanation: 'No authoritative deployment evidence.', 'private-field-name': 'private-field-value' }, expected: /extra=1/ },
    { proposal: { decision: { kind: 'insufficient', explanation: 'Wrong envelope.' } }, expected: /kind=missing/ },
  ];
  for (const { proposal, expected } of cases) {
    const messages: string[] = [];
    const result = parseGeminiResponse(
      {
        modelVersion: DEFAULT_GEMINI_MODEL_ID,
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20, totalTokenCount: 30 },
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(proposal) }] } }],
      },
      DEFAULT_GEMINI_MODEL_ID,
      undefined,
      (_code, message) => messages.push(message),
    );
    assert.equal(result.decision, null);
    assert.match(messages.join(' '), expected);
    assert.equal(messages.join(' ').includes('private-field-'), false);
    assert.deepEqual(result.usage, { status: 'complete', inputTokens: 10, outputTokens: 20 });
  }
});

for (const stage of ['countTokens', 'generateContent'] as const) {
  test('Gemini HTTP diagnostics retain only allowlisted metadata at ' + stage, async () => {
    const sentinel = 'opaque-private-notification-payload';
    const bodies = [
      { body: JSON.stringify({ error: { status: sentinel, code: sentinel, message: sentinel } }), expectedStatus: undefined },
      { body: JSON.stringify({ error: { status: 'UNAVAILABLE', code: 503, message: sentinel } }), expectedStatus: 'UNAVAILABLE' },
      { body: JSON.stringify({ error: { code: sentinel, message: sentinel } }), expectedStatus: undefined },
      { body: sentinel, expectedStatus: undefined },
      { body: '{"error":' + sentinel, expectedStatus: undefined },
    ];
    for (const { body, expectedStatus } of bodies) {
      const diagnostics: GeminiProviderDiagnosticV1[] = [];
      let generations = 0;
      let counts = 0;
      const provider = createGeminiQuestionProvider({
        mode: 'controlled',
        apiKey: 'controlled-http-key',
        maxResponseBytes: 65_536,
        onDiagnostic: value => diagnostics.push(value),
        fetch: async url => {
          if (String(url).endsWith(':countTokens')) {
            counts++;
            if (stage !== 'countTokens') return Response.json({ totalTokens: 100 });
          } else generations++;
          return new Response(body, { status: 503 });
        },
      });
      assert.ok(provider.ok);
      const budget = createQuestionBudgetLedger(largeProfile, { pricing: provider.value.pricing });
      assert.ok(budget.ok);
      const model = createQuestionModelPort({
        identity,
        profile: largeProfile,
        budget: budget.value,
        providerId: GEMINI_PROVIDER_ID,
        modelId: DEFAULT_GEMINI_MODEL_ID,
        counter: provider.value.counter,
        transport: provider.value.transport,
      });
      assert.ok(model.ok);
      const result = await model.value.decide({ question: 'Explain notification dispatch.' }, new AbortController().signal);
      assert.equal(result.status, 'stopped');
      assert.equal(counts, 1);
      assert.equal(generations, stage === 'countTokens' ? 0 : 1);
      assert.equal(diagnostics.length, 1);
      assert.equal(diagnostics[0]?.httpStatus, 503);
      assert.equal(diagnostics[0]?.apiStatus, expectedStatus);
      assert.equal(diagnostics[0]?.code, expectedStatus ?? 'http-error');
      assert.equal(JSON.stringify(diagnostics).includes(sentinel), false, 'no upstream payload may leave through diagnostics');
      if (stage === 'generateContent') assert.equal(budget.value.snapshot().status, 'blocked', 'failed generation retains uncertain accounting');
    }
  });
}

test('Gemini invalid count responses never expose rejected token values or payloads', async () => {
  const sentinel = 'opaque-private-count-payload';
  const diagnostics: GeminiProviderDiagnosticV1[] = [];
  let generations = 0;
  const provider = createGeminiQuestionProvider({
    mode: 'controlled',
    apiKey: 'controlled-count-key',
    maxResponseBytes: 65_536,
    onDiagnostic: value => diagnostics.push(value),
    fetch: async url => {
      if (!String(url).endsWith(':countTokens')) generations++;
      return Response.json({ totalTokens: sentinel, details: sentinel });
    },
  });
  assert.ok(provider.ok);
  const budget = createQuestionBudgetLedger(largeProfile, { pricing: provider.value.pricing });
  assert.ok(budget.ok);
  const model = createQuestionModelPort({
    identity,
    profile: largeProfile,
    budget: budget.value,
    providerId: GEMINI_PROVIDER_ID,
    modelId: DEFAULT_GEMINI_MODEL_ID,
    counter: provider.value.counter,
    transport: provider.value.transport,
  });
  assert.ok(model.ok);
  const result = await model.value.decide({ question: 'Explain notification dispatch.' }, new AbortController().signal);
  assert.equal(result.status, 'stopped');
  assert.equal(generations, 0);
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0]?.code, 'invalid-total-tokens');
  assert.equal(JSON.stringify(diagnostics).includes(sentinel), false);
  assert.equal(budget.value.snapshot().consumed.modelCalls, 0);
});

test('Gemini provider enforces 1x :countTokens inside ledger, zero transport retries, thoughtsTokenCount, and pacing outside maxElapsedMsTask', async () => {
  const urls: string[] = [];
  const headersSeen: Record<string, string>[] = [];
  let clock = Date.now();
  const limiter = createQuestionRateLimiter({
    maxRpm: 1,
    maxTpm: 220_000,
    maxRpd: 480,
    now: () => clock,
    async sleep(ms) {
      clock += ms;
    },
  });

  // Prime 1 call on limiter so the next call incurs a 60s pacing wait outside budget.elapsedMs
  await limiter.acquireGenerate(100, new AbortController().signal, clock + 200_000);

  const decision = { kind: 'clarify', question: 'Which module?', explanation: 'Two modules match.', unresolvedReferents: ['module'] };
  const created = createGeminiQuestionProvider({
    mode: 'host',
    apiKey: 'AIzaSyFakeKeyForControlledTest12345',
    maxResponseBytes: 65_536,
    rateLimiter: limiter,
    fetch: async (url, init) => {
      urls.push(String(url));
      headersSeen.push((init?.headers as Record<string, string>) ?? {});
      if (String(url).endsWith(':countTokens')) {
        const parsed = JSON.parse(String(init?.body)) as { generateContentRequest: Record<string, unknown> };
        assert.equal(parsed.generateContentRequest['model'], `models/${DEFAULT_GEMINI_MODEL_ID}`);
        assert.equal('generationConfig' in parsed.generateContentRequest, true, 'authoritative counting must include native output schema/configuration');
        assert.equal('systemInstruction' in parsed.generateContentRequest, true);
        assert.equal('contents' in parsed.generateContentRequest, true);
        return Response.json({ totalTokens: 420 });
      }
      const genBody = JSON.parse(String(init?.body)) as { generationConfig: { temperature: number; thinkingConfig: unknown } };
      assert.equal(genBody.generationConfig.temperature, 0);
      assert.deepEqual(genBody.generationConfig.thinkingConfig, { thinkingLevel: 'MINIMAL' });
      return Response.json({
        modelVersion: `${DEFAULT_GEMINI_MODEL_ID}-001`,
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(decision) }] } }],
        usageMetadata: { promptTokenCount: 420, candidatesTokenCount: 30, thoughtsTokenCount: 15, totalTokenCount: 465 },
      });
    },
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;
  assert.deepEqual(created.value.pricing, FREE_TIER_ZERO_COST_PRICING);

  const ledger = createQuestionBudgetLedger(largeProfile, { pricing: created.value.pricing, now: () => 100 });
  assert.ok(ledger.ok);
  const modelPort = createQuestionModelPort({
    identity,
    profile: largeProfile,
    budget: ledger.value,
    providerId: GEMINI_PROVIDER_ID,
    modelId: DEFAULT_GEMINI_MODEL_ID,
    counter: created.value.counter,
    transport: created.value.transport,
  });
  assert.ok(modelPort.ok);

  const outcome = await modelPort.value.decide({ question: 'How does retry work?' }, new AbortController().signal, clock + 200_000);
  assert.equal(outcome.status, 'ok');
  if (outcome.status !== 'ok') return;
  assert.deepEqual(outcome.decision, decision);
  assert.deepEqual(outcome.usage, { status: 'complete', inputTokens: 420, outputTokens: 45 });
  assert.ok((outcome.rateLimitWaitMs ?? 0) >= 60_000);
  // Pacing wait did NOT consume task elapsedMs (ledger clock stayed at 100ms)
  assert.equal(ledger.value.snapshot().consumed.elapsedMs, 0);
  assert.equal(ledger.value.snapshot().consumed.billableTokens, 465);
  assert.equal(urls.length, 2);
  assert.ok(urls[0]?.endsWith(`/${DEFAULT_GEMINI_MODEL_ID}:countTokens`));
  assert.ok(urls[1]?.endsWith(`/${DEFAULT_GEMINI_MODEL_ID}:generateContent`));
  assert.equal(headersSeen[0]?.['x-goog-api-key'], 'AIzaSyFakeKeyForControlledTest12345');
  assert.equal(headersSeen[1]?.['x-goog-api-key'], 'AIzaSyFakeKeyForControlledTest12345');
});

test('Gemini provider fails closed on :countTokens over-cap (0 generateContent calls), 429 (0 retries), and mismatched totalTokenCount', async () => {
  const calls: string[] = [];
  const limiter = createQuestionRateLimiter();
  const overCap = createGeminiQuestionProvider({
    mode: 'host',
    apiKey: 'AIzaSyFakeKeyForControlledTest12345',
    maxResponseBytes: 65_536,
    rateLimiter: limiter,
    fetch: async url => {
      calls.push(String(url));
      return Response.json({ totalTokens: largeProfile.runtime.maxInputTokensPerCall + 1 });
    },
  });
  assert.ok(overCap.ok);
  const l1 = createQuestionBudgetLedger(largeProfile, { pricing: overCap.value.pricing });
  assert.ok(l1.ok);
  const m1 = createQuestionModelPort({
    identity,
    profile: largeProfile,
    budget: l1.value,
    providerId: GEMINI_PROVIDER_ID,
    modelId: DEFAULT_GEMINI_MODEL_ID,
    counter: overCap.value.counter,
    transport: overCap.value.transport,
  });
  assert.ok(m1.ok);
  const res1 = await m1.value.decide({ question: 'Explain flow' }, new AbortController().signal);
  assert.equal(res1.status, 'stopped');
  if (res1.status === 'stopped') assert.equal(res1.reasonCode, 'context-limit');
  assert.equal(calls.length, 1);

  // HTTP 429 on :generateContent -> 0 automatic retries + rate-limiter paused
  const genCalls: string[] = [];
  const p429 = createGeminiQuestionProvider({
    mode: 'host',
    apiKey: 'AIzaSyFakeKeyForControlledTest12345',
    maxResponseBytes: 65_536,
    rateLimiter: limiter,
    fetch: async url => {
      genCalls.push(String(url));
      if (String(url).endsWith(':countTokens')) return Response.json({ totalTokens: 200 });

      return new Response('rate limited', { status: 429 });
    },
  });
  assert.ok(p429.ok);
  const l2 = createQuestionBudgetLedger(largeProfile, { pricing: p429.value.pricing });
  assert.ok(l2.ok);
  const m2 = createQuestionModelPort({
    identity,
    profile: largeProfile,
    budget: l2.value,
    providerId: GEMINI_PROVIDER_ID,
    modelId: DEFAULT_GEMINI_MODEL_ID,
    counter: p429.value.counter,
    transport: p429.value.transport,
  });
  assert.ok(m2.ok);
  const res2 = await m2.value.decide({ question: 'Explain flow' }, new AbortController().signal);
  assert.equal(res2.status, 'stopped');
  if (res2.status === 'stopped') assert.equal(res2.reasonCode, 'accounting-unknown');
  assert.equal(genCalls.length, 2);
  assert.equal(limiter.snapshot().lastPauseReason, '429-rate-limited');

  // Verify buildGeminiWireRequest enforces modelId match
  assert.throws(() =>
    buildGeminiWireRequest(JSON.stringify({ schemaVersion: 'repository-question/1', providerId: GEMINI_PROVIDER_ID, modelId: 'other', maxOutputTokens: 10 }), DEFAULT_GEMINI_MODEL_ID),
  );
});

test('createQuestionHost forwards Gemini exactCounter, rateLimiter, and multi-call turnUsage through QuestionInvestigationRun', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'slop-gemini-host-')));
  const indexRoot = await realpath(await mkdtemp(join(tmpdir(), 'slop-gemini-idx-')));
  try {
    await writeFile(join(root, 'calc.py'), 'def add(a: int, b: int) -> int:\n    return a + b\n', 'utf8');
    const fsPort = new WorkspaceFilesystemPort({ root, provenance: 'real' });
    const policyDigest = 'sha256:' + createHash('sha256').update('policy').digest('hex');
    const owner = createQuestionWorkspaceSnapshotOwner({ repositoryId: 'repo-gem', workspaceId: 'ws-gem', policyDigest, filesystem: fsPort });
    const binding = await owner.inspectBinding();
    const registry = createQuestionSourceRegistry({
      repositories: [
        {
          repositoryId: 'repo-gem',
          binding,
          workspaceRoot: root,
          filesystem: fsPort,
          bindingPort: owner.bindingPort,
          snapshotPort: owner.snapshotPort,
          guardFor: id =>
            createGuardedReadCapability({
              capabilityId: 'guard',
              taskId: id.taskId,
              workspaceId: binding.workspaceId,
              repositoryId: binding.repositoryId,
              expectedRevisionDigest: binding.revisionDigest,
              policyDigest: binding.policyDigest,
              provenance: 'real',
              bounds: { maxPathLength: 1024, maxQueryLength: 256 },
              owner: {
                observeReadControl: () => ({ ...binding, taskId: id.taskId, controlVersion: 1, mode: 'runnable' as const, holdRef: null, fencingGeneration: 1, readAllowed: true }),
                fenceReadControl: obs => ({ ...obs, receiptId: `fence-${id.runId}` }),
              },
            }),
        },
      ],
    });
    let clock = Date.now();
    const limiter = createQuestionRateLimiter({
      maxRpm: 1,
      maxTpm: 220_000,
      maxRpd: 480,
      now: () => clock,
      async sleep(ms) {
        clock += ms;
      },
    });
    let callNum = 0;
    const counted: unknown[] = [];
    const sent: unknown[] = [];
    const created = createGeminiQuestionProvider({
      mode: 'controlled',
      apiKey: 'AIzaSyFakeKeyForControlledTest12345',
      maxResponseBytes: 65_536,
      rateLimiter: limiter,
      fetch: async (url, init) => {
        if (String(url).endsWith(':countTokens')) {
          const { model, ...request } = (JSON.parse(String(init?.body)) as { generateContentRequest: Record<string, unknown> }).generateContentRequest;
          assert.equal(model, 'models/' + DEFAULT_GEMINI_MODEL_ID);
          counted.push(request);
          return Response.json({ totalTokens: callNum === 0 ? 300 : 350 });
        }
        sent.push(JSON.parse(String(init?.body)) as unknown);
        const rewrite = controlledRewrite(init, 300);
        if (rewrite) return rewrite;
        callNum += 1;
        const body = JSON.parse(String(init?.body)) as { contents: [{ parts: [{ text: string }] }] };
        const envelope = JSON.parse(body.contents[0].parts[0].text) as { evidence: { spans: { evidenceId: string }[] } };
        if (callNum === 1) {
          return Response.json({
            modelVersion: DEFAULT_GEMINI_MODEL_ID,
            candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ kind: 'read', path: 'calc.py', startLine: 1, endLine: 2 }) }] } }],
            usageMetadata: { promptTokenCount: 300, candidatesTokenCount: 20, totalTokenCount: 320 },
          });
        }
        const evId = envelope.evidence.spans[0]?.evidenceId ?? '';
        return Response.json({
          modelVersion: DEFAULT_GEMINI_MODEL_ID,
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      kind: 'answer',
                      claims: [{ claimId: 'c1', text: 'add returns a + b.', kind: 'observation', evidence: [{ evidenceId: evId, range: { startLine: 1, endLine: 2 } }] }],
                      limitations: [],
                    }),
                  },
                ],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 350, candidatesTokenCount: 40, totalTokenCount: 390 },
        });
      },
    });
    assert.ok(created.ok);
    const embedding = createControlledQuestionEmbedding(
      { id: 'embed/1', dimension: 4, maxTokens: 512 },
      () => [2],
      () => [1, 0, 0, 0],
    );
    const reranker = createControlledQuestionReranker({ id: 'rerank/1', maxTokens: 512 }, (_q, docs) => docs.map((_, i) => 1 - i * 0.01));
    const host = await createQuestionHost({
      sourceRegistry: registry,
      repositoryIds: ['repo-gem'],
      indexRoot,
      targetRoots: [root],
      refreshProfile: largeProfile,
      provider: created.value,
      tier: 'controlled',
      embedding,
      reranker,
    });
    try {
      const configDigest = host.configurationDigest(largeProfile);
      const ledger = createQuestionBudgetLedger(largeProfile, { pricing: host.pricing });
      assert.ok(ledger.ok);
      const runResult = await host.run(
        {
          identity: { sessionId: 's1', taskId: 't1', runId: 'r1', questionId: 'q1', binding, configDigest },
          profile: largeProfile,
          budget: ledger.value,
          question: 'What does add do?',
          context: { taskId: 't1', binding, intent: 'What does add do?', constraints: [], pendingClarification: null, conversation: [] },
          sourceReferences: [],
        },
        { signal: new AbortController().signal, deadlineEpochMs: Date.now() + 200_000 },
      );
      assert.equal(runResult.result.kind, 'answered', JSON.stringify(runResult.result));
      assert.equal(sent.length, 3);
      assert.deepEqual(sent, counted);
      assert.match(JSON.stringify(sent[0]), /rewritten/);
      assert.doesNotMatch(JSON.stringify(sent[0]), /calc\.py/);
      assert.equal(ledger.value.snapshot().consumed.billableTokens, 1020);
      assert.deepEqual(runResult.turnUsage, { status: 'complete', calls: 3, inputTokens: 950, outputTokens: 70 });
      assert.ok((runResult.rateLimitWaitMs ?? 0) >= 60_000);
    } finally {
      await host.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(indexRoot, { recursive: true, force: true });
  }
});

test('createQuestionHost fails closed at tier: host if google-ai-studio provider omits countRequestExact', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'slop-gemini-neg-')));
  const indexRoot = await realpath(await mkdtemp(join(tmpdir(), 'slop-gemini-neg-idx-')));
  try {
    await writeFile(join(root, 'calc.py'), 'def add(a: int, b: int) -> int:\n    return a + b\n', 'utf8');
    const fsPort = new WorkspaceFilesystemPort({ root, provenance: 'real' });
    const policyDigest = 'sha256:' + createHash('sha256').update('policy').digest('hex');
    const owner = createQuestionWorkspaceSnapshotOwner({ repositoryId: 'repo-neg', workspaceId: 'ws-neg', policyDigest, filesystem: fsPort });
    const binding = await owner.inspectBinding();
    const registry = createQuestionSourceRegistry({
      repositories: [
        {
          repositoryId: 'repo-neg',
          binding,
          workspaceRoot: root,
          filesystem: fsPort,
          bindingPort: owner.bindingPort,
          snapshotPort: owner.snapshotPort,
          guardFor: id =>
            createGuardedReadCapability({
              capabilityId: 'guard',
              taskId: id.taskId,
              workspaceId: binding.workspaceId,
              repositoryId: binding.repositoryId,
              expectedRevisionDigest: binding.revisionDigest,
              policyDigest: binding.policyDigest,
              provenance: 'real',
              bounds: { maxPathLength: 1024, maxQueryLength: 256 },
              owner: {
                observeReadControl: () => ({ ...binding, taskId: id.taskId, controlVersion: 1, mode: 'runnable' as const, holdRef: null, fencingGeneration: 1, readAllowed: true }),
                fenceReadControl: obs => ({ ...obs, receiptId: `fence-${id.runId}` }),
              },
            }),
        },
      ],
    });
    const hostProvider = createGeminiQuestionProvider({
      mode: 'host',
      apiKey: 'AIzaSyFakeKeyForControlledTest12345',
      maxResponseBytes: 65_536,
      fetch: async () => Response.json({ totalTokens: 10 }),
    });
    assert.ok(hostProvider.ok);
    const badCounterProvider = {
      ...hostProvider.value,
      counter: {
        kind: 'exact-provider' as const,
        providerId: GEMINI_PROVIDER_ID,
        modelId: DEFAULT_GEMINI_MODEL_ID,
        countRequest: hostProvider.value.counter.countRequest,
      },
    };
    const embedding = createControlledQuestionEmbedding(
      { id: 'embed/1', dimension: 4, maxTokens: 512 },
      () => [2],
      () => [1, 0, 0, 0],
    );
    const reranker = createControlledQuestionReranker({ id: 'rerank/1', maxTokens: 512 }, (_q, docs) => docs.map((_, i) => 1 - i * 0.01));
    await assert.rejects(
      createQuestionHost({
        sourceRegistry: registry,
        repositoryIds: ['repo-neg'],
        indexRoot,
        targetRoots: [root],
        refreshProfile: largeProfile,
        provider: badCounterProvider,
        tier: 'host',
        embedding,
        reranker,
      }),
      /QUESTION_HOST_PROVIDER_INVALID/u,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(indexRoot, { recursive: true, force: true });
  }
});

test('Gemini provider adapts thinkingConfig by model generation, ignores thought parts, and emits redacted diagnostics', async () => {
  const wire35 = buildGeminiWireRequest(
    JSON.stringify({ schemaVersion: 'repository-question/1', providerId: GEMINI_PROVIDER_ID, modelId: 'gemini-3.5-flash-lite', maxOutputTokens: 256 }),
    'gemini-3.5-flash-lite',
  );
  assert.deepEqual(wire35.generationConfig.thinkingConfig, { thinkingLevel: 'MINIMAL' });

  const wire25 = buildGeminiWireRequest(
    JSON.stringify({ schemaVersion: 'repository-question/1', providerId: GEMINI_PROVIDER_ID, modelId: 'gemini-2.5-flash-lite', maxOutputTokens: 256 }),
    'gemini-2.5-flash-lite',
  );
  assert.deepEqual(wire25.generationConfig.thinkingConfig, { thinkingBudget: 0 });

  const secretKey = 'AIzaSyDiagnosticSecretKey99999999';
  const diagnostics: GeminiProviderDiagnosticV1[] = [];
  const limiter = createQuestionRateLimiter();

  // 1. :countTokens HTTP 400 INVALID_ARGUMENT
  const p400 = createGeminiQuestionProvider({
    mode: 'host',
    apiKey: secretKey,
    maxResponseBytes: 65_536,
    rateLimiter: limiter,
    onDiagnostic: d => diagnostics.push(d),
    fetch: async () => new Response(JSON.stringify({ error: { code: 400, status: 'INVALID_ARGUMENT', message: `Invalid field near ${secretKey}` } }), { status: 400 }),
  });
  assert.ok(p400.ok);
  const l1 = createQuestionBudgetLedger(largeProfile, { pricing: p400.value.pricing });
  assert.ok(l1.ok);
  const m1 = createQuestionModelPort({
    identity,
    profile: largeProfile,
    budget: l1.value,
    providerId: GEMINI_PROVIDER_ID,
    modelId: DEFAULT_GEMINI_MODEL_ID,
    counter: p400.value.counter,
    transport: p400.value.transport,
  });
  assert.ok(m1.ok);
  const r1 = await m1.value.decide({ question: 'Explain add' }, new AbortController().signal);
  assert.equal(r1.status, 'stopped');
  if (r1.status === 'stopped') assert.equal(r1.reasonCode, 'owner-unavailable');
  assert.equal(diagnostics.at(-1)?.stage, 'countTokens');
  assert.equal(diagnostics.at(-1)?.httpStatus, 400);
  assert.equal(diagnostics.at(-1)?.apiStatus, 'INVALID_ARGUMENT');
  assert.equal(diagnostics.at(-1)?.message.includes(secretKey), false);

  // 2. :generateContent HTTP 404 NOT_FOUND
  const p404 = createGeminiQuestionProvider({
    mode: 'host',
    apiKey: secretKey,
    maxResponseBytes: 65_536,
    rateLimiter: limiter,
    onDiagnostic: d => diagnostics.push(d),
    fetch: async url => {
      if (String(url).endsWith(':countTokens')) return Response.json({ totalTokens: 120 });

      return new Response(JSON.stringify({ error: { code: 404, status: 'NOT_FOUND', message: `Model missing for ${secretKey}` } }), { status: 404 });
    },
  });
  assert.ok(p404.ok);
  const l2 = createQuestionBudgetLedger(largeProfile, { pricing: p404.value.pricing });
  assert.ok(l2.ok);
  const m2 = createQuestionModelPort({
    identity,
    profile: largeProfile,
    budget: l2.value,
    providerId: GEMINI_PROVIDER_ID,
    modelId: DEFAULT_GEMINI_MODEL_ID,
    counter: p404.value.counter,
    transport: p404.value.transport,
  });
  assert.ok(m2.ok);
  await m2.value.decide({ question: 'Explain add' }, new AbortController().signal);
  assert.equal(diagnostics.at(-1)?.stage, 'generateContent');
  assert.equal(diagnostics.at(-1)?.httpStatus, 404);
  assert.equal(diagnostics.at(-1)?.apiStatus, 'NOT_FOUND');
  assert.equal(diagnostics.at(-1)?.message.includes(secretKey), false);

  // 3. response-parse modelVersion mismatch
  const pParse = createGeminiQuestionProvider({
    mode: 'host',
    apiKey: secretKey,
    maxResponseBytes: 65_536,
    rateLimiter: limiter,
    onDiagnostic: d => diagnostics.push(d),
    fetch: async url => {
      if (String(url).endsWith(':countTokens')) return Response.json({ totalTokens: 120 });

      return Response.json({ modelVersion: 'other-model-9', usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 10 }, candidates: [] });
    },
  });
  assert.ok(pParse.ok);
  const l3 = createQuestionBudgetLedger(largeProfile, { pricing: pParse.value.pricing });
  assert.ok(l3.ok);
  const m3 = createQuestionModelPort({
    identity,
    profile: largeProfile,
    budget: l3.value,
    providerId: GEMINI_PROVIDER_ID,
    modelId: DEFAULT_GEMINI_MODEL_ID,
    counter: pParse.value.counter,
    transport: pParse.value.transport,
  });
  assert.ok(m3.ok);
  await m3.value.decide({ question: 'Explain add' }, new AbortController().signal);
  assert.equal(diagnostics.at(-1)?.stage, 'response-parse');
  assert.equal(diagnostics.at(-1)?.code, 'modelVersion-mismatch');

  // 4. thought=true part is skipped cleanly when one JSON text part follows
  const pThought = createGeminiQuestionProvider({
    mode: 'host',
    apiKey: secretKey,
    maxResponseBytes: 65_536,
    rateLimiter: limiter,
    fetch: async url => {
      if (String(url).endsWith(':countTokens')) return Response.json({ totalTokens: 120 });

      return Response.json({
        modelVersion: DEFAULT_GEMINI_MODEL_ID,
        candidates: [
          {
            finishReason: 'STOP',
            content: {
              parts: [
                { thought: true, text: 'internal reasoning' },
                { text: JSON.stringify({ kind: 'clarify', question: 'Which module?', explanation: 'Need module.', unresolvedReferents: ['module'] }) },
              ],
            },
          },
        ],
        usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 20, thoughtsTokenCount: 5, totalTokenCount: 145 },
      });
    },
  });
  assert.ok(pThought.ok);
  const l4 = createQuestionBudgetLedger(largeProfile, { pricing: pThought.value.pricing });
  assert.ok(l4.ok);
  const m4 = createQuestionModelPort({
    identity,
    profile: largeProfile,
    budget: l4.value,
    providerId: GEMINI_PROVIDER_ID,
    modelId: DEFAULT_GEMINI_MODEL_ID,
    counter: pThought.value.counter,
    transport: pThought.value.transport,
  });
  assert.ok(m4.ok);
  const r4 = await m4.value.decide({ question: 'Explain add' }, new AbortController().signal);
  assert.equal(r4.status, 'ok');
});

test('Gemini rewrite 503 leaves a single unresolved dispatch with no retries', async () => {
  const urls: string[] = [];
  const provider = createGeminiQuestionProvider({
    mode: 'controlled',
    apiKey: 'controlled-rewrite-key',
    maxResponseBytes: 65536,
    fetch: async url => {
      urls.push(String(url));
      return String(url).endsWith(':countTokens') ? Response.json({ totalTokens: 200 }) : new Response('unavailable', { status: 503 });
    },
  });
  assert.ok(provider.ok);
  const budget = createQuestionBudgetLedger(largeProfile, { pricing: provider.value.pricing });
  assert.ok(budget.ok);
  const model = createQuestionModelPort({
    identity,
    profile: largeProfile,
    budget: budget.value,
    providerId: GEMINI_PROVIDER_ID,
    modelId: DEFAULT_GEMINI_MODEL_ID,
    counter: provider.value.counter,
    transport: provider.value.transport,
  });
  assert.ok(model.ok);
  const signal = new AbortController().signal;
  const result = await model.value.rewrite({ question: 'Explain recover' }, signal);
  assert.equal(result.status, 'stopped');
  assert.equal(budget.value.snapshot().reserved.modelCalls, 1);
  assert.equal((await model.value.decide({ question: 'Explain recover' }, signal)).status, 'stopped');
  assert.equal(urls.length, 2);
});
