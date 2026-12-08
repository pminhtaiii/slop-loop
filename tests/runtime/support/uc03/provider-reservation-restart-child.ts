/** Controlled provider fixture and child protocol. IPC observations never authorize recovery. */
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import type { BugTask, ProviderAdmissionContextV02, ProviderRequest, SourceEvidence, TaskState } from '../../../../src/contracts/foundation/uc03.ts';
import { validateProviderRequestOutcomeReceiptV02 } from '../../../../src/contracts/foundation/uc03.ts';
import { DEEPSEEK_REVIEW_PROMPT, createDeepSeekTransport } from '../../../../src/foundation/deepseek-transport.ts';
import { computeContextDigest } from '../../../../src/foundation/model.ts';
import { HostModelPortV02 } from '../../../../src/foundation/model-v02.ts';
import { buildReviewerSnapshot, createRuntimeReviewer } from '../../../../src/foundation/reviewer.ts';
import { DurableStatePortV02 } from '../../../../src/persistence/adapters/state-port-v02.ts';
import type { InterruptedAttemptObservationV02, InterruptedAttemptQueryV02 } from '../../../../src/persistence/adapters/state-port-v02-interrupted-attempt.ts';
import { DurableStore } from '../../../../src/persistence/store.ts';
import { createFixtureSourceEvidence } from './port-fixtures.ts';
import { createTestAdmissionTaskStateV02, createTestProviderAdmissionContextV02, createTestProviderRequest } from './state-fixtures.ts';

export type Role = 'coder' | 'reviewer';
export type Cut = 'R' | 'D' | 'U' | 'control';
export const USAGE = { inputTokens: 100, outputTokens: 25, billableTokens: 125, costUsd: 0.000125 } as const;
const DIFF = '--- a/src/calculator.py\n+++ b/src/calculator.py\n@@ -1,2 +1,4 @@\n def divide(a, b):\n-    return a / b\n+    if b == 0:\n+        return None\n+    return a / b\n';
const CODER_TEXT = JSON.stringify({
  kind: 'propose-plan',
  proposalId: 'prop-hold',
  diagnosis: 'Zero division',
  strategy: 'Guard zero',
  suspectedLocations: ['src/calculator.py'],
  scopedPaths: ['src/calculator.py'],
  evidenceRefs: ['src/calculator.py'],
});

export interface Fixture {
  readonly state: TaskState;
  readonly task: BugTask;
  readonly evidence: readonly SourceEvidence[];
  readonly request: ProviderRequest;
  readonly admission: ProviderAdmissionContextV02;
}

/** Deterministic finite facts, shared by independent parents/children without importing test registration. */
export function fixture(role: Role, current?: TaskState, controlVersion = 2, fresh = false): Fixture {
  const taskId = `task-provider-hold-${role}`;
  const runId = `run-provider-hold-${role}`;
  const providerRequestId = `req-provider-hold-${role}${fresh ? '-fresh' : ''}`;
  const draft = createTestProviderRequest({
    providerRequestId,
    taskId,
    runId,
    role,
    purpose: role === 'reviewer' ? 'final-review' : 'propose-plan',
    configId: `config-${role}-hold`,
    reservationRef: `res-${providerRequestId}`,
    timeoutMs: 10000,
  });
  const seed = createTestProviderAdmissionContextV02({ providerRequest: draft, taskId, runId });
  const initial = createTestAdmissionTaskStateV02(seed);
  const iteration = initial.budgetLedgers?.find(row => row.kind === 'iteration');
  assert.ok(iteration);
  const state = current ?? { ...initial, budgetLedgers: [...(initial.budgetLedgers ?? []), { ...iteration, scope: 'run' as const }] };
  assert.ok(state.taskContext);
  const task = state.taskContext;
  const evidence = [createFixtureSourceEvidence({ revisionDigest: state.repositoryRevisionDigest })];
  const snapshot = role === 'reviewer' ? buildReviewerSnapshot(task, DIFF, evidence, state.repositoryRevisionDigest, { runId, expectedTaskStateVersion: state.stateVersion }) : { state, evidence };
  const request = createTestProviderRequest({ ...draft, contextDigest: computeContextDigest(snapshot.state, snapshot.evidence) });
  const budgetRefs = ['task-tokens', 'task-cost', 'run-tokens', 'run-cost', ...(role === 'reviewer' ? ['task-iteration', 'run-iteration'] : [])].map(label => `${label}-${providerRequestId}`);
  const admission = createTestProviderAdmissionContextV02({
    providerRequest: request,
    taskId,
    runId,
    expectedTaskStateVersion: state.stateVersion,
    expectedControlVersion: controlVersion,
    budgetRefs,
  });
  return { state, task, evidence, request, admission };
}

