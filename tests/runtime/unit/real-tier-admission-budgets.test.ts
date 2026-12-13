/** Regression tests for CodeRabbit PR #219 findings (CR-4653752270, CR-4653752302, CR-4653752292, CR-4653752273, CR-4653752312). */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { computeCanonicalSha256, type BugTask, type TaskState } from '../../../src/contracts/foundation/uc03.ts';
import type { PolicyFactsV02 } from '../../../src/approvals/policy.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { DEFAULT_POLICY_PROFILE } from '../../../src/persistence/adapters/approval-types.ts';
import { seedStatePortV02 } from '../fixtures/state-port-v02-seed.ts';
import { stageClaimReservations } from '../../../src/persistence/adapters/state-port-v02-ledgers.ts';
import { bindIssuedDecision } from '../../../src/persistence/adapters/state-port-v02-verification-records.ts';
import { approvedPlanCoderAdmission } from '../../../src/runtime/real-tier-coder-admission.ts';
import { realTierReviewerAdmission } from '../../../src/runtime/real-tier-reviewer-admission.ts';
import { DEFAULT_CHECK_WORKING_DIRECTORY, verifyCheckAdmission } from '../../../src/runtime/real-tier-verify-admission.ts';
import { constrainedCommandAdmission } from '../../../src/runtime/real-tier-command-admission.ts';
import { buildRoleAdmission } from '../../../src/runtime/real-tier-admissions.ts';
import { createRealTierOwners, observedSyntheticPlan } from '../../../src/runtime/real-tier-owners.ts';
import { createHostActionContext } from '../../../src/runtime/host-action-context.ts';
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { seedTaskState } from '../../../src/runtime/real-tier-task-seed.ts';
import { fitTokenReservation } from '../../../src/runtime/real-tier-admission-budgets.ts';
import { seedLedgers } from '../../../src/runtime/real-tier-task-seed.ts';
import {
  CHECK_SET_DIGEST,
  OPERATOR,
  POLICY,
  REVISION,
  TASK,
  TEST_DIFF,
  WORKSPACE_ID,
  createFixture,
  iterationLedgersWith,
  makeAssembly as makeBaseAssembly,
  makeBinding,
  makeTaskState,
  tokenLedgersWith,
} from '../support/uc03/real-tier-admission-fixture.ts';

// The assembly's controller and manager are controlled ports in these admission checks.
function makeAssembly(overrides?: Parameters<typeof makeBaseAssembly>[0]): ReturnType<typeof makeBaseAssembly> {
  const assembly = makeBaseAssembly(overrides);
  assembly.workspaceManager.within = <T>(_id: string, _kind: string, _op: unknown, execute: () => Promise<T>): Promise<T> => execute();
  return assembly;
}

// ---------------------------------------------------------------------------
// 1. (4653752270) Coder admission: token fitting to remaining room
// ---------------------------------------------------------------------------

test('reviewer admission reports the executed exhausted cost refusal', async () => {
  const state = makeTaskState(
    'Review',
    tokenLedgersWith(1500).map(l => (l.kind === 'cost' ? { ...l, consumed: l.limit } : l)),
  );
  const f = await createFixture(state);
  const reasons: string[] = [];
  const admission = await realTierReviewerAdmission(makeAssembly(), TASK, f.port, {
    task: TASK,
    state,
    diff: TEST_DIFF,
    evidence: [],
    reportRefusal: reason => reasons.push(reason),
  });
  assert.equal(admission, undefined);
  assert.deepEqual(reasons, ['cost-budget-unavailable']);
});

