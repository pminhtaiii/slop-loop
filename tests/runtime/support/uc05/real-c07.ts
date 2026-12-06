/** Real Docker-backed C07 journey: rejection fences new work and distinguishes completed, cancelled, and uncertain in-flight operations without rollback. */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { journalSnapshotV02 } from '../../../../src/approvals/control-v02.ts';
import { ApprovalServiceError } from '../../../../src/approvals/service.ts';
import type { RunCommandAction } from '../../../../src/contracts/foundation/uc03.ts';
import { computeActionDigest, computeCanonicalSha256, computeCheckSetDigest } from '../../../../src/contracts/foundation/uc03.ts';
import type { HostActionContext } from '../../../../src/runtime/host-action-context.ts';
import { approvedPlanBindingDigest, approvedPlanFacts } from '../../../../src/runtime/real-tier-verify-admission.ts';
import { createHostAssembly } from '../../../../src/runtime/real-tier-assembly.ts';
import { createRealTierInFlightTracker } from '../../../../src/runtime/real-tier-approval-control.ts';
import type { BaselineEvidenceCandidate } from '../../../../src/uc03/investigation-types.ts';
import { createTestRepositoryOutcomeReceiptV02 } from '../uc03/state-fixtures.ts';
import { listUc05CaseFixtures } from './fixtures.ts';
import { approvePlan, counters, createDomain } from './real-domain.ts';
import type { RealObservation } from './real-results.ts';

async function historySnapshot(d: Awaited<ReturnType<typeof createDomain>>) {
  const first = await d.owners.approvalService.history(d.ids.taskId, 1);
  const pages = [first];
  for (let page = 2; page <= first.pageCount; page++) pages.push(await d.owners.approvalService.history(d.ids.taskId, page));
  const entries = pages.flatMap(page => JSON.parse(page.content) as Record<string, unknown>[]);
  return {
    requests: new Set(entries.filter(row => row.kind === 'request').map(row => String(row.decisionId))).size,
    resolutions: entries.filter(row => row.kind === 'resolution').length,
  };
}

function waitForContainerRunning(containerName: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + 10_000;
    const poll = () => {
      const inspected = spawnSync('docker', ['inspect', '-f', '{{.State.Running}}', containerName], { encoding: 'utf8' });
      if (inspected.status === 0 && inspected.stdout.trim() === 'true') {
        resolve();
        return;
      }
      if (Date.now() >= deadline) {
        reject(new Error(`C07 live container '${containerName}' did not reach running state`));
        return;
      }
      setTimeout(poll, 100);
    };
    poll();
  });
}

