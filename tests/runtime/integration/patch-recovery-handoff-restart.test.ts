import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { computeCanonicalSha256, type BudgetLedger, type ClaimReceiptV02, type RepositoryAdmissionContextV02 } from '../../../src/contracts/foundation/uc03.ts';
import { createDurableAttemptStartRecoveryHandoff, createDurablePatchRecoveryHandoff, createDurableUnattemptedClaimClosureHandoff } from '../../../src/foundation/durable-recovery-handoffs.ts';
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { ControlledRepositoryToolsV02 } from '../../../src/foundation/repository-tools.ts';
import type { WorkspaceLease } from '../../../src/foundation/docker-workspace.ts';
import { createGuardedReadCapability } from '../../../src/foundation/guarded-read-capability.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { DurableStatePortV02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import { createTestAdmissionTaskStateV02, createTestRepositoryAdmissionContextV02 } from '../support/uc03/state-fixtures.ts';

type WorkspaceManager = NonNullable<ConstructorParameters<typeof ControlledRepositoryToolsV02>[0]['workspaceManager']>;

function makeWorkspaceManager(workspaceId: string, initialRevision: string, generation: number): WorkspaceManager {
  let revision = initialRevision;
  return {
    getCanonicalRevision(id: string): string | undefined {
      return id === workspaceId ? revision : undefined;
    },
    setCanonicalRevision(id: string, rev: string): void {
      if (id === workspaceId) revision = rev;
    },
    getFencingGeneration(): number {
      return generation;
    },
    hasActiveWriterLease(): boolean {
      return false;
    },
    hasActiveReaderLease(): boolean {
      return false;
    },
    async acquireWriteLease(id: string, expectedRevision: string): Promise<WorkspaceLease> {
      return {
        leaseId: `lease-${id}-${generation}`,
        kind: 'write',
        workspaceId: id,
        canonicalRevision: expectedRevision,
        fencingGeneration: generation,
        release: async () => undefined,
      } as unknown as WorkspaceLease;
    },
  } as unknown as WorkspaceManager;
}

function makeBudgetLedgers(): readonly BudgetLedger[] {
  return [
    {
      scope: 'task',
      kind: 'patchCount',
      limit: 3,
      consumed: 0,
      reservations: [],
      unit: 'count',
      configurationId: 'config-v1',
      version: 1,
    },
  ];
}

function makeReadGuard(ctx: RepositoryAdmissionContextV02, expectedRevisionDigest: string) {
  const policyDigest = computeCanonicalSha256({ policy: 'v1' });
  return createGuardedReadCapability({
    capabilityId: `read-${ctx.taskId}`,
    taskId: ctx.taskId,
    workspaceId: ctx.workspaceId,
    repositoryId: ctx.repositoryId,
    expectedRevisionDigest,
    policyDigest,
    bounds: { maxPathLength: 256, maxQueryLength: 256 },
    provenance: 'real',
    owner: {
      observeReadControl: async () => ({
        taskId: ctx.taskId,
        workspaceId: ctx.workspaceId,
        repositoryId: ctx.repositoryId,
        revisionDigest: expectedRevisionDigest,
        controlVersion: ctx.expectedControlVersion,
        mode: 'runnable' as const,
        holdRef: null,
        fencingGeneration: 1,
        policyDigest,
        readAllowed: true,
      }),
      fenceReadControl: async obs => ({
        receiptId: `fence-read-${obs.taskId}`,
        taskId: obs.taskId,
        workspaceId: obs.workspaceId,
        repositoryId: obs.repositoryId,
        revisionDigest: obs.revisionDigest,
        controlVersion: obs.controlVersion,
        fencingGeneration: obs.fencingGeneration,
        policyDigest: obs.policyDigest,
      }),
    },
  });
}

