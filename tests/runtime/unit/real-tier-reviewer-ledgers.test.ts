import { seedStatePortV02 } from '../fixtures/state-port-v02-seed.ts';
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { TaskState } from '../../../src/contracts/foundation/uc03.ts';
import { HostModelPortV02 } from '../../../src/foundation/model-v02.ts';
import { buildReviewerSnapshot } from '../../../src/foundation/reviewer.ts';
import { realTierReviewerAdmission } from '../../../src/runtime/real-tier-reviewer-admission.ts';
import { DECISION_ID, TASK, TEST_DIFF, createFixture, makeAssembly, makeTaskState as makeFixtureTaskState, tokenLedgersWith } from '../support/uc03/real-tier-admission-fixture.ts';

// These controls exercise the owner claim as well as admission; its approved plan must be active.
const makeTaskState = (...args: Parameters<typeof makeFixtureTaskState>): TaskState => ({ ...makeFixtureTaskState(...args), activeDecisionId: DECISION_ID });

const missingCases = [
  ['task', 'tokens', 'task-token-ledger-missing'],
  ['run', 'tokens', 'run-token-ledger-missing'],
  ['task', 'cost', 'task-cost-ledger-missing'],
  ['run', 'cost', 'run-cost-ledger-missing'],
  ['task', 'iteration', 'reviewer-iteration-ledger-missing'],
] as const;

async function observe(t: TestContext, state: TaskState, requestState = state, report = true) {
  const f = await createFixture(state);
  const claim = t.mock.method(f.port, 'claim');
  const begin = t.mock.method(f.port, 'beginAttempt');
  const outcome = t.mock.method(f.port, 'recordOutcome');
  const journal = structuredClone(f.port.getJournalSnapshot(TASK.taskId));
  const authority = await f.port.readVerificationAuthoritySnapshot(TASK.taskId);
  let transports = 0;
  const actor = { adapterIdentity: 'ledger-test', processIncarnation: 'ledger-test-1', fencingGeneration: 1 };
  const model = new HostModelPortV02({
    statePort: f.port,
    executorIdentity: actor,
    currentExecutorIdentity: () => actor,
    transport: {
      execute: async () => {
        transports++;
        return {};
      },
    },
  });
  const downstream = t.mock.method(model, 'propose');
  const reasons: string[] = [];
  const admission = await realTierReviewerAdmission(makeAssembly(), TASK, f.port, {
    task: TASK,
    state: requestState,
    diff: TEST_DIFF,
    evidence: [],
    ...(report ? { reportRefusal: (reason: string) => reasons.push(reason) } : {}),
  });
  if (admission) {
    const snapshot = buildReviewerSnapshot(TASK, TEST_DIFF.diff, [], state.repositoryRevisionDigest, { runId: state.runId, expectedTaskStateVersion: state.stateVersion });
    await model.propose(snapshot.state, snapshot.evidence, admission.request, admission.context);
  }
  assert.equal(claim.mock.callCount(), 0);
  assert.equal(begin.mock.callCount(), 0);
  assert.equal(outcome.mock.callCount(), 0);
  assert.equal(transports, 0);
  assert.equal(downstream.mock.callCount(), 0);
  assert.deepEqual(await f.port.loadTask(TASK.taskId), state);
  assert.deepEqual(f.port.getJournalSnapshot(TASK.taskId), journal);
  assert.deepEqual(await f.port.readVerificationAuthoritySnapshot(TASK.taskId), authority);
  return { admission, reasons };
}

for (const [scope, kind, reason] of missingCases) {
  test(`missing ${scope} ${kind} refuses before claim or transport with unchanged owner state`, async t => {
    const state = makeTaskState(
      'Review',
      tokenLedgersWith(1500).filter(l => !(l.scope === scope && l.kind === kind)),
    );
    const result = await observe(t, state);
    assert.equal(result.admission, undefined);
    assert.deepEqual(result.reasons, [reason]);
  });
  test(`missing ${scope} ${kind} still refuses without a callback`, async t => {
    const state = makeTaskState(
      'Review',
      tokenLedgersWith(1500).filter(l => !(l.scope === scope && l.kind === kind)),
    );
    assert.equal((await observe(t, state, state, false)).admission, undefined);
  });
}

test('presence checks use authoritative ledgers rather than the supplied complete snapshot', async t => {
  const complete = makeTaskState('Review', tokenLedgersWith(1500));
  const state = { ...complete, budgetLedgers: complete.budgetLedgers?.filter(l => !(l.scope === 'run' && l.kind === 'cost')) };
  const result = await observe(t, state, complete);
  assert.equal(result.admission, undefined);
  assert.deepEqual(result.reasons, ['run-cost-ledger-missing']);
});