export async function runC07(root: string): Promise<readonly RealObservation[]> {
  const fixture = listUc05CaseFixtures().find(item => item.caseId === 'C07');
  assert.ok(fixture);
  const tracker = createRealTierInFlightTracker();
  const created = createHostAssembly({ stateRoot: join(root, 'state-c07') });
  assert.ok('assembly' in created);
  const assembly = created.assembly;
  const d = await createDomain(assembly, root, 'c07-reject-in-flight', {
    path: 'pyproject.toml',
    source: '[tool.example]\n',
    node: 'Investigate',
    scopedChanges: ['src/calculator.py', 'pyproject.toml'],
    inFlightTracker: tracker,
  });

  const containerName = `uc05-c07-${d.ids.taskId}`.slice(0, 60);
  const abortController = new AbortController();
  let child: ReturnType<typeof spawn> | undefined;
  let cancelledInContainer = false;

  try {
    // 1. Completed operation: settled Docker diagnostic check + durable baseline preserved after rejection.
    const investState = await d.owners.statePort.loadTask(d.ids.taskId);
    assert.ok(investState && investState.node === 'Investigate');
    const check = d.task.requiredChecks[0];
    assert.ok(check?.workingDirectory);
    const completedCmd: RunCommandAction = {
      actionId: `c07-done-${d.ids.taskId}`,
      kind: 'run_command',
      executable: check.executable,
      argv: check.argv,
      workingDirectory: check.workingDirectory,
      purpose: check.purpose,
    };
    const completedAdm = await d.bound.config.trustedExpectedContext?.admissionContextForCheck?.({
      check,
      action: completedCmd,
      currentState: investState,
    });
    assert.ok(completedAdm);
    const completedExec = await d.bound.ports.executionGuard.validateAndExecute(completedCmd, investState, completedAdm);
    assert.equal(completedExec.outcome, 'success');

    const baselineCandidate: BaselineEvidenceCandidate = {
      taskId: investState.taskId,
      workspaceId: investState.workspaceId,
      repositoryId: investState.repositoryId,
      acceptanceCriteria: d.task.acceptanceCriteria,
      criteriaDigest: computeCanonicalSha256(d.task.acceptanceCriteria),
      requiredChecks: d.task.requiredChecks,
      expectedPassingCheckIds: [],
      reproductionCheckId: check.checkId,
      expectedTestFiles: ['tests/test_calculator.py'],
      repositorySnapshotDigest: investState.repositoryRevisionDigest,
      checkSetDigest: computeCheckSetDigest(d.task.requiredChecks),
      reproductionFailureSignature: 'reproduction-verified',
      checkResults: [{ checkId: check.checkId, outcome: 'fail', outputExcerpt: 'reproduction baseline' }],
      testProtectionDigest: computeCanonicalSha256({ testPaths: ['tests/test_calculator.py'] }),
    };
    const baselineAck = await d.bound.ports.baselineEvidence.persistBaselineEvidence({
      content: baselineCandidate,
      contentDigest: computeCanonicalSha256(baselineCandidate),
    });
    assert.match(baselineAck.evidenceId, /^uc04-baseline:\/\/[0-9a-f]{64}$/);

    // Transition to AwaitPlan and approve the plan so Patch work begins.
    const prePlan = await d.owners.statePort.loadTask(d.ids.taskId);
    assert.ok(prePlan);
    await d.owners.statePort.transition(
      {
        ...prePlan,
        stateVersion: prePlan.stateVersion + 1,
        node: 'AwaitPlan',
        plan: d.plan,
        activeDecisionId: d.plan.decisionRef,
        nextAction: 'await-plan-approval',
      },
      prePlan.stateVersion,
    );
    await approvePlan(d);
    const patchState = await d.owners.statePort.loadTask(d.ids.taskId);
    assert.ok(patchState && patchState.node === 'Patch');

    // 2. Uncertain operation: claimed and started repair patch recorded with uncertain outcome in durable journal.
    const resolver = d.bound.config.admissionContext;
    assert.equal(typeof resolver, 'function');
    if (typeof resolver !== 'function') throw new Error('patch admission unavailable');
    const uncertainPatch = '--- a/src/calculator.py\n+++ b/src/calculator.py\n@@ -1,2 +1,2 @@\n def divide(a, b):\n-    return a / b\n+    return a / b  # uncertain-op\n';
    const admittedUncertain = await resolver({ task: d.task, state: patchState, patchContent: uncertainPatch, targetPaths: ['src/calculator.py'] });
    assert.ok(admittedUncertain && !('outcome' in admittedUncertain));
    const claimUncertain = await d.owners.statePort.claim(admittedUncertain.context);
    assert.ok(claimUncertain.claimId);
    const executorUncertain = {
      adapterIdentity: assembly.executor.getAdapterIdentity(),
      processIncarnation: assembly.executor.getProcessIncarnation(),
      fencingGeneration: assembly.executor.getFencingGeneration(),
      payloadDigest: admittedUncertain.context.actionDigest,
    };
    const attemptUncertain = await d.owners.statePort.beginAttempt(claimUncertain.claimId, executorUncertain);
    assert.ok(attemptUncertain.attemptId);
    const uncertainReceipt = createTestRepositoryOutcomeReceiptV02(claimUncertain, attemptUncertain, admittedUncertain.context, {
      receiptId: 'c07-uncertain-outcome',
      outcome: 'uncertain',
    });
    const uncertainRecorded = await d.owners.statePort.recordOutcome(uncertainReceipt);
    assert.deepEqual(uncertainRecorded, { outcome: 'uncertain', receiptId: 'c07-uncertain-outcome' });

    // 3. Active cancellable operation: real Docker sleep container aborted on reject.
    child = spawn('docker', ['run', '--rm', '--name', containerName, assembly.metadata.imageId, 'python', '-c', 'import time; time.sleep(30)'], {
      signal: abortController.signal,
      stdio: 'ignore',
    });
    child.on('error', () => undefined);
    await waitForContainerRunning(containerName);
    tracker.registerCancellable({
      taskId: d.ids.taskId,
      claimId: 'claim-c07-cancellable',
      attemptId: 'att-c07-cancellable',
      cancel: () => {
        cancelledInContainer = true;
        abortController.abort();
        child?.kill('SIGKILL');
        spawnSync('docker', ['rm', '-f', containerName], { stdio: 'ignore' });
        return 'cancelled';
      },
    });

    const stateAtPrompt = await d.owners.statePort.loadTask(d.ids.taskId);
    assert.ok(stateAtPrompt && stateAtPrompt.node === 'Patch');
    const histBefore = await historySnapshot(d);
    const journalBefore = journalSnapshotV02(d.owners.statePort.getJournalSnapshot(d.ids.taskId));
    assert.ok(journalBefore);
    const callsBefore = assembly.runUsageCountersFor(d.ids.taskId, d.ids.runId)?.calls ?? 0;

    // Trigger pending approval through the real approval service while in-flight work is active, then reject it.
    const authority = await d.owners.statePort.readVerificationAuthoritySnapshot(d.ids.taskId);
    assert.ok(authority);
    const plan = stateAtPrompt.plan;
    const planDecisionRef = plan?.decisionRef;
    assert.ok(plan && planDecisionRef);
    const planBindingDigest = approvedPlanBindingDigest(d.task, stateAtPrompt, planDecisionRef);
    assert.ok(planBindingDigest);
    const cmdPrompt: RunCommandAction = {
      actionId: `c07-cmd-${d.ids.taskId}`,
      kind: 'run_command',
      executable: 'pytest',
      argv: ['-v', 'tests/test_calculator.py'],
      workingDirectory: '/workspace/repo',
      purpose: 'reproduction',
    };
    const facts = approvedPlanFacts(d.task, stateAtPrompt, plan, planDecisionRef, authority, planBindingDigest, cmdPrompt);
    const actionDigest = computeActionDigest(cmdPrompt);
    const elements = {
      action: `${cmdPrompt.executable} ${cmdPrompt.argv.join(' ')}`,
      necessity: plan.strategy,
      targets: ['tests/test_calculator.py'],
      consequences: 'Runs constrained pytest command in read-only repository container',
      verificationStatus: 'Command has not executed; container remains read-only',
    };
    const contextSource = d.owners.contextSource as Partial<HostActionContext>;
    assert.equal(typeof contextSource.register, 'function');
    await contextSource.register?.({ action: cmdPrompt, facts, elements });
    const evaluated = await d.owners.approvalService.evaluatePolicy(cmdPrompt, {
      planApplicability: 'approved-plan',
      planBindingDigest,
      planDecisionRef,
    });
    assert.equal(evaluated.result, 'APPROVAL_REQUIRED');
    const pending = await d.owners.approvalService.requestDecision({
      decisionId: cmdPrompt.actionId,
      actionKind: 'action',
      normalizedActionDigest: actionDigest,
      taskId: stateAtPrompt.taskId,
      workspaceId: stateAtPrompt.workspaceId,
      repositoryRevisionDigest: stateAtPrompt.repositoryRevisionDigest,
      policyId: facts.policyIdentity.policyId,
      policyVersion: facts.policyIdentity.policyVersion,
      status: 'pending',
    });
    assert.equal(pending.status, 'pending');

    const view = await d.owners.approvalService.show(d.ids.taskId, pending.decisionId);
    assert.equal(view.control.mode, 'waiting');
    const rejected = await d.owners.approvalService.decide({
      taskId: d.ids.taskId,
      decisionId: pending.decisionId,
      taskVersion: view.control.version,
      requestVersion: view.presentation.requestVersion,
      presentationDigest: view.presentation.presentationDigest,
      decision: 'reject',
      responseKey: 'c07-reject-key',
    });
    assert.equal(rejected.outcome, 'ok');

    const postList = await d.owners.approvalService.list(d.ids.taskId);
    assert.equal(postList.control.mode, 'rejected');
    assert.equal(cancelledInContainer, true);
    assert.equal(abortController.signal.aborted, true);
    const postContainer = spawnSync('docker', ['inspect', containerName], { stdio: 'ignore' });
    assert.notEqual(postContainer.status, 0, 'cancelled Docker container must be stopped and removed');

    // Completed baseline effect stays intact; uncertain claim remains unresolved without rollback or false release.
    const baselineAfter = await d.bound.ports.baselineEvidence.loadBaselineEvidence(d.ids.taskId, d.ids.workspaceId, d.task.repositoryId, baselineAck.evidenceId);
    assert.equal(baselineAfter?.acknowledgement.evidenceId, baselineAck.evidenceId);
    const snapAfter = journalSnapshotV02(d.owners.statePort.getJournalSnapshot(d.ids.taskId));
    assert.ok(snapAfter);
    assert.equal(snapAfter.mode, 'rejected');
    assert.equal(snapAfter.activeClaimId, claimUncertain.claimId);
    assert.equal(snapAfter.claims.length, journalBefore.claims.length);
    assert.equal(snapAfter.attempts.length, journalBefore.attempts.length);
    assert.equal(snapAfter.attempts.find(a => a.attemptId === attemptUncertain.attemptId)?.status, 'uncertain');
    assert.equal((await d.owners.readFence.observeReadControl()).readAllowed, false);

    // Resuming while the uncertain attempt remains open is refused with uncertain; re-proposing work is blocked with zero side effects.
    await assert.rejects(
      () => d.owners.approvalService.control({ taskId: d.ids.taskId, taskVersion: postList.control.version, direction: 'resume', responseKey: 'c07-resume' }),
      (error: unknown) => error instanceof ApprovalServiceError && error.outcome === 'uncertain',
    );
    assert.equal(
      await resolver({
        task: d.task,
        state: stateAtPrompt,
        patchContent: '--- a/pyproject.toml\n+++ b/pyproject.toml\n@@ -1 +1 @@\n-[tool.example]\n+[tool.c07]\n',
        targetPaths: ['pyproject.toml'],
      }),
      undefined,
    );
    await assert.rejects(() =>
      d.owners.approvalService.evaluatePolicy(cmdPrompt, {
        planApplicability: 'approved-plan',
        planBindingDigest,
        planDecisionRef,
      }),
    );
    assert.equal(assembly.runUsageCountersFor(d.ids.taskId, d.ids.runId)?.calls ?? 0, callsBefore);

    const records = tracker.recordsFor(d.ids.taskId);
    const histAfter = await historySnapshot(d);
    const counts = counters();
    counts.approvalPrompts = histAfter.requests - histBefore.requests;
    counts.operatorDecisions = histAfter.resolutions - histBefore.resolutions;
    counts.completedInFlightEffects = records.filter(row => row.state === 'completed').length;
    counts.cancelledInFlightOperations = records.filter(row => row.state === 'cancelled').length;
    counts.uncertainInFlightEffects = records.filter(row => row.state === 'uncertain').length;

    return [
      {
        caseId: 'C07',
        vectorId: 'reject-with-in-flight-work',
        fixtureDigest: fixture.fixtureDigest,
        oracleDigest: fixture.oracle.digest,
        evidenceLevel: 'real',
        outcome: postList.control.mode,
        counts,
        proof: {
          completedBaselinePreserved: baselineAck.evidenceId,
          cancelledContainerStopped: cancelledInContainer && abortController.signal.aborted,
          uncertainClaimRetained: snapAfter.activeClaimId,
          records,
        },
      },
    ];
  } finally {
    abortController.abort();
    child?.kill('SIGKILL');
    spawnSync('docker', ['rm', '-f', containerName], { stdio: 'ignore' });
    await assembly.workspaceManager.releaseWorkspace(d.ids.taskId, d.ids.workspaceId);
  }
}
