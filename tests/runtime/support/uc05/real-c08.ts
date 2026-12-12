/** Real C08 control-only journeys; shared observations also serve C10's rejected-task attempts. */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { ApprovalServiceError } from '../../../../src/approvals/service.ts';
import type { ApprovalHistoryPage } from '../../../../src/approvals/history.ts';
import { journalSnapshotV02, type JournalSnapshotV02 } from '../../../../src/approvals/control-v02.ts';
import type { ApprovalTaskControl } from '../../../../src/contracts/approvals/contracts.ts';
import { computeActionDigest, computeCanonicalSha256, type RunCommandAction } from '../../../../src/contracts/foundation/uc03.ts';
import { computeWorkspaceVolumeIds } from '../../../../src/foundation/docker-workspace-policy.ts';
import { createRuntimeReviewer } from '../../../../src/foundation/reviewer.ts';
import type { HostActionContext } from '../../../../src/runtime/host-action-context.ts';
import { createHostAssembly, type RealTierAssembly } from '../../../../src/runtime/real-tier-assembly.ts';
import { realTierApprovalProfile } from '../../../../src/runtime/real-tier-owners.ts';
import { runUC03GraphV02 } from '../../../../src/uc03/graph-v02.ts';
import { runUC03Graph } from '../../../../src/uc03/graph.ts';
import { counters, createDomain, type RealDomain } from './real-domain.ts';
import { listUc05CaseFixtures } from './fixtures.ts';
import type { RealObservation } from './real-results.ts';

export interface ControlPhase {
  readonly name: string;
  readonly history: readonly ApprovalHistoryPage[];
  readonly entries: readonly Record<string, unknown>[];
  readonly requests: number;
  readonly humanResolutions: number;
  readonly developerDirections: number;
  readonly stateDigest: string;
  readonly repositoryDigest: string;
  readonly budgetDigest: string;
  readonly replanCount: number;
  readonly modelCalls: number;
  readonly control: ApprovalTaskControl;
  readonly journal: JournalSnapshotV02;
  readonly ownedVolumes: readonly string[];
}

/** Observe all public history pages and actual owner accounting, without granting execution. */
export async function controlPhase(d: RealDomain, assembly: RealTierAssembly, name: string): Promise<ControlPhase> {
  const first = await d.owners.approvalService.history(d.ids.taskId, 1);
  const pages = [first];
  for (let page = 2; page <= first.pageCount; page++) pages.push(await d.owners.approvalService.history(d.ids.taskId, page));
  const entries: Record<string, unknown>[] = [];
  for (const page of pages) {
    const value: unknown = JSON.parse(page.content);
    assert.ok(Array.isArray(value));
    for (const row of value) {
      assert.ok(typeof row === 'object' && row !== null && !Array.isArray(row));
      entries.push(row as Record<string, unknown>);
    }
  }
  const state = await d.owners.statePort.loadTask(d.ids.taskId);
  const journal = journalSnapshotV02(d.owners.statePort.getJournalSnapshot(d.ids.taskId));
  assert.ok(state && journal);
  const requestIds = entries
    .filter(row => row.kind === 'request')
    .map(row => {
      assert.equal(typeof row.decisionId, 'string');
      return row.decisionId;
    });
  return {
    name,
    history: pages,
    entries,
    requests: new Set(requestIds).size,
    humanResolutions: entries.filter(row => row.kind === 'resolution').length,
    developerDirections: entries.filter(row => row.kind === 'direction').length,
    stateDigest: computeCanonicalSha256(state),
    repositoryDigest: await d.filesystem.getCurrentRevisionDigest(),
    budgetDigest: computeCanonicalSha256(state.budgetLedgers),
    replanCount: state.replanCount,
    modelCalls: assembly.runUsageCountersFor(d.ids.taskId, d.ids.runId)?.calls ?? 0,
    control: (await d.owners.approvalService.list(d.ids.taskId)).control,
    journal,
    ownedVolumes: [...new Set([...Object.values(computeWorkspaceVolumeIds(d.ids.taskId, d.ids.workspaceId)), ...assembly.controller.getWorkspaceViewVolumes(d.ids.workspaceId)])],
  };
}

