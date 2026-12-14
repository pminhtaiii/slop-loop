import { seedStatePortV02 } from '../fixtures/state-port-v02-seed.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import {
  computeCanonicalSha256,
  computeReconciliationDigest,
  validateAttemptReconciliationReceiptV02,
  type AttemptReconciliationReceiptV02,
  type RepositoryAdmissionContextV02,
  type TaskState,
} from '../../../src/contracts/foundation/uc03.ts';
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
} from '../../../src/foundation/repository-tools.ts';
import { DurableStatePortV02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import { StatePortStore } from '../../../src/persistence/adapters/state-port-test-support.ts';
import type { ControlRecordV02, RecoveryEvidenceV02, StoredClaimV02 } from '../../../src/persistence/adapters/state-port-test-support.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import {
  createTestAdmissionTaskStateV02,
  createTestExecutorIdentityV02,
  createTestObservedReconciliationReceiptV02,
  createTestProviderAdmissionContextV02,
  createTestProviderOutcomeReceiptV02,
  createTestProviderRequest,
  createTestProviderUsage,
  createTestReconciliationValidationContextV02,
  createTestRepositoryAdmissionContextV02,
  createTestRepositoryCommandAdmissionContextV02,
  createTestRepositoryOutcomeReceiptV02,
  createTestUncertainReconciliationReceiptV02,
} from '../support/uc03/state-fixtures.ts';

const canonicalRev = 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const settledRev = computeCanonicalSha256('pr343-r3-settled-revision');
const defaultLimits: RepositoryReadLimits = { maxExcerptBytes: 4096, maxResultCount: 50 };

