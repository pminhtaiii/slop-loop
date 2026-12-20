import assert from 'node:assert/strict';
import test from 'node:test';
import { computeCanonicalSha256, computeCheckSetDigest, type SourceEvidence } from '../../../src/contracts/foundation/uc03.ts';
import { computeContextDigest } from '../../../src/foundation/model.ts';
import { createPatchNode } from '../../../src/uc03/graph-nodes.ts';
import { currentPlanBindingDigest } from '../../../src/uc03/graph-validation.ts';
import { createCoderAgentV02 } from '../../../src/uc03/agent.ts';
import { createPendingApprovalRoute } from '../support/uc03/controlled-route.ts';
import { createGraphTaskState, seedGraphTaskState } from '../support/uc03/graph-fixtures.ts';
import { createTestProviderRequest, createTestProviderAdmissionContextV02, createTestProviderAdmissionTrustedContextV02 } from '../support/uc03/state-fixtures.ts';

const patch = {
  kind: 'propose-patch',
  proposalId: 'patch-1',
  targetPaths: ['src/calculator.py'],
  approvedPlanRef: 'decision-repair',
  diff: '--- a/src/calculator.py\n+++ b/src/calculator.py\n@@ -1 +1 @@\n-old\n+fixed\n',
};
async function run(options: { refusal?: string; malformed?: boolean; uncertain?: boolean; reuse?: boolean; repeat?: boolean; read?: boolean; mismatch?: boolean } = {}) {
  const route = createPendingApprovalRoute();
  const task = route.task;
  const initial = createGraphTaskState(task, {
    stateVersion: 1,
    node: 'Patch',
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

  const state = initial;
  await seedGraphTaskState(route.statePort, state);
  let calls = 0,
    inspections = 0,
    requests = 0;
  const seen: (readonly SourceEvidence[])[] = [];
  const result = await createPatchNode(route.ports, {
    mode: 'controlled',
    generationV02: {
      agent: createCoderAgentV02({
        repository: route.repositoryPort,
        guardedRead: {
          provenance: 'mock',
          capabilityId: 'read-calculator',
          taskId: task.taskId,
          workspaceId: state.workspaceId,
          async mediateRead(operation) {
            return operation.execute();
          },
        },
        budget: { maxModelCalls: 4, maxActiveMs: 60000, maxRepairs: 1, maxReplans: 1 },
        model: {
          provenance: 'mock',
          async propose(_state, evidence) {
            calls++;
            seen.push(evidence);
            if (options.read && calls === 1)
              return {
                outcome: 'observed',
                result: { proposal: { proposalId: 'read-1', content: JSON.stringify({ kind: 'inspect', proposalId: 'read-1', operation: 'read_file', args: { path: 'src/calculator.py' } }) } },
              };
            if (options.uncertain) return { outcome: 'uncertain', reason: 'UNKNOWN' };
            const content = JSON.stringify(
              options.mismatch
                ? { ...patch, approvedPlanRef: 'wrong' }
                : options.malformed && (calls === 1 || options.repeat)
                  ? { ...patch, diff: 'invalid' }
                  : { ...patch, proposalId: 'patch-' + calls },
            );
            return { outcome: 'observed', result: { proposal: { proposalId: 'patch-' + calls, content } } };
          },
        },
      }),
    },
    admissionContext(request) {
      inspections++;
      if (options.refusal && (inspections === 1 || options.repeat)) {
        request.reportRefusal?.(options.refusal);
        return undefined;
      }
      return { outcome: 'pending-approval', decisionId: 'decision-2' };
    },
    coderAdmission({ evidence, purpose }) {
      const request = createTestProviderRequest({
        providerRequestId: options.reuse ? 'req-same' : 'req-coder-' + ++requests,
        taskId: task.taskId,
        runId: state.runId,
        role: 'coder',
        purpose,
        contextDigest: computeContextDigest(state, evidence),
      });
      const context = createTestProviderAdmissionContextV02({
        providerRequest: request,
        taskId: task.taskId,
        runId: state.runId,
        role: 'coder',
        runnableNode: 'Patch',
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
    failureEvidence: [],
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

  return { calls, inspections, result, seen };
}
test('a replacement proposal keeps the observed file without dispatching the read again', async () => {
  const r = await run({ read: true, refusal: 'PATCH_CONTEXT_MISMATCH' });
  assert.equal(r.result.terminalOutcome, 'pending-approval');
  assert.equal(r.calls, 3);
  assert.equal(r.seen[1]?.[0]?.path, 'src/calculator.py');
  assert.deepEqual(r.seen[2], r.seen[1]);
});
test('invalid patch format gets one fresh proposal before separate approval', async () => {
  const r = await run({ malformed: true });
  assert.equal(r.calls, 2);
  assert.equal(r.inspections, 1);
  assert.equal(r.result.terminalOutcome, 'pending-approval');
});
test('context mismatch can recover before dispatch and the second refusal stops', async () => {
  for (const repeat of [true, false]) {
    const r = await run({ refusal: 'PATCH_CONTEXT_MISMATCH', repeat });
    assert.equal(r.calls, 2);
    assert.equal(r.inspections, 2);
    assert.equal(r.result.terminalOutcome, repeat ? 'INCOMPLETE' : 'pending-approval');
  }
  const bad = await run({ malformed: true, repeat: true });
  assert.equal(bad.calls, 2);
  assert.equal(bad.inspections, 0);
});
test('no replay for stale authority, wrong plan, uncertain request, reused request, or unsafe path', async () => {
  for (const options of [
    { refusal: 'authority-drift' },
    { refusal: 'policy-forbidden' },
    { refusal: 'PATCH_PATH_REFUSED' },
    { mismatch: true },
    { uncertain: true },
    { malformed: true, reuse: true },
  ]) {
    const r = await run(options);
    assert.equal(r.calls, 1, JSON.stringify(options));
    assert.equal(r.result.terminalOutcome, 'INCOMPLETE');
  }
});