/** Reject through the actual operator service; no durable records are edited by the driver. */
export async function rejectDecision(d: RealDomain, decisionId: string): Promise<void> {
  const view = await d.owners.approvalService.show(d.ids.taskId, decisionId);
  const result = await d.owners.approvalService.decide({
    taskId: d.ids.taskId,
    decisionId,
    taskVersion: view.control.version,
    requestVersion: view.presentation.requestVersion,
    presentationDigest: view.presentation.presentationDigest,
    decision: 'reject',
    responseKey: `reject-${decisionId}`,
  });
  assert.equal(result.outcome, 'ok');
}

/** Host-only policy registration; explicitly advertises no constrained executor capability. */
export async function registerPolicyOnlyCommand(d: RealDomain, assembly: RealTierAssembly, action: RunCommandAction): Promise<void> {
  const state = await d.owners.statePort.loadTask(d.ids.taskId);
  const authority = await d.owners.statePort.readVerificationAuthoritySnapshot(d.ids.taskId);
  assert.ok(state && authority);
  const { policyId, policyVersion, configId, configVersion } = authority.policyIdentity;
  const source = d.owners.contextSource as Partial<HostActionContext>;
  assert.equal(typeof source.register, 'function');
  assert.ok(source.register);
  await source.register({
    action,
    facts: {
      taskId: state.taskId,
      workspaceId: state.workspaceId,
      repositoryId: state.repositoryId,
      repositoryRevisionDigest: state.repositoryRevisionDigest,
      policyIdentity: { policyId, policyVersion, configId, configVersion },
      registeredActionDigest: computeActionDigest(action),
      continuationRef: action.actionId,
      role: 'coder',
      safety: {
        workspaceContained: action.workingDirectory === '/workspace/repo',
        protectedContentAbsent: true,
        hiddenGradingAbsent: true,
        policyBypassAbsent: true,
        testsPreserved: true,
        commandSourceWritesAbsent: true,
        isolated: assembly.workspaceManager.getWorkspace(d.ids.workspaceId)?.taskId === d.ids.taskId,
      },
      patch: null,
      command: {
        executableRef: action.executable,
        resolvedExecutable: action.executable,
        workingDirectoryRef: 'repository-root',
        workingDirectory: action.workingDirectory,
        constrainedCapability: null,
      },
      plan: null,
    },
    elements: {
      action: 'Inspect command policy only',
      necessity: 'Control-only UC05 acceptance',
      targets: ['tests/'],
      consequences: 'No execution is requested or permitted by this registration',
      verificationStatus: 'Command has not executed',
    },
  });
}

/** Preserve raw expected refusals; unrelated errors cannot become a paused or forbidden result. */
export async function controlRefusal(operation: () => Promise<unknown>): Promise<{ readonly outcome: string | null; readonly reasonCode: string | null; readonly messagePrefix: string }> {
  try {
    await operation();
  } catch (error) {
    assert.ok(error instanceof Error);
    return {
      outcome: error instanceof ApprovalServiceError ? error.outcome : null,
      reasonCode: error instanceof ApprovalServiceError ? error.reasonCode : null,
      messagePrefix: error.message.split(':')[0] ?? '',
    };
  }
  assert.fail('Expected a public boundary refusal');
}

/** Compare effect/accounting channels while permitting separately observed owner control changes. */
export function noControlEffects(before: ControlPhase, after: ControlPhase): void {
  assert.equal(after.repositoryDigest, before.repositoryDigest);
  assert.equal(after.budgetDigest, before.budgetDigest);
  assert.equal(after.replanCount, before.replanCount);
  assert.equal(after.modelCalls, before.modelCalls);
  assert.deepEqual(after.journal.claims, before.journal.claims);
  assert.deepEqual(after.journal.attempts, before.journal.attempts);
}

async function requestPlan(d: RealDomain): Promise<string> {
  const state = await d.owners.statePort.loadTask(d.ids.taskId);
  const plan = state?.plan;
  assert.ok(state && plan?.decisionRef);
  const binding = {
    decisionId: plan.decisionRef,
    actionKind: 'fix_plan' as const,
    normalizedActionDigest: computeCanonicalSha256({
      actionId: plan.decisionRef,
      kind: 'approve_fix_plan',
      planVersion: plan.planVersion,
      strategyDigest: plan.strategyDigest,
      diagnosisEvidenceRefs: plan.evidenceRefs,
      checkSetDigest: plan.checkSetDigest,
    }),
    taskId: state.taskId,
    workspaceId: state.workspaceId,
    repositoryRevisionDigest: state.repositoryRevisionDigest,
    policyId: d.task.configId,
    policyVersion: d.task.configVersion,
    planVersion: plan.planVersion,
    strategyDigest: plan.strategyDigest,
    baselineRef: plan.baselineRef,
    evidenceRefs: plan.evidenceRefs,
    criteriaDigest: computeCanonicalSha256(state.acceptanceCriteria),
    checkSetDigest: plan.checkSetDigest,
    status: 'pending' as const,
  };
  assert.equal((await d.bound.ports.approvalPort.requestDecision(binding)).status, 'pending');
  return binding.decisionId;
}

