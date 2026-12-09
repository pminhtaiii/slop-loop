/** Actual owner material-plan approvals and charged allowances across process restart. */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { computeActionDigest, computeCanonicalSha256, type TaskState } from '../../../../src/contracts/foundation/uc03.ts';
import { WorkspaceFilesystemPort } from '../../../../src/foundation/host-filesystem-port.ts';
import { createHostActionContext } from '../../../../src/runtime/host-action-context.ts';
import { createHostAssembly, dockerProfileOf } from '../../../../src/runtime/real-tier-assembly.ts';
import { prepareMaterialRevision } from '../../../../src/runtime/real-tier-approval-control.ts';
import { patchAdmission } from '../../../../src/runtime/real-tier-patch-admission.ts';
import { realTierPlanApproval } from '../../../../src/runtime/real-tier-plan-approval.ts';
import { executionProfileOf } from '../../../../src/runtime/real-tier-execution-profile.ts';
import { DurableApprovalStore } from '../../../../src/persistence/adapters/approval-store-adapter.ts';
import { realTierApprovalProfile, type RealTierBoundOwners } from '../../../../src/runtime/real-tier-owners.ts';
import type { MaterialReplanRequestV02 } from '../../../../src/uc03/graph-types-v02.ts';
import { approvePlan, createDomain, type RealDomain } from './real-domain.ts';

async function choose(owners: RealTierBoundOwners, taskId: string, decisionId: string, decision: 'approve' | 'reject', key: string) {
  const shown = await owners.approvalService.show(taskId, decisionId);
  const result = await owners.approvalService.decide({
    taskId,
    decisionId,
    taskVersion: shown.control.version,
    requestVersion: shown.presentation.requestVersion,
    presentationDigest: shown.presentation.presentationDigest,
    decision,
    responseKey: key,
  });
  assert.equal(result.outcome, 'ok');
}

function proposal(state: TaskState): MaterialReplanRequestV02 {
  assert.ok(state.plan?.decisionRef && state.taskContext);
  const strategy = `Revise the inspected configuration strategy number ${state.replanCount + 1}`;
  const candidatePlan = { ...state.plan, planVersion: state.planVersion + 1, strategy, strategyDigest: computeCanonicalSha256(strategy) };
  return {
    taskId: state.taskId,
    runId: state.runId,
    workspaceId: state.workspaceId,
    repositoryId: state.repositoryId,
    configurationId: state.taskContext.configId,
    configurationVersion: state.taskContext.configVersion,
    proposalId: `restart-replan-${state.replanCount + 1}`,
    candidatePlan,
    candidatePlanDigest: computeCanonicalSha256(candidatePlan),
    priorPlanVersion: state.planVersion,
    priorStateVersion: state.stateVersion,
    priorReplanCount: state.replanCount,
    expectedNextReplanCount: state.replanCount + 1,
    direction: {
      directive: 'revise',
      taskId: state.taskId,
      workspaceId: state.workspaceId,
      repositoryRevisionDigest: state.repositoryRevisionDigest,
      stateVersion: state.stateVersion,
      planVersion: state.planVersion,
      rejectedDecisionId: state.plan.decisionRef,
      strategyDigest: state.plan.strategyDigest,
    },
  };
}

async function approveRevision(owners: RealTierBoundOwners, state: TaskState, index: number) {
  const plan = state.plan;
  assert.ok(plan?.decisionRef && state.taskContext);
  const action = {
    actionId: plan.decisionRef,
    kind: 'approve_fix_plan' as const,
    planVersion: plan.planVersion,
    strategyDigest: plan.strategyDigest,
    diagnosisEvidenceRefs: plan.evidenceRefs,
    checkSetDigest: plan.checkSetDigest,
  };
  const pending = await realTierPlanApproval(owners).requestDecision({
    taskId: state.taskId,
    workspaceId: state.workspaceId,
    decisionId: plan.decisionRef,
    actionKind: 'fix_plan',
    normalizedActionDigest: computeActionDigest(action),
    repositoryRevisionDigest: state.repositoryRevisionDigest,
    policyId: state.taskContext.configId,
    policyVersion: state.taskContext.configVersion,
    planVersion: plan.planVersion,
    strategyDigest: plan.strategyDigest,
    baselineRef: plan.baselineRef,
    evidenceRefs: plan.evidenceRefs,
    criteriaDigest: computeCanonicalSha256(state.acceptanceCriteria),
    checkSetDigest: plan.checkSetDigest,
    status: 'pending',
  });
  assert.equal(pending.status, 'pending');
  await choose(owners, state.taskId, plan.decisionRef, 'approve', `restart-approve-revision-${index}`);
  const current = await owners.statePort.loadTask(state.taskId);
  assert.ok(current);
  return owners.statePort.transition({ ...current, node: 'Patch', stateVersion: current.stateVersion + 1, nextAction: 'apply-patch' }, current.stateVersion);
}

