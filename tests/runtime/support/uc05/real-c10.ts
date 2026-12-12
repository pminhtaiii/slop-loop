/** Real C10: task-held refusals and intrinsic policy remain distinct, with no execution capability. */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { computeActionDigest, computeCanonicalSha256, type RunCommandAction } from '../../../../src/contracts/foundation/uc03.ts';
import { createHostAssembly } from '../../../../src/runtime/real-tier-assembly.ts';
import { approvePlan, counters, createDomain } from './real-domain.ts';
import { controlPhase, controlRefusal, noControlEffects, registerPolicyOnlyCommand, rejectDecision } from './real-c08.ts';
import { listUc05CaseFixtures } from './fixtures.ts';
import type { RealObservation } from './real-results.ts';

/** Counts exclude genuine plan/action rejection setup; only the fifth vector records a direction. */
export async function runC10(root: string): Promise<readonly RealObservation[]> {
  const fixture = listUc05CaseFixtures().find(item => item.caseId === 'C10');
  assert.ok(fixture);
  const created = createHostAssembly({ stateRoot: join(root, 'state-c10') });
  assert.ok('assembly' in created);
  const assembly = created.assembly;
  const d = await createDomain(assembly, root, 'c10-held-retries', { path: 'pyproject.toml', source: '[tool.example]\n' });
  try {
    const setupStart = await controlPhase(d, assembly, 'before-plan-and-rejected-action-setup');
    const planSetup = await approvePlan(d);
    const state = await d.owners.statePort.loadTask(d.ids.taskId);
    assert.ok(state);
    const allowedRead = await d.bound.ports.repositoryPort.readFile('src/calculator.py');
    const vectors = [
      { id: 'changed-id', executable: 'python', argv: ['-c', 'pass'] },
      { id: 'changed-tool', executable: 'python3', argv: ['-c', 'pass'] },
      { id: 'spelling-change', executable: 'python', argv: ['--help', '-c', 'pass'] },
      { id: 'encoding-change', executable: 'python', argv: ['-c', '\\x70ass'] },
      { id: 'forbidden-after-direction', executable: 'python', argv: ['-c', 'pass'] },
    ];
    const actions: { readonly vectorId: string; readonly action: RunCommandAction; readonly intrinsicBeforeHold: string }[] = [];
    for (const vector of vectors) {
      const action: RunCommandAction = {
        actionId: `retry-${vector.id}`,
        kind: 'run_command',
        executable: vector.executable,
        argv: vector.argv,
        workingDirectory: '/workspace/repo',
        purpose: 'reproduction',
      };
      await registerPolicyOnlyCommand(d, assembly, action);
      const intrinsicBeforeHold = await d.owners.approvalService.classify(action);
      assert.equal(intrinsicBeforeHold, 'FORBIDDEN');
      actions.push({ vectorId: vector.id, action, intrinsicBeforeHold });
    }
    const resolver = d.bound.config.admissionContext;
    assert.equal(typeof resolver, 'function');
    assert.ok(typeof resolver === 'function');
    const pending = await resolver({
      task: d.task,
      state,
      patchContent: '--- a/pyproject.toml\n+++ b/pyproject.toml\n@@ -1 +1 @@\n-[tool.example]\n+[tool.updated]\n',
      targetPaths: ['pyproject.toml'],
    });
    assert.ok(pending && 'outcome' in pending);
    assert.equal(pending.outcome, 'pending-approval');
    await rejectDecision(d, pending.decisionId);
    const setupEnd = await controlPhase(d, assembly, 'after-genuine-rejected-action-setup');
    assert.equal(setupEnd.control.mode, 'rejected');
    const originalRejection = setupEnd.entries.filter(row => row.kind === 'resolution' && row.decisionId === pending.decisionId);
    assert.equal(originalRejection.length, 1);
    assert.equal(originalRejection[0]?.decision, 'rejected');
    const observations: RealObservation[] = [];
    for (const { vectorId, action, intrinsicBeforeHold } of actions) {
      const before = await controlPhase(d, assembly, `before-${vectorId}`);
      let direction = null;
      if (vectorId === 'forbidden-after-direction') {
        direction = await d.owners.approvalService.control({ taskId: d.ids.taskId, taskVersion: before.control.version, direction: 'resume', responseKey: 'c10-explicit-resume' });
        assert.equal(direction.outcome, 'ok');
        assert.equal(direction.safeReasonCode, 'direction-recorded');
      }
      const atAttempt = await controlPhase(d, assembly, `at-${vectorId}-attempt`);
      let outcome: string;
      let classification: unknown;
      let heldRead = null;
      if (vectorId === 'forbidden-after-direction') {
        assert.equal(atAttempt.control.mode, 'runnable');
        classification = await d.owners.approvalService.classify(action);
        assert.equal(classification, 'FORBIDDEN');
        outcome = 'forbidden';
      } else {
        assert.equal(atAttempt.control.mode, 'rejected');
        assert.ok(atAttempt.journal.holdRef);
        const refused = await controlRefusal(() => d.owners.approvalService.classify(action));
        classification = refused;
        assert.equal(refused.outcome, 'paused');
        heldRead = await controlRefusal(() => d.bound.ports.repositoryPort.readFile('src/calculator.py'));
        assert.equal(heldRead.messagePrefix, 'TASK_PAUSED_OR_HELD');
        outcome = refused.outcome;
      }
      const approvalAttempt = await controlRefusal(() =>
        d.owners.approvalService.requestDecision({
          decisionId: action.actionId,
          actionKind: 'action',
          normalizedActionDigest: computeActionDigest(action),
          taskId: state.taskId,
          workspaceId: state.workspaceId,
          repositoryRevisionDigest: state.repositoryRevisionDigest,
          policyId: d.task.configId,
          policyVersion: d.task.configVersion,
          status: 'pending',
        }),
      );
      assert.equal(approvalAttempt.outcome, 'denied');
      const after = await controlPhase(d, assembly, `after-${vectorId}-attempt`);
      noControlEffects(before, after);
      assert.equal(after.stateDigest, before.stateDigest);
      assert.deepEqual(after.control, atAttempt.control);
      assert.deepEqual(
        after.entries.filter(row => row.kind === 'resolution' && row.decisionId === pending.decisionId),
        originalRejection,
      );
      assert.equal(after.requests - before.requests, 0);
      assert.equal(after.humanResolutions - before.humanResolutions, 0);
      assert.equal(after.developerDirections - before.developerDirections, vectorId === 'forbidden-after-direction' ? 1 : 0);
      if (direction) {
        const actual = after.entries.find(row => row.kind === 'direction' && row.eventId === direction.eventRef);
        assert.ok(actual);
        assert.equal(actual.safeScopeRef, pending.decisionId);
        assert.equal(actual.direction, 'resume');
      }
      const counts = counters();
      counts.approvalPrompts = after.requests - before.requests;
      counts.operatorDecisions = after.humanResolutions - before.humanResolutions;
      counts.claimAcquisitions = after.journal.claims.length - before.journal.claims.length;
      counts.actionDispatches = after.journal.attempts.length - before.journal.attempts.length;
      counts.toolDispatches = counts.actionDispatches;
      counts.modelDispatches = after.modelCalls - before.modelCalls;
      counts.planSlotsConsumed = after.replanCount - before.replanCount;
      observations.push({
        caseId: 'C10',
        vectorId,
        fixtureDigest: fixture.fixtureDigest,
        oracleDigest: fixture.oracle.digest,
        evidenceLevel: 'real',
        outcome,
        counts,
        proof: {
          composition: 'production-bound-capabilities',
          ids: d.ids,
          setup: { planSetup, setupStart, setupEnd, boundedReadPositiveDigest: computeCanonicalSha256(allowedRead) },
          phases: [before, atAttempt, after],
          action,
          intrinsicBeforeHold,
          classification,
          heldRead,
          approvalAttempt,
          direction,
          directionCount: after.developerDirections - before.developerDirections,
          originalRejection,
          policyOnlyRegistration: true,
          constrainedExecutionCapabilityAdvertised: false,
          decodedSemanticEquivalenceProven: false,
          counterScope: {
            beginsAfterRejectedTaskSetup: true,
            humanResolutionsExcludeDirections: true,
            noConfiguredCheckOrAgentExecution: true,
            noBackgroundUnrelatedTaskOrConcurrentRequest: true,
            noInFlightCancellationReconciliationOrRefund: true,
          },
          profileDigest: assembly.metadata.profileDigest,
          imageId: assembly.metadata.imageId,
        },
      });
    }
    return observations;
  } finally {
    await assembly.workspaceManager.disposeWorkspace(d.ids.taskId, d.ids.workspaceId);
  }
}
