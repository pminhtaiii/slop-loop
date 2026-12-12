/** Durable UC-04 recovery components with controlled read owners, workspace gates and patch effects; not real workspace attachment. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { computeCanonicalSha256, type RepositoryAdmissionContextV02 } from '../../../src/contracts/foundation/uc03.ts';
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
    within<T>(_id: string, _kind: string, _op: unknown, fn: () => Promise<T>): Promise<T> {
      return fn();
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

function makeReadGuard(ctx: RepositoryAdmissionContextV02, expectedRevisionDigest: string, provenance: 'mock' | 'real' = 'mock', onAccess: () => void = () => undefined) {
  const policyDigest = computeCanonicalSha256({ policy: 'v1' });
  return createGuardedReadCapability({
    capabilityId: `read-${ctx.taskId}`,
    taskId: ctx.taskId,
    workspaceId: ctx.workspaceId,
    repositoryId: ctx.repositoryId,
    expectedRevisionDigest,
    policyDigest,
    bounds: { maxPathLength: 256, maxQueryLength: 256 },
    provenance,
    owner: {
      observeReadControl: async () => (
        onAccess(),
        {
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
        }
      ),
      fenceReadControl: async obs => (
        onAccess(),
        {
          receiptId: `fence-read-${obs.taskId}`,
          taskId: obs.taskId,
          workspaceId: obs.workspaceId,
          repositoryId: obs.repositoryId,
          revisionDigest: obs.revisionDigest,
          controlVersion: obs.controlVersion,
          fencingGeneration: obs.fencingGeneration,
          policyDigest: obs.policyDigest,
        }
      ),
    },
  });
}

function runKilledPatchPhase(opts: {
  readonly storeDir: string;
  readonly repoDir: string;
  readonly initialRev: string;
  readonly context: RepositoryAdmissionContextV02;
  readonly publishEvidence: boolean;
  readonly killBeforeOutcome?: 'complete' | 'unrelated-drift';
  readonly killBeforeEffect?: boolean;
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
    import { expectedPatchRevision } from './src/runtime/real-tier-patch-receiver.ts';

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
      within: (_id, _kind, _op, fn) => fn(),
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
      provenance: 'mock',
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

    const recovery = createDurablePatchRecoveryHandoff(port);
    const receiver = new ControlledRepositoryToolsV02({
      guardCapability: guard,
      fsPort,
      limits: { maxExcerptBytes: 4096, maxResultCount: 16 },
      expectedRevisionDigest: () => currentRev,
      provenance: 'mock',
      workspaceRoot: payload.repoDir,
      statePort: port,
      taskControl: { getJournalSnapshot: () => port.getJournalSnapshot(context.taskId) },
      workspaceManager: manager,
      adapterIdentity: 'real-local-adapter',
      processIncarnation: 'proc-child-1',
      fencingGeneration: 1,
      unattemptedClaimClosureHandoff: createDurableUnattemptedClaimClosureHandoff(port),
      attemptStartRecoveryHandoff: createDurableAttemptStartRecoveryHandoff(port),
      patchRecoveryHandoff: {
        ...recovery,
        async recordIntent(outcome, expectedRevision) {
          const recorded = await recovery.recordIntent(outcome, expectedRevision);
          if (recorded && payload.killBeforeEffect) {
            process.stdout.write(JSON.stringify({ attemptId: outcome.attemptId, patchedRevision: currentRev, patchCalls }));
            process.kill(process.pid, 'SIGKILL');
          }
          return recorded;
        },
      },
      ...(payload.killBeforeOutcome || payload.killBeforeEffect ? { patchRecoveryRevision: patch => expectedPatchRevision(fsPort, patch, 1024 * 1024, { allowDeletion: true, allowRename: true }) } : {}),
      patchReceiver: async (_patch, _ctx, attempt) => {
        patchCalls += 1;
        writeFileSync(join(payload.repoDir, payload.killBeforeOutcome ? 'src/calculator.py' : 'src/app.py'), 'def fix():\\n    return 42\\n', 'utf8');
        if (payload.killBeforeOutcome === 'unrelated-drift') {
          writeFileSync(join(payload.repoDir, 'src/unrelated.py'), 'drift = True\\n', 'utf8');
        }
        currentRev = await fsPort.getCurrentRevisionDigest();
        if (payload.killBeforeOutcome) {
          process.stdout.write(JSON.stringify({ attemptId: attempt.attemptId, patchedRevision: currentRev, patchCalls }));
          process.kill(process.pid, 'SIGKILL');
        }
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
  const childSource = import.meta.url.endsWith('.js') ? script.replaceAll("'./src/", "'./dist/src/").replaceAll(".ts';", ".js';") : script;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', childSource], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      C19_TEST_PAYLOAD: JSON.stringify({
        storeDir: opts.storeDir,
        repoDir: opts.repoDir,
        initialRev: opts.initialRev,
        context: opts.context,
        baseTask: { ...baseTask, repositoryRevisionDigest: opts.initialRev },
        publishEvidence: opts.publishEvidence,
        killBeforeOutcome: opts.killBeforeOutcome ?? null,
        killBeforeEffect: opts.killBeforeEffect ?? false,
      }),
    },
    encoding: 'utf8',
  });
  assert.ok(res.stdout.trim().length > 0, `Child failed before output: ${res.stderr}`);
  const parsed = JSON.parse(res.stdout.trim()) as { attemptId: string; patchedRevision: string; patchCalls: number };
  assert.equal(parsed.patchCalls, opts.killBeforeEffect ? 0 : 1);
  return { attemptId: parsed.attemptId, patchedRevision: parsed.patchedRevision };
}

test('C19 real workspace authority refuses the controlled structural manager before owner, file or patch callbacks', async () => {
  const root = mkdtempSync(join(tmpdir(), 'uc04-c19-real-refusal-'));
  try {
    const repoDir = join(root, 'repo');
    mkdirSync(join(repoDir, 'src'), { recursive: true });
    writeFileSync(join(repoDir, 'src/app.py'), 'def fix():\n    return 1\n');
    const fsPort = new WorkspaceFilesystemPort({ root: repoDir, provenance: 'real' });
    const initialRevision = await fsPort.getCurrentRevisionDigest();
    const context = createTestRepositoryAdmissionContextV02({ canonicalRevision: initialRevision });
    const store = new DurableStore(join(root, 'store'));
    await store.init();
    const statePort = new DurableStatePortV02({
      store,
      taskId: context.taskId,
      initialControl: { controlVersion: context.expectedControlVersion, epoch: context.expectedEpoch, activeAuthorityRef: context.policyAuthorityRef },
    });
    await statePort.transition(createTestAdmissionTaskStateV02(context), 0);
    let ownerCalls = 0;
    let fileCalls = 0;
    let patchCalls = 0;
    const readRevision = fsPort.getCurrentRevisionDigest.bind(fsPort);
    fsPort.getCurrentRevisionDigest = async () => {
      fileCalls++;
      return readRevision();
    };
    const receiver = new ControlledRepositoryToolsV02({
      guardCapability: makeReadGuard(context, initialRevision, 'real', () => {
        ownerCalls++;
      }),
      fsPort,
      limits: { maxExcerptBytes: 4096, maxResultCount: 16 },
      expectedRevisionDigest: initialRevision,
      provenance: 'real',
      workspaceRoot: repoDir,
      statePort,
      taskControl: { getJournalSnapshot: () => statePort.getJournalSnapshot(context.taskId) },
      workspaceManager: makeWorkspaceManager(context.workspaceId, initialRevision, 1),
      patchReceiver: async () => {
        patchCalls++;
        throw new Error('PATCH_MUST_NOT_RUN_WITHOUT_AUTHORITY');
      },
    });
    const inventory = () =>
      readdirSync(root, { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile())
        .map(entry => {
          const path = join(entry.parentPath, entry.name);
          return [path, readFileSync(path).toString('hex')];
        })
        .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    const before = inventory();
    assert.ok(context.action.kind === 'apply_patch');
    await assert.rejects(receiver.applyPatch(context.action, context), /WORKSPACE_AUTHORITY_REQUIRED/);
    assert.deepEqual(inventory(), before);
    assert.deepEqual({ ownerCalls, fileCalls, patchCalls }, { ownerCalls: 0, fileCalls: 0, patchCalls: 0 });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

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
      provenance: 'mock',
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
    await assert.rejects(restartedReceiver.recoverPatchOutcome(killed.attemptId));
    assert.equal(restartedPatchCalls, 0);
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
      provenance: 'mock',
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
    assert.ok(beforeTask.budgetLedgers);
    assert.ok(beforeTask.budgetLedgers.some(ledger => ledger.consumed > 0 || ledger.reservations.length > 0));
    const afterTask = await restartedPort.loadTask(baseCtx.taskId);
    assert.deepEqual(afterTask?.budgetLedgers, beforeTask.budgetLedgers);
    assert.equal(readFileSync(join(repoDir, 'src/app.py'), 'utf8'), 'def fix():\n    return 42\n');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('C19 kill-before-outcome: complete post-image settles once and rejects replay with PATCH_RECOVERY_NOT_FOUND; unrelated drift retains uncertain', async () => {
  for (const mode of ['complete', 'unrelated-drift'] as const) {
    const root = mkdtempSync(join(tmpdir(), `uc04-c19-${mode}-`));
    const storeDir = join(root, 'store');
    const repoDir = join(root, 'repo');
    mkdirSync(join(repoDir, 'src'), { recursive: true });
    writeFileSync(join(repoDir, 'src/calculator.py'), 'def fix():\n    return 1\n', 'utf8');
    writeFileSync(join(repoDir, 'src/unrelated.py'), 'drift = False\n', 'utf8');
    const fsPort = new WorkspaceFilesystemPort({ root: repoDir, provenance: 'real' });
    const initialRev = await fsPort.getCurrentRevisionDigest();
    const baseCtx = createTestRepositoryAdmissionContextV02({
      canonicalRevision: initialRev,
      action: {
        actionId: 'act-patch-001',
        kind: 'apply_patch',
        patchContent: '--- a/src/calculator.py\n+++ b/src/calculator.py\n@@ -1,2 +1,2 @@\n def fix():\n-    return 1\n+    return 42\n',
        targetPaths: ['src/calculator.py'],
        baseRevisionDigest: initialRev,
      },
    });
    try {
      const killed = runKilledPatchPhase({ storeDir, repoDir, initialRev, context: baseCtx, publishEvidence: false, killBeforeOutcome: mode });
      const store = new DurableStore(storeDir);
      await store.init();
      const restartedPort = new DurableStatePortV02({
        store,
        taskId: baseCtx.taskId,
        initialControl: { controlVersion: baseCtx.expectedControlVersion, epoch: baseCtx.expectedEpoch, activeAuthorityRef: baseCtx.policyAuthorityRef },
      });
      const beforeTask = await restartedPort.loadTask(baseCtx.taskId);
      assert.ok(beforeTask);
      assert.equal(await restartedPort.readOpenOutcome(killed.attemptId), null);
      const manager = makeWorkspaceManager(baseCtx.workspaceId, killed.patchedRevision, 2);
      let restartedPatchCalls = 0;
      const restartedReceiver = new ControlledRepositoryToolsV02({
        guardCapability: makeReadGuard(baseCtx, killed.patchedRevision),
        fsPort,
        limits: { maxExcerptBytes: 4096, maxResultCount: 16 },
        expectedRevisionDigest: () => manager.getCanonicalRevision(baseCtx.workspaceId) ?? killed.patchedRevision,
        provenance: 'mock',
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
      });
      if (mode === 'complete') {
        assert.equal((await restartedReceiver.recoverPatchOutcome(killed.attemptId)).outcome, 'settled');
        await assert.rejects(restartedReceiver.recoverPatchOutcome(killed.attemptId), /PATCH_RECOVERY_NOT_FOUND/);
      } else {
        await assert.rejects(restartedReceiver.recoverPatchOutcome(killed.attemptId), /PATCH_RECOVERY_EVIDENCE_MISSING/);
        assert.equal((await restartedPort.readOpenOutcome(killed.attemptId))?.status, 'uncertain');
        assert.deepEqual((await restartedPort.loadTask(baseCtx.taskId))?.budgetLedgers, beforeTask.budgetLedgers);
      }
      assert.equal(restartedPatchCalls, 0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('C19 unchanged post-image after death before effect retains uncertainty and accounting on every retry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'uc04-c19-noop-'));
  try {
    const storeDir = join(root, 'store');
    const repoDir = join(root, 'repo');
    mkdirSync(join(repoDir, 'src'), { recursive: true });
    writeFileSync(join(repoDir, 'src/calculator.py'), 'def fix():\n    return 1\n', 'utf8');
    const fsPort = new WorkspaceFilesystemPort({ root: repoDir, provenance: 'real' });
    const initialRev = await fsPort.getCurrentRevisionDigest();
    const context = createTestRepositoryAdmissionContextV02({
      canonicalRevision: initialRev,
      action: {
        actionId: 'act-patch-noop',
        kind: 'apply_patch',
        targetPaths: ['src/calculator.py'],
        baseRevisionDigest: initialRev,
        patchContent: '--- a/src/calculator.py\n+++ b/src/calculator.py\n@@ -1,2 +1,2 @@\n def fix():\n-    return 1\n+    return 1\n',
      },
    });
    const killed = runKilledPatchPhase({ storeDir, repoDir, initialRev, context, publishEvidence: false, killBeforeEffect: true });
    assert.equal(killed.patchedRevision, initialRev);
    const store = new DurableStore(storeDir);
    await store.init();
    const port = new DurableStatePortV02({ store, taskId: context.taskId });
    const intent = await port.readPatchRecoveryIntent(killed.attemptId);
    assert.ok(intent);
    assert.equal(intent.expectedRevision, initialRev);
    const before = await port.loadTask(context.taskId);
    const receiver = new ControlledRepositoryToolsV02({
      guardCapability: makeReadGuard(context, initialRev),
      fsPort,
      limits: { maxExcerptBytes: 4096, maxResultCount: 16 },
      expectedRevisionDigest: () => initialRev,
      provenance: 'mock',
      workspaceRoot: repoDir,
      statePort: port,
      taskControl: { getJournalSnapshot: () => port.getJournalSnapshot(context.taskId) },
      workspaceManager: makeWorkspaceManager(context.workspaceId, initialRev, 2),
      patchRecoveryHandoff: createDurablePatchRecoveryHandoff(port),
      patchReceiver: async () => {
        assert.fail('Recovery must not replay an effect');
      },
    });
    for (let retry = 0; retry < 2; retry += 1) {
      await assert.rejects(receiver.recoverPatchOutcome(killed.attemptId), /PATCH_RECOVERY_EVIDENCE_MISSING/);
      assert.equal((await port.readOpenOutcome(killed.attemptId))?.status, 'uncertain');
      assert.equal(await port.readRecoveryEvidence(context.taskId, intent.outcome.receiptId), null);
      assert.deepEqual(await port.loadTask(context.taskId), before);
      const journal = port.getJournalSnapshot(context.taskId) as { mode: string; activeClaimId: string; claims: unknown[]; attempts: unknown[]; fenceProofs: unknown[] };
      assert.equal(journal.mode, 'paused');
      assert.equal(journal.activeClaimId, intent.claim.claimId);
      assert.equal(journal.claims.length, 1);
      assert.equal(journal.attempts.length, 1);
      assert.equal(journal.fenceProofs.length, 1);
    }
    // A prior version could have persisted this inferred proof; preparation must not reuse it.
    const accountingEvidenceRefs = [{ reference: 'legacy-noop-accounting', digest: computeCanonicalSha256(before?.budgetLedgers) }];
    const effectDigest = computeCanonicalSha256({
      schemaVersion: 'uc03-observed-patch-recovery/0.2-draft',
      predecessorReceiptId: intent.outcome.receiptId,
      effectConfirmation: true,
      observedRevisionDigest: initialRev,
      invalidatedEvidence: [],
      accountingEvidenceRefs,
    });
    assert.equal(
      await port.publishRecoveryEvidence(context.taskId, {
        predecessorReceiptId: intent.outcome.receiptId,
        effectEvidenceRef: { reference: `patch-effect-${killed.attemptId}`, digest: effectDigest },
        accountingEvidenceRefs,
        observedRevisionDigest: initialRev,
        invalidatedEvidence: [],
      }),
      true,
    );
    await assert.rejects(createDurablePatchRecoveryHandoff(port).prepare(intent), /PATCH_RECOVERY_EVIDENCE_MISSING/);
    await assert.rejects(receiver.recoverPatchOutcome(killed.attemptId), /PATCH_RECOVERY_EVIDENCE_MISSING/);
    assert.equal((await port.readOpenOutcome(killed.attemptId))?.status, 'uncertain');
    assert.deepEqual(await port.loadTask(context.taskId), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('C19 drift during recovery awaits and cached receipt retries is refused before owner settlement', async () => {
  for (const phase of ['restore', 'prepare', 'cached-retry'] as const) {
    const root = mkdtempSync(join(tmpdir(), `uc04-c19-await-${phase}-`));
    try {
      const storeDir = join(root, 'store');
      const repoDir = join(root, 'repo');
      mkdirSync(join(repoDir, 'src'), { recursive: true });
      writeFileSync(join(repoDir, 'src/calculator.py'), 'def fix():\n    return 1\n', 'utf8');
      const fsPort = new WorkspaceFilesystemPort({ root: repoDir, provenance: 'real' });
      const initialRev = await fsPort.getCurrentRevisionDigest();
      const context = createTestRepositoryAdmissionContextV02({
        canonicalRevision: initialRev,
        action: {
          actionId: 'act-patch-drift',
          kind: 'apply_patch',
          targetPaths: ['src/calculator.py'],
          baseRevisionDigest: initialRev,
          patchContent: '--- a/src/calculator.py\n+++ b/src/calculator.py\n@@ -1,2 +1,2 @@\n def fix():\n-    return 1\n+    return 42\n',
        },
      });
      const killed = runKilledPatchPhase({ storeDir, repoDir, initialRev, context, publishEvidence: false, killBeforeOutcome: 'complete' });
      const store = new DurableStore(storeDir);
      await store.init();
      const port = new DurableStatePortV02({ store, taskId: context.taskId });
      const before = await port.loadTask(context.taskId);
      const recovery = createDurablePatchRecoveryHandoff(port);
      const drift = () => writeFileSync(join(repoDir, 'src/drift.py'), 'changed = True\n');
      let ownerCalls = 0;
      const reconcile = port.reconcileUncertain.bind(port);
      port.reconcileUncertain = async (...args) => {
        ownerCalls += 1;
        if (phase === 'cached-retry' && ownerCalls === 1) throw new Error('OWNER_REPLY_UNAVAILABLE');
        return reconcile(...args);
      };
      const receiver = new ControlledRepositoryToolsV02({
        guardCapability: makeReadGuard(context, killed.patchedRevision),
        fsPort,
        limits: { maxExcerptBytes: 4096, maxResultCount: 16 },
        expectedRevisionDigest: () => killed.patchedRevision,
        provenance: 'mock',
        workspaceRoot: repoDir,
        statePort: port,
        taskControl: { getJournalSnapshot: () => port.getJournalSnapshot(context.taskId) },
        workspaceManager: makeWorkspaceManager(context.workspaceId, killed.patchedRevision, 2),
        patchRecoveryHandoff: {
          ...recovery,
          async restoreIntent(...args) {
            assert.ok(recovery.restoreIntent);
            await recovery.restoreIntent(...args);
            if (phase === 'restore') drift();
          },
          async prepare(request) {
            const prepared = await recovery.prepare(request);
            if (phase === 'prepare') drift();
            return prepared;
          },
        },
        patchReceiver: async () => {
          assert.fail('Recovery must not replay an effect');
        },
        onSettledPatch: async () => {
          assert.fail('Drift must be refused before settlement or mirror');
        },
      });
      if (phase === 'cached-retry') {
        await assert.rejects(receiver.recoverPatchOutcome(killed.attemptId), /OWNER_REPLY_UNAVAILABLE/);
        drift();
      }
      for (let retry = 0; retry < 2; retry += 1) {
        await assert.rejects(receiver.recoverPatchOutcome(killed.attemptId), /PATCH_RECOVERY_REVISION_DRIFT/);
        assert.equal((await port.readOpenOutcome(killed.attemptId))?.status, 'uncertain');
        assert.deepEqual(await port.loadTask(context.taskId), before);
        assert.equal(ownerCalls, phase === 'cached-retry' ? 1 : 0);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('C19 task-bound intent isolation and post-evidence workspace drift fail closed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'uc04-c19-post-evidence-drift-'));
  const storeDir = join(root, 'store');
  const repoDir = join(root, 'repo');
  mkdirSync(join(repoDir, 'src'), { recursive: true });
  writeFileSync(join(repoDir, 'src/calculator.py'), 'def fix():\n    return 1\n', 'utf8');
  writeFileSync(join(repoDir, 'src/unrelated.py'), 'drift = False\n', 'utf8');
  const fsPort = new WorkspaceFilesystemPort({ root: repoDir, provenance: 'real' });
  const initialRev = await fsPort.getCurrentRevisionDigest();
  const baseCtx = createTestRepositoryAdmissionContextV02({
    canonicalRevision: initialRev,
    action: {
      actionId: 'act-patch-001',
      kind: 'apply_patch',
      patchContent: '--- a/src/calculator.py\n+++ b/src/calculator.py\n@@ -1,2 +1,2 @@\n def fix():\n-    return 1\n+    return 42\n',
      targetPaths: ['src/calculator.py'],
      baseRevisionDigest: initialRev,
    },
  });
  try {
    const killed = runKilledPatchPhase({ storeDir, repoDir, initialRev, context: baseCtx, publishEvidence: false, killBeforeOutcome: 'complete' });
    const store = new DurableStore(storeDir);
    await store.init();
    const initialControl = { controlVersion: baseCtx.expectedControlVersion, epoch: baseCtx.expectedEpoch, activeAuthorityRef: baseCtx.policyAuthorityRef };
    const foreignPort = new DurableStatePortV02({ store, taskId: 'task-foreign-other', initialControl });
    assert.equal(await createDurablePatchRecoveryHandoff(foreignPort).readIntent?.(killed.attemptId), null);

    const restartedPort = new DurableStatePortV02({ store, taskId: baseCtx.taskId, initialControl });
    const firstIntent = await createDurablePatchRecoveryHandoff(restartedPort).readIntent?.(killed.attemptId);
    assert.ok(firstIntent);
    await restartedPort.recordOutcome(firstIntent.outcome);
    await restartedPort.setTaskControl(baseCtx.taskId, 'paused', `pause-${firstIntent.claim.claimId}`);
    await restartedPort.fenceAttemptRecipient(firstIntent.claim.claimId, firstIntent.attempt.executorIdentity);
    const accountingEvidenceRefs = [
      { reference: `patch-acct-${firstIntent.attempt.attemptId}`, digest: computeCanonicalSha256({ claimId: firstIntent.claim.claimId, attemptId: firstIntent.attempt.attemptId }) },
    ];
    const effectDigest = computeCanonicalSha256({
      schemaVersion: 'uc03-observed-patch-recovery/0.2-draft',
      predecessorReceiptId: firstIntent.outcome.receiptId,
      effectConfirmation: true,
      observedRevisionDigest: killed.patchedRevision,
      invalidatedEvidence: [],
      accountingEvidenceRefs,
    });
    assert.equal(
      await restartedPort.publishRecoveryEvidence(baseCtx.taskId, {
        predecessorReceiptId: firstIntent.outcome.receiptId,
        effectEvidenceRef: { reference: `patch-effect-${firstIntent.attempt.attemptId}`, digest: effectDigest },
        accountingEvidenceRefs,
        observedRevisionDigest: killed.patchedRevision,
        invalidatedEvidence: [],
      }),
      true,
    );

    // Workspace mutates after recovery evidence was published but before settlement ran.
    writeFileSync(join(repoDir, 'src/unrelated.py'), 'drift = True\n', 'utf8');
    const driftedRev = await fsPort.getCurrentRevisionDigest();
    const manager = makeWorkspaceManager(baseCtx.workspaceId, driftedRev, 2);
    const restartedReceiver = new ControlledRepositoryToolsV02({
      guardCapability: makeReadGuard(baseCtx, driftedRev),
      fsPort,
      limits: { maxExcerptBytes: 4096, maxResultCount: 16 },
      expectedRevisionDigest: () => manager.getCanonicalRevision(baseCtx.workspaceId) ?? driftedRev,
      provenance: 'mock',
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
        throw new Error('PATCH_MUST_NOT_RERUN_ON_DRIFT');
      },
    });
    const beforeTask = await restartedPort.loadTask(baseCtx.taskId);
    await assert.rejects(restartedReceiver.recoverPatchOutcome(killed.attemptId), /PATCH_RECOVERY_EVIDENCE_MISSING/);
    assert.equal((await restartedPort.readOpenOutcome(killed.attemptId))?.status, 'uncertain');
    assert.deepEqual((await restartedPort.loadTask(baseCtx.taskId))?.budgetLedgers, beforeTask?.budgetLedgers);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
