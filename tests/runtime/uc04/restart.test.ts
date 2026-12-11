import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

describe('UC-04: Durable Foundation Process Restart & Crash Recovery (T012)', () => {
  let tempDir: string;
  const childScript = fileURLToPath(new URL(import.meta.url.endsWith('.js') ? '../support/uc04/restart-child.js' : '../support/uc04/restart-child.ts', import.meta.url));

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'slop-restart-test-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  const spawnKillAndWait = async (storeDir: string, taskId: string, command: string, expectedStatus: string): Promise<number> => {
    const crashing = spawn(process.execPath, [childScript, '--store-dir', storeDir, '--task-id', taskId, '--command', command]);
    const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      crashing.once('error', reject);
      crashing.once('close', (code, signal) => resolve({ code, signal }));
    });
    const acknowledged = new Promise<{ pid: number; status: string }>((resolve, reject) => {
      let output = '';
      crashing.stdout.on('data', (chunk: Buffer) => {
        output += chunk.toString();
        const lineEnd = output.indexOf('\n');
        if (lineEnd !== -1) resolve(JSON.parse(output.slice(0, lineEnd)) as { pid: number; status: string });
      });
      crashing.once('error', reject);
      crashing.once('close', () => reject(new Error(`Runtime exited before acknowledgement for ${command}`)));
    });
    try {
      const ack = await acknowledged;
      assert.equal(ack.status, expectedStatus);
      crashing.kill('SIGKILL');
      const termination = await closed;
      assert.equal(termination.signal, 'SIGKILL', `Parent must force-kill ${command}`);
      return ack.pid;
    } finally {
      crashing.kill('SIGKILL');
      await closed;
    }
  };

  const runChild = (storeDir: string, taskId: string, command: string): Record<string, unknown> => {
    const res = spawnSync(process.execPath, [childScript, '--store-dir', storeDir, '--task-id', taskId, '--command', command], { encoding: 'utf8' });
    assert.equal(res.status, 0, `${command} failed: ${res.stderr}`);
    return JSON.parse(res.stdout.trim()) as Record<string, unknown>;
  };

  it('proves state durability and safe progress resumption across distinct process lifecycles', async () => {
    const taskId = 'task-restart-t012';

    // 1. Process 1: Initialize Task
    const initRes = spawnSync(process.execPath, [childScript, '--store-dir', tempDir, '--task-id', taskId, '--command', 'init'], { encoding: 'utf8' });
    assert.equal(initRes.status, 0, `Init failed: ${initRes.stderr}`);
    const initOut = JSON.parse(initRes.stdout.trim());
    assert.equal(initOut.status, 'INIT_OK');
    const pid1 = initOut.pid;

    // 2. Process 2: Execute Step 1
    const step1Res = spawnSync(process.execPath, [childScript, '--store-dir', tempDir, '--task-id', taskId, '--command', 'step1'], { encoding: 'utf8' });
    assert.equal(step1Res.status, 0, `Step 1 failed: ${step1Res.stderr}`);
    const step1Out = JSON.parse(step1Res.stdout.trim());
    assert.equal(step1Out.status, 'STEP1_OK');
    const pid2 = step1Out.pid;

    // The parent observes the committed failpoint before terminating the old runtime.
    const crashing = spawn(process.execPath, [childScript, '--store-dir', tempDir, '--task-id', taskId, '--command', 'crash-on-step2']);
    const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      crashing.once('error', reject);
      crashing.once('close', (code, signal) => resolve({ code, signal }));
    });
    const acknowledged = new Promise<{ pid: number; status: string }>((resolve, reject) => {
      let output = '';
      crashing.stdout.on('data', (chunk: Buffer) => {
        output += chunk.toString();
        const lineEnd = output.indexOf('\n');
        if (lineEnd !== -1) resolve(JSON.parse(output.slice(0, lineEnd)) as { pid: number; status: string });
      });
      crashing.once('error', reject);
      crashing.once('close', () => reject(new Error('Runtime exited before its failpoint acknowledgement')));
    });
    let pid3: number;
    try {
      const crashOut = await acknowledged;
      assert.equal(crashOut.status, 'CRASHING_BEFORE_SETTLE');
      pid3 = crashOut.pid;
      crashing.kill('SIGKILL');
      const termination = await closed;
      assert.equal(termination.signal, 'SIGKILL', 'Parent must force-kill the acknowledged runtime, not accept a voluntary exit code');
    } finally {
      crashing.kill('SIGKILL');
      await closed;
    }

    // 4. Process 4: Fresh Process Resumes and Completes Workflow
    const resumeRes = spawnSync(process.execPath, [childScript, '--store-dir', tempDir, '--task-id', taskId, '--command', 'resume'], { encoding: 'utf8' });
    assert.equal(resumeRes.status, 0, `Resume failed: ${resumeRes.stderr}`);
    const resumeOut = JSON.parse(resumeRes.stdout.trim());
    assert.equal(resumeOut.status, 'RESUME_COMPLETED_OK');
    assert.equal(resumeOut.finalStatus, 'completed');
    assert.equal(resumeOut.consumedTokens, 2000); // 500 from step1 + 1000 conservative recovery + 500 rerun
    const pid4 = resumeOut.pid;

    // 5. CRITICAL: Prove each step ran in an independent OS process
    const pids = new Set([pid1, pid2, pid3, pid4]);
    assert.equal(pids.size, 4, 'All 4 operations must run in separate OS process lifecycles');

    // Verify all steps are done in final state
    const allDone = resumeOut.stepStatuses.every((s: { status: string }) => s.status === 'done');
    assert.equal(allDone, true);
  });

  it('executes comparable two-run foundation restart matrix across R01-R16 kill windows', async () => {
    const executeCatalogRun = async (runSuffix: string) => {
      const runDir = await mkdtemp(join(tmpdir(), `slop-t012-${runSuffix}-`));
      try {
        // R04 confirmed non-dispatch across SIGKILL
        const tNonDispatch = `task-nondispatch-${runSuffix}`;
        runChild(runDir, tNonDispatch, 'init');
        runChild(runDir, tNonDispatch, 'step1');
        const pidKillNonDisp = await spawnKillAndWait(runDir, tNonDispatch, 'crash-on-step2', 'CRASHING_BEFORE_SETTLE');
        const nonDispOut = runChild(runDir, tNonDispatch, 'resume-non-dispatch');
        assert.notEqual(nonDispOut['pid'], pidKillNonDisp);
        assert.equal(nonDispOut['consumedTokens'], 500);
        assert.equal(nonDispOut['pendingReservations'], 0);

        // R09 workspace drift across restart
        const tDrift = `task-drift-${runSuffix}`;
        runChild(runDir, tDrift, 'init');
        runChild(runDir, tDrift, 'step1');
        const driftOut = runChild(runDir, tDrift, 'resume-drift');
        assert.equal(driftOut['driftDetected'], true);
        assert.equal(driftOut['step1Status'], 'done');

        // R06-R08 deliberate pause across SIGKILL
        const tPause = `task-pause-${runSuffix}`;
        const pidKillPause = await spawnKillAndWait(runDir, tPause, 'crash-during-pause', 'CRASHING_WHILE_PAUSED');
        const pauseOut = runChild(runDir, tPause, 'verify-pause-and-resume');
        assert.notEqual(pauseOut['pid'], pidKillPause);
        assert.equal(pauseOut['stayedPaused'], true);
        assert.equal(pauseOut['resumedStatus'], 'running');

        // R10-R11 replan cap & budget exhaustion across SIGKILL
        const tBudget = `task-budget-${runSuffix}`;
        const pidKillBudget = await spawnKillAndWait(runDir, tBudget, 'crash-replan-budget', 'CRASHING_AT_REPLAN_CAP');
        const budgetOut = runChild(runDir, tBudget, 'verify-replan-budget');
        assert.notEqual(budgetOut['pid'], pidKillBudget);
        assert.equal(budgetOut['replanCount'], 3);
        assert.equal(budgetOut['overBudgetDenied'], true);

        // R12/R14/R15 compaction validation across SIGKILL
        const tCompact = `task-compact-${runSuffix}`;
        const pidKillCompact = await spawnKillAndWait(runDir, tCompact, 'compact-and-crash', 'CRASHING_AFTER_COMPACT');
        const compactOut = runChild(runDir, tCompact, 'verify-compact-restore');
        assert.notEqual(compactOut['pid'], pidKillCompact);
        assert.equal(compactOut['valid'], true);
        assert.equal(Array.isArray(compactOut['completedWork']), true);
        assert.equal((compactOut['completedWork'] as unknown[]).length, 1);

        // R13 corrupt checkpoint refusal across SIGKILL
        const tCorrupt = `task-corrupt-${runSuffix}`;
        const pidKillCorrupt = await spawnKillAndWait(runDir, tCorrupt, 'corrupt-checkpoint-crash', 'CRASHING_WITH_CORRUPT_CP');
        const corruptOut = runChild(runDir, tCorrupt, 'verify-corrupt-refused');
        assert.notEqual(corruptOut['pid'], pidKillCorrupt);
        assert.equal(corruptOut['denied'], true);

        return {
          nonDispatchConsumed: nonDispOut['consumedTokens'],
          driftDetected: driftOut['driftDetected'],
          pauseStayedPaused: pauseOut['stayedPaused'],
          replanCount: budgetOut['replanCount'],
          overBudgetDenied: budgetOut['overBudgetDenied'],
          compactValid: compactOut['valid'],
          corruptDenied: corruptOut['denied'],
        };
      } finally {
        await rm(runDir, { recursive: true, force: true });
      }
    };

    const run1 = await executeCatalogRun('r1');
    const run2 = await executeCatalogRun('r2');
    assert.deepEqual(run1, run2, 'Two comparable foundation restart runs must yield identical case outcomes');
  });
});
