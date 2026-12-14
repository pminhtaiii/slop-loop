/**
 * Partial T013 evidence: actual evidence-store process termination and discovery.
 * Observations/authority are controlled inputs. No provider, durable owner accounting
 * or pause/journal recovery is exercised, so this does not establish R18/SC-006.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { computeCanonicalSha256 as hash } from '../../../src/contracts/foundation/uc03.ts';
import type { PersistReviewObservationRequestV1, ReviewAuthorityV1, ReviewObservationV1 } from '../../../src/contracts/review.ts';
import { createDurableReviewEvidenceStore } from '../../../src/persistence/adapters/review-evidence-store.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { UC04_SCHEMA_VERSION } from '../../../src/persistence/contracts.ts';
import { pauseTask } from '../../../src/persistence/task-control.ts';
import { initRestartWorkspace, runRestartChild } from '../support/review/real-restart-harness.ts';

const TASK_ID = 'task-restart-001';
const WORKSPACE_ID = 'workspace-restart-001';
const REPO_ID = 'repo-restart';
const HEAD_REV = 'sha256:' + '1'.repeat(64);
const BASE_REV = 'sha256:' + '0'.repeat(64);
const DIFF_DIGEST = 'sha256:' + '2'.repeat(64);

const AUTHORITY: ReviewAuthorityV1 = {
  taskStateVersion: 8,
  controlVersion: 5,
  epoch: 1,
  decisionAuthorityGeneration: 2,
  planDecisionRef: 'dec-plan-001',
  planBindingDigest: 'sha256:' + '3'.repeat(64),
};

const BINDING = {
  taskId: TASK_ID,
  runId: 'run-restart-001',
  repositoryId: REPO_ID,
  workspaceId: WORKSPACE_ID,
  baseRevisionDigest: BASE_REV,
  headRevisionDigest: HEAD_REV,
  diffDigest: DIFF_DIGEST,
  criteriaDigest: 'sha256:' + '4'.repeat(64),
  checkSetDigest: 'sha256:' + '5'.repeat(64),
  profileDigest: 'sha256:' + '6'.repeat(64),
  verificationDigest: 'sha256:' + '7'.repeat(64),
  conventionsDigest: 'sha256:' + '8'.repeat(64),
  evidenceDigest: 'sha256:' + '9'.repeat(64),
};

const OBSERVATION: ReviewObservationV1 = {
  schemaVersion: 'uc06-review-observation/1',
  contextDigest: 'sha256:' + 'a'.repeat(64),
  binding: BINDING,
  authority: AUTHORITY,
  reviewId: 'review-receipt-restart-001',
  providerRequestId: 'bound-review-8-1',
  status: 'accepted',
  reasonCode: 'OK',
  result: {
    reviewId: 'review-receipt-restart-001',
    reviewerRoleConfigId: 'cfg-test',
    repoDigest: HEAD_REV,
    diffDigest: DIFF_DIGEST,
    checkSetDigest: BINDING.checkSetDigest,
    iterationReservationRef: 'res-restart-001',
    status: 'accepted',
    findings: [],
  },
  accountingRefs: ['res-restart-001', 'task-tokens:bound-review-8-1'],
  evidenceTier: 'controlled',
};

// Child Process Dispatcher
if (process.env.UC06_JOINED_RESTART_MODE) {
  await runRestartChild(process.env.UC06_JOINED_RESTART_MODE, process.env.UC06_RESTART_COORD ?? '');
} else if (process.env.RESTART_CHILD_MODE) {
  const mode = process.env.RESTART_CHILD_MODE;
  const storeDir = process.env.STORE_DIR ?? '';
  const store = createDurableReviewEvidenceStore(storeDir);

  if (mode === 'persist-and-crash') {
    const durableStore = new DurableStore(storeDir);
    await durableStore.init();
    await durableStore.saveBudgetJournal({
      schemaVersion: UC04_SCHEMA_VERSION,
      taskId: TASK_ID,
      runId: 'run-1',
      ledgers: [
        {
          scope: 'task',
          kind: 'tokens',
          limit: 10000,
          consumed: 500,
          reservations: [{ reservationId: 'res-restart-001', keyedId: 'bound-review-8-1', amount: 300 }],
          configurationId: 'cfg-uc06-restart',
          version: 1,
        },
      ],
      replanCount: 0,
      updatedAt: new Date().toISOString(),
    });
    await pauseTask(durableStore, { taskId: TASK_ID, expectedRevision: 1, pauseKey: 'pause-uc06-restart', operatorRef: 'op-uc06' });
    const obsDigest = hash(OBSERVATION);
    const req: PersistReviewObservationRequestV1 = {
      observation: OBSERVATION,
      observationDigest: obsDigest,
      expectedAuthority: AUTHORITY,
      idempotencyKey: `review-${obsDigest.slice(7)}`,
    };

    store.persistObservation(req).then(() => {
      // The store ACK has returned; terminate before any consumer checkpoint.
      writeSync(1, `${JSON.stringify({ pid: process.pid, status: 'COMMITTED_CRASHING' })}\n`);
      process.kill(process.pid, 'SIGKILL');
    });
  } else if (mode === 'recover-from-disk') {
    const durableStore = new DurableStore(storeDir);
    const journalBefore = await durableStore.loadBudgetJournal(TASK_ID);
    const pauseBefore = await durableStore.loadPauseRecord(TASK_ID);
    const settled = await durableStore.mutateBudgetJournal(TASK_ID, j => {
      if (!j) throw new Error('Missing journal');
      const l = j.ledgers[0];
      if (!l) throw new Error('Missing ledger');
      return { ...j, ledgers: [{ ...l, consumed: l.consumed + 300, reservations: [], version: l.version + 1 }], updatedAt: new Date().toISOString() };
    });
    const obsDigest = hash(OBSERVATION);
    const replayReq: PersistReviewObservationRequestV1 = {
      observation: OBSERVATION,
      observationDigest: obsDigest,
      expectedAuthority: AUTHORITY,
      idempotencyKey: `review-${obsDigest.slice(7)}`,
    };
    store
      .recoverObservation({
        taskId: TASK_ID,
        workspaceId: WORKSPACE_ID,
        repositoryId: REPO_ID,
        headRevisionDigest: HEAD_REV,
        diffDigest: DIFF_DIGEST,
        expectedAuthority: AUTHORITY,
      })
      .then(async res => {
        // Discovery must succeed before the full original observation is submitted again.
        assert.equal(res.outcome, 'found');
        assert.equal(hash(res.observation), obsDigest);
        const replayAck = await store.persistObservation(replayReq);
        console.log(
          JSON.stringify({
            pid: process.pid,
            status: 'RECOVER_RESULT',
            res,
            replayAck,
            pausePreserved: pauseBefore?.active === true,
            priorConsumed: journalBefore?.ledgers[0]?.consumed ?? 0,
            settledConsumed: settled.ledgers[0]?.consumed ?? 0,
            pendingAfterSettle: settled.ledgers[0]?.reservations.length ?? -1,
          }),
        );
        process.exit(0);
      });
  } else if (mode === 'recover-unpersisted') {
    store
      .recoverObservation({
        taskId: TASK_ID,
        workspaceId: WORKSPACE_ID,
        repositoryId: REPO_ID,
        headRevisionDigest: HEAD_REV,
        diffDigest: 'sha256:' + 'f'.repeat(64),
        expectedAuthority: AUTHORITY,
      })
      .then(res => {
        console.log(JSON.stringify({ pid: process.pid, status: 'UNPERSISTED_RESULT', res }));
        process.exit(0);
      });
  }
} else {
  // Main Test Runner
  test('UC06 evidence-store SIGKILL recovery discovers exact bytes before idempotent re-persist (partial T013)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'uc06-restart-t013-'));
    try {
      // Process 1: Commit controlled observation, receive store ACK, then SIGKILL.
      const p1 = spawnSync(process.execPath, [import.meta.filename], {
        env: { ...process.env, RESTART_CHILD_MODE: 'persist-and-crash', STORE_DIR: dir },
        encoding: 'utf8',
      });
      assert.ok(p1.signal === 'SIGKILL' || (p1.status !== null && p1.status !== 0), `Expected child process 1 to terminate abnormally, status=${p1.status}, signal=${p1.signal}`);
      const line1 = p1.stdout.trim().split('\n')[0] ?? '{}';
      const p1Out = JSON.parse(line1);
      assert.equal(p1Out.status, 'COMMITTED_CRASHING');
      const pid1 = p1Out.pid;

      // Process 2: Fresh process starts up, recovers observation from disk, and replays lost-ACK idempotently
      const p2 = spawnSync(process.execPath, [import.meta.filename], {
        env: { ...process.env, RESTART_CHILD_MODE: 'recover-from-disk', STORE_DIR: dir },
        encoding: 'utf8',
      });
      assert.equal(p2.status, 0, `Expected child process 2 to succeed, stderr: ${p2.stderr}`);
      const line2 = p2.stdout.trim().split('\n')[0] ?? '{}';
      const p2Out = JSON.parse(line2);
      assert.equal(p2Out.status, 'RECOVER_RESULT');
      const pid2 = p2Out.pid;

      // Verify recovery output and idempotent lost-ACK replay
      assert.equal(p2Out.res.outcome, 'found');
      assert.equal(p2Out.res.observation.reviewId, OBSERVATION.reviewId);
      assert.equal(p2Out.res.observation.status, 'accepted');
      assert.equal(p2Out.res.observation.evidenceTier, 'controlled');
      assert.equal(p2Out.replayAck.outcome, 'acknowledged');
      assert.equal(p2Out.replayAck.ack.receiptId, p2Out.res.ack.receiptId);
      assert.equal(p2Out.pausePreserved, true);
      assert.equal(p2Out.priorConsumed, 500);
      assert.equal(p2Out.settledConsumed, 800);
      assert.equal(p2Out.pendingAfterSettle, 0);

      // Process 3: Recovery of unpersisted candidate returns missing safely without fallback
      const p3 = spawnSync(process.execPath, [import.meta.filename], {
        env: { ...process.env, RESTART_CHILD_MODE: 'recover-unpersisted', STORE_DIR: dir },
        encoding: 'utf8',
      });
      assert.equal(p3.status, 0, `Expected child process 3 to succeed, stderr: ${p3.stderr}`);
      const line3 = p3.stdout.trim().split('\n')[0] ?? '{}';
      const p3Out = JSON.parse(line3);
      assert.equal(p3Out.status, 'UNPERSISTED_RESULT');
      const pid3 = p3Out.pid;
      assert.equal(p3Out.res.outcome, 'missing');

      // Assert distinct PIDs
      const pids = new Set([pid1, pid2, pid3, process.pid]);
      assert.equal(pids.size, 4, 'All child steps and test runner must execute under distinct OS PIDs');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('T013 authority drift: recovered observation rejects stale authority generation or control epoch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'uc06-restart-drift-'));
    try {
      const store = createDurableReviewEvidenceStore(dir);
      const obsDigest = hash(OBSERVATION);
      const req: PersistReviewObservationRequestV1 = {
        observation: OBSERVATION,
        observationDigest: obsDigest,
        expectedAuthority: AUTHORITY,
        idempotencyKey: `review-${obsDigest.slice(7)}`,
      };
      await store.persistObservation(req);

      // Stale authority generation
      const staleGen = await store.recoverObservation({
        taskId: TASK_ID,
        workspaceId: WORKSPACE_ID,
        repositoryId: REPO_ID,
        headRevisionDigest: HEAD_REV,
        diffDigest: DIFF_DIGEST,
        expectedAuthority: { ...AUTHORITY, decisionAuthorityGeneration: AUTHORITY.decisionAuthorityGeneration + 1 },
      });
      assert.equal(staleGen.outcome, 'denied');
      assert.equal(staleGen.reasonCode, 'BINDING_STALE');

      // Stale control version
      const staleControl = await store.recoverObservation({
        taskId: TASK_ID,
        workspaceId: WORKSPACE_ID,
        repositoryId: REPO_ID,
        headRevisionDigest: HEAD_REV,
        diffDigest: DIFF_DIGEST,
        expectedAuthority: { ...AUTHORITY, controlVersion: AUTHORITY.controlVersion + 1 },
      });
      assert.equal(staleControl.outcome, 'denied');
      assert.equal(staleControl.reasonCode, 'BINDING_STALE');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function spawnJoinedRestart(mode: string, coordFile: string): Record<string, unknown> & { status: string; pid: number } {
    const res = spawnSync(process.execPath, [import.meta.filename], {
      env: { ...process.env, UC06_JOINED_RESTART_MODE: mode, UC06_RESTART_COORD: coordFile },
      encoding: 'utf8',
    });
    if (mode.startsWith('crash-')) {
      assert.ok(res.signal === 'SIGKILL' || (res.status !== null && res.status !== 0), `Expected crash in ${mode}: status=${res.status}, signal=${res.signal}, stderr=${res.stderr}`);
    } else {
      assert.equal(res.status, 0, `Expected clean exit in ${mode}: ${res.stderr}\nstdout=${res.stdout}`);
    }
    const lastLine = res.stdout.trim().split('\n').filter(Boolean).pop() ?? '{}';
    const parsed = JSON.parse(lastLine) as Record<string, unknown> & { status?: string; pid?: number };
    return { ...parsed, _stderr: res.stderr, _stdout: res.stdout, _exit: res.status, _signal: res.signal } as Record<string, unknown> & { status: string; pid: number };
  }

  test('T013 R18 joined commit-before-ACK recovery: SIGKILL before graph CAS recovers via Deliver with 0 replay and exact ledgers', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'uc06-r18-commit-'));
    try {
      const coord = await initRestartWorkspace(dir);
      const coordFile = join(dir, 'coord.json');
      writeFileSync(coordFile, JSON.stringify(coord));

      const p1 = spawnJoinedRestart('crash-commit-before-ack', coordFile);
      assert.equal(p1.status, 'COMMITTED_CRASHING', `stderr=${String(p1._stderr)} exit=${String(p1._exit)} sig=${String(p1._signal)}`);
      assert.equal(p1.latestReviewRefAtCommit, null);

      const p2 = spawnJoinedRestart('recover-commit-before-ack', coordFile);
      assert.equal(p2.status, 'RECOVERED_DELIVERED');
      assert.notEqual(p2.pid, p1.pid);
      assert.notEqual(p2.pid, process.pid);
      assert.equal(p2.firstCall, 'recover');
      assert.equal(p2.providerCallsInPid2, 0);
      assert.equal(p2.outcome, 'COMPLETED', `reasons=${JSON.stringify(p2.reasons)}`);
      assert.equal(p2.node, 'Deliver');
      assert.equal(p2.isComplete, true);
      assert.equal((p2.replayAck as { outcome?: string }).outcome, 'acknowledged');
      assert.equal((p2.replayAck as { ack?: { receiptId?: string } }).ack?.receiptId, p1.receiptId);
      assert.deepEqual(p2.ledgers, p1.ledgers);
      assert.equal(p2.journalClaims, p1.journalClaims);
      assert.equal(p2.latestReviewRef, p1.reviewId);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('T013 R18 joined pre-persist crash: SIGKILL before candidate-2 persist returns missing with no fallback to candidate 1', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'uc06-r18-prepersist-'));
    try {
      const coord = await initRestartWorkspace(dir);
      const coordFile = join(dir, 'coord.json');
      writeFileSync(coordFile, JSON.stringify(coord));

      const p1 = spawnJoinedRestart('crash-pre-persist', coordFile);
      assert.equal(p1.status, 'PRE_PERSIST_CRASHING', `stderr=${String(p1._stderr)}`);
      assert.equal(p1.round, 2);

      const p2 = spawnJoinedRestart('recover-pre-persist', coordFile);
      assert.equal(p2.status, 'RECOVERED_PRE_PERSIST');
      assert.notEqual(p2.pid, p1.pid);
      assert.equal(p2.directRecoverOutcome, 'missing');
      assert.equal(p2.outcome, 'IMPLEMENTED_UNVERIFIED');
      assert.equal(p2.providerCallsInPid2, 0);
      assert.deepEqual(p2.ledgers, p2.preCrashLedgers);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('T013 R18 joined uncertain dispatch and pause hold: preserves pause, uncertain claim and reservations without replay', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'uc06-r18-uncertain-'));
    try {
      const coord = await initRestartWorkspace(dir);
      const coordFile = join(dir, 'coord.json');
      writeFileSync(coordFile, JSON.stringify(coord));

      const p1 = spawnJoinedRestart('crash-uncertain-pause', coordFile);
      assert.equal(p1.status, 'UNCERTAIN_PAUSED_CRASHING', `stderr=${String(p1._stderr)}`);
      assert.equal(p1.controlMode, 'paused');
      assert.equal(p1.holdRef, 'hold-uc06-restart');
      assert.ok(Number(p1.uncertainClaims) >= 1, `Expected >=1 uncertain claim: ${JSON.stringify(p1)}`);
      assert.ok(Number(p1.pendingReservations) >= 1, `Expected held reservations: ${JSON.stringify(p1)}`);

      const p2 = spawnJoinedRestart('recover-uncertain-pause', coordFile);
      assert.equal(p2.status, 'RECOVERED_PAUSED');
      assert.notEqual(p2.pid, p1.pid);
      assert.equal(p2.controlMode, 'paused');
      assert.equal(p2.holdRef, 'hold-uc06-restart');
      assert.equal(p2.pausePreserved, true);
      assert.equal(p2.uncertainClaims, p1.uncertainClaims);
      assert.equal(p2.claimsBefore, p1.journalClaims);
      assert.equal(p2.claimsAfter, p1.journalClaims);
      assert.equal(p2.pendingReservations, p1.pendingReservations);
      assert.equal(p2.providerCallsInPid2, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
