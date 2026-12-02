import assert from 'node:assert/strict';
import test from 'node:test';
import { computeActionDigest, computeCanonicalSha256, type ApplyPatchAction, type TaskState } from '../../../src/contracts/foundation/uc03.ts';
import type {
  AdmissionContextV02,
  AttemptOutcomeReceiptV02,
  AttemptReceiptV02,
  AttemptReconciliationReceiptV02,
  ClaimClosureReceiptV02,
  ClaimClosureResultV02,
  ClaimReceiptV02,
  ExecutorIdentityV02,
  OpenOutcomeLookupV02,
  OutcomeRecordResultV02,
  ReconciliationResultV02,
  RepositoryActionOutcomeReceiptV02,
  RepositoryAdmissionContextV02,
  StatePortV02,
} from '../../../src/contracts/foundation/uc03/v02/ports.ts';
import {
  DockerWorkspaceManager,
  type CanonicalRepositorySnapshot,
  type ContainerExecutionOutput,
  type DockerContainerPlan,
  type DockerLifecycleController,
  type MaterializeViewParams,
} from '../../../src/foundation/docker-workspace.ts';
import {
  ControlledRepositoryTools,
  type ExecutionGuardReadCapability,
  type GuardedReadOperation,
  type RepositoryReadLimits,
  type TrustedFilesystemPort,
  type UnattemptedClaimClosureHandoffV02,
} from '../../../src/foundation/repository-tools.ts';
import {
  createTestObservedReconciliationReceiptV02,
  createTestReconciliationValidationContextV02,
  createTestRepositoryOutcomeReceiptV02,
  createTestUncertainReconciliationReceiptV02,
} from '../support/uc03/state-fixtures.ts';

const canonicalRev = 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const settledRev = computeCanonicalSha256('settled-patch-revision');

const defaultLimits: RepositoryReadLimits = {
  maxExcerptBytes: 4096,
  maxResultCount: 50,
};

class FakeGuardCapability implements ExecutionGuardReadCapability {
  readonly provenance = 'mock' as const;
  readonly capabilityId = 'cap-mirror-1';
  readonly workspaceId = 'ws-test-1';
  readonly taskId = 'task-test-1';

  async mediateRead<T>(operation: GuardedReadOperation<T>): Promise<T> {
    return await operation.execute();
  }
}

class FakeHostFilesystemPort implements TrustedFilesystemPort {
  readonly provenance = 'mock' as const;
  async getCurrentRevisionDigest(): Promise<string> {
    return canonicalRev;
  }
  async stat(): Promise<never> {
    throw new Error('not implemented');
  }
  async lstat(): Promise<never> {
    throw new Error('not implemented');
  }
  async realpath(): Promise<never> {
    throw new Error('not implemented');
  }
  async readDir(): Promise<never> {
    throw new Error('not implemented');
  }
  async readTextFile(): Promise<never> {
    throw new Error('not implemented');
  }
}

class RepositoryTestDockerController implements DockerLifecycleController {
  readonly provenance = 'mock' as const;
  private readonly volumes = new Set<string>();
  snapshotToReturn?: CanonicalRepositorySnapshot;

  async createVolume(id: string): Promise<void> {
    this.volumes.add(id);
  }
  async hasVolume(id: string): Promise<boolean> {
    return this.volumes.has(id);
  }
  async removeVolume(id: string): Promise<void> {
    this.volumes.delete(id);
  }
  async getCanonicalSnapshot(workspaceId: string): Promise<CanonicalRepositorySnapshot> {
    if (!this.snapshotToReturn) throw new Error(`NO_SNAPSHOT_CONFIGURED: ${workspaceId}`);
    return this.snapshotToReturn;
  }
  async materializeView(params: MaterializeViewParams): Promise<void> {
    void params;
  }
  async executeContainer(plan: DockerContainerPlan): Promise<ContainerExecutionOutput> {
    void plan;
    return { exitCode: 0, stdout: '', stderr: '', durationMs: 10, timedOut: false };
  }
}

