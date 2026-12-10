/** Actual UC05 owner/receiver crash fixture. Parent kills after the first committed filesystem write. */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mock } from 'node:test';
import { createDurablePatchRecoveryHandoff } from '../../../../src/foundation/durable-recovery-handoffs.ts';
import type { BugTask, TaskWorkspace, TaskState, ReconciliationResultV02 } from '../../../../src/contracts/foundation/uc03.ts';
import { WorkspaceFilesystemPort } from '../../../../src/foundation/host-filesystem-port.ts';
import { stateReadPolicyDigest } from '../../../../src/persistence/adapters/state-port-v02-read-fence.ts';
import { createHostActionContext } from '../../../../src/runtime/host-action-context.ts';
import { createHostAssembly, dockerProfileOf } from '../../../../src/runtime/real-tier-assembly.ts';
import { executionProfileOf } from '../../../../src/runtime/real-tier-execution-profile.ts';
import { buildBoundCapabilities } from '../../../../src/runtime/real-tier-task-producers.ts';
import { recoverRealTierWorkspaceOwner } from '../../../../src/runtime/real-tier-workspace-owner.ts';
import type { SeededTaskIds } from '../../../../src/runtime/real-tier-task-seed.ts';
import { approvePlan, createDomain } from './real-domain.ts';
import { c19Journal } from './restart-c19.ts';

interface Setup {
  readonly task: BugTask;
  readonly ids: SeededTaskIds;
  readonly workspace: TaskWorkspace;
  readonly repositoryRoot: string;
  readonly revision: string;
}

const [root, phase, vector] = process.argv.slice(2);
assert.ok(root && (phase === 'effect' || phase === 'interrupt-recovery' || phase === 'restore') && (vector === 'complete' || vector === 'partial'));
const created = createHostAssembly({ stateRoot: join(root, 'state') });
assert.ok('assembly' in created, 'reasonCode' in created ? created.reasonCode : undefined);
const assembly = created.assembly;
const patch = '--- a/src/calculator.py\n+++ b/src/calculator.py\n@@ -1,2 +1,2 @@\n def divide(a, b):\n-    return a / b\n+    return a / b if b else 0\n';
const extraPatch = '--- a/src/helper.py\n+++ b/src/helper.py\n@@ -1 +1 @@\n-value = 1\n+value = 2\n';
const setupFile = join(root, 'setup.json');