function runKilledPatchPhase(opts: {
  readonly storeDir: string;
  readonly repoDir: string;
  readonly initialRev: string;
  readonly context: RepositoryAdmissionContextV02;
  readonly publishEvidence: boolean;
}): { readonly attemptId: string; readonly patchedRevision: string } {
  const script = `
    import { writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    import { computeCanonicalSha256 } from './src/contracts/foundation/uc03.ts';
    import {
      createDurableAttemptStartRecoveryHandoff,
      createDurablePatchRecoveryHandoff,
      createDurableUnattemptedClaimClosureHandoff,
    } from './src/foundation/durable-recovery-handoffs.ts';
    import { WorkspaceFilesystemPort } from './src/foundation/host-filesystem-port.ts';
    import { ControlledRepositoryToolsV02 } from './src/foundation/repository-tools.ts';
    import { createGuardedReadCapability } from './src/foundation/guarded-read-capability.ts';
    import { DurableStore } from './src/persistence/store.ts';
    import { DurableStatePortV02 } from './src/persistence/adapters/state-port-v02.ts';

    const payload = JSON.parse(process.env.C19_TEST_PAYLOAD);
    const context = payload.context;
    const store = new DurableStore(payload.storeDir);
    await store.init();
    const port = new DurableStatePortV02({
      store,
      taskId: context.taskId,
      initialControl: {
        controlVersion: context.expectedControlVersion,
        epoch: context.expectedEpoch,
        activeAuthorityRef: context.policyAuthorityRef,
      },
    });
    await port.transition(payload.baseTask, 0);

    const fsPort = new WorkspaceFilesystemPort({ root: payload.repoDir, provenance: 'real' });
    let currentRev = payload.initialRev;
    const manager = {
      getCanonicalRevision: id => (id === context.workspaceId ? currentRev : undefined),
      setCanonicalRevision: (id, rev) => { if (id === context.workspaceId) currentRev = rev; },
      getFencingGeneration: () => 1,
      hasActiveWriterLease: () => false,
      hasActiveReaderLease: () => false,
      acquireWriteLease: async (id, rev) => ({ leaseId: 'lease-' + id, kind: 'write', workspaceId: id, canonicalRevision: rev, fencingGeneration: 1, release: async () => undefined }),
    };

    let patchCalls = 0;
    const policyDigest = computeCanonicalSha256({ policy: 'v1' });
    const guard = createGuardedReadCapability({
      capabilityId: 'read-' + context.taskId,
      taskId: context.taskId,
      workspaceId: context.workspaceId,
      repositoryId: context.repositoryId,
      expectedRevisionDigest: currentRev,
      policyDigest,
      bounds: { maxPathLength: 256, maxQueryLength: 256 },
      provenance: 'real',
      owner: {
        observeReadControl: async () => ({
          taskId: context.taskId,
          workspaceId: context.workspaceId,
          repositoryId: context.repositoryId,
          revisionDigest: currentRev,
          controlVersion: context.expectedControlVersion,
          mode: 'runnable',
          holdRef: null,
          fencingGeneration: 1,
          policyDigest,
          readAllowed: true,
        }),
        fenceReadControl: async obs => ({
          receiptId: 'fence-read-' + obs.taskId,
          taskId: obs.taskId,
          workspaceId: obs.workspaceId,
          repositoryId: obs.repositoryId,
          revisionDigest: obs.revisionDigest,
          controlVersion: obs.controlVersion,
          fencingGeneration: obs.fencingGeneration,
          policyDigest: obs.policyDigest,
        }),
      },
    });

    const originalRecordOutcome = port.recordOutcome.bind(port);
    let capturedOutcome = null;
    port.recordOutcome = async receipt => {
      capturedOutcome = receipt;
      return await originalRecordOutcome(receipt);
    };

    const receiver = new ControlledRepositoryToolsV02({
      guardCapability: guard,
      fsPort,
      limits: { maxExcerptBytes: 4096, maxResultCount: 16 },
      expectedRevisionDigest: () => currentRev,
      provenance: 'real',
      workspaceRoot: payload.repoDir,
      statePort: port,
      taskControl: { getJournalSnapshot: () => port.getJournalSnapshot(context.taskId) },
      workspaceManager: manager,
      adapterIdentity: 'real-local-adapter',
      processIncarnation: 'proc-child-1',
      fencingGeneration: 1,
      unattemptedClaimClosureHandoff: createDurableUnattemptedClaimClosureHandoff(port),
      attemptStartRecoveryHandoff: createDurableAttemptStartRecoveryHandoff(port),
      patchRecoveryHandoff: createDurablePatchRecoveryHandoff(port),
      patchReceiver: async () => {
        patchCalls += 1;
        writeFileSync(join(payload.repoDir, 'src/app.py'), 'def fix():\\n    return 42\\n', 'utf8');
        currentRev = await fsPort.getCurrentRevisionDigest();
        throw new Error('SIMULATED_KILL_AFTER_FILE_EDIT_BEFORE_OBSERVED_RECORD');
      },
    });

    try {
      await receiver.applyPatch(context.action, context);
    } catch (err) {
      if (!capturedOutcome) console.error('APPLY_PATCH_ERR:', err);
    }

    const open = await port.readOpenOutcome(capturedOutcome.attemptId);
    if (!open) throw new Error('Expected open uncertain outcome before kill');
    if (payload.publishEvidence) {
      const accountingEvidenceRefs = [{ reference: 'acct-patch-1', digest: computeCanonicalSha256({ claimId: open.claim.claimId, attemptId: open.attempt.attemptId }) }];
      const invalidatedEvidence = [];
      const effectDigest = computeCanonicalSha256({
        schemaVersion: 'uc03-observed-patch-recovery/0.2-draft',
        predecessorReceiptId: open.outcome.receiptId,
        effectConfirmation: true,
        observedRevisionDigest: currentRev,
        invalidatedEvidence,
        accountingEvidenceRefs,
      });
      const ok = await port.publishRecoveryEvidence(context.taskId, {
        predecessorReceiptId: open.outcome.receiptId,
        effectEvidenceRef: { reference: 'effect-patch-1', digest: effectDigest },
        accountingEvidenceRefs,
        observedRevisionDigest: currentRev,
        invalidatedEvidence,
      });
      if (!ok) throw new Error('Failed to publish durable recovery evidence');
    }

    process.stdout.write(JSON.stringify({ attemptId: open.attempt.attemptId, patchedRevision: currentRev, patchCalls }));
    process.kill(process.pid, 'SIGKILL');
  `;

  const baseTask = createTestAdmissionTaskStateV02(opts.context);
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      C19_TEST_PAYLOAD: JSON.stringify({
        storeDir: opts.storeDir,
        repoDir: opts.repoDir,
        initialRev: opts.initialRev,
        context: opts.context,
        baseTask: { ...baseTask, repositoryRevisionDigest: opts.initialRev },
        ledgers: makeBudgetLedgers(),
        publishEvidence: opts.publishEvidence,
      }),
    },
    encoding: 'utf8',
  });
  assert.ok(res.stdout.trim().length > 0, `Child failed before output: ${res.stderr}`);
  const parsed = JSON.parse(res.stdout.trim()) as { attemptId: string; patchedRevision: string; patchCalls: number };
  assert.equal(parsed.patchCalls, 1);
  return { attemptId: parsed.attemptId, patchedRevision: parsed.patchedRevision };
}

