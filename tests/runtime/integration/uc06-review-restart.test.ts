/**
 * Partial T013 evidence: actual evidence-store process termination and discovery.
 * Observations/authority are controlled inputs. No provider, durable owner accounting
 * or pause/journal recovery is exercised, so this does not establish R18/SC-006.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { computeCanonicalSha256 as hash } from '../../../src/contracts/foundation/uc03.ts';
import type { PersistReviewObservationRequestV1, ReviewAuthorityV1, ReviewObservationV1 } from '../../../src/contracts/review.ts';
import { createDurableReviewEvidenceStore } from '../../../src/persistence/adapters/review-evidence-store.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { UC04_SCHEMA_VERSION } from '../../../src/persistence/contracts.ts';
import { pauseTask } from '../../../src/persistence/task-control.ts';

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
if (process.env.RESTART_CHILD_MODE) {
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
}
