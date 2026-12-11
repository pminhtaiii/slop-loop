import assert from 'node:assert/strict';
import { lstat } from 'node:fs/promises';
import { test } from 'node:test';
import { createControlledQuestionHostFixture } from '../support/questions/host-fixture.ts';
import { createQuestionBudgetLedger } from '../../../src/questions/budget.ts';
import { createQuestionProvider } from '../../../src/runtime/question-provider.ts';
import { createQuestionHost } from '../../../src/runtime/question-host.ts';
import type { QuestionSessionRunRequest } from '../../../src/questions/session-types.ts';

function requestFor(f: Awaited<ReturnType<typeof createControlledQuestionHostFixture>>, runId = 'run1'): QuestionSessionRunRequest {
  const budget = createQuestionBudgetLedger(f.profile, { pricing: f.host.pricing });
  assert.ok(budget.ok);
  return {
    identity: { sessionId: 'session', taskId: 'task', runId, questionId: 'question-' + runId, binding: f.binding, configDigest: f.host.configurationDigest(f.profile) },
    question: 'Explain recover',
    profile: f.profile,
    budget: budget.value,
    context: { taskId: 'task', binding: f.binding, intent: 'Explain recover', constraints: [], pendingClarification: null, conversation: [] },
    sourceReferences: [],
  };
}
const control = () => ({ signal: new AbortController().signal, deadlineEpochMs: Date.now() + 30000 });

test('shared prompt and schema changes invalidate the historical Anthropic host configuration before any work', async () => {
  const f = await createControlledQuestionHostFixture();
  try {
    // Captured from this unchanged controlled host fixture at 5a70ea36 before host prompt/schema binding.
    const previousDigest = 'sha256:2cff9f4dcd35d5422a98ecbab39b9c5cdef8daf508e0ebf2867e3de041e0425f';
    const request = requestFor(f);
    const currentDigest = f.host.configurationDigest(f.profile);
    assert.notEqual(currentDigest, previousDigest, 'a shared protocol change must invalidate durable configuration for Anthropic too');
    const before = f.counts();
    const result = await f.host.run({ ...request, identity: { ...request.identity, configDigest: previousDigest } }, control());
    assert.equal(result.result.kind, 'failed');
    if (result.result.kind === 'failed') assert.equal(result.result.reasonCode, 'invalid-decision');
    assert.deepEqual(f.counts(), before);
    assert.equal(request.budget.snapshot().consumed.modelCalls, 0);
    assert.equal(request.budget.snapshot().consumed.toolCalls, 0);
    assert.equal(f.host.configurationDigest(f.profile), currentDigest);
  } finally {
    await f.dispose();
  }
});

test('product host composes guarded source, persistent retrieval, reranking and actual controlled provider wire into cited answer', async () => {
  const f = await createControlledQuestionHostFixture();
  try {
    const ledger = createQuestionBudgetLedger(f.profile, { pricing: f.host.pricing });
    assert.ok(ledger.ok);
    const identity = { sessionId: 'session', taskId: 'task', runId: 'run1', questionId: 'question1', binding: f.binding, configDigest: f.host.configurationDigest(f.profile) };
    const result = await f.host.run(
      {
        identity,
        question: 'Explain recover',
        profile: f.profile,
        budget: ledger.value,
        context: { taskId: 'task', binding: f.binding, intent: 'Explain recover', constraints: [], pendingClarification: null, conversation: [] },
        sourceReferences: [],
      },
      { signal: new AbortController().signal, deadlineEpochMs: Date.now() + 30000 },
    );
    assert.equal(result.result.kind, 'answered', JSON.stringify(result.result));
    if (result.result.kind === 'answered') assert.ok(result.result.citations.some(row => row.path === 'recovery.py'));
    assert.equal(f.counts().fetchCalls, 1);
    assert.ok(f.counts().rerankCalls > 0);
    assert.equal(ledger.value.snapshot().consumed.modelCalls, 1);
    assert.equal(ledger.value.snapshot().consumed.indexedChunks, 0);
  } finally {
    await f.dispose();
  }
});

