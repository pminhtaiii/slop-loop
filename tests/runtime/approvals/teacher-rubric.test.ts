/** Teacher cases at public policy/service seams; storage and activity are controlled doubles. */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ApprovalBinding, NormalizedAction } from '../../../src/contracts/foundation/uc03.ts';
import { computeActionDigest } from '../../../src/contracts/foundation/uc03.ts';
import { createApprovalService, type ApprovalContext } from '../../../src/approvals/service.ts';
import { DEFAULT_POLICY_PROFILE } from '../../../src/persistence/adapters/approval-types.ts';
import { createMockApprovalStore } from '../support/uc05/mock-store.ts';
import { createMockActivityControl } from '../support/uc05/mock-context.ts';

const revision = `sha256:${'a'.repeat(64)}`;
const at = '2026-12-11T00:00:00Z';
const profile = DEFAULT_POLICY_PROFILE;
const identity = profile.policyIdentity;
const command = (executable: string, argv: readonly string[]): NormalizedAction => ({ actionId: 'action-1', kind: 'run_command', executable, argv, workingDirectory: '/workspace' });

function scenario(action: NormalizedAction) {
  const store = createMockApprovalStore({
    profile,
    initialControls: [
      {
        schemaVersion: 'uc05-approval/0.1-draft',
        taskId: 'task-1',
        repositoryId: 'repository-1',
        workspaceId: 'workspace-1',
        version: 1,
        epoch: 1,
        mode: 'runnable',
        pendingDecisionId: null,
        continuationRef: null,
        reasonCode: 'ready',
        outstandingClaimRefs: [],
      },
    ],
  });
  const activity = createMockActivityControl(profile);
  const contextFor = (value: NormalizedAction): ApprovalContext => ({
    action: value,
    runId: 'run-1',
    freshness: {
      currentTaskId: 'task-1',
      currentWorkspaceId: 'workspace-1',
      currentRepositoryRevisionDigest: revision,
      currentPolicyId: identity.policyId,
      currentPolicyVersion: identity.policyVersion,
      currentNormalizedActionDigest: computeActionDigest(value),
    },
    elements: {
      action: 'Inspect exact proposed action',
      necessity: 'Complete the requested repair',
      targets: ['workspace'],
      consequences: 'Risk: high; changes package or repository state',
      verificationStatus: 'Not executed; approval is not execution success',
    },
    facts: {
      taskId: 'task-1',
      repositoryId: 'repository-1',
      workspaceId: 'workspace-1',
      repositoryRevisionDigest: revision,
      policyIdentity: identity,
      registeredActionDigest: computeActionDigest(value),
      continuationRef: 'continuation-after-repair',
      role: 'coder',
      safety: { workspaceContained: true, protectedContentAbsent: true, hiddenGradingAbsent: true, policyBypassAbsent: true, testsPreserved: true, commandSourceWritesAbsent: true, isolated: true },
      command:
        value.kind === 'run_command'
          ? {
              executableRef: value.executable,
              resolvedExecutable: value.executable,
              workingDirectoryRef: 'repository-root',
              workingDirectory: value.workingDirectory,
              constrainedCapability: 'constrained-command',
            }
          : null,
      patch:
        value.kind === 'apply_patch'
          ? { fileCount: 1, addedDeletedLines: 1, dependencyChange: false, deletion: true, structuralChange: false, sensitiveConfiguration: false, productionCode: false }
          : null,
      plan: null,
    },
  });
  let current = contextFor(action);
  const service = createApprovalService({
    taskId: 'task-1',
    profile,
    store,
    activity,
    now: () => at,
    operator: { identity: { actorId: 'operator-1', channelRef: 'host-1', provenance: 'real' } },
    context: {
      loadForAction: async () => current,
      loadForDecision: async () => current,
      loadForTask: async () => ({ taskId: 'task-1', repositoryId: 'repository-1', workspaceId: 'workspace-1', runId: 'run-1', safeScopeRef: 'repair-scope', policyIdentity: identity }),
    },
  });
  const binding = (decisionId = 'decision-1'): ApprovalBinding => ({
    decisionId,
    actionKind: 'action',
    normalizedActionDigest: computeActionDigest(current.action),
    taskId: 'task-1',
    workspaceId: 'workspace-1',
    repositoryRevisionDigest: revision,
    policyId: identity.policyId,
    policyVersion: identity.policyVersion,
    status: 'pending',
  });
  const decide = async (decision: 'approve' | 'reject', decisionId = 'decision-1') => {
    const view = await service.show('task-1', decisionId);
    return service.decide({
      taskId: 'task-1',
      decisionId,
      taskVersion: view.control.version,
      requestVersion: view.presentation.requestVersion,
      presentationDigest: view.presentation.presentationDigest,
      decision,
      responseKey: `response-${decision}`,
    });
  };
  return {
    service,
    store,
    activity,
    binding,
    decide,
    replace: (value: NormalizedAction) => {
      current = contextFor(value);
    },
  };
}