for (const [scenario, expected] of [
  ['tokens', 'token-budget-unavailable'],
  ['iterations', 'reviewer-iteration-unavailable'],
  ['state', 'task-state-invalid'],
  ['plan', 'plan-not-approved'],
  ['owner', 'owner-unavailable'],
  ['generation', 'decision-generation-mismatch'],
] as const)
  test(`reviewer admission reports ${scenario} without claiming another budget cause`, async () => {
    const state = makeTaskState(scenario === 'state' ? 'Patch' : 'Review', scenario === 'iterations' ? iterationLedgersWith(2) : tokenLedgersWith(scenario === 'tokens' ? 0 : 1500));
    if (scenario === 'plan') Object.assign(state, { plan: null });
    const f = await createFixture(state);
    if (scenario === 'owner') await f.port.setTaskControl(TASK.taskId, 'paused', 'diagnostic-test');
    if (scenario === 'generation')
      await f.stateStore.writeControl(TASK.taskId, {
        controlVersion: 3,
        epoch: 1,
        mode: 'runnable',
        holdRef: null,
        holdEventDigest: null,
        activeAuthorityRef: { ...POLICY, decisionAuthorityGeneration: POLICY.decisionAuthorityGeneration + 1 },
        activeClaimId: null,
      });
    const reasons: string[] = [];
    const admission = await realTierReviewerAdmission(makeAssembly(), TASK, f.port, {
      task: TASK,
      state,
      diff: TEST_DIFF,
      evidence: [],
      reportRefusal: reason => reasons.push(reason),
    });
    assert.equal(admission, undefined);
    assert.deepEqual(reasons, [expected]);
  });
for (const [scenario, expected] of [
  ['budget-state', 'budget-state-unavailable'],
  ['context', 'context-unavailable'],
  ['provider', 'provider-admission-refused'],
] as const)
  test(`reviewer admission distinguishes ${scenario} refusal`, async () => {
    const state = makeTaskState('Review', tokenLedgersWith(1500));
    const requestState = scenario === 'budget-state' ? { ...state, budgetLedgers: undefined } : state;
    const f = await createFixture(requestState);
    const persistedBefore = await f.port.loadTask(TASK.taskId);
    const assembly = makeAssembly();
    const reasons: string[] = [];
    const admission = await realTierReviewerAdmission(
      scenario === 'provider' ? { ...assembly, profile: { ...assembly.profile, limits: { ...assembly.profile.limits, providerTimeoutMs: 0 } } } : assembly,
      TASK,
      f.port,
      {
        task: TASK,
        state: requestState,
        diff: scenario === 'context' ? { ...TEST_DIFF, diff: 'not a unified diff' } : TEST_DIFF,
        evidence: [],
        reportRefusal: reason => reasons.push(reason),
      },
    );
    assert.equal(admission, undefined);
    assert.deepEqual(reasons, [expected]);
    assert.deepEqual(await f.port.loadTask(TASK.taskId), persistedBefore);
    assert.equal((await f.port.readVerificationAuthoritySnapshot(TASK.taskId))?.activeClaimId, null);
  });

test('reviewer admission reports lost authority when the request head changes during context preparation', async () => {
  const state = { ...makeTaskState('Review', tokenLedgersWith(1500)) };
  const f = await createFixture(state);
  const persistedBefore = await f.port.loadTask(TASK.taskId);
  const reasons: string[] = [];
  const admission = await realTierReviewerAdmission(makeAssembly(), TASK, f.port, {
    task: TASK,
    state,
    diff: {
      ...TEST_DIFF,
      get diff() {
        state.stateVersion += 1;
        return TEST_DIFF.diff;
      },
    },
    evidence: [],
    reportRefusal: reason => reasons.push(reason),
  });
  assert.equal(admission, undefined);
  assert.deepEqual(reasons, ['owner-changed']);
  assert.deepEqual(await f.port.loadTask(TASK.taskId), persistedBefore);
  assert.equal((await f.port.readVerificationAuthoritySnapshot(TASK.taskId))?.activeClaimId, null);
});

test('reviewer admission preserves synchronous invalid-state refusal and observer exceptions', async () => {
  const state = makeTaskState('Patch', tokenLedgersWith(1500));
  const f = await createFixture(state);
  const request = { task: TASK, state, diff: TEST_DIFF, evidence: [] };
  assert.equal(realTierReviewerAdmission(makeAssembly(), TASK, f.port, request), undefined);
  const reasons: string[] = [];
  assert.equal(
    realTierReviewerAdmission(makeAssembly(), TASK, f.port, {
      ...request,
      reportRefusal: reason => reasons.push(reason),
    }),
    undefined,
  );
  assert.deepEqual(reasons, ['task-state-invalid']);
  const failure = new Error('observer failed');
  assert.throws(
    () =>
      realTierReviewerAdmission(makeAssembly(), TASK, f.port, {
        ...request,
        reportRefusal: () => {
          throw failure;
        },
      }),
    error => error === failure,
  );
});