test('X04-X05-RESTART C19: reconciles old attempt once when durable evidence is sufficient and never re-runs patch', async () => {
  const root = mkdtempSync(join(tmpdir(), 'uc04-c19-reconcile-'));
  const storeDir = join(root, 'store');
  const repoDir = join(root, 'repo');
  mkdirSync(join(repoDir, 'src'), { recursive: true });
  writeFileSync(join(repoDir, 'src/app.py'), 'def fix():\n    return 1\n', 'utf8');

  const fsPort = new WorkspaceFilesystemPort({ root: repoDir, provenance: 'real' });
  const initialRev = await fsPort.getCurrentRevisionDigest();
  const baseCtx = createTestRepositoryAdmissionContextV02({ canonicalRevision: initialRev });

  try {
    const killed = runKilledPatchPhase({ storeDir, repoDir, initialRev, context: baseCtx, publishEvidence: true });

    const store = new DurableStore(storeDir);
    await store.init();
    const restartedPort = new DurableStatePortV02({
      store,
      taskId: baseCtx.taskId,
      initialControl: { controlVersion: baseCtx.expectedControlVersion, epoch: baseCtx.expectedEpoch, activeAuthorityRef: baseCtx.policyAuthorityRef },
    });
    const manager = makeWorkspaceManager(baseCtx.workspaceId, killed.patchedRevision, 2);
    let restartedPatchCalls = 0;
    let mirroredRevision: string | undefined;

    const restartedReceiver = new ControlledRepositoryToolsV02({
      guardCapability: makeReadGuard(baseCtx, killed.patchedRevision),
      fsPort,
      limits: { maxExcerptBytes: 4096, maxResultCount: 16 },
      expectedRevisionDigest: () => manager.getCanonicalRevision(baseCtx.workspaceId) ?? killed.patchedRevision,
      provenance: 'real',
      workspaceRoot: repoDir,
      statePort: restartedPort,
      taskControl: { getJournalSnapshot: () => restartedPort.getJournalSnapshot(baseCtx.taskId) },
      workspaceManager: manager,
      adapterIdentity: 'real-local-adapter',
      processIncarnation: 'proc-restarted-2',
      fencingGeneration: 2,
      unattemptedClaimClosureHandoff: createDurableUnattemptedClaimClosureHandoff(restartedPort),
      attemptStartRecoveryHandoff: createDurableAttemptStartRecoveryHandoff(restartedPort),
      patchRecoveryHandoff: createDurablePatchRecoveryHandoff(restartedPort),
      patchReceiver: async () => {
        restartedPatchCalls += 1;
        throw new Error('PATCH_MUST_NOT_RERUN_ON_RECOVERY');
      },
      onSettledPatch: async rev => {
        mirroredRevision = rev;
      },
    });

    const first = await restartedReceiver.recoverPatchOutcome(killed.attemptId);
    assert.equal(first.outcome, 'settled');
    assert.equal(restartedPatchCalls, 0);
    assert.equal(mirroredRevision, killed.patchedRevision);
    assert.equal(await restartedPort.readOpenOutcome(killed.attemptId), null);
    assert.equal(readFileSync(join(repoDir, 'src/app.py'), 'utf8'), 'def fix():\n    return 42\n');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('X04-X05-RESTART C19: missing recovery evidence retains uncertain status and charged budget without re-running patch', async () => {
  const root = mkdtempSync(join(tmpdir(), 'uc04-c19-missing-'));
  const storeDir = join(root, 'store');
  const repoDir = join(root, 'repo');
  mkdirSync(join(repoDir, 'src'), { recursive: true });
  writeFileSync(join(repoDir, 'src/app.py'), 'def fix():\n    return 1\n', 'utf8');

  const fsPort = new WorkspaceFilesystemPort({ root: repoDir, provenance: 'real' });
  const initialRev = await fsPort.getCurrentRevisionDigest();
  const baseCtx = createTestRepositoryAdmissionContextV02({ canonicalRevision: initialRev });

  try {
    const killed = runKilledPatchPhase({ storeDir, repoDir, initialRev, context: baseCtx, publishEvidence: false });

    const store = new DurableStore(storeDir);
    await store.init();
    const restartedPort = new DurableStatePortV02({
      store,
      taskId: baseCtx.taskId,
      initialControl: { controlVersion: baseCtx.expectedControlVersion, epoch: baseCtx.expectedEpoch, activeAuthorityRef: baseCtx.policyAuthorityRef },
    });
    const beforeTask = await restartedPort.loadTask(baseCtx.taskId);
    assert.ok(beforeTask);
    const manager = makeWorkspaceManager(baseCtx.workspaceId, killed.patchedRevision, 2);
    let restartedPatchCalls = 0;

    const restartedReceiver = new ControlledRepositoryToolsV02({
      guardCapability: makeReadGuard(baseCtx, killed.patchedRevision),
      fsPort,
      limits: { maxExcerptBytes: 4096, maxResultCount: 16 },
      expectedRevisionDigest: () => manager.getCanonicalRevision(baseCtx.workspaceId) ?? killed.patchedRevision,
      provenance: 'real',
      workspaceRoot: repoDir,
      statePort: restartedPort,
      taskControl: { getJournalSnapshot: () => restartedPort.getJournalSnapshot(baseCtx.taskId) },
      workspaceManager: manager,
      adapterIdentity: 'real-local-adapter',
      processIncarnation: 'proc-restarted-2',
      fencingGeneration: 2,
      unattemptedClaimClosureHandoff: createDurableUnattemptedClaimClosureHandoff(restartedPort),
      attemptStartRecoveryHandoff: createDurableAttemptStartRecoveryHandoff(restartedPort),
      patchRecoveryHandoff: createDurablePatchRecoveryHandoff(restartedPort),
      patchReceiver: async () => {
        restartedPatchCalls += 1;
        throw new Error('PATCH_MUST_NOT_RERUN_ON_MISSING_EVIDENCE');
      },
    });

    await assert.rejects(restartedReceiver.recoverPatchOutcome(killed.attemptId), /PATCH_RECOVERY_EVIDENCE_MISSING/);
    assert.equal(restartedPatchCalls, 0);
    const stillOpen = await restartedPort.readOpenOutcome(killed.attemptId);
    assert.ok(stillOpen);
    assert.equal(stillOpen.status, 'uncertain');
    const afterTask = await restartedPort.loadTask(baseCtx.taskId);
    assert.deepEqual(afterTask?.budgetLedgers, beforeTask.budgetLedgers);
    void ({} as ClaimReceiptV02 satisfies ClaimReceiptV02);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
