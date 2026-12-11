/** Actual guarded patch claim and pause ordering across a parent-forced runtime termination. */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createApprovalControl } from '../../../../src/approvals/control.ts';
import { journalSnapshotV02 } from '../../../../src/approvals/control-v02.ts';
import type { TaskState } from '../../../../src/contracts/foundation/uc03.ts';
import { WorkspaceFilesystemPort } from '../../../../src/foundation/host-filesystem-port.ts';
import { createHostActionContext } from '../../../../src/runtime/host-action-context.ts';
import { createHostAssembly, dockerProfileOf, type RealTierAssembly } from '../../../../src/runtime/real-tier-assembly.ts';
import { createQuiescentApprovalActivity, createRealTierInFlightTracker } from '../../../../src/runtime/real-tier-approval-control.ts';
import { executionProfileOf } from '../../../../src/runtime/real-tier-execution-profile.ts';
import { buildBoundCapabilities } from '../../../../src/runtime/real-tier-task-producers.ts';
import { recoverRealTierWorkspaceOwner } from '../../../../src/runtime/real-tier-workspace-owner.ts';
import { stateReadPolicyDigest } from '../../../../src/persistence/adapters/state-port-v02-read-fence.ts';
import { approvePlan, createDomain, type RealDomain } from './real-domain.ts';
import type { UC03RepositoryAdmission } from '../../../../src/uc03/graph-types.ts';

const patch = '--- a/src/calculator.py\n+++ b/src/calculator.py\n@@ -1,2 +1,4 @@\n def divide(a, b):\n+    if b == 0:\n+        raise ValueError("divisor")\n     return a / b\n';
const original = 'def divide(a, b):\n    return a / b\n';
const updated = 'def divide(a, b):\n    if b == 0:\n        raise ValueError("divisor")\n    return a / b\n';
type Admission = UC03RepositoryAdmission;

interface Saved {
  readonly task: RealDomain['task'];
  readonly ids: RealDomain['ids'];
  readonly repositoryRoot: string;
  readonly workspace: NonNullable<ReturnType<RealTierAssembly['workspaceManager']['getWorkspace']>>;
  readonly state: TaskState;
  readonly admission: Admission;
  readonly action: { readonly actionId: string; readonly kind: 'apply_patch'; readonly patchContent: string; readonly targetPaths: readonly string[]; readonly baseRevisionDigest: string };
  readonly boundary: Awaited<ReturnType<typeof snapshot>>;
  readonly cancellations: readonly unknown[];
}

async function snapshot(d: Pick<RealDomain, 'owners' | 'ids' | 'filesystem'>) {
  const state = await d.owners.statePort.loadTask(d.ids.taskId);
  const journal = journalSnapshotV02(d.owners.statePort.getJournalSnapshot(d.ids.taskId));
  assert.ok(state && journal);
  const history = await d.owners.approvalService.history(d.ids.taskId, 1);
  const entries: unknown = JSON.parse(history.content);
  assert.ok(Array.isArray(entries));
  const requestCount = entries.filter(entry => typeof entry === 'object' && entry !== null && entry.kind === 'request').length;
  return { state, journal, history, requestCount, revision: await d.filesystem.getCurrentRevisionDigest() };
}

async function restore(assembly: RealTierAssembly, saved: Saved, root: string): Promise<RealDomain> {
  const filesystem = new WorkspaceFilesystemPort({ root: saved.repositoryRoot });
  await recoverRealTierWorkspaceOwner(assembly, saved.ids);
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
  const currentRevision = await filesystem.getCurrentRevisionDigest();
  await assembly.workspaceManager.resumeWorkspace({ workspace: saved.workspace, profile, expectedRevisionDigest: currentRevision });
  const bound = await buildBoundCapabilities(assembly, saved.task, saved.ids, filesystem, owners, owners.contextSource, {
    authorityRef,
    currentRevision,
    repositoryRoot: saved.repositoryRoot,
    policyDigest: stateReadPolicyDigest(saved.task.taskId, authorityRef),
    maxReadPathLength: 512,
    maxQueryLength: 256,
    maxFileBytes: saved.task.limits.maxOutputBytes,
    retainedRoot: join(root, 'retained'),
  });
  assert.ok(saved.state.plan);
  return { task: saved.task, ids: saved.ids, repositoryRoot: saved.repositoryRoot, filesystem, revision: currentRevision, owners, bound, plan: saved.state.plan };
}