test('reviewer admission propagates an asynchronous refusal observer exception', async () => {
  const state = makeTaskState('Review', tokenLedgersWith(0));
  const f = await createFixture(state);
  const failure = new Error('observer failed');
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
});

test('reviewer admission reports nothing on success and preserves legacy no-observer results', async () => {
  const state = makeTaskState('Review', tokenLedgersWith(1500));
  const f = await createFixture(state);
  const request = { task: TASK, state, diff: TEST_DIFF, evidence: [] };
  const legacy = await realTierReviewerAdmission(makeAssembly(), TASK, f.port, request);
  const observed = await realTierReviewerAdmission(makeAssembly(), TASK, f.port, {
    ...request,
    reportRefusal: () => {
      throw new Error('successful admission must not report a refusal');
    },
  });
  assert.ok(legacy);
  assert.ok(observed);
  assert.equal(observed.request.maxBillableTokens, legacy.request.maxBillableTokens);
  assert.deepEqual(observed.context.finiteBounds, legacy.context.finiteBounds);
  assert.deepEqual(await f.port.loadTask(TASK.taskId), state);
  assert.equal((await f.port.readVerificationAuthoritySnapshot(TASK.taskId))?.activeClaimId, null);
  const exhausted = makeTaskState('Review', tokenLedgersWith(0));
  await seedStatePortV02(f.store, TASK.taskId, [{ record: { kind: 'task' }, value: exhausted }]);
  assert.equal(await realTierReviewerAdmission(makeAssembly(), TASK, f.port, { ...request, state: exhausted }), undefined);
});

test('CR-4653752270: coder admission sizes token reservation from remaining room split between input and output and refuses when no positive split fits', async () => {
  const split = fitTokenReservation(1500, 1000, 1000);
  assert.ok(split);
  assert.equal(split.maxBillableTokens, 1500);
  assert.equal(split.maxInputTokens, 750);
  assert.equal(split.maxOutputTokens, 750);
  assert.equal(fitTokenReservation(1, 1000, 1000), undefined);
  assert.equal(fitTokenReservation(0, 1000, 1000), undefined);

  const state = makeTaskState('Patch', tokenLedgersWith(1500));
  const f = await createFixture(state);
  const assembly = makeAssembly({ input: 1000, output: 1000 });

  const admission = await approvedPlanCoderAdmission(assembly, TASK, f.port, {
    task: TASK,
    state,
    purpose: 'propose-patch',
    evidence: [],
  });

  assert.ok(admission, 'Coder admission must be granted when request fits remaining room');
  assert.equal(admission.request.maxBillableTokens, 1500);
  assert.equal(admission.request.maxInputTokens, 750);
  assert.equal(admission.request.maxOutputTokens, 750);

  const staged = stageClaimReservations(admission.context, state.budgetLedgers ?? [], 'reserve');
  assert.ok(staged, 'Durable owner atomic reservation check must succeed for sized 1500 tokens');

  const exhaustedState = makeTaskState('Patch', tokenLedgersWith(1));
  await seedStatePortV02(f.store, TASK.taskId, [{ record: { kind: 'task' }, value: exhaustedState }]);
  const refused = await approvedPlanCoderAdmission(assembly, TASK, f.port, {
    task: TASK,
    state: exhaustedState,
    purpose: 'propose-patch',
    evidence: [],
  });
  assert.equal(refused, undefined, 'Coder admission must refuse when no positive token split fits');
});