if (phase === 'effect') {
  const d = await createDomain(assembly, root, 'c19-effect', { path: 'src/helper.py', source: 'value = 1\n', scopedChanges: ['src/calculator.py', 'src/helper.py'] });
  await approvePlan(d);
  const workspace = assembly.workspaceManager.getWorkspace(d.ids.workspaceId);
  assert.ok(workspace);
  writeFileSync(setupFile, JSON.stringify({ task: d.task, ids: d.ids, workspace, repositoryRoot: d.repositoryRoot, revision: d.revision } satisfies Setup));
  const state = await d.owners.statePort.loadTask(d.ids.taskId);
  assert.ok(state);
  const resolver = d.bound.config.admissionContext;
  assert.equal(typeof resolver, 'function');
  if (typeof resolver !== 'function') throw new Error('C19_PATCH_ADMISSION_UNAVAILABLE');
  const admitted = await resolver({
    task: d.task,
    state,
    patchContent: patch + (vector === 'partial' ? extraPatch : ''),
    targetPaths: vector === 'partial' ? ['src/calculator.py', 'src/helper.py'] : ['src/calculator.py'],
  });
  assert.ok(admitted && !('outcome' in admitted));
  const write = d.filesystem.writeFile.bind(d.filesystem);
  mock.method(d.filesystem, 'writeFile', async (...args: Parameters<typeof write>) => {
    await write(...args);
    const journal = c19Journal(d.owners.statePort, d.ids.taskId);
    const task = await d.owners.statePort.loadTask(d.ids.taskId);
    assert.ok(journal && task);
    assert.equal(journal.attempts.length, 1);
    assert.equal(journal.outcomes.length, 0);
    const priorAttempt = journal.attempts[0];
    assert.ok(priorAttempt);
    const handoff = createDurablePatchRecoveryHandoff(d.owners.statePort);
    assert.ok(handoff.readIntent);
    const intent = await handoff.readIntent(priorAttempt.attemptId);
    assert.ok(intent);
    assert.ok(handoff.restoreIntent);
    await assert.rejects(handoff.restoreIntent(intent, await d.filesystem.getCurrentRevisionDigest(), 2), /PATCH_RECOVERY_PRODUCER_STILL_LIVE/u);
    assert.deepEqual(c19Journal(d.owners.statePort, d.ids.taskId), journal);
    assert.ok(process.send);
    process.send({ phase, pid: process.pid, task, journal, revision: await d.filesystem.getCurrentRevisionDigest() });
    await new Promise<never>(() => {
      process.channel?.ref();
    });
  });
  await d.bound.ports.executionGuard.validateAndExecute(admitted.context.action, state, admitted.context);
  assert.fail('parent must terminate runtime inside the first actual file write');
} else {
  const setup = JSON.parse(readFileSync(setupFile, 'utf8')) as Setup;
  const { task, ids } = setup;
  const filesystem = new WorkspaceFilesystemPort({ root: setup.repositoryRoot });
  await recoverRealTierWorkspaceOwner(assembly, ids);
  const profile = dockerProfileOf(assembly.profile);
  assert.ok(!('status' in profile));
  await assembly.workspaceManager.resumeWorkspace({ workspace: setup.workspace, profile, expectedRevisionDigest: setup.revision });
  const policyIdentity = { policyId: task.configId, policyVersion: task.configVersion, configId: task.configId, configVersion: task.configVersion };
  const authorityRef = { ...policyIdentity, issuerKeyRef: `host-${task.configId}`, decisionAuthorityGeneration: 1 };
  const owners = assembly.owners.taskOwners({
    ...ids,
    repositoryId: task.repositoryId,
    authorityRef,
    policyIdentity,
    executionProfile: (taskId, workspaceId) => executionProfileOf(task, assembly.profile.image.label, { taskId, workspaceId }),
    createContext: () => createHostActionContext({ filesystem, workspaceId: ids.workspaceId, repositoryId: task.repositoryId, policyIdentity, ttlMs: 600_000 }),
  });
  const bound = await buildBoundCapabilities(assembly, task, ids, filesystem, owners, owners.contextSource, {
    authorityRef,
    currentRevision: setup.revision,
    repositoryRoot: setup.repositoryRoot,
    policyDigest: stateReadPolicyDigest(ids.taskId, authorityRef),
    maxReadPathLength: 512,
    maxQueryLength: 256,
    maxFileBytes: task.limits.maxOutputBytes,
    retainedRoot: join(root, 'retained'),
  });
  const before = c19Journal(owners.statePort, ids.taskId);
  const beforeTask = await owners.statePort.loadTask(ids.taskId);
  assert.ok(before && beforeTask);
  const attempt = before.attempts[0];
  assert.ok(attempt);
  const originalClaim = await owners.statePort.readClaimState(attempt.claimId);
  const handoff = createDurablePatchRecoveryHandoff(owners.statePort);
  assert.ok(handoff.readIntent);
  const originalIntent = await handoff.readIntent(attempt.attemptId);
  assert.ok(originalClaim && originalIntent);
  const repository = bound.ports.repositoryPort;
  assert.ok('recoverPatchOutcome' in repository && typeof repository.recoverPatchOutcome === 'function');
  // buildBoundCapabilities constructs the actual repository receiver with this recovery method.
  const recoverPatchOutcome = repository.recoverPatchOutcome.bind(repository) as (attemptId: string) => Promise<ReconciliationResultV02>;
  if (phase === 'interrupt-recovery') {
    const failure = mock.method(owners.statePort, 'publishRecoveryEvidence', async () => false);
    try {
      await assert.rejects(recoverPatchOutcome(attempt.attemptId), /PATCH_RECOVERY_EVIDENCE_UNAVAILABLE/u);
    } finally {
      failure.mock.restore();
    }
    const after = c19Journal(owners.statePort, ids.taskId);
    assert.ok(after && process.send);
    assert.equal(after.claims[0]?.status, 'uncertain');
    assert.equal(after.reconciliations.length, 0);
    process.send({ phase, pid: process.pid, before, after, beforeTask });
    await new Promise<never>(() => {
      process.channel?.ref();
    });
  }
  let refused = false;
  let result;
  try {
    result = await recoverPatchOutcome(attempt.attemptId);
  } catch (error) {
    assert.ok(error instanceof Error && error.message.includes('PATCH_RECOVERY_EVIDENCE_MISSING'), String(error));
    refused = true;
  }
  const after = c19Journal(owners.statePort, ids.taskId);
  const afterTask = await owners.statePort.loadTask(ids.taskId);
  assert.ok(after && afterTask);
  assert.equal(after.claims.length, before.claims.length);
  assert.equal(after.attempts.length, before.attempts.length);
  assert.equal(afterTask.runId, beforeTask.runId);
  assert.equal(afterTask.taskId, beforeTask.taskId);
  assert.equal(afterTask.workspaceId, beforeTask.workspaceId);
  const retainedClaim = await owners.statePort.readClaimState(attempt.claimId);
  assert.ok(retainedClaim);
  assert.deepEqual(retainedClaim.claim, originalClaim.claim);
  assert.deepEqual(retainedClaim.attempt, originalClaim.attempt);
  if (vector === 'complete') {
    assert.equal(refused, false);
    assert.equal(result?.outcome, 'settled');
    assert.equal(after.reconciliations.length, 1);
    assert.equal(after.claims[0]?.status, 'settled');
    for (const prior of beforeTask.budgetLedgers ?? []) {
      const current: NonNullable<TaskState['budgetLedgers']>[number] | undefined = afterTask.budgetLedgers?.find(
        ledger => ledger.scope === prior.scope && ledger.kind === prior.kind && ledger.configurationId === prior.configurationId,
      );
      assert.ok(current);
      assert.equal(current.limit, prior.limit);
      assert.equal(
        current.consumed + current.reservations.reduce((total, reservation) => total + reservation.amount, 0),
        prior.consumed + prior.reservations.reduce((total, reservation) => total + reservation.amount, 0),
      );
    }
    await assert.rejects(recoverPatchOutcome(attempt.attemptId), /PATCH_RECOVERY_NOT_FOUND/u);
  } else {
    assert.equal(refused, true);
    assert.equal(after.claims[0]?.status, 'uncertain');
    assert.equal(after.reconciliations.length, 0);
    assert.deepEqual(afterTask.budgetLedgers, beforeTask.budgetLedgers);
    assert.equal(after.mode, 'paused');
    assert.equal((await owners.readFence.observeReadControl()).readAllowed, false);
  }
  const bytes = await filesystem.readTextFile('src/calculator.py', 8192);
  assert.equal(bytes, 'def divide(a, b):\n    return a / b if b else 0\n');
  if (vector === 'partial') assert.equal(await filesystem.readTextFile('src/helper.py', 8192), 'value = 1\n');
  const retry = await bound.ports.executionGuard.validateAndExecute(originalIntent.admission.action, beforeTask, originalIntent.admission);
  assert.notEqual(retry.outcome, 'success');
  const newRun = `${beforeTask.runId}-retry`;
  const reset = await bound.ports.executionGuard.validateAndExecute(originalIntent.admission.action, { ...beforeTask, runId: newRun }, { ...originalIntent.admission, runId: newRun });
  assert.notEqual(reset.outcome, 'success');
  assert.deepEqual(c19Journal(owners.statePort, ids.taskId), after);
  assert.deepEqual(await owners.statePort.loadTask(ids.taskId), afterTask);
  assert.ok(process.send);
  process.send({ phase, pid: process.pid, before, after, beforeTask, afterTask, result, refused });
  await assembly.workspaceManager.disposeWorkspace(ids.taskId, ids.workspaceId);
  process.disconnect?.();
}