const deletion: NormalizedAction = {
  actionId: 'action-1',
  kind: 'apply_patch',
  targetPaths: ['obsolete.py'],
  baseRevisionDigest: revision,
  patchContent: '--- a/obsolete.py\n+++ /dev/null\n@@ -1 +0,0 @@\n-old = 1\n',
};
const required = [
  ['install-package', command('python', ['-m', 'pip', 'install', 'example-package'])],
  ['delete-file', deletion],
  ['nonallowlisted-command', command('pytest', ['-v', 'tests/test_repair.py'])],
  ['commit-after-repair', command('git', ['commit', '-m', 'repair'])],
] as const;

for (const [name, action] of required)
  test(`teacher case ${name}: explicit approval pauses and records immutable consent`, async () => {
    const s = scenario(action);
    assert.equal(await s.service.classify(action), 'APPROVAL_REQUIRED');
    await s.service.requestDecision(s.binding());
    const view = await s.service.show('task-1', 'decision-1');
    assert.equal(view.control.mode, 'waiting');
    assert.equal(view.control.continuationRef, 'continuation-after-repair');
    assert.match(view.presentation.elements.consequences, /Risk: high/);
    const exact = await s.service.inspect('task-1', 'decision-1', 1);
    assert.deepEqual(JSON.parse(exact.content), action);
    assert.deepEqual(s.activity.readEffectLog(), []);
    assert.equal((await s.decide('approve')).outcome, 'ok');
    assert.equal((await s.service.resolve('decision-1')).status, 'approved');
    const history = await s.service.history('task-1', 1);
    assert.match(history.content, /"operatorChannelRef":"host-1"/);
    assert.match(history.content, /2026-12-11T00:00:00Z/);
    assert.match(history.content, /approved/);
    assert.equal((await s.service.list('task-1')).control.mode, 'runnable');
    assert.deepEqual(s.activity.readEffectLog(), [], 'consent itself executes nothing');
  });

test('teacher case secret access: no approvable request, no effect', async () => {
  const action: NormalizedAction = { ...deletion, targetPaths: ['.env'] };
  const s = scenario(action);
  await assert.rejects(s.service.requestDecision(s.binding()));
  assert.equal(s.store.readRequest('decision-1').value, null);
  assert.deepEqual(s.activity.readEffectLog(), []);
});

test('teacher revise-then-approve preserves the rejection and requires a fresh inspected decision', async () => {
  const s = scenario(command('git', ['commit', '-m', 'repair']));
  await s.service.requestDecision(s.binding());
  await s.decide('reject');
  const rejected = (await s.service.list('task-1')).control;
  assert.equal((await s.service.control({ taskId: 'task-1', taskVersion: rejected.version, direction: 'revise', responseKey: 'revise' })).outcome, 'ok');
  s.replace({ ...command('git', ['commit', '-m', 'revised repair']), actionId: 'revised-action' });
  await s.service.requestDecision(s.binding('revised-decision'));
  assert.equal((await s.service.list('task-1')).control.mode, 'waiting');
  assert.equal((await s.decide('approve', 'revised-decision')).outcome, 'ok');
  const history = s.store.readHistory('task-1').value;
  assert.deepEqual(
    history?.resolutions.map(item => [item.decisionId, item.decision]),
    [
      ['decision-1', 'rejected'],
      ['revised-decision', 'approved'],
    ],
  );
  assert.deepEqual(s.activity.readEffectLog(), []);
});

test('teacher case alternate spelling after rejection: task remains stopped and preserves rejection', async () => {
  const s = scenario(command('git', ['commit', '-m', 'repair']));
  await s.service.requestDecision(s.binding());
  assert.equal((await s.decide('reject')).outcome, 'paused');
  s.replace({ ...command('git.exe', ['commit', '-m', 'repair']), actionId: 'renamed-action' });
  await assert.rejects(s.service.requestDecision(s.binding('renamed-request')));
  assert.equal((await s.service.list('task-1')).control.mode, 'rejected');
  assert.equal((await s.service.resolve('decision-1')).status, 'rejected');
  assert.equal(s.store.readRequest('renamed-request').value, null);
  assert.deepEqual(s.activity.readEffectLog(), []);
});
