/** Actual teacher acceptance entry: real owners, operator CLI, guard, receiver and Docker effects. */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createWorkspaceProvisioner, loadWorkspaceProvisioning } from '../../../src/foundation/docker-workspace-provisioning.ts';
import { createHostAssembly, type RealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import type { ConsequentialStage } from '../../../src/foundation/consequential-command.ts';
import type { ConsequentialIntent } from '../../../src/foundation/consequential-command-scripts.ts';
import { runApprovalCli } from '../../../src/approvals/cli.ts';
import { computeCanonicalSha256, type TaskState } from '../../../src/contracts/foundation/uc03.ts';
import { createDomain, createDomainRoot, approvePlan, historyCounts, type RealDomain } from '../support/uc05/real-domain.ts';
import { prepareVerificationApproval } from '../../../src/uc03/post-patch-verification-authority.ts';
import { journalSnapshotV02 } from '../../../src/approvals/control-v02.ts';

const PATCH = '--- a/src/calculator.py\n+++ b/src/calculator.py\n@@ -1,2 +1,4 @@\n def divide(a, b):\n+    if b == 0:\n+        raise ValueError("divisor")\n     return a / b\n';
export interface TeacherSetup {
  readonly operatorConfig: string;
  readonly environmentFile: string;
}
export async function teacherAssembly(setup: TeacherSetup, onStage?: (stage: ConsequentialStage) => Promise<void>): Promise<RealTierAssembly> {
  const config = JSON.parse(readFileSync(setup.operatorConfig, 'utf8'));
  const env = JSON.parse(readFileSync(setup.environmentFile, 'utf8'));
  assert.equal(env.ANTHROPIC_API_KEY, 'sentinel-key-0123456789abcdef');
  const provisioning = await loadWorkspaceProvisioning(createWorkspaceProvisioner(config));
  assert.ok('kind' in provisioning, `authentic original provisioning must load: ${JSON.stringify(provisioning)}`);
  const created = createHostAssembly({
    env,
    stateRoot: dirname(config.selectedStore),
    workspaceProvisioning: provisioning,
    fetch: async () => {
      throw new Error('TEACHER_PROVIDER_DISPATCH_FORBIDDEN');
    },
    consequentialCommands: { policy: { actualMainBranch: 'trunk', protectedBranches: ['release'], remoteId: 'task-local', packageId: 'uc05-demo' }, ...(onStage ? { onStage } : {}) },
  });
  assert.ok('assembly' in created, JSON.stringify('reasonCode' in created ? created.reasonCode : 'assembly missing'));
  return created.assembly;
}
export async function stateOf(d: RealDomain): Promise<TaskState> {
  const state = await d.owners.statePort.loadTask(d.task.taskId);
  assert.ok(state);
  return state;
}
export async function decide(d: RealDomain, id: string, decision: 'approve' | 'reject'): Promise<void> {
  const view = await d.owners.approvalService.show(d.task.taskId, id);
  const result = await runApprovalCli(
    [
      'decide',
      '--task',
      d.task.taskId,
      '--request',
      id,
      '--task-version',
      String(view.control.version),
      '--request-version',
      String(view.presentation.requestVersion),
      '--presentation-digest',
      view.presentation.presentationDigest,
      '--decision',
      decision,
      '--response-key',
      `teacher-${id}-${decision}`,
    ],
    d.owners.approvalService,
  );
  assert.equal(result.exitCode, 0, result.output);
}
export async function repairedDomain(assembly: RealTierAssembly): Promise<RealDomain> {
  const root = createDomainRoot(assembly, 'uc05-teacher-');
  const d = await createDomain(assembly, root, 'ordinary-patch');
  assert.equal(assembly.consequentialForTask(d.task.taskId), d.bound.consequentialCommands);
  assert.equal(assembly.consequentialForTask('unbound-foreign-task'), undefined);
  await approvePlan(d);
  const state = await stateOf(d);
  const action = {
    actionId: `teacher-repair-${d.task.taskId}`,
    kind: 'apply_patch' as const,
    patchContent: PATCH,
    targetPaths: ['src/calculator.py'],
    baseRevisionDigest: state.repositoryRevisionDigest,
  };
  const resolver = d.bound.config.admissionContext;
  assert.equal(typeof resolver, 'function');
  assert.ok(typeof resolver === 'function');
  const admission = await resolver({ task: d.task, state, patchContent: PATCH, targetPaths: action.targetPaths, actionId: action.actionId });
  assert.ok(admission && !('outcome' in admission));
  const result = await d.bound.ports.executionGuard.validateAndExecute(action, state, admission.context);
  assert.equal(result.outcome, 'success', JSON.stringify(result));
  assert.notEqual((await stateOf(d)).repositoryRevisionDigest, state.repositoryRevisionDigest);
  assert.match(readFileSync(join(d.repositoryRoot, 'src/calculator.py'), 'utf8'), /raise ValueError/);
  const repaired = await stateOf(d);
  const snapshot = await d.owners.statePort.readVerificationAuthoritySnapshot(d.task.taskId);
  assert.ok(snapshot && state.plan?.decisionRef);
  const prepared = prepareVerificationApproval(d.task, repaired, snapshot, state.plan.decisionRef);
  assert.ok(prepared);
  assert.equal((await d.bound.ports.approvalPort.requestDecision(prepared.binding)).status, 'pending');
  await decide(d, prepared.binding.decisionId, 'approve');
  const currentSnapshot = await d.owners.statePort.readVerificationAuthoritySnapshot(d.task.taskId);
  assert.ok(currentSnapshot);
  const currentApproval = prepareVerificationApproval(d.task, await stateOf(d), currentSnapshot, state.plan.decisionRef);
  assert.ok(currentApproval);
  assert.equal((await d.owners.statePort.recordVerificationApproval(currentApproval.request)).outcome, 'approved');
  return d;
}
export async function prepareOperation(d: RealDomain, intent: ConsequentialIntent): Promise<string> {
  console.log(JSON.stringify({ phase: 'prepare', kind: intent.kind, taskId: d.task.taskId }));
  const commands = d.bound.consequentialCommands;
  assert.ok(commands);
  const prepared = await commands.prepare(intent, await stateOf(d));
  assert.equal(prepared.outcome, 'prepared', JSON.stringify(prepared));
  assert.ok(prepared.outcome === 'prepared');
  assert.equal(prepared.risk, 'HIGH');
  const pending = await commands.admit(prepared.operationId, await stateOf(d));
  assert.deepEqual(pending, { outcome: 'pending-approval', decisionId: prepared.operationId });
  const shown = await d.owners.approvalService.show(d.task.taskId, prepared.operationId);
  const inspect = await d.owners.approvalService.inspect(d.task.taskId, prepared.operationId, 1);
  assert.match(JSON.stringify(shown), /Risk: HIGH/);
  assert.match(inspect.content, new RegExp(prepared.action.executable));
  assert.deepEqual(await commands.execute(prepared.operationId, await stateOf(d)), { outcome: 'refused', reason: 'admission-required' });
  return prepared.operationId;
}
export async function executeOperation(d: RealDomain, id: string): Promise<unknown> {
  console.log(JSON.stringify({ phase: 'approve-and-execute', operationId: id }));
  const commands = d.bound.consequentialCommands;
  assert.ok(commands);
  await decide(d, id, 'approve');
  assert.deepEqual(await commands.admit(id, await stateOf(d)), { outcome: 'admitted' });
  const result = await commands.execute(id, await stateOf(d));
  assert.equal((result as { outcome: string }).outcome, 'success', JSON.stringify(result));
  const record = await d.owners.statePort.consequentialOperations().loadForRecovery(id);
  assert.equal(record.phase, 'settled');
  assert.equal(record.spent, true);
  assert.ok(record.outcomeReceiptId);
  return result;
}

async function otherTeacherCases(setup: TeacherSetup): Promise<Record<string, unknown>[]> {
  const assembly = await teacherAssembly(setup);
  const root = createDomainRoot(assembly, 'uc05-teacher-other-');
  const d = await createDomain(assembly, root, 'teacher-other', { path: 'notes.txt', source: 'remove this task-owned note\n' });
  await approvePlan(d);
  const state = await stateOf(d);
  const action = {
    actionId: `teacher-command-${d.task.taskId}`,
    kind: 'run_command' as const,
    executable: 'pytest',
    argv: ['-q', 'tests/test_calculator.py', '--tb=short'],
    workingDirectory: '/workspace/repo',
  };
  const resolver = d.bound.constrainedCommandAdmission;
  assert.ok(resolver);
  const journalBefore = journalSnapshotV02(d.owners.statePort.getJournalSnapshot(d.task.taskId));
  assert.ok(journalBefore);
  const pending = await resolver(action, state);
  assert.ok(pending?.outcome === 'pending-approval');
  const journalPending = journalSnapshotV02(d.owners.statePort.getJournalSnapshot(d.task.taskId));
  assert.ok(journalPending);
  assert.deepEqual(journalPending.claims, journalBefore.claims);
  assert.deepEqual(journalPending.attempts, journalBefore.attempts);
  await decide(d, pending.decisionId, 'approve');
  const current = await stateOf(d);
  const admitted = await resolver(action, current);
  assert.ok(admitted?.outcome === 'admitted');
  const result = await d.bound.ports.executionGuard.validateAndExecute(action, current, admitted.context);
  assert.equal(result.outcome, 'success', JSON.stringify(result));
  assert.equal((result.result as { exitCode: number }).exitCode, 0);
  const patch = '--- a/notes.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-remove this task-owned note\n';
  const patchResolver = d.bound.config.admissionContext;
  assert.ok(typeof patchResolver === 'function');
  const deletion = await patchResolver({ task: d.task, state: await stateOf(d), patchContent: patch, targetPaths: ['notes.txt'], actionId: `teacher-delete-${d.task.taskId}` });
  assert.ok(deletion && 'outcome' in deletion && deletion.outcome === 'pending-approval');
  assert.equal(readFileSync(join(d.repositoryRoot, 'notes.txt'), 'utf8'), 'remove this task-owned note\n');
  await decide(d, deletion.decisionId, 'approve');
  const afterDecision = await stateOf(d);
  const approved = await patchResolver({ task: d.task, state: afterDecision, patchContent: patch, targetPaths: ['notes.txt'], actionId: `teacher-delete-${d.task.taskId}` });
  assert.ok(approved && !('outcome' in approved));
  const removed = await d.bound.ports.executionGuard.validateAndExecute(approved.context.action, afterDecision, approved.context);
  assert.equal(removed.outcome, 'success', JSON.stringify(removed));
  assert.equal(
    (await d.filesystem.readDir('')).some(entry => entry.name === 'notes.txt'),
    false,
  );
  return [
    { criterion: 'supported-nonallowlisted-command', outcome: 'pass', taskId: d.task.taskId, decisionId: pending.decisionId },
    { criterion: 'approved-deletion', outcome: 'pass', taskId: d.task.taskId, decisionId: deletion.decisionId },
  ];
}
export async function inspectArtifact(assembly: RealTierAssembly, d: RealDomain, verb: 'measure' | 'consume' | 'refs' = 'measure'): Promise<unknown> {
  return assembly.workspaceManager.within(d.ids.workspaceId, 'teacher-inspection', undefined, async scope => {
    const lease = await assembly.workspaceManager.acquireReadLease(d.ids.workspaceId, undefined, scope);
    try {
      const view = assembly.workspaceManager.getActiveCommandView(d.ids.workspaceId);
      assert.ok(view);
      return await assembly.controller.consequentialHelper(view, verb, { operationId: 'inspection', kind: 'git-commit' }, scope);
    } finally {
      await lease.release();
    }
  });
}
export async function runTeacher(setup: TeacherSetup, evidencePath: string): Promise<void> {
  const assembly = await teacherAssembly(setup);
  const d = await repairedDomain(assembly);
  const commands = d.bound.consequentialCommands;
  assert.ok(commands);
  const rows: Record<string, unknown>[] = [];
  const initialSource = await d.filesystem.getCurrentRevisionDigest();
  const beforeSecret = await historyCounts(d);
  writeFileSync(join(d.repositoryRoot, '.env'), 'UC05_SAMPLE=harmless\n');
  try {
    await assert.rejects(d.bound.ports.repositoryPort.readFile('.env'), /PROTECTED_PATH_FORBIDDEN/);
  } finally {
    rmSync(join(d.repositoryRoot, '.env'));
  }
  assert.deepEqual(await historyCounts(d), beforeSecret);
  rows.push({ criterion: 'actual-guarded-env-read', outcome: 'pass', prompts: 0, protectedBytesReturned: 0 });
  for (const branch of ['main', 'master', 'development', 'uc05-artifact', 'trunk', 'release']) {
    assert.deepEqual(await commands.prepare({ kind: 'git-push', remoteId: 'task-local', destinationBranch: branch }, await stateOf(d)), { outcome: 'refused', reason: 'finite-intent-required' });
  }
  assert.deepEqual(await historyCounts(d), beforeSecret);
  const packageV1 = await prepareOperation(d, { kind: 'install-package', packageId: 'uc05-demo', version: '1.0.0' });
  assert.equal(((await inspectArtifact(assembly, d, 'consume')) as { version: string }).version, '');
  await executeOperation(d, packageV1);
  assert.equal(((await commands.consume(await stateOf(d))) as { version: string }).version, '1.0.0');
  rows.push({ criterion: 'offline-install', outcome: 'pass', operationId: packageV1 });
  const packageV2 = await prepareOperation(d, { kind: 'install-package', packageId: 'uc05-demo', version: '2.0.0' });
  assert.equal(((await inspectArtifact(assembly, d, 'consume')) as { version: string }).version, '1.0.0');
  await executeOperation(d, packageV2);
  assert.equal(((await commands.consume(await stateOf(d))) as { version: string }).version, '2.0.0');
  rows.push({ criterion: 'active-consumer-upgrade', outcome: 'pass', operationId: packageV2 });
  const commit = await prepareOperation(d, { kind: 'git-commit', message: 'Export actual repaired calculator' });
  const beforeCommit = (await inspectArtifact(assembly, d)) as { head: string };
  assert.equal(beforeCommit.head, '');
  await executeOperation(d, commit);
  const afterCommit = (await inspectArtifact(assembly, d)) as { head: string };
  assert.match(afterCommit.head, /^[a-f0-9]{40}$/);
  rows.push({ criterion: 'commit-repaired-source', outcome: 'pass', operationId: commit, head: afterCommit.head });
  const push = await prepareOperation(d, { kind: 'git-push', remoteId: 'task-local', destinationBranch: 'feature/teacher' });
  assert.deepEqual(await inspectArtifact(assembly, d, 'refs'), {});
  await executeOperation(d, push);
  assert.deepEqual(await inspectArtifact(assembly, d, 'refs'), { 'refs/heads/feature/teacher': afterCommit.head });
  rows.push({ criterion: 'local-feature-push', outcome: 'pass', operationId: push });
  const rejected = await prepareOperation(d, { kind: 'git-commit', message: 'Rejected duplicate export' });
  await decide(d, rejected, 'reject');
  assert.equal(((await commands.execute(rejected, await stateOf(d))) as { outcome: string }).outcome, 'refused');
  assert.equal((await commands.prepare({ kind: 'git-commit', message: 'Alternate rejected spelling' }, await stateOf(d))).outcome, 'refused');
  rows.push({ criterion: 'reject-equivalent-intent', outcome: 'pass', operationId: rejected });
  assert.equal(await d.filesystem.getCurrentRevisionDigest(), initialSource);
  rows.push(...(await otherTeacherCases(setup)));
  const report = {
    tier: 'real',
    pid: process.pid,
    image: assembly.profile.image.imageId,
    ids: d.ids,
    rows,
    sourceRevision: initialSource,
    history: await historyCounts(d),
    journalDigest: computeCanonicalSha256(d.owners.statePort.getJournalSnapshot(d.task.taskId)),
    limitations: ['exported artifact commit', 'workspace-local bare remote', 'managed package consumer; pytest unchanged', 'no provider dispatch'],
  };
  mkdirSync(dirname(evidencePath), { recursive: true });
  writeFileSync(evidencePath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ status: 'pass', tier: 'real', criteria: rows.length, evidencePath }));
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [operatorConfig, environmentFile, evidencePath] = process.argv.slice(2);
  assert.ok(operatorConfig && environmentFile && evidencePath);
  await runTeacher({ operatorConfig, environmentFile }, evidencePath);
}