class RecoveryMirrorFakeStatePort implements StatePortV02 {
  readonly provenance = 'mock' as const;
  readOpenOutcomeCalls = 0;
  reconcileObservedCalls = 0;
  reconcileUncertainCalls = 0;
  openLookup: OpenOutcomeLookupV02 | null = null;
  reconcileObservedHandler?: (receipt: AttemptReconciliationReceiptV02) => Promise<ReconciliationResultV02>;
  reconcileUncertainHandler?: (receipt: AttemptReconciliationReceiptV02, needsRevision?: boolean) => Promise<ReconciliationResultV02>;

  async loadTask(): Promise<TaskState | null> {
    return null;
  }
  async transition(state: TaskState): Promise<TaskState> {
    return state;
  }
  async claim(context: AdmissionContextV02): Promise<ClaimReceiptV02> {
    const unsigned = {
      claimId: `claim-${context.taskId}`,
      claimDigest: '',
      taskId: context.taskId,
      runId: context.runId,
      subjectKind: context.subjectKind,
      planApplicability: context.planApplicability,
      preClaimTaskStateVersion: context.expectedTaskStateVersion,
      preClaimControlVersion: context.expectedControlVersion,
      postClaimControlVersion: context.expectedControlVersion + 1,
      epoch: context.expectedEpoch,
      status: 'claimed' as const,
      reservationRefs: context.subjectKind === 'repository-action' ? [...context.reservationRefs] : [context.requestReservationReceipt],
    };
    return { ...unsigned, claimDigest: computeCanonicalSha256({ ...unsigned, claimDigest: undefined }) };
  }
  async beginAttempt(claimId: string, executor: ExecutorIdentityV02): Promise<AttemptReceiptV02> {
    return {
      attemptId: `att-${claimId}`,
      claimId,
      taskId: 'task-test-1',
      executorIdentity: executor,
      preAttemptTaskStateVersion: 1,
      postBeginTaskStateVersion: 2,
      preAttemptControlVersion: 2,
      postBeginControlVersion: 3,
      epoch: 1,
      status: 'attempting',
    };
  }
  async recordOutcome(receipt: AttemptOutcomeReceiptV02): Promise<OutcomeRecordResultV02> {
    return { outcome: 'settled', receiptId: receipt.receiptId };
  }
  async reconcileObservedOutcome(receipt: AttemptReconciliationReceiptV02): Promise<ReconciliationResultV02> {
    this.reconcileObservedCalls += 1;
    if (!this.reconcileObservedHandler) throw new Error('missing reconcileObservedHandler');
    return await this.reconcileObservedHandler(receipt);
  }
  async reconcileUncertain(receipt: AttemptReconciliationReceiptV02, needsRevision?: boolean): Promise<ReconciliationResultV02> {
    this.reconcileUncertainCalls += 1;
    if (!this.reconcileUncertainHandler) throw new Error('missing reconcileUncertainHandler');
    return await this.reconcileUncertainHandler(receipt, needsRevision);
  }
  async closeUnattemptedClaim(receipt: ClaimClosureReceiptV02): Promise<ClaimClosureResultV02> {
    void receipt;
    return { closed: false, receiptId: '' };
  }
  async checkpoint(state: TaskState): Promise<void> {
    void state;
  }
  async recover(): Promise<TaskState> {
    throw new Error('not implemented');
  }
  async readOpenOutcome(attemptId: string): Promise<OpenOutcomeLookupV02 | null> {
    void attemptId;
    this.readOpenOutcomeCalls += 1;
    return this.openLookup;
  }
}

