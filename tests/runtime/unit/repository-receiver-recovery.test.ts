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
  createTestAttemptReceiptV02,
  createTestClaimReceiptV02,
  createTestObservedReconciliationReceiptV02,
  createTestReconciliationValidationContextV02,
  createTestRepositoryCommandAdmissionContextV02,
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
  assert.equal(statePort.readOpenOutcomeCalls, 2, 'retry must use retained pending target instead of re-reading open outcome');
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

// R2-AMBIGUOUS: updated from pr343-r1's undifferentiated reconcile-error release expectation because an owner throw
// may occur after commit; retain the lease and exact receipt across the throw so retry can replay, then release on
// definite preparation errors and on explicit conflict/blocked outcomes (including after retry).
test('CR-MIRROR / R2-AMBIGUOUS: fresh receiver releases on prepare error and explicit conflict/blocked while retaining across ambiguous reconcile throws until retry resolves', async () => {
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
  let prepareCalls = 0;
  const seenReceipts: AttemptReconciliationReceiptV02[] = [];
  statePort.reconcileUncertainHandler = async receipt => {
    seenReceipts.push(structuredClone(receipt));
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
        prepareCalls += 1;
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

  // 1. Definite prepare failure releases immediately without retaining pending target.
  await assert.rejects(() => freshTools.recoverPatchOutcome(attempt.attemptId), /PREPARE_FAILED/);
  assert.equal(getLeaseAcquisitions(), 1);
  assert.equal(getLeaseReleases(), 1);
  assert.equal(manager.hasActiveWriterLease(context.workspaceId), false);
  assert.equal(statePort.readOpenOutcomeCalls, 2);

  // 2. Ambiguous reconcile throw retains writer lease & exact receipt; retry replays exact receipt without re-prepare,
  //    then explicit conflict releases the retained lease and clears pending state.
  mode = 'reconcile-error';
  await assert.rejects(() => freshTools.recoverPatchOutcome(attempt.attemptId), /RECONCILE_UNAVAILABLE/);
  assert.equal(prepareCalls, 2);
  assert.equal(statePort.readOpenOutcomeCalls, 4);
  assert.equal(getLeaseAcquisitions(), 2);
  assert.equal(getLeaseReleases(), 1, 'ambiguous reconcile throw must retain writer lease');
  assert.equal(manager.hasActiveWriterLease(context.workspaceId), true);

  mode = 'conflict';
  assert.equal((await freshTools.recoverPatchOutcome(attempt.attemptId)).outcome, 'conflict');
  assert.equal(prepareCalls, 2, 'retry after ambiguous throw must replay prepared receipt without re-preparing');
  assert.equal(statePort.readOpenOutcomeCalls, 4, 'retry must use retained pending entry instead of re-reading open outcome');
  assert.equal(seenReceipts.length, 2);
  assert.deepEqual(seenReceipts[1], seenReceipts[0]);
  assert.equal(getLeaseAcquisitions(), 2);
  assert.equal(getLeaseReleases(), 2, 'explicit conflict after fresh retry must release retained lease');
  assert.equal(manager.hasActiveWriterLease(context.workspaceId), false);

  // 3. Ambiguous reconcile throw followed by explicit blocked also releases on blocked and clears pending state.
  mode = 'reconcile-error';
  await assert.rejects(() => freshTools.recoverPatchOutcome(attempt.attemptId), /RECONCILE_UNAVAILABLE/);
  assert.equal(statePort.readOpenOutcomeCalls, 6);
  assert.equal(getLeaseAcquisitions(), 3);
  assert.equal(getLeaseReleases(), 2);
  assert.equal(manager.hasActiveWriterLease(context.workspaceId), true);

  mode = 'blocked';
  assert.equal((await freshTools.recoverPatchOutcome(attempt.attemptId)).outcome, 'blocked');
  assert.equal(prepareCalls, 3);
  assert.equal(statePort.readOpenOutcomeCalls, 6);
  assert.equal(getLeaseAcquisitions(), 3);
  assert.equal(getLeaseReleases(), 3, 'explicit blocked after fresh retry must release retained lease');
  assert.equal(manager.hasActiveWriterLease(context.workspaceId), false);

  // 4. Direct fresh blocked without prior throw still releases immediately.
  assert.equal((await freshTools.recoverPatchOutcome(attempt.attemptId)).outcome, 'blocked');
  assert.equal(statePort.readOpenOutcomeCalls, 8);
  assert.equal(getLeaseAcquisitions(), 4);
  assert.equal(getLeaseReleases(), 4);
  assert.equal(manager.hasActiveWriterLease(context.workspaceId), false);
});

test('R2-LEASE: fresh recovery refuses promptly without waiting or stealing when incompatible leases are active while preserving same-receiver and compatible reader recovery', async () => {
  const { manager, getLeaseAcquisitions, getLeaseReleases } = await setupWorkspace();
  let readAcquisitions = 0;
  let readReleases = 0;
  const origAcquireRead = manager.acquireReadLease.bind(manager);
  manager.acquireReadLease = async (wsId, rev) => {
    readAcquisitions += 1;
    const lease = await origAcquireRead(wsId, rev);
    const rel = lease.release.bind(lease);
    lease.release = async () => {
      readReleases += 1;
      await rel();
    };
    return lease;
  };

  const patch: ApplyPatchAction = {
    actionId: 'act-r2-lease-patch',
    kind: 'apply_patch',
    patchContent: '--- a/src/a.py\n+++ b/src/a.py\n+lease\n',
    targetPaths: ['src/a.py'],
    baseRevisionDigest: canonicalRev,
  };
  const patchContext = createTestAdmissionContext(patch);
  const cmdContext = createTestRepositoryCommandAdmissionContextV02({
    taskId: 'task-test-1',
    workspaceId: 'ws-test-1',
    canonicalRevision: canonicalRev,
  });

  const statePort = new RecoveryMirrorFakeStatePort();
  const patchClaim = await statePort.claim(patchContext);
  const patchAttempt = await statePort.beginAttempt(patchClaim.claimId, {
    adapterIdentity: 'orig-patch',
    processIncarnation: 'inc-1',
    fencingGeneration: 1,
    payloadDigest: patchContext.actionDigest,
  });
  const patchOutcome = createTestRepositoryOutcomeReceiptV02(patchClaim, patchAttempt, patchContext, { outcome: 'uncertain' });

  const cmdClaim = createTestClaimReceiptV02({
    claimId: 'claim-r2-lease-cmd',
    taskId: cmdContext.taskId,
    runId: cmdContext.runId,
    subjectKind: cmdContext.subjectKind,
    planApplicability: cmdContext.planApplicability,
    preClaimTaskStateVersion: cmdContext.expectedTaskStateVersion,
    preClaimControlVersion: cmdContext.expectedControlVersion,
    postClaimControlVersion: cmdContext.expectedControlVersion + 1,
    epoch: cmdContext.expectedEpoch,
    reservationRefs: cmdContext.reservationRefs,
  });
  const cmdAttempt = createTestAttemptReceiptV02({
    attemptId: 'att-r2-lease-cmd',
    claimId: cmdClaim.claimId,
    taskId: cmdContext.taskId,
    executorIdentity: {
      adapterIdentity: 'orig-cmd',
      processIncarnation: 'inc-1',
      fencingGeneration: 1,
      payloadDigest: cmdContext.actionDigest,
    },
    preAttemptTaskStateVersion: cmdContext.expectedTaskStateVersion,
    postBeginTaskStateVersion: cmdContext.expectedTaskStateVersion,
    preAttemptControlVersion: cmdClaim.postClaimControlVersion,
    postBeginControlVersion: cmdClaim.postClaimControlVersion + 1,
    epoch: cmdContext.expectedEpoch,
  });
  const cmdOutcome = createTestRepositoryOutcomeReceiptV02(cmdClaim, cmdAttempt, cmdContext, { outcome: 'uncertain' });

  let currentOpenLookup: OpenOutcomeLookupV02 | null = null;
  statePort.readOpenOutcome = async attemptId => {
    statePort.readOpenOutcomeCalls += 1;
    if (attemptId === patchAttempt.attemptId) return currentOpenLookup;
    if (attemptId === cmdAttempt.attemptId) return { status: 'uncertain', admission: cmdContext, claim: cmdClaim, attempt: cmdAttempt, outcome: cmdOutcome };
    return null;
  };
  statePort.reconcileUncertainHandler = async receipt => ({ outcome: 'settled', receiptId: receipt.reconciliationId });

  const makeTools = (id: string) =>
    new ControlledRepositoryTools({
      guardCapability: new FakeGuardCapability(),
      fsPort: new FakeHostFilesystemPort(),
      limits: defaultLimits,
      statePort,
      workspaceManager: manager,
      adapterIdentity: id,
      processIncarnation: `inc-${id}`,
      fencingGeneration: 1,
      patchRecoveryHandoff: {
        async prepare(input) {
          const receipt = createTestUncertainReconciliationReceiptV02(input.outcome, input.claim, input.attempt, input.admission, {
            disposition: 'proven-not-dispatched',
          });
          return { receipt, validationContext: createTestReconciliationValidationContextV02(receipt, input.outcome, input.claim, input.attempt, input.admission) };
        },
      },
      attemptStartRecoveryHandoff: {
        async queryAttemptStart() {
          return { outcome: 'unknown' };
        },
      },
      unattemptedClaimClosureHandoff: unattemptedClosure,
      patchReceiver: async () => {
        throw new Error('patch interrupted');
      },
    });

  const origTools = makeTools('orig');
  const freshTools = makeTools('fresh');
  statePort.recordOutcome = async receipt => ({ outcome: 'uncertain', receiptId: receipt.receiptId });

  // Original receiver holds writer lease for uncertain patch.
  await assert.rejects(() => origTools.applyPatch(patch, patchContext), /PATCH_OUTCOME_PENDING/);
  assert.equal(manager.hasActiveWriterLease('ws-test-1'), true);
  currentOpenLookup = { status: 'uncertain', admission: patchContext, claim: patchClaim, attempt: patchAttempt, outcome: patchOutcome };

  const acqBeforeConflict = getLeaseAcquisitions();
  const relBeforeConflict = getLeaseReleases();

  const racePrompt = async <T>(p: Promise<T>, label: string): Promise<T> => {
    let tid: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        p,
        new Promise<never>((_, reject) => {
          tid = setTimeout(() => reject(new Error(`TIMED_OUT_WAITING_ON_LEASE: ${label}`)), 250);
        }),
      ]);
    } finally {
      clearTimeout(tid);
    }
  };

  // Fresh patch recovery must refuse promptly (no wait, no queued waiter, no stolen lease).
  await assert.rejects(() => racePrompt(freshTools.recoverPatchOutcome(patchAttempt.attemptId), 'fresh patch vs writer'), { message: /^REPOSITORY_OUTCOME_LEASE_HELD:.*(?:original|pending)/ });
  // Fresh command recovery must also refuse promptly when writer lease is active.
  await assert.rejects(() => racePrompt(freshTools.recoverCommandOutcome(cmdAttempt.attemptId), 'fresh command vs writer'), { message: /^REPOSITORY_OUTCOME_LEASE_HELD:.*(?:original|pending)/ });
  assert.equal(getLeaseAcquisitions(), acqBeforeConflict, 'refused fresh patch recovery must not call acquireWriteLease');
  assert.equal(readAcquisitions, 0, 'refused fresh command recovery must not call acquireReadLease');
  assert.equal(getLeaseReleases(), relBeforeConflict, 'incompatible lease must not be released or stolen');
  assert.equal(manager.hasActiveWriterLease('ws-test-1'), true);

  // Original pending receiver can still recover using its own held lease.
  const origSettled = await origTools.recoverPatchOutcome(patchAttempt.attemptId);
  assert.equal(origSettled.outcome, 'settled');
  assert.equal(manager.hasActiveWriterLease('ws-test-1'), false);
  // Prove no queued write waiter remained behind: acquiring a new write lease resolves immediately.
  const probeWriter = await racePrompt(manager.acquireWriteLease('ws-test-1'), 'probeWriter');
  await probeWriter.release();

  // With only a reader lease active: fresh patch recovery refuses promptly, while fresh command recovery succeeds concurrently!
  const activeReader = await manager.acquireReadLease('ws-test-1');
  try {
    assert.equal(manager.hasActiveReaderLease('ws-test-1'), true);
    const acqWithReader = getLeaseAcquisitions();
    await assert.rejects(() => racePrompt(freshTools.recoverPatchOutcome(patchAttempt.attemptId), 'fresh patch vs reader'), { message: /^REPOSITORY_OUTCOME_LEASE_HELD:.*(?:original|pending)/ });
    assert.equal(getLeaseAcquisitions(), acqWithReader, 'fresh patch recovery must not wait when reader lease is active');
    assert.equal(manager.hasActiveReaderLease('ws-test-1'), true);

    const cmdSettled = await racePrompt(freshTools.recoverCommandOutcome(cmdAttempt.attemptId), 'fresh command vs reader');
    assert.equal(cmdSettled.outcome, 'settled');
    assert.equal(readAcquisitions, 2, 'active reader + concurrent fresh command read lease');
    assert.equal(readReleases, 1, 'fresh command read lease released while external reader lease remains intact');
    assert.equal(manager.hasActiveReaderLease('ws-test-1'), true);
  } finally {
    await activeReader.release();
  }
  assert.equal(manager.hasActiveReaderLease('ws-test-1'), false);
});