test('a run iteration ledger cannot replace the mandatory task iteration', async t => {
  const state = makeTaskState(
    'Review',
    tokenLedgersWith(1500).map(l => (l.kind === 'iteration' ? { ...l, scope: 'run' } : l)),
  );
  assert.deepEqual((await observe(t, state)).reasons, ['reviewer-iteration-ledger-missing']);
});

test('empty ledgers refuse the mandatory task iteration first', async t => {
  assert.deepEqual((await observe(t, makeTaskState('Review', []))).reasons, ['reviewer-iteration-ledger-missing']);
});

test('foreign task identity precedes missing-ledger attribution', async t => {
  const state = makeTaskState('Review', []);
  assert.deepEqual((await observe(t, state, { ...state, taskId: 'foreign-task' })).reasons, ['task-state-invalid']);
});

test('missing-ledger callback exceptions propagate without owner effects', async () => {
  const state = makeTaskState('Review', []);
  const f = await createFixture(state);
  const journal = structuredClone(f.port.getJournalSnapshot(TASK.taskId));
  const failure = new Error('observer failure');
  await assert.rejects(
    async () =>
      realTierReviewerAdmission(makeAssembly(), TASK, f.port, {
        task: TASK,
        state,
        diff: TEST_DIFF,
        evidence: [],
        reportRefusal: () => {
          throw failure;
        },
      }),
    error => error === failure,
  );
  assert.deepEqual(await f.port.loadTask(TASK.taskId), state);
  assert.deepEqual(f.port.getJournalSnapshot(TASK.taskId), journal);
});

for (const iterationKind of ['iteration', 'review_iteration'] as const)
  test(`complete ledgers with task ${iterationKind} and no run iteration reserve and settle observed usage`, async () => {
    const ledgers = tokenLedgersWith(1500).map(l => (l.kind === 'iteration' ? { ...l, kind: iterationKind } : l));
    const state = makeTaskState('Review', ledgers);
    const f = await createFixture(state);
    const reasons: string[] = [];
    const admission = await realTierReviewerAdmission(makeAssembly(), TASK, f.port, {
      task: TASK,
      state,
      diff: TEST_DIFF,
      evidence: [],
      reportRefusal: reason => reasons.push(reason),
    });
    assert.ok(admission);
    assert.deepEqual(reasons, []);
    assert.equal(admission.request.maxInputTokens, 750);
    assert.equal(admission.request.maxOutputTokens, 750);
    assert.equal(admission.request.maxBillableTokens, 1500);
    assert.equal(admission.context.budgetRefs.length, 5);
    assert.equal(admission.context.finiteBounds.maxReviewerIterations, 2);
    const observedCostUsd = admission.request.maxCostUsd / 2;
    let calls = 0;
    const actor = { adapterIdentity: 'ledger-control', processIncarnation: 'ledger-control-1', fencingGeneration: 1 };
    const model = new HostModelPortV02({
      statePort: f.port,
      executorIdentity: actor,
      currentExecutorIdentity: () => actor,
      transport: {
        execute: async () => {
          calls++;
          const entry = await f.port.loadTask(TASK.taskId);
          assert.ok(entry?.budgetLedgers);
          for (const row of entry.budgetLedgers.filter(l => l.kind === 'tokens' || l.kind === 'cost')) {
            assert.equal(row.reservations.length, 1);
            assert.equal(row.reservations[0]?.amount, row.kind === 'tokens' ? 1500 : admission.request.maxCostUsd);
          }
          assert.equal(entry.budgetLedgers.find(l => l.kind === iterationKind)?.consumed, 1);
          return { proposal: { proposalId: 'review-ledger-control', content: 'accepted' }, observedUsage: { inputTokens: 12, outputTokens: 4, billableTokens: 16, costUsd: observedCostUsd } };
        },
      },
    });
    const snapshot = buildReviewerSnapshot(TASK, TEST_DIFF.diff, [], state.repositoryRevisionDigest, { runId: state.runId, expectedTaskStateVersion: state.stateVersion });
    const result = await model.propose(snapshot.state, snapshot.evidence, admission.request, admission.context);
    assert.equal(result.outcome, 'observed', JSON.stringify(result));
    assert.equal(calls, 1);
    const after = await f.port.loadTask(TASK.taskId);
    assert.ok(after?.budgetLedgers);
    for (const row of after.budgetLedgers) {
      assert.deepEqual(row.reservations, []);
      const before = ledgers.find(l => l.scope === row.scope && l.kind === row.kind);
      assert.ok(before);
      if (row.kind === 'tokens') assert.equal(row.consumed, before.consumed + 16);
      if (row.kind === 'cost') assert.equal(row.consumed, before.consumed + observedCostUsd);
      if (row.kind === iterationKind) assert.equal(row.consumed, 1);
    }
    assert.equal((await f.port.readVerificationAuthoritySnapshot(TASK.taskId))?.activeClaimId, null);
  });

