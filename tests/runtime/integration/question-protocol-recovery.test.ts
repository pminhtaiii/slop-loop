import assert from 'node:assert/strict';
import test from 'node:test';
import type { QuestionIdentityV1 } from '../../../src/contracts/questions/contracts.ts';
import { createQuestionBudgetLedger } from '../../../src/questions/budget.ts';
import { selectQuestionProductProfile } from '../../../src/questions/config.ts';
import { createQuestionModelPort } from '../../../src/questions/model.ts';
import { openSession } from '../../../src/questions/session.ts';
import { createGeminiQuestionProvider, GEMINI_PROVIDER_ID, DEFAULT_GEMINI_MODEL_ID } from '../../../src/runtime/question-provider-gemini.ts';
import { createQuestionProvider } from '../../../src/runtime/question-provider.ts';

const digest = 'sha256:' + '8'.repeat(64);
const identity: QuestionIdentityV1 = {
  sessionId: 'session',
  taskId: 'task',
  runId: 'run',
  questionId: 'question',
  configDigest: digest,
  binding: { repositoryId: 'notifications', workspaceId: 'workspace', revisionDigest: digest, policyDigest: digest },
};
const selected = selectQuestionProductProfile('large');
assert.ok(selected.ok);
const profile = selected.value.profile;
const control = () => ({ signal: new AbortController().signal, deadlineEpochMs: Date.now() + 10_000 });

function fixture(protocol: 'anthropic' | 'gemini', decisions: readonly unknown[], usagePresent = true) {
  let calls = 0;
  let counts = 0;
  const providerId = protocol === 'gemini' ? GEMINI_PROVIDER_ID : 'controlled-anthropic';
  const modelId = protocol === 'gemini' ? DEFAULT_GEMINI_MODEL_ID : 'controlled-model';
  const fetch: typeof globalThis.fetch = async url => {
    if (String(url).endsWith(':countTokens')) {
      counts++;
      return Response.json({ totalTokens: 120 });
    }
    const decision = decisions[calls++];
    assert.notEqual(decision, undefined, 'no unplanned provider call is permitted');
    return protocol === 'gemini'
      ? Response.json({
          modelVersion: modelId,
          candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(decision) }] } }],
          ...(usagePresent ? { usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 20, totalTokenCount: 140 } } : {}),
        })
      : Response.json({
          type: 'message',
          model: modelId,
          stop_reason: 'end_turn',
          content: [{ type: 'text', text: JSON.stringify(decision) }],
          ...(usagePresent ? { usage: { input_tokens: 120, output_tokens: 20 } } : {}),
        });
  };
  const provider =
    protocol === 'gemini'
      ? createGeminiQuestionProvider({ mode: 'controlled', apiKey: 'controlled-protocol-key', maxResponseBytes: 65_536, fetch })
      : createQuestionProvider({
          mode: 'controlled',
          endpoint: 'https://example.invalid/messages',
          apiKey: 'controlled-protocol-key',
          providerId,
          modelId,
          maxResponseBytes: 65_536,
          fetch,
          pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 },
          counter: { kind: 'controlled', providerId, modelId, countWireRequest: () => 120 },
        });
  assert.ok(provider.ok);
  return { provider: provider.value, providerId, modelId, calls: () => calls, counts: () => counts };
}

