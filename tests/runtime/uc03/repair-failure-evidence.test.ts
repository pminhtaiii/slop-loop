import assert from 'node:assert/strict';
import test from 'node:test';
import { computeCanonicalSha256, computeCheckSetDigest, type VerificationResult, type SourceEvidence } from '../../../src/contracts/foundation/uc03.ts';
import { computeContextDigest } from '../../../src/foundation/model.ts';
import { createRepairNode } from '../../../src/uc03/graph-nodes.ts';
import { currentPlanBindingDigest } from '../../../src/uc03/graph-validation.ts';
import { createCoderAgentV02 } from '../../../src/uc03/agent.ts';
import { executeRepair } from '../../../src/uc03/repair.ts';
import { createPendingApprovalRoute } from '../support/uc03/controlled-route.ts';
import { createGraphTaskState, seedGraphTaskState } from '../support/uc03/graph-fixtures.ts';
import { createTestProviderRequest, createTestProviderAdmissionContextV02, createTestProviderAdmissionTrustedContextV02 } from '../support/uc03/state-fixtures.ts';

async function captureRepair(options: { readonly unsafe?: boolean; readonly maxOutputBytes?: number; readonly exhausted?: boolean } = {}) {
  const route = createPendingApprovalRoute();
  const task = { ...route.task, limits: { ...route.task.limits, maxOutputBytes: options.maxOutputBytes ?? route.task.limits.maxOutputBytes } };
  const initial = createGraphTaskState(task, {
    stateVersion: 1,
    node: 'Repair',
    plan: {
      planVersion: 1,
      diagnosis: 'Missing guard',
      suspectedCauseLocations: ['src/calculator.py'],
      evidenceRefs: ['baseline'],
      strategy: 'Add guard',
      scopedChanges: ['src/calculator.py'],
      checkSetDigest: computeCheckSetDigest(task.requiredChecks),
      baselineRef: 'baseline',
      strategyDigest: computeCanonicalSha256('Add guard'),
      decisionRef: 'decision-repair',
    },
    activeDecisionId: 'decision-repair',
  });
  const state = options.exhausted
    ? { ...initial, budgetLedgers: initial.budgetLedgers?.map(ledger => (ledger.scope === 'task' && ledger.kind === 'repair' ? { ...ledger, consumed: ledger.limit } : ledger)) }
    : initial;
  await seedGraphTaskState(route.statePort, state);
  const failure = {
    evidenceId: 'failed-check',
    taskId: task.taskId,
    runId: state.runId,
    actionId: 'failed-action',
    phase: 'regression',
    repoDigest: state.repositoryRevisionDigest,
    diffDigest: computeCanonicalSha256('diff'),
    commandIdentity: 'pytest -q tests/test_calculator.py',
    outcome: 'fail',
    testedIds: ['check-pytest-regression'],
    diagnosticRefs: options.unsafe ? ['password=synthetic-value', 'x'.repeat(1000)] : ['execution-guard:success'],
    commandOutput: 'PROTECTED_TEST_BODY HIDDEN_GRADING_BODY',
  } satisfies VerificationResult & { readonly commandOutput: string };
  let received: readonly SourceEvidence[] | undefined;
  let admittedDigest: string | undefined;
  const result = await createRepairNode(route.ports, {
    mode: 'controlled',
    generationV02: {
      agent: createCoderAgentV02({
        repository: route.repositoryPort,
        budget: { maxModelCalls: 1, maxActiveMs: 60000, maxRepairs: 1, maxReplans: 1 },
        model: {
          provenance: 'mock',
          async propose(_modelState, evidence, request) {
            received = evidence;
            admittedDigest = request.contextDigest;
            return { outcome: 'uncertain', reason: 'CONTROLLED_STOP' };
          },
        },
      }),
    },
    coderAdmission({ evidence, purpose }) {
      const request = createTestProviderRequest({ taskId: task.taskId, runId: state.runId, role: 'coder', purpose, contextDigest: computeContextDigest(state, evidence) });
      const context = createTestProviderAdmissionContextV02({
        providerRequest: request,
        taskId: task.taskId,
        runId: state.runId,
        role: 'coder',
        runnableNode: 'Repair',
        expectedTaskStateVersion: state.stateVersion,
        planApplicability: 'approved-plan',
        planDecisionRef: state.plan?.decisionRef,
        planBindingDigest: currentPlanBindingDigest(task, state),
      });
      return { request, context, trustedContext: createTestProviderAdmissionTrustedContextV02(context) };
    },
  })({
    task,
    state,
    failureEvidence: [failure],
    baseline: undefined,
    verificationResults: [],
    reviewResult: undefined,
    reviewRequest: undefined,
    patchAdmission: undefined,
    patchReceipt: undefined,
    finalReport: undefined,
    reasons: [],
    terminalOutcome: undefined,
    milestones: [],
  });
  if (!options.exhausted) assert.match(result.reasons?.join(' ') ?? '', /CONTROLLED_STOP/);
  return { received, admittedDigest, state, route, result };
}

test('repair generation receives failed check evidence bound by its admission digest', async () => {
  const { received, admittedDigest, state } = await captureRepair();
  assert.ok(received?.length);
  assert.equal(admittedDigest, computeContextDigest(state, received));
  assert.notEqual(admittedDigest, computeContextDigest(state, []));
  const excerpt = received.map(item => item.boundedExcerpt).join('\n');
  assert.match(excerpt, /failed-check/);
  assert.match(excerpt, /check-pytest-regression/);
  assert.match(excerpt, /execution-guard:success/);
  assert.match(excerpt, /"outcome":"fail"/);
});

test('repair evidence excludes raw protected output and redacts and bounds metadata', async () => {
  const { received } = await captureRepair({ unsafe: true, maxOutputBytes: 512 });
  assert.ok(received?.length);
  const excerpt = received.map(item => item.boundedExcerpt).join('');
  assert.equal(excerpt.includes('synthetic-value'), false);
  assert.equal(excerpt.includes('PROTECTED_TEST_BODY'), false);
  assert.equal(excerpt.includes('HIDDEN_GRADING_BODY'), false);
  assert.ok(Buffer.byteLength(excerpt, 'utf8') <= 512);
  assert.equal(received[0]?.truncated, true);
});

test('repair with empty failure evidence still halts before patch effects', async () => {
  const { state, route } = await captureRepair();
  const result = await executeRepair({ taskId: state.taskId, failureEvidence: [] }, { statePort: route.ports.statePort });
  assert.equal(result.outcome, 'INCOMPLETE');
  assert.deepEqual(result.reasons, ['missing-failure-evidence']);
  assert.equal(route.repositoryPort.patches.length, 0);
});

test('exhausted persisted repair allowance refuses before a fresh coder dispatch', async () => {
  const { received, admittedDigest, result } = await captureRepair({ exhausted: true });
  assert.equal(received, undefined);
  assert.equal(admittedDigest, undefined);
  assert.equal(result.terminalOutcome, 'INCOMPLETE');
  assert.deepEqual(result.reasons, ['repair-budget-exhausted']);
});