class MinimalGuard implements ExecutionGuardReadCapability {
  readonly provenance = 'mock' as const;
  readonly capabilityId = 'cap-pr343-fr3001';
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
    void plan;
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

type FaultKind = 'none' | 'before-binding' | 'before-task' | 'before-recon' | 'before-control';

async function seededUncertainPatchScenario(prefix = 'fr3001-tbr-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const ctx = createTestRepositoryAdmissionContextV02();
  const store = new DurableStore(dir);
  await store.init();
  let armed: FaultKind = 'none';
  let writesSinceReset = 0;
  const disk = new (class extends StatePortStore {
    override async writeTask(taskId: string, task: TaskState): Promise<void> {
      if (armed === 'before-task') {
        armed = 'none';
        throw new Error('INJECTED_BEFORE_TASK');
      }
      writesSinceReset += 1;
      await super.writeTask(taskId, task);
    }
    override async writeJson(path: string, value: unknown): Promise<void> {
      if (armed === 'before-recon' && basename(path).startsWith('recon-')) {
        armed = 'none';
        throw new Error('MERGER_DISK_FAULT');
      }
      writesSinceReset += 1;
      await super.writeJson(path, value);
    }
    override async writeClaim(taskId: string, claim: StoredClaimV02): Promise<void> {
      if (armed === 'before-binding' && claim.pendingSettlement !== undefined) {
        armed = 'none';
        throw new Error('INJECTED_BEFORE_BINDING');
      }
      writesSinceReset += 1;
      await super.writeClaim(taskId, claim);
    }
    override async writeControl(taskId: string, control: ControlRecordV02): Promise<void> {
      if (armed === 'before-control' && control.activeClaimId === null) {
        armed = 'none';
        throw new Error('INJECTED_BEFORE_CONTROL');
      }
      writesSinceReset += 1;
      await super.writeControl(taskId, control);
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
  (port as unknown as { statePort: StatePortStore }).statePort = disk;
  await port.transition(createTestAdmissionTaskStateV02(ctx), 0);
  const claim = await port.claim(ctx);
  const executor = createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest });
  const attempt = await port.beginAttempt(claim.claimId, executor);
  const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctx, { outcome: 'uncertain' });
  await port.recordOutcome(outcome);
  await port.setTaskControl(ctx.taskId, 'paused', 'merger-pause');
  assert.ok(await port.fenceAttemptRecipient(claim.claimId, executor));
  const evidence = makeRecoveryEvidence(outcome.receiptId, settledRev);
  assert.equal(await port.publishRecoveryEvidence(ctx.taskId, evidence), true);
  const beforeTask = await port.loadTask(ctx.taskId);
  assert.ok(beforeTask);
  const beforeControl = await disk.readControl(ctx.taskId, port.controlSeed);
  const { manager } = await createManager(ctx.taskId, ctx.workspaceId);
  let prepared: AttemptReconciliationReceiptV02 | undefined;
  let prepares = 0;
  const mirrors: string[] = [];
  const tools = new ControlledRepositoryTools({
    guardCapability: new MinimalGuard(ctx.taskId, ctx.workspaceId),
    fsPort: new MinimalFsPort(),
    limits: defaultLimits,
    statePort: port,
    workspaceManager: manager,
    onSettledPatch: async (rev: string) => {
      mirrors.push(rev);
    },
    patchRecoveryHandoff: {
      async prepare(input) {
        prepares += 1;
        const receipt = createTestUncertainReconciliationReceiptV02(input.outcome, input.claim, input.attempt, input.admission, {
          disposition: 'observed-and-accounted',
          effectEvidenceRef: evidence.effectEvidenceRef,
          accountingEvidenceRefs: [...evidence.accountingEvidenceRefs],
          evidenceRefs: [evidence.effectEvidenceRef, ...evidence.accountingEvidenceRefs],
          expectedCurrentTaskStateVersion: beforeTask.stateVersion,
          expectedCurrentControlVersion: beforeControl.controlVersion,
        });
        prepared = receipt;
        return { receipt, validationContext: createTestReconciliationValidationContextV02(receipt, input.outcome, input.claim, input.attempt, input.admission) };
      },
    },
  });
  return {
    dir,
    ctx,
    disk,
    port,
    claim,
    attempt,
    outcome,
    evidence,
    beforeTask,
    beforeControl,
    manager,
    tools,
    mirrors,
    arm: (kind: FaultKind) => {
      armed = kind;
    },
    resetWriteCount: () => {
      writesSinceReset = 0;
    },
    writeCount: () => writesSinceReset,
    receipt: () => {
      assert.ok(prepared);
      return prepared;
    },
    prepares: () => prepares,
  };
}

async function readEffects(f: Awaited<ReturnType<typeof seededUncertainPatchScenario>>) {
  const reconId = f.receipt().reconciliationId;
  return {
    task: await f.port.loadTask(f.ctx.taskId),
    control: await f.disk.readControl(f.ctx.taskId, f.port.controlSeed),
    claim: await f.disk.readClaim(f.ctx.taskId, f.claim.claimId),
    attempt: await f.disk.readAttempt(f.ctx.taskId, f.attempt.attemptId),
    recon: await f.disk.readReconciliation(f.ctx.taskId, reconId),
  };
}

function resign(receipt: AttemptReconciliationReceiptV02, patch: Record<string, unknown>): AttemptReconciliationReceiptV02 {
  const next = { ...(receipt as unknown as Record<string, unknown>), ...patch };
  return { ...next, reconciliationDigest: computeReconciliationDigest(next) } as unknown as AttemptReconciliationReceiptV02;
}

test('F-R3-001: actual task committed before reconciliation record safely replays on exact retry and matches clean settlement', async () => {
  const clean = await seededUncertainPatchScenario('fr3001-clean-');
  const faulted = await seededUncertainPatchScenario('fr3001-tbr-');
  const compound = await seededUncertainPatchScenario('fr3001-compound-');
  try {
    // 1. Clean baseline
    assert.deepEqual(await clean.tools.recoverPatchOutcome(clean.attempt.attemptId), {
      outcome: 'settled',
      receiptId: clean.receipt().reconciliationId,
      observedRevisionDigest: settledRev,
    });
    const cleanEffects = await readEffects(clean);
    assert.deepEqual(clean.mirrors, [settledRev]);
    assert.equal(clean.manager.hasActiveWriterLease(clean.ctx.workspaceId), false);

    // 2. Task committed before reconciliation record write fails
    faulted.arm('before-recon');
    await assert.rejects(faulted.tools.recoverPatchOutcome(faulted.attempt.attemptId), { message: /^MERGER_DISK_FAULT$/ });
    const mid = await readEffects(faulted);
    assert.equal(mid.task?.stateVersion, faulted.beforeTask.stateVersion + 1);
    assert.equal(mid.task?.repositoryRevisionDigest, settledRev);
    assert.equal(mid.task?.node, 'Verify');
    assert.equal(mid.control.activeClaimId, faulted.claim.claimId);
    assert.equal(mid.control.controlVersion, faulted.beforeControl.controlVersion);
    assert.equal(mid.claim?.status, 'uncertain');
    assert.equal(mid.attempt?.status, 'uncertain');
    assert.equal(mid.recon, null);
    assert.deepEqual(faulted.mirrors, []);
    assert.equal(faulted.manager.hasActiveWriterLease(faulted.ctx.workspaceId), true);

    const retry = await faulted.tools.recoverPatchOutcome(faulted.attempt.attemptId);
    assert.deepEqual(retry, {
      outcome: 'settled',
      receiptId: faulted.receipt().reconciliationId,
      observedRevisionDigest: settledRev,
    });
    const after = await readEffects(faulted);
    assert.deepEqual(after, cleanEffects, 'persisted task/control/claim/attempt/recon must match clean settlement');
    assert.equal(after.task?.budgetLedgers?.find(l => l.kind === 'repair')?.consumed, 1);
    assert.deepEqual(after.task?.budgetLedgers?.find(l => l.kind === 'repair')?.reservations, []);
    assert.deepEqual(faulted.mirrors, [settledRev]);
    assert.equal(faulted.prepares(), 1);
    assert.equal(faulted.manager.hasActiveWriterLease(faulted.ctx.workspaceId), false);

    // Repeated exact retry is idempotent with zero writes or extra mirrors.
    faulted.resetWriteCount();
    assert.deepEqual(await faulted.port.reconcileUncertain(faulted.receipt(), true), {
      outcome: 'settled',
      receiptId: faulted.receipt().reconciliationId,
      observedRevisionDigest: settledRev,
    });
    assert.equal(faulted.writeCount(), 0);
    assert.deepEqual(await readEffects(faulted), after);
    assert.equal(faulted.mirrors.length, 1);
    const files = await readdir(faulted.disk.statePath(faulted.ctx.taskId, ''));
    assert.equal(files.filter(x => x.startsWith('recon-')).length, 1);
    await assert.rejects(faulted.tools.recoverPatchOutcome(faulted.attempt.attemptId), { message: /^PATCH_RECOVERY_NOT_FOUND:/ });
    assert.equal(faulted.manager.hasActiveWriterLease(faulted.ctx.workspaceId), false);

    // 3. Compound fault: pre-recon fault followed by post-recon writeControl fault, then final retry.
    compound.arm('before-recon');
    await assert.rejects(compound.tools.recoverPatchOutcome(compound.attempt.attemptId), { message: /^MERGER_DISK_FAULT$/ });
    compound.arm('before-control');
    await assert.rejects(compound.tools.recoverPatchOutcome(compound.attempt.attemptId), { message: /^INJECTED_BEFORE_CONTROL$/ });
    assert.deepEqual(compound.mirrors, []);
    assert.equal(compound.manager.hasActiveWriterLease(compound.ctx.workspaceId), true);
    const finished = await compound.tools.recoverPatchOutcome(compound.attempt.attemptId);
    assert.equal(finished.outcome, 'settled');
    assert.deepEqual(await readEffects(compound), cleanEffects);
    assert.deepEqual(compound.mirrors, [settledRev]);
    assert.equal(compound.manager.hasActiveWriterLease(compound.ctx.workspaceId), false);
  } finally {
    rmSync(clean.dir, { recursive: true, force: true });
    rmSync(faulted.dir, { recursive: true, force: true });
    rmSync(compound.dir, { recursive: true, force: true });
  }
});

test('F-R3-001: observed-unsettled patch boundary recovers when task committed before recon write', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fr3001-obs-tbr-'));
  try {
    const ctx = createTestRepositoryAdmissionContextV02();
    const store = new DurableStore(dir);
    await store.init();
    let failReconOnce = false;
    let writes = 0;
    const faultStore = new (class extends StatePortStore {
      override async writeTask(taskId: string, task: TaskState): Promise<void> {
        writes += 1;
        await super.writeTask(taskId, task);
      }
      override async writeJson(path: string, value: unknown): Promise<void> {
        if (failReconOnce && basename(path).startsWith('recon-')) {
          failReconOnce = false;
          throw new Error('INJECTED_OBS_BEFORE_RECON');
        }
        writes += 1;
        await super.writeJson(path, value);
      }
      override async writeClaim(taskId: string, claim: StoredClaimV02): Promise<void> {
        writes += 1;
        await super.writeClaim(taskId, claim);
      }
      override async writeControl(taskId: string, control: ControlRecordV02): Promise<void> {
        writes += 1;
        await super.writeControl(taskId, control);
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
    await port.transition(createTestAdmissionTaskStateV02(ctx), 0);
    const claim = await port.claim(ctx);
    const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest }));
    const postBeginTask = await port.loadTask(ctx.taskId);
    assert.ok(postBeginTask);
    await seedStatePortV02(port.store, ctx.taskId, [{ record: { kind: 'task' }, value: { ...postBeginTask, node: 'Repair' } }]);
    const observed = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctx, { outcome: 'observed' });
    assert.deepEqual(await port.recordOutcome(observed), { outcome: 'recorded-unsettled', receiptId: observed.receiptId });
    assert.ok(observed.observedResultRevisionDigest);
    await seedStatePortV02(port.store, ctx.taskId, [{ record: { kind: 'task' }, value: { ...postBeginTask, node: 'Patch', repositoryRevisionDigest: observed.observedResultRevisionDigest } }]);
    const preCtrl = await faultStore.readControl(ctx.taskId, port.controlSeed);
    const recon = createTestObservedReconciliationReceiptV02(observed, claim, attempt, ctx, {
      expectedCurrentTaskStateVersion: postBeginTask.stateVersion,
      expectedCurrentControlVersion: preCtrl.controlVersion,
    });

    failReconOnce = true;
    await assert.rejects(port.reconcileObservedOutcome(recon), /INJECTED_OBS_BEFORE_RECON/);
    const midTask = await port.loadTask(ctx.taskId);
    assert.equal(midTask?.stateVersion, postBeginTask.stateVersion + 1);
    assert.equal(midTask?.node, 'Verify');
    assert.equal((await faultStore.readControl(ctx.taskId, port.controlSeed)).activeClaimId, claim.claimId);
    assert.equal(await faultStore.readReconciliation(ctx.taskId, recon.reconciliationId), null);

    // Tampered ledger must refuse without modifying records.
    const savedLedgers = midTask?.budgetLedgers ?? [];
    assert.ok(midTask);
    await seedStatePortV02(port.store, ctx.taskId, [
      {
        record: { kind: 'task' },
        value: {
          ...midTask,
          budgetLedgers: savedLedgers.map(l => (l.kind === 'repair' ? { ...l, consumed: 0 } : l)),
        },
      },
    ]);
    writes = 0;
    assert.equal((await port.reconcileObservedOutcome(recon)).outcome, 'conflict');
    assert.equal(writes, 0);
    await seedStatePortV02(port.store, ctx.taskId, [{ record: { kind: 'task' }, value: midTask }]);

    // Exact retry completes cleanly.
    const retried = await port.reconcileObservedOutcome(recon);
    assert.deepEqual(retried, { outcome: 'settled', receiptId: recon.reconciliationId });
    const finalTask = await port.loadTask(ctx.taskId);
    const finalClaim = await faultStore.readClaim(ctx.taskId, claim.claimId);
    const finalCtrl = await faultStore.readControl(ctx.taskId, port.controlSeed);
    assert.equal(finalTask?.stateVersion, postBeginTask.stateVersion + 1);
    assert.equal(finalTask?.budgetLedgers?.find(l => l.kind === 'repair')?.consumed, 1);
    assert.equal(finalClaim?.status, 'settled');
    assert.deepEqual(finalClaim?.settlementResult, { outcome: 'settled', receiptId: observed.receiptId });
    assert.equal(finalCtrl.controlVersion, preCtrl.controlVersion + 1);
    assert.equal(finalCtrl.activeClaimId, null);

    writes = 0;
    assert.deepEqual(await port.reconcileObservedOutcome(recon), { outcome: 'settled', receiptId: recon.reconciliationId });
    assert.equal(writes, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('F-R3-001: run_command and provider-request task-before-recon boundaries recover without duplicate ledger charge', async () => {
  for (const disposition of ['observed-and-accounted', 'proven-not-dispatched'] as const) {
    const dir = mkdtempSync(join(tmpdir(), `fr3001-cmd-${disposition}-`));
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
      const store = new DurableStore(dir);
      await store.init();
      let failReconOnce = false;
      let writes = 0;
      const faultStore = new (class extends StatePortStore {
        override async writeTask(taskId: string, t: TaskState): Promise<void> {
          writes += 1;
          await super.writeTask(taskId, t);
        }
        override async writeJson(path: string, value: unknown): Promise<void> {
          if (failReconOnce && basename(path).startsWith('recon-')) {
            failReconOnce = false;
            throw new Error('INJECTED_CMD_BEFORE_RECON');
          }
          writes += 1;
          await super.writeJson(path, value);
        }
        override async writeClaim(taskId: string, c: StoredClaimV02): Promise<void> {
          writes += 1;
          await super.writeClaim(taskId, c);
        }
        override async writeControl(taskId: string, c: ControlRecordV02): Promise<void> {
          writes += 1;
          await super.writeControl(taskId, c);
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
              effectEvidenceRef: { reference: 'eff-cmd-tbr', digest: computeCanonicalSha256('eff-cmd-tbr') },
              accountingEvidenceRefs: [{ reference: 'acc-cmd-tbr', digest: computeCanonicalSha256('acc-cmd-tbr') }],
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

      failReconOnce = true;
      await assert.rejects(port.reconcileUncertain(recon, false), /INJECTED_CMD_BEFORE_RECON/);
      const midTask = await port.loadTask(ctxWithView.taskId);
      assert.ok(midTask);
      assert.equal(await faultStore.readReconciliation(ctxWithView.taskId, recon.reconciliationId), null);
      assert.equal(midTask.budgetLedgers?.find(l => l.kind === 'timeoutMs')?.consumed, disposition === 'observed-and-accounted' ? 30_000 : 0);

      // Tampering with settled/released ledger before recon write fails closed with 0 writes.
      await seedStatePortV02(port.store, ctxWithView.taskId, [
        {
          record: { kind: 'task' },
          value: {
            ...midTask,
            budgetLedgers: midTask.budgetLedgers?.map(l => (l.kind === 'timeoutMs' ? { ...l, consumed: 999 } : l)),
          },
        },
      ]);
      writes = 0;
      assert.equal((await port.reconcileUncertain(recon, false)).outcome, 'conflict');
      assert.equal(writes, 0);
      await seedStatePortV02(port.store, ctxWithView.taskId, [{ record: { kind: 'task' }, value: midTask }]);

      const retried = await port.reconcileUncertain(recon, false);
      assert.deepEqual(retried, { outcome: 'settled', receiptId: recon.reconciliationId });
      const finalTimeout = (await port.loadTask(ctxWithView.taskId))?.budgetLedgers?.find(l => l.kind === 'timeoutMs');
      assert.equal(finalTimeout?.reservations.length, 0);
      assert.equal(finalTimeout?.consumed, disposition === 'observed-and-accounted' ? 30_000 : 0);
      assert.equal((await faultStore.readControl(ctxWithView.taskId, port.controlSeed)).activeClaimId, null);

      writes = 0;
      assert.deepEqual(await port.reconcileUncertain(recon, false), { outcome: 'settled', receiptId: recon.reconciliationId });
      assert.equal(writes, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  for (const role of ['coder', 'reviewer'] as const) {
    const dir = mkdtempSync(join(tmpdir(), `fr3001-prov-${role}-`));
    try {
      const request = createTestProviderRequest({ role });
      const provCtx = createTestProviderAdmissionContextV02({ providerRequest: request });
      const seedTask = createTestAdmissionTaskStateV02(provCtx);
      const store = new DurableStore(dir);
      await store.init();
      let failReconOnce = false;
      let writes = 0;
      const faultStore = new (class extends StatePortStore {
        override async writeTask(taskId: string, t: TaskState): Promise<void> {
          writes += 1;
          await super.writeTask(taskId, t);
        }
        override async writeJson(path: string, value: unknown): Promise<void> {
          if (failReconOnce && basename(path).startsWith('recon-')) {
            failReconOnce = false;
            throw new Error('INJECTED_PROV_BEFORE_RECON');
          }
          writes += 1;
          await super.writeJson(path, value);
        }
        override async writeClaim(taskId: string, c: StoredClaimV02): Promise<void> {
          writes += 1;
          await super.writeClaim(taskId, c);
        }
        override async writeControl(taskId: string, c: ControlRecordV02): Promise<void> {
          writes += 1;
          await super.writeControl(taskId, c);
        }
      })(store, provCtx.taskId);
      const port = new DurableStatePortV02({
        store,
        taskId: provCtx.taskId,
        initialControl: {
          controlVersion: provCtx.expectedControlVersion,
          epoch: provCtx.expectedEpoch,
          activeAuthorityRef: {
            policyId: provCtx.providerIdentity.pricingPolicyId,
            policyVersion: provCtx.providerIdentity.pricingPolicyVersion,
            configId: provCtx.providerIdentity.configId,
            configVersion: provCtx.providerIdentity.configVersion,
            issuerKeyRef: provCtx.providerIdentity.issuerKeyRef,
            decisionAuthorityGeneration: provCtx.providerIdentity.decisionAuthorityGeneration,
          },
        },
      });
      (port as unknown as { statePort: StatePortStore }).statePort = faultStore;
      await port.transition(seedTask, 0);
      const claim = await port.claim(provCtx);
      assert.notEqual(claim.claimId, '');
      const executor = createTestExecutorIdentityV02({ payloadDigest: provCtx.requestContentDigest });
      const attempt = await port.beginAttempt(claim.claimId, executor);
      assert.notEqual(attempt.attemptId, '');
      const outcome = createTestProviderOutcomeReceiptV02(claim, attempt, provCtx, { outcome: 'uncertain' });
      assert.equal((await port.recordOutcome(outcome)).outcome, 'uncertain');
      assert.equal(await port.setTaskControl(provCtx.taskId, 'paused', `pause-prov-${role}`), true);
      const fence = await port.fenceAttemptRecipient(claim.claimId, executor);
      assert.ok(fence);
      const usage = createTestProviderUsage({ inputTokens: 100, outputTokens: 20, billableTokens: 120, costUsd: 0.003 });
      const evidence =
        role === 'coder'
          ? {
              predecessorReceiptId: outcome.receiptId,
              effectEvidenceRef: { reference: 'eff-prov-tbr', digest: computeCanonicalSha256('eff-prov-tbr') },
              accountingEvidenceRefs: [{ reference: 'acc-prov-tbr', digest: computeCanonicalSha256('acc-prov-tbr') }],
              observedUsage: usage,
            }
          : undefined;
      if (evidence) await port.publishRecoveryEvidence(provCtx.taskId, evidence);
      const preTask = await port.loadTask(provCtx.taskId);
      assert.ok(preTask);
      const preCtrl = await faultStore.readControl(provCtx.taskId, port.controlSeed);
      const recon = createTestUncertainReconciliationReceiptV02(outcome, claim, attempt, provCtx, {
        disposition: role === 'coder' ? 'observed-and-accounted' : 'proven-not-dispatched',
        ...(evidence
          ? {
              effectEvidenceRef: evidence.effectEvidenceRef,
              accountingEvidenceRefs: [...evidence.accountingEvidenceRefs],
              evidenceRefs: [evidence.effectEvidenceRef, ...evidence.accountingEvidenceRefs],
              observedUsage: usage,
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

      failReconOnce = true;
      await assert.rejects(port.reconcileUncertain(recon), /INJECTED_PROV_BEFORE_RECON/);
      const midTask = await port.loadTask(provCtx.taskId);
      assert.ok(midTask);
      assert.equal(await faultStore.readReconciliation(provCtx.taskId, recon.reconciliationId), null);

      // Tampering with settled/released provider ledger before recon write fails closed with 0 writes.
      await seedStatePortV02(port.store, provCtx.taskId, [
        {
          record: { kind: 'task' },
          value: {
            ...midTask,
            budgetLedgers: midTask.budgetLedgers?.map(l => (l.scope === 'task' && l.kind === 'tokens' ? { ...l, consumed: 9999 } : l)),
          },
        },
      ]);
      writes = 0;
      assert.equal((await port.reconcileUncertain(recon)).outcome, 'conflict');
      assert.equal(writes, 0);
      await seedStatePortV02(port.store, provCtx.taskId, [{ record: { kind: 'task' }, value: midTask }]);

      assert.deepEqual(await port.reconcileUncertain(recon), { outcome: 'settled', receiptId: recon.reconciliationId });
      const finalTask = await port.loadTask(provCtx.taskId);
      const tok = finalTask?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'tokens');
      const cost = finalTask?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'cost');
      const iter = finalTask?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'iteration');
      assert.equal(tok?.reservations.length, 0);
      assert.equal(cost?.reservations.length, 0);
      assert.equal(tok?.consumed, role === 'coder' ? 120 : 0);
      assert.equal(cost?.consumed, role === 'coder' ? 0.003 : 0);
      assert.equal(iter?.consumed, role === 'reviewer' ? 1 : 0);
      assert.equal((await faultStore.readControl(provCtx.taskId, port.controlSeed)).activeClaimId, null);

      writes = 0;
      assert.deepEqual(await port.reconcileUncertain(recon), { outcome: 'settled', receiptId: recon.reconciliationId });
      assert.equal(writes, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('F-R3-001 negative: post-writeTask / pre-recon refusal cases fail closed with zero additional writes and lease preserved', async () => {
  const vectors = [
    'modified-receipt-bad-digest',
    'wrong-expected-task-version',
    'wrong-expected-control-version',
    'altered-task-revision',
    'altered-task-ledger',
    'newer-active-claim',
    'wrong-epoch',
    'unrelated-later-state',
  ] as const;

  for (const vector of vectors) {
    const f = await seededUncertainPatchScenario(`fr3001-neg-${vector}-`);
    try {
      f.arm('before-recon');
      await assert.rejects(f.tools.recoverPatchOutcome(f.attempt.attemptId), { message: /^MERGER_DISK_FAULT$/ });
      const base = f.receipt();
      const midTask = await f.port.loadTask(f.ctx.taskId);
      const midCtrl = await f.disk.readControl(f.ctx.taskId, f.port.controlSeed);
      assert.ok(midTask);

      let submitReceipt: AttemptReconciliationReceiptV02 = base;
      if (vector === 'modified-receipt-bad-digest') {
        const wrongDigest = computeCanonicalSha256({ badReconciliationDigestFor: base.reconciliationDigest });
        assert.notEqual(wrongDigest, base.reconciliationDigest);
        assert.match(wrongDigest, /^sha256:[0-9a-f]{64}$/);
        submitReceipt = { ...base, reconciliationDigest: wrongDigest };
        assert.equal(submitReceipt.expectedCurrentControlVersion, base.expectedCurrentControlVersion);
      } else if (vector === 'wrong-expected-task-version') {
        submitReceipt = resign(base, { expectedCurrentTaskStateVersion: base.expectedCurrentTaskStateVersion + 1 });
      } else if (vector === 'wrong-expected-control-version') {
        submitReceipt = resign(base, { expectedCurrentControlVersion: base.expectedCurrentControlVersion - 1 });
      } else if (vector === 'altered-task-revision') {
        await seedStatePortV02(f.port.store, f.ctx.taskId, [{ record: { kind: 'task' }, value: { ...midTask, repositoryRevisionDigest: computeCanonicalSha256('tampered-rev') } }]);
      } else if (vector === 'altered-task-ledger') {
        await seedStatePortV02(f.port.store, f.ctx.taskId, [
          {
            record: { kind: 'task' },
            value: {
              ...midTask,
              budgetLedgers: midTask.budgetLedgers?.map(l => (l.kind === 'repair' ? { ...l, consumed: 0 } : l)),
            },
          },
        ]);
      } else if (vector === 'newer-active-claim') {
        await f.disk.writeControl(f.ctx.taskId, { ...midCtrl, activeClaimId: 'claim-newer-unrelated' });
      } else if (vector === 'wrong-epoch') {
        await f.disk.writeControl(f.ctx.taskId, { ...midCtrl, epoch: midCtrl.epoch + 1 });
      } else if (vector === 'unrelated-later-state') {
        await seedStatePortV02(f.port.store, f.ctx.taskId, [{ record: { kind: 'task' }, value: { ...midTask, stateVersion: midTask.stateVersion + 1 } }]);
      }

      const snapshotBefore = await readEffects(f);
      f.resetWriteCount();
      const refused = await f.port.reconcileUncertain(submitReceipt, true);
      assert.equal(refused.outcome, 'conflict', `${vector} must refuse with conflict`);
      assert.equal(f.writeCount(), 0, `${vector} must perform zero additional writes`);
      assert.deepEqual(await readEffects(f), snapshotBefore, `${vector} must leave all persisted records untouched`);
      assert.deepEqual(f.mirrors, [], `${vector} must not mirror`);
      assert.equal(f.manager.hasActiveWriterLease(f.ctx.workspaceId), true, `${vector} keeps writer lease held on direct port refusal`);
    } finally {
      rmSync(f.dir, { recursive: true, force: true });
    }
  }
});

test('F-R3-001 controls: before-task fault refusal control and preserved after-recon recovery', async () => {
  const beforeTaskFault = await seededUncertainPatchScenario('fr3001-ctrl-before-task-');
  try {
    beforeTaskFault.arm('before-task');
    await assert.rejects(beforeTaskFault.tools.recoverPatchOutcome(beforeTaskFault.attempt.attemptId), { message: /^INJECTED_BEFORE_TASK$/ });
    const mid = await readEffects(beforeTaskFault);
    assert.equal(mid.task?.stateVersion, beforeTaskFault.beforeTask.stateVersion);
    assert.equal(mid.task?.repositoryRevisionDigest, canonicalRev);
    assert.equal(mid.recon, null);
    assert.deepEqual(beforeTaskFault.mirrors, []);
    assert.equal(beforeTaskFault.manager.hasActiveWriterLease(beforeTaskFault.ctx.workspaceId), true);

    // Refusal control before task commit: wrong expected task version refuses with zero writes.
    beforeTaskFault.resetWriteCount();
    const wrongVer = resign(beforeTaskFault.receipt(), { expectedCurrentTaskStateVersion: beforeTaskFault.beforeTask.stateVersion + 1 });
    assert.equal((await beforeTaskFault.port.reconcileUncertain(wrongVer, true)).outcome, 'conflict');
    assert.equal(beforeTaskFault.writeCount(), 0);
    assert.deepEqual(await readEffects(beforeTaskFault), mid);

    // Exact retry completes cleanly.
    const settled = await beforeTaskFault.tools.recoverPatchOutcome(beforeTaskFault.attempt.attemptId);
    assert.deepEqual(settled, {
      outcome: 'settled',
      receiptId: beforeTaskFault.receipt().reconciliationId,
      observedRevisionDigest: settledRev,
    });
    assert.deepEqual(beforeTaskFault.mirrors, [settledRev]);
    assert.equal(beforeTaskFault.manager.hasActiveWriterLease(beforeTaskFault.ctx.workspaceId), false);
  } finally {
    rmSync(beforeTaskFault.dir, { recursive: true, force: true });
  }

  // Preserved after-recon case (writeControl failure).
  const afterReconFault = await seededUncertainPatchScenario('fr3001-ctrl-after-recon-');
  try {
    afterReconFault.arm('before-control');
    await assert.rejects(afterReconFault.tools.recoverPatchOutcome(afterReconFault.attempt.attemptId), { message: /^INJECTED_BEFORE_CONTROL$/ });
    const mid = await readEffects(afterReconFault);
    assert.ok(mid.recon);
    assert.equal(mid.control.activeClaimId, afterReconFault.claim.claimId);
    assert.equal(afterReconFault.manager.hasActiveWriterLease(afterReconFault.ctx.workspaceId), true);

    const settled = await afterReconFault.tools.recoverPatchOutcome(afterReconFault.attempt.attemptId);
    assert.equal(settled.outcome, 'settled');
    assert.deepEqual(afterReconFault.mirrors, [settledRev]);
    assert.equal(afterReconFault.manager.hasActiveWriterLease(afterReconFault.ctx.workspaceId), false);
    assert.equal((await readEffects(afterReconFault)).control.activeClaimId, null);
  } finally {
    rmSync(afterReconFault.dir, { recursive: true, force: true });
  }
});

test('F-R3-001 digest guard: digest-only mutation preserves control version, triggers RECONCILIATION_DIGEST_MISMATCH alone, and fails closed pre-binding with zero writes', async () => {
  const f = await seededUncertainPatchScenario('fr3001-digest-probe-');
  try {
    // Inject fault on pending-binding persistence so claim remains unbound before reaching contract validator.
    f.arm('before-binding');
    await assert.rejects(f.tools.recoverPatchOutcome(f.attempt.attemptId), { message: /^INJECTED_BEFORE_BINDING$/ });
    const base = f.receipt();
    const mid = await readEffects(f);
    assert.equal(mid.claim?.pendingSettlement, undefined, 'failed binding write must leave pendingSettlement absent');

    const badDigestOnlyDigest = computeCanonicalSha256({ tamperedDigestOnlyFor: base.reconciliationDigest });
    assert.notEqual(badDigestOnlyDigest, base.reconciliationDigest);
    assert.match(badDigestOnlyDigest, /^sha256:[0-9a-f]{64}$/);
    const badDigestOnly: AttemptReconciliationReceiptV02 = { ...base, reconciliationDigest: badDigestOnlyDigest };
    assert.equal(badDigestOnly.expectedCurrentControlVersion, base.expectedCurrentControlVersion);

    const vCtx = {
      ...createTestReconciliationValidationContextV02(base, f.outcome, f.claim, f.attempt, f.ctx),
      currentTaskStateVersion: f.beforeTask.stateVersion,
      currentControlVersion: f.beforeControl.controlVersion,
    };
    const contractCheck = validateAttemptReconciliationReceiptV02(badDigestOnly, vCtx);
    assert.equal(contractCheck.ok, false);
    assert.deepEqual(
      contractCheck.errors.map(err => err.code),
      ['RECONCILIATION_DIGEST_MISMATCH'],
      'digest-only mutation must isolate RECONCILIATION_DIGEST_MISMATCH without CURRENT_SNAPSHOT_MISMATCH',
    );

    f.resetWriteCount();
    const portRefused = await f.port.reconcileUncertain(badDigestOnly, true);
    assert.deepEqual(portRefused, { outcome: 'conflict', receiptId: base.reconciliationId });
    assert.equal(f.writeCount(), 0, 'digest guard rejection must perform zero writes');
    assert.deepEqual(await readEffects(f), mid);

    // Valid original receipt still settles once.
    const settled = await f.tools.recoverPatchOutcome(f.attempt.attemptId);
    assert.deepEqual(settled, { outcome: 'settled', receiptId: base.reconciliationId, observedRevisionDigest: settledRev });
    assert.deepEqual(f.mirrors, [settledRev]);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});
