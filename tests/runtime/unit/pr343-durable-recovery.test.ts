import { seedStatePortV02 } from '../fixtures/state-port-v02-seed.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { computeCanonicalSha256, type AttemptReconciliationReceiptV02, type RepositoryAdmissionContextV02, type RunCommandAction, type TaskState } from '../../../src/contracts/foundation/uc03.ts';
import type { StatePortV02 } from '../../../src/contracts/foundation/uc03/v02/ports.ts';
import {
  DockerWorkspaceManager,
  type CanonicalRepositorySnapshot,
  type ContainerExecutionOutput,
  type DockerContainerPlan,
  type DockerLifecycleController,
  type DockerProfile,
  type MaterializeViewParams,
} from '../../../src/foundation/docker-workspace.ts';
import { admissionCommandView } from '../../../src/foundation/repository-admission.ts';
import {
  ControlledRepositoryTools,
  type ExecutionGuardReadCapability,
  type GuardedReadOperation,
  type RepositoryReadLimits,
  type TrustedFilesystemPort,
  type UnattemptedClaimClosureHandoffV02,
} from '../../../src/foundation/repository-tools.ts';
import { DurableStatePortV02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import { StatePortStore } from '../../../src/persistence/adapters/state-port-test-support.ts';
import type { ControlRecordV02, RecoveryEvidenceV02, StoredClaimV02 } from '../../../src/persistence/adapters/state-port-test-support.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import {
  createTestAdmissionTaskStateV02,
  createTestExecutorIdentityV02,
  createTestObservedReconciliationReceiptV02,
  createTestReconciliationValidationContextV02,
  createTestRepositoryAdmissionContextV02,
  createTestRepositoryCommandAdmissionContextV02,
  createTestRepositoryOutcomeReceiptV02,
  createTestUncertainReconciliationReceiptV02,
} from '../support/uc03/state-fixtures.ts';

const canonicalRev = 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const settledRev = computeCanonicalSha256('pr343-r3-settled-revision');
const defaultLimits: RepositoryReadLimits = { maxExcerptBytes: 4096, maxResultCount: 50 };

