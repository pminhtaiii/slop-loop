import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openSession } from '../../../src/questions/session.ts';
import type { QuestionSessionRunRequest } from '../../../src/questions/session.ts';
import { QUESTION_FIXTURE_PROFILES } from '../../../eval/questions/cases.ts';

const digest = 'sha256:' + 'a'.repeat(64);
const binding = { repositoryId: 'repo', workspaceId: 'workspace', revisionDigest: digest, policyDigest: digest };
const profile = QUESTION_FIXTURE_PROFILES[0]?.profile;
const input = { taskId: 'task', question: 'Explain the entry point', binding, configDigest: digest, profile };
const control = () => ({ signal: new AbortController().signal, deadlineEpochMs: Date.now() + 10000 });
const pricing = { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 };
const answer = (request: QuestionSessionRunRequest) => ({
  result: {
    schemaVersion: 'repository-question/1' as const,
    identity: request.identity,
    usage: { status: 'complete' as const, inputTokens: 10, outputTokens: 1 },
    kind: 'answered' as const,
    claims: [{ claimId: 'claim', text: 'The entry point routes orders.', kind: 'observation' as const, evidence: [{ evidenceId: 'evidence', range: { startLine: 1, endLine: 1 } }] }],
    citations: [{ evidenceId: 'evidence', path: 'entry.py', range: { startLine: 1, endLine: 1 }, originalByteDigest: digest, excerptDigest: digest }],
    limitations: [],
  },
  retrieval: {
    schemaVersion: 'question-retrieval/1' as const,
    status: 'empty' as const,
    binding: request.identity.binding,
    generationId: 'generation',
    manifestDigest: digest,
    configDigest: digest,
    embeddingDigest: digest,
    ranked: [] as const,
  },
});

test('session returns detached immutable answer and retrieval data', async () => {
  let borrowed: ReturnType<typeof answer> | undefined;
  const made = openSession({
    sessionId: 'checked',
    pricing,
    run: async request => {
      borrowed = answer(request);
      return borrowed;
    },
  });
  assert.ok(made.ok);
  const returned = await made.value.startTask(input, control());
  assert.ok(returned.status === 'completed' && returned.result.kind === 'answered');
  assert.ok(borrowed?.result.citations[0]);
  borrowed.result.citations[0].path = 'changed.py';
  borrowed.retrieval.configDigest = 'sha256:' + 'b'.repeat(64);
  assert.equal(returned.result.citations[0]?.path, 'entry.py');
  assert.ok(returned.retrieval?.status === 'empty');
  assert.equal(returned.retrieval.configDigest, digest);
  assert.ok(Object.isFrozen(returned.result.citations[0]));
  assert.ok(Object.isFrozen(returned.retrieval));
});

test('session rejects borrowed result accessors without reading or retaining their evidence', async () => {
  let reads = 0;
  const made = openSession({
    sessionId: 'accessor',
    pricing,
    run: async request => {
      const raw = answer(request);
      Object.defineProperty(raw.result, 'citations', {
        enumerable: true,
        get: () => {
          reads++;
          return [];
        },
      });
      return raw;
    },
  });
  assert.ok(made.ok);
  const returned = await made.value.startTask(input, control());
  assert.ok(returned.status === 'completed' && returned.result.kind === 'failed');
  assert.equal(returned.result.reasonCode, 'invalid-decision');
  assert.equal(returned.validation, 'rejected');
  assert.equal(returned.retrieval, null);
  assert.deepEqual(returned.sourceReferences, []);
  assert.equal(reads, 0);
});

test('session rejects a well-formed answer for another run identity', async () => {
  const made = openSession({
    sessionId: 'identity',
    pricing,
    run: async request => {
      const raw = answer(request);
      return { ...raw, result: { ...raw.result, identity: { ...request.identity, runId: 'another-run' } } };
    },
  });
  assert.ok(made.ok);
  const returned = await made.value.startTask(input, control());
  assert.ok(returned.status === 'completed' && returned.result.kind === 'failed');
  assert.equal(returned.result.identity.runId, 'run:1');
  assert.equal(returned.result.reasonCode, 'invalid-decision');
  assert.equal(returned.retrieval, null);
});

test('host data policy can suppress checked payloads before session continuation retains them', async () => {
  let calls = 0;
  const made = openSession({
    sessionId: 'policy',
    pricing,
    resultPolicy: run => (run.result.kind === 'awaiting-clarification' ? 'protected-content' : undefined),
    run: async request => {
      calls++;
      if (calls === 1)
        return {
          result: {
            schemaVersion: 'repository-question/1',
            identity: request.identity,
            usage: { status: 'complete', inputTokens: 10, outputTokens: 1 },
            kind: 'awaiting-clarification',
            clarification: { clarificationId: 'clarify', round: 1, question: 'PRIVATE_POLICY_CANARY', explanation: 'Private referent', unresolvedReferents: ['referent'] },
          },
          retrieval: null,
          sourceReferences: [
            {
              sessionId: request.identity.sessionId,
              taskId: request.identity.taskId,
              binding: request.identity.binding,
              snapshotId: 'snapshot',
              manifestDigest: digest,
              path: 'PRIVATE_POLICY_CANARY.py',
              range: { startLine: 1, endLine: 1 },
              originalByteDigest: digest,
              excerptDigest: digest,
            },
          ],
        };
      assert.equal(request.context.pendingClarification, null);
      assert.deepEqual(request.sourceReferences, []);
      return answer(request);
    },
  });
  assert.ok(made.ok);
  const first = await made.value.startTask(input, control());
  assert.ok(first.status === 'completed' && first.result.kind === 'failed');
  assert.equal(first.result.reasonCode, 'protected-content');
  assert.deepEqual(first.result.usage, { status: 'complete', inputTokens: 10, outputTokens: 1 });
  assert.equal(JSON.stringify(first).includes('PRIVATE_POLICY_CANARY'), false);
  assert.equal(made.value.snapshot().projection?.pendingClarification, null);
  assert.deepEqual(first.sourceReferences, []);
  const next = await made.value.continueTask({ taskId: 'task', turnId: first.turnId, question: 'Continue safely' }, control());
  assert.ok(next.status === 'completed' && next.result.kind === 'answered');
  assert.equal(calls, 2);
});