test('a fresh host reopens the on-disk index with no unchanged corpus embeddings and stable configuration', async () => {
  const first = await createControlledQuestionHostFixture();
  try {
    const original = await first.host.run(requestFor(first), control());
    assert.equal(original.result.kind, 'answered');
    assert.equal(original.retrieval?.status, 'complete');
    assert.ok(first.counts().passageEmbeds > 0);
    const digest = first.host.configurationDigest(first.profile);
    await first.host.close();
    const second = await createControlledQuestionHostFixture({ root: first.root });
    try {
      assert.equal(second.host.configurationDigest(second.profile), digest);
      const result = await second.host.run(requestFor(second, 'run2'), control());
      assert.equal(result.result.kind, 'answered', JSON.stringify(result.result));
      assert.ok(result.retrieval?.status === 'complete' && original.retrieval?.status === 'complete');
      assert.equal(result.retrieval.generationId, original.retrieval.generationId);
      assert.equal(second.counts().passageEmbeds, 0);
      assert.equal(second.counts().queryEmbeds, 1);
    } finally {
      await second.dispose();
    }
  } finally {
    await first.dispose();
  }
});

test('composed provider clarification is structured and source revocation before delivery suppresses claims', async () => {
  const question = 'Explain recover ' + 'context '.repeat(512) + 'and cleanup';
  let modelQuestion: unknown;
  const clarify = await createControlledQuestionHostFixture({
    decision: envelope => {
      modelQuestion = envelope['question'];
      return { kind: 'clarify', question: 'Which recovery mechanism?', explanation: 'Two meanings remain.', unresolvedReferents: ['recovery'] };
    },
  });
  try {
    const result = await clarify.host.run({ ...requestFor(clarify), question }, control());
    assert.equal(modelQuestion, 'Original task goal:\nExplain recover\nCurrent user turn:\n' + question);
    assert.equal(result.result.kind, 'awaiting-clarification');
    assert.equal(clarify.counts().fetchCalls, 1);
  } finally {
    await clarify.dispose();
  }
  let revoke: () => void = () => undefined;
  const changed = await createControlledQuestionHostFixture({ onFetch: () => revoke() });
  revoke = () => changed.revoke();
  try {
    const result = await changed.host.run(requestFor(changed), control());
    assert.notEqual(result.result.kind, 'answered');
    assert.equal('claims' in result.result, false);
    assert.equal(changed.counts().fetchCalls, 1);
  } finally {
    await changed.dispose();
  }
});

test('invalid host/task admission and a closed host start no provider or embedding activity', async () => {
  const f = await createControlledQuestionHostFixture();
  try {
    await assert.rejects(createQuestionHost({ ...f.hostOptions, indexRoot: f.targetRoot }), /INDEX_LOCATION_INVALID/u);
    await assert.rejects(
      createQuestionHost({ ...f.hostOptions, provider: { ...f.provider, pricing: { inputMicrosPerMillionTokens: Number.NaN, outputMicrosPerMillionTokens: 0 } } }),
      /PROVIDER_INVALID/u,
    );
    const { embedding, reranker, ...artifactOptions } = f.hostOptions;
    assert.ok(embedding && reranker);
    await assert.rejects(
      createQuestionHost({ ...artifactOptions, artifacts: { embedding: { directory: f.targetRoot, digest: '0'.repeat(64) }, reranker: { directory: f.targetRoot, digest: '0'.repeat(64) } } }),
      /MODEL_LOCATION_INVALID/u,
    );
    const request = requestFor(f);
    const wrongLedger = createQuestionBudgetLedger(f.profile, { pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 } });
    assert.ok(wrongLedger.ok);
    assert.equal((await f.host.run({ ...request, budget: wrongLedger.value }, control())).result.kind, 'failed');
    assert.equal((await f.host.run({ ...request, identity: { ...request.identity, configDigest: 'sha256:' + 'f'.repeat(64) } }, control())).result.kind, 'failed');
    await f.host.close();
    assert.equal((await f.host.run(request, control())).result.kind, 'blocked');
    assert.equal(f.counts().fetchCalls, 0);
    assert.equal(f.counts().passageEmbeds, 0);
    assert.equal(f.counts().released, 1);
  } finally {
    await f.dispose();
  }
});

