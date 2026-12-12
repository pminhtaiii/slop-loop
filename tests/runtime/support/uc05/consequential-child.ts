/** Actual operation child: observation-only suspension, external kill, durable fresh-PID refusal. */
import assert from 'node:assert/strict';
import { journalSnapshotV02 } from '../../../../src/approvals/control-v02.ts';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { teacherAssembly, repairedDomain, prepareOperation, executeOperation, stateOf, decide, auditDecision, type TeacherSetup } from '../../approvals/teacher-integration.ts';
import { WorkspaceFilesystemPort } from '../../../../src/foundation/host-filesystem-port.ts';
import { createHostActionContext } from '../../../../src/runtime/host-action-context.ts';
import { executionProfileOf } from '../../../../src/runtime/real-tier-execution-profile.ts';
import { stateReadPolicyDigest } from '../../../../src/persistence/adapters/state-port-v02-read-fence.ts';
import { buildBoundCapabilities } from '../../../../src/runtime/real-tier-task-producers.ts';
import { attachRealTierWorkspace } from '../../../../src/runtime/real-tier-workspace.ts';
import { computeCanonicalSha256 } from '../../../../src/contracts/foundation/uc03.ts';

const [setupPath, root, phase, family, window] = process.argv.slice(2);
assert.ok(
  setupPath && root && ['effect', 'restore'].includes(phase ?? '') && ['commit', 'push', 'upgrade'].includes(family ?? '') && ['spent', 'post-effect', 'settled', 'complete'].includes(window ?? ''),
);
const setup = JSON.parse(readFileSync(setupPath, 'utf8')) as TeacherSetup;
let armed = false;
let checkpoint: (() => Promise<void>) | undefined;
const assembly = await teacherAssembly(setup, async stage => {
  if (armed && stage === window) await checkpoint?.();
});
const retainedFile = join(root, 'operation.json');
if (phase === 'effect') {
  const d = await repairedDomain(assembly);
  if (family === 'push') {
    const first = await prepareOperation(d, { kind: 'git-commit', message: 'Export repaired source for interrupted push' }, assembly);
    await executeOperation(d, first);
  }
  if (family === 'upgrade') {
    const first = await prepareOperation(d, { kind: 'install-package', packageId: 'uc05-demo', version: '1.0.0' }, assembly);
    await executeOperation(d, first);
  }
  const intent =
    family === 'commit'
      ? { kind: 'git-commit' as const, message: 'Export interrupted repaired source' }
      : family === 'push'
        ? { kind: 'git-push' as const, remoteId: 'task-local', destinationBranch: 'feature/interrupted' }
        : { kind: 'install-package' as const, packageId: 'uc05-demo', version: '2.0.0' };
  const operationId = await prepareOperation(d, intent, assembly);
  await decide(d, operationId, 'approve');
  const commands = d.bound.consequentialCommands;
  assert.ok(commands);
  assert.deepEqual(await commands.admit(operationId, await stateOf(d)), { outcome: 'admitted' });
  const workspace = await assembly.workspaceManager.within(d.ids.workspaceId, 'checkpoint-metadata', undefined, async () => assembly.workspaceManager.getWorkspace(d.ids.workspaceId));
  assert.ok(workspace);
  writeFileSync(retainedFile, JSON.stringify({ task: d.task, ids: d.ids, repositoryRoot: d.repositoryRoot, revision: (await stateOf(d)).repositoryRevisionDigest, workspace, operationId }));
  checkpoint = async () => {
    const task = await stateOf(d);
    const record = await d.owners.statePort.consequentialOperations().loadForRecovery(operationId);
    const journal = d.owners.statePort.getJournalSnapshot(d.task.taskId);
    writeFileSync(join(root, 'checkpoint.json'), JSON.stringify({ pid: process.pid, task, record, journal, audit: auditDecision(assembly, d, operationId) }));
    assert.ok(process.send);
    process.send({ phase: 'checkpoint', pid: process.pid, operationId, window, family });
    await new Promise<never>(() => {
      process.channel?.ref();
    });
  };
  armed = true;
  const result = await commands.execute(operationId, await stateOf(d));
  if (window === 'complete') {
    assert.ok('exitCode' in result);
    assert.equal(result.exitCode, 0);
    await checkpoint();
  }
  assert.fail('parent must kill the live production child at the requested seam');
} else {
  const saved = JSON.parse(readFileSync(retainedFile, 'utf8'));
  const { task, ids, operationId } = saved;
  const filesystem = new WorkspaceFilesystemPort({ root: saved.repositoryRoot });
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
  const before = await owners.statePort.loadTask(ids.taskId);
  assert.ok(before);
  const journal = owners.statePort.getJournalSnapshot(ids.taskId);
  const prior = await owners.statePort.consequentialOperations().loadForRecovery(operationId);
  assert.equal(prior.spent, true);
  const checkpoint = JSON.parse(readFileSync(join(root, 'checkpoint.json'), 'utf8'));
  assert.deepEqual(auditDecision(assembly, { task, ids }, operationId), checkpoint.audit);
  const readControl = await owners.readFence.observeReadControl();
  const retainedJournal = journalSnapshotV02(journal);
  const checkpointJournal = journalSnapshotV02(checkpoint.journal);
  assert.ok(retainedJournal);
  assert.ok(checkpointJournal?.activeAuthorityRef);
  assert.equal(computeCanonicalSha256(journal), computeCanonicalSha256(checkpoint.journal));
  assert.deepEqual(prior, checkpoint.record);
  assert.deepEqual(before, checkpoint.task);
  assert.equal(readControl.controlVersion, checkpointJournal.controlVersion);
  assert.equal(readControl.revisionDigest, checkpoint.task.repositoryRevisionDigest);
  assert.equal(readControl.policyDigest, stateReadPolicyDigest(ids.taskId, checkpointJournal.activeAuthorityRef));
  assert.equal(readControl.mode, retainedJournal.mode);
  assert.equal(readControl.holdRef, retainedJournal.holdRef);
  assert.equal(readControl.readAllowed, retainedJournal.mode === 'runnable' && retainedJournal.holdRef === null);
  if (window === 'post-effect' || window === 'spent') {
    assert.equal(prior.phase, 'spent-intent');
    assert.equal(retainedJournal.activeClaimId, prior.claimId);
    assert.equal(retainedJournal.claims.find(entry => entry.claimId === prior.claimId)?.status, 'attempting');
    assert.equal(retainedJournal.attempts.find(entry => entry.attemptId === prior.attemptId)?.status, 'attempting');
    assert.deepEqual(before, checkpoint.task);
    for (const scope of ['task', 'run'])
      for (const kind of ['timeoutMs', 'maxOutputBytes', 'maxCpuSeconds', 'maxMemoryBytes', 'maxProcessCount']) {
        const ledger = before.budgetLedgers?.find(entry => entry.scope === scope && entry.kind === kind);
        assert.ok(ledger?.reservations.some(reservation => reservation.keyedId === operationId && reservation.amount > 0));
      }
  }
  let recovery = '';
  try {
    await attachRealTierWorkspace(assembly, ids, authorityRef);
    recovery = 'attached';
  } catch (error) {
    assert.ok(error instanceof Error);
    recovery = error.message;
  }
  assert.ok(recovery === 'attached' || /WORKSPACE_(?:ATTACHMENT_HELD|OWNER_REQUIRED)/.test(recovery), recovery);
  if (window === 'post-effect' || window === 'spent') assert.equal(recovery, 'WORKSPACE_ATTACHMENT_HELD');
  const bound = await buildBoundCapabilities(assembly, task, ids, filesystem, owners, owners.contextSource, {
    authorityRef,
    currentRevision: saved.revision,
    repositoryRoot: saved.repositoryRoot,
    policyDigest: stateReadPolicyDigest(ids.taskId, authorityRef),
    maxReadPathLength: 512,
    maxQueryLength: 256,
    maxFileBytes: task.limits.maxOutputBytes,
    retainedRoot: join(root, 'retained'),
  });
  const commands = bound.consequentialCommands;
  assert.ok(commands);
  const refused = await commands.execute(operationId, before);
  assert.deepEqual(refused, { outcome: 'refused', reason: prior.phase === 'settled' ? 'operation-already-complete' : 'operation-uncertain' });
  assert.equal(((await commands.execute(operationId, { ...before, runId: `${before.runId}-new` })) as { outcome: string }).outcome, 'refused');
  assert.equal(computeCanonicalSha256(owners.statePort.getJournalSnapshot(ids.taskId)), computeCanonicalSha256(journal));
  assert.deepEqual(await owners.statePort.loadTask(ids.taskId), before);
  assert.deepEqual(auditDecision(assembly, { task, ids }, operationId), checkpoint.audit);
  assert.deepEqual(await owners.statePort.consequentialOperations().loadForRecovery(operationId), checkpoint.record);
  if (window === 'settled') {
    const linked = await owners.statePort.consequentialOperations().attachSettlement(operationId);
    assert.equal(linked.phase, 'settled');
  }
  writeFileSync(
    join(root, 'restored.json'),
    JSON.stringify({ pid: process.pid, recovery, readControl, prior, after: await owners.statePort.consequentialOperations().loadForRecovery(operationId), task: before, journal, refused }),
  );
  assert.ok(process.send);
  process.send({ phase: 'restored', pid: process.pid, recovery });
  process.disconnect?.();
}
