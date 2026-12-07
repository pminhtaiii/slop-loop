/** Real Docker-backed C07 journey: rejection fences new work and distinguishes completed, cancelled, and uncertain in-flight operations through real owners, guard, receiver, and executor. */
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { journalSnapshotV02 } from '../../../../src/approvals/control-v02.ts';
import { ApprovalServiceError } from '../../../../src/approvals/service.ts';
import type { RunCommandAction } from '../../../../src/contracts/foundation/uc03.ts';
import { computeActionDigest, computeCanonicalSha256, computeCheckSetDigest } from '../../../../src/contracts/foundation/uc03.ts';
import type { HostActionContext } from '../../../../src/runtime/host-action-context.ts';
import { createHostAssembly } from '../../../../src/runtime/real-tier-assembly.ts';
import { createRealTierInFlightTracker } from '../../../../src/runtime/real-tier-approval-control.ts';
import { mirrorRealTierWorkspace } from '../../../../src/runtime/real-tier-workspace.ts';
import type { BaselineEvidenceCandidate } from '../../../../src/uc03/investigation-types.ts';
import { listUc05CaseFixtures } from './fixtures.ts';
import { advanceInvestigateRevision, counters, createDomain, historyCounts, type RealDomain } from './real-domain.ts';
import type { RealObservation } from './real-results.ts';

function waitForContainerRunning(containerName: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + 10_000;
    const poll = () => {
      execFile('docker', ['inspect', '-f', '{{.State.Running}}', containerName], { encoding: 'utf8' }, (error, stdout) => {
        if (!error && stdout.trim() === 'true') {
          resolve();
          return;
        }
        if (Date.now() >= deadline) {
          reject(new Error(`C07 real container '${containerName}' did not reach running state`));
          return;
        }
        setTimeout(poll, 100);
      });
    };
    poll();
  });
}

async function promptAndReject(
  d: RealDomain,
  actionSuffix: string,
  responseKey: string,
): Promise<{ readonly pendingDecisionId: string; readonly postControlVersion: number; readonly promptsDelta: number; readonly decisionsDelta: number }> {
  const stateAtPrompt = await d.owners.statePort.loadTask(d.ids.taskId);
  assert.ok(stateAtPrompt);
  const authority = await d.owners.statePort.readVerificationAuthoritySnapshot(d.ids.taskId);
  assert.ok(authority);
  const histBefore = await historyCounts(d);

  const cmdPrompt: RunCommandAction = {
    actionId: `c07-${actionSuffix}-${d.ids.taskId}`,
    kind: 'run_command',
    executable: 'pytest',
    argv: ['-v', 'tests/test_calculator.py'],
    workingDirectory: '/workspace/repo',
    purpose: 'reproduction',
  };
  const actionDigest = computeActionDigest(cmdPrompt);
  const facts = {
    taskId: stateAtPrompt.taskId,
    workspaceId: stateAtPrompt.workspaceId,
    repositoryId: stateAtPrompt.repositoryId,
    repositoryRevisionDigest: stateAtPrompt.repositoryRevisionDigest,
    policyIdentity: {
      policyId: authority.policyIdentity.policyId,
      policyVersion: authority.policyIdentity.policyVersion,
      configId: authority.policyIdentity.configId,
      configVersion: authority.policyIdentity.configVersion,
    },
    registeredActionDigest: actionDigest,
    continuationRef: cmdPrompt.actionId,
    role: 'coder' as const,
    safety: { workspaceContained: true, protectedContentAbsent: true, hiddenGradingAbsent: true, policyBypassAbsent: true, testsPreserved: true, commandSourceWritesAbsent: true, isolated: true },
    command: {
      executableRef: cmdPrompt.executable,
      resolvedExecutable: cmdPrompt.executable,
      workingDirectoryRef: 'repository-root' as const,
      workingDirectory: cmdPrompt.workingDirectory ?? '/workspace/repo',
      constrainedCapability: 'constrained-tests' as const,
    },
    patch: null,
    plan: null,
  };
  const elements = {
    action: `${cmdPrompt.executable} ${cmdPrompt.argv.join(' ')}`,
    necessity: 'Run diagnostic check outside default allowlist',
    targets: ['tests/test_calculator.py'],
    consequences: 'Runs constrained pytest command in read-only repository container',
    verificationStatus: 'Command has not executed; container remains read-only',
  };
  const contextSource = d.owners.contextSource as Partial<HostActionContext>;
  assert.equal(typeof contextSource.register, 'function');
  await contextSource.register?.({ action: cmdPrompt, facts, elements });
  const classification = await d.owners.approvalService.classify(cmdPrompt);
  assert.equal(classification, 'APPROVAL_REQUIRED');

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
    responseKey,
  });
  assert.equal(rejected.outcome, 'ok');

  const postList = await d.owners.approvalService.list(d.ids.taskId);
  assert.equal(postList.control.mode, 'rejected');
  await assert.rejects(() => d.owners.approvalService.classify(cmdPrompt));
  const histAfter = await historyCounts(d);
  return {
    pendingDecisionId: pending.decisionId,
    postControlVersion: postList.control.version,
    promptsDelta: histAfter.requests - histBefore.requests,
    decisionsDelta: histAfter.resolutions - histBefore.resolutions,
  };
}