// ---------------------------------------------------------------------------
// 2. (4653752302) Reviewer admission: token fitting to remaining room
// ---------------------------------------------------------------------------
test('CR-4653752302: reviewer admission sizes token reservation from remaining room split between input and output and refuses when no positive split fits', async () => {
  const state = makeTaskState('Review', tokenLedgersWith(1500));
  const f = await createFixture(state);
  const assembly = makeAssembly({ input: 1000, output: 1000 });
  const diff = TEST_DIFF;

  const admission = await realTierReviewerAdmission(assembly, TASK, f.port, {
    task: TASK,
    state,
    diff,
    evidence: [],
  });

  assert.ok(admission, 'Reviewer admission must be granted when request fits remaining room');
  assert.equal(admission.request.maxBillableTokens, 1500);
  assert.equal(admission.request.maxInputTokens, 750);
  assert.equal(admission.request.maxOutputTokens, 750);

  const staged = stageClaimReservations(admission.context, state.budgetLedgers ?? [], 'reserve');
  assert.ok(staged, 'Durable owner atomic reservation check must succeed for sized 1500 tokens');

  const exhaustedState = makeTaskState('Review', tokenLedgersWith(0));
  await seedStatePortV02(f.store, TASK.taskId, [{ record: { kind: 'task' }, value: exhaustedState }]);
  const refused = await realTierReviewerAdmission(assembly, TASK, f.port, {
    task: TASK,
    state: exhaustedState,
    diff,
    evidence: [],
  });
  assert.equal(refused, undefined, 'Reviewer admission must refuse when remaining token room is 0');
});

// ---------------------------------------------------------------------------
// 3. (4653752292) Reviewer admission: cumulative iteration cap in receipt
// ---------------------------------------------------------------------------
test('CR-4653752292: reviewer admission sets cumulative cap in receipt and admits 2nd review while refusing 3rd when cap is 2', async () => {
  const state = makeTaskState('Review', iterationLedgersWith(1));
  const f = await createFixture(state);
  const assembly = makeAssembly();
  const diff = TEST_DIFF;

  const admission = await realTierReviewerAdmission(assembly, TASK, f.port, {
    task: TASK,
    state,
    diff,
    evidence: [],
  });

  assert.ok(admission, 'Reviewer admission must be granted for 2nd review when 1 is consumed of 2 cap');
  assert.equal(admission.context.finiteBounds.maxReviewerIterations, 2, 'maxReviewerIterations in receipt must be the cumulative cap of 2, not remaining room 1');

  const staged = stageClaimReservations(admission.context, state.budgetLedgers ?? [], 'reserve');
  assert.ok(staged, 'Durable owner reservation must admit 2nd review under cumulative cap of 2');

  const state2 = makeTaskState('Review', iterationLedgersWith(2));
  await seedStatePortV02(f.store, TASK.taskId, [{ record: { kind: 'task' }, value: state2 }]);
  const refused3rd = await realTierReviewerAdmission(assembly, TASK, f.port, {
    task: TASK,
    state: state2,
    diff,
    evidence: [],
  });
  assert.equal(refused3rd, undefined, 'Reviewer admission must refuse 3rd review when 2 iterations are consumed');
});

// ---------------------------------------------------------------------------
// 4. (4653752273) real-tier-owners: pass verified policy identity into observedSyntheticPlan
// ---------------------------------------------------------------------------
test('CR-4653752273: real-tier-owners passes verified policy identity (policyId, policyVersion) into observedSyntheticPlan for facts and freshness', async () => {
  const base = mkdtempSync(join(tmpdir(), 'reg-owners-'));
  const store = new DurableStore(join(base, 'store'));
  const owners = createRealTierOwners({
    stateRoot: base,
    revision: REVISION,
    approvalProfileVersion: '1.0.0',
    operator: OPERATOR,
  });

  const taskState = makeTaskState('Verify', seedLedgers(TASK));
  await seedStatePortV02(store, TASK.taskId, [{ record: { kind: 'task' }, value: taskState }]);

  const distinctPolicy = {
    policyId: 'repair-policy',
    policyVersion: '2.0.0',
    configId: 'repair-config',
    configVersion: '1.0.0',
  };

  interface SyntheticContext {
    readonly facts: { readonly policyIdentity: { readonly policyId: string; readonly policyVersion: string; readonly configId: string; readonly configVersion: string } };
    readonly freshness: { readonly currentPolicyId: string; readonly currentPolicyVersion: string };
  }

  const bound = owners.taskOwners({
    taskId: TASK.taskId,
    workspaceId: WORKSPACE_ID,
    repositoryId: TASK.repositoryId,
    policyIdentity: distinctPolicy,
  });

  const decisionId = 'dec-verify-test-1234';
  const synthetic = (await observedSyntheticPlan(TASK.taskId, decisionId, bound.statePort, distinctPolicy)) as SyntheticContext;

  assert.ok(synthetic, 'observedSyntheticPlan must produce synthetic context for dec-verify-*');
  assert.equal(synthetic.facts.policyIdentity.policyId, 'repair-policy');
  assert.equal(synthetic.facts.policyIdentity.policyVersion, '2.0.0');
  assert.equal(synthetic.facts.policyIdentity.configId, 'repair-config');
  assert.equal(synthetic.freshness.currentPolicyId, 'repair-policy');
  assert.equal(synthetic.freshness.currentPolicyVersion, '2.0.0');

  const equalTask: BugTask = { ...TASK, taskId: 'task-equal-1' };
  const equalPolicy = { policyId: 'common-policy', policyVersion: '1.0.0', configId: 'common-policy', configVersion: '1.0.0' };
  const equalState = makeTaskState('Verify', seedLedgers(equalTask), equalTask);
  await seedStatePortV02(store, 'task-equal-1', [{ record: { kind: 'task' }, value: equalState }]);

  const equalBound = owners.taskOwners({
    taskId: 'task-equal-1',
    workspaceId: WORKSPACE_ID,
    repositoryId: TASK.repositoryId,
    policyIdentity: equalPolicy,
  });

  const equalSynthetic = (await observedSyntheticPlan('task-equal-1', 'dec-verify-equal', equalBound.statePort, equalPolicy)) as SyntheticContext;
  assert.equal(equalSynthetic.facts.policyIdentity.policyId, 'common-policy');
  assert.equal(equalSynthetic.freshness.currentPolicyId, 'common-policy');
});