function createTestAdmissionContext(patch: ApplyPatchAction): RepositoryAdmissionContextV02 {
  const actionDigest = computeActionDigest(patch);
  return {
    schemaVersion: '0.2.0',
    subjectKind: 'repository-action',
    taskStateSchemaVersion: '0.2.0',
    expectedTaskStateVersion: 1,
    controlSchemaVersion: '0.2.0',
    expectedControlVersion: 1,
    expectedEpoch: 1,
    taskId: 'task-test-1',
    runId: 'run-1',
    workspaceId: 'ws-test-1',
    repositoryId: 'repo-1',
    runnableNode: 'Repair',
    canonicalRevision: patch.baseRevisionDigest,
    executionProfileId: 'profile-uc03-test',
    action: patch,
    actionDigest,
    policyAuthorityRef: {
      policyId: 'policy-1',
      policyVersion: '1',
      configId: 'config-1',
      configVersion: '1',
      issuerKeyRef: 'key-1',
      decisionAuthorityGeneration: 1,
    },
    policyEvaluationReceipt: {
      receiptId: 'rec-eval-1',
      receiptDigest: 'sha256:eval1',
      actionDigest,
      freshnessContextDigest: 'sha256:fresh1',
      policyId: 'policy-1',
      policyVersion: '1',
      configId: 'config-1',
      configVersion: '1',
      decisionAuthorityGeneration: 1,
      result: 'ALLOWED',
    },
    reservationRefs: ['res-1'],
    planApplicability: 'approved-plan',
    planBindingDigest: 'sha256:plan-binding-1',
    planDecisionRef: 'plan-decision-1',
    baseRevision: patch.baseRevisionDigest,
    targetPaths: [...patch.targetPaths],
    patchDigest: computeCanonicalSha256(patch.patchContent),
    finiteBounds: { maxPatchBytes: 65536, maxChangedPaths: 5 },
  };
}

async function setupWorkspace() {
  const controller = new RepositoryTestDockerController();
  controller.snapshotToReturn = {
    canonicalRevisionDigest: canonicalRev,
    entries: [{ path: 'src/a.py', kind: 'regular', content: 'test', digest: 'sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08' }],
  };
  const manager = new DockerWorkspaceManager({ controller });
  await manager.createWorkspace({
    taskId: 'task-test-1',
    workspaceId: 'ws-test-1',
    initialRevisionDigest: canonicalRev,
    profile: {
      profileId: 'profile-uc03-test',
      image: 'ghcr.io/test:0.1',
      imageDigest: canonicalRev,
      user: '1000:1000',
      readOnlyRootFilesystem: true,
      network: 'none',
      limits: { timeoutMs: 30000, maxMemoryBytes: 2147483648, maxCpuCores: 2, maxPids: 256 },
      mounts: [],
    },
  });
  let leaseAcquisitions = 0;
  let leaseReleases = 0;
  const origAcquire = manager.acquireWriteLease.bind(manager);
  manager.acquireWriteLease = async (workspaceId, expectedRevision) => {
    leaseAcquisitions += 1;
    const lease = await origAcquire(workspaceId, expectedRevision);
    const release = lease.release.bind(lease);
    lease.release = async () => {
      leaseReleases += 1;
      await release();
    };
    return lease;
  };
  return {
    manager,
    getLeaseAcquisitions: () => leaseAcquisitions,
    getLeaseReleases: () => leaseReleases,
  };
}

const unattemptedClosure: UnattemptedClaimClosureHandoffV02 = {
  async closeUnattemptedClaim() {
    return { closed: false, receiptId: '' };
  },
};