test('composed host answers >256-byte questions, stops oversized follow-ups before admission, preserves answers on cleanup failure, sizes scans from remaining allowance, and enforces tier pins', async () => {
  const longQuestion = 'Explain recover ' + 'context '.repeat(45);
  assert.ok(Buffer.byteLength(longQuestion) > 256);
  const cleanupFailures: string[] = [];
  let dispatchedQuestion: unknown;
  const f = await createControlledQuestionHostFixture({
    chargeBinding: true,
    decision: envelope => {
      dispatchedQuestion = envelope['question'];
      const evidence = envelope['evidence'] as { spans?: { evidenceId: string; path: string; range: { startLine: number; endLine: number } }[] };
      const primary = evidence.spans?.find(row => row.path === 'recovery.py');
      assert.ok(primary);
      return {
        kind: 'answer',
        claims: [{ claimId: 'recovery-result', text: 'recover returns ready.', kind: 'observation', evidence: [{ evidenceId: primary.evidenceId, range: primary.range }] }],
        limitations: [],
      };
    },
    onClose: async () => {
      throw new Error('cleanup timeout');
    },
    onCleanupFailure: failure => cleanupFailures.push(failure.reasonCode),
  });
  try {
    const req = requestFor(f);
    const longOutcome = await f.host.run({ ...req, question: longQuestion }, control());
    assert.equal(longOutcome.result.kind, 'answered', JSON.stringify(longOutcome.result));
    assert.equal(dispatchedQuestion, 'Original task goal:\nExplain recover\nCurrent user turn:\n' + longQuestion);
    assert.deepEqual(cleanupFailures, ['cleanup-unconfirmed']);
    assert.equal(req.budget.snapshot().status, 'open');

    const restricted = await createQuestionHost({ ...f.hostOptions, repositoryIds: ['python'] });
    try {
      assert.equal(restricted.binding('python')?.repositoryId, 'python');
      assert.equal(restricted.binding('python-secondary'), undefined);
      const secondaryBinding = f.sourceRegistry.binding('python-secondary');
      assert.ok(secondaryBinding);
      const deniedSecondary = await restricted.run(
        {
          ...requestFor(f, 'run-secondary-disallowed'),
          identity: { ...requestFor(f, 'run-secondary-disallowed').identity, binding: secondaryBinding, configDigest: restricted.configurationDigest(f.profile) },
        },
        control(),
      );
      assert.equal(deniedSecondary.result.kind, 'failed');
    } finally {
      await restricted.close();
    }

    const oversizedReq = requestFor(f, 'run-oversized');
    const oversized = await f.host.run(
      {
        ...oversizedReq,
        question: 'q'.repeat(55_000),
        context: { taskId: 'task', binding: f.binding, intent: 'i'.repeat(15_000), constraints: [], pendingClarification: null, conversation: [] },
      },
      control(),
    );
    assert.equal(oversized.result.kind, 'blocked');
    if (oversized.result.kind === 'blocked') assert.equal(oversized.result.reasonCode, 'context-limit');
    assert.equal(oversizedReq.budget.snapshot().consumed.snapshotAdmissions, 0);
    assert.equal(f.counts().fetchCalls, 1);

    const hostProvider = createQuestionProvider({
      mode: 'host',
      endpoint: 'https://host.invalid/v1/messages',
      apiKey: 'host-provider-key',
      providerId: 'host-provider',
      modelId: 'host-model',
      pricing: { inputMicrosPerMillionTokens: 100, outputMicrosPerMillionTokens: 200 },
      maxResponseBytes: 16384,
      counter: { kind: 'exact-provider', providerId: 'host-provider', modelId: 'host-model', countWireRequest: () => 100 },
      fetch: async () => Response.json({}),
    });
    assert.ok(hostProvider.ok);
    await assert.rejects(createQuestionHost({ ...f.hostOptions, provider: hostProvider.value }), /QUESTION_HOST_CONFIG_INVALID/u);
    await assert.rejects(createQuestionHost({ ...f.hostOptions, tier: 'host', provider: hostProvider.value }), /QUESTION_HOST_MODELS_INVALID/u);
  } finally {
    await f.dispose();
  }
});