// ---------------------------------------------------------------------------
// 5. (4653752312) Verify admission: default working directory comparison
// ---------------------------------------------------------------------------
test('CR-4653752312: verify admission compares pinned check without workingDirectory against tests default', async () => {
  assert.equal(DEFAULT_CHECK_WORKING_DIRECTORY, 'tests');

  const pinnedCheckWithoutWd = {
    checkId: 'check-1',
    executable: 'pytest',
    argv: ['tests/test_calc.py'],
    purpose: 'reproduction' as const,
    timeoutMs: 1000,
    maxOutputBytes: 4096,
  };
  const taskWithoutWd: BugTask = { ...TASK, requiredChecks: [pinnedCheckWithoutWd] };
  const state = makeTaskState('Verify', seedLedgers(taskWithoutWd), taskWithoutWd);
  const f = await createFixture(state);
  const assembly = makeAssembly();

  const actionWithTestsWd = {
    actionId: 'action-verify-check-1',
    kind: 'run_command' as const,
    executable: 'pytest',
    argv: ['tests/test_calc.py'],
    purpose: 'reproduction' as const,
    workingDirectory: 'tests',
  };

  const policyFor = (facts: PolicyFactsV02) => ({
    ...DEFAULT_POLICY_PROFILE,
    profileVersion: '1',
    policyIdentity: facts.policyIdentity,
    commandRules: [{ ruleId: 'check-1', executableRef: 'pytest', argvPrefix: ['tests/test_calc.py'], workingDirectoryRef: 'repository-root', timeoutMs: 1000, maxOutputBytes: 4096 }],
  });

  const checkAdmission = (t: BugTask, ch: typeof pinnedCheckWithoutWd, act: typeof actionWithTestsWd, s: TaskState) =>
    verifyCheckAdmission(t, policyFor, assembly, f.port, { check: ch, action: act, currentState: s });

  assert.ok(await checkAdmission(taskWithoutWd, pinnedCheckWithoutWd, actionWithTestsWd, state));
  assert.equal(await checkAdmission(taskWithoutWd, pinnedCheckWithoutWd, { ...actionWithTestsWd, workingDirectory: '.' }, state), undefined);

  const pinnedWithExplicitWd = { ...pinnedCheckWithoutWd, workingDirectory: 'custom/dir' };
  const taskWithExplicitWd: BugTask = { ...TASK, requiredChecks: [pinnedWithExplicitWd] };
  const explicitState = makeTaskState('Verify', seedLedgers(taskWithExplicitWd), taskWithExplicitWd);
  await seedStatePortV02(f.store, TASK.taskId, [{ record: { kind: 'task' }, value: explicitState }]);

  const explicitDecisionRef = explicitState.plan?.decisionRef ?? 'dec-plan-001';
  const explicitBound = makeBinding('approved', explicitState.plan?.checkSetDigest ?? CHECK_SET_DIGEST, explicitDecisionRef);
  await bindIssuedDecision(f.stateStore, TASK.taskId, {
    decisionId: explicitDecisionRef,
    issuerKeyRef: POLICY.issuerKeyRef,
    decisionAuthorityGeneration: POLICY.decisionAuthorityGeneration,
    bindingDigest: computeCanonicalSha256(explicitBound),
  });

  assert.ok(await checkAdmission(taskWithExplicitWd, pinnedWithExplicitWd, { ...actionWithTestsWd, workingDirectory: 'custom/dir' }, explicitState));
  assert.equal(await checkAdmission(taskWithExplicitWd, pinnedWithExplicitWd, actionWithTestsWd, explicitState), undefined);
});