for (const protocol of ['anthropic', 'gemini'] as const) {
  test(`${protocol}: structured tools and multiple decisions are available without a forced terminal choice`, async () => {
    const read = { kind: 'read', path: 'src/notifications.py', startLine: 11, endLine: 19 };
    const clarify = { kind: 'clarify', question: 'Which channel?', explanation: 'The notification channel is unspecified.', unresolvedReferents: ['notification channel'] };
    const f = fixture(protocol, [read, clarify]);
    const budget = createQuestionBudgetLedger(profile, { pricing: f.provider.pricing });
    assert.ok(budget.ok);
    const model = createQuestionModelPort({ identity, profile, budget: budget.value, providerId: f.providerId, modelId: f.modelId, counter: f.provider.counter, transport: f.provider.transport });
    assert.ok(model.ok);
    const first = await model.value.decide({ question: 'Trace notification dispatch.' }, control().signal);
    const second = await model.value.decide({ question: 'Trace notification dispatch.' }, control().signal);
    assert.ok(first.status === 'ok' && second.status === 'ok');
    assert.deepEqual(first.decision, read);
    assert.deepEqual(second.decision, clarify);
    assert.equal(f.calls(), 2);
    assert.equal(budget.value.snapshot().consumed.modelCalls, 2);
    assert.equal(budget.value.snapshot().reserved.modelCalls, 0);
  });

  for (const usagePresent of [true, false]) {
    test(`${protocol}: explicit same-task recovery ${usagePresent ? 'retains known usage' : 'cannot bypass uncertain usage'}`, async () => {
      const f = fixture(
        protocol,
        [
          { kind: 'insufficient', explanation: 'Wrong shape.', commentary: 'Extra field is forbidden.' },
          { kind: 'insufficient', explanation: 'The downstream implementation remains uninspected.' },
        ],
        usagePresent,
      );
      const identities: QuestionIdentityV1[] = [];
      const session = openSession({
        sessionId: `session-${protocol}`,
        pricing: f.provider.pricing,
        async run(request, bounded) {
          identities.push(request.identity);
          const model = createQuestionModelPort({
            identity: request.identity,
            profile: request.profile,
            budget: request.budget,
            providerId: f.providerId,
            modelId: f.modelId,
            counter: f.provider.counter,
            transport: f.provider.transport,
          });
          assert.ok(model.ok);
          const outcome = await model.value.decide({ question: request.question }, bounded.signal, bounded.deadlineEpochMs);
          const base = { schemaVersion: 'repository-question/1' as const, identity: request.identity, usage: outcome.usage };
          if (outcome.status === 'stopped') {
            assert.ok(outcome.reasonCode === 'invalid-decision' || outcome.reasonCode === 'accounting-unknown');
            return {
              result: outcome.reasonCode === 'accounting-unknown' ? { ...base, kind: 'blocked', reasonCode: 'accounting-unknown' } : { ...base, kind: 'failed', reasonCode: 'invalid-decision' },
              retrieval: null,
            };
          }
          assert.ok(outcome.decision.kind === 'insufficient');
          return { result: { ...base, kind: 'insufficient-evidence', explanation: outcome.decision.explanation, claims: [], citations: [], limitations: [] }, retrieval: null };
        },
      });
      assert.ok(session.ok);
      const first = await session.value.startTask(
        { taskId: 'same-task', question: 'Explain notification dispatch.', constraints: [], binding: identity.binding, configDigest: digest, profile },
        control(),
      );
      assert.ok(first.status === 'completed');
      assert.equal(first.result.kind, usagePresent ? 'failed' : 'blocked');
      assert.equal(f.calls(), 1, 'invalid output never triggers an automatic correction');
      const firstBudget = session.value.snapshot().budget;
      const countsBefore = f.counts();
      const next = await session.value.continueTask({ taskId: 'same-task', turnId: first.turnId, question: 'Continue inspecting notification dispatch.' }, control());
      const finalBudget = session.value.snapshot().budget;
      assert.ok(firstBudget && finalBudget);
      if (usagePresent) {
        assert.ok(next.status === 'completed');
        assert.equal(next.result.kind, 'insufficient-evidence');
        assert.equal(f.calls(), 2);
        assert.equal(firstBudget.consumed.modelCalls, 1);
        assert.equal(finalBudget.consumed.modelCalls, 2);
        assert.equal(firstBudget.consumed.billableTokens, 140);
        assert.equal(finalBudget.consumed.billableTokens, 280);
        assert.equal(identities.length, 2);
        assert.equal(identities[0]?.taskId, identities[1]?.taskId);
        assert.notEqual(identities[0]?.runId, identities[1]?.runId);
      } else {
        assert.equal(next.status, 'refused');
        assert.equal(f.calls(), 1);
        assert.equal(f.counts(), countsBefore);
        assert.equal(finalBudget.status, 'blocked');
      }
      session.value.closeSession();
    });
  }
}
