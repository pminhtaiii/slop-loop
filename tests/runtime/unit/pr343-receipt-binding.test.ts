import { seedStatePortV02 } from '../fixtures/state-port-v02-seed.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import {
  computeCanonicalSha256,
  computeReconciliationDigest,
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
import { DurableStatePortV02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import { createJournalOperationLookup, journalOperationRef } from '../../../src/persistence/adapters/state-port-v02-operation-lookup.ts';
import { StatePortStore } from '../../../src/persistence/adapters/state-port-v02-storage.ts';
import type { ControlRecordV02, RecoveryEvidenceV02, StoredClaimV02 } from '../../../src/persistence/adapters/state-port-v02-types.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import {
  createTestAdmissionTaskStateV02,
  createTestExecutorIdentityV02,
  createTestObservedReconciliationReceiptV02,
  createTestProviderAdmissionContextV02,
  createTestProviderOutcomeReceiptV02,
  createTestProviderRequest,
  createTestProviderUsage,
  createTestRepositoryAdmissionContextV02,
  createTestRepositoryCommandAdmissionContextV02,
  createTestRepositoryOutcomeReceiptV02,
  createTestUncertainReconciliationReceiptV02,
} from '../support/uc03/state-fixtures.ts';

const canonicalRev = 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const settledRev = computeCanonicalSha256('pr343-r4-settled-revision');

type FaultStage = 'none' | 'before-binding' | 'before-task' | 'before-recon' | 'before-control';

class SpyFaultStore extends StatePortStore {
  armed: FaultStage = 'none';
  writes = 0;

  override async writeClaim(taskId: string, claim: StoredClaimV02): Promise<void> {
    if (this.armed === 'before-binding' && claim.pendingSettlement !== undefined) {
      this.armed = 'none';
      throw new Error('INJECTED_BEFORE_BINDING');
    }
    this.writes += 1;
    await super.writeClaim(taskId, claim);
  }

  override async writeTask(taskId: string, task: TaskState): Promise<void> {
    if (this.armed === 'before-task') {
      this.armed = 'none';
      throw new Error('INJECTED_BEFORE_TASK');
    }
    this.writes += 1;
    await super.writeTask(taskId, task);
  }

  override async writeJson(path: string, value: unknown): Promise<void> {
    if (this.armed === 'before-recon' && basename(path).startsWith('recon-')) {
      this.armed = 'none';
      throw new Error('INJECTED_BEFORE_RECON');
    }
    this.writes += 1;
    await super.writeJson(path, value);
  }

  override async writeControl(taskId: string, control: ControlRecordV02): Promise<void> {
    if (this.armed === 'before-control' && control.activeClaimId === null) {
      this.armed = 'none';
      throw new Error('INJECTED_BEFORE_CONTROL');
    }
    this.writes += 1;
    await super.writeControl(taskId, control);
  }
}

function resign(receipt: AttemptReconciliationReceiptV02, patch: Record<string, unknown>): AttemptReconciliationReceiptV02 {
  const next = { ...(receipt as unknown as Record<string, unknown>), ...patch };
  return { ...next, reconciliationDigest: computeReconciliationDigest(next) } as unknown as AttemptReconciliationReceiptV02;
}

function attachFaultStore(port: DurableStatePortV02, faultStore: SpyFaultStore): void {
  (port as unknown as { statePort: StatePortStore }).statePort = faultStore;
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
      canonicalRevisionDigest: canonicalRev,
      entries: [{ path: 'src/calculator.py', kind: 'regular', content: 'x = 1\n', digest: `sha256:${createHash('sha256').update('x = 1\n', 'utf8').digest('hex')}` }],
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
  imageDigest: canonicalRev,
  user: '1000:1000',
  readOnlyRootFilesystem: true,
  network: 'none',
  limits: { timeoutMs: 30_000, maxMemoryBytes: 2_147_483_648, maxCpuCores: 2, maxPids: 256 },
  mounts: [],
};