function createDeferred() {
  let resolve!: () => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class MinimalGuard implements ExecutionGuardReadCapability {
  readonly provenance = 'mock' as const;
  readonly capabilityId = 'cap-pr343-r3';
  readonly taskId: string;
  readonly workspaceId: string;
  constructor(taskId = 'task-calc-001', workspaceId = 'ws-calc-001') {
    this.taskId = taskId;
    this.workspaceId = workspaceId;
  }
  async mediateRead<T>(operation: GuardedReadOperation<T>): Promise<T> {
    return await operation.execute();
  }
}

class MinimalFsPort implements TrustedFilesystemPort {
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

class TestDockerController implements DockerLifecycleController {
  readonly provenance = 'mock' as const;
  private readonly volumes = new Set<string>();
  snapshotToReturn?: CanonicalRepositorySnapshot;
  executeHandler?: (plan: DockerContainerPlan) => Promise<ContainerExecutionOutput>;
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
    if (!this.snapshotToReturn) throw new Error(`NO_SNAPSHOT: ${workspaceId}`);
    return this.snapshotToReturn;
  }
  async materializeView(params: MaterializeViewParams): Promise<void> {
    void params;
  }
  async executeContainer(plan: DockerContainerPlan): Promise<ContainerExecutionOutput> {
    if (this.executeHandler) return await this.executeHandler(plan);
    return { exitCode: 0, stdout: 'ok', stderr: '', durationMs: 5, timedOut: false };
  }
}

const testProfile: DockerProfile = {
  profileId: 'profile-uc03-test',
  image: 'ghcr.io/test:0.1',
  imageDigest: canonicalRev,
  user: '1000:1000',
  readOnlyRootFilesystem: true,
  network: 'none',
  limits: { timeoutMs: 30_000, maxMemoryBytes: 2_147_483_648, maxCpuCores: 2, maxPids: 256 },
  mounts: [],
};

async function createManager(taskId: string, workspaceId: string) {
  const controller = new TestDockerController();
  controller.snapshotToReturn = {
    canonicalRevisionDigest: canonicalRev,
    entries: [{ path: 'src/calculator.py', kind: 'regular', content: 'x = 1\n', digest: `sha256:${createHash('sha256').update('x = 1\n', 'utf8').digest('hex')}` }],
  };
  const manager = new DockerWorkspaceManager({ controller });
  await manager.createWorkspace({
    taskId,
    workspaceId,
    initialRevisionDigest: canonicalRev,
    profile: testProfile,
  });
  return { manager, controller };
}

const unattemptedClosure: UnattemptedClaimClosureHandoffV02 = {
  async closeUnattemptedClaim() {
    return { closed: false, receiptId: '' };
  },
};

function makeRecoveryEvidence(predecessorReceiptId: string, observedRevisionDigest: string): RecoveryEvidenceV02 {
  const accountingEvidenceRefs = [{ reference: 'acc-recon-1', digest: computeCanonicalSha256('acc-recon-1') }];
  const invalidatedEvidence: readonly { reference: string; digest: string }[] = [];
  return {
    predecessorReceiptId,
    effectEvidenceRef: {
      reference: 'eff-recon-1',
      digest: computeCanonicalSha256({
        schemaVersion: 'uc03-observed-patch-recovery/0.2-draft',
        predecessorReceiptId,
        effectConfirmation: true,
        observedRevisionDigest,
        invalidatedEvidence,
        accountingEvidenceRefs,
      }),
    },
    accountingEvidenceRefs,
    observedRevisionDigest,
    invalidatedEvidence,
  };
}

async function raceTimeout<T>(promise: Promise<T>, label: string, ms = 1000): Promise<T> {
  let tid: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        tid = setTimeout(() => reject(new Error(`TIMED_OUT_WAITING: ${label} (${ms}ms)`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(tid);
  }
}

test('R3-PARTIAL: durable uncertain patch settlement interrupted at writeControl/writeClaim/writeAttempt replays safely, preserves invariants, and rejects conflict/drift', async () => {
  for (const faultStage of ['writeControl', 'writeClaim', 'writeAttempt', 'none'] as const) {
    const baseDir = mkdtempSync(join(tmpdir(), `pr343-partial-unc-${faultStage}-`));
    try {
      const ctx = createTestRepositoryAdmissionContextV02();
      const task = createTestAdmissionTaskStateV02(ctx);
      const store = new DurableStore(baseDir);
      await store.init();

      let failStageOnce: typeof faultStage | null = faultStage === 'none' ? null : faultStage;
      const faultStore = new (class extends StatePortStore {
        override async writeJson(path: string, value: unknown): Promise<void> {
          if (failStageOnce === 'writeAttempt' && path.includes('attempt-') && (value as { status?: string }).status === 'settled') {
            failStageOnce = null;
            throw new Error('INJECTED_DISK_ERROR_AT_WRITE_ATTEMPT');
          }
          return await super.writeJson(path, value);
        }
        override async writeClaim(taskId: string, claim: StoredClaimV02): Promise<void> {
          if (failStageOnce === 'writeClaim' && claim.status === 'settled') {
            failStageOnce = null;
            throw new Error('INJECTED_DISK_ERROR_AT_WRITE_CLAIM');
          }
          return await super.writeClaim(taskId, claim);
        }
        override async writeControl(taskId: string, control: ControlRecordV02): Promise<void> {
          if (failStageOnce === 'writeControl' && control.activeClaimId === null) {
            failStageOnce = null;
            throw new Error('INJECTED_DISK_ERROR_AT_WRITE_CONTROL');
          }
          return await super.writeControl(taskId, control);
        }
      })(store, ctx.taskId);

      const port = new DurableStatePortV02({
        store,
        taskId: ctx.taskId,
        initialControl: {
          controlVersion: ctx.expectedControlVersion,
          epoch: ctx.expectedEpoch,
          activeAuthorityRef: ctx.policyAuthorityRef,
        },
      });
      (port as unknown as { statePort: StatePortStore }).statePort = faultStore;

      await port.transition(task, 0);
      const claim = await port.claim(ctx);
      const executor = createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest });
      const attempt = await port.beginAttempt(claim.claimId, executor);
      const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctx, { outcome: 'uncertain' });
      await port.recordOutcome(outcome);
      await port.setTaskControl(ctx.taskId, 'paused', `pause-${faultStage}`);
      assert.ok(await port.fenceAttemptRecipient(claim.claimId, executor));
      const evidence = makeRecoveryEvidence(outcome.receiptId, settledRev);
      assert.equal(await port.publishRecoveryEvidence(ctx.taskId, evidence), true);

      const { manager } = await createManager(ctx.taskId, ctx.workspaceId);
      const postTask = await port.loadTask(ctx.taskId);
      assert.ok(postTask);
      const preControl = await faultStore.readControl(ctx.taskId, port.controlSeed);

      const mirrored: string[] = [];
      let preparedReceipt: AttemptReconciliationReceiptV02 | undefined;
      let prepareCalls = 0;
      const tools = new ControlledRepositoryTools({
        guardCapability: new MinimalGuard(ctx.taskId, ctx.workspaceId),
        fsPort: new MinimalFsPort(),
        limits: defaultLimits,
        statePort: port,
        workspaceManager: manager,
        onSettledPatch: async rev => {
          mirrored.push(rev);
        },
        patchRecoveryHandoff: {
          async prepare(input) {
            prepareCalls += 1;
            const receipt = createTestUncertainReconciliationReceiptV02(input.outcome, input.claim, input.attempt, input.admission, {
              disposition: 'observed-and-accounted',
              effectEvidenceRef: evidence.effectEvidenceRef,
              accountingEvidenceRefs: [...evidence.accountingEvidenceRefs],
              evidenceRefs: [evidence.effectEvidenceRef, ...evidence.accountingEvidenceRefs],
              expectedCurrentTaskStateVersion: postTask.stateVersion,
              expectedCurrentControlVersion: preControl.controlVersion,
            });
            preparedReceipt = receipt;
            return {
              receipt,
              validationContext: createTestReconciliationValidationContextV02(receipt, input.outcome, input.claim, input.attempt, input.admission),
            };
          },
        },
      });

      if (faultStage !== 'none') {
        const expectedErr =
          faultStage === 'writeAttempt' ? /INJECTED_DISK_ERROR_AT_WRITE_ATTEMPT/ : faultStage === 'writeClaim' ? /INJECTED_DISK_ERROR_AT_WRITE_CLAIM/ : /INJECTED_DISK_ERROR_AT_WRITE_CONTROL/;
        await assert.rejects(() => tools.recoverPatchOutcome(attempt.attemptId), expectedErr);
        assert.deepEqual(mirrored, [], 'fault before settlement completes must not mirror');
        assert.equal(manager.hasActiveWriterLease(ctx.workspaceId), true, 'receiver must retain writer lease across injected disk error');

        const midControl = await faultStore.readControl(ctx.taskId, port.controlSeed);
        assert.equal(midControl.activeClaimId, claim.claimId, 'control.activeClaimId remains stuck until retry finishes');
        assert.equal(midControl.controlVersion, preControl.controlVersion);
        const midTask = await port.loadTask(ctx.taskId);
        assert.equal(midTask?.stateVersion, postTask.stateVersion + 1);
      }

      const settled = await tools.recoverPatchOutcome(attempt.attemptId);
      assert.equal(settled.outcome, 'settled');
      assert.equal(prepareCalls, 1, 'exact retry reuses prepared receipt');
      assert.deepEqual(mirrored, [settledRev], 'mirror runs exactly once');
      assert.equal(manager.hasActiveWriterLease(ctx.workspaceId), false, 'writer lease releases after recovery');

      const finalTask = await port.loadTask(ctx.taskId);
      const finalControl = await faultStore.readControl(ctx.taskId, port.controlSeed);
      const finalClaim = await faultStore.readClaim(ctx.taskId, claim.claimId);
      const finalAttempt = await faultStore.readAttempt(ctx.taskId, attempt.attemptId);
      assert.equal(finalTask?.stateVersion, postTask.stateVersion + 1, 'no duplicate task version increment');
      assert.equal(finalTask?.repositoryRevisionDigest, settledRev);
      assert.equal(finalTask?.node, 'Verify');
      assert.equal(finalControl.controlVersion, preControl.controlVersion + 1, 'controlVersion advances exactly once');
      assert.equal(finalControl.activeClaimId, null, 'activeClaimId cleared cleanly');
      assert.equal(finalClaim?.status, 'settled');
      assert.equal(finalClaim?.settlement?.reconciliationId, preparedReceipt?.reconciliationId);
      assert.equal(finalAttempt?.status, 'settled');

      // Repeated exact replay at owner port stays idempotent without mutating versions or mirroring.
      assert.ok(preparedReceipt);
      const repeated = await port.reconcileUncertain(preparedReceipt, true);
      assert.deepEqual(repeated, { outcome: 'settled', receiptId: preparedReceipt.reconciliationId, observedRevisionDigest: settledRev });
      assert.equal((await port.loadTask(ctx.taskId))?.stateVersion, postTask.stateVersion + 1);
      assert.equal((await faultStore.readControl(ctx.taskId, port.controlSeed)).controlVersion, preControl.controlVersion + 1);

      // Genuine conflict (different receipt reusing same reconciliationId) must fail closed.
      const conflictingReceipt: AttemptReconciliationReceiptV02 = {
        ...preparedReceipt,
        expectedCurrentControlVersion: preparedReceipt.expectedCurrentControlVersion + 1,
      };
      assert.equal((await port.reconcileUncertain(conflictingReceipt, true)).outcome, 'conflict');
    } finally {
      rmSync(baseDir, { recursive: true, force: true });
    }
  }
});