test('CR-MIRROR: fresh receiver observed-unsettled mirror failure retains writer lease and pending target, then retry mirrors without re-reconciling', async () => {
  const { manager, getLeaseAcquisitions, getLeaseReleases } = await setupWorkspace();
  const patch: ApplyPatchAction = {
    actionId: 'act-mirror-observed',
    kind: 'apply_patch',
    patchContent: '--- a/src/a.py\n+++ b/src/a.py\n+mod\n',
    targetPaths: ['src/a.py'],
    baseRevisionDigest: canonicalRev,
  };
  const context = createTestAdmissionContext(patch);
  const statePort = new RecoveryMirrorFakeStatePort();
  const claim = await statePort.claim(context);
  const attempt = await statePort.beginAttempt(claim.claimId, {
    adapterIdentity: 'fresh-mirror',
    processIncarnation: 'inc-1',
    fencingGeneration: 1,
    payloadDigest: context.actionDigest,
  });
  const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context, { outcome: 'observed' });
  statePort.openLookup = { status: 'observed-unsettled', admission: context, claim, attempt, outcome };

  let prepareCalls = 0;
  const mirroredRevisions: string[] = [];
  let failMirror = true;
  let expectedReceiptId = '';

  statePort.reconcileObservedHandler = async receipt => {
    // Journal settles the attempt, so readOpenOutcome returns null on any subsequent lookup.
    statePort.openLookup = null;
    expectedReceiptId = receipt.reconciliationId;
    return { outcome: 'settled', receiptId: receipt.reconciliationId };
  };

  const freshTools = new ControlledRepositoryTools({
    guardCapability: new FakeGuardCapability(),
    fsPort: new FakeHostFilesystemPort(),
    limits: defaultLimits,
    statePort,
    workspaceManager: manager,
    adapterIdentity: 'fresh-mirror-2',
    processIncarnation: 'inc-2',
    fencingGeneration: 2,
    onSettledPatch: async revision => {
      if (failMirror) throw new Error('MIRROR_WRITE_TRANSIENT_FAILURE');
      mirroredRevisions.push(revision);
    },
    patchRecoveryHandoff: {
      async prepare(input) {
        prepareCalls += 1;
        const receipt = createTestObservedReconciliationReceiptV02(input.outcome, input.claim, input.attempt, input.admission);
        return {
          receipt,
          validationContext: createTestReconciliationValidationContextV02(receipt, input.outcome, input.claim, input.attempt, input.admission),
        };
      },
    },
    attemptStartRecoveryHandoff: {
      async queryAttemptStart() {
        return { outcome: 'unknown' };
      },
    },
    unattemptedClaimClosureHandoff: unattemptedClosure,
    patchReceiver: async () => {
      throw new Error('patchReceiver must not execute during recovery');
    },
  });

  await assert.rejects(() => freshTools.recoverPatchOutcome(attempt.attemptId), /MIRROR_WRITE_TRANSIENT_FAILURE/);
  assert.equal(getLeaseAcquisitions(), 1);
  assert.equal(getLeaseReleases(), 0, 'failed settled-patch mirror must keep the writer lease held');
  assert.equal(manager.hasActiveWriterLease(context.workspaceId), true, 'writer lease must stay active until mirror succeeds');
  assert.equal(prepareCalls, 1);
  assert.equal(statePort.reconcileObservedCalls, 1);

  failMirror = false;
  const retried = await freshTools.recoverPatchOutcome(attempt.attemptId);
  assert.deepEqual(retried, { outcome: 'settled', receiptId: expectedReceiptId });
  assert.ok(outcome.observedResultRevisionDigest);
  assert.deepEqual(mirroredRevisions, [outcome.observedResultRevisionDigest]);
  assert.equal(prepareCalls, 1, 'retry must not prepare reconciliation a second time');
  assert.equal(statePort.reconcileObservedCalls, 1, 'retry must not reconcile against StatePortV02 a second time');
  assert.equal(statePort.readOpenOutcomeCalls, 1, 'retry must use retained pending target instead of re-reading open outcome');
  assert.equal(getLeaseAcquisitions(), 1, 'retry must reuse retained writer lease');
  assert.equal(getLeaseReleases(), 1, 'writer lease must release once mirror succeeds');
  assert.equal(manager.hasActiveWriterLease(context.workspaceId), false);

  await assert.rejects(() => freshTools.recoverPatchOutcome(attempt.attemptId), /PATCH_RECOVERY_NOT_FOUND/);
});