async function buildCommandContext(taskId: string, workspaceId: string): Promise<{ ctx: RepositoryAdmissionContextV02; task: TaskState; profile: ReturnType<typeof Object> }> {
  const base = createTestRepositoryCommandAdmissionContextV02({ taskId, workspaceId });
  const baseTask = createTestAdmissionTaskStateV02(base);
  const task: TaskState = {
    ...baseTask,
    budgetLedgers: [...(baseTask.budgetLedgers ?? []), { scope: 'task', kind: 'timeoutMs', limit: 60_000, consumed: 0, reservations: [], unit: 'count', configurationId: 'config-v1', version: 1 }],
  };
  const manager = new DockerWorkspaceManager({ controller: new StubDockerController() });
  await manager.createWorkspace({ taskId, workspaceId, initialRevisionDigest: canonicalRev, profile: testProfile });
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
    ctx: { ...base, commandView: admissionCommandView(issued.view, issued.measured) },
    task,
    profile: {
      isolationProfileRef: base.executionProfileId,
      exclusionsPolicyVersion: view.exclusionsPolicyVersion,
      scratchIdentity: view.scratchIdentity,
      commandBounds: { timeoutMs: 30_000, maxOutputBytes: 1_048_576, maxCpuSeconds: 120, maxMemoryBytes: 536_870_912, maxProcessCount: 64 },
      patchBounds: { maxPatchBytes: 4096, maxChangedPaths: 5 },
    },
  };
}

