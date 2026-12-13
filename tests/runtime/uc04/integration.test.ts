import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { DurableStore } from '../../../src/persistence/store.ts';
import { DurableApprovalStore } from '../../../src/persistence/adapters/approval-store-adapter.ts';
import { DurableStatePortV02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import { seedStatePortV02 } from '../fixtures/state-port-v02-seed.ts';
import { reconcileAndResume } from '../../../src/persistence/recovery.ts';
import { pauseTask, resumeTask } from '../../../src/persistence/task-control.ts';
import { createTestAdmissionTaskStateV02, createTestRepositoryCommandAdmissionContextV02 } from '../support/uc03/state-fixtures.ts';
import { FeatureWorkflowEngine } from '../support/uc04/workflow-engine.ts';
import { UC04_SCHEMA_VERSION, type TaskState, type WorkspaceBaseline, type ApprovalRequestBinding } from '../../../src/persistence/contracts.ts';
import type { ApprovalRequestRecord, DecisionEvent } from '../../../src/contracts/approvals/contracts.ts';

if (!process.env['UC04_T013_CHILD_MODE']) {
  describe('UC-04: Multi-Step Workflow & Crash Recovery Simulation (Level 1, local controlled)', () => {
    let tempDir: string;
    let store: DurableStore;

    const baseline: WorkspaceBaseline = {
      commitHash: 'commit-e2e-11111111111111111111111111111111',
      branch: 'feat/e2e',
      isClean: true,
      trackedFilesHash: 'hash-baseline',
    };

    const initialTask: TaskState = {
      schemaVersion: UC04_SCHEMA_VERSION,
      taskId: 'task-e2e-01',
      runId: 'run-1',
      repositoryId: 'repo-01',
      workspaceId: 'ws-01',
      taskType: 'feature',
      goal: 'Build multi-step feature with crash and resume',
      acceptanceCriteria: ['All 3 steps pass', 'Zero duplicate work'],
      constraints: ['No unconstrained shell'],
      plan: [
        { id: 'step-1', title: 'Write interfaces', description: 'Types and contracts', status: 'todo', predecessorIds: [] },
        { id: 'step-2', title: 'Implement logic', description: 'Core algorithm', status: 'todo', predecessorIds: ['step-1'] },
        { id: 'step-3', title: 'Verify and delivery', description: 'Run test suite', status: 'todo', predecessorIds: ['step-2'] },
      ],
      currentStepIndex: 0,
      changedFiles: [],
      openRisks: [],
      nextAction: 'Start step-1',
      status: 'pending',
      stateVersion: 1,
      budgetLedgers: [
        {
          scope: 'task',
          kind: 'tokens',
          limit: 50000,
          consumed: 0,
          reservations: [],
          configurationId: 'cfg-default',
          version: 1,
        },
        {
          scope: 'task',
          kind: 'cost',
          limit: 10.0,
          consumed: 0,
          reservations: [],
          configurationId: 'cfg-default',
          version: 1,
        },
      ],
      workspaceBaseline: baseline,
    };

    beforeEach(async () => {
      tempDir = await mkdtemp(join(tmpdir(), 'slop-e2e-test-'));
      store = new DurableStore(tempDir);
    });

    afterEach(async () => {
      await rm(tempDir, { recursive: true, force: true });
    });

    it('runs step 1, survives simulated crash, and resumes step 2 & 3 without duplicate execution', async () => {
      const engine1 = new FeatureWorkflowEngine(store);
      await engine1.initTask(initialTask);

      const executedSteps: string[] = [];

      // Phase 1: Engine 1 starts task, completes step 1, then crashes before step 2
      try {
        await engine1.executeWorkflow(
          initialTask.taskId,
          async step => {
            executedSteps.push(step.id);
            if (step.id === 'step-1') {
              return {
                changedFiles: ['src/types.ts'],
                usage: { inputTokens: 500, outputTokens: 200, costUsd: 0.05 },
              };
            }
            if (step.id === 'step-2') {
              const crash = new Error('SIMULATED CRASH (SIGKILL)');
              (crash as unknown as { isAbruptCrash: boolean }).isAbruptCrash = true;
              throw crash;
            }
            return {};
          },
          { gitInspector: async () => ({ ...baseline }) },
        );
      } catch {
        // simulated crash
      }

      assert.deepEqual(executedSteps, ['step-1', 'step-2']);

      // Inspect checkpoint on disk after crash
      const checkpointAfterCrash = await store.loadLatestCheckpoint(initialTask.taskId);
      assert.ok(checkpointAfterCrash);
      assert.equal(checkpointAfterCrash.state.plan[0]?.status, 'done');
      assert.equal(checkpointAfterCrash.state.plan[1]?.status, 'doing');

      // Phase 2: Start a brand-new engine instance (representing process restart)
      const engine2 = new FeatureWorkflowEngine(new DurableStore(tempDir));
      const resumedSteps: string[] = [];

      const finalState = await engine2.executeWorkflow(
        initialTask.taskId,
        async step => {
          resumedSteps.push(step.id);
          if (step.id === 'step-2') {
            return {
              changedFiles: ['src/logic.ts'],
              usage: { inputTokens: 1000, outputTokens: 500, costUsd: 0.1 },
            };
          }
          if (step.id === 'step-3') {
            return {
              changedFiles: ['tests/logic.test.ts'],
              verificationRef: 'pytest-pass',
              usage: { inputTokens: 800, outputTokens: 300, costUsd: 0.08 },
            };
          }
          return {};
        },
        {
          gitInspector: async () => ({ ...baseline }),
          verification: async () => ({
            status: 'verified',
            evidenceRefs: ['tests:all'],
            checkedAt: new Date().toISOString(),
          }),
        },
      );

      // CRITICAL ASSERTION: Step 1 was NEVER re-executed!
      assert.deepEqual(resumedSteps, ['step-2', 'step-3']);
      assert.equal(finalState.status, 'completed');
      assert.equal(
        finalState.plan.every(s => s.status === 'done'),
        true,
      );
      assert.deepEqual(finalState.changedFiles, ['src/types.ts', 'src/logic.ts', 'tests/logic.test.ts']);

      // Verify cumulative budget accounting across restarts
      const tokenLedger = finalState.budgetLedgers.find(l => l.kind === 'tokens');
      assert.ok(tokenLedger);
      // 700 (step 1) + 1500 (step 2) + 1100 (step 3) = 3300 consumed
      assert.equal(tokenLedger.consumed, 3300);
    });

    it('pauses for human approval during multi-step flow, persists state, and resumes to completion after approval', async () => {
      const engine = new FeatureWorkflowEngine(store);
      await engine.initTask(initialTask);

      const approvalReq: ApprovalRequestBinding = {
        requestId: 'app-req-mig',
        actionType: 'database_migration',
        targetFiles: ['migrations/001.sql'],
        normalizedActionDigest: 'sha256-migration-action',
        repoCommit: baseline.commitHash,
        policyVersion: 'v1.0.0',
        createdAt: new Date().toISOString(),
      };

      // Run until Step 2 demands approval
      const pausedState = await engine.executeWorkflow(
        initialTask.taskId,
        async step => {
          if (step.id === 'step-1') {
            return { changedFiles: ['src/types.ts'] };
          }
          if (step.id === 'step-2') {
            return { requiresApproval: approvalReq };
          }
          return {};
        },
        { gitInspector: async () => ({ ...baseline }) },
      );

      assert.equal(pausedState.status, 'waiting_approval');
      assert.equal(pausedState.pendingApproval?.requestId, 'app-req-mig');

      // Simulate Human approves the action
      await engine.resumeWithApproval(
        initialTask.taskId,
        {
          requestId: 'app-req-mig',
          decision: 'approved',
          approvedBy: 'senior-architect',
        },
        {
          currentCommit: baseline.commitHash,
          policyVersion: 'v1.0.0',
        },
      );

      // Continue workflow
      const finishedState = await engine.executeWorkflow(
        initialTask.taskId,
        async step => {
          if (step.id === 'step-2') {
            return { changedFiles: ['migrations/001.sql'] };
          }
          if (step.id === 'step-3') {
            return { verificationRef: 'tests-ok' };
          }
          return {};
        },
        {
          gitInspector: async () => ({ ...baseline }),
          verification: async () => ({
            status: 'verified',
            evidenceRefs: ['tests:all'],
            checkedAt: new Date().toISOString(),
          }),
        },
      );

      assert.equal(finishedState.status, 'completed');
      assert.equal(finishedState.plan[1]?.status, 'done');
      assert.equal(finishedState.plan[2]?.status, 'done');
    });

    it('recovers DurableStatePortV02 authority, pending budget reservation, and deliberate pause across real SIGKILL', async () => {
      const childMode = process.env['UC04_T013_CHILD_MODE'];
      if (childMode) return;

      const dir = await mkdtemp(join(tmpdir(), 'uc04-t013-sigkill-'));
      try {
        const crashing = spawn(process.execPath, [import.meta.filename], {
          env: { ...process.env, UC04_T013_CHILD_MODE: 'init-pause-reserve-and-wait', UC04_T013_DIR: dir },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
          crashing.once('error', reject);
          crashing.once('close', (code, signal) => resolve({ code, signal }));
        });
        const ready = new Promise<{ pid: number; status: string }>((resolve, reject) => {
          let buf = '';
          crashing.stdout.on('data', (chunk: Buffer) => {
            buf += chunk.toString();
            const idx = buf.indexOf('\n');
            if (idx !== -1) resolve(JSON.parse(buf.slice(0, idx)) as { pid: number; status: string });
          });
          crashing.once('error', reject);
          crashing.once('close', () => reject(new Error('Child exited before T013 ready signal')));
        });
        let pid1: number;
        try {
          const ack = await ready;
          assert.equal(ack.status, 'T013_CRASH_READY');
          pid1 = ack.pid;
          crashing.kill('SIGKILL');
          const term = await closed;
          assert.equal(term.signal, 'SIGKILL');
        } finally {
          crashing.kill('SIGKILL');
          await closed;
        }

        const recover = spawnSync(process.execPath, [import.meta.filename], {
          env: { ...process.env, UC04_T013_CHILD_MODE: 'verify-and-settle', UC04_T013_DIR: dir },
          encoding: 'utf8',
        });
        assert.equal(recover.status, 0, `T013 recovery failed: ${recover.stderr}`);
        const out = JSON.parse(recover.stdout.trim()) as {
          pid: number;
          status: string;
          taskLoaded: boolean;
          pauseActive: boolean;
          consumedAfterSettle: number;
          pendingAfterSettle: number;
        };
        assert.equal(out.status, 'T013_RECOVERED_OK');
        assert.notEqual(out.pid, pid1);
        assert.notEqual(out.pid, process.pid);
        assert.equal(out.taskLoaded, true);
        assert.equal(out.pauseActive, true);
        assert.equal(out.consumedAfterSettle, 800);
        assert.equal(out.pendingAfterSettle, 0);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    it('retains UC-05 DurableApprovalStore hold, UC-03 admission state, drift refusal, and budget across repeated SIGKILLs', async () => {
      const childMode = process.env['UC04_T013_CHILD_MODE'];
      if (childMode) return;

      const spawnAndKill = async (mode: string, dir: string): Promise<number> => {
        const child = spawn(process.execPath, [import.meta.filename], {
          env: { ...process.env, UC04_T013_CHILD_MODE: mode, UC04_T013_DIR: dir },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
          child.once('error', reject);
          child.once('close', (code, signal) => resolve({ code, signal }));
        });
        const ready = new Promise<{ pid: number; status: string }>((resolve, reject) => {
          let buf = '';
          child.stdout.on('data', (chunk: Buffer) => {
            buf += chunk.toString();
            const idx = buf.indexOf('\n');
            if (idx !== -1) resolve(JSON.parse(buf.slice(0, idx)) as { pid: number; status: string });
          });
          child.once('error', reject);
          child.once('close', () => reject(new Error(`Child exited before ready signal in mode=${mode}`)));
        });
        try {
          const ack = await ready;
          assert.equal(ack.status, 'T013_CRASH_READY');
          child.kill('SIGKILL');
          const term = await closed;
          assert.equal(term.signal, 'SIGKILL');
          return ack.pid;
        } finally {
          child.kill('SIGKILL');
          await closed;
        }
      };

      const dir = await mkdtemp(join(tmpdir(), 'uc04-t013-repeated-kill-'));
      try {
        const pid1 = await spawnAndKill('uc05-kill1-init', dir);
        const pid2 = await spawnAndKill('uc05-kill2-resolve', dir);
        assert.notEqual(pid1, pid2);

        const verify = spawnSync(process.execPath, [import.meta.filename], {
          env: { ...process.env, UC04_T013_CHILD_MODE: 'uc05-kill3-verify', UC04_T013_DIR: dir },
          encoding: 'utf8',
        });
        assert.equal(verify.status, 0, `T013 repeated-kill verification failed: ${verify.stderr}`);
        const out = JSON.parse(verify.stdout.trim()) as {
          pid: number;
          status: string;
          approvalMode: string;
          driftRejected: boolean;
          consumedAfterSettle: number;
          pendingAfterSettle: number;
        };
        assert.equal(out.status, 'T013_REPEATED_OK');
        assert.notEqual(out.pid, pid1);
        assert.notEqual(out.pid, pid2);
        assert.notEqual(out.pid, process.pid);
        assert.equal(out.approvalMode, 'runnable');
        assert.equal(out.driftRejected, true);
        assert.equal(out.consumedAfterSettle, 800);
        assert.equal(out.pendingAfterSettle, 0);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  });
} else {
  const mode = process.env['UC04_T013_CHILD_MODE'];
  const dir = process.env['UC04_T013_DIR'] ?? '';
  const ctx = createTestRepositoryCommandAdmissionContextV02();
  const taskId = ctx.taskId;
  const store = new DurableStore(dir);
  const port = new DurableStatePortV02({
    store,
    taskId,
    approvalStorageDir: join(dir, 'approvals'),
    initialControl: { controlVersion: ctx.expectedControlVersion, epoch: ctx.expectedEpoch, activeAuthorityRef: ctx.policyAuthorityRef },
  });

  if (mode === 'init-pause-reserve-and-wait') {
    await store.init();
    const task = createTestAdmissionTaskStateV02(ctx);
    await seedStatePortV02(store, taskId, [{ record: { kind: 'task' }, value: task }]);
    await port.checkpoint(task);
    await store.saveBudgetJournal({
      schemaVersion: UC04_SCHEMA_VERSION,
      taskId,
      runId: task.runId,
      ledgers: [
        {
          scope: 'task',
          kind: 'tokens',
          limit: 10000,
          consumed: 200,
          reservations: [{ reservationId: 'res-t013', keyedId: 'req-t013', amount: 600 }],
          configurationId: 'cfg-t013',
          version: 1,
        },
      ],
      replanCount: 0,
      updatedAt: new Date().toISOString(),
    });
    await pauseTask(store, { taskId, expectedRevision: 1, pauseKey: 'pause-t013', operatorRef: 'op-t013', reason: 'approval hold' });
    console.log(JSON.stringify({ pid: process.pid, status: 'T013_CRASH_READY' }));
    await new Promise<never>(() => {
      setInterval(() => undefined, 1000);
    });
  } else if (mode === 'verify-and-settle') {
    const loadedTask = await port.loadTask(taskId);
    const pauseRec = await store.loadPauseRecord(taskId);
    const pauseActive = pauseRec?.active === true;
    await resumeTask(store, { taskId, expectedRevision: pauseRec?.revision ?? 1, resumeKey: 'resume-t013', operatorRef: 'op-t013' });
    const settled = await store.mutateBudgetJournal(taskId, journal => {
      if (!journal) throw new Error('Missing journal');
      const ledger = journal.ledgers[0];
      if (!ledger) throw new Error('Missing ledger');
      return {
        ...journal,
        ledgers: [{ ...ledger, consumed: ledger.consumed + 600, reservations: [], version: ledger.version + 1 }],
        updatedAt: new Date().toISOString(),
      };
    });
    const tokenLedger = settled.ledgers[0];
    console.log(
      JSON.stringify({
        pid: process.pid,
        status: 'T013_RECOVERED_OK',
        taskLoaded: loadedTask?.taskId === taskId,
        pauseActive,
        consumedAfterSettle: tokenLedger?.consumed ?? 0,
        pendingAfterSettle: tokenLedger?.reservations.length ?? -1,
      }),
    );
    process.exit(0);
  } else if (mode === 'uc05-kill1-init' || mode === 'uc05-kill2-resolve' || mode === 'uc05-kill3-verify') {
    const approvals = new DurableApprovalStore({ storageDir: join(dir, 'approvals'), durableStore: store, provenance: 'real' });
    const policy = {
      policyId: ctx.policyAuthorityRef.policyId,
      policyVersion: ctx.policyAuthorityRef.policyVersion,
      configId: ctx.policyAuthorityRef.configId,
      configVersion: ctx.policyAuthorityRef.configVersion,
    };
    const digest = `sha256:${'a'.repeat(64)}`;
    const task = createTestAdmissionTaskStateV02(ctx);
    const repoRev = digest;
    const request: ApprovalRequestRecord = {
      schemaVersion: 'uc05-approval/0.1-draft',
      decisionId: 'decision-t013-repeated',
      taskId,
      repositoryId: task.repositoryId,
      workspaceId: task.workspaceId,
      createdRunId: task.runId,
      continuationRef: 'continuation-t013',
      requestVersion: 1,
      ...policy,
      actionRef: 'action-t013',
      actionDigest: digest,
      presentationDigest: digest,
      createdAt: '2026-12-12T00:00:00.000Z',
      submissionKey: 't013-gate',
      binding: {
        decisionId: 'decision-t013-repeated',
        actionKind: 'action',
        normalizedActionDigest: digest,
        taskId,
        workspaceId: task.workspaceId,
        repositoryRevisionDigest: repoRev,
        policyId: policy.policyId,
        policyVersion: policy.policyVersion,
        status: 'pending',
      },
    };
    const createdEvent: DecisionEvent = {
      schemaVersion: 'uc05-approval/0.1-draft',
      eventId: 'event-t013-created',
      taskId,
      runId: task.runId,
      decisionId: request.decisionId,
      directionId: null,
      claimId: null,
      type: 'approval-request-created',
      outcome: 'pending',
      policyRef: policy,
      safeReasonCode: 'approval-requested',
      timestamp: request.createdAt,
    };

    if (mode === 'uc05-kill1-init') {
      await store.init();
      await port.transition(task, 0);
      await store.saveCheckpoint({
        schemaVersion: UC04_SCHEMA_VERSION,
        taskId,
        runId: task.runId,
        repositoryId: task.repositoryId,
        workspaceId: task.workspaceId,
        taskType: 'feature',
        goal: 'Cross-UC repeated SIGKILL recovery',
        acceptanceCriteria: ['Retain UC-05 approval and UC-03 admission state across kills'],
        constraints: ['No duplicate budget settlement'],
        plan: [{ id: 'step-1', title: 'Step 1', description: 'Work', status: 'doing', predecessorIds: [] }],
        currentStepIndex: 0,
        changedFiles: [],
        openRisks: [],
        nextAction: 'Resume after approval',
        status: 'running',
        stateVersion: 1,
        budgetLedgers: [
          {
            scope: 'task',
            kind: 'tokens',
            limit: 10000,
            consumed: 200,
            reservations: [{ reservationId: 'res-t013-rep', keyedId: 'req-t013-rep', amount: 600 }],
            configurationId: 'cfg-t013',
            version: 1,
          },
        ],
        workspaceBaseline: {
          commitHash: 'commit-t013-11111111111111111111111111111111',
          branch: 'feat/uc04-t013',
          isClean: true,
          trackedFilesHash: 'hash-t013',
        },
      });
      await store.saveBudgetJournal({
        schemaVersion: UC04_SCHEMA_VERSION,
        taskId,
        runId: task.runId,
        ledgers: [
          {
            scope: 'task',
            kind: 'tokens',
            limit: 10000,
            consumed: 200,
            reservations: [{ reservationId: 'res-t013-rep', keyedId: 'req-t013-rep', amount: 600 }],
            configurationId: 'cfg-t013',
            version: 1,
          },
        ],
        replanCount: 0,
        updatedAt: new Date().toISOString(),
      });
      const pending = approvals.createPendingAndPause({ request, event: createdEvent });
      if (pending.safe.outcome !== 'pending') throw new Error(`Expected pending, got ${JSON.stringify(pending.safe)}`);
      console.log(JSON.stringify({ pid: process.pid, status: 'T013_CRASH_READY' }));
      await new Promise<never>(() => {
        setInterval(() => undefined, 1000);
      });
    } else if (mode === 'uc05-kill2-resolve') {
      const ctrl = approvals.loadTaskControl(taskId);
      if (ctrl.value?.mode !== 'waiting') throw new Error(`Expected waiting control after kill 1, got ${ctrl.value?.mode}`);
      const operator = { actorId: 'operator-t013', channelRef: 'host-uc05-gate', provenance: 'real' as const };
      const resolved = approvals.resolvePending({
        expectedControlVersion: ctrl.value.version,
        expectedRequestVersion: 1,
        trustedOperator: operator,
        trustedResponse: {
          schemaVersion: 'uc05-approval/0.1-draft',
          decisionId: request.decisionId,
          responseKey: 'response-t013-rep',
          expectedRequestVersion: 1,
          operatorChannelRef: operator.channelRef,
          decision: 'approved',
          safeReasonCode: 'developer-approved',
          decidedAt: '2026-12-12T00:00:01.000Z',
          eventId: 'resolution-t013-rep',
        },
        event: {
          schemaVersion: 'uc05-approval/0.1-draft',
          eventId: 'resolution-t013-rep',
          taskId,
          runId: task.runId,
          decisionId: request.decisionId,
          directionId: null,
          claimId: null,
          type: 'human-resolution-recorded',
          outcome: 'ok',
          policyRef: policy,
          safeReasonCode: 'developer-approved',
          timestamp: '2026-12-12T00:00:01.000Z',
        },
      });
      if (resolved.safe.outcome !== 'ok') throw new Error(`Expected ok resolution, got ${resolved.safe.outcome}`);
      console.log(JSON.stringify({ pid: process.pid, status: 'T013_CRASH_READY' }));
      await new Promise<never>(() => {
        setInterval(() => undefined, 1000);
      });
    } else {
      const ctrl = approvals.loadTaskControl(taskId);
      const cp = await store.loadLatestCheckpoint(taskId);
      if (!cp) throw new Error('Expected checkpoint after repeated SIGKILLs');
      let driftRejected = false;
      try {
        await reconcileAndResume(taskId, store, {
          gitInspector: async () => ({ ...cp.state.workspaceBaseline, commitHash: '9'.repeat(40), isClean: false }),
        });
      } catch (err) {
        driftRejected = err instanceof Error && err.name === 'WorkspaceDriftError';
      }
      const settled = await store.mutateBudgetJournal(taskId, journal => {
        if (!journal) throw new Error('Missing journal');
        const ledger = journal.ledgers[0];
        if (!ledger) throw new Error('Missing ledger');
        return {
          ...journal,
          ledgers: [{ ...ledger, consumed: ledger.consumed + 600, reservations: [], version: ledger.version + 1 }],
          updatedAt: new Date().toISOString(),
        };
      });
      const tokenLedger = settled.ledgers[0];
      console.log(
        JSON.stringify({
          pid: process.pid,
          status: 'T013_REPEATED_OK',
          approvalMode: ctrl.value?.mode ?? 'unknown',
          driftRejected,
          consumedAfterSettle: tokenLedger?.consumed ?? 0,
          pendingAfterSettle: tokenLedger?.reservations.length ?? -1,
        }),
      );
      process.exit(0);
    }
  }
}