test('R3-PARTIAL: interrupted observed-unsettled patch settlement replays safely, while control/epoch/task drift fails closed', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'pr343-partial-obs-'));
  try {
    const patchCtx = createTestRepositoryAdmissionContextV02();
    const store = new DurableStore(baseDir);
    await store.init();

    let failControlOnce = false;
    const faultStore = new (class extends StatePortStore {
      override async writeControl(taskId: string, control: ControlRecordV02): Promise<void> {
        if (failControlOnce && control.activeClaimId === null) {
          failControlOnce = false;
          throw new Error('INJECTED_OBS_WRITE_CONTROL');
        }
        return await super.writeControl(taskId, control);
      }
    })(store, patchCtx.taskId);

    const port = new DurableStatePortV02({
      store,
      taskId: patchCtx.taskId,
      initialControl: { controlVersion: patchCtx.expectedControlVersion, epoch: patchCtx.expectedEpoch, activeAuthorityRef: patchCtx.policyAuthorityRef },
    });
    (port as unknown as { statePort: StatePortStore }).statePort = faultStore;

    const baseTask = createTestAdmissionTaskStateV02(patchCtx);
    await port.transition(baseTask, 0);
    const claim = await port.claim(patchCtx);
    const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: patchCtx.actionDigest }));
    const postBeginTask = await port.loadTask(patchCtx.taskId);
    assert.ok(postBeginTask);
    await seedStatePortV02(port.store, patchCtx.taskId, [{ record: { kind: 'task' }, value: { ...postBeginTask, node: 'Repair' } }]);
    const observed = createTestRepositoryOutcomeReceiptV02(claim, attempt, patchCtx, { outcome: 'observed' });
    assert.deepEqual(await port.recordOutcome(observed), { outcome: 'recorded-unsettled', receiptId: observed.receiptId });

    assert.ok(observed.observedResultRevisionDigest);
    await seedStatePortV02(port.store, patchCtx.taskId, [{ record: { kind: 'task' }, value: { ...postBeginTask, node: 'Patch', repositoryRevisionDigest: observed.observedResultRevisionDigest } }]);
    const ctrl = await faultStore.readControl(patchCtx.taskId, port.controlSeed);
    const recon = createTestObservedReconciliationReceiptV02(observed, claim, attempt, patchCtx, {
      expectedCurrentTaskStateVersion: postBeginTask.stateVersion,
      expectedCurrentControlVersion: ctrl.controlVersion,
    });

    failControlOnce = true;
    await assert.rejects(() => port.reconcileObservedOutcome(recon), /INJECTED_OBS_WRITE_CONTROL/);
    assert.equal((await faultStore.readControl(patchCtx.taskId, port.controlSeed)).activeClaimId, claim.claimId);

    const retry = await port.reconcileObservedOutcome(recon);
    assert.deepEqual(retry, { outcome: 'settled', receiptId: recon.reconciliationId });
    const finalCtrl = await faultStore.readControl(patchCtx.taskId, port.controlSeed);
    const finalTask = await port.loadTask(patchCtx.taskId);
    assert.equal(finalCtrl.controlVersion, ctrl.controlVersion + 1);
    assert.equal(finalCtrl.activeClaimId, null);
    assert.equal(finalTask?.stateVersion, postBeginTask.stateVersion + 1);
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }

  // Drift refusal after partial writeControl: epoch drift & unrelated newer activeClaimId must fail closed without clearing control!
  for (const driftMode of ['epoch-drift', 'newer-control-claim', 'task-drift'] as const) {
    const baseDir = mkdtempSync(join(tmpdir(), `pr343-partial-drift-${driftMode}-`));
    try {
      const ctx = createTestRepositoryAdmissionContextV02();
      const task = createTestAdmissionTaskStateV02(ctx);
      const store = new DurableStore(baseDir);
      await store.init();
      let failControlOnce = false;
      const faultStore = new (class extends StatePortStore {
        override async writeControl(taskId: string, control: ControlRecordV02): Promise<void> {
          if (failControlOnce && control.activeClaimId === null) {
            failControlOnce = false;
            throw new Error('INJECTED_DRIFT_WRITE_CONTROL');
          }
          return await super.writeControl(taskId, control);
        }
      })(store, ctx.taskId);
      const port = new DurableStatePortV02({
        store,
        taskId: ctx.taskId,
        initialControl: { controlVersion: ctx.expectedControlVersion, epoch: ctx.expectedEpoch, activeAuthorityRef: ctx.policyAuthorityRef },
      });
      (port as unknown as { statePort: StatePortStore }).statePort = faultStore;
      await port.transition(task, 0);
      const claim = await port.claim(ctx);
      const executor = createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest });
      const attempt = await port.beginAttempt(claim.claimId, executor);
      const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctx, { outcome: 'uncertain' });
      await port.recordOutcome(outcome);
      await port.setTaskControl(ctx.taskId, 'paused', `pause-drift-${driftMode}`);
      assert.ok(await port.fenceAttemptRecipient(claim.claimId, executor));
      const evidence = makeRecoveryEvidence(outcome.receiptId, settledRev);
      await port.publishRecoveryEvidence(ctx.taskId, evidence);
      const postTask = await port.loadTask(ctx.taskId);
      assert.ok(postTask);
      const preControl = await faultStore.readControl(ctx.taskId, port.controlSeed);
      const recon = createTestUncertainReconciliationReceiptV02(outcome, claim, attempt, ctx, {
        disposition: 'observed-and-accounted',
        effectEvidenceRef: evidence.effectEvidenceRef,
        accountingEvidenceRefs: [...evidence.accountingEvidenceRefs],
        evidenceRefs: [evidence.effectEvidenceRef, ...evidence.accountingEvidenceRefs],
        expectedCurrentTaskStateVersion: postTask.stateVersion,
        expectedCurrentControlVersion: preControl.controlVersion,
      });

      failControlOnce = true;
      await assert.rejects(() => port.reconcileUncertain(recon, true), /INJECTED_DRIFT_WRITE_CONTROL/);

      const midCtrl = await faultStore.readControl(ctx.taskId, port.controlSeed);
      const midTask = await port.loadTask(ctx.taskId);
      assert.ok(midTask);
      if (driftMode === 'epoch-drift') {
        await faultStore.writeControl(ctx.taskId, { ...midCtrl, epoch: midCtrl.epoch + 1 });
      } else if (driftMode === 'newer-control-claim') {
        await faultStore.writeControl(ctx.taskId, { ...midCtrl, controlVersion: midCtrl.controlVersion + 1, activeClaimId: 'unrelated-newer-claim' });
      } else {
        await seedStatePortV02(port.store, ctx.taskId, [{ record: { kind: 'task' }, value: { ...midTask, repositoryRevisionDigest: computeCanonicalSha256('unrelated-task-rev') } }]);
      }

      const replayed = await port.reconcileUncertain(recon, true);
      assert.equal(replayed.outcome, 'conflict', `${driftMode} must fail closed as conflict`);
      const afterCtrl = await faultStore.readControl(ctx.taskId, port.controlSeed);
      if (driftMode === 'newer-control-claim') {
        assert.equal(afterCtrl.activeClaimId, 'unrelated-newer-claim', 'unrelated newer activeClaimId must never be cleared');
      } else {
        assert.equal(afterCtrl.activeClaimId, claim.claimId, 'conflicting replay must not mutate control');
      }
    } finally {
      rmSync(baseDir, { recursive: true, force: true });
    }
  }
});