function makePatchEvidence(predecessorReceiptId: string, observedRevisionDigest: string): RecoveryEvidenceV02 {
  const accountingEvidenceRefs = [{ reference: 'acc-bind-1', digest: computeCanonicalSha256('acc-bind-1') }];
  const invalidatedEvidence: readonly { reference: string; digest: string }[] = [];
  return {
    predecessorReceiptId,
    effectEvidenceRef: {
      reference: 'eff-bind-1',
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

test('R4-BINDING: uncertain patch binds exact receipt ID+digest before writeTask, rejects changes with 0 writes, avoids premature settlement, and resumes once', async () => {
  for (const stage of ['before-binding', 'before-task', 'before-recon', 'before-control'] as const) {
    const dir = mkdtempSync(join(tmpdir(), `r4-bind-patch-${stage}-`));
    try {
      const ctx = createTestRepositoryAdmissionContextV02();
      const store = new DurableStore(dir);
      await store.init();
      const faultStore = new SpyFaultStore(store, ctx.taskId);
      const port = new DurableStatePortV02({
        store,
        taskId: ctx.taskId,
        initialControl: { controlVersion: ctx.expectedControlVersion, epoch: ctx.expectedEpoch, activeAuthorityRef: ctx.policyAuthorityRef },
      });
      attachFaultStore(port, faultStore);

      await port.transition(createTestAdmissionTaskStateV02(ctx), 0);
      const claim = await port.claim(ctx);
      const executor = createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest });
      const attempt = await port.beginAttempt(claim.claimId, executor);
      const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctx, { outcome: 'uncertain' });
      await port.recordOutcome(outcome);
      await port.setTaskControl(ctx.taskId, 'paused', `pause-${stage}`);
      await port.fenceAttemptRecipient(claim.claimId, executor);
      const evidence = makePatchEvidence(outcome.receiptId, settledRev);
      assert.equal(await port.publishRecoveryEvidence(ctx.taskId, evidence), true);

      const preTask = await port.loadTask(ctx.taskId);
      assert.ok(preTask);
      const preCtrl = await faultStore.readControl(ctx.taskId, port.controlSeed);
      const r1 = createTestUncertainReconciliationReceiptV02(outcome, claim, attempt, ctx, {
        disposition: 'observed-and-accounted',
        effectEvidenceRef: evidence.effectEvidenceRef,
        accountingEvidenceRefs: [...evidence.accountingEvidenceRefs],
        evidenceRefs: [evidence.effectEvidenceRef, ...evidence.accountingEvidenceRefs],
        expectedCurrentTaskStateVersion: preTask.stateVersion,
        expectedCurrentControlVersion: preCtrl.controlVersion,
      });

      faultStore.armed = stage;
      await assert.rejects(port.reconcileUncertain(r1, true));

      const midClaim = await faultStore.readClaim(ctx.taskId, claim.claimId);
      const midAttempt = await faultStore.readAttempt(ctx.taskId, attempt.attemptId);
      const midCtrl = await faultStore.readControl(ctx.taskId, port.controlSeed);
      assert.ok(midClaim && midAttempt);

      if (stage === 'before-binding') {
        assert.equal(midClaim.pendingSettlement, undefined);
        // Before binding succeeds, a different valid receipt ID may replace cleanly.
        const alt = resign(r1, { reconciliationId: 'recon-alt-pre-binding' });
        assert.deepEqual(await port.reconcileUncertain(alt, true), { outcome: 'settled', receiptId: alt.reconciliationId, observedRevisionDigest: settledRev });
        continue;
      }

      if (stage === 'before-control') {
        assert.equal(midClaim.pendingSettlement, undefined);
        assert.equal(midClaim.status, 'settled');
        assert.deepEqual(midClaim.settlement, { reconciliationId: r1.reconciliationId, receiptDigest: r1.reconciliationDigest });
        assert.equal(midAttempt.status, 'settled');
        assert.equal(midCtrl.activeClaimId, claim.claimId);
        const lookup = await createJournalOperationLookup(port).lookupOperation(journalOperationRef(claim.claimId));
        assert.equal(lookup.outcome, 'unknown');
      } else {
        // Bound & NOT prematurely marked settled/completed while interrupted.
        assert.deepEqual(midClaim.pendingSettlement, { reconciliationId: r1.reconciliationId, receiptDigest: r1.reconciliationDigest });
        assert.equal(midClaim.status, 'uncertain');
        assert.equal(midClaim.settlement, undefined);
        assert.equal(midAttempt.status, 'uncertain');
        assert.equal(midCtrl.activeClaimId, claim.claimId);

        const open = await port.readOpenOutcome(attempt.attemptId);
        assert.equal(open?.status, 'uncertain');
        const lookup = await createJournalOperationLookup(port).lookupOperation(journalOperationRef(claim.claimId));
        assert.equal(lookup.outcome, 'committed');
        if (lookup.outcome === 'committed' && lookup.commit.kind === 'claim') {
          assert.equal(lookup.commit.reconciliation, null);
        }
        assert.equal(await port.readSettledPatchAncestry({ taskId: ctx.taskId, runId: ctx.runId, resultingRepositoryRevisionDigest: settledRev }), null);
      }

      const changedId = resign(r1, { reconciliationId: 'recon-hijacked-id' });
      const changedSignedPayload = resign(r1, { expectedCurrentControlVersion: r1.expectedCurrentControlVersion + 1 });
      const badDigest = { ...r1, reconciliationDigest: computeCanonicalSha256({ tamperedFor: r1.reconciliationDigest }) };

      for (const bogus of [changedId, changedSignedPayload, badDigest]) {
        faultStore.writes = 0;
        assert.deepEqual(await port.reconcileUncertain(bogus, true), { outcome: 'conflict', receiptId: bogus.reconciliationId });
        assert.equal(faultStore.writes, 0, `${stage}: conflicting receipt must perform 0 writes`);
      }

      // Exact original receipt resumes and completes once.
      assert.deepEqual(await port.reconcileUncertain(r1, true), { outcome: 'settled', receiptId: r1.reconciliationId, observedRevisionDigest: settledRev });
      const finalTask = await port.loadTask(ctx.taskId);
      const finalClaim = await faultStore.readClaim(ctx.taskId, claim.claimId);
      const finalCtrl = await faultStore.readControl(ctx.taskId, port.controlSeed);
      assert.equal(finalTask?.stateVersion, preTask.stateVersion + 1);
      assert.equal(finalTask?.budgetLedgers?.find(l => l.kind === 'repair')?.consumed, 1);
      assert.equal(finalClaim?.status, 'settled');
      assert.equal(finalClaim?.pendingSettlement, undefined);
      assert.deepEqual(finalClaim?.settlement, { reconciliationId: r1.reconciliationId, receiptDigest: r1.reconciliationDigest });
      assert.equal(finalCtrl.controlVersion, preCtrl.controlVersion + 1);
      assert.equal(finalCtrl.activeClaimId, null);

      faultStore.writes = 0;
      assert.deepEqual(await port.reconcileUncertain(r1, true), { outcome: 'settled', receiptId: r1.reconciliationId, observedRevisionDigest: settledRev });
      assert.equal(faultStore.writes, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('R4-BINDING: uncertain command and provider paths bind exact receipt before ledger write across task/recon faults', async () => {
  for (const kind of ['cmd-observed', 'prov-released'] as const) {
    for (const stage of ['before-task', 'before-recon'] as const) {
      const dir = mkdtempSync(join(tmpdir(), `r4-bind-${kind}-${stage}-`));
      try {
        const store = new DurableStore(dir);
        await store.init();
        if (kind === 'cmd-observed') {
          const { ctx, task, profile } = await buildCommandContext('task-cmd-bind-1', 'ws-cmd-bind-1');
          const faultStore = new SpyFaultStore(store, ctx.taskId);
          const port = new DurableStatePortV02({
            store,
            taskId: ctx.taskId,
            initialControl: { controlVersion: ctx.expectedControlVersion, epoch: ctx.expectedEpoch, activeAuthorityRef: ctx.policyAuthorityRef },
            executionProfile: profile as never,
          });
          attachFaultStore(port, faultStore);
          await port.transition(task, 0);
          const claim = await port.claim(ctx);
          const executor = createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest });
          const attempt = await port.beginAttempt(claim.claimId, executor);
          const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctx, { outcome: 'uncertain' });
          await port.recordOutcome(outcome);
          await port.setTaskControl(ctx.taskId, 'paused', 'pause-cmd-bind');
          await port.fenceAttemptRecipient(claim.claimId, executor);
          const evidence: RecoveryEvidenceV02 = {
            predecessorReceiptId: outcome.receiptId,
            effectEvidenceRef: { reference: 'eff-cmd-b', digest: computeCanonicalSha256('eff-cmd-b') },
            accountingEvidenceRefs: [{ reference: 'acc-cmd-b', digest: computeCanonicalSha256('acc-cmd-b') }],
          };
          await port.publishRecoveryEvidence(ctx.taskId, evidence);
          const preTask = await port.loadTask(ctx.taskId);
          const preCtrl = await faultStore.readControl(ctx.taskId, port.controlSeed);
          assert.ok(preTask);
          const r1 = createTestUncertainReconciliationReceiptV02(outcome, claim, attempt, ctx, {
            disposition: 'observed-and-accounted',
            effectEvidenceRef: evidence.effectEvidenceRef,
            accountingEvidenceRefs: [...evidence.accountingEvidenceRefs],
            evidenceRefs: [evidence.effectEvidenceRef, ...evidence.accountingEvidenceRefs],
            expectedCurrentTaskStateVersion: preTask.stateVersion,
            expectedCurrentControlVersion: preCtrl.controlVersion,
          });

          faultStore.armed = stage;
          await assert.rejects(port.reconcileUncertain(r1, false));
          faultStore.writes = 0;
          assert.equal((await port.reconcileUncertain(resign(r1, { reconciliationId: 'recon-hijack-cmd' }), false)).outcome, 'conflict');
          assert.equal(faultStore.writes, 0);
          assert.deepEqual(await port.reconcileUncertain(r1, false), { outcome: 'settled', receiptId: r1.reconciliationId });
          const timeoutLedger = (await port.loadTask(ctx.taskId))?.budgetLedgers?.find(l => l.kind === 'timeoutMs');
          assert.equal(timeoutLedger?.consumed, 30_000);
          assert.deepEqual(timeoutLedger?.reservations, []);
        } else {
          const req = createTestProviderRequest({ role: 'reviewer' });
          const provCtx = createTestProviderAdmissionContextV02({ providerRequest: req });
          const faultStore = new SpyFaultStore(store, provCtx.taskId);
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
          attachFaultStore(port, faultStore);
          await port.transition(createTestAdmissionTaskStateV02(provCtx), 0);
          const claim = await port.claim(provCtx);
          const executor = createTestExecutorIdentityV02({ payloadDigest: provCtx.requestContentDigest });
          const attempt = await port.beginAttempt(claim.claimId, executor);
          const outcome = createTestProviderOutcomeReceiptV02(claim, attempt, provCtx, { outcome: 'uncertain' });
          await port.recordOutcome(outcome);
          await port.setTaskControl(provCtx.taskId, 'paused', 'pause-prov-bind');
          const fence = await port.fenceAttemptRecipient(claim.claimId, executor);
          assert.ok(fence);
          const preTask = await port.loadTask(provCtx.taskId);
          const preCtrl = await faultStore.readControl(provCtx.taskId, port.controlSeed);
          assert.ok(preTask);
          const r1 = createTestUncertainReconciliationReceiptV02(outcome, claim, attempt, provCtx, {
            disposition: 'proven-not-dispatched',
            fencedRecipientIdentity: fence.recipientIdentity,
            fencingGeneration: fence.fencingGeneration,
            fencingProof: fence.proofRef,
            adapterEvidenceRefs: fence.adapterEvidenceRefs,
            evidenceRefs: [...fence.adapterEvidenceRefs, fence.proofRef],
            expectedCurrentTaskStateVersion: preTask.stateVersion,
            expectedCurrentControlVersion: preCtrl.controlVersion,
          });

          faultStore.armed = stage;
          await assert.rejects(port.reconcileUncertain(r1));
          faultStore.writes = 0;
          assert.equal((await port.reconcileUncertain(resign(r1, { reconciliationId: 'recon-hijack-prov' }))).outcome, 'conflict');
          assert.equal(faultStore.writes, 0);
          assert.deepEqual(await port.reconcileUncertain(r1), { outcome: 'settled', receiptId: r1.reconciliationId });
          const finalTask = await port.loadTask(provCtx.taskId);
          assert.equal(finalTask?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'iteration')?.consumed, 1);
          assert.deepEqual(finalTask?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'tokens')?.reservations, []);
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  }
});

test('R4-BINDING: observed-unsettled binds exact receipt before task/recon effects, rejects changed ID/signed receipt with 0 writes, and resumes once', async () => {
  for (const stage of ['before-binding', 'before-task', 'before-recon', 'before-control'] as const) {
    const dir = mkdtempSync(join(tmpdir(), `r4-bind-obs-${stage}-`));
    try {
      const ctx = createTestRepositoryAdmissionContextV02();
      const store = new DurableStore(dir);
      await store.init();
      const faultStore = new SpyFaultStore(store, ctx.taskId);
      const port = new DurableStatePortV02({
        store,
        taskId: ctx.taskId,
        initialControl: { controlVersion: ctx.expectedControlVersion, epoch: ctx.expectedEpoch, activeAuthorityRef: ctx.policyAuthorityRef },
      });
      attachFaultStore(port, faultStore);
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
      const r1 = createTestObservedReconciliationReceiptV02(observed, claim, attempt, ctx, {
        expectedCurrentTaskStateVersion: postBeginTask.stateVersion,
        expectedCurrentControlVersion: preCtrl.controlVersion,
      });

      faultStore.armed = stage;
      await assert.rejects(port.reconcileObservedOutcome(r1));
      const midClaim = await faultStore.readClaim(ctx.taskId, claim.claimId);
      const midCtrl = await faultStore.readControl(ctx.taskId, port.controlSeed);
      assert.ok(midClaim);

      if (stage === 'before-binding') {
        assert.equal(midClaim.pendingSettlement, undefined);
        const replacement = resign(r1, { reconciliationId: 'recon-obs-replacement' });
        assert.deepEqual(await port.reconcileObservedOutcome(replacement), { outcome: 'settled', receiptId: replacement.reconciliationId });
        continue;
      }

      if (stage === 'before-control') {
        assert.equal(midClaim.pendingSettlement, undefined);
        assert.equal(midClaim.status, 'settled');
        assert.deepEqual(midClaim.settlement, { reconciliationId: r1.reconciliationId, receiptDigest: r1.reconciliationDigest });
        assert.equal(midCtrl.activeClaimId, claim.claimId);
        const lookup = await createJournalOperationLookup(port).lookupOperation(journalOperationRef(claim.claimId));
        assert.equal(lookup.outcome, 'unknown');
      } else {
        assert.deepEqual(midClaim.pendingSettlement, { reconciliationId: r1.reconciliationId, receiptDigest: r1.reconciliationDigest });
        assert.equal(midClaim.status, 'observed-unsettled');
        assert.equal(midClaim.settlement, undefined);
        assert.equal((await port.readOpenOutcome(attempt.attemptId))?.status, 'observed-unsettled');
        const lookup = await createJournalOperationLookup(port).lookupOperation(journalOperationRef(claim.claimId));
        assert.equal(lookup.outcome, 'committed');
        if (lookup.outcome === 'committed' && lookup.commit.kind === 'claim') {
          assert.equal(lookup.commit.reconciliation, null);
        }
      }

      const changedId = resign(r1, { reconciliationId: 'recon-obs-hijack' });
      const changedSigned = resign(r1, { expectedCurrentControlVersion: r1.expectedCurrentControlVersion + 1 });
      for (const bogus of [changedId, changedSigned]) {
        faultStore.writes = 0;
        assert.deepEqual(await port.reconcileObservedOutcome(bogus), { outcome: 'conflict', receiptId: bogus.reconciliationId });
        assert.equal(faultStore.writes, 0);
      }

      assert.deepEqual(await port.reconcileObservedOutcome(r1), { outcome: 'settled', receiptId: r1.reconciliationId });
      const finalClaim = await faultStore.readClaim(ctx.taskId, claim.claimId);
      assert.equal(finalClaim?.status, 'settled');
      assert.equal(finalClaim?.pendingSettlement, undefined);
      assert.deepEqual(finalClaim?.settlement, { reconciliationId: r1.reconciliationId, receiptDigest: r1.reconciliationDigest });
      assert.deepEqual(finalClaim?.settlementResult, { outcome: 'settled', receiptId: observed.receiptId });

      faultStore.writes = 0;
      assert.deepEqual(await port.reconcileObservedOutcome(r1), { outcome: 'settled', receiptId: r1.reconciliationId });
      assert.equal(faultStore.writes, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('R4-BINDING: legacy journals without pendingSettlement recover safely, and malformed pendingSettlement fails closed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'r4-bind-legacy-'));
  try {
    const ctx = createTestRepositoryAdmissionContextV02();
    const store = new DurableStore(dir);
    await store.init();
    const rawStore = new StatePortStore(store, ctx.taskId);
    const port = new DurableStatePortV02({
      store,
      taskId: ctx.taskId,
      initialControl: { controlVersion: ctx.expectedControlVersion, epoch: ctx.expectedEpoch, activeAuthorityRef: ctx.policyAuthorityRef },
    });
    await port.transition(createTestAdmissionTaskStateV02(ctx), 0);
    const claim = await port.claim(ctx);
    const executor = createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest });
    const attempt = await port.beginAttempt(claim.claimId, executor);
    const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctx, { outcome: 'uncertain' });
    await port.recordOutcome(outcome);
    await port.setTaskControl(ctx.taskId, 'paused', 'pause-legacy');
    await port.fenceAttemptRecipient(claim.claimId, executor);
    const evidence = makePatchEvidence(outcome.receiptId, settledRev);
    await port.publishRecoveryEvidence(ctx.taskId, evidence);
    const preTask = await port.loadTask(ctx.taskId);
    const preCtrl = await rawStore.readControl(ctx.taskId, port.controlSeed);
    assert.ok(preTask);
    const r1 = createTestUncertainReconciliationReceiptV02(outcome, claim, attempt, ctx, {
      disposition: 'observed-and-accounted',
      effectEvidenceRef: evidence.effectEvidenceRef,
      accountingEvidenceRefs: [...evidence.accountingEvidenceRefs],
      evidenceRefs: [evidence.effectEvidenceRef, ...evidence.accountingEvidenceRefs],
      expectedCurrentTaskStateVersion: preTask.stateVersion,
      expectedCurrentControlVersion: preCtrl.controlVersion,
    });

    // Simulate legacy pre-recon partial write (recon written on disk, pendingSettlement absent on claim).
    await rawStore.writeJson(rawStore.statePath(ctx.taskId, `recon-${r1.reconciliationId}.json`), r1);
    const storedBefore = await rawStore.readClaim(ctx.taskId, claim.claimId);
    assert.ok(storedBefore);
    assert.equal(storedBefore.pendingSettlement, undefined);

    // Tampered malformed pendingSettlement must fail closed before writes.
    await rawStore.writeClaim(ctx.taskId, { ...storedBefore, pendingSettlement: { reconciliationId: '../bad', receiptDigest: 'not-sha' } });
    assert.deepEqual(await port.reconcileUncertain(r1, true), { outcome: 'conflict', receiptId: r1.reconciliationId });
    assert.equal((await rawStore.readClaim(ctx.taskId, claim.claimId))?.status, 'uncertain');

    // Restore legacy claim without pendingSettlement: replay succeeds cleanly.
    await rawStore.writeClaim(ctx.taskId, storedBefore);
    assert.deepEqual(await port.reconcileUncertain(r1, true), { outcome: 'settled', receiptId: r1.reconciliationId, observedRevisionDigest: settledRev });
    assert.equal((await rawStore.readClaim(ctx.taskId, claim.claimId))?.pendingSettlement, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('R4-PROVIDER: uncertain stage path rejects same-version wrong repositoryRevisionDigest with conflict and 0 writes, preserving observed repo blocked', async () => {
  for (const role of ['coder', 'reviewer'] as const) {
    const dir = mkdtempSync(join(tmpdir(), `r4-provider-stage-${role}-`));
    try {
      const req = createTestProviderRequest({ role });
      const provCtx = createTestProviderAdmissionContextV02({ providerRequest: req });
      const store = new DurableStore(dir);
      await store.init();
      const spyStore = new SpyFaultStore(store, provCtx.taskId);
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
      attachFaultStore(port, spyStore);

      await port.transition(createTestAdmissionTaskStateV02(provCtx), 0);
      const claim = await port.claim(provCtx);
      const executor = createTestExecutorIdentityV02({ payloadDigest: provCtx.requestContentDigest });
      const attempt = await port.beginAttempt(claim.claimId, executor);
      const outcome = createTestProviderOutcomeReceiptV02(claim, attempt, provCtx, { outcome: 'uncertain' });
      await port.recordOutcome(outcome);
      await port.setTaskControl(provCtx.taskId, 'paused', `pause-prov-drift-${role}`);
      const fence = await port.fenceAttemptRecipient(claim.claimId, executor);
      assert.ok(fence);
      const usage = createTestProviderUsage({ inputTokens: 100, outputTokens: 20, billableTokens: 120, costUsd: 0.003 });
      const evidence: RecoveryEvidenceV02 | undefined =
        role === 'coder'
          ? {
              predecessorReceiptId: outcome.receiptId,
              effectEvidenceRef: { reference: 'eff-prov-d', digest: computeCanonicalSha256('eff-prov-d') },
              accountingEvidenceRefs: [{ reference: 'acc-prov-d', digest: computeCanonicalSha256('acc-prov-d') }],
              observedUsage: usage,
            }
          : undefined;
      if (evidence) await port.publishRecoveryEvidence(provCtx.taskId, evidence);

      const preTask = await port.loadTask(provCtx.taskId);
      const preCtrl = await spyStore.readControl(provCtx.taskId, port.controlSeed);
      assert.ok(preTask);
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

      // Same stateVersion and postBeginLedgers, wrong repositoryRevisionDigest: stage path must conflict with 0 writes.
      const driftedTask: TaskState = { ...preTask, repositoryRevisionDigest: computeCanonicalSha256('wrong-repo-rev-for-provider') };
      await seedStatePortV02(port.store, provCtx.taskId, [{ record: { kind: 'task' }, value: driftedTask }]);
      spyStore.writes = 0;
      assert.deepEqual(await port.reconcileUncertain(recon), { outcome: 'conflict', receiptId: recon.reconciliationId });
      assert.equal(spyStore.writes, 0, `${role} provider drift must perform 0 writes`);
      assert.equal((await spyStore.readClaim(provCtx.taskId, claim.claimId))?.pendingSettlement, undefined);
      assert.deepEqual(await port.loadTask(provCtx.taskId), driftedTask);

      // Restore matching revision: settles cleanly.
      await seedStatePortV02(port.store, provCtx.taskId, [{ record: { kind: 'task' }, value: preTask }]);
      assert.deepEqual(await port.reconcileUncertain(recon), { outcome: 'settled', receiptId: recon.reconciliationId });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // Preserve blocked outcome on repository-action observed-and-accounted revision drift.
  const dir = mkdtempSync(join(tmpdir(), 'r4-repo-observed-blocked-'));
  try {
    const { ctx, task, profile } = await buildCommandContext('task-cmd-blocked-1', 'ws-cmd-blocked-1');
    const store = new DurableStore(dir);
    await store.init();
    const spyStore = new SpyFaultStore(store, ctx.taskId);
    const port = new DurableStatePortV02({
      store,
      taskId: ctx.taskId,
      initialControl: { controlVersion: ctx.expectedControlVersion, epoch: ctx.expectedEpoch, activeAuthorityRef: ctx.policyAuthorityRef },
      executionProfile: profile as never,
    });
    attachFaultStore(port, spyStore);
    await port.transition(task, 0);
    const claim = await port.claim(ctx);
    const executor = createTestExecutorIdentityV02({ payloadDigest: ctx.actionDigest });
    const attempt = await port.beginAttempt(claim.claimId, executor);
    const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, ctx, { outcome: 'uncertain' });
    await port.recordOutcome(outcome);
    await port.setTaskControl(ctx.taskId, 'paused', 'pause-repo-blocked');
    await port.fenceAttemptRecipient(claim.claimId, executor);
    const evidence: RecoveryEvidenceV02 = {
      predecessorReceiptId: outcome.receiptId,
      effectEvidenceRef: { reference: 'eff-cmd-blk', digest: computeCanonicalSha256('eff-cmd-blk') },
      accountingEvidenceRefs: [{ reference: 'acc-cmd-blk', digest: computeCanonicalSha256('acc-cmd-blk') }],
    };
    await port.publishRecoveryEvidence(ctx.taskId, evidence);
    const preTask = await port.loadTask(ctx.taskId);
    const preCtrl = await spyStore.readControl(ctx.taskId, port.controlSeed);
    assert.ok(preTask);
    const recon = createTestUncertainReconciliationReceiptV02(outcome, claim, attempt, ctx, {
      disposition: 'observed-and-accounted',
      effectEvidenceRef: evidence.effectEvidenceRef,
      accountingEvidenceRefs: [...evidence.accountingEvidenceRefs],
      evidenceRefs: [evidence.effectEvidenceRef, ...evidence.accountingEvidenceRefs],
      expectedCurrentTaskStateVersion: preTask.stateVersion,
      expectedCurrentControlVersion: preCtrl.controlVersion,
    });

    await seedStatePortV02(port.store, ctx.taskId, [{ record: { kind: 'task' }, value: { ...preTask, repositoryRevisionDigest: computeCanonicalSha256('drifted-repo-rev') } }]);
    spyStore.writes = 0;
    assert.deepEqual(await port.reconcileUncertain(recon), { outcome: 'blocked', receiptId: recon.reconciliationId });
    assert.equal(spyStore.writes, 0);
    assert.equal((await spyStore.readClaim(ctx.taskId, claim.claimId))?.pendingSettlement, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