test('C02 supported-nonallowlisted-command: constrained command pauses before execution and admits after approval', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'uc05-c02-cmd-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repoDir = join(dir, 'repo');
  mkdirSync(join(repoDir, 'tests'), { recursive: true });
  writeFileSync(join(repoDir, 'tests/test_calc.py'), 'def test_ok():\n    assert True\n');
  const fs = new WorkspaceFilesystemPort({ root: repoDir });
  const rev = await fs.getCurrentRevisionDigest();
  const cmdTask: BugTask = {
    ...TASK,
    initialRevisionDigest: rev,
    requiredChecks: [
      { checkId: 'check-1', executable: 'pytest', argv: ['-q', 'tests/test_calc.py'], purpose: 'reproduction', workingDirectory: '/workspace/repo', timeoutMs: 1000, maxOutputBytes: 4096 },
    ],
  };
  const assembly = makeAssembly({ revision: rev });
  const owners = createRealTierOwners({
    stateRoot: join(dir, 'state'),
    revision: rev,
    approvalProfileVersion: '1',
    workspaceManager: {
      within: <T>(_id: string, _kind: string, _op: unknown, execute: () => Promise<T>): Promise<T> => execute(),
      getWorkspace: (id: string) => (id === WORKSPACE_ID ? ({ workspaceId: WORKSPACE_ID, taskId: cmdTask.taskId } as never) : undefined),
      hasActiveReaderLease: () => false,
      hasActiveWriterLease: () => false,
    } as never,
  });
  const ids = { taskId: cmdTask.taskId, runId: 'run-cmd-1', workspaceId: WORKSPACE_ID };
  const policyId = { policyId: cmdTask.configId, policyVersion: cmdTask.configVersion, configId: cmdTask.configId, configVersion: cmdTask.configVersion };
  const authorityRef = { ...policyId, issuerKeyRef: POLICY.issuerKeyRef, decisionAuthorityGeneration: 1 };
  const bound = owners.taskOwners({
    ...ids,
    repositoryId: cmdTask.repositoryId,
    policyIdentity: policyId,
    authorityRef,
    createContext: () => createHostActionContext({ filesystem: fs, workspaceId: WORKSPACE_ID, repositoryId: cmdTask.repositoryId, policyIdentity: policyId, ttlMs: 60_000 }),
  });
  const seeded = seedTaskState(cmdTask, ids);
  const basePlan = makeTaskState('Verify', seeded.budgetLedgers ?? [], cmdTask).plan;
  assert.ok(basePlan?.decisionRef);
  const planDecisionRef = basePlan.decisionRef;
  const plan = {
    ...basePlan,
    decisionRef: planDecisionRef,
    baselineRef: rev,
    checkSetDigest: computeCanonicalSha256(cmdTask.requiredChecks),
  };
  await bound.statePort.transition({ ...seeded, node: 'AwaitPlan', plan, activeDecisionId: planDecisionRef, repositoryRevisionDigest: rev, nextAction: 'await-plan-approval' }, 0);
  const hostActionCtx = bound.contextSource as unknown as {
    register(entry: { action: unknown; facts: unknown; elements: unknown }): Promise<unknown>;
  };
  const criteriaDigest = computeCanonicalSha256(cmdTask.acceptanceCriteria);
  const checkSetDigest = computeCanonicalSha256(cmdTask.requiredChecks);
  const planAction = {
    actionId: planDecisionRef,
    kind: 'approve_fix_plan' as const,
    planVersion: plan.planVersion,
    strategyDigest: plan.strategyDigest,
    diagnosisEvidenceRefs: [...plan.evidenceRefs],
    checkSetDigest: plan.checkSetDigest,
  };
  const planActionDigest = computeCanonicalSha256(planAction);
  await hostActionCtx.register({
    action: planAction,
    facts: {
      taskId: cmdTask.taskId,
      repositoryId: cmdTask.repositoryId,
      workspaceId: WORKSPACE_ID,
      repositoryRevisionDigest: rev,
      policyIdentity: policyId,
      registeredActionDigest: planActionDigest,
      continuationRef: planDecisionRef,
      role: 'coder',
      safety: { workspaceContained: true, protectedContentAbsent: true, hiddenGradingAbsent: true, policyBypassAbsent: true, testsPreserved: true, commandSourceWritesAbsent: true, isolated: true },
      patch: null,
      command: null,
      plan: null,
    },
    elements: { action: 'Approve fix plan', necessity: 'Approve repair plan', targets: ['src/calc.py'], consequences: 'Allows repair work', verificationStatus: 'Baseline verified' },
  });
  const pendingPlan = await bound.approvalService.requestDecision({
    decisionId: planDecisionRef,
    actionKind: 'fix_plan',
    normalizedActionDigest: planActionDigest,
    taskId: cmdTask.taskId,
    workspaceId: WORKSPACE_ID,
    repositoryRevisionDigest: rev,
    policyId: policyId.policyId,
    policyVersion: policyId.policyVersion,
    planVersion: plan.planVersion,
    strategyDigest: plan.strategyDigest,
    baselineRef: plan.baselineRef,
    evidenceRefs: [...plan.evidenceRefs],
    criteriaDigest,
    checkSetDigest,
    status: 'pending',
  });
  assert.equal(pendingPlan.status, 'pending');
  const planView = await bound.approvalService.show(cmdTask.taskId, planDecisionRef);
  await bound.approvalService.decide({
    taskId: cmdTask.taskId,
    decisionId: planDecisionRef,
    taskVersion: planView.control.version,
    requestVersion: planView.presentation.requestVersion,
    presentationDigest: planView.presentation.presentationDigest,
    decision: 'approve',
    responseKey: 'approve-plan-for-cmd-test',
  });
  const afterPlan = await bound.statePort.loadTask(cmdTask.taskId);
  assert.ok(afterPlan);
  await bound.statePort.transition({ ...afterPlan, stateVersion: afterPlan.stateVersion + 1, node: 'Patch', nextAction: 'apply-patch' }, afterPlan.stateVersion);
  const patchState = await bound.statePort.loadTask(cmdTask.taskId);
  assert.ok(patchState);
  for (const role of ['coder', 'patch', 'command', 'consequential'] as const) {
    const prepared = await buildRoleAdmission(cmdTask, bound.statePort, { role, state: patchState, purpose: 'propose-patch' });
    assert.ok(prepared.ok, role);
    const facts = prepared.facts('baseline-role-check', planActionDigest);
    assert.equal(facts.planDecisionRef, planDecisionRef);
    assert.equal(facts.planApplicability, 'approved-plan');
    assert.deepEqual(facts.policyIdentity, policyId);
    assert.equal(facts.providerRequest, null);
    assert.equal(facts.command, null);
    assert.equal(facts.patch, null);
    assert.equal(prepared.owner.epoch, bound.statePort.readControlHead(cmdTask.taskId)?.epoch);
    assert.equal(await prepared.isCurrent(), true);
    const head = bound.statePort.readControlHead(cmdTask.taskId);
    assert.ok(head);
    await seedStatePortV02(owners.store, cmdTask.taskId, [{ record: { kind: 'control' }, value: { ...head, epoch: head.epoch + 1 } }]);
    assert.equal(await prepared.isCurrent(), false, `${role}: stale epoch`);
    await seedStatePortV02(owners.store, cmdTask.taskId, [{ record: { kind: 'control' }, value: head }]);
  }
  await bound.statePort.transition({ ...patchState, stateVersion: patchState.stateVersion + 1, node: 'Verify', nextAction: 'verify' }, patchState.stateVersion);
  const verifyState = await bound.statePort.loadTask(cmdTask.taskId);
  assert.ok(verifyState);
  const nonAllowlisted = {
    actionId: 'cmd-nonallow-1',
    kind: 'run_command' as const,
    executable: 'pytest',
    argv: ['-v', 'tests/test_calc.py'],
    workingDirectory: '/workspace/repo',
    purpose: 'reproduction' as const,
  };
  const pending = await constrainedCommandAdmission(cmdTask, assembly, bound, nonAllowlisted, verifyState);
  assert.deepEqual(pending, { outcome: 'pending-approval', decisionId: nonAllowlisted.actionId });
  const view = await bound.approvalService.show(cmdTask.taskId, nonAllowlisted.actionId);
  assert.equal(view.control.mode, 'waiting');
  const decided = await bound.approvalService.decide({
    taskId: cmdTask.taskId,
    decisionId: nonAllowlisted.actionId,
    taskVersion: view.control.version,
    requestVersion: view.presentation.requestVersion,
    presentationDigest: view.presentation.presentationDigest,
    decision: 'approve',
    responseKey: 'approve-nonallow-1',
  });
  assert.equal(decided.outcome, 'ok');
  const admitted = await constrainedCommandAdmission(cmdTask, assembly, bound, nonAllowlisted, verifyState);
  assert.ok(admitted && admitted.outcome === 'admitted');
  assert.equal(admitted.context.policyEvaluationReceipt.result, 'APPROVAL_REQUIRED');
  assert.equal(admitted.context.actionDecisionReceipt?.decisionId, nonAllowlisted.actionId);
  const forbidden = await constrainedCommandAdmission(cmdTask, assembly, bound, { ...nonAllowlisted, actionId: 'cmd-forbid', executable: 'python', argv: ['-c', 'pass'] }, verifyState);
  assert.equal(forbidden, undefined);

  const unapprovedPlanRef = await constrainedCommandAdmission(
    cmdTask,
    assembly,
    bound,
    { ...nonAllowlisted, actionId: 'cmd-unapproved-plan' },
    { ...verifyState, plan: { ...plan, decisionRef: 'plan-never-approved' } },
  );
  assert.equal(unapprovedPlanRef, undefined, 'unapproved plan decisionRef must refuse constrained command admission');

  const retriedAction = { ...nonAllowlisted, actionId: 'cmd-retry-1' };
  const firstReq = await constrainedCommandAdmission(cmdTask, assembly, bound, retriedAction, verifyState);
  assert.deepEqual(firstReq, { outcome: 'pending-approval', decisionId: retriedAction.actionId });
  const firstView = await bound.approvalService.show(cmdTask.taskId, retriedAction.actionId);
  await bound.approvalService.decide({
    taskId: cmdTask.taskId,
    decisionId: retriedAction.actionId,
    taskVersion: firstView.control.version,
    requestVersion: firstView.presentation.requestVersion,
    presentationDigest: firstView.presentation.presentationDigest,
    decision: 'reject',
    responseKey: 'reject-retry-1',
  });
  const afterReject = await bound.approvalService.list(cmdTask.taskId);
  await bound.approvalService.control({
    taskId: cmdTask.taskId,
    taskVersion: afterReject.control.version,
    direction: 'resume',
    responseKey: 'resume-retry-1',
  });
  const secondReq = await constrainedCommandAdmission(cmdTask, assembly, bound, retriedAction, verifyState);
  assert.ok(secondReq && secondReq.outcome === 'pending-approval');
  assert.match(secondReq.decisionId, new RegExp(`^${retriedAction.actionId}\\.r\\d+$`));
  const secondView = await bound.approvalService.show(cmdTask.taskId, secondReq.decisionId);
  await bound.approvalService.decide({
    taskId: cmdTask.taskId,
    decisionId: secondReq.decisionId,
    taskVersion: secondView.control.version,
    requestVersion: secondView.presentation.requestVersion,
    presentationDigest: secondView.presentation.presentationDigest,
    decision: 'approve',
    responseKey: 'approve-retry-2',
  });
  const secondAdmitted = await constrainedCommandAdmission(cmdTask, assembly, bound, retriedAction, verifyState);
  assert.ok(secondAdmitted && secondAdmitted.outcome === 'admitted');
  assert.equal(secondAdmitted.context.actionDecisionReceipt?.decisionId, secondReq.decisionId);
});