test('R3-PARTIAL: durable uncertain run_command interrupted at writeControl replays without duplicate budget ledger charge or release', async () => {
  for (const disposition of ['observed-and-accounted', 'proven-not-dispatched'] as const) {
    const baseDir = mkdtempSync(join(tmpdir(), `pr343-partial-cmd-${disposition}-`));
    try {
      const cmdCtx = createTestRepositoryCommandAdmissionContextV02();
      const baseTask = createTestAdmissionTaskStateV02(cmdCtx);
      const task: TaskState = {
        ...baseTask,
        budgetLedgers: [...(baseTask.budgetLedgers ?? []), { scope: 'task', kind: 'timeoutMs', limit: 60_000, consumed: 0, reservations: [], unit: 'count', configurationId: 'config-v1', version: 1 }],
      };
      const { manager } = await createManager(cmdCtx.taskId, cmdCtx.workspaceId);
      const { view: baseView } = await manager.admitMeasuredCommandView({ workspaceId: cmdCtx.workspaceId, expectedRevisionDigest: cmdCtx.canonicalRevision });
      const issued = await manager.admitMeasuredCommandView({
        workspaceId: cmdCtx.workspaceId,
        expectedRevisionDigest: cmdCtx.canonicalRevision,
        trustedIsolationProfileRef: cmdCtx.executionProfileId,
        ownerView: {
          canonicalRevision: baseView.canonicalRevisionDigest,
          exclusionsPolicyVersion: baseView.exclusionsPolicyVersion,
          scratchIdentity: baseView.scratchIdentity,
          admittedFiles: baseView.admittedFiles,
          mountedReadOnly: true,
          isolationProfileRef: cmdCtx.executionProfileId,
        },
      });
      assert.ok(issued.measured);
      const ctxWithView: RepositoryAdmissionContextV02 = { ...cmdCtx, commandView: admissionCommandView(issued.view, issued.measured) };
      const store = new DurableStore(baseDir);
      await store.init();
      let failControlOnce = false;
      const faultStore = new (class extends StatePortStore {
        override async writeControl(taskId: string, control: ControlRecordV02): Promise<void> {
          if (failControlOnce && control.activeClaimId === null) {
            failControlOnce = false;
            throw new Error('INJECTED_CMD_WRITE_CONTROL');
          }
          return await super.writeControl(taskId, control);
        }
      })(store, ctxWithView.taskId);
      const port = new DurableStatePortV02({
        store,
        taskId: ctxWithView.taskId,
        initialControl: {
          controlVersion: ctxWithView.expectedControlVersion,
          epoch: ctxWithView.expectedEpoch,
          activeAuthorityRef: ctxWithView.policyAuthorityRef,
        },
        executionProfile: {
          isolationProfileRef: ctxWithView.executionProfileId,
          exclusionsPolicyVersion: baseView.exclusionsPolicyVersion,
          scratchIdentity: baseView.scratchIdentity,
          commandBounds: { timeoutMs: 30_000, maxOutputBytes: 1_048_576, maxCpuSeconds: 120, maxMemoryBytes: 536_870_912, maxProcessCount: 64 },
          patchBounds: { maxPatchBytes: 4096, maxChangedPaths: 5 },
        },
      });
      (port as unknown as { statePort: StatePortStore }).statePort = faultStore;
      await port.transition(task, 0);
      const claim = await port.claim(ctxWithView);
      const executor = createTestExecutorIdentityV02({ payloadDigest: ctxWithView.actionDigest });
      const attempt = await port.beginAttempt(claim.claimId, executor);
      const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctxWithView, { outcome: 'uncertain' });
      await port.recordOutcome(outcome);
      await port.setTaskControl(ctxWithView.taskId, 'paused', `pause-cmd-${disposition}`);
      const fence = await port.fenceAttemptRecipient(claim.claimId, executor);
      assert.ok(fence);
      const evidence =
        disposition === 'observed-and-accounted'
          ? {
              predecessorReceiptId: outcome.receiptId,
              effectEvidenceRef: { reference: 'eff-cmd-1', digest: computeCanonicalSha256('eff-cmd-1') },
              accountingEvidenceRefs: [{ reference: 'acc-cmd-1', digest: computeCanonicalSha256('acc-cmd-1') }],
            }
          : undefined;
      if (evidence) await port.publishRecoveryEvidence(ctxWithView.taskId, evidence);
      const preTask = await port.loadTask(ctxWithView.taskId);
      assert.ok(preTask);
      const preCtrl = await faultStore.readControl(ctxWithView.taskId, port.controlSeed);
      const recon = createTestUncertainReconciliationReceiptV02(outcome, claim, attempt, ctxWithView, {
        disposition,
        ...(evidence
          ? {
              effectEvidenceRef: evidence.effectEvidenceRef,
              accountingEvidenceRefs: [...evidence.accountingEvidenceRefs],
              evidenceRefs: [evidence.effectEvidenceRef, ...evidence.accountingEvidenceRefs],
            }
          : {
              fencedRecipientIdentity: fence.recipientIdentity,
              fencingGeneration: fence.fencingGeneration,
              fencingProof: fence.proofRef,
              adapterEvidenceRefs: fence.adapterEvidenceRefs,
              evidenceRefs: [...fence.adapterEvidenceRefs, fence.proofRef],
            }),
        expectedCurrentTaskStateVersion: preTask.stateVersion,
        expectedCurrentControlVersion: preCtrl.controlVersion,
      });

      failControlOnce = true;
      await assert.rejects(() => port.reconcileUncertain(recon, false), /INJECTED_CMD_WRITE_CONTROL/);
      assert.equal((await faultStore.readControl(ctxWithView.taskId, port.controlSeed)).activeClaimId, claim.claimId);

      const retried = await port.reconcileUncertain(recon, false);
      assert.deepEqual(retried, { outcome: 'settled', receiptId: recon.reconciliationId });
      const finalTask = await port.loadTask(ctxWithView.taskId);
      const finalTimeout = finalTask?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'timeoutMs');
      assert.ok(finalTimeout);
      assert.equal(finalTimeout.reservations.length, 0);
      assert.equal(finalTimeout.consumed, disposition === 'observed-and-accounted' ? 30_000 : 0, 'exact replay must not double-charge or corrupt budget ledger');
      assert.equal((await faultStore.readControl(ctxWithView.taskId, port.controlSeed)).activeClaimId, null);
    } finally {
      rmSync(baseDir, { recursive: true, force: true });
    }
  }
});

