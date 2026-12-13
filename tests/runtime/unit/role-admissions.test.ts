/** Behavioral checks at the task-bound real-tier admission boundary. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { approvedPlanCoderAdmission } from '../../../src/runtime/real-tier-coder-admission.ts';
import { realTierReviewerAdmission } from '../../../src/runtime/real-tier-reviewer-admission.ts';
import { buildRoleAdmission, createRealTierAdmissions } from '../../../src/runtime/real-tier-admissions.ts';
import { seedStatePortV02 } from '../fixtures/state-port-v02-seed.ts';
import { POLICY, TASK, TEST_DIFF, createFixture, makeAssembly, makeTaskState, tokenLedgersWith } from '../support/uc03/real-tier-admission-fixture.ts';

test('coder admission refuses evidence supplied for another task without changing the owner', async () => {
  const state = makeTaskState('Patch', tokenLedgersWith(1500));
  const fixture = await createFixture(state);
  const before = await fixture.port.readVerificationAuthoritySnapshot(TASK.taskId);
  const result = await approvedPlanCoderAdmission(makeAssembly(), TASK, fixture.port, {
    task: { ...TASK, acceptanceCriteria: ['a different task contract'] },
    state,
    purpose: 'propose-patch',
    evidence: [],
  });
  assert.equal(result, undefined);
  assert.deepEqual(await fixture.port.loadTask(TASK.taskId), state);
  assert.deepEqual(await fixture.port.readVerificationAuthoritySnapshot(TASK.taskId), before);
});

for (const role of ['coder', 'reviewer'] as const) {
  test(`${role} preserves the baseline receipt, policy identity and role budget references`, async () => {
    const state = makeTaskState(role === 'coder' ? 'Patch' : 'Review', tokenLedgersWith(1500));
    const fixture = await createFixture(state);
    const admission =
      role === 'coder'
        ? await createRealTierAdmissions(makeAssembly(), TASK, fixture.port).coderAdmission({ task: TASK, state, purpose: 'propose-patch', evidence: [] })
        : await realTierReviewerAdmission(makeAssembly(), TASK, fixture.port, { task: TASK, state, diff: TEST_DIFF, evidence: [] });
    assert.ok(admission);
    assert.equal(admission.request.role, role);
    assert.equal(admission.request.purpose, role === 'coder' ? 'propose-patch' : 'final-review');
    assert.deepEqual([admission.request.maxInputTokens, admission.request.maxOutputTokens, admission.request.maxBillableTokens, admission.request.maxCostUsd], [750, 750, 1500, 0.000003]);
    assert.equal(admission.context.expectedEpoch, 1);
    assert.equal(admission.context.expectedControlVersion, 2);
    assert.equal(admission.context.providerIdentity.issuerKeyRef, POLICY.issuerKeyRef);
    assert.equal(admission.context.providerAdmissionReceipt.role, role);
    assert.equal(admission.context.providerAdmissionReceipt.receiptDigest, admission.trustedContext.providerAdmissionReceiptDigest);
    assert.deepEqual(
      admission.context.budgetRefs.map(ref => ref.replace(`-${admission.request.providerRequestId}`, '')),
      role === 'coder' ? ['task-tokens', 'task-cost', 'run-tokens', 'run-cost'] : ['task-tokens', 'task-cost', 'run-tokens', 'run-cost', 'task-iteration'],
    );
    assert.equal(admission.context.finiteBounds.maxReviewerIterations, role === 'reviewer' ? 2 : undefined);
    assert.deepEqual(await fixture.port.loadTask(TASK.taskId), state);
    assert.equal((await fixture.port.readVerificationAuthoritySnapshot(TASK.taskId))?.activeClaimId, null);
    const prepared = await buildRoleAdmission(TASK, fixture.port, { role, state, purpose: 'propose-patch' });
    assert.ok(prepared.ok);
    const swapped = { ...admission.request, role: role === 'coder' ? ('reviewer' as const) : ('coder' as const) };
    const { maxReviewerIterations, ...limits } = admission.context.finiteBounds;
    const bounds = maxReviewerIterations === undefined ? limits : { ...limits, maxReviewerIterations };
    assert.deepEqual(await prepared.admitProvider(makeAssembly(), swapped, bounds), { ok: false, reason: 'provider-admission-refused' });
    const head = fixture.port.readControlHead(TASK.taskId);
    assert.ok(head);
    await seedStatePortV02(fixture.store, TASK.taskId, [{ record: { kind: 'control' }, value: { ...head, epoch: head.epoch + 1 } }]);
    assert.equal(await prepared.isCurrent(), false);
    assert.deepEqual(await prepared.admitProvider(makeAssembly(), admission.request, bounds), { ok: false, reason: 'owner-changed' });
    assert.deepEqual(await fixture.port.loadTask(TASK.taskId), state);
  });
}

test('reviewer refuses a swapped task contract without a receipt', async () => {
  const state = makeTaskState('Review', tokenLedgersWith(1500));
  const fixture = await createFixture(state);
  assert.equal(await realTierReviewerAdmission(makeAssembly(), TASK, fixture.port, { task: { ...TASK, taskId: 'another-task' }, state, diff: TEST_DIFF, evidence: [] }), undefined);
  assert.deepEqual(await fixture.port.loadTask(TASK.taskId), state);
});

test('returned role facts cannot rewrite the captured owner or approved plan', async () => {
  const state = makeTaskState('Patch', tokenLedgersWith(1500));
  const fixture = await createFixture(state);
  const prepared = await buildRoleAdmission(TASK, fixture.port, { role: 'coder', state, purpose: 'propose-patch' });
  assert.ok(prepared.ok);
  Object.assign(prepared.owner.policyIdentity, { configId: 'caller-config' });
  Object.assign(prepared.plan, { strategyDigest: 'caller-plan' });
  const facts = prepared.facts('propose-patch', 'test-action');
  assert.equal(facts.policyIdentity.configId, POLICY.configId);
  assert.ok(state.plan);
  assert.equal(facts.plan?.binding.strategyDigest, state.plan.strategyDigest);
  assert.equal(await prepared.isCurrent(), true);
});

test('role selection refuses unknown roles, wrong nodes and coder purposes', async () => {
  const state = makeTaskState('Patch', tokenLedgersWith(1500));
  const fixture = await createFixture(state);
  const requests = [
    { role: 'unknown', state },
    { role: 'reviewer', state },
    { role: 'verify', state },
    { role: 'coder', state, purpose: 'final-review' },
    { role: 'coder', state, purpose: 'propose-plan' },
  ];
  for (const request of requests) {
    // Unknown-role input deliberately crosses the runtime boundary despite the static role union.
    const result = await buildRoleAdmission(TASK, fixture.port, request as Parameters<typeof buildRoleAdmission>[2]);
    assert.deepEqual(result, { ok: false, reason: 'task-state-invalid' });
  }
  assert.deepEqual(await fixture.port.loadTask(TASK.taskId), state);
  assert.equal((await fixture.port.readVerificationAuthoritySnapshot(TASK.taskId))?.activeClaimId, null);
});

test('every role refuses an unavailable owner or a plan substituted at the same state version', async () => {
  for (const role of ['coder', 'reviewer', 'patch', 'verify', 'command', 'consequential'] as const) {
    const state = makeTaskState(role === 'reviewer' ? 'Review' : role === 'verify' ? 'Verify' : 'Patch', tokenLedgersWith(1500));
    const fixture = await createFixture(state);
    const request = { role, state, purpose: 'propose-patch' };
    assert.ok(state.plan);
    const wrongPlan = { ...state, plan: { ...state.plan, strategy: 'a different plan' } };
    assert.deepEqual(await buildRoleAdmission(TASK, fixture.port, { ...request, state: wrongPlan }), { ok: false, reason: 'owner-unavailable' }, `${role}: wrong plan`);
    await fixture.port.setTaskControl(TASK.taskId, 'paused', 'role-owner-test');
    assert.deepEqual(await buildRoleAdmission(TASK, fixture.port, request), { ok: false, reason: 'owner-unavailable' }, `${role}: unavailable owner`);
    assert.deepEqual(await fixture.port.loadTask(TASK.taskId), state);
  }
});

test('verify binds the exact check and refuses owner drift during measured view admission', async () => {
  const state = makeTaskState('Verify', tokenLedgersWith(1500));
  const fixture = await createFixture(state);
  const assembly = makeAssembly();
  assembly.workspaceManager.within = <T>(_id: string, _kind: string, _op: unknown, execute: () => Promise<T>): Promise<T> => execute();
  const check = TASK.requiredChecks[0];
  assert.ok(check);
  const action = { actionId: 'verify-role-test', kind: 'run_command' as const, executable: check.executable, argv: check.argv, workingDirectory: 'tests', purpose: check.purpose };
  const admissions = createRealTierAdmissions(assembly, TASK, fixture.port);
  const result = await admissions.admissionContextForVerifyCheck({ check, action, currentState: state });
  assert.ok(result);
  assert.equal(result.expectedEpoch, 1);
  assert.equal(result.policyEvaluationReceipt.result, 'ALLOWED');
  assert.deepEqual(
    result.reservationRefs,
    ['task', 'run'].flatMap(scope => ['timeoutMs', 'maxOutputBytes', 'maxCpuSeconds', 'maxMemoryBytes', 'maxProcessCount'].map(kind => `${scope}-${kind}-verify-role-test`)),
  );
  assert.equal(await admissions.admissionContextForVerifyCheck({ check: { ...check, checkId: 'swapped-check' }, action, currentState: state }), undefined);
  assert.equal(await admissions.admissionContextForVerifyCheck({ check, action: { ...action, argv: ['tests/unapproved.py'] }, currentState: state }), undefined);
  const admitView = assembly.workspaceManager.admitMeasuredCommandView.bind(assembly.workspaceManager);
  let views = 0;
  assembly.workspaceManager.admitMeasuredCommandView = async input => {
    const view = await admitView(input);
    if (++views === 2) await fixture.port.setTaskControl(TASK.taskId, 'paused', 'view-owner-drift');
    return view;
  };
  assert.equal(await admissions.admissionContextForVerifyCheck({ check, action, currentState: state }), undefined);
  assert.deepEqual(await fixture.port.loadTask(TASK.taskId), state);
  assert.equal((await fixture.port.readVerificationAuthoritySnapshot(TASK.taskId))?.activeClaimId, null);
});
