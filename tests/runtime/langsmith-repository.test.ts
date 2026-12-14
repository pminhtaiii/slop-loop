import assert from 'node:assert/strict';
import test from 'node:test';
import { createLangSmithTracer, traceAgentStep } from '../../src/runtime/langsmith-tracing.ts';
import { prepareControlledUC03Host } from '../../src/runtime/uc03-host-bootstrap.ts';
import { runControlledUC03GraphV02 } from '../../src/uc03/graph-v02.ts';
import { assertControlledPlanApprovalPatchBarrier, controlledGeneratedPlanFixture } from './support/uc03/controlled-host-journey.ts';
import { runBaselineChecks } from '../../src/uc03/investigation-baseline-checks.ts';
import { executeVerificationChecks } from '../../src/uc03/verification-checks.ts';
import { FakeRepositoryPort } from './support/uc03/fake-repository.ts';
import { createFixtureBugTask } from './support/uc03/port-fixtures.ts';

interface Run {
  id: string;
  name: string;
  trace_id: string;
  parent_run_id?: string;
  run_type: string;
  dotted_order: string;
  start_time: string;
  end_time: string;
  outputs: unknown;
}

function collector() {
  const bodies: Promise<string>[] = [];
  const trace = createLangSmithTracer({ EVALUATION_LANGSMITH_TRACING: 'true', EVALUATION_LANGSMITH_API_KEY: 'canary', EVALUATION_LANGSMITH_PROJECT: 'controlled' }, async request => {
    bodies.push(request.text());
    return new Response();
  });
  return {
    trace,
    async tools() {
      const serialized = await Promise.all(bodies);
      assert.doesNotMatch(serialized.join(''), /canary|calculator|pytest|stdout|stderr|executionReceipt/);
      const runs = serialized.map(body => JSON.parse(body) as Run);
      assert.equal(new Set(runs.map(run => run.id)).size, runs.length);
      return runs
        .filter(run => run.run_type === 'tool')
        .map(run => {
          const step = runs.find(parent => parent.id === run.parent_run_id);
          assert.ok(step && step.parent_run_id === run.trace_id && step.trace_id === run.trace_id);
          assert.ok(run.dotted_order.startsWith(`${step.dotted_order}.`));
          assert.ok(step.start_time <= run.start_time && run.start_time <= run.end_time && run.end_time <= step.end_time);
          return [step.name, run.name, run.outputs];
        });
    },
  };
}

test('controlled graph attributes each repository dispatch once, including guarded checks and patch', async context => {
  const { trace, tools } = collector();
  const fixture = await controlledGeneratedPlanFixture();
  const repository = fixture.route.ports.repositoryPort;
  const commands = context.mock.method(repository, 'runCommand');
  const patches = context.mock.method(repository, 'applyPatch');
  const diffs = context.mock.method(repository, 'inspectDiff');
  await trace(
    () => assertControlledPlanApprovalPatchBarrier(fixture),
    () => 'pending-approval',
  );
  assert.equal(commands.mock.callCount(), 2);
  assert.equal(patches.mock.callCount(), 1);
  assert.equal(diffs.mock.callCount(), 0);
  const approval = fixture.route.approvalPort;
  const decision = approval.getRecordedBindings().find(binding => binding.decisionId.startsWith('dec-verify-'));
  const snapshot = await fixture.statePort.readVerificationAuthoritySnapshot(fixture.task.taskId);
  assert.ok(snapshot && decision);
  const authorityRef = { ...snapshot.policyIdentity, decisionAuthorityGeneration: snapshot.decisionAuthorityGeneration + 1 };
  assert.equal((await fixture.statePort.publishAuthority({ authorityRef })).status, 'published');
  approval.setV02AuthorityRef(authorityRef);
  approval.scriptDecision({ ...decision, status: 'approved' });
  fixture.route.repositoryPort.setCommandResult('pytest -q tests/test_calculator.py -k test_divide_zero', { exitCode: 0, stdout: 'canary', stderr: '' });
  const host = prepareControlledUC03Host(fixture.host.inputs);
  assert.equal(host.status, 'controlled-ready');
  const result = await trace(
    () => runControlledUC03GraphV02(fixture.task, host.ports, host.config),
    value => value.outcome,
  );
  assert.equal(result.outcome, 'IMPLEMENTED_UNVERIFIED');
  assert.equal(commands.mock.callCount(), 4);
  assert.equal(diffs.mock.callCount(), 2);
  const success = { outcome: 'success' };
  assert.deepEqual(await tools(), [
    ['Investigate', 'run-command', { outcome: 'failure' }],
    ['Investigate', 'run-command', success],
    ['Investigate', 'read-file', success],
    ['Patch', 'apply-patch', success],
    ['Verify', 'inspect-diff', success],
    ['Verify', 'run-command', success],
    ['Verify', 'run-command', success],
    ['Review', 'inspect-diff', success],
  ]);
});

test('only dispatched baseline and verification checks produce children, including thrown checks', async () => {
  const { trace, tools } = collector();
  const task = createFixtureBugTask();
  const repository = new FakeRepositoryPort();
  let calls = 0;
  repository.runTests = async check => {
    if (++calls === 2) throw new Error('canary');
    return { checkId: check.checkId, outcome: 'pass', outputExcerpt: 'canary' };
  };
  const context = { runId: 'run-checks', repoDigest: task.initialRevisionDigest };
  await trace(
    async () => {
      const baseline = await traceAgentStep(
        'Investigate',
        () =>
          runBaselineChecks({
            rawExpectedContext: undefined,
            repository,
            expectedTaskId: task.taskId,
            expectedRevisionDigest: task.initialRevisionDigest,
            criteriaDigest: 'canary',
            checkSetDigest: 'canary',
            requiredChecks: task.requiredChecks,
          }),
        () => 'COMPLETED',
      );
      assert.ok(baseline.status === 'checks' && baseline.checkResults[0]?.outputExcerpt === 'canary');
      const verification = await traceAgentStep(
        'Verify',
        () => executeVerificationChecks(task, repository, context),
        () => 'INCOMPLETE',
      );
      assert.equal(verification[0]?.outcome, 'error');
      const denied = await traceAgentStep(
        'Verify',
        () => executeVerificationChecks(task, repository, { ...context, admissionContextForCheck: async () => undefined }),
        () => 'INCOMPLETE',
      );
      assert.notEqual(denied[0]?.outcome, 'pass');
    },
    () => 'INCOMPLETE',
  );
  assert.equal(calls, 2);
  assert.deepEqual(await tools(), [
    ['Investigate', 'run-check', { outcome: 'success' }],
    ['Verify', 'run-check', { outcome: 'failure' }],
  ]);
});