export async function runC07(root: string): Promise<readonly RealObservation[]> {
  const fixture = listUc05CaseFixtures().find(item => item.caseId === 'C07');
  assert.ok(fixture);

  // Sub-journey 1 (real owner + guard + receiver + executor + DockerLifecycleController):
  // Proves completed + real in-flight cancellable Docker container on one task.
  const trackerCancel = createRealTierInFlightTracker();
  const createdCancel = createHostAssembly({ stateRoot: join(root, 'state-c07-cancel') });
  assert.ok('assembly' in createdCancel);
  const asmCancel = createdCancel.assembly;
  const startedContainers: string[] = [];
  let resolveSlowStarted: ((name: string) => void) | undefined;
  let watchSlowStart = false;
  const slowStarted = new Promise<string>(resolve => {
    resolveSlowStarted = resolve;
  });

  const dCancel = await createDomain(asmCancel, root, 'c07-cancel', {
    path: 'tests/test_calculator.py',
    source: 'from src.calculator import divide\nimport pytest\n\ndef test_divide_zero():\n    with pytest.raises(ValueError):\n        divide(1, 0)\n',
    node: 'Investigate',
    inFlightTracker: trackerCancel,
    onExecutionStarted: name => {
      startedContainers.push(name);
      if (watchSlowStart) resolveSlowStarted?.(name);
    },
  });

  // Sub-journey 2 (real owner + guard + receiver + executor + DockerLifecycleController):
  // Proves real in-flight workspace view invalidation during Docker execution -> StructuredCommandExecutor
  // throws CANONICAL_REVISION_CHANGED -> RepositoryCommandReceiver records real 'uncertain' in DurableStatePortV02
  // (DurableStatePortV02 enforces a single activeClaimId per task, so an active cancellable claim and an
  // open uncertain claim are verified across two real tasks without faking claims or receipts).
  const trackerUncertain = createRealTierInFlightTracker();
  const createdUncertain = createHostAssembly({ stateRoot: join(root, 'state-c07-uncertain') });
  assert.ok('assembly' in createdUncertain);
  const asmUncertain = createdUncertain.assembly;
  let uncertainContainerName: string | undefined;
  let resolveUncStarted: ((name: string) => void) | undefined;
  const uncStarted = new Promise<string>(resolve => {
    resolveUncStarted = resolve;
  });
  const dUncertain = await createDomain(asmUncertain, root, 'c07-uncertain', {
    path: 'tests/test_calculator.py',
    source: 'import time\n\ndef test_in_flight_drift():\n    time.sleep(4)\n',
    node: 'Investigate',
    inFlightTracker: trackerUncertain,
    onExecutionStarted: name => {
      uncertainContainerName = name;
      resolveUncStarted?.(name);
    },
  });

  try {
    // 1. Completed operation on dCancel: real Docker check settles cleanly and persists durable baseline.
    const investState = await dCancel.owners.statePort.loadTask(dCancel.ids.taskId);
    assert.ok(investState && investState.node === 'Investigate');
    const check = dCancel.task.requiredChecks[0];
    assert.ok(check?.workingDirectory);
    const completedCmd: RunCommandAction = {
      actionId: `c07-done-${dCancel.ids.taskId}`,
      kind: 'run_command',
      executable: check.executable,
      argv: check.argv,
      workingDirectory: check.workingDirectory,
      purpose: check.purpose,
    };
    const completedAdm = await dCancel.bound.config.trustedExpectedContext?.admissionContextForCheck?.({
      check,
      action: completedCmd,
      currentState: investState,
    });
    assert.ok(completedAdm);
    const completedExec = await dCancel.bound.ports.executionGuard.validateAndExecute(completedCmd, investState, completedAdm);
    assert.equal(completedExec.outcome, 'success');
    const completedReceipt = (completedExec.result as { executionReceipt: { claim: { claimId: string }; attempt: { attemptId: string } } }).executionReceipt;
    assert.ok(completedReceipt.claim.claimId && completedReceipt.attempt.attemptId);

    const baselineCandidate: BaselineEvidenceCandidate = {
      taskId: investState.taskId,
      workspaceId: investState.workspaceId,
      repositoryId: investState.repositoryId,
      acceptanceCriteria: dCancel.task.acceptanceCriteria,
      criteriaDigest: computeCanonicalSha256(dCancel.task.acceptanceCriteria),
      requiredChecks: dCancel.task.requiredChecks,
      expectedPassingCheckIds: [],
      reproductionCheckId: check.checkId,
      expectedTestFiles: ['tests/test_calculator.py'],
      repositorySnapshotDigest: investState.repositoryRevisionDigest,
      checkSetDigest: computeCheckSetDigest(dCancel.task.requiredChecks),
      reproductionFailureSignature: 'ZeroDivisionError',
      checkResults: [{ checkId: check.checkId, outcome: 'fail', outputExcerpt: 'reproduction baseline' }],
      testProtectionDigest: computeCanonicalSha256({ testPaths: ['tests/test_calculator.py'] }),
    };
    const baselineAck = await dCancel.bound.ports.baselineEvidence.persistBaselineEvidence({
      content: baselineCandidate,
      contentDigest: computeCanonicalSha256(baselineCandidate),
    });
    assert.match(baselineAck.evidenceId, /^uc04-baseline:\/\/[0-9a-f]{64}$/);

    // 2. Real cancellable operation on dCancel: long-running pytest runs inside real DockerLifecycleController
    // through ExecutionGuardV02 -> RepositoryCommandReceiver -> StructuredCommandExecutor.
    writeFileSync(join(dCancel.repositoryRoot, 'tests/test_calculator.py'), 'import time\n\ndef test_slow_cancellable():\n    time.sleep(15)\n');
    const slowRev = await dCancel.filesystem.getCurrentRevisionDigest();
    await mirrorRealTierWorkspace(asmCancel, dCancel.ids, dCancel.filesystem, slowRev, dCancel.task.limits.maxOutputBytes, dCancel.task.requiredChecks);
    const slowState = await advanceInvestigateRevision(dCancel, slowRev, [baselineAck.evidenceId], 'Confirm updated long-running check input before running', 'Confirmed long-running check revision');
    const cancelCmd: RunCommandAction = {
      actionId: `c07-cancel-${dCancel.ids.taskId}`,
      kind: 'run_command',
      executable: check.executable,
      argv: check.argv,
      workingDirectory: check.workingDirectory,
      purpose: check.purpose,
    };
    const cancelAdm = await dCancel.bound.config.trustedExpectedContext?.admissionContextForCheck?.({
      check,
      action: cancelCmd,
      currentState: slowState,
    });
    assert.ok(cancelAdm);

    const callsBeforeCancel = asmCancel.runUsageCountersFor(dCancel.ids.taskId, dCancel.ids.runId)?.calls ?? 0;
    watchSlowStart = true;
    const inFlightPromise = dCancel.bound.ports.executionGuard.validateAndExecute(cancelCmd, slowState, cancelAdm);
    const realCancelContainer = await slowStarted;
    assert.match(realCancelContainer, /^ctr-/u);
    await waitForContainerRunning(realCancelContainer);

    const liveSnap = journalSnapshotV02(dCancel.owners.statePort.getJournalSnapshot(dCancel.ids.taskId));
    assert.ok(liveSnap);
    assert.equal(liveSnap.activeClaimId, `claim-${cancelCmd.actionId}`, 'live cancellable operation must hold a real DurableStatePortV02 claim');
    const outstanding = trackerCancel.listOutstanding(dCancel.ids.taskId);
    assert.equal(outstanding.length, 1);
    assert.equal(outstanding[0]?.claimId, `claim-${cancelCmd.actionId}`);
    assert.equal(outstanding[0]?.attemptId, `att-claim-${cancelCmd.actionId}`);
    assert.equal(asmCancel.workspaceManager.hasActiveReaderLease(dCancel.ids.workspaceId), true);

    const cancelReject = await promptAndReject(dCancel, 'cmd', 'c07-reject-cancel');
    assert.equal(cancelReject.promptsDelta, 1);
    assert.equal(cancelReject.decisionsDelta, 1);

    await inFlightPromise;
    const inspectAfterCancel = spawnSync('docker', ['inspect', realCancelContainer], { stdio: 'ignore' });
    assert.notEqual(inspectAfterCancel.status, 0, 'real DockerLifecycleController container must be stopped and cleaned up on rejection');
    assert.equal(asmCancel.workspaceManager.hasActiveReaderLease(dCancel.ids.workspaceId), false, 'cancelled read-only execution must release its workspace lease');
    assert.equal((await dCancel.owners.readFence.observeReadControl()).readAllowed, false);
    assert.equal(asmCancel.runUsageCountersFor(dCancel.ids.taskId, dCancel.ids.runId)?.calls ?? 0, callsBeforeCancel);

    // Completed baseline effect stays intact without rollback.
    const baselineAfter = await dCancel.bound.ports.baselineEvidence.loadBaselineEvidence(dCancel.ids.taskId, dCancel.ids.workspaceId, dCancel.task.repositoryId, baselineAck.evidenceId);
    assert.equal(baselineAfter?.acknowledgement.evidenceId, baselineAck.evidenceId);

    const cancelRecords = trackerCancel.recordsFor(dCancel.ids.taskId);
    const completedCount = cancelRecords.filter(r => r.state === 'completed' && r.claimId === completedReceipt.claim.claimId).length;
    const cancelledCount = cancelRecords.filter(r => r.state === 'cancelled' && r.claimId === `claim-${cancelCmd.actionId}`).length;
    assert.equal(completedCount, 1);
    assert.equal(cancelledCount, 1);

    // 3. Real uncertain operation on dUncertain: real Docker execution encounters workspace view invalidation
    // while running -> StructuredCommandExecutor refuses post-run freshness -> RepositoryCommandReceiver records real 'uncertain' in DurableStatePortV02.
    const uncState = await dUncertain.owners.statePort.loadTask(dUncertain.ids.taskId);
    assert.ok(uncState && uncState.node === 'Investigate');
    const uncCheck = dUncertain.task.requiredChecks[0];
    assert.ok(uncCheck?.workingDirectory);
    const uncCmd: RunCommandAction = {
      actionId: `c07-unc-${dUncertain.ids.taskId}`,
      kind: 'run_command',
      executable: uncCheck.executable,
      argv: uncCheck.argv,
      workingDirectory: uncCheck.workingDirectory,
      purpose: uncCheck.purpose,
    };
    const uncAdm = await dUncertain.bound.config.trustedExpectedContext?.admissionContextForCheck?.({
      check: uncCheck,
      action: uncCmd,
      currentState: uncState,
    });
    assert.ok(uncAdm);
    const uncPromise = dUncertain.bound.ports.executionGuard.validateAndExecute(uncCmd, uncState, uncAdm);
    const realUncContainer = await uncStarted;
    assert.match(realUncContainer, /^ctr-/u);
    await waitForContainerRunning(realUncContainer);
    asmUncertain.workspaceManager.invalidateViews(dUncertain.ids.workspaceId);
    const uncExec = await uncPromise;
    assert.equal(uncExec.outcome, 'uncertain-effect');
    assert.ok(uncertainContainerName && /^ctr-/u.test(uncertainContainerName));

    const uncSnapBefore = journalSnapshotV02(dUncertain.owners.statePort.getJournalSnapshot(dUncertain.ids.taskId));
    assert.ok(uncSnapBefore);
    const uncertainClaimId = `claim-${uncCmd.actionId}`;
    const uncertainAttemptId = `att-${uncertainClaimId}`;
    assert.equal(uncSnapBefore.activeClaimId, uncertainClaimId);
    assert.equal(uncSnapBefore.attempts.find(a => a.attemptId === uncertainAttemptId)?.status, 'uncertain');
    assert.equal(asmUncertain.workspaceManager.hasActiveReaderLease(dUncertain.ids.workspaceId), true, 'real uncertain execution retains its workspace reader lease');

    const callsBeforeUnc = asmUncertain.runUsageCountersFor(dUncertain.ids.taskId, dUncertain.ids.runId)?.calls ?? 0;
    const uncReject = await promptAndReject(dUncertain, 'unc', 'c07-reject-uncertain');
    assert.equal(uncReject.promptsDelta, 1);
    assert.equal(uncReject.decisionsDelta, 1);

    const uncSnapAfter = journalSnapshotV02(dUncertain.owners.statePort.getJournalSnapshot(dUncertain.ids.taskId));
    assert.ok(uncSnapAfter);
    assert.equal(uncSnapAfter.mode, 'rejected');
    assert.equal(uncSnapAfter.activeClaimId, uncertainClaimId, 'rejection must not release or roll back an uncertain claim');
    assert.equal(uncSnapAfter.attempts.find(a => a.attemptId === uncertainAttemptId)?.status, 'uncertain');
    assert.equal(asmUncertain.workspaceManager.hasActiveReaderLease(dUncertain.ids.workspaceId), true, 'rejection must preserve uncertain workspace lease');
    assert.equal((await dUncertain.owners.readFence.observeReadControl()).readAllowed, false);
    assert.equal(asmUncertain.runUsageCountersFor(dUncertain.ids.taskId, dUncertain.ids.runId)?.calls ?? 0, callsBeforeUnc);

    // Resuming while the real uncertain attempt remains open is refused with uncertain.
    await assert.rejects(
      () => dUncertain.owners.approvalService.control({ taskId: dUncertain.ids.taskId, taskVersion: uncReject.postControlVersion, direction: 'resume', responseKey: 'c07-resume' }),
      (error: unknown) => error instanceof ApprovalServiceError && error.outcome === 'uncertain',
    );

    const uncRecords = trackerUncertain.recordsFor(dUncertain.ids.taskId);
    const uncertainCount = uncRecords.filter(r => r.state === 'uncertain' && r.claimId === uncertainClaimId).length;
    assert.equal(uncertainCount, 1);

    const counts = counters();
    counts.approvalPrompts = cancelReject.promptsDelta;
    counts.operatorDecisions = cancelReject.decisionsDelta;
    counts.completedInFlightEffects = completedCount;
    counts.cancelledInFlightOperations = cancelledCount;
    counts.uncertainInFlightEffects = uncertainCount;

    return [
      {
        caseId: 'C07',
        vectorId: 'reject-with-in-flight-work',
        fixtureDigest: fixture.fixtureDigest,
        oracleDigest: fixture.oracle.digest,
        evidenceLevel: 'real',
        outcome: 'rejected',
        counts,
        proof: {
          singleActiveClaimConstraint:
            'DurableStatePortV02 enforces one activeClaimId per task; completed+cancelled and uncertain are verified through real ExecutionGuardV02/RepositoryCommandReceiver/DockerLifecycleController on two real tasks (1 prompt and 1 reject per task)',
          completedTask: {
            taskId: dCancel.ids.taskId,
            prompts: cancelReject.promptsDelta,
            decisions: cancelReject.decisionsDelta,
            completedClaimId: completedReceipt.claim.claimId,
            completedBaselinePreserved: baselineAck.evidenceId,
            cancelledClaimId: `claim-${cancelCmd.actionId}`,
            cancelledContainer: realCancelContainer,
            records: cancelRecords,
          },
          uncertainTask: {
            taskId: dUncertain.ids.taskId,
            prompts: uncReject.promptsDelta,
            decisions: uncReject.decisionsDelta,
            uncertainClaimId,
            uncertainAttemptId,
            uncertainContainer: uncertainContainerName,
            resumeRefusedWithUncertain: true,
            records: uncRecords,
          },
          containersStarted: startedContainers.length + (uncertainContainerName ? 1 : 0),
        },
      },
    ];
  } finally {
    // Remove preserved stopped uncertain container before releasing Docker volumes so teardown leaves zero containers/volumes.
    if (uncertainContainerName) spawnSync('docker', ['rm', '-f', uncertainContainerName], { stdio: 'ignore' });
    await asmCancel.workspaceManager.releaseWorkspace(dCancel.ids.taskId, dCancel.ids.workspaceId);
    await asmUncertain.workspaceManager.releaseWorkspace(dUncertain.ids.taskId, dUncertain.ids.workspaceId);
  }
}