test('host tolerates rejecting async cleanup observers without delaying answers and fixture disposes owned temp root on close failure', async () => {
  const observerGate = Promise.withResolvers<undefined>();
  let unhandled = 0;
  const onUnhandled = () => {
    unhandled++;
  };
  process.on('unhandledRejection', onUnhandled);
  const f = await createControlledQuestionHostFixture({
    onClose: async () => {
      throw new Error('cleanup timeout');
    },
    onCleanupFailure: async () => {
      await observerGate.promise;
      throw new Error('observer rejected');
    },
  });
  try {
    const outcome = await f.host.run(requestFor(f, 'run-async-observer'), control());
    assert.equal(outcome.result.kind, 'answered');
    observerGate.resolve(undefined);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(unhandled, 0);
  } finally {
    observerGate.resolve(undefined);
    process.off('unhandledRejection', onUnhandled);
    await f.dispose();
  }

  // Fixture disposes its owned temporary root even when host.close() fails (#21).
  const failing = await createControlledQuestionHostFixture({
    onRelease: async () => {
      throw new Error('release failed');
    },
  });
  let disposed = false;
  try {
    await assert.rejects(failing.dispose(), /QUESTION_HOST_CLEANUP_UNCONFIRMED/u);
    disposed = true;
    await assert.rejects(lstat(failing.root), /ENOENT/u);
  } finally {
    if (!disposed) await failing.dispose().catch(() => undefined);
  }

  // I-08 & M-03: Refresh uses refreshProfile.retrieval caps and propagates typed budget refusal instead of stale-repository.
  const base = await createControlledQuestionHostFixture();
  try {
    const smallerRefresh = {
      ...base.profile,
      retrieval: { ...base.profile.retrieval, maxBatchSize: 2 },
    };
    const separateRefreshHost = await createQuestionHost({ ...base.hostOptions, refreshProfile: smallerRefresh });
    try {
      const baseReq = requestFor(base, 'run-i08');
      const okOutcome = await separateRefreshHost.run({ ...baseReq, identity: { ...baseReq.identity, configDigest: separateRefreshHost.configurationDigest(base.profile) } }, control());
      assert.equal(okOutcome.result.kind, 'answered', JSON.stringify(okOutcome.result));
    } finally {
      await separateRefreshHost.close();
    }

    const tinyRefresh = {
      ...base.profile,
      runtime: { ...base.profile.runtime, maxToolCalls: 1 },
    };
    const m03Host = await createQuestionHost({ ...base.hostOptions, refreshProfile: tinyRefresh });
    try {
      const m03Req = requestFor(base, 'run-m03');
      const stopOutcome = await m03Host.run({ ...m03Req, identity: { ...m03Req.identity, configDigest: m03Host.configurationDigest(base.profile) } }, control());
      assert.notEqual(stopOutcome.result.kind, 'answered');
      if ('reasonCode' in stopOutcome.result) assert.notEqual(stopOutcome.result.reasonCode, 'stale-repository');
    } finally {
      await m03Host.close();
    }
  } finally {
    await base.dispose();
  }
});