test('R2-AMBIGUOUS: fresh observed-unsettled and uncertain observed-and-accounted throws retain lease & exact receipt, replay idempotently, and mirror once', async () => {
  // Part A: observed-unsettled patch committed in owner before throw.
  {
    const { manager, getLeaseAcquisitions, getLeaseReleases } = await setupWorkspace();
    const patch: ApplyPatchAction = {
      actionId: 'act-r2-ambig-obs',
      kind: 'apply_patch',
      patchContent: '--- a/src/a.py\n+++ b/src/a.py\n+ambig-obs\n',
      targetPaths: ['src/a.py'],
      baseRevisionDigest: canonicalRev,
    };
    const context = createTestAdmissionContext(patch);
    const statePort = new RecoveryMirrorFakeStatePort();
    const claim = await statePort.claim(context);
    const attempt = await statePort.beginAttempt(claim.claimId, {
      adapterIdentity: 'fresh-ambig-obs',
      processIncarnation: 'inc-1',
      fencingGeneration: 1,
      payloadDigest: context.actionDigest,
    });
    const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context, { outcome: 'observed' });
    statePort.openLookup = { status: 'observed-unsettled', admission: context, claim, attempt, outcome };

    let prepareCalls = 0;
    let committedReceipt: AttemptReconciliationReceiptV02 | undefined;
    const mirrored: string[] = [];
    statePort.reconcileObservedHandler = async receipt => {
      if (!committedReceipt) {
        committedReceipt = structuredClone(receipt);
        statePort.openLookup = null;
        throw new Error('OWNER_REPLY_LOST_AFTER_COMMIT');
      }
      assert.deepEqual(structuredClone(receipt), committedReceipt, 'retry must replay the exact committed observed receipt');
      return { outcome: 'settled', receiptId: receipt.reconciliationId };
    };

    const freshTools = new ControlledRepositoryTools({
      guardCapability: new FakeGuardCapability(),
      fsPort: new FakeHostFilesystemPort(),
      limits: defaultLimits,
      statePort,
      workspaceManager: manager,
      onSettledPatch: async revision => {
        mirrored.push(revision);
      },
      patchRecoveryHandoff: {
        async prepare(input) {
          prepareCalls += 1;
          const receipt = createTestObservedReconciliationReceiptV02(input.outcome, input.claim, input.attempt, input.admission);
          return { receipt, validationContext: createTestReconciliationValidationContextV02(receipt, input.outcome, input.claim, input.attempt, input.admission) };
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

    await assert.rejects(() => freshTools.recoverPatchOutcome(attempt.attemptId), /OWNER_REPLY_LOST_AFTER_COMMIT/);
    assert.equal(getLeaseAcquisitions(), 1);
    assert.equal(getLeaseReleases(), 0, 'writer lease stays held after ambiguous observed throw');
    assert.equal(manager.hasActiveWriterLease(context.workspaceId), true);
    assert.equal(mirrored.length, 0);

    const settled = await freshTools.recoverPatchOutcome(attempt.attemptId);
    assert.deepEqual(settled, { outcome: 'settled', receiptId: committedReceipt?.reconciliationId });
    assert.equal(prepareCalls, 1, 'retry must not re-prepare');
    assert.equal(statePort.reconcileObservedCalls, 2);
    assert.equal(statePort.readOpenOutcomeCalls, 2);
    assert.ok(outcome.observedResultRevisionDigest);
    assert.deepEqual(mirrored, [outcome.observedResultRevisionDigest]);
    assert.equal(getLeaseReleases(), 1);
    assert.equal(manager.hasActiveWriterLease(context.workspaceId), false);
    await assert.rejects(() => freshTools.recoverPatchOutcome(attempt.attemptId), /PATCH_RECOVERY_NOT_FOUND/);
  }

  // Part B: uncertain observed-and-accounted patch committed in owner before throw, plus subsequent mirror failure.
  {
    const { manager, getLeaseAcquisitions, getLeaseReleases } = await setupWorkspace();
    const patch: ApplyPatchAction = {
      actionId: 'act-r2-ambig-unc',
      kind: 'apply_patch',
      patchContent: '--- a/src/a.py\n+++ b/src/a.py\n+ambig-unc\n',
      targetPaths: ['src/a.py'],
      baseRevisionDigest: canonicalRev,
    };
    const context = createTestAdmissionContext(patch);
    const statePort = new RecoveryMirrorFakeStatePort();
    const claim = await statePort.claim(context);
    const attempt = await statePort.beginAttempt(claim.claimId, {
      adapterIdentity: 'fresh-ambig-unc',
      processIncarnation: 'inc-1',
      fencingGeneration: 1,
      payloadDigest: context.actionDigest,
    });
    const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context, { outcome: 'uncertain' });
    statePort.openLookup = { status: 'uncertain', admission: context, claim, attempt, outcome };

    let prepareCalls = 0;
    let committedReceipt: AttemptReconciliationReceiptV02 | undefined;
    let failMirror = true;
    const mirrored: string[] = [];
    statePort.reconcileUncertainHandler = async (receipt, needsRevision) => {
      assert.equal(needsRevision, true);
      if (!committedReceipt) {
        committedReceipt = structuredClone(receipt);
        statePort.openLookup = null;
        throw new Error('UNCERTAIN_REPLY_LOST_AFTER_COMMIT');
      }
      assert.deepEqual(structuredClone(receipt), committedReceipt, 'retry must replay the exact uncertain receipt');
      return { outcome: 'settled', receiptId: receipt.reconciliationId, observedRevisionDigest: settledRev };
    };

    const freshTools = new ControlledRepositoryTools({
      guardCapability: new FakeGuardCapability(),
      fsPort: new FakeHostFilesystemPort(),
      limits: defaultLimits,
      statePort,
      workspaceManager: manager,
      onSettledPatch: async revision => {
        if (failMirror) throw new Error('MIRROR_TRANSIENT');
        mirrored.push(revision);
      },
      patchRecoveryHandoff: {
        async prepare(input) {
          prepareCalls += 1;
          const receipt = createTestUncertainReconciliationReceiptV02(input.outcome, input.claim, input.attempt, input.admission, {
            disposition: 'observed-and-accounted',
          });
          return { receipt, validationContext: createTestReconciliationValidationContextV02(receipt, input.outcome, input.claim, input.attempt, input.admission) };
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

    await assert.rejects(() => freshTools.recoverPatchOutcome(attempt.attemptId), /UNCERTAIN_REPLY_LOST_AFTER_COMMIT/);
    assert.equal(getLeaseAcquisitions(), 1);
    assert.equal(getLeaseReleases(), 0);
    assert.equal(manager.hasActiveWriterLease(context.workspaceId), true);

    // Replay commits settlement and captures observedRevisionDigest=settledRev, then fails mirror -> lease stays held!
    await assert.rejects(() => freshTools.recoverPatchOutcome(attempt.attemptId), /MIRROR_TRANSIENT/);
    assert.equal(prepareCalls, 1);
    assert.equal(statePort.reconcileUncertainCalls, 2);
    assert.equal(getLeaseReleases(), 0);
    assert.equal(manager.hasActiveWriterLease(context.workspaceId), true);

    // Third call only mirrors settledRev without re-reconciling, then releases lease.
    failMirror = false;
    const settled = await freshTools.recoverPatchOutcome(attempt.attemptId);
    assert.deepEqual(settled, { outcome: 'settled', receiptId: committedReceipt?.reconciliationId });
    assert.equal(prepareCalls, 1);
    assert.equal(statePort.reconcileUncertainCalls, 2);
    assert.deepEqual(mirrored, [settledRev]);
    assert.equal(getLeaseReleases(), 1);
    assert.equal(manager.hasActiveWriterLease(context.workspaceId), false);
    await assert.rejects(() => freshTools.recoverPatchOutcome(attempt.attemptId), /PATCH_RECOVERY_NOT_FOUND/);
  }

  // Part C: fresh run-command uncertain throw retains read lease & exact receipt until replay settles.
  {
    const { manager } = await setupWorkspace();
    let readAcq = 0;
    let readRel = 0;
    const origRead = manager.acquireReadLease.bind(manager);
    manager.acquireReadLease = async (wsId, rev) => {
      readAcq += 1;
      const lease = await origRead(wsId, rev);
      const rel = lease.release.bind(lease);
      lease.release = async () => {
        readRel += 1;
        await rel();
      };
      return lease;
    };
    const cmdContext = createTestRepositoryCommandAdmissionContextV02({
      taskId: 'task-test-1',
      workspaceId: 'ws-test-1',
      canonicalRevision: canonicalRev,
    });
    const statePort = new RecoveryMirrorFakeStatePort();
    const cmdClaim = createTestClaimReceiptV02({
      claimId: 'claim-r2-ambig-cmd',
      taskId: cmdContext.taskId,
      runId: cmdContext.runId,
      subjectKind: cmdContext.subjectKind,
      planApplicability: cmdContext.planApplicability,
      preClaimTaskStateVersion: cmdContext.expectedTaskStateVersion,
      preClaimControlVersion: cmdContext.expectedControlVersion,
      postClaimControlVersion: cmdContext.expectedControlVersion + 1,
      epoch: cmdContext.expectedEpoch,
      reservationRefs: cmdContext.reservationRefs,
    });
    const cmdAttempt = createTestAttemptReceiptV02({
      attemptId: 'att-r2-ambig-cmd',
      claimId: cmdClaim.claimId,
      taskId: cmdContext.taskId,
      executorIdentity: {
        adapterIdentity: 'fresh-ambig-cmd',
        processIncarnation: 'inc-1',
        fencingGeneration: 1,
        payloadDigest: cmdContext.actionDigest,
      },
      preAttemptTaskStateVersion: cmdContext.expectedTaskStateVersion,
      postBeginTaskStateVersion: cmdContext.expectedTaskStateVersion,
      preAttemptControlVersion: cmdClaim.postClaimControlVersion,
      postBeginControlVersion: cmdClaim.postClaimControlVersion + 1,
      epoch: cmdContext.expectedEpoch,
    });
    const cmdOutcome = createTestRepositoryOutcomeReceiptV02(cmdClaim, cmdAttempt, cmdContext, { outcome: 'uncertain' });
    statePort.openLookup = { status: 'uncertain', admission: cmdContext, claim: cmdClaim, attempt: cmdAttempt, outcome: cmdOutcome };

    let prepareCalls = 0;
    let committedReceipt: AttemptReconciliationReceiptV02 | undefined;
    statePort.reconcileUncertainHandler = async (receipt, needsRevision) => {
      assert.equal(needsRevision, false);
      if (!committedReceipt) {
        committedReceipt = structuredClone(receipt);
        statePort.openLookup = null;
        throw new Error('COMMAND_REPLY_LOST_AFTER_COMMIT');
      }
      assert.deepEqual(structuredClone(receipt), committedReceipt, 'retry must replay the exact command receipt');
      return { outcome: 'settled', receiptId: receipt.reconciliationId };
    };

    const freshTools = new ControlledRepositoryTools({
      guardCapability: new FakeGuardCapability(),
      fsPort: new FakeHostFilesystemPort(),
      limits: defaultLimits,
      statePort,
      workspaceManager: manager,
      patchRecoveryHandoff: {
        async prepare(input) {
          prepareCalls += 1;
          const receipt = createTestUncertainReconciliationReceiptV02(input.outcome, input.claim, input.attempt, input.admission, {
            disposition: 'proven-not-dispatched',
          });
          return { receipt, validationContext: createTestReconciliationValidationContextV02(receipt, input.outcome, input.claim, input.attempt, input.admission) };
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

    await assert.rejects(() => freshTools.recoverCommandOutcome(cmdAttempt.attemptId), /COMMAND_REPLY_LOST_AFTER_COMMIT/);
    assert.equal(readAcq, 1);
    assert.equal(readRel, 0, 'read lease stays held after ambiguous command throw');
    assert.equal(manager.hasActiveReaderLease(cmdContext.workspaceId), true);

    const settled = await freshTools.recoverCommandOutcome(cmdAttempt.attemptId);
    assert.deepEqual(settled, { outcome: 'settled', receiptId: committedReceipt?.reconciliationId });
    assert.equal(prepareCalls, 1);
    assert.equal(statePort.reconcileUncertainCalls, 2);
    assert.equal(readRel, 1);
    assert.equal(manager.hasActiveReaderLease(cmdContext.workspaceId), false);
    await assert.rejects(() => freshTools.recoverCommandOutcome(cmdAttempt.attemptId), /COMMAND_RECOVERY_NOT_FOUND/);
  }
});