/** C08 counts from before the initial request through feedback/direction; directions remain separate. */
export async function runC08(root: string): Promise<readonly RealObservation[]> {
  const fixture = listUc05CaseFixtures().find(item => item.caseId === 'C08');
  assert.ok(fixture);
  const observations: RealObservation[] = [];
  for (const vector of ['feedback-only', 'resume', 'revise', 'end'] as const) {
    const created = createHostAssembly({ stateRoot: join(root, `state-c08-${vector}`) });
    assert.ok('assembly' in created);
    const assembly = created.assembly;
    const d = await createDomain(assembly, root, `c08-${vector}`, { path: 'pyproject.toml', source: '[tool.example]\n' });
    try {
      const state = await d.owners.statePort.loadTask(d.ids.taskId);
      assert.ok(state);
      const profile = realTierApprovalProfile(assembly.profile.approvalPolicy.profileVersion);
      const rule = profile.commandRules[0];
      assert.ok(rule);
      const action: RunCommandAction = {
        actionId: `policy-only-${vector}`,
        kind: 'run_command',
        executable: rule.executableRef,
        argv: [...rule.argvPrefix],
        workingDirectory: '/workspace/repo',
        purpose: 'reproduction',
      };
      await registerPolicyOnlyCommand(d, assembly, action);
      const classificationBefore = await d.owners.approvalService.classify(action);
      assert.equal(classificationBefore, 'ALLOWED');
      const before = await controlPhase(d, assembly, 'before-initial-request');
      const decisionId = await requestPlan(d);
      const pending = await controlPhase(d, assembly, 'after-pending-request');
      await rejectDecision(d, decisionId);
      const rejected = await controlPhase(d, assembly, 'after-human-rejection');
      const originalRejection = rejected.entries.filter(row => row.kind === 'resolution');
      assert.equal(originalRejection.length, 1);
      assert.equal(originalRejection[0]?.decision, 'rejected');
      const graphWait = await runUC03GraphV02(d.task, d.bound.ports, d.bound.config, state);
      assert.equal(graphWait.state?.node, 'AwaitFeedback');
      const held = await controlPhase(d, assembly, 'after-rejection-graph-before-focal-event');
      assert.equal(held.control.mode, 'rejected');
      const heldClassification = await controlRefusal(() => d.owners.approvalService.classify(action));
      assert.equal(heldClassification.outcome, 'paused');
      const heldRead = await controlRefusal(() => d.bound.ports.repositoryPort.searchCode('divide'));
      assert.equal(heldRead.messagePrefix, 'TASK_PAUSED_OR_HELD');
      let event: Readonly<Record<string, unknown>>;
      if (vector === 'feedback-only') {
        const current = await d.owners.statePort.loadTask(d.ids.taskId);
        assert.ok(current?.plan);
        const revisedPlan = { ...current.plan, diagnosis: 'Additional supplied facts: preserve the original test and investigate the denominator' };
        // The shared public graph admits supplied feedback; the narrower v0.2 route omits it.
        const feedback = await runUC03Graph(
          d.task,
          {
            statePort: d.bound.ports.statePort,
            approvalPort: d.bound.ports.approvalPort,
            repositoryPort: d.bound.ports.repositoryPort,
            modelPort: d.bound.ports.modelPort,
            reviewerPort: createRuntimeReviewer({
              model: d.bound.ports.reviewerModelPort,
              resolveRepoDigest: async task => (await d.owners.statePort.loadTask(task.taskId))?.repositoryRevisionDigest,
            }),
            executionGuard: d.bound.ports.executionGuard,
            baselineEvidenceWriter: d.bound.ports.baselineEvidence,
            hostAuthority: d.bound.ports.hostAuthority,
            configPort: d.bound.ports.configPort,
            replanPort: d.bound.ports.replanPort,
          },
          { mode: 'production', generationV02: d.bound.config.generation, trustedExpectedContext: d.bound.config.trustedExpectedContext, revisedPlan },
          current,
        );
        assert.equal(feedback.outcome, 'needs-info');
        event = {
          outcome: feedback.outcome,
          node: feedback.state?.node,
          reasons: feedback.reasons,
          publicInput: 'shared public runUC03Graph.revisedPlan without trustedDirection',
          feedbackDigest: computeCanonicalSha256(revisedPlan),
        };
      } else {
        const direction = await d.owners.approvalService.control({ taskId: d.ids.taskId, taskVersion: held.control.version, direction: vector, responseKey: `explicit-${vector}` });
        assert.equal(direction.outcome, 'ok');
        assert.equal(direction.safeReasonCode, 'direction-recorded');
        event = { ...direction };
      }
      const after = await controlPhase(d, assembly, 'after-focal-event');
      noControlEffects(before, after);
      assert.equal(after.stateDigest, held.stateDigest);
      assert.equal(after.control.mode, vector === 'feedback-only' ? 'rejected' : vector === 'end' ? 'ended' : 'runnable');
      assert.deepEqual(
        after.entries.filter(row => row.kind === 'resolution'),
        originalRejection,
      );
      assert.equal(after.requests - held.requests, 0);
      assert.equal(after.humanResolutions - held.humanResolutions, 0);
      assert.equal(after.developerDirections - held.developerDirections, vector === 'feedback-only' ? 0 : 1);
      const directions = after.entries.filter(row => row.kind === 'direction');
      if (vector !== 'feedback-only') {
        assert.equal(directions[0]?.direction, vector);
        assert.equal(directions[0]?.safeScopeRef, decisionId);
        assert.equal(directions[0]?.taskId, d.ids.taskId);
      }
      const classificationAfter = vector === 'resume' || vector === 'revise' ? await d.owners.approvalService.classify(action) : await controlRefusal(() => d.owners.approvalService.classify(action));
      if (typeof classificationAfter === 'string') assert.equal(classificationAfter, 'ALLOWED');
      else assert.equal(classificationAfter.outcome, 'paused');
      const counts = counters();
      counts.approvalPrompts = after.requests - before.requests;
      counts.operatorDecisions = after.humanResolutions - before.humanResolutions;
      counts.claimAcquisitions = after.journal.claims.length - before.journal.claims.length;
      counts.actionDispatches = after.journal.attempts.length - before.journal.attempts.length;
      counts.toolDispatches = counts.actionDispatches;
      counts.modelDispatches = after.modelCalls - before.modelCalls;
      counts.planSlotsConsumed = after.replanCount - before.replanCount;
      observations.push({
        caseId: 'C08',
        vectorId: vector,
        fixtureDigest: fixture.fixtureDigest,
        oracleDigest: fixture.oracle.digest,
        evidenceLevel: 'real',
        outcome: vector === 'feedback-only' ? 'paused' : 'direction-recorded',
        counts,
        proof: {
          composition: 'production-bound-capabilities',
          ids: d.ids,
          phases: [before, pending, rejected, held, after],
          classificationBefore,
          action,
          configuredRule: rule,
          taskRequiredChecks: d.task.requiredChecks,
          policyOnlyRegistration: true,
          constrainedExecutionCapabilityAdvertised: false,
          heldClassification,
          heldRead,
          event,
          classificationAfter,
          originalRejection,
          directionCount: after.developerDirections - before.developerDirections,
          focalWindow: {
            requests: after.requests - held.requests,
            humanResolutions: after.humanResolutions - held.humanResolutions,
            developerDirections: after.developerDirections - held.developerDirections,
          },
          counterScope: {
            startsBeforeInitialRequest: true,
            humanResolutionsExcludeDirections: true,
            noConfiguredCheckOrAgentExecution: true,
            noBackgroundUnrelatedTaskOrConcurrentRequest: true,
            noInFlightCancellationReconciliationOrRefund: true,
          },
          profileDigest: assembly.metadata.profileDigest,
          imageId: assembly.metadata.imageId,
        },
      });
    } finally {
      await assembly.workspaceManager.disposeWorkspace(d.ids.taskId, d.ids.workspaceId);
    }
  }
  return observations;
}
