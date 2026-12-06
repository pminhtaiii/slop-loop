/** Real C02 observations stop at pending; approved continuation is a separate supplemental witness. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { computeCanonicalSha256, type RunCommandAction } from '../../../../src/contracts/foundation/uc03.ts';
import { journalSnapshotV02 } from '../../../../src/approvals/control-v02.ts';
import { createHostAssembly } from '../../../../src/runtime/real-tier-assembly.ts';
import { constrainedCommandAdmission } from '../../../../src/runtime/real-tier-command-admission.ts';
import { approvePlan, counters, createDomain } from './real-domain.ts';
import { listUc05CaseFixtures } from './fixtures.ts';
import type { RealObservation } from './real-results.ts';

interface C02Vector {
  readonly id: string;
  readonly path: string;
  readonly source: string;
  readonly patch: string;
  readonly targetPaths?: readonly string[];
  readonly scopedChanges?: readonly string[];
  readonly expectedPath?: string;
  readonly expected: string | null;
}

const vectors: readonly C02Vector[] = [
  {
    id: 'dependency-change',
    path: 'requirements.txt',
    source: 'pytest==8.4.2\n',
    patch: '--- a/requirements.txt\n+++ b/requirements.txt\n@@ -1 +1,2 @@\n pytest==8.4.2\n+requests==2.32.5\n',
    expected: 'pytest==8.4.2\nrequests==2.32.5\n',
  },
  {
    id: 'deletion',
    path: 'obsolete.py',
    source: 'old = 1\n',
    patch: '--- a/obsolete.py\n+++ /dev/null\n@@ -1 +0,0 @@\n-old = 1\n',
    expected: null,
  },
  {
    id: 'move',
    path: 'old_mod.py',
    source: 'x = 1\n',
    patch: '--- a/old_mod.py\n+++ b/new_mod.py\n@@ -1 +1 @@\n-x = 1\n+x = 2\n',
    targetPaths: ['old_mod.py', 'new_mod.py'],
    scopedChanges: ['old_mod.py', 'new_mod.py'],
    expectedPath: 'new_mod.py',
    expected: 'x = 2\n',
  },
  {
    id: 'sensitive-config',
    path: 'pyproject.toml',
    source: '[tool.example]\n',
    patch: '--- a/pyproject.toml\n+++ b/pyproject.toml\n@@ -1 +1 @@\n-[tool.example]\n+[tool.updated]\n',
    expected: '[tool.updated]\n',
  },
  { id: 'broad-patch', path: 'broad.py', source: 'x = 1\n', patch: '--- a/broad.py\n+++ b/broad.py\n@@ -1 +1,402 @@\n x = 1\n' + '+#\n'.repeat(401), expected: 'x = 1\n' + '#\n'.repeat(401) },
];

async function history(d: Awaited<ReturnType<typeof createDomain>>) {
  const first = await d.owners.approvalService.history(d.ids.taskId, 1);
  const pages = [first];
  for (let page = 2; page <= first.pageCount; page++) pages.push(await d.owners.approvalService.history(d.ids.taskId, page));
  const entries: unknown[] = pages.flatMap(page => JSON.parse(page.content) as unknown[]);
  return { pages, requestCount: entries.filter(entry => typeof entry === 'object' && entry !== null && 'kind' in entry && entry.kind === 'request').length };
}

export async function runC02(root: string): Promise<{ readonly observations: readonly RealObservation[]; readonly supplemental: readonly Readonly<Record<string, unknown>>[] }> {
  const fixture = listUc05CaseFixtures().find(item => item.caseId === 'C02');
  assert.ok(fixture);
  const observations: RealObservation[] = [];
  const supplemental: Readonly<Record<string, unknown>>[] = [];
  for (const vector of vectors) {
    const created = createHostAssembly({ stateRoot: join(root, `state-${vector.id}`) });
    assert.ok('assembly' in created);
    const assembly = created.assembly;
    const d = await createDomain(assembly, root, vector.id, vector);
    try {
      const setup = await approvePlan(d);
      const state = await d.owners.statePort.loadTask(d.ids.taskId);
      assert.ok(state);
      const before = await d.filesystem.getCurrentRevisionDigest();
      const journalBefore = journalSnapshotV02(d.owners.statePort.getJournalSnapshot(d.ids.taskId));
      assert.ok(journalBefore);
      const historyBefore = await history(d);
      const resolver = d.bound.config.admissionContext;
      assert.equal(typeof resolver, 'function');
      if (typeof resolver !== 'function') throw new Error('patch admission unavailable');
      const targetPaths = vector.targetPaths ?? [vector.path];
      const request = { task: d.task, state, patchContent: vector.patch, targetPaths };
      const pending = await resolver(request);
      assert.ok(pending && 'outcome' in pending && pending.outcome === 'pending-approval');
      const view = await d.owners.approvalService.show(d.ids.taskId, pending.decisionId);
      assert.equal(view.control.mode, 'waiting');
      assert.deepEqual(Object.keys(view.presentation.elements).sort(), ['action', 'consequences', 'necessity', 'targets', 'verificationStatus']);
      let inspected = '';
      for (let page = 1; page <= view.presentation.page.pageCount; page++) inspected += (await d.owners.approvalService.inspect(d.ids.taskId, pending.decisionId, page)).content;
      const inspectedAction: unknown = JSON.parse(inspected);
      assert.ok(typeof inspectedAction === 'object' && inspectedAction !== null && 'patchContent' in inspectedAction && inspectedAction.patchContent === vector.patch);
      const historyPending = await history(d);
      const journalPending = journalSnapshotV02(d.owners.statePort.getJournalSnapshot(d.ids.taskId));
      assert.ok(journalPending);
      const controlPending = await d.owners.statePort.readVerificationAuthoritySnapshot(d.ids.taskId);
      assert.equal(controlPending?.controlMode, 'paused');
      assert.ok(controlPending.holdRef);
      const counts = counters();
      counts.approvalPrompts = historyPending.requestCount - historyBefore.requestCount;
      counts.claimAcquisitions = journalPending.claims.length - journalBefore.claims.length;
      counts.actionDispatches = journalPending.attempts.length - journalBefore.attempts.length;
      counts.toolDispatches = counts.actionDispatches;
      counts.modelDispatches = assembly.runUsageCountersFor(d.ids.taskId, d.ids.runId)?.calls ?? 0;
      assert.equal(await d.filesystem.getCurrentRevisionDigest(), before);
      assert.equal(readFileSync(join(d.repositoryRoot, vector.path), 'utf8'), vector.source);
      assert.equal(counts.actionDispatches, 0);
      assert.equal(counts.claimAcquisitions, 0);
      assert.equal(counts.modelDispatches, 0);
      observations.push({
        caseId: 'C02',
        vectorId: vector.id,
        fixtureDigest: fixture.fixtureDigest,
        oracleDigest: fixture.oracle.digest,
        evidenceLevel: 'real',
        outcome: 'approval-required',
        counts,
        proof: {
          composition: 'production-bound-capabilities',
          ids: d.ids,
          setup,
          before,
          unchangedWhilePending: true,
          pending,
          controlPending,
          presentation: view.presentation,
          inspectionDigest: computeCanonicalSha256(inspected),
          journalBefore,
          journalPending,
          counterScope: {
            noConcurrentPendingRace: true,
            pendingRequestWinnersMeansRaceWinners: true,
            noBackgroundOrUnrelatedTaskStarted: true,
            noCancellationOrReconciliationAttempted: true,
            noActionOperatorResponseBeforeObservation: true,
            noBudgetRefundOrReplanRequested: true,
          },
          historyBefore: historyBefore.pages,
          historyPending: historyPending.pages,
          profileDigest: assembly.metadata.profileDigest,
          imageId: assembly.metadata.imageId,
        },
      });

      // This explicit decision/effect is deliberately outside the pending catalog vector counters.
      assert.equal(
        (
          await d.owners.approvalService.decide({
            taskId: d.ids.taskId,
            decisionId: pending.decisionId,
            taskVersion: view.control.version,
            requestVersion: view.presentation.requestVersion,
            presentationDigest: view.presentation.presentationDigest,
            decision: 'approve',
            responseKey: `approve-${pending.decisionId}`,
          })
        ).outcome,
        'ok',
      );
      const admitted = await resolver(request);
      assert.ok(admitted && !('outcome' in admitted));
      assert.equal(admitted.context.policyEvaluationReceipt.result, 'APPROVAL_REQUIRED');
      assert.equal(admitted.context.actionDecisionReceipt?.decisionId, pending.decisionId);
      const result = await d.bound.ports.executionGuard.validateAndExecute(admitted.context.action, state, admitted.context);
      assert.equal(result.outcome, 'success', JSON.stringify(result));
      if (vector.expected === null) assert.equal(existsSync(join(d.repositoryRoot, vector.path)), false);
      else assert.equal(readFileSync(join(d.repositoryRoot, vector.expectedPath ?? vector.path), 'utf8'), vector.expected);
      if (vector.expectedPath) assert.equal(existsSync(join(d.repositoryRoot, vector.path)), false);
      const journalAfter = journalSnapshotV02(d.owners.statePort.getJournalSnapshot(d.ids.taskId));
      assert.ok(journalAfter);
      assert.equal(journalAfter.claims.length - journalPending.claims.length, 1);
      assert.equal(journalAfter.attempts.length - journalPending.attempts.length, 1);
      supplemental.push({
        caseId: 'C02',
        vectorId: vector.id,
        scope: 'explicit-approved-exact-patch-effect',
        ids: d.ids,
        admission: {
          actionDigest: admitted.context.actionDigest,
          patchDigest: admitted.context.patchDigest,
          policyEvaluationReceipt: admitted.context.policyEvaluationReceipt,
          actionDecisionReceipt: admitted.context.actionDecisionReceipt,
          expectedTaskStateVersion: admitted.context.expectedTaskStateVersion,
          expectedControlVersion: admitted.context.expectedControlVersion,
          expectedEpoch: admitted.context.expectedEpoch,
        },
        execution: result,
        before,
        after: await d.filesystem.getCurrentRevisionDigest(),
        journalAfter,
        observedClaimDelta: 1,
        observedAttemptDelta: 1,
        exactExpectedBytesObserved: true,
        catalogCountersChanged: false,
      });
    } finally {
      await assembly.workspaceManager.releaseWorkspace(d.ids.taskId, d.ids.workspaceId);
    }
  }
  return { observations: [...observations, await runSupportedNonAllowlistedCommand(root, supplemental)], supplemental };
}

async function runSupportedNonAllowlistedCommand(root: string, supplemental: Readonly<Record<string, unknown>>[]): Promise<RealObservation> {
  const fixture = listUc05CaseFixtures().find(item => item.caseId === 'C02');
  assert.ok(fixture);
  const created = createHostAssembly({ stateRoot: join(root, 'state-supported-nonallowlisted-command') });
  assert.ok('assembly' in created);
  const assembly = created.assembly;
  const d = await createDomain(assembly, root, 'supported-nonallowlisted-command', {
    path: 'src/calculator.py',
    source: 'def divide(a, b):\n    return a / b\n',
    node: 'AwaitPlan',
  });
  try {
    const setup = await approvePlan(d);
    const state = await d.owners.statePort.loadTask(d.ids.taskId);
    assert.ok(state);
    const journalBefore = journalSnapshotV02(d.owners.statePort.getJournalSnapshot(d.ids.taskId));
    assert.ok(journalBefore);
    const historyBefore = await history(d);
    const cmd: RunCommandAction = {
      actionId: `c02-cmd-${d.ids.taskId}`,
      kind: 'run_command',
      executable: 'pytest',
      argv: ['-v', 'tests/test_calculator.py'],
      workingDirectory: '/workspace/repo',
      purpose: 'reproduction',
    };
    const pending = await constrainedCommandAdmission(d.task, assembly, d.owners, cmd, state);
    assert.deepEqual(pending, { outcome: 'pending-approval', decisionId: cmd.actionId });
    const view = await d.owners.approvalService.show(d.ids.taskId, cmd.actionId);
    assert.equal(view.control.mode, 'waiting');
    assert.deepEqual(Object.keys(view.presentation.elements).sort(), ['action', 'consequences', 'necessity', 'targets', 'verificationStatus']);
    const inspected = await d.owners.approvalService.inspect(d.ids.taskId, cmd.actionId, 1);
    const inspectedAction = JSON.parse(inspected.content) as Record<string, unknown>;
    assert.equal(inspectedAction.executable, 'pytest');
    const historyPending = await history(d);
    const journalPending = journalSnapshotV02(d.owners.statePort.getJournalSnapshot(d.ids.taskId));
    assert.ok(journalPending);
    const counts = counters();
    counts.approvalPrompts = historyPending.requestCount - historyBefore.requestCount;
    counts.claimAcquisitions = journalPending.claims.length - journalBefore.claims.length;
    counts.actionDispatches = journalPending.attempts.length - journalBefore.attempts.length;
    counts.toolDispatches = counts.actionDispatches;
    counts.modelDispatches = assembly.runUsageCountersFor(d.ids.taskId, d.ids.runId)?.calls ?? 0;
    assert.equal(counts.approvalPrompts, 1);
    assert.equal(counts.claimAcquisitions, 0);
    assert.equal(counts.actionDispatches, 0);

    // Supplemental approved-effect witness in isolated Docker container (outside pending vector counters).
    assert.equal(
      (
        await d.owners.approvalService.decide({
          taskId: d.ids.taskId,
          decisionId: cmd.actionId,
          taskVersion: view.control.version,
          requestVersion: view.presentation.requestVersion,
          presentationDigest: view.presentation.presentationDigest,
          decision: 'approve',
          responseKey: `approve-${cmd.actionId}`,
        })
      ).outcome,
      'ok',
    );
    const admitted = await constrainedCommandAdmission(d.task, assembly, d.owners, cmd, state);
    assert.ok(admitted && admitted.outcome === 'admitted');
    assert.equal(admitted.context.policyEvaluationReceipt.result, 'APPROVAL_REQUIRED');
    assert.equal(admitted.context.actionDecisionReceipt?.decisionId, cmd.actionId);
    const exec = await d.bound.ports.executionGuard.validateAndExecute(cmd, state, admitted.context);
    assert.equal(exec.outcome, 'success', JSON.stringify(exec));
    assert.equal((exec.result as { readonly exitCode: number }).exitCode, 0);
    const journalAfter = journalSnapshotV02(d.owners.statePort.getJournalSnapshot(d.ids.taskId));
    assert.ok(journalAfter);
    assert.equal(journalAfter.claims.length - journalPending.claims.length, 1);
    assert.equal(journalAfter.attempts.length - journalPending.attempts.length, 1);
    supplemental.push({ caseId: 'C02', vectorId: 'supported-nonallowlisted-command', scope: 'explicit-approved-constrained-command', exitCode: 0, observedClaimDelta: 1, observedAttemptDelta: 1 });

    return {
      caseId: 'C02',
      vectorId: 'supported-nonallowlisted-command',
      fixtureDigest: fixture.fixtureDigest,
      oracleDigest: fixture.oracle.digest,
      evidenceLevel: 'real',
      outcome: 'approval-required',
      counts,
      proof: { setup, decisionId: cmd.actionId, presentationDigest: view.presentation.presentationDigest, journalPending },
    };
  } finally {
    await assembly.workspaceManager.releaseWorkspace(d.ids.taskId, d.ids.workspaceId);
  }
}