test('R3-INFLIGHT: overlapping same-receiver runCommand recordOutcome and recoverCommandOutcome never double-acquires/orphans read lease across both reply orders', async () => {
  for (const mode of ['delayed-uncertain-reply', 'delayed-lost-reply-throw', 'delayed-observed-reply'] as const) {
    const baseDir = mkdtempSync(join(tmpdir(), `pr343-inflight-${mode}-`));
    const rawReleases: (() => void | Promise<void>)[] = [];
    const recordCommitted = createDeferred();
    const releaseReply = createDeferred();
    let runPromise: Promise<unknown> | undefined;
    try {
      const cmdAction: RunCommandAction = {
        actionId: `act-cmd-inflight-${mode}`,
        kind: 'run_command',
        executable: 'pytest',
        argv: ['-q', 'tests/test_calculator.py'],
        workingDirectory: '/workspace/repo',
        purpose: 'Run test under inflight outcome check',
      };
      const cmdCtx = createTestRepositoryCommandAdmissionContextV02({
        action: cmdAction,
        executionProfileId: testProfile.profileId,
      });
      const baseTask = createTestAdmissionTaskStateV02(cmdCtx);
      const task: TaskState = {
        ...baseTask,
        budgetLedgers: [...(baseTask.budgetLedgers ?? []), { scope: 'task', kind: 'timeoutMs', limit: 60_000, consumed: 0, reservations: [], unit: 'count', configurationId: 'config-v1', version: 1 }],
      };
      const { manager, controller } = await createManager(cmdCtx.taskId, cmdCtx.workspaceId);
      const { view: baseView } = await manager.admitMeasuredCommandView({ workspaceId: cmdCtx.workspaceId, expectedRevisionDigest: cmdCtx.canonicalRevision });
      const issued = await manager.admitMeasuredCommandView({
        workspaceId: cmdCtx.workspaceId,
        expectedRevisionDigest: cmdCtx.canonicalRevision,
        trustedIsolationProfileRef: cmdCtx.executionProfileId,
        ownerView: {
          canonicalRevision: baseView.canonicalRevisionDigest,
          exclusionsPolicyVersion: baseView.exclusionsPolicyVersion,
          scratchIdentity: baseView.scratchIdentity,
          admittedFiles: baseView.admittedFiles,
          mountedReadOnly: true,
          isolationProfileRef: cmdCtx.executionProfileId,
        },
      });
      assert.ok(issued.measured);
      const ctxWithView: RepositoryAdmissionContextV02 = { ...cmdCtx, commandView: admissionCommandView(issued.view, issued.measured) };

      let readAcquisitions = 0;
      let readReleases = 0;
      const origAcquireRead = manager.acquireReadLease.bind(manager);
      manager.acquireReadLease = async (wsId, rev) => {
        readAcquisitions += 1;
        const lease = await origAcquireRead(wsId, rev);
        const origRel = lease.release.bind(lease);
        rawReleases.push(origRel);
        lease.release = async () => {
          readReleases += 1;
          await origRel();
        };
        return lease;
      };

      const store = new DurableStore(baseDir);
      await store.init();
      const port = new DurableStatePortV02({
        store,
        taskId: cmdCtx.taskId,
        initialControl: {
          controlVersion: cmdCtx.expectedControlVersion,
          epoch: cmdCtx.expectedEpoch,
          activeAuthorityRef: cmdCtx.policyAuthorityRef,
        },
        executionProfile: {
          isolationProfileRef: cmdCtx.executionProfileId,
          exclusionsPolicyVersion: baseView.exclusionsPolicyVersion,
          scratchIdentity: baseView.scratchIdentity,
          commandBounds: { timeoutMs: 30_000, maxOutputBytes: 1_048_576, maxCpuSeconds: 120, maxMemoryBytes: 536_870_912, maxProcessCount: 64 },
          patchBounds: { maxPatchBytes: 4096, maxChangedPaths: 5 },
        },
      });
      await port.transition(task, 0);

      const executor = manager.createCommandExecutor(testProfile, { allowedEnvKeys: [] });
      controller.executeHandler = async () => {
        if (mode === 'delayed-observed-reply') {
          return { exitCode: 0, stdout: 'ok', stderr: '', durationMs: 5, timedOut: false };
        }
        throw new Error('CONTAINER_CRASHED_UNCERTAIN');
      };

      const origRecord = port.recordOutcome.bind(port);
      const wrappedPort: StatePortV02 = {
        provenance: port.provenance,
        loadTask: id => port.loadTask(id),
        transition: (s, v) => port.transition(s, v),
        checkpoint: s => port.checkpoint(s),
        recover: id => port.recover(id),
        claim: c => port.claim(c),
        beginAttempt: (id, ex) => port.beginAttempt(id, ex),
        recordOutcome: async r => {
          const res = await origRecord(r);
          recordCommitted.resolve();
          await releaseReply.promise;
          if (mode === 'delayed-lost-reply-throw') throw new Error('RECORD_REPLY_LOST_AFTER_DURABLE_COMMIT');
          return res;
        },
        reconcileObservedOutcome: r => port.reconcileObservedOutcome(r),
        reconcileUncertain: (r, inc) => port.reconcileUncertain(r, inc),
        closeUnattemptedClaim: r => port.closeUnattemptedClaim(r),
        readOpenOutcome: id => port.readOpenOutcome(id),
      };

      const tools = new ControlledRepositoryTools({
        guardCapability: new MinimalGuard(cmdCtx.taskId, cmdCtx.workspaceId),
        fsPort: new MinimalFsPort(),
        limits: defaultLimits,
        statePort: wrappedPort,
        workspaceManager: manager,
        commandExecutor: executor,
        trustedCommandResourcePolicy: {
          isolationProfileRef: cmdCtx.executionProfileId,
          limits: { timeoutMs: 30_000, maxOutputBytes: 65_536, maxCpuCores: 2, maxMemoryBytes: 536_870_912, maxPids: 5 },
        },
        adapterIdentity: executor.getAdapterIdentity(),
        processIncarnation: executor.getProcessIncarnation(),
        fencingGeneration: executor.getFencingGeneration(),
        patchRecoveryHandoff: {
          async prepare(input) {
            await port.setTaskControl(cmdCtx.taskId, 'paused', `pause-inflight-${mode}`);
            const fence = await port.fenceAttemptRecipient(input.claim.claimId, { ...input.attempt.executorIdentity });
            assert.ok(fence);
            const t = await port.loadTask(cmdCtx.taskId);
            assert.ok(t);
            const snap = port.getJournalSnapshot(cmdCtx.taskId) as { controlVersion: number };
            const receipt = createTestUncertainReconciliationReceiptV02(input.outcome, input.claim, input.attempt, input.admission, {
              disposition: 'proven-not-dispatched',
              fencedRecipientIdentity: fence.recipientIdentity,
              fencingGeneration: fence.fencingGeneration,
              fencingProof: fence.proofRef,
              adapterEvidenceRefs: fence.adapterEvidenceRefs,
              evidenceRefs: [...fence.adapterEvidenceRefs, fence.proofRef],
              expectedCurrentTaskStateVersion: t.stateVersion,
              expectedCurrentControlVersion: snap.controlVersion,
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
      });

      const attemptId = `att-claim-${cmdAction.actionId}`;
      let runErr: unknown;
      runPromise = tools.runCommand(cmdAction, ctxWithView).catch(err => {
        runErr = err;
      });
      await recordCommitted.promise;
      const acqBeforeRecover = readAcquisitions;
      assert.equal(acqBeforeRecover, 2, 'receiver lease + DockerCommandExecutor internal execution lease');
      assert.equal(readReleases, 1, 'executor execution lease released before recordOutcome; receiver lease stays held');

      // While recordOutcome is in flight, same-attempt recovery refuses without acquiring an extra lease.
      await assert.rejects(() => raceTimeout(tools.recoverCommandOutcome(attemptId), `recover-while-inflight-${mode}`), { message: /^REPOSITORY_OUTCOME_LEASE_HELD:/ });
      assert.equal(readAcquisitions, acqBeforeRecover, 'no extra reader lease may be acquired during in-flight recording');

      // An unrelated compatible reader on the same workspace still succeeds concurrently.
      const compatibleReader = await raceTimeout(manager.acquireReadLease(cmdCtx.workspaceId), `compatible-reader-${mode}`);
      await compatibleReader.release();

      // Now let the delayed recordOutcome reply complete (or throw lost reply).
      releaseReply.resolve();
      await runPromise;

      if (mode === 'delayed-observed-reply') {
        assert.equal(runErr, undefined);
        assert.equal(readAcquisitions, acqBeforeRecover + 1);
        assert.equal(readReleases, readAcquisitions, 'receiver + executor + compatible reader each released once');
        await assert.rejects(() => tools.recoverCommandOutcome(attemptId), { message: /^COMMAND_RECOVERY_NOT_FOUND:/ });
      } else {
        assert.ok(runErr instanceof Error);
        assert.equal(readAcquisitions, acqBeforeRecover + 1, 'only receiver/executor leases + compatible reader');
        assert.equal(readReleases, readAcquisitions - 1, 'original uncertain lease stays held pending until recovery');

        const settled = await tools.recoverCommandOutcome(attemptId);
        assert.equal(settled.outcome, 'settled');
        assert.equal(readAcquisitions, acqBeforeRecover + 1, 'recovery must reuse original pending lease');
        assert.equal(readReleases, readAcquisitions, 'original lease releases exactly once after recovery');
      }

      assert.equal(manager.hasActiveReaderLease(cmdCtx.workspaceId), false, 'no orphaned reader lease may remain');
      const writer = await raceTimeout(manager.acquireWriteLease(cmdCtx.workspaceId), `writer-after-${mode}`);
      await writer.release();
    } finally {
      releaseReply.resolve();
      if (runPromise) await Promise.allSettled([runPromise]);
      for (const rel of rawReleases) {
        try {
          await rel();
        } catch {
          // already released
        }
      }
      rmSync(baseDir, { recursive: true, force: true });
    }
  }
});

test('R3-STALE: fresh recovery re-validates open outcome under acquired lease and refuses closed or replaced snapshots without double-mirroring', async () => {
  // Part A: closed before Receiver A acquires lease
  {
    const baseDir = mkdtempSync(join(tmpdir(), 'pr343-stale-closed-'));
    const snapshotCaptured = createDeferred();
    const resumeA = createDeferred();
    let recAPromise: Promise<unknown> | undefined;
    try {
      const ctx = createTestRepositoryAdmissionContextV02();
      const task = createTestAdmissionTaskStateV02(ctx);
      const store = new DurableStore(baseDir);
      await store.init();
      const port = new DurableStatePortV02({
        store,
        taskId: ctx.taskId,
        initialControl: {
          controlVersion: ctx.expectedControlVersion,
          epoch: ctx.expectedEpoch,
          activeAuthorityRef: ctx.policyAuthorityRef,
        },
      });
      await port.transition(task, 0);
      const claim = await port.claim(ctx);
      const executor = createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest });
      const attempt = await port.beginAttempt(claim.claimId, executor);
      const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctx, { outcome: 'uncertain' });
      await port.recordOutcome(outcome);
      await port.setTaskControl(ctx.taskId, 'paused', 'pause-stale-closed');
      assert.ok(await port.fenceAttemptRecipient(claim.claimId, executor));
      const evidence = makeRecoveryEvidence(outcome.receiptId, settledRev);
      await port.publishRecoveryEvidence(ctx.taskId, evidence);

      const { manager } = await createManager(ctx.taskId, ctx.workspaceId);
      const sps = new StatePortStore(store, ctx.taskId);
      const postTask = await port.loadTask(ctx.taskId);
      assert.ok(postTask);
      const preControl = await sps.readControl(ctx.taskId, port.controlSeed);

      let writeAcquisitions = 0;
      let writeReleases = 0;
      const origAcquireWrite = manager.acquireWriteLease.bind(manager);
      manager.acquireWriteLease = async (wsId, rev) => {
        writeAcquisitions += 1;
        const lease = await origAcquireWrite(wsId, rev);
        const rel = lease.release.bind(lease);
        lease.release = async () => {
          writeReleases += 1;
          await rel();
        };
        return lease;
      };

      const mirrored: string[] = [];
      let prepareCalls = 0;
      const wrapPort = (delayFirstRead: boolean): StatePortV02 => {
        let reads = 0;
        return {
          provenance: port.provenance,
          loadTask: id => port.loadTask(id),
          transition: (s, v) => port.transition(s, v),
          checkpoint: s => port.checkpoint(s),
          recover: id => port.recover(id),
          claim: c => port.claim(c),
          beginAttempt: (id, ex) => port.beginAttempt(id, ex),
          recordOutcome: r => port.recordOutcome(r),
          reconcileObservedOutcome: r => port.reconcileObservedOutcome(r),
          reconcileUncertain: (r, inc) => port.reconcileUncertain(r, inc),
          closeUnattemptedClaim: r => port.closeUnattemptedClaim(r),
          readOpenOutcome: async id => {
            reads += 1;
            const snap = await port.readOpenOutcome(id);
            if (delayFirstRead && reads === 1) {
              snapshotCaptured.resolve();
              await resumeA.promise;
            }
            return snap;
          },
        };
      };
      const handoff = {
        async prepare(input: { admission: typeof ctx; claim: typeof claim; attempt: typeof attempt; outcome: typeof outcome }) {
          prepareCalls += 1;
          const receipt = createTestUncertainReconciliationReceiptV02(input.outcome, input.claim, input.attempt, input.admission, {
            disposition: 'observed-and-accounted',
            effectEvidenceRef: evidence.effectEvidenceRef,
            accountingEvidenceRefs: [...evidence.accountingEvidenceRefs],
            evidenceRefs: [evidence.effectEvidenceRef, ...evidence.accountingEvidenceRefs],
            expectedCurrentTaskStateVersion: postTask.stateVersion,
            expectedCurrentControlVersion: preControl.controlVersion,
          });
          return { receipt, validationContext: createTestReconciliationValidationContextV02(receipt, input.outcome, input.claim, input.attempt, input.admission) };
        },
      };
      const receiverA = new ControlledRepositoryTools({
        guardCapability: new MinimalGuard(ctx.taskId, ctx.workspaceId),
        fsPort: new MinimalFsPort(),
        limits: defaultLimits,
        statePort: wrapPort(true),
        workspaceManager: manager,
        onSettledPatch: async rev => {
          mirrored.push(`A:${rev}`);
        },
        patchRecoveryHandoff: handoff,
      });
      const receiverB = new ControlledRepositoryTools({
        guardCapability: new MinimalGuard(ctx.taskId, ctx.workspaceId),
        fsPort: new MinimalFsPort(),
        limits: defaultLimits,
        statePort: wrapPort(false),
        workspaceManager: manager,
        onSettledPatch: async rev => {
          mirrored.push(`B:${rev}`);
        },
        patchRecoveryHandoff: handoff,
      });

      const pendingRecA = receiverA.recoverPatchOutcome(attempt.attemptId);
      recAPromise = pendingRecA;
      await snapshotCaptured.promise;
      assert.equal((await receiverB.recoverPatchOutcome(attempt.attemptId)).outcome, 'settled');
      resumeA.resolve();

      await assert.rejects(() => pendingRecA, { message: /^PATCH_RECOVERY_NOT_FOUND:/ });
      assert.deepEqual(mirrored, [`B:${settledRev}`], 'stale receiver A must not mirror a second time');
      assert.equal(prepareCalls, 1, 'stale receiver A must fail before invoking handoff prepare');
      assert.equal(writeAcquisitions, 2);
      assert.equal(writeReleases, 2, 'transient writer lease of stale receiver A must release');
      assert.equal(manager.hasActiveWriterLease(ctx.workspaceId), false);
    } finally {
      resumeA.resolve();
      if (recAPromise) await Promise.allSettled([recAPromise]);
      rmSync(baseDir, { recursive: true, force: true });
    }
  }

  // Part B: open outcome replaced with a different outcome digest between pre-lease discovery and in-lease validation
  {
    const baseDir = mkdtempSync(join(tmpdir(), 'pr343-stale-replaced-'));
    try {
      const ctx = createTestRepositoryAdmissionContextV02();
      const task = createTestAdmissionTaskStateV02(ctx);
      const store = new DurableStore(baseDir);
      await store.init();
      const port = new DurableStatePortV02({
        store,
        taskId: ctx.taskId,
        initialControl: {
          controlVersion: ctx.expectedControlVersion,
          epoch: ctx.expectedEpoch,
          activeAuthorityRef: ctx.policyAuthorityRef,
        },
      });
      await port.transition(task, 0);
      const claim = await port.claim(ctx);
      const executor = createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest });
      const attempt = await port.beginAttempt(claim.claimId, executor);
      const outcome1 = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctx, { outcome: 'uncertain' });
      const outcome2 = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctx, {
        outcome: 'uncertain',
        receiptId: 'repo-out-replaced-002',
      });

      const { manager } = await createManager(ctx.taskId, ctx.workspaceId);
      let reads = 0;
      let writeReleases = 0;
      const origAcquireWrite = manager.acquireWriteLease.bind(manager);
      manager.acquireWriteLease = async (wsId, rev) => {
        const lease = await origAcquireWrite(wsId, rev);
        const rel = lease.release.bind(lease);
        lease.release = async () => {
          writeReleases += 1;
          await rel();
        };
        return lease;
      };
      const portWithSwap: StatePortV02 = {
        provenance: port.provenance,
        loadTask: id => port.loadTask(id),
        transition: (s, v) => port.transition(s, v),
        checkpoint: s => port.checkpoint(s),
        recover: id => port.recover(id),
        claim: c => port.claim(c),
        beginAttempt: (id, ex) => port.beginAttempt(id, ex),
        recordOutcome: r => port.recordOutcome(r),
        reconcileObservedOutcome: r => port.reconcileObservedOutcome(r),
        reconcileUncertain: (r, inc) => port.reconcileUncertain(r, inc),
        closeUnattemptedClaim: r => port.closeUnattemptedClaim(r),
        readOpenOutcome: async () => {
          reads += 1;
          return {
            status: 'uncertain',
            admission: ctx,
            claim,
            attempt,
            outcome: reads === 1 ? outcome1 : outcome2,
          };
        },
      };
      let handoffCalled = false;
      const tools = new ControlledRepositoryTools({
        guardCapability: new MinimalGuard(ctx.taskId, ctx.workspaceId),
        fsPort: new MinimalFsPort(),
        limits: defaultLimits,
        statePort: portWithSwap,
        workspaceManager: manager,
        patchRecoveryHandoff: {
          async prepare() {
            handoffCalled = true;
            throw new Error('must not prepare stale replaced snapshot');
          },
        },
      });
      await assert.rejects(() => tools.recoverPatchOutcome(attempt.attemptId), { message: /^REPOSITORY_RECOVERY_STALE_SNAPSHOT:/ });
      assert.equal(handoffCalled, false);
      assert.equal(writeReleases, 1);
      assert.equal(manager.hasActiveWriterLease(ctx.workspaceId), false);
    } finally {
      rmSync(baseDir, { recursive: true, force: true });
    }
  }
});