test('CR-MIRROR: fresh receiver uncertain observed-and-accounted mirror failure retains lease across retries and mirrors reconciled revision once', async () => {
  const { manager, getLeaseAcquisitions, getLeaseReleases } = await setupWorkspace();
  const patch: ApplyPatchAction = {
    actionId: 'act-mirror-uncertain',
    kind: 'apply_patch',
    patchContent: '--- a/src/a.py\n+++ b/src/a.py\n+mod2\n',
    targetPaths: ['src/a.py'],
    baseRevisionDigest: canonicalRev,
  };
  const context = createTestAdmissionContext(patch);
  const statePort = new RecoveryMirrorFakeStatePort();
  const claim = await statePort.claim(context);
  const attempt = await statePort.beginAttempt(claim.claimId, {
    adapterIdentity: 'fresh-mirror-uncertain',
    processIncarnation: 'inc-1',
    fencingGeneration: 1,
    payloadDigest: context.actionDigest,
  });
  const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context, { outcome: 'uncertain' });
  statePort.openLookup = { status: 'uncertain', admission: context, claim, attempt, outcome };

  let prepareCalls = 0;
  let mirrorFailuresRemaining = 2;
  const mirroredRevisions: string[] = [];
  let expectedReceiptId = '';

  statePort.reconcileUncertainHandler = async (receipt, needsRevision) => {
    assert.equal(needsRevision, true);
    statePort.openLookup = null;
    expectedReceiptId = receipt.reconciliationId;
    return { outcome: 'settled', receiptId: receipt.reconciliationId, observedRevisionDigest: settledRev };
  };

  const freshTools = new ControlledRepositoryTools({
    guardCapability: new FakeGuardCapability(),
    fsPort: new FakeHostFilesystemPort(),
    limits: defaultLimits,
    statePort,
    workspaceManager: manager,
    adapterIdentity: 'fresh-mirror-uncertain-2',
    processIncarnation: 'inc-2',
    fencingGeneration: 2,
    onSettledPatch: async revision => {
      if (mirrorFailuresRemaining > 0) {
        mirrorFailuresRemaining -= 1;
        throw new Error('MIRROR_DISK_FULL');
      }
      mirroredRevisions.push(revision);
    },
    patchRecoveryHandoff: {
      async prepare(input) {
        prepareCalls += 1;
        const receipt = createTestUncertainReconciliationReceiptV02(input.outcome, input.claim, input.attempt, input.admission, {
          disposition: 'observed-and-accounted',
        });
        return {
          receipt,
          validationContext: createTestReconciliationValidationContextV02(receipt, input.outcome, input.claim, input.attempt, input.admission),
        };
      },
    },
    attemptStartRecoveryHandoff: {
      async queryAttemptStart() {
        return { outcome: 'unknown' };
      },
    },
    unattemptedClaimClosureHandoff: unattemptedClosure,
    patchReceiver: async () => {
      throw new Error('patchReceiver must not execute during recovery');
    },
  });

  await assert.rejects(() => freshTools.recoverPatchOutcome(attempt.attemptId), /MIRROR_DISK_FULL/);
  assert.equal(getLeaseReleases(), 0);
  assert.equal(manager.hasActiveWriterLease(context.workspaceId), true);

  // Second attempt still fails mirror: lease stays held and reconciliation is still not re-run.
  await assert.rejects(() => freshTools.recoverPatchOutcome(attempt.attemptId), /MIRROR_DISK_FULL/);
  assert.equal(getLeaseReleases(), 0);
  assert.equal(manager.hasActiveWriterLease(context.workspaceId), true);
  assert.equal(prepareCalls, 1);
  assert.equal(statePort.reconcileUncertainCalls, 1);

  const settled = await freshTools.recoverPatchOutcome(attempt.attemptId);
  assert.deepEqual(settled, { outcome: 'settled', receiptId: expectedReceiptId });
  assert.deepEqual(mirroredRevisions, [settledRev]);
  assert.equal(prepareCalls, 1);
  assert.equal(statePort.reconcileUncertainCalls, 1);
  assert.equal(getLeaseAcquisitions(), 1);
  assert.equal(getLeaseReleases(), 1);
  assert.equal(manager.hasActiveWriterLease(context.workspaceId), false);
});