export async function runPlanRestartPhase(root: string, phase: 'commit' | 'restore'): Promise<Readonly<Record<string, unknown>>> {
  const hosted = createHostAssembly({ stateRoot: join(root, 'plan-state') });
  assert.ok('assembly' in hosted, 'reasonCode' in hosted ? hosted.reasonCode : undefined);
  const assembly = hosted.assembly;
  const file = join(root, 'plan-restart.json');
  let domainToRelease: { readonly taskId: string; readonly workspaceId: string } | undefined;
  let releaseOnExit = phase === 'restore';
  let failed = false;
  try {
    let d: Pick<RealDomain, 'task' | 'ids' | 'filesystem' | 'owners'>;
    let setup: unknown[] = [];
    if (phase === 'commit') {
      const created = await createDomain(assembly, root, 'restart-three-replans', { path: 'pyproject.toml', source: '[tool.example]\n' });
      domainToRelease = created.ids;
      d = created;
      setup.push(await approvePlan(created));
      for (let index = 1; index <= 3; index++) {
        const state = await d.owners.statePort.loadTask(d.ids.taskId);
        assert.ok(state?.plan);
        const pending = await patchAdmission(assembly, d.task, d.owners, d.filesystem, {
          task: d.task,
          state,
          patchContent: '--- a/pyproject.toml\n+++ b/pyproject.toml\n@@ -1 +1 @@\n-[tool.example]\n+[tool.updated]\n',
          targetPaths: ['pyproject.toml'],
          actionId: `restart-rejected-action-${index}`,
          reportRefusal: reason => assert.fail(reason),
        });
        assert.ok(pending && 'outcome' in pending && pending.outcome === 'pending-approval');
        await choose(d.owners, state.taskId, pending.decisionId, 'reject', `restart-reject-action-${index}`);
        const control = await d.owners.approvalService.list(state.taskId);
        const direction = await d.owners.approvalService.control({ taskId: state.taskId, taskVersion: control.control.version, direction: 'revise', responseKey: `restart-revise-${index}` });
        assert.equal(direction.outcome, 'ok');
        const profile = realTierApprovalProfile(assembly.profile.approvalPolicy.profileVersion, {
          policyId: d.task.configId,
          policyVersion: d.task.configVersion,
          configId: d.task.configId,
          configVersion: d.task.configVersion,
        });
        const store = new DurableApprovalStore({ storageDir: join(root, 'plan-state', 'approvals'), durableStore: assembly.owners.store, profile, provenance: 'real' });
        const ready = await prepareMaterialRevision(d.owners.statePort, store, state.taskId);
        const request = proposal(ready);
        const before = await d.owners.statePort.loadTask(state.taskId);
        assert.deepEqual(await d.owners.replanPort.accept({ ...request, direction: { ...request.direction, rejectedDecisionId: 'unrelated-rejection' } }), {
          outcome: 'denied',
          reason: 'direction-decision-mismatch',
        });
        assert.deepEqual(await d.owners.statePort.loadTask(state.taskId), before);
        const charged = await d.owners.replanPort.accept(request);
        assert.equal(charged.outcome, 'accepted', JSON.stringify(charged));
        assert.ok(charged.outcome === 'accepted');
        setup.push({ rejectedAction: pending.decisionId, direction });
        await approveRevision(d.owners, charged.state, index);
      }
      const workspace = assembly.workspaceManager.getWorkspace(d.ids.workspaceId);
      assert.ok(workspace);
      writeFileSync(file, JSON.stringify({ task: d.task, ids: d.ids, repositoryRoot: created.repositoryRoot, workspace, setup }));
    } else {
      const saved = JSON.parse(readFileSync(file, 'utf8')) as {
        task: RealDomain['task'];
        ids: RealDomain['ids'];
        repositoryRoot: string;
        workspace: NonNullable<ReturnType<typeof assembly.workspaceManager.getWorkspace>>;
        setup: unknown[];
      };
      const filesystem = new WorkspaceFilesystemPort({ root: saved.repositoryRoot });
      const policy = { policyId: saved.task.configId, policyVersion: saved.task.configVersion, configId: saved.task.configId, configVersion: saved.task.configVersion };
      const authorityRef = { ...policy, issuerKeyRef: `host-${saved.task.configId}`, decisionAuthorityGeneration: 1 };
      const owners = assembly.owners.taskOwners({
        ...saved.ids,
        repositoryId: saved.task.repositoryId,
        policyIdentity: policy,
        authorityRef,
        executionProfile: (taskId, workspaceId) => executionProfileOf(saved.task, assembly.profile.image.label, { taskId, workspaceId }),
        createContext: () => createHostActionContext({ filesystem, workspaceId: saved.ids.workspaceId, repositoryId: saved.task.repositoryId, policyIdentity: policy, ttlMs: 60_000 }),
      });
      const profile = dockerProfileOf(assembly.profile);
      assert.ok(!('status' in profile));
      domainToRelease = saved.ids;
      await assembly.workspaceManager.resumeWorkspace({ workspace: saved.workspace, profile, expectedRevisionDigest: await filesystem.getCurrentRevisionDigest() });
      d = { task: saved.task, ids: saved.ids, filesystem, owners };
      setup = saved.setup;
    }
    const state = await d.owners.statePort.loadTask(d.ids.taskId);
    assert.ok(state);
    const denied = await d.owners.replanPort.accept(proposal(state));
    assert.deepEqual(denied, { outcome: 'denied', reason: 'replan-cap-exceeded' });
    assert.deepEqual(await d.owners.statePort.loadTask(d.ids.taskId), state);
    assert.equal(state.replanCount, 3);
    assert.equal(state.planVersion, 4);
    const ledger = state.budgetLedgers?.find(item => item.scope === 'task' && item.kind === 'replan');
    assert.ok(ledger);
    assert.equal(ledger.reservations.length, 3);
    const journal = d.owners.statePort.getJournalSnapshot(d.ids.taskId);
    const store = new DurableApprovalStore({
      storageDir: join(root, 'plan-state', 'approvals'),
      durableStore: assembly.owners.store,
      profile: realTierApprovalProfile(assembly.profile.approvalPolicy.profileVersion, {
        policyId: d.task.configId,
        policyVersion: d.task.configVersion,
        configId: d.task.configId,
        configVersion: d.task.configVersion,
      }),
      provenance: 'real',
    });
    const history = store.readHistory(d.ids.taskId);
    assert.equal(history.safe.outcome, 'ok');
    assert.ok(history.value);
    const focal = history.value.resolutions.filter(item => item.responseKey.startsWith('restart-approve-revision-'));
    assert.equal(focal.length, 3);
    assert.equal(history.value.resolutions.filter(item => item.decision === 'rejected').length, 3);
    assert.equal(history.value.directions.length, 3);
    assert.equal(await d.filesystem.readTextFile('pyproject.toml', 1024), '[tool.example]\n');
    const events = store.readEvents(d.ids.taskId);
    assert.equal(events.safe.outcome, 'ok');
    assert.ok(events.value);
    return {
      state,
      journal,
      history: history.value,
      setup,
      caseId: 'C15',
      vectorId: 'three-slots-fourth-denied',
      counts: {
        approvalPrompts: events.value.filter(event => event.type === 'approval-request-created' && focal.some(resolution => resolution.decisionId === event.decisionId)).length,
        operatorDecisions: focal.length,
        planSlotsConsumed: ledger.reservations.reduce((sum, reservation) => sum + reservation.amount, 0),
        planSlotsRefunded: 0,
      },
    };
  } catch (error) {
    releaseOnExit = true;
    failed = true;
    throw error;
  } finally {
    if (domainToRelease && releaseOnExit) {
      try {
        await assembly.workspaceManager.releaseWorkspace(domainToRelease.taskId, domainToRelease.workspaceId);
      } catch (cleanupError) {
        if (!failed) throw cleanupError;
        console.error('UC05_RESTART_CLEANUP_FAILED', JSON.stringify(domainToRelease));
      }
    }
  }
}