for (const [kind, reason] of [
  ['tokens', 'token-budget-unavailable'],
  ['cost', 'cost-budget-unavailable'],
  ['iteration', 'reviewer-iteration-unavailable'],
] as const)
  test(`complete but exhausted ${kind} retains its existing refusal`, async t => {
    const state = makeTaskState(
      'Review',
      tokenLedgersWith(1500).map(l => (l.kind === kind ? { ...l, consumed: l.limit } : l)),
    );
    assert.deepEqual((await observe(t, state)).reasons, [reason]);
  });

test('iteration exhaustion precedes missing tokens, and token exhaustion precedes missing cost', async t => {
  const iteration = tokenLedgersWith(1500)
    .filter(l => !(l.scope === 'task' && l.kind === 'tokens'))
    .map(l => (l.kind === 'iteration' ? { ...l, consumed: l.limit } : l));
  assert.deepEqual((await observe(t, makeTaskState('Review', iteration))).reasons, ['reviewer-iteration-unavailable']);
  const tokens = tokenLedgersWith(0).filter(l => !(l.scope === 'task' && l.kind === 'cost'));
  assert.deepEqual((await observe(t, makeTaskState('Review', tokens))).reasons, ['token-budget-unavailable']);
});

for (const scenario of ['dual-task-iteration', 'optional-run-iteration', 'later-missing-ledger', 'later-paused-owner'] as const)
  test(`${scenario} retains neutral owner denial without inferred missing-ledger diagnostics`, async () => {
    const ledgers = tokenLedgersWith(1500);
    const iteration = ledgers.find(l => l.kind === 'iteration');
    assert.ok(iteration);
    if (scenario === 'dual-task-iteration') ledgers.push({ ...iteration, kind: 'review_iteration' });
    if (scenario === 'optional-run-iteration') ledgers.push({ ...iteration, scope: 'run' });
    const state = makeTaskState('Review', ledgers);
    const f = await createFixture(state);
    const reasons: string[] = [];
    const admission = await realTierReviewerAdmission(makeAssembly(), TASK, f.port, {
      task: TASK,
      state,
      diff: TEST_DIFF,
      evidence: [],
      reportRefusal: reason => reasons.push(reason),
    });
    assert.ok(admission);
    if (scenario === 'later-missing-ledger')
      await seedStatePortV02(f.store, TASK.taskId, [{ record: { kind: 'task' }, value: { ...state, budgetLedgers: ledgers.filter(l => !(l.scope === 'run' && l.kind === 'tokens')) } }]);
    if (scenario === 'later-paused-owner') await f.port.setTaskControl(TASK.taskId, 'paused', 'ledger-control');
    const before = await f.port.loadTask(TASK.taskId);
    const journal = structuredClone(f.port.getJournalSnapshot(TASK.taskId));
    let calls = 0;
    const actor = { adapterIdentity: 'ledger-denial', processIncarnation: 'ledger-denial-1', fencingGeneration: 1 };
    const model = new HostModelPortV02({
      statePort: f.port,
      executorIdentity: actor,
      currentExecutorIdentity: () => actor,
      transport: {
        execute: async () => {
          calls++;
          return {};
        },
      },
    });
    const snapshot = buildReviewerSnapshot(TASK, TEST_DIFF.diff, [], state.repositoryRevisionDigest, { runId: state.runId, expectedTaskStateVersion: state.stateVersion });
    const result = await model.propose(snapshot.state, snapshot.evidence, admission.request, admission.context);
    assert.equal(result.outcome, 'denied', JSON.stringify(result));
    assert.equal(result.reason, 'CLAIM_DENIED: Mismatched provider claim');
    assert.deepEqual(reasons, []);
    assert.equal(calls, 0);
    assert.deepEqual(await f.port.loadTask(TASK.taskId), before);
    assert.deepEqual(f.port.getJournalSnapshot(TASK.taskId), journal);
  });