export async function runClaimRestartPhase(root: string, phase: 'commit' | 'restore', vector: string): Promise<Readonly<Record<string, unknown>>> {
  const hosted = createHostAssembly({ stateRoot: join(root, 'claim-state') });
  assert.ok('assembly' in hosted, 'reasonCode' in hosted ? hosted.reasonCode : undefined);
  const assembly = hosted.assembly;
  const file = join(root, 'claim-restart.json');
  let d: RealDomain;
  let saved: Saved;
  if (phase === 'commit') {
    const tracker = createRealTierInFlightTracker();
    const committed = Promise.withResolvers<string>();
    const released = Promise.withResolvers<undefined>();
    const holdClaim = vector === 'claim-committed-before-dispatch' || vector === 'claim-commits-before-pause' || vector === 'claim-cancelled-before-restart';
    d = await createDomain(assembly, root, 'ordinary-patch', {
      path: 'src/calculator.py',
      source: original,
      inFlightTracker: tracker,
      ...(holdClaim
        ? {
            onPatchClaimed: async (entry: { readonly claimId: string }) => {
              committed.resolve(entry.claimId);
              await released.promise;
            },
          }
        : {}),
    });
    await approvePlan(d);
    const state = await d.owners.statePort.loadTask(d.ids.taskId);
    assert.ok(state);
    const resolver = d.bound.config.admissionContext;
    assert.equal(typeof resolver, 'function');
    if (typeof resolver !== 'function') throw new Error('Patch admission is unavailable');
    const action = {
      actionId: `restart-patch-${d.ids.taskId}`,
      kind: 'apply_patch' as const,
      patchContent: patch,
      targetPaths: ['src/calculator.py'],
      baseRevisionDigest: state.repositoryRevisionDigest,
    };
    const admission = await resolver({ task: d.task, state, patchContent: patch, targetPaths: action.targetPaths, actionId: action.actionId });
    assert.ok(admission && !('outcome' in admission));
    assert.equal(admission.context.policyEvaluationReceipt.result, 'ALLOWED');
    let cancellations: readonly unknown[] = [];
    try {
      if (vector === 'pause-commits-before-claim') {
        assert.equal(await d.owners.statePort.setTaskControl(d.ids.taskId, 'paused', 'restart-pause-winner'), true);
        const result = await d.bound.ports.executionGuard.validateAndExecute(action, state, admission.context);
        assert.notEqual(result.outcome, 'success');
      } else if (holdClaim) {
        const running = d.bound.ports.executionGuard.validateAndExecute(action, state, admission.context);
        const claimId = await committed.promise;
        assert.equal(journalSnapshotV02(d.owners.statePort.getJournalSnapshot(d.ids.taskId))?.attempts.length, 0);
        if (vector === 'claim-commits-before-pause' || vector === 'claim-cancelled-before-restart') {
          const operations = tracker.listOutstanding(d.ids.taskId);
          assert.equal(operations.length, 1);
          assert.equal(operations[0]?.operationId, claimId);
          assert.equal(operations[0]?.attemptId, undefined);
          assert.equal(await d.owners.statePort.setTaskControl(d.ids.taskId, 'paused', 'restart-claim-first-pause'), true);
          const snap = journalSnapshotV02(d.owners.statePort.getJournalSnapshot(d.ids.taskId));
          assert.ok(snap);
          const activity = createQuiescentApprovalActivity(d.ids.taskId, d.ids.workspaceId, d.owners.statePort, assembly.workspaceManager, tracker);
          const controlSnapshot = {
            schemaVersion: 'uc05-approval/0.1-draft' as const,
            taskId: d.ids.taskId,
            repositoryId: d.task.repositoryId,
            workspaceId: d.ids.workspaceId,
            version: snap.controlVersion,
            epoch: snap.epoch,
            mode: 'rejected' as const,
            pendingDecisionId: null,
            continuationRef: null,
            reasonCode: 'rejected',
            outstandingClaimRefs: [claimId],
          };
          createApprovalControl({ taskId: d.ids.taskId, provenance: 'real', activity, load: () => controlSnapshot }).fence(controlSnapshot, true);
          cancellations = tracker.recordsFor(d.ids.taskId);
          assert.equal(cancellations.filter(item => typeof item === 'object' && item !== null && 'state' in item && item.state === 'cancelled').length, 1);
          if (vector === 'claim-cancelled-before-restart') {
            released.resolve(undefined);
            const result = await running;
            assert.notEqual(result.outcome, 'success');
            assert.equal((await d.owners.statePort.readClaimState(claimId))?.status, 'closed');
          } else {
            const claim = await d.owners.statePort.readClaimState(claimId);
            assert.ok(claim && claim.status !== 'closed' && claim.status !== 'settled');
            assert.equal(journalSnapshotV02(d.owners.statePort.getJournalSnapshot(d.ids.taskId))?.activeClaimId, claimId);
            // Cancellation ran, but the receiver still awaits onPatchClaimed. The parent kills it before closure.
            void running.catch(error => assert.fail(String(error)));
          }
        } else {
          // The real receiver is suspended after its durable claim. The parent kills it here.
          void running.catch(error => assert.fail(String(error)));
        }
      }
      const workspace = assembly.workspaceManager.getWorkspace(d.ids.workspaceId);
      assert.ok(workspace);
      saved = { task: d.task, ids: d.ids, repositoryRoot: d.repositoryRoot, workspace, state, admission, action, boundary: await snapshot(d), cancellations };
      writeFileSync(file, JSON.stringify(saved));
    } catch (error) {
      try {
        await assembly.workspaceManager.disposeWorkspace(d.ids.taskId, d.ids.workspaceId);
      } catch (cleanup) {
        throw new AggregateError([error, cleanup], 'WORKSPACE_SETUP_AND_DISPOSITION_FAILED');
      }
      throw error;
    }
  } else {
    saved = JSON.parse(readFileSync(file, 'utf8')) as Saved;
    d = await restore(assembly, saved, root);
    let restoreOutcome: string;
    let replayOutcome: string | undefined;
    try {
      assert.deepEqual(await snapshot(d), saved.boundary);
      const reloadedState = await d.owners.statePort.loadTask(d.ids.taskId);
      assert.ok(reloadedState);
      if (vector === 'approval-committed-before-claim') {
        const resolver = d.bound.config.admissionContext;
        assert.equal(typeof resolver, 'function');
        if (typeof resolver !== 'function') throw new Error('Patch admission is unavailable');
        const fresh = await resolver({ task: d.task, state: reloadedState, patchContent: patch, targetPaths: saved.action.targetPaths, actionId: saved.action.actionId });
        assert.ok(fresh && !('outcome' in fresh));
        const result = await d.bound.ports.executionGuard.validateAndExecute(saved.action, reloadedState, fresh.context);
        assert.equal(result.outcome, 'success', JSON.stringify(result));
        assert.equal(await d.filesystem.readTextFile('src/calculator.py', 4096), updated);
        const again = await d.bound.ports.executionGuard.validateAndExecute(saved.action, reloadedState, fresh.context);
        assert.notEqual(again.outcome, 'success');
        restoreOutcome = 'recovered';
      } else if (vector === 'claim-committed-before-dispatch') {
        const replay = await d.bound.ports.executionGuard.validateAndExecute(saved.action, reloadedState, saved.admission.context);
        assert.equal(replay.outcome, 'uncertain-effect', `reloaded state must not replay pre-crash claim: ${JSON.stringify(replay)}`);
        assert.equal(await d.filesystem.readTextFile('src/calculator.py', 4096), original);
        restoreOutcome = 'uncertain';
      } else {
        const result = await d.bound.ports.executionGuard.validateAndExecute(saved.action, reloadedState, saved.admission.context);
        assert.notEqual(result.outcome, 'success', 'restoration may not replay a held or already claimed patch');
        replayOutcome = result.outcome;
        assert.equal(await d.filesystem.readTextFile('src/calculator.py', 4096), original);
        if (vector === 'claim-commits-before-pause') {
          assert.equal(result.outcome, 'uncertain-effect');
          const current = await snapshot(d);
          const claim = current.journal.claims[0];
          assert.ok(claim && claim.status !== 'closed' && claim.status !== 'settled');
          assert.equal(current.journal.activeClaimId, claim.claimId);
          assert.deepEqual(current, saved.boundary, 'uncertain replay preserves the original claim and charged reservations');
          restoreOutcome = result.outcome === 'uncertain-effect' ? 'uncertain' : assert.fail('unmeasured uncertainty');
        } else restoreOutcome = 'paused';
      }
      const final = await snapshot(d);
      const expectedClaims = vector === 'pause-commits-before-claim' ? 0 : 1;
      assert.equal(final.journal.claims.length, expectedClaims);
      assert.equal(final.journal.attempts.length, vector === 'approval-committed-before-claim' ? 1 : 0);
      return { ...(await buildClaimObservation(d, vector, saved, final, restoreOutcome)), ...(replayOutcome === undefined ? {} : { replayOutcome }) };
    } finally {
      await assembly.workspaceManager.disposeWorkspace(d.ids.taskId, d.ids.workspaceId);
    }
  }
  const final = await snapshot(d);
  const expectedClaims = vector === 'pause-commits-before-claim' || vector === 'approval-committed-before-claim' ? 0 : 1;
  assert.equal(final.journal.claims.length, expectedClaims);
  assert.equal(final.journal.attempts.length, 0);
  return await buildClaimObservation(d, vector, saved, final);
}