test('CR-MIRROR: fresh receiver still releases writer lease on prepare error, reconcile error, conflict, and blocked', async () => {
  const { manager, getLeaseAcquisitions, getLeaseReleases } = await setupWorkspace();
  const patch: ApplyPatchAction = {
    actionId: 'act-mirror-cleanup',
    kind: 'apply_patch',
    patchContent: '--- a/src/a.py\n+++ b/src/a.py\n+mod3\n',
    targetPaths: ['src/a.py'],
    baseRevisionDigest: canonicalRev,
  };
  const context = createTestAdmissionContext(patch);
  const statePort = new RecoveryMirrorFakeStatePort();
  const claim = await statePort.claim(context);
  const attempt = await statePort.beginAttempt(claim.claimId, {
    adapterIdentity: 'fresh-cleanup',
    processIncarnation: 'inc-1',
    fencingGeneration: 1,
    payloadDigest: context.actionDigest,
  });
  const outcome: RepositoryActionOutcomeReceiptV02 = createTestRepositoryOutcomeReceiptV02(claim, attempt, context, { outcome: 'uncertain' });
  statePort.openLookup = { status: 'uncertain', admission: context, claim, attempt, outcome };

  let mode: 'prepare-error' | 'reconcile-error' | 'conflict' | 'blocked' = 'prepare-error';
  statePort.reconcileUncertainHandler = async receipt => {
    if (mode === 'reconcile-error') throw new Error('RECONCILE_UNAVAILABLE');
    return { outcome: mode === 'blocked' ? 'blocked' : 'conflict', receiptId: receipt.reconciliationId };
  };

  const freshTools = new ControlledRepositoryTools({
    guardCapability: new FakeGuardCapability(),
    fsPort: new FakeHostFilesystemPort(),
    limits: defaultLimits,
    statePort,
    workspaceManager: manager,
    adapterIdentity: 'fresh-cleanup-2',
    processIncarnation: 'inc-2',
    fencingGeneration: 2,
    onSettledPatch: async () => {
      throw new Error('onSettledPatch must not run when recovery does not settle');
    },
    patchRecoveryHandoff: {
      async prepare(input) {
        if (mode === 'prepare-error') throw new Error('PREPARE_FAILED');
        const receipt = createTestUncertainReconciliationReceiptV02(input.outcome, input.claim, input.attempt, input.admission, {
          disposition: 'proven-not-dispatched',
        });
        return {
          receipt,
          validationContext: createTestReconciliationValidationContextV02(receipt, input.outcome, input.claim, input.attempt, input.admission),
        };
      },
    },
    attemptStartRecoveryHandoff: {
      async queryAttemptStart() {
        return { outcome: 'unknown' };
      },
    },
    unattemptedClaimClosureHandoff: unattemptedClosure,
    patchReceiver: async () => {
      throw new Error('patchReceiver must not execute');
    },
  });

  await assert.rejects(() => freshTools.recoverPatchOutcome(attempt.attemptId), /PREPARE_FAILED/);
  assert.equal(getLeaseAcquisitions(), 1);
  assert.equal(getLeaseReleases(), 1);
  assert.equal(manager.hasActiveWriterLease(context.workspaceId), false);

  mode = 'reconcile-error';
  await assert.rejects(() => freshTools.recoverPatchOutcome(attempt.attemptId), /RECONCILE_UNAVAILABLE/);
  assert.equal(getLeaseAcquisitions(), 2);
  assert.equal(getLeaseReleases(), 2);
  assert.equal(manager.hasActiveWriterLease(context.workspaceId), false);

  mode = 'conflict';
  assert.equal((await freshTools.recoverPatchOutcome(attempt.attemptId)).outcome, 'conflict');
  assert.equal(getLeaseAcquisitions(), 3);
  assert.equal(getLeaseReleases(), 3);
  assert.equal(manager.hasActiveWriterLease(context.workspaceId), false);

  mode = 'blocked';
  assert.equal((await freshTools.recoverPatchOutcome(attempt.attemptId)).outcome, 'blocked');
  assert.equal(getLeaseAcquisitions(), 4);
  assert.equal(getLeaseReleases(), 4);
  assert.equal(manager.hasActiveWriterLease(context.workspaceId), false);
});