test('R3-NOTFOUND: unknown patch/command attempts return operation-specific not-found without handoff, while matching open outcome still requires handoff', async () => {
  const baseDir = mkdtempSync(join(tmpdir(), 'pr343-notfound-'));
  try {
    const store = new DurableStore(baseDir);
    await store.init();
    const port = new DurableStatePortV02({ store });
    const toolsNoHandoff = new ControlledRepositoryTools({
      guardCapability: new MinimalGuard(),
      fsPort: new MinimalFsPort(),
      limits: defaultLimits,
      statePort: port,
    });

    await assert.rejects(() => toolsNoHandoff.recoverPatchOutcome('unknown-attempt-1'), { message: /^PATCH_RECOVERY_NOT_FOUND:/ });
    await assert.rejects(() => toolsNoHandoff.recoverCommandOutcome('unknown-attempt-1'), { message: /^COMMAND_RECOVERY_NOT_FOUND:/ });

    // Existing open patch outcome without handoff must still be refused with REPOSITORY_OUTCOME_RECOVERY_REQUIRED before lease acquisition.
    const ctx = createTestRepositoryAdmissionContextV02();
    const task = createTestAdmissionTaskStateV02(ctx);
    const seededPort = new DurableStatePortV02({
      store,
      taskId: ctx.taskId,
      initialControl: {
        controlVersion: ctx.expectedControlVersion,
        epoch: ctx.expectedEpoch,
        activeAuthorityRef: ctx.policyAuthorityRef,
      },
    });
    await seededPort.transition(task, 0);
    const claim = await seededPort.claim(ctx);
    const attempt = await seededPort.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest }));
    const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctx, { outcome: 'uncertain' });
    await seededPort.recordOutcome(outcome);

    const { manager } = await createManager(ctx.taskId, ctx.workspaceId);
    let leaseAcq = 0;
    const origAcq = manager.acquireWriteLease.bind(manager);
    manager.acquireWriteLease = async (wsId, rev) => {
      leaseAcq += 1;
      return await origAcq(wsId, rev);
    };
    const toolsOpenNoHandoff = new ControlledRepositoryTools({
      guardCapability: new MinimalGuard(ctx.taskId, ctx.workspaceId),
      fsPort: new MinimalFsPort(),
      limits: defaultLimits,
      statePort: seededPort,
      workspaceManager: manager,
    });
    // Mismatched operation for existing patch attempt returns COMMAND_RECOVERY_NOT_FOUND without requiring handoff.
    await assert.rejects(() => toolsOpenNoHandoff.recoverCommandOutcome(attempt.attemptId), { message: /^COMMAND_RECOVERY_NOT_FOUND:/ });
    // Matching operation for existing open attempt without handoff requires recovery handoff before acquiring a lease.
    await assert.rejects(() => toolsOpenNoHandoff.recoverPatchOutcome(attempt.attemptId), { message: /^REPOSITORY_OUTCOME_RECOVERY_REQUIRED:/ });
    assert.equal(leaseAcq, 0);
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});