export function openOwner(root: string, taskId: string): DurableStatePortV02 {
  // Restoration deliberately supplies no initialControl and never initializes/seeds the store.
  return new DurableStatePortV02({ store: new DurableStore(root), taskId });
}

export function queryFor(facts: Fixture): InterruptedAttemptQueryV02 {
  return {
    taskId: facts.state.taskId,
    runId: facts.state.runId,
    workspaceId: facts.state.workspaceId,
    claimId: `claim-${facts.request.providerRequestId}`,
    attemptId: `att-claim-${facts.request.providerRequestId}`,
    admission: facts.admission,
  };
}

async function send(message: object): Promise<void> {
  const text = JSON.stringify(message);
  assert.ok(Buffer.byteLength(text) <= 192 * 1024, 'bounded IPC');
  assert.ok(process.send);
  await new Promise<void>((resolve, reject) => process.send?.(message, error => (error ? reject(error) : resolve())));
}

async function runIngress(port: DurableStatePortV02, facts: Fixture, cut: Cut, refuse = false) {
  let fetches = 0;
  let begins = 0;
  let confirmations = 0;
  let outcomes = 0;
  const actor = { adapterIdentity: `provider-hold-${facts.request.role}`, processIncarnation: `provider-hold-pid-${process.pid}`, fencingGeneration: 1 };
  const barrier = async (phase: Cut, usage?: typeof USAGE): Promise<void> => {
    await send({ type: 'barrier', phase, pid: process.pid, fetches, begins, confirmations, outcomes, actor, ...(usage ? { usage } : {}) });
    await new Promise<void>(() => {
      /* Parent kills this process; no self-exit or recovery receipt. */
    });
  };
  const begin = port.beginAttempt.bind(port);
  port.beginAttempt = async (...args) => {
    begins += 1;
    const result = await begin(...args);
    assert.equal(result.attemptId, queryFor(facts).attemptId);
    if (cut === 'R' && !refuse) await barrier('R');
    return result;
  };
  const confirm = port.confirmDispatch.bind(port);
  port.confirmDispatch = async request => {
    confirmations += 1;
    const result = await confirm(request);
    assert.equal(result.outcome, 'dispatched');
    if (cut === 'D' && !refuse) await barrier('D');
    return result;
  };
  const record = port.recordOutcome.bind(port);
  port.recordOutcome = async receipt => {
    outcomes += 1;
    assert.equal(outcomes, 1);
    const observation = await port.readInterruptedAttempt(queryFor(facts));
    assert.ok(observation);
    assert.equal(observation.outcome.status, 'no-outcome');
    const validated = validateProviderRequestOutcomeReceiptV02(receipt, {
      trustedAdmission: facts.admission,
      trustedClaim: observation.claim,
      trustedAttempt: observation.attempt,
      currentClaimStatus: 'dispatched',
      currentTaskStateVersion: observation.task.stateVersion,
      currentControlVersion: observation.control.controlVersion,
      currentEpoch: observation.control.epoch,
    });
    assert.equal(validated.ok, true);
    assert.equal(receipt.subjectKind, 'provider-request');
    assert.equal(receipt.outcome, 'observed');
    assert.deepEqual(receipt.proposedEffects.accounting.observedUsage, USAGE);
    assert.equal(receipt.proposedEffects.accounting.disposition, 'settle');
    if (cut === 'U' && !refuse) await barrier('U', USAGE);
    return record(receipt);
  };
  const transport = createDeepSeekTransport({
    endpoint: 'https://api.deepseek.com/anthropic/v1/messages',
    apiKey: 'synthetic-test-only-provider-hold-key',
    pricing: { inputRate: 1, outputRate: 1, cacheRate: 1, overheadRate: 0, denominator: 1 },
    reviewPrompt: { ...DEEPSEEK_REVIEW_PROMPT, maxOutputBytes: 16384, maxResponseBytes: 65536 },
    fetch: async () => {
      fetches += 1;
      assert.equal(refuse, false, 'restoration must never enter transport');
      if (cut === 'D')
        return new Promise<Response>(() => {
          /* Intentionally unresolved controlled response at the dispatch barrier. */
        });
      return new Response(
        JSON.stringify({
          id: 'msg-hold',
          type: 'message',
          role: 'assistant',
          model: 'deepseek-v4.1',
          content: [{ type: 'text', text: facts.request.role === 'reviewer' ? '{"status":"accepted","findings":[]}' : CODER_TEXT }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 100, output_tokens: 25 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    },
  });
  const model = new HostModelPortV02({ transport, statePort: port, executorIdentity: actor, currentExecutorIdentity: () => actor, currentDispatchAuthority: () => true });
  const reviewer = createRuntimeReviewer({ model, resolveRepoDigest: () => facts.state.repositoryRevisionDigest });
  const result =
    facts.request.role === 'reviewer'
      ? await reviewer.review(facts.task, DIFF, facts.evidence, facts.request, facts.admission)
      : await model.propose(facts.state, facts.evidence, facts.request, facts.admission);
  if (refuse) {
    if ('outcome' in result) {
      assert.equal(result.outcome, 'denied');
      assert.match(result.reason ?? '', /^CLAIM_DENIED/);
    } else {
      assert.equal(result.status, 'invalid');
      assert.match(reviewer.lastFailureReason ?? '', /^PROVIDER_DENIED:CLAIM_DENIED/);
    }
    assert.deepEqual({ fetches, begins, confirmations, outcomes }, { fetches: 0, begins: 0, confirmations: 0, outcomes: 0 });
  } else {
    if ('outcome' in result) assert.equal(result.outcome, 'observed');
    else assert.equal(result.status, 'accepted');
    assert.deepEqual({ fetches, begins, confirmations, outcomes }, { fetches: 1, begins: 1, confirmations: 1, outcomes: 1 });
  }
  return { fetches, begins, confirmations, outcomes };
}

async function main(): Promise<void> {
  const [mode, root, roleArg, cutArg, suppliedFacts] = process.argv.slice(2);
  assert.ok(root);
  assert.ok(roleArg === 'coder' || roleArg === 'reviewer');
  assert.ok(cutArg === 'R' || cutArg === 'D' || cutArg === 'U' || cutArg === 'control');
  // Only the parent test supplies this explicit synthetic control fixture; no configuration discovery.
  const facts = suppliedFacts ? (JSON.parse(suppliedFacts) as Fixture) : fixture(roleArg);
  const port = openOwner(root, facts.state.taskId);
  if (mode === 'restore') {
    let first: InterruptedAttemptObservationV02 | undefined;
    for (let owner = 0; owner < 2; owner += 1) {
      const freshOwner = openOwner(root, facts.state.taskId);
      for (let read = 0; read < 2; read += 1) {
        const observed = await freshOwner.readInterruptedAttempt(queryFor(facts));
        assert.ok(observed);
        assert.equal(observed.outcome.status, 'no-outcome');
        assert.equal(await freshOwner.readOpenOutcome(queryFor(facts).attemptId), null);
        if (first) assert.deepEqual(observed, first);
        else first = observed;
      }
    }
    assert.ok(first);
    await runIngress(openOwner(root, facts.state.taskId), facts, 'control', true);
    const fresh = fixture(roleArg, first.task, first.control.controlVersion, true);
    await runIngress(openOwner(root, facts.state.taskId), fresh, 'control', true);
    await send({ type: 'restored', pid: process.pid, observation: first, fresh, fetches: 0 });
  } else {
    assert.equal(mode, 'ingress');
    const counts = await runIngress(port, facts, cutArg);
    await send({ type: 'settled', pid: process.pid, ...counts });
  }
  process.disconnect();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.on('message', () => {
    /* Keep the live IPC barrier referenced until parent termination. */
  });
  // IPC keeps the barrier process live; errors retain their original stack and fail the child.
  main().catch(error => {
    console.error(error);
    process.exitCode = 1;
    process.disconnect();
  });
}