async function buildClaimObservation(
  d: Pick<RealDomain, 'filesystem'>,
  vector: string,
  saved: Saved,
  final: Awaited<ReturnType<typeof snapshot>>,
  restoreOutcome?: string,
): Promise<Readonly<Record<string, unknown>>> {
  return {
    caseId: vector.startsWith('pause-') || vector === 'claim-commits-before-pause' ? 'C20' : 'C18',
    vectorId: vector,
    ...(restoreOutcome === undefined ? {} : { restoreOutcome }),
    snapshot: final,
    cancellations: saved.cancellations,
    counts: {
      approvalPrompts: vector === 'pause-commits-before-claim' || vector === 'claim-commits-before-pause' ? final.requestCount - saved.boundary.requestCount : final.requestCount,
      claimAcquisitions: vector === 'claim-committed-before-dispatch' ? final.journal.claims.length - saved.boundary.journal.claims.length : final.journal.claims.length,
      actionDispatches: final.journal.attempts.length,
      toolDispatches: final.journal.attempts.length,
      mutationEffects: (await d.filesystem.readTextFile('src/calculator.py', 4096)) === updated ? 1 : 0,
      cancelledInFlightOperations: saved.cancellations.filter(item => typeof item === 'object' && item !== null && 'state' in item && item.state === 'cancelled').length,
    },
  };
}