test('R3-ASSERTION: held writer lease rejects recovery with anchored REPOSITORY_OUTCOME_LEASE_HELD prefix without source-layout coupling', async () => {
  const expectedRegex = /^REPOSITORY_OUTCOME_LEASE_HELD:.*(?:original|pending)/;
  assert.equal(expectedRegex.test("REPOSITORY_OUTCOME_LEASE_HELD: Workspace 'ws-test-1' lease is held; retry via original or pending receiver"), true);
  assert.equal(expectedRegex.test('unexpected pending state'), false);
  assert.equal(expectedRegex.test('some unrelated original error'), false);
  assert.equal(expectedRegex.test('WRAPPED REPOSITORY_OUTCOME_LEASE_HELD: pending'), false);

  const baseDir = mkdtempSync(join(tmpdir(), 'pr343-lease-held-behavior-'));
  try {
    const ctx = createTestRepositoryAdmissionContextV02();
    const store = new DurableStore(baseDir);
    await store.init();
    const port = new DurableStatePortV02({
      store,
      taskId: ctx.taskId,
      initialControl: { controlVersion: ctx.expectedControlVersion, epoch: ctx.expectedEpoch, activeAuthorityRef: ctx.policyAuthorityRef },
    });
    await port.transition(createTestAdmissionTaskStateV02(ctx), 0);
    const claim = await port.claim(ctx);
    const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest }));
    const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctx, { outcome: 'uncertain' });
    await port.recordOutcome(outcome);

    const { manager } = await createManager(ctx.taskId, ctx.workspaceId);
    let leaseAcq = 0;
    const origAcq = manager.acquireWriteLease.bind(manager);
    manager.acquireWriteLease = async (wsId, rev) => {
      leaseAcq += 1;
      return await origAcq(wsId, rev);
    };
    const heldLease = await manager.acquireWriteLease(ctx.workspaceId);
    try {
      const freshTools = new ControlledRepositoryTools({
        guardCapability: new MinimalGuard(ctx.taskId, ctx.workspaceId),
        fsPort: new MinimalFsPort(),
        limits: defaultLimits,
        statePort: port,
        workspaceManager: manager,
        patchRecoveryHandoff: {
          async prepare() {
            throw new Error('handoff should not run while workspace writer lease is held');
          },
        },
      });
      await assert.rejects(() => raceTimeout(freshTools.recoverPatchOutcome(attempt.attemptId), 'held-writer-patch-recovery'), { message: expectedRegex });
      assert.equal(leaseAcq, 1, 'refused recovery must not acquire an additional write lease while original lease is held');
    } finally {
      await heldLease.release();
    }
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
});
