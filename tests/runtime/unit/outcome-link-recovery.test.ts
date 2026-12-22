/**
 * Regression suite for P-002 (OUTCOME-LINK, RECOVERY-COMPAT):
 * fresh-receiver discovery/recovery and exact recordOutcome replay when outcome link writes fail.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import { computeAttemptOutcomeDigest, computeCanonicalSha256, type RepositoryAdmissionContextV02, type TaskState } from '../../../src/contracts/foundation/uc03.ts';
import { buildPossibleLaunchEvidenceRef } from '../../../src/contracts/foundation/uc03/v02/provider-launch-evidence.ts';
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
import { CorruptRecordError, StatePortStore } from '../../../src/persistence/adapters/state-port-test-support.ts';
import type { ControlRecordV02, FenceProofV02, RecoveryEvidenceV02, StoredClaimV02 } from '../../../src/persistence/adapters/state-port-test-support.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import {
  createTestAdmissionTaskStateV02,
  createTestDiagnosticPatchAdmissionContextV02,
  createTestExecutorIdentityV02,
  createTestObservedReconciliationReceiptV02,
  createTestProviderAdmissionContextV02,
  createTestProviderOutcomeReceiptV02,
  createTestProviderRequest,
  createTestReconciliationValidationContextV02,
  createTestRepositoryAdmissionContextV02,
  createTestRepositoryCommandAdmissionContextV02,
  createTestRepositoryOutcomeReceiptV02,
  createTestUncertainReconciliationReceiptV02,
} from '../support/uc03/state-fixtures.ts';

const REV_R0 = 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const defaultLimits: RepositoryReadLimits = { maxExcerptBytes: 4096, maxResultCount: 50 };

class MinimalGuard implements ExecutionGuardReadCapability {
  readonly provenance = 'mock' as const;
  readonly capabilityId = 'cap-outcome-link';
  readonly taskId: string;
  readonly workspaceId: string;
  constructor(taskId: string, workspaceId: string) {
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
    return REV_R0;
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

class StubDockerController implements DockerLifecycleController {
  readonly provenance = 'mock' as const;
  private readonly volumes = new Set<string>();
  async createVolume(id: string): Promise<void> {
    this.volumes.add(id);
  }
  async hasVolume(id: string): Promise<boolean> {
    return this.volumes.has(id);
  }
  async removeVolume(id: string): Promise<void> {
    this.volumes.delete(id);
  }
  async getCanonicalSnapshot(): Promise<CanonicalRepositorySnapshot> {
    return {
      canonicalRevisionDigest: REV_R0,
      entries: [{ path: 'src/app.py', kind: 'regular', content: 'x = 1\n', digest: `sha256:${createHash('sha256').update('x = 1\n', 'utf8').digest('hex')}` }],
    };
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
  imageDigest: REV_R0,
  user: '1000:1000',
  readOnlyRootFilesystem: true,
  network: 'none',
  limits: { timeoutMs: 30_000, maxMemoryBytes: 2_147_483_648, maxCpuCores: 2, maxPids: 256 },
  mounts: [],
};

type LinkFaultStage = 'none' | 'attempt' | 'claim' | 'control';

class LinkFaultStore extends StatePortStore {
  armed: LinkFaultStage = 'none';
  writes = 0;
  outcomeSeen = false;
  lockedCalls = 0;
  attemptReads = 0;
  controlReads = 0;

  override async locked<T>(taskId: string, operation: () => Promise<T>): Promise<T> {
    this.lockedCalls += 1;
    return await super.locked(taskId, operation);
  }

  override async readAttempt(taskId: string, attemptId: string) {
    this.attemptReads += 1;
    return await super.readAttempt(taskId, attemptId);
  }

  override async readControl(taskId: string, fallback: ControlRecordV02) {
    this.controlReads += 1;
    return await super.readControl(taskId, fallback);
  }

  override async writeJson(path: string, value: unknown): Promise<void> {
    const name = basename(path);
    if (name.startsWith('outcome-')) {
      this.outcomeSeen = true;
    } else if (this.armed === 'attempt' && this.outcomeSeen && name.startsWith('attempt-')) {
      this.armed = 'none';
      throw new Error('INJECTED_LINK_ATTEMPT_FAULT');
    }
    this.writes += 1;
    await super.writeJson(path, value);
  }

  override async writeClaim(taskId: string, claim: StoredClaimV02): Promise<void> {
    if (this.armed === 'claim' && this.outcomeSeen && (claim.status === 'settled' || claim.status === 'uncertain' || claim.status === 'observed-unsettled')) {
      this.armed = 'none';
      throw new Error('INJECTED_LINK_CLAIM_FAULT');
    }
    this.writes += 1;
    await super.writeClaim(taskId, claim);
  }

  override async writeControl(taskId: string, control: ControlRecordV02): Promise<void> {
    if (this.armed === 'control' && this.outcomeSeen) {
      this.armed = 'none';
      throw new Error('INJECTED_LINK_CONTROL_FAULT');
    }
    this.writes += 1;
    await super.writeControl(taskId, control);
  }
}

async function setupWorkspaceAndCommandContext(taskId: string, workspaceId: string) {
  const base = createTestRepositoryCommandAdmissionContextV02({ taskId, workspaceId });
  const baseTask = createTestAdmissionTaskStateV02(base);
  const task: TaskState = {
    ...baseTask,
    budgetLedgers: [...(baseTask.budgetLedgers ?? []), { scope: 'task', kind: 'timeoutMs', limit: 60_000, consumed: 0, reservations: [], unit: 'count', configurationId: 'config-v1', version: 1 }],
  };
  const manager = new DockerWorkspaceManager({ controller: new StubDockerController() });
  await manager.createWorkspace({ taskId, workspaceId, initialRevisionDigest: REV_R0, profile: testProfile });
  const { view } = await manager.admitMeasuredCommandView({ workspaceId, expectedRevisionDigest: base.canonicalRevision });
  const issued = await manager.admitMeasuredCommandView({
    workspaceId,
    expectedRevisionDigest: base.canonicalRevision,
    trustedIsolationProfileRef: base.executionProfileId,
    ownerView: {
      canonicalRevision: view.canonicalRevisionDigest,
      exclusionsPolicyVersion: view.exclusionsPolicyVersion,
      scratchIdentity: view.scratchIdentity,
      admittedFiles: view.admittedFiles,
      mountedReadOnly: true,
      isolationProfileRef: base.executionProfileId,
    },
  });
  assert.ok(issued.measured);
  return {
    ctx: { ...base, commandView: admissionCommandView(issued.view, issued.measured) } as RepositoryAdmissionContextV02,
    task,
    manager,
    profile: {
      isolationProfileRef: base.executionProfileId,
      exclusionsPolicyVersion: view.exclusionsPolicyVersion,
      scratchIdentity: view.scratchIdentity,
      commandBounds: { timeoutMs: 30_000, maxOutputBytes: 1_048_576, maxCpuSeconds: 120, maxMemoryBytes: 536_870_912, maxProcessCount: 64 },
      patchBounds: { maxPatchBytes: 4096, maxChangedPaths: 5 },
    },
  };
}

function attachFaultStore(port: DurableStatePortV02, store: LinkFaultStore) {
  (port as unknown as { statePort: StatePortStore }).statePort = store;
}

function makeFreshPort(
  store: DurableStore,
  ctx: { taskId: string; expectedControlVersion: number; expectedEpoch: number; policyAuthorityRef: ControlRecordV02['activeAuthorityRef'] },
  executionProfile?: unknown,
) {
  return new DurableStatePortV02({
    store,
    initialControl: {
      controlVersion: ctx.expectedControlVersion,
      epoch: ctx.expectedEpoch,
      activeAuthorityRef: ctx.policyAuthorityRef,
    },
    ...(executionProfile ? { executionProfile: executionProfile as never } : {}),
  });
}

function makeFence(
  claim: { claimId: string; claimDigest: string; taskId: string },
  executor: ReturnType<typeof createTestExecutorIdentityV02>,
  holdRef: string,
  controlVersion: number,
  epoch: number,
): FenceProofV02 {
  const generation = executor.fencingGeneration + 1;
  return {
    claimId: claim.claimId,
    claimDigest: claim.claimDigest,
    taskId: claim.taskId,
    recipientIdentity: structuredClone(executor),
    fencedExecutorIdentity: { ...structuredClone(executor), fencingGeneration: generation },
    fencingGeneration: generation,
    proofRef: { reference: `fence-${claim.claimId}`, digest: computeCanonicalSha256({ claimId: claim.claimId, recipient: executor, generation, holdRef }) },
    adapterEvidenceRefs: [{ reference: `adapter-fence-${claim.claimId}`, digest: computeCanonicalSha256({ recipient: executor, generation, holdRef }) }],
    holdRef,
    controlVersion,
    epoch,
  };
}

test('OUTCOME-LINK: healthy attempting and dispatched attempts with no outcome return null in 1 stability check without locking', async t => {
  for (const confirmDispatch of [false, true]) {
    const dir = mkdtempSync(join(tmpdir(), `uc03-healthy-no-spin-${confirmDispatch}-`));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const store = new DurableStore(dir);
    await store.init();
    const ctx = createTestRepositoryAdmissionContextV02();
    const port = makeFreshPort(store, ctx);
    await port.transition(createTestAdmissionTaskStateV02(ctx), 0);
    const claim = await port.claim(ctx);
    const executor = createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest });
    const attempt = await port.beginAttempt(claim.claimId, executor);
    if (confirmDispatch) {
      assert.equal(
        (
          await port.confirmDispatch({
            claimId: claim.claimId,
            attemptId: attempt.attemptId,
            payloadDigest: executor.payloadDigest,
            expectedControlVersion: attempt.postBeginControlVersion,
            expectedEpoch: attempt.epoch,
          })
        ).outcome,
        'dispatched',
      );
    }

    const freshPort = makeFreshPort(store, ctx);
    const spyStore = new LinkFaultStore(store, ctx.taskId);
    attachFaultStore(freshPort, spyStore);

    const open = await freshPort.readOpenOutcome(attempt.attemptId);
    assert.equal(open, null);
    assert.equal(spyStore.lockedCalls, 0, 'readOpenOutcome must remain lock-free');
    assert.equal(spyStore.attemptReads <= 2, true, `healthy chain must not spin on 16 passes (got ${spyStore.attemptReads} reads)`);
  }
});

test('P-002 OUTCOME-LINK: observed patch outcome failing at attempt/claim/control is discoverable & recoverable by fresh receiver and by recordOutcome replay', async t => {
  for (const mode of ['fresh-receiver', 'replay'] as const) {
    for (const diagnostic of [false, true]) {
      for (const stage of ['attempt', 'claim', 'control'] as const) {
        const dir = mkdtempSync(join(tmpdir(), `uc03-p002-obs-patch-${mode}-${diagnostic ? 'diag' : 'rep'}-${stage}-`));
        t.after(() => rmSync(dir, { recursive: true, force: true }));
        const store = new DurableStore(dir);
        await store.init();
        const ctx = diagnostic ? createTestDiagnosticPatchAdmissionContextV02() : createTestRepositoryAdmissionContextV02();
        const faultStore = new LinkFaultStore(store, ctx.taskId);
        const port = makeFreshPort(store, ctx);
        attachFaultStore(port, faultStore);

        await port.transition(createTestAdmissionTaskStateV02(ctx), 0);
        const claim = await port.claim(ctx);
        const executor = createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest });
        const attempt = await port.beginAttempt(claim.claimId, executor);
        const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctx);

        faultStore.armed = stage;
        await assert.rejects(port.recordOutcome(outcome), new RegExp(`INJECTED_LINK_${stage.toUpperCase()}_FAULT`));
        const taskAfterWrite = await port.loadTask(ctx.taskId);
        assert.ok(taskAfterWrite);

        const freshPort = makeFreshPort(store, ctx);
        const open = await freshPort.readOpenOutcome(attempt.attemptId);
        assert.ok(open, `${stage}: fresh receiver must discover persisted observed outcome`);
        assert.equal(open.status, 'observed-unsettled');
        assert.equal(open.outcome.receiptId, outcome.receiptId);

        if (mode === 'replay') {
          const replay = await freshPort.recordOutcome(outcome);
          assert.deepEqual(replay, { outcome: 'settled', receiptId: outcome.receiptId });
          const finalTask = await freshPort.loadTask(ctx.taskId);
          assert.deepEqual(finalTask, taskAfterWrite, 'replay must not double-bump task');
          assert.equal(freshPort.readControlHead(ctx.taskId)?.activeClaimId, null);
          assert.equal(await freshPort.readOpenOutcome(attempt.attemptId), null);
          assert.deepEqual(await freshPort.recordOutcome(outcome), { outcome: 'already-recorded', receiptId: outcome.receiptId });
        } else {
          const manager = new DockerWorkspaceManager({ controller: new StubDockerController() });
          await manager.createWorkspace({ taskId: ctx.taskId, workspaceId: ctx.workspaceId, initialRevisionDigest: REV_R0, profile: testProfile });
          const mirrored: string[] = [];
          const freshTools = new ControlledRepositoryTools({
            guardCapability: new MinimalGuard(ctx.taskId, ctx.workspaceId),
            fsPort: new MinimalFsPort(),
            limits: defaultLimits,
            statePort: freshPort,
            workspaceManager: manager,
            onSettledPatch: async rev => {
              mirrored.push(rev);
            },
            patchReceiver: async () => {
              throw new Error('patchReceiver must not re-run during recovery');
            },
            patchRecoveryHandoff: {
              async prepare(input) {
                const receipt = createTestObservedReconciliationReceiptV02(input.outcome, input.claim, input.attempt, input.admission);
                return { receipt, validationContext: createTestReconciliationValidationContextV02(receipt, input.outcome, input.claim, input.attempt, input.admission) };
              },
            },
          });

          const recovered = await freshTools.recoverPatchOutcome(attempt.attemptId);
          assert.equal(recovered.outcome, 'settled');
          assert.deepEqual(mirrored, [outcome.observedResultRevisionDigest]);
          assert.equal(freshPort.readControlHead(ctx.taskId)?.activeClaimId, null);
          assert.deepEqual(await freshPort.loadTask(ctx.taskId), taskAfterWrite, 'recovery must not double-bump task');
          assert.equal(await freshPort.readOpenOutcome(attempt.attemptId), null);
          const storedAttempt = await new StatePortStore(store).readAttempt(ctx.taskId, attempt.attemptId);
          assert.equal(storedAttempt?.status, 'settled');
          assert.equal(storedAttempt?.outcomeReceiptId, outcome.receiptId);
        }
      }
    }
  }
});

test('P-002 OUTCOME-LINK: observed run_command and provider-request failing after outcome write recover without double charges', async t => {
  // 1. run_command via fresh ControlledRepositoryTools.recoverCommandOutcome AND recordOutcome replay
  for (const mode of ['fresh-receiver', 'replay'] as const) {
    for (const stage of ['attempt', 'claim', 'control'] as const) {
      const dir = mkdtempSync(join(tmpdir(), `uc03-p002-obs-cmd-${mode}-${stage}-`));
      t.after(() => rmSync(dir, { recursive: true, force: true }));
      const store = new DurableStore(dir);
      await store.init();
      const { ctx, task, manager, profile } = await setupWorkspaceAndCommandContext(`task-cmd-${mode}-${stage}`, `ws-cmd-${mode}-${stage}`);
      const faultStore = new LinkFaultStore(store, ctx.taskId);
      const port = makeFreshPort(store, ctx, profile);
      attachFaultStore(port, faultStore);

      await port.transition(task, 0);
      const claim = await port.claim(ctx);
      assert.notEqual(claim.claimId, '');
      const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest }));
      assert.notEqual(attempt.attemptId, '');
      const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctx);

      faultStore.armed = stage;
      await assert.rejects(port.recordOutcome(outcome), new RegExp(`INJECTED_LINK_${stage.toUpperCase()}_FAULT`));
      const settledLedgersTask = await port.loadTask(ctx.taskId);
      assert.ok(settledLedgersTask);

      const freshPort = makeFreshPort(store, ctx, profile);
      const open = await freshPort.readOpenOutcome(attempt.attemptId);
      assert.equal(open?.status, 'observed-unsettled');

      if (mode === 'replay') {
        assert.deepEqual(await freshPort.recordOutcome(outcome), { outcome: 'settled', receiptId: outcome.receiptId });
        assert.deepEqual(await freshPort.loadTask(ctx.taskId), settledLedgersTask);
        assert.equal(freshPort.readControlHead(ctx.taskId)?.activeClaimId, null);
        assert.deepEqual(await freshPort.recordOutcome(outcome), { outcome: 'already-recorded', receiptId: outcome.receiptId });
      } else {
        const freshTools = new ControlledRepositoryTools({
          guardCapability: new MinimalGuard(ctx.taskId, ctx.workspaceId),
          fsPort: new MinimalFsPort(),
          limits: defaultLimits,
          statePort: freshPort,
          workspaceManager: manager,
          patchRecoveryHandoff: {
            async prepare(input) {
              const receipt = createTestObservedReconciliationReceiptV02(input.outcome, input.claim, input.attempt, input.admission);
              return { receipt, validationContext: createTestReconciliationValidationContextV02(receipt, input.outcome, input.claim, input.attempt, input.admission) };
            },
          },
        });
        assert.equal((await freshTools.recoverCommandOutcome(attempt.attemptId)).outcome, 'settled');
        assert.deepEqual(await freshPort.loadTask(ctx.taskId), settledLedgersTask, 'no double ledger charge on recovery');
        assert.equal(freshPort.readControlHead(ctx.taskId)?.activeClaimId, null);
        assert.equal(await freshPort.readOpenOutcome(attempt.attemptId), null);
      }
    }
  }

  // 2. provider-request observed outcome failing at attempt/claim/control
  for (const stage of ['attempt', 'claim', 'control'] as const) {
    const dir = mkdtempSync(join(tmpdir(), `uc03-p002-obs-prov-${stage}-`));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const store = new DurableStore(dir);
    await store.init();
    const req = createTestProviderRequest({ maxInputTokens: 500, maxOutputTokens: 200, maxBillableTokens: 700, maxCostUsd: 2 });
    const ctx = createTestProviderAdmissionContextV02({ providerRequest: req });
    const provAuthority = {
      policyId: ctx.providerIdentity.pricingPolicyId,
      policyVersion: ctx.providerIdentity.pricingPolicyVersion,
      configId: ctx.providerIdentity.configId,
      configVersion: ctx.providerIdentity.configVersion,
      issuerKeyRef: ctx.providerIdentity.issuerKeyRef,
      decisionAuthorityGeneration: ctx.providerIdentity.decisionAuthorityGeneration,
    };
    const provPortCtx = { taskId: ctx.taskId, expectedControlVersion: ctx.expectedControlVersion, expectedEpoch: ctx.expectedEpoch, policyAuthorityRef: provAuthority };
    const faultStore = new LinkFaultStore(store, ctx.taskId);
    const port = makeFreshPort(store, provPortCtx);
    attachFaultStore(port, faultStore);

    await port.transition(createTestAdmissionTaskStateV02(ctx), 0);
    const claim = await port.claim(ctx);
    assert.notEqual(claim.claimId, '');
    const executor = createTestExecutorIdentityV02({
      payloadDigest: ctx.requestContentDigest,
    });
    const attempt = await port.beginAttempt(claim.claimId, executor);
    assert.notEqual(attempt.attemptId, '');
    const outcome = createTestProviderOutcomeReceiptV02(claim, attempt, ctx, { outcome: 'observed' });

    faultStore.armed = stage;
    await assert.rejects(port.recordOutcome(outcome), new RegExp(`INJECTED_LINK_${stage.toUpperCase()}_FAULT`));
    const settledLedgersTask = await port.loadTask(ctx.taskId);
    assert.ok(settledLedgersTask);
    assert.equal(settledLedgersTask.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'tokens')?.consumed, 120);

    const freshPort = makeFreshPort(store, provPortCtx);
    const open = await freshPort.readOpenOutcome(attempt.attemptId);
    assert.equal(open?.status, 'observed-unsettled');
    assert.deepEqual(await freshPort.recordOutcome(outcome), { outcome: 'settled', receiptId: outcome.receiptId });
    assert.deepEqual(await freshPort.loadTask(ctx.taskId), settledLedgersTask, 'replay must not double-charge tokens or cost');
    assert.equal(freshPort.readControlHead(ctx.taskId)?.activeClaimId, null);
    assert.deepEqual(await freshPort.recordOutcome(outcome), { outcome: 'already-recorded', receiptId: outcome.receiptId });
  }
});

test('P-002 OUTCOME-LINK: uncertain outcomes failing after outcome write discover/recover cleanly and preserve possible-launch/dispatchConfirmed guards', async t => {
  // 1. Fresh-receiver uncertain command recovery after attempt/claim write fault + recordOutcome replay
  for (const mode of ['fresh-receiver', 'replay'] as const) {
    for (const stage of ['attempt', 'claim'] as const) {
      const dir = mkdtempSync(join(tmpdir(), `uc03-p002-unc-cmd-${mode}-${stage}-`));
      t.after(() => rmSync(dir, { recursive: true, force: true }));
      const store = new DurableStore(dir);
      await store.init();
      const { ctx, task, manager, profile } = await setupWorkspaceAndCommandContext(`task-unc-${mode}-${stage}`, `ws-unc-${mode}-${stage}`);
      const faultStore = new LinkFaultStore(store, ctx.taskId);
      const port = makeFreshPort(store, ctx, profile);
      attachFaultStore(port, faultStore);

      await port.transition(task, 0);
      const claim = await port.claim(ctx);
      assert.notEqual(claim.claimId, '');
      const executor = createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest });
      const attempt = await port.beginAttempt(claim.claimId, executor);
      assert.notEqual(attempt.attemptId, '');
      assert.equal(
        (
          await port.confirmDispatch({
            claimId: claim.claimId,
            attemptId: attempt.attemptId,
            payloadDigest: executor.payloadDigest,
            expectedControlVersion: attempt.postBeginControlVersion,
            expectedEpoch: attempt.epoch,
          })
        ).outcome,
        'dispatched',
      );
      const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctx, { outcome: 'uncertain' });

      faultStore.armed = stage;
      await assert.rejects(port.recordOutcome(outcome), new RegExp(`INJECTED_LINK_${stage.toUpperCase()}_FAULT`));

      const freshPort = makeFreshPort(store, ctx, profile);
      const open = await freshPort.readOpenOutcome(attempt.attemptId);
      assert.ok(open, `${stage}: fresh receiver must discover persisted uncertain outcome even while claim/attempt status is dispatched/attempting`);
      assert.equal(open.status, 'uncertain');
      assert.equal(open.outcome.receiptId, outcome.receiptId);

      if (mode === 'replay') {
        assert.deepEqual(await freshPort.recordOutcome(outcome), { outcome: 'uncertain', receiptId: outcome.receiptId });
        const raw = new StatePortStore(store);
        const storedAttempt = await raw.readAttempt(ctx.taskId, attempt.attemptId);
        const storedClaim = await raw.readClaim(ctx.taskId, claim.claimId);
        assert.equal(storedAttempt?.status, 'uncertain');
        assert.equal(storedAttempt?.outcomeReceiptId, outcome.receiptId);
        assert.equal(storedAttempt?.dispatchConfirmed, true);
        assert.equal(storedClaim?.status, 'uncertain');
        assert.equal(storedClaim?.dispatchConfirmed, true);
        assert.deepEqual(await freshPort.recordOutcome(outcome), { outcome: 'already-recorded', receiptId: outcome.receiptId });
      } else {
        assert.equal(await freshPort.setTaskControl(ctx.taskId, 'paused', `hold-unc-${stage}`), true);
        const ctrlAfterPause = freshPort.readControlHead(ctx.taskId);
        assert.ok(ctrlAfterPause);
        const raw = new StatePortStore(store);
        const fence = makeFence(claim, executor, `hold-unc-${stage}`, ctrlAfterPause.controlVersion + 1, ctrlAfterPause.epoch);
        await raw.writeJson(raw.statePath(ctx.taskId, `fence-${claim.claimId}.json`), fence);
        await raw.writeControl(ctx.taskId, { ...ctrlAfterPause, controlVersion: fence.controlVersion });

        // Launch was confirmed (dispatchConfirmed/dispatched): proven-not-dispatched MUST be refused!
        const forbiddenProvenNotDispatched = createTestUncertainReconciliationReceiptV02(outcome, claim, attempt, ctx, {
          disposition: 'proven-not-dispatched',
          fencedRecipientIdentity: fence.recipientIdentity,
          fencingGeneration: fence.fencingGeneration,
          fencingProof: fence.proofRef,
          adapterEvidenceRefs: fence.adapterEvidenceRefs,
          evidenceRefs: [...fence.adapterEvidenceRefs, fence.proofRef],
          expectedCurrentTaskStateVersion: task.stateVersion,
          expectedCurrentControlVersion: fence.controlVersion,
        });
        assert.equal((await freshPort.reconcileUncertain(forbiddenProvenNotDispatched)).outcome, 'conflict');

        // observed-and-accounted recovers cleanly via ControlledRepositoryTools.recoverCommandOutcome
        const evidence: RecoveryEvidenceV02 = {
          predecessorReceiptId: outcome.receiptId,
          effectEvidenceRef: { reference: 'eff-cmd-1', digest: computeCanonicalSha256('eff-cmd-1') },
          accountingEvidenceRefs: [{ reference: 'acct-cmd-1', digest: computeCanonicalSha256('acct-cmd-1') }],
        };
        await raw.writeJson(raw.statePath(ctx.taskId, `recovery-${outcome.receiptId}.json`), evidence);

        const freshTools = new ControlledRepositoryTools({
          guardCapability: new MinimalGuard(ctx.taskId, ctx.workspaceId),
          fsPort: new MinimalFsPort(),
          limits: defaultLimits,
          statePort: freshPort,
          workspaceManager: manager,
          patchRecoveryHandoff: {
            async prepare(input) {
              const currentTask = await freshPort.loadTask(ctx.taskId);
              const receipt = createTestUncertainReconciliationReceiptV02(input.outcome, input.claim, input.attempt, input.admission, {
                disposition: 'observed-and-accounted',
                effectEvidenceRef: evidence.effectEvidenceRef,
                accountingEvidenceRefs: evidence.accountingEvidenceRefs,
                evidenceRefs: [evidence.effectEvidenceRef, ...evidence.accountingEvidenceRefs],
                expectedCurrentTaskStateVersion: currentTask?.stateVersion ?? input.attempt.postBeginTaskStateVersion,
                expectedCurrentControlVersion: freshPort.readControlHead(ctx.taskId)?.controlVersion ?? fence.controlVersion,
              });
              return { receipt, validationContext: createTestReconciliationValidationContextV02(receipt, input.outcome, input.claim, input.attempt, input.admission) };
            },
          },
        });
        assert.equal((await freshTools.recoverCommandOutcome(attempt.attemptId)).outcome, 'settled');
        assert.equal(freshPort.readControlHead(ctx.taskId)?.activeClaimId, null);
        assert.equal(await freshPort.readOpenOutcome(attempt.attemptId), null);
        const settledClaim = await raw.readClaim(ctx.taskId, claim.claimId);
        const settledAttempt = await raw.readAttempt(ctx.taskId, attempt.attemptId);
        assert.equal(settledClaim?.dispatchConfirmed, true);
        assert.equal(settledAttempt?.status, 'settled');
        assert.equal(settledAttempt?.outcomeReceiptId, outcome.receiptId);
      }
    }
  }

  // 2. Provider uncertain outcome with possible-launch evidence after attempt/claim link write fault preserves possibleLaunch guard
  {
    const dir = mkdtempSync(join(tmpdir(), 'uc03-p002-unc-prov-launch-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const store = new DurableStore(dir);
    await store.init();
    const req = createTestProviderRequest({ maxInputTokens: 400, maxOutputTokens: 200, maxBillableTokens: 600, maxCostUsd: 2 });
    const ctx = createTestProviderAdmissionContextV02({ providerRequest: req });
    const provAuthority = {
      policyId: ctx.providerIdentity.pricingPolicyId,
      policyVersion: ctx.providerIdentity.pricingPolicyVersion,
      configId: ctx.providerIdentity.configId,
      configVersion: ctx.providerIdentity.configVersion,
      issuerKeyRef: ctx.providerIdentity.issuerKeyRef,
      decisionAuthorityGeneration: ctx.providerIdentity.decisionAuthorityGeneration,
    };
    const provPortCtx = { taskId: ctx.taskId, expectedControlVersion: ctx.expectedControlVersion, expectedEpoch: ctx.expectedEpoch, policyAuthorityRef: provAuthority };
    const faultStore = new LinkFaultStore(store, ctx.taskId);
    const port = makeFreshPort(store, provPortCtx);
    attachFaultStore(port, faultStore);

    await port.transition(createTestAdmissionTaskStateV02(ctx), 0);
    const claim = await port.claim(ctx);
    assert.notEqual(claim.claimId, '');
    const executor = createTestExecutorIdentityV02({
      payloadDigest: ctx.requestContentDigest,
    });
    const attempt = await port.beginAttempt(claim.claimId, executor);
    assert.notEqual(attempt.attemptId, '');
    const rawOutcome = createTestProviderOutcomeReceiptV02(claim, attempt, ctx, { outcome: 'uncertain' });
    const launchRef = buildPossibleLaunchEvidenceRef(ctx, claim, attempt);
    const launchUnsigned = {
      ...rawOutcome,
      evidenceRefs: [...rawOutcome.evidenceRefs, launchRef],
    };
    const outcome = { ...launchUnsigned, receiptDigest: computeAttemptOutcomeDigest(launchUnsigned) };

    faultStore.armed = 'attempt';
    await assert.rejects(port.recordOutcome(outcome), /INJECTED_LINK_ATTEMPT_FAULT/);

    const freshPort = makeFreshPort(store, provPortCtx);
    const open = await freshPort.readOpenOutcome(attempt.attemptId);
    assert.equal(open?.status, 'uncertain');
    assert.deepEqual(await freshPort.recordOutcome(outcome), { outcome: 'uncertain', receiptId: outcome.receiptId });
    const raw = new StatePortStore(store);
    const storedClaim = await raw.readClaim(ctx.taskId, claim.claimId);
    const storedAttempt = await raw.readAttempt(ctx.taskId, attempt.attemptId);
    assert.equal(storedClaim?.possibleLaunch, true);
    assert.equal(storedAttempt?.possibleLaunch, true);
  }
});

test('P-002 OUTCOME-LINK: ambiguous or malformed orphan outcomes fail closed without fabricating open lookup or settling', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'uc03-p002-ambiguous-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new DurableStore(dir);
  await store.init();
  const ctx = createTestRepositoryAdmissionContextV02();
  const port = makeFreshPort(store, ctx);
  await port.transition(createTestAdmissionTaskStateV02(ctx), 0);
  const claim = await port.claim(ctx);
  const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest }));
  const out1 = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctx, { outcome: 'uncertain' });
  const raw = new StatePortStore(store);

  // Seed two distinct outcome files claiming the same (claimId, attemptId) while attempt lacks outcomeReceiptId.
  const out2Unsigned = { ...out1, receiptId: 'repo-out-conflicting-dup' };
  const out2 = { ...out2Unsigned, receiptDigest: computeAttemptOutcomeDigest(out2Unsigned) };
  await raw.writeJson(raw.statePath(ctx.taskId, `outcome-${out1.receiptId}.json`), out1);
  await raw.writeJson(raw.statePath(ctx.taskId, `outcome-${out2.receiptId}.json`), out2);

  await assert.rejects(() => port.readOpenOutcome(attempt.attemptId), CorruptRecordError);
  assert.equal((await port.recordOutcome(out1)).receiptId, '');

  // Single tampered outcome claiming this attempt fails closed as CorruptRecordError.
  rmSync(raw.statePath(ctx.taskId, `outcome-${out2.receiptId}.json`));
  writeFileSync(raw.statePath(ctx.taskId, `outcome-${out1.receiptId}.json`), JSON.stringify({ ...out1, outcome: 'observed' }));
  await assert.rejects(() => port.readOpenOutcome(attempt.attemptId), CorruptRecordError);
});

test('PR348-REVIEW-4780578919: unreadable or torn outcome written for active attempt rejects open lookup and duplicate recordOutcome', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'uc03-unreadable-linked-outcome-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new DurableStore(dir);
  await store.init();
  const ctx = createTestRepositoryAdmissionContextV02();
  const port = makeFreshPort(store, ctx);
  const faultStore = new LinkFaultStore(store);
  attachFaultStore(port, faultStore);
  await port.transition(createTestAdmissionTaskStateV02(ctx), 0);
  const claim = await port.claim(ctx);
  const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest }));
  const out1 = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctx, { outcome: 'uncertain' });

  faultStore.armed = 'attempt';
  await assert.rejects(port.recordOutcome(out1), /INJECTED_LINK_ATTEMPT_FAULT/);

  const outcomePath = faultStore.statePath(ctx.taskId, `outcome-${out1.receiptId}.json`);
  const altUnsigned = { ...out1, receiptId: 'repo-out-alt-retry' };
  const altOut = { ...altUnsigned, receiptDigest: computeAttemptOutcomeDigest(altUnsigned) };

  for (const badBody of ['{ not json', 'null', JSON.stringify({ receiptId: out1.receiptId })]) {
    writeFileSync(outcomePath, badBody, 'utf8');
    await assert.rejects(() => port.readOpenOutcome(attempt.attemptId), CorruptRecordError);
    assert.equal((await port.recordOutcome(altOut)).receiptId, '', `different receiptId must be refused for body ${badBody}`);
  }
});

test('PR348-REVIEW-4780578927 & 4780578950: reconciliation resumes after settled attempt link and confirmed command preserves dispatchConfirmed without possibleLaunch', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'uc03-recon-attempt-settled-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new DurableStore(dir);
  await store.init();
  const { ctx, task, profile } = await setupWorkspaceAndCommandContext('task-recon-att-settled', 'ws-recon-att-settled');
  const port = makeFreshPort(store, ctx, profile);
  const faultStore = new (class extends LinkFaultStore {
    failSettledClaim = false;
    override async writeClaim(taskId: string, storedClaim: StoredClaimV02): Promise<void> {
      if (this.failSettledClaim && storedClaim.status === 'settled') {
        this.failSettledClaim = false;
        throw new Error('INJECTED_SETTLED_CLAIM_FAULT');
      }
      await super.writeClaim(taskId, storedClaim);
    }
  })(store, ctx.taskId);
  attachFaultStore(port, faultStore);
  await port.transition(task, 0);

  const executor = createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest });
  const claim = await port.claim(ctx);
  assert.notEqual(claim.claimId, '');
  const attempt = await port.beginAttempt(claim.claimId, executor);
  assert.notEqual(attempt.attemptId, '');
  assert.equal(
    (
      await port.confirmDispatch({
        claimId: claim.claimId,
        attemptId: attempt.attemptId,
        payloadDigest: ctx.actionDigest,
        expectedControlVersion: attempt.postBeginControlVersion,
        expectedEpoch: attempt.epoch,
      })
    ).outcome,
    'dispatched',
  );

  const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctx, { outcome: 'uncertain' });
  faultStore.armed = 'attempt';
  await assert.rejects(port.recordOutcome(outcome), /INJECTED_LINK_ATTEMPT_FAULT/);

  assert.equal(await port.setTaskControl(ctx.taskId, 'paused', 'hold-recon-att-settled'), true);
  const postPauseCtrl = port.readControlHead(ctx.taskId);
  assert.ok(postPauseCtrl);
  const fence = makeFence(claim, executor, 'hold-recon-att-settled', postPauseCtrl.controlVersion, postPauseCtrl.epoch);
  await faultStore.writeJson(faultStore.statePath(ctx.taskId, `fence-${claim.claimId}.json`), fence);
  const currentTask = await port.loadTask(ctx.taskId);
  assert.ok(currentTask);
  const recon = createTestUncertainReconciliationReceiptV02(outcome, claim, attempt, ctx, {
    disposition: 'proven-not-dispatched',
    fencedRecipientIdentity: fence.recipientIdentity,
    fencingGeneration: fence.fencingGeneration,
    fencingProof: fence.proofRef,
    adapterEvidenceRefs: fence.adapterEvidenceRefs,
    evidenceRefs: [...fence.adapterEvidenceRefs, fence.proofRef],
    expectedCurrentTaskStateVersion: currentTask.stateVersion,
    expectedCurrentControlVersion: postPauseCtrl.controlVersion,
  });
  // Sanity: confirmed dispatch must refuse proven-not-dispatched; use observed-and-accounted for confirmed command.
  assert.equal((await port.reconcileUncertain(recon)).outcome, 'conflict');

  const evidence: RecoveryEvidenceV02 = {
    predecessorReceiptId: outcome.receiptId,
    effectEvidenceRef: { reference: 'eff-cmd-att-settled', digest: computeCanonicalSha256('eff-cmd-att-settled') },
    accountingEvidenceRefs: [{ reference: 'acct-cmd-att-settled', digest: computeCanonicalSha256('acct-cmd-att-settled') }],
  };
  await faultStore.writeJson(faultStore.statePath(ctx.taskId, `recovery-${outcome.receiptId}.json`), evidence);
  const obsRecon = createTestUncertainReconciliationReceiptV02(outcome, claim, attempt, ctx, {
    reconciliationId: 'recon-cmd-att-settled',
    disposition: 'observed-and-accounted',
    effectEvidenceRef: evidence.effectEvidenceRef,
    accountingEvidenceRefs: evidence.accountingEvidenceRefs,
    evidenceRefs: [evidence.effectEvidenceRef, ...evidence.accountingEvidenceRefs],
    expectedCurrentTaskStateVersion: currentTask.stateVersion,
    expectedCurrentControlVersion: postPauseCtrl.controlVersion,
  });

  faultStore.failSettledClaim = true;
  await assert.rejects(port.reconcileUncertain(obsRecon), /INJECTED_SETTLED_CLAIM_FAULT/);
  assert.deepEqual(await port.reconcileUncertain(obsRecon), { outcome: 'settled', receiptId: obsRecon.reconciliationId });
  const settledClaim = await faultStore.readClaim(ctx.taskId, claim.claimId);
  const settledAttempt = await faultStore.readAttempt(ctx.taskId, attempt.attemptId);
  assert.equal(settledClaim?.dispatchConfirmed, true);
  assert.equal(settledAttempt?.dispatchConfirmed, true);
  assert.equal((settledClaim as { possibleLaunch?: unknown })?.possibleLaunch, undefined);
  assert.equal((settledAttempt as { possibleLaunch?: unknown })?.possibleLaunch, undefined);
});

test('PR348-REVIEW-4780578933: completed outcome replay returns already-recorded even after epoch advances', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'uc03-epoch-advance-replay-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new DurableStore(dir);
  await store.init();
  const req = createTestProviderRequest({ maxInputTokens: 500, maxOutputTokens: 200, maxBillableTokens: 700, maxCostUsd: 2 });
  const ctx = createTestProviderAdmissionContextV02({ providerRequest: req });
  const provPortCtx = {
    taskId: ctx.taskId,
    expectedControlVersion: ctx.expectedControlVersion,
    expectedEpoch: ctx.expectedEpoch,
    policyAuthorityRef: {
      policyId: ctx.providerIdentity.pricingPolicyId,
      policyVersion: ctx.providerIdentity.pricingPolicyVersion,
      configId: ctx.providerIdentity.configId,
      configVersion: ctx.providerIdentity.configVersion,
      issuerKeyRef: ctx.providerIdentity.issuerKeyRef,
      decisionAuthorityGeneration: ctx.providerIdentity.decisionAuthorityGeneration,
    },
  };
  const port = makeFreshPort(store, provPortCtx);
  await port.transition(createTestAdmissionTaskStateV02(ctx), 0);
  const claim = await port.claim(ctx);
  assert.notEqual(claim.claimId, '');
  const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: ctx.requestContentDigest }));
  assert.notEqual(attempt.attemptId, '');
  const outcome = createTestProviderOutcomeReceiptV02(claim, attempt, ctx, { outcome: 'observed' });
  assert.deepEqual(await port.recordOutcome(outcome), { outcome: 'settled', receiptId: outcome.receiptId });

  const raw = new StatePortStore(store);
  const ctrl = await raw.readControl(ctx.taskId, port.controlSeed);
  await raw.writeControl(ctx.taskId, { ...ctrl, epoch: ctrl.epoch + 1 });

  assert.deepEqual(await port.recordOutcome(outcome), { outcome: 'already-recorded', receiptId: outcome.receiptId });
});

test('PR348-REVIEW-4780578951: pending settlement on attempting claim after partial confirmDispatch stays readable and converges', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'uc03-pending-dispatch-attempting-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new DurableStore(dir);
  await store.init();
  const req = createTestProviderRequest({ maxInputTokens: 500, maxOutputTokens: 200, maxBillableTokens: 700, maxCostUsd: 2 });
  const ctx = createTestProviderAdmissionContextV02({ providerRequest: req });
  const provPortCtx = {
    taskId: ctx.taskId,
    expectedControlVersion: ctx.expectedControlVersion,
    expectedEpoch: ctx.expectedEpoch,
    policyAuthorityRef: {
      policyId: ctx.providerIdentity.pricingPolicyId,
      policyVersion: ctx.providerIdentity.pricingPolicyVersion,
      configId: ctx.providerIdentity.configId,
      configVersion: ctx.providerIdentity.configVersion,
      issuerKeyRef: ctx.providerIdentity.issuerKeyRef,
      decisionAuthorityGeneration: ctx.providerIdentity.decisionAuthorityGeneration,
    },
  };
  const port = makeFreshPort(store, provPortCtx);
  const faultStore = new (class extends LinkFaultStore {
    failDispatchedClaim = false;
    failReconWrite = false;
    override async writeClaim(taskId: string, storedClaim: StoredClaimV02): Promise<void> {
      if (this.failDispatchedClaim && storedClaim.status === 'dispatched') {
        this.failDispatchedClaim = false;
        throw new Error('INJECTED_PARTIAL_CONFIRM_DISPATCH');
      }
      await super.writeClaim(taskId, storedClaim);
    }
    override async writeJson(path: string, value: unknown): Promise<void> {
      if (this.failReconWrite && basename(path).startsWith('recon-')) {
        this.failReconWrite = false;
        throw new Error('INJECTED_RECON_WRITE_FAULT');
      }
      await super.writeJson(path, value);
    }
  })(store, ctx.taskId);
  attachFaultStore(port, faultStore);
  await port.transition(createTestAdmissionTaskStateV02(ctx), 0);

  const executor = createTestExecutorIdentityV02({ payloadDigest: ctx.requestContentDigest });
  const claim = await port.claim(ctx);
  assert.notEqual(claim.claimId, '');
  const attempt = await port.beginAttempt(claim.claimId, executor);
  assert.notEqual(attempt.attemptId, '');

  faultStore.failDispatchedClaim = true;
  await assert.rejects(
    port.confirmDispatch({
      claimId: claim.claimId,
      attemptId: attempt.attemptId,
      payloadDigest: ctx.requestContentDigest,
      expectedControlVersion: attempt.postBeginControlVersion,
      expectedEpoch: attempt.epoch,
    }),
    /INJECTED_PARTIAL_CONFIRM_DISPATCH/,
  );

  // Outcome recorded with Fault A leaves claim attempting while attempt is dispatched + dispatchConfirmed.
  const outcome = createTestProviderOutcomeReceiptV02(claim, attempt, ctx, { outcome: 'uncertain' });
  faultStore.armed = 'attempt';
  await assert.rejects(port.recordOutcome(outcome), /INJECTED_LINK_ATTEMPT_FAULT/);

  assert.equal(await port.setTaskControl(ctx.taskId, 'paused', 'hold-partial-dispatch-pending'), true);
  const ctrl = port.readControlHead(ctx.taskId);
  assert.ok(ctrl);
  const fence = makeFence(claim, executor, 'hold-partial-dispatch-pending', ctrl.controlVersion, ctrl.epoch);
  await faultStore.writeJson(faultStore.statePath(ctx.taskId, `fence-${claim.claimId}.json`), fence);
  const evidence: RecoveryEvidenceV02 = {
    predecessorReceiptId: outcome.receiptId,
    effectEvidenceRef: { reference: 'eff-partial-dispatch', digest: computeCanonicalSha256('eff-partial-dispatch') },
    accountingEvidenceRefs: [{ reference: 'acct-partial-dispatch', digest: computeCanonicalSha256('acct-partial-dispatch') }],
    observedUsage: outcome.observedUsage,
  };
  await faultStore.writeJson(faultStore.statePath(ctx.taskId, `recovery-${outcome.receiptId}.json`), evidence);
  const currentTask = await port.loadTask(ctx.taskId);
  assert.ok(currentTask);
  const recon = createTestUncertainReconciliationReceiptV02(outcome, claim, attempt, ctx, {
    disposition: 'observed-and-accounted',
    effectEvidenceRef: evidence.effectEvidenceRef,
    accountingEvidenceRefs: evidence.accountingEvidenceRefs,
    observedUsage: outcome.observedUsage,
    evidenceRefs: [evidence.effectEvidenceRef, ...evidence.accountingEvidenceRefs],
    expectedCurrentTaskStateVersion: currentTask.stateVersion,
    expectedCurrentControlVersion: ctrl.controlVersion,
  });

  faultStore.failReconWrite = true;
  await assert.rejects(port.reconcileUncertain(recon), /INJECTED_RECON_WRITE_FAULT/);
  const claimMid = await faultStore.readClaim(ctx.taskId, claim.claimId);
  assert.equal(claimMid?.status, 'attempting');
  assert.deepEqual(await port.reconcileUncertain(recon), { outcome: 'settled', receiptId: recon.reconciliationId });
});

test('PR348-REVIEW-4781234378: equal recordOutcome replay refuses while pendingSettlement is active without stealing control from reconciliation', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'uc03-pending-settlement-replay-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new DurableStore(dir);
  await store.init();
  const { ctx, task, profile } = await setupWorkspaceAndCommandContext('task-pending-replay', 'ws-pending-replay');
  const port = makeFreshPort(store, ctx, profile);
  const faultStore = new (class extends LinkFaultStore {
    failReconWrite = false;
    override async writeJson(path: string, value: unknown): Promise<void> {
      if (this.failReconWrite && basename(path).startsWith('recon-')) {
        this.failReconWrite = false;
        throw new Error('INJECTED_RECON_WRITE_FAULT');
      }
      await super.writeJson(path, value);
    }
  })(store, ctx.taskId);
  attachFaultStore(port, faultStore);
  await port.transition(task, 0);

  const executor = createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest });
  const claim = await port.claim(ctx);
  assert.notEqual(claim.claimId, '');
  const attempt = await port.beginAttempt(claim.claimId, executor);
  assert.notEqual(attempt.attemptId, '');
  const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctx, { outcome: 'observed' });

  faultStore.armed = 'attempt';
  await assert.rejects(port.recordOutcome(outcome), /INJECTED_LINK_ATTEMPT_FAULT/);

  const recon = createTestObservedReconciliationReceiptV02(outcome, claim, attempt, ctx, {
    reconciliationId: 'recon-pending-replay',
    expectedCurrentTaskStateVersion: attempt.postBeginTaskStateVersion,
    expectedCurrentControlVersion: attempt.postBeginControlVersion,
  });
  faultStore.failReconWrite = true;
  await assert.rejects(port.reconcileObservedOutcome(recon), /INJECTED_RECON_WRITE_FAULT/);

  const midClaim = await faultStore.readClaim(ctx.taskId, claim.claimId);
  assert.ok(midClaim?.pendingSettlement);
  assert.equal(midClaim?.status, 'attempting');

  // Equal recordOutcome replay must refuse neutrally without settling claim or advancing control.
  const replay = await port.recordOutcome(outcome);
  assert.equal(replay.receiptId, '');
  const afterReplayClaim = await faultStore.readClaim(ctx.taskId, claim.claimId);
  assert.equal(afterReplayClaim?.status, 'attempting');
  assert.ok(afterReplayClaim?.pendingSettlement);
  assert.equal(port.readControlHead(ctx.taskId)?.controlVersion, attempt.postBeginControlVersion);

  // Reconciliation can now resume and settle cleanly.
  assert.deepEqual(await port.reconcileObservedOutcome(recon), { outcome: 'settled', receiptId: recon.reconciliationId });
  const settledClaim = await faultStore.readClaim(ctx.taskId, claim.claimId);
  assert.equal(settledClaim?.status, 'settled');
  assert.equal(settledClaim?.pendingSettlement, undefined);
});

test('PR348-REVIEW-4781234414: uncertain recordOutcome and replay after interrupted confirmDispatch control write converge control head cleanly', async t => {
  for (const injectOutcomeControlFault of [false, true]) {
    const dir = mkdtempSync(join(tmpdir(), 'uc03-interrupted-dispatch-uncertain-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const store = new DurableStore(dir);
    await store.init();
    const { ctx, task, profile } = await setupWorkspaceAndCommandContext(`task-int-disp-${String(injectOutcomeControlFault)}`, `ws-int-disp-${String(injectOutcomeControlFault)}`);
    const port = makeFreshPort(store, ctx, profile);
    const faultStore = new (class extends LinkFaultStore {
      failDispatchControl = false;
      override async writeControl(taskId: string, control: ControlRecordV02): Promise<void> {
        if (this.failDispatchControl) {
          this.failDispatchControl = false;
          throw new Error('INJECTED_DISPATCH_CONTROL_FAULT');
        }
        await super.writeControl(taskId, control);
      }
    })(store, ctx.taskId);
    attachFaultStore(port, faultStore);
    await port.transition(task, 0);

    const executor = createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest });
    const claim = await port.claim(ctx);
    assert.notEqual(claim.claimId, '');
    const attempt = await port.beginAttempt(claim.claimId, executor);
    assert.notEqual(attempt.attemptId, '');

    faultStore.failDispatchControl = true;
    await assert.rejects(
      port.confirmDispatch({
        claimId: claim.claimId,
        attemptId: attempt.attemptId,
        payloadDigest: ctx.actionDigest,
        expectedControlVersion: attempt.postBeginControlVersion,
        expectedEpoch: attempt.epoch,
      }),
      /INJECTED_DISPATCH_CONTROL_FAULT/,
    );
    assert.equal(port.readControlHead(ctx.taskId)?.controlVersion, attempt.postBeginControlVersion);

    const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctx, { outcome: 'uncertain' });
    if (injectOutcomeControlFault) {
      faultStore.armed = 'control';
      await assert.rejects(port.recordOutcome(outcome), /INJECTED_LINK_CONTROL_FAULT/);
      assert.equal(port.readControlHead(ctx.taskId)?.controlVersion, attempt.postBeginControlVersion);
      assert.deepEqual(await port.recordOutcome(outcome), { outcome: 'uncertain', receiptId: outcome.receiptId });
    } else {
      assert.deepEqual(await port.recordOutcome(outcome), { outcome: 'uncertain', receiptId: outcome.receiptId });
    }

    assert.equal(port.readControlHead(ctx.taskId)?.controlVersion, attempt.postBeginControlVersion + 2);
    assert.deepEqual(await port.recordOutcome(outcome), { outcome: 'already-recorded', receiptId: outcome.receiptId });
    assert.equal(port.readControlHead(ctx.taskId)?.controlVersion, attempt.postBeginControlVersion + 2);
  }
});

test('PR348-REVIEW-4781234422: missing or non-array accountingEvidenceRefs in recovery evidence returns typed conflict without throwing TypeError', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'uc03-recovery-missing-acct-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new DurableStore(dir);
  await store.init();
  const { ctx, task, profile } = await setupWorkspaceAndCommandContext('task-missing-acct', 'ws-missing-acct');
  const port = makeFreshPort(store, ctx, profile);
  await port.transition(task, 0);

  const executor = createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest });
  const claim = await port.claim(ctx);
  assert.notEqual(claim.claimId, '');
  const attempt = await port.beginAttempt(claim.claimId, executor);
  assert.notEqual(attempt.attemptId, '');
  const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctx, { outcome: 'uncertain' });
  assert.deepEqual(await port.recordOutcome(outcome), { outcome: 'uncertain', receiptId: outcome.receiptId });

  assert.equal(await port.setTaskControl(ctx.taskId, 'paused', 'hold-missing-acct'), true);
  const ctrl = port.readControlHead(ctx.taskId);
  assert.ok(ctrl);
  const raw = new StatePortStore(store);
  const fence = makeFence(claim, executor, 'hold-missing-acct', ctrl.controlVersion, ctrl.epoch);
  await raw.writeJson(raw.statePath(ctx.taskId, `fence-${claim.claimId}.json`), fence);
  const currentTask = await port.loadTask(ctx.taskId);
  assert.ok(currentTask);

  const effRef = { reference: 'eff-missing-acct', digest: computeCanonicalSha256('eff-missing-acct') };
  const acctRef = { reference: 'acct-missing-acct', digest: computeCanonicalSha256('acct-missing-acct') };
  const recon = createTestUncertainReconciliationReceiptV02(outcome, claim, attempt, ctx, {
    disposition: 'observed-and-accounted',
    effectEvidenceRef: effRef,
    accountingEvidenceRefs: [acctRef],
    evidenceRefs: [effRef, acctRef],
    expectedCurrentTaskStateVersion: currentTask.stateVersion,
    expectedCurrentControlVersion: ctrl.controlVersion,
  });

  for (const badAccounting of [undefined, 'not-an-array']) {
    await raw.writeJson(raw.statePath(ctx.taskId, `recovery-${outcome.receiptId}.json`), {
      predecessorReceiptId: outcome.receiptId,
      effectEvidenceRef: effRef,
      ...(badAccounting !== undefined ? { accountingEvidenceRefs: badAccounting } : {}),
    });
    assert.deepEqual(await port.reconcileUncertain(recon), { outcome: 'conflict', receiptId: recon.reconciliationId });
  }
});

test('PR348-REVIEW-4781809469: stored link A + missing A + matching B refuses as corrupt while preserving link-only retry and unlinked single recovery', async t => {
  // 1. Link A + missing outcome-A + matching outcome-B must fail closed as corrupt even when expectedReceiptId is omitted.
  {
    const dir = mkdtempSync(join(tmpdir(), 'uc03-link-a-found-b-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const store = new DurableStore(dir);
    await store.init();
    const { ctx, task, profile } = await setupWorkspaceAndCommandContext('task-link-a-b', 'ws-link-a-b');
    const port = makeFreshPort(store, ctx, profile);
    const faultStore = new (class extends LinkFaultStore {
      failOutcomeWrite = false;
      override async writeJson(path: string, value: unknown): Promise<void> {
        if (this.failOutcomeWrite && basename(path).startsWith('outcome-')) {
          this.failOutcomeWrite = false;
          throw new Error('INJECTED_OUTCOME_WRITE_FAULT');
        }
        await super.writeJson(path, value);
      }
    })(store, ctx.taskId);
    attachFaultStore(port, faultStore);
    await port.transition(task, 0);

    const claim = await port.claim(ctx);
    const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest }));
    const outA = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctx);
    const outBUnsigned = { ...outA, receiptId: 'repo-out-mismatch-b' };
    const outB = { ...outBUnsigned, receiptDigest: computeAttemptOutcomeDigest(outBUnsigned) };

    faultStore.failOutcomeWrite = true;
    await assert.rejects(port.recordOutcome(outA), /INJECTED_OUTCOME_WRITE_FAULT/);

    // Replace missing A with a valid-looking outcome-B for the same claimId and attemptId.
    const raw = new StatePortStore(store);
    await raw.writeJson(raw.statePath(ctx.taskId, `outcome-${outB.receiptId}.json`), outB);

    const freshPort = makeFreshPort(store, ctx, profile);
    await assert.rejects(() => freshPort.readOpenOutcome(attempt.attemptId), CorruptRecordError);
    assert.equal((await freshPort.recordOutcome(outB)).receiptId, '');
    const reconB = createTestObservedReconciliationReceiptV02(outB, claim, attempt, ctx, {
      reconciliationId: 'recon-mismatch-b',
      expectedCurrentTaskStateVersion: attempt.postBeginTaskStateVersion,
      expectedCurrentControlVersion: attempt.postBeginControlVersion,
    });
    assert.deepEqual(await freshPort.reconcileObservedOutcome(reconB), { outcome: 'conflict', receiptId: reconB.reconciliationId });
  }

  // 2. Link-only retry (link A persisted, outcome-A missing, no other outcome) recovers cleanly for A and rejects B.
  {
    const dir = mkdtempSync(join(tmpdir(), 'uc03-link-only-retry-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const store = new DurableStore(dir);
    await store.init();
    const { ctx, task, profile } = await setupWorkspaceAndCommandContext('task-link-retry', 'ws-link-retry');
    const port = makeFreshPort(store, ctx, profile);
    const faultStore = new (class extends LinkFaultStore {
      failOutcomeWrite = false;
      override async writeJson(path: string, value: unknown): Promise<void> {
        if (this.failOutcomeWrite && basename(path).startsWith('outcome-')) {
          this.failOutcomeWrite = false;
          throw new Error('INJECTED_OUTCOME_WRITE_FAULT');
        }
        await super.writeJson(path, value);
      }
    })(store, ctx.taskId);
    attachFaultStore(port, faultStore);
    await port.transition(task, 0);

    const claim = await port.claim(ctx);
    const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest }));
    const outA = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctx);
    const outBUnsigned = { ...outA, receiptId: 'repo-out-wrong-b' };
    const outB = { ...outBUnsigned, receiptDigest: computeAttemptOutcomeDigest(outBUnsigned) };

    faultStore.failOutcomeWrite = true;
    await assert.rejects(port.recordOutcome(outA), /INJECTED_OUTCOME_WRITE_FAULT/);

    const freshPort = makeFreshPort(store, ctx, profile);
    assert.equal(await freshPort.readOpenOutcome(attempt.attemptId), null);
    assert.equal((await freshPort.recordOutcome(outB)).receiptId, '');
    assert.deepEqual(await freshPort.recordOutcome(outA), { outcome: 'settled', receiptId: outA.receiptId });
  }

  // 3. Unlinked single outcome recovery (no link-outcome file, e.g. legacy store) remains intact.
  {
    const dir = mkdtempSync(join(tmpdir(), 'uc03-unlinked-single-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const store = new DurableStore(dir);
    await store.init();
    const { ctx, task, profile } = await setupWorkspaceAndCommandContext('task-unlinked-single', 'ws-unlinked-single');
    const port = makeFreshPort(store, ctx, profile);
    const faultStore = new LinkFaultStore(store, ctx.taskId);
    attachFaultStore(port, faultStore);
    await port.transition(task, 0);

    const claim = await port.claim(ctx);
    const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest }));
    const outA = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctx);

    faultStore.armed = 'attempt';
    await assert.rejects(port.recordOutcome(outA), /INJECTED_LINK_ATTEMPT_FAULT/);
    rmSync(new StatePortStore(store).statePath(ctx.taskId, `link-outcome-${attempt.attemptId}.json`));

    const freshPort = makeFreshPort(store, ctx, profile);
    const open = await freshPort.readOpenOutcome(attempt.attemptId);
    assert.equal(open?.outcome.receiptId, outA.receiptId);
    assert.deepEqual(await freshPort.recordOutcome(outA), { outcome: 'settled', receiptId: outA.receiptId });
  }
});

test('PR348-REVIEW-4781809479: safeRef rejects non-string reference and digest without coercion or TypeError while preserving valid recovery', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'uc03-recovery-nonstring-saferef-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new DurableStore(dir);
  await store.init();
  const { ctx, task, profile } = await setupWorkspaceAndCommandContext('task-nonstring-saferef', 'ws-nonstring-saferef');
  const port = makeFreshPort(store, ctx, profile);
  await port.transition(task, 0);

  const executor = createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest });
  const claim = await port.claim(ctx);
  assert.notEqual(claim.claimId, '');
  const attempt = await port.beginAttempt(claim.claimId, executor);
  assert.notEqual(attempt.attemptId, '');
  const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctx, { outcome: 'uncertain' });
  assert.deepEqual(await port.recordOutcome(outcome), { outcome: 'uncertain', receiptId: outcome.receiptId });

  assert.equal(await port.setTaskControl(ctx.taskId, 'paused', 'hold-nonstring-saferef'), true);
  const ctrl = port.readControlHead(ctx.taskId);
  assert.ok(ctrl);
  const raw = new StatePortStore(store);
  const fence = makeFence(claim, executor, 'hold-nonstring-saferef', ctrl.controlVersion, ctrl.epoch);
  await raw.writeJson(raw.statePath(ctx.taskId, `fence-${claim.claimId}.json`), fence);
  const currentTask = await port.loadTask(ctx.taskId);
  assert.ok(currentTask);

  const effRef = { reference: 'eff-nonstring-saferef', digest: computeCanonicalSha256('eff-nonstring-saferef') };
  const acctRef = { reference: 'acct-nonstring-saferef', digest: computeCanonicalSha256('acct-nonstring-saferef') };
  const recon = createTestUncertainReconciliationReceiptV02(outcome, claim, attempt, ctx, {
    disposition: 'observed-and-accounted',
    effectEvidenceRef: effRef,
    accountingEvidenceRefs: [acctRef],
    evidenceRefs: [effRef, acctRef],
    expectedCurrentTaskStateVersion: currentTask.stateVersion,
    expectedCurrentControlVersion: ctrl.controlVersion,
  });

  // 1. publishRecoveryEvidence must return false with no write (and never throw TypeError) for non-string safeRef fields.
  const badEvidenceInputs: RecoveryEvidenceV02[] = [
    {
      predecessorReceiptId: outcome.receiptId,
      effectEvidenceRef: { reference: 123 as unknown as string, digest: effRef.digest },
      accountingEvidenceRefs: [acctRef],
    },
    {
      predecessorReceiptId: outcome.receiptId,
      effectEvidenceRef: { reference: undefined as unknown as string, digest: effRef.digest },
      accountingEvidenceRefs: [acctRef],
    },
    {
      predecessorReceiptId: outcome.receiptId,
      effectEvidenceRef: { reference: { toString: null } as unknown as string, digest: effRef.digest },
      accountingEvidenceRefs: [acctRef],
    },
    {
      predecessorReceiptId: outcome.receiptId,
      effectEvidenceRef: effRef,
      accountingEvidenceRefs: [{ reference: true as unknown as string, digest: acctRef.digest }],
    },
    {
      predecessorReceiptId: outcome.receiptId,
      effectEvidenceRef: effRef,
      accountingEvidenceRefs: [{ reference: acctRef.reference, digest: { toString: () => acctRef.digest } as unknown as string }],
    },
  ];

  for (const badEvidence of badEvidenceInputs) {
    assert.equal(await port.publishRecoveryEvidence(ctx.taskId, badEvidence), false);
    assert.equal(await raw.readText(raw.statePath(ctx.taskId, `recovery-${outcome.receiptId}.json`)), null);
  }

  // 2. Malformed persisted recovery-<id>.json on disk returns typed conflict with zero side effects.
  const persistedMalformedCases: unknown[] = [
    { predecessorReceiptId: outcome.receiptId, effectEvidenceRef: { reference: 123, digest: effRef.digest }, accountingEvidenceRefs: [acctRef] },
    { predecessorReceiptId: outcome.receiptId, effectEvidenceRef: { reference: null, digest: effRef.digest }, accountingEvidenceRefs: [acctRef] },
    { predecessorReceiptId: outcome.receiptId, effectEvidenceRef: effRef, accountingEvidenceRefs: [{ reference: ['acct'], digest: acctRef.digest }] },
    { predecessorReceiptId: outcome.receiptId, effectEvidenceRef: { reference: effRef.reference, digest: 999 }, accountingEvidenceRefs: [acctRef] },
  ];

  for (const malformed of persistedMalformedCases) {
    await raw.writeJson(raw.statePath(ctx.taskId, `recovery-${outcome.receiptId}.json`), malformed);
    assert.deepEqual(await port.reconcileUncertain(recon), { outcome: 'conflict', receiptId: recon.reconciliationId });
    assert.equal(await raw.readText(raw.statePath(ctx.taskId, `recon-${recon.reconciliationId}.json`)), null);
    assert.equal((await raw.readClaim(ctx.taskId, claim.claimId))?.status, 'uncertain');
    assert.equal(port.readControlHead(ctx.taskId)?.controlVersion, ctrl.controlVersion);
    assert.equal((await port.loadTask(ctx.taskId))?.stateVersion, currentTask.stateVersion);
  }

  // 3. Valid string recovery evidence continues to publish and reconcile cleanly.
  rmSync(raw.statePath(ctx.taskId, `recovery-${outcome.receiptId}.json`));
  assert.equal(
    await port.publishRecoveryEvidence(ctx.taskId, {
      predecessorReceiptId: outcome.receiptId,
      effectEvidenceRef: effRef,
      accountingEvidenceRefs: [acctRef],
    }),
    true,
  );
  assert.deepEqual(await port.reconcileUncertain(recon), { outcome: 'settled', receiptId: recon.reconciliationId });
});
