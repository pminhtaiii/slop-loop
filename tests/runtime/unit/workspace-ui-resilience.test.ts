/** Controlled HTTP checks for workspace-local inspection, recovery input and task refusals. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import type { open as openFile } from 'node:fs/promises';
import test from 'node:test';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { computeCanonicalSha256 as hash } from '../../../src/contracts/foundation/uc03.ts';
import type { ReviewObservationV1 } from '../../../src/contracts/review.ts';
import { createDurableReviewEvidenceStore } from '../../../src/persistence/adapters/review-evidence-store.ts';
import { UC04_SCHEMA_VERSION, type TaskState } from '../../../src/persistence/contracts.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { captureWorkspaceBaseline } from '../../../src/persistence/recovery.ts';

const TOKEN = 'controlled-local-resilience-token';
const HEADERS = { 'x-operator-token': TOKEN, 'Content-Type': 'application/json' };
const DIGEST = 'sha256:' + 'a'.repeat(64);

function observation(taskId: string): ReviewObservationV1 {
  return {
    schemaVersion: 'uc06-review-observation/1',
    contextDigest: DIGEST,
    binding: {
      taskId,
      runId: 'run-1',
      repositoryId: 'repo-1',
      workspaceId: 'workspace-1',
      baseRevisionDigest: DIGEST,
      headRevisionDigest: DIGEST,
      diffDigest: DIGEST,
      criteriaDigest: DIGEST,
      checkSetDigest: DIGEST,
      verificationDigest: DIGEST,
      conventionsDigest: DIGEST,
      evidenceDigest: DIGEST,
      profileDigest: DIGEST,
    },
    authority: { taskStateVersion: 1, controlVersion: 2, epoch: 1, decisionAuthorityGeneration: 1, planDecisionRef: 'D1', planBindingDigest: DIGEST },
    reviewId: 'review-1',
    providerRequestId: 'provider-1',
    status: 'accepted',
    reasonCode: 'OK',
    result: {
      reviewId: 'review-1',
      reviewerRoleConfigId: 'reviewer',
      repoDigest: DIGEST,
      diffDigest: DIGEST,
      checkSetDigest: DIGEST,
      status: 'accepted',
      findings: [],
      iterationReservationRef: 'reservation-1',
    },
    accountingRefs: ['reservation-1'],
    evidenceTier: 'controlled',
  };
}

async function persistReview(storeRoot: string, taskId: string, large = false) {
  let value = observation(taskId);
  if (large) {
    assert.ok(value.result);
    value = {
      ...value,
      result: {
        ...value.result,
        findings: Array.from({ length: 5 }, () => ({ file: 'src/example.ts', line: 1, side: 'new' as const, severity: 'info' as const, message: 'a'.repeat(60000), evidenceRef: 'evidence-1' })),
      },
    };
  }
  const digest = hash(value);
  const persisted = await createDurableReviewEvidenceStore(storeRoot).persistObservation({
    observation: value,
    observationDigest: digest,
    expectedAuthority: value.authority,
    idempotencyKey: taskId,
  });
  assert.equal(persisted.outcome, 'acknowledged');
  if (persisted.outcome !== 'acknowledged') throw new Error('Owner fixture was not acknowledged');
  return { observation: value, ack: persisted.ack, file: join(storeRoot, 'review-evidence', 'records', `${digest.replace(/[^a-zA-Z0-9_-]/gu, '_')}.json`) };
}

test('status counts valid review records while skipping corrupt JSON and invalid record shapes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'workspace-metadata-'));
  const storeRoot = join(directory, 'store');
  const valid = await persistReview(storeRoot, 'metadata-valid');
  const recordsDir = join(storeRoot, 'review-evidence', 'records');
  const marker = 'corrupt-private-record-marker';
  await writeFile(join(recordsDir, 'bad-json.json'), `{"${marker}":`);
  await writeFile(join(recordsDir, 'bad-shape.json'), JSON.stringify({ ack: { receiptId: marker }, observation: null }));
  await writeFile(join(recordsDir, 'bad-ack.json'), JSON.stringify({ recordVersion: 1, observation: valid.observation, ack: { ...valid.ack, observationDigest: 'sha256:' + 'b'.repeat(64) } }));
  const ui = await startWorkspaceUiServer({ standalone: true, token: TOKEN, port: 0, repoRoot: directory, storeRoot });
  try {
    const response = await fetch(`${ui.url}/api/uc04/status`, { headers: HEADERS });
    const text = await response.text();
    assert.equal(response.status, 200);
    const body = JSON.parse(text) as { result: { reviewEvidenceCount: number; reviewEvidenceSkippedCount: number; recentReviews: { observationDigest: string }[] } };
    assert.equal(body.result.reviewEvidenceCount, 1);
    assert.equal(body.result.reviewEvidenceSkippedCount, 3);
    assert.deepEqual(
      body.result.recentReviews.map(review => review.observationDigest),
      [valid.ack.observationDigest],
    );
    assert.equal(text.includes(marker), false);
  } finally {
    await ui.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('status accepts owner records beyond256KiB and skips oversized/growing records with a bounded read', async context => {
  const directory = await mkdtemp(join(tmpdir(), 'workspace-record-limit-'));
  const storeRoot = join(directory, 'store');
  await persistReview(storeRoot, 'large-owner-record', true);
  const ordinary = await persistReview(storeRoot, 'ordinary-owner-record');
  const cap = 64 * 1024 * 1024;
  const growing = join(storeRoot, 'review-evidence', 'records', 'growing.json');
  await writeFile(growing, '{}');
  const fsPromises = createRequire(import.meta.url)('node:fs/promises') as { open: typeof openFile };
  const originalOpen = fsPromises.open;
  let injected = false;
  let totalRead = 0;
  const opened = context.mock.method(fsPromises, 'open', async (...args: Parameters<typeof openFile>) => {
    const handle = await originalOpen(...args);
    if (args[0] === growing) {
      const originalStat = handle.stat.bind(handle);
      context.mock.method(handle, 'stat', async () => {
        const metadata = await originalStat();
        const writer = await originalOpen(growing, 'r+');
        try {
          await writer.truncate(cap + 1024);
        } finally {
          await writer.close();
        }
        injected = true;
        return metadata;
      });
      const originalRead = handle.read.bind(handle);
      context.mock.method(handle, 'read', async (...readArgs: Parameters<typeof handle.read>) => {
        const result = await originalRead(...readArgs);
        totalRead += result.bytesRead;
        return result;
      });
    }
    return handle;
  });
  syncBuiltinESMExports();
  const ui = await startWorkspaceUiServer({ standalone: true, token: TOKEN, port: 0, repoRoot: directory, storeRoot });
  try {
    const response = await fetch(`${ui.url}/api/uc04/status`, { headers: HEADERS });
    assert.equal(response.status, 200);
    const body = (await response.json()) as { result: { reviewEvidenceCount: number; reviewEvidenceSkippedCount: number; recentReviews: { observationDigest: string; findingsCount: number }[] } };
    assert.equal(body.result.reviewEvidenceCount, 2, 'owner-accepted records beyond256KiB must still be inspectable');
    assert.equal(body.result.reviewEvidenceSkippedCount, 1);
    assert.ok(body.result.recentReviews.some(record => record.observationDigest === ordinary.ack.observationDigest));
    assert.ok(body.result.recentReviews.some(record => record.findingsCount === 5));
    assert.equal(injected, true, 'growth after opened-handle stat must be exercised');
    assert.equal(totalRead, cap + 1, 'inspection reads only the byte cap plus one overflow sentinel');
  } finally {
    opened.mock.restore();
    syncBuiltinESMExports();
    await ui.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('status selects the ten most recent valid reviews by mtime with deterministic filename ties', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'workspace-chronology-'));
  const storeRoot = join(directory, 'store');
  const records: Awaited<ReturnType<typeof persistReview>>[] = [];
  for (let index = 0; index < 12; index++) records.push(await persistReview(storeRoot, `chronology-${index}`));
  records.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  // The lexically last pair is newest; filename-first truncation would drop both.
  for (const [index, record] of records.entries()) {
    const timestamp = new Date((1_700_000_000 + (index >= 10 ? 100 : index + 1)) * 1000);
    await utimes(record.file, timestamp, timestamp);
  }
  const expected = [10, 11, 9, 8, 7, 6, 5, 4, 3, 2].map(index => records[index]?.ack.observationDigest);
  const ui = await startWorkspaceUiServer({ standalone: true, token: TOKEN, port: 0, repoRoot: directory, storeRoot });
  try {
    for (let repeat = 0; repeat < 2; repeat++) {
      const response = await fetch(`${ui.url}/api/uc04/status`, { headers: HEADERS });
      assert.equal(response.status, 200);
      const body = (await response.json()) as { result: { reviewEvidenceCount: number; recentReviews: { observationDigest: string }[] } };
      assert.equal(body.result.reviewEvidenceCount, 12);
      assert.deepEqual(
        body.result.recentReviews.map(review => review.observationDigest),
        expected,
      );
    }
  } finally {
    await ui.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('recover rejects malformed authority and candidate binding before creating a store', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'workspace-invalid-recovery-'));
  const storeRoot = join(directory, 'uninitialized-store');
  const valid = observation('recover-valid');
  const candidate = {
    taskId: valid.binding.taskId,
    workspaceId: valid.binding.workspaceId,
    repositoryId: valid.binding.repositoryId,
    headRevisionDigest: valid.binding.headRevisionDigest,
    diffDigest: valid.binding.diffDigest,
  };
  const invalid: readonly unknown[] = [
    candidate,
    ...[null, 'authority', 1, [], {}, { ...valid.authority, epoch: '1' }, { ...valid.authority, controlVersion: -1 }].map(expectedAuthority => ({ ...candidate, expectedAuthority })),
    { ...candidate, expectedAuthority: valid.authority, taskId: 123 },
    { ...candidate, expectedAuthority: valid.authority, workspaceId: null },
    { ...candidate, expectedAuthority: valid.authority, headRevisionDigest: 'invalid-digest' },
    { ...candidate, expectedAuthority: valid.authority, unexpected: true },
  ];
  const ui = await startWorkspaceUiServer({ standalone: true, token: TOKEN, port: 0, repoRoot: directory, storeRoot });
  try {
    for (const request of invalid) {
      const response = await fetch(`${ui.url}/api/uc04/recover`, { method: 'POST', headers: HEADERS, body: JSON.stringify(request) });
      assert.equal(response.status, 400);
      const body = (await response.json()) as { error: { code: string } };
      assert.equal(body.error.code, 'INVALID_RECOVERY_REQUEST');
      assert.equal(existsSync(storeRoot), false, 'invalid input must not construct the evidence store');
    }
  } finally {
    await ui.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('recover preserves valid missing and owner-issued found outcomes without granting authority', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'workspace-valid-recovery-'));
  const storeRoot = join(directory, 'store');
  const valid = observation('recover-owner');
  const candidate = {
    taskId: valid.binding.taskId,
    workspaceId: valid.binding.workspaceId,
    repositoryId: valid.binding.repositoryId,
    headRevisionDigest: valid.binding.headRevisionDigest,
    diffDigest: valid.binding.diffDigest,
    expectedAuthority: valid.authority,
  };
  const ui = await startWorkspaceUiServer({ standalone: true, token: TOKEN, port: 0, repoRoot: directory, storeRoot });
  try {
    const missing = await fetch(`${ui.url}/api/uc04/recover`, { method: 'POST', headers: HEADERS, body: JSON.stringify(candidate) });
    assert.equal(missing.status, 200);
    assert.deepEqual(await missing.json(), { ok: true, result: { outcome: 'missing' }, controlScope: 'workspace-local', authorityGranted: false });
    const persisted = await persistReview(storeRoot, valid.binding.taskId);
    const found = await fetch(`${ui.url}/api/uc04/recover`, { method: 'POST', headers: HEADERS, body: JSON.stringify(candidate) });
    assert.equal(found.status, 200);
    assert.deepEqual(await found.json(), { ok: true, result: { outcome: 'found', observation: persisted.observation, ack: persisted.ack }, controlScope: 'workspace-local', authorityGranted: false });
  } finally {
    await ui.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('task actions structurally distinguish missing tasks and invalid durable storage identifiers', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'workspace-missing-task-'));
  const storeRoot = join(directory, 'store');
  const ui = await startWorkspaceUiServer({ standalone: true, token: TOKEN, port: 0, repoRoot: directory, storeRoot });
  try {
    const results = [];
    for (const action of ['pause', 'resume', 'compact']) {
      const response = await fetch(`${ui.url}/api/uc04/tasks/missing-task/${action}`, { method: 'POST', headers: HEADERS, body: '{}' });
      const body = (await response.json()) as { error: { code: string } };
      results.push({ status: response.status, code: body.error.code });
    }
    assert.deepEqual(
      results,
      Array.from({ length: 3 }, () => ({ status: 404, code: 'TASK_NOT_FOUND' })),
    );
    assert.equal(existsSync(storeRoot), false, 'missing-task refusal must not initialize CLI storage');
    for (const invalidId of ['bad%20id', 'bad%3Aid', 'bad..id', '%2Fescape', '%ZZ']) {
      for (const action of ['pause', 'resume', 'compact']) {
        const response = await fetch(`${ui.url}/api/uc04/tasks/${invalidId}/${action}`, { method: 'POST', headers: HEADERS, body: '{}' });
        assert.equal(response.status, 400);
        const body = (await response.json()) as { error: { code: string } };
        assert.equal(body.error.code, 'INVALID_TASK_ID');
      }
    }
    assert.equal(existsSync(storeRoot), false);
  } finally {
    await ui.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('existing owner tasks retain positive controls and genuine action conflicts', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'workspace-task-control-'));
  const storeRoot = join(directory, 'store');
  // The repository is an isolated controlled fixture; task state stays outside Git.
  execFileSync('git', ['init', '--initial-branch=fixture', directory], { stdio: 'ignore' });
  execFileSync('git', ['-c', 'user.name=Controlled Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'Controlled UI baseline'], {
    cwd: directory,
    stdio: 'ignore',
  });
  const task: TaskState = {
    schemaVersion: UC04_SCHEMA_VERSION,
    taskId: 'controlled-ui-task',
    runId: 'run-1',
    repositoryId: 'repo-1',
    workspaceId: 'workspace-1',
    taskType: 'feature',
    stateVersion: 1,
    goal: 'Inspect controlled state',
    constraints: [],
    acceptanceCriteria: ['Retain task control'],
    status: 'running',
    currentStepIndex: 0,
    plan: [{ id: 'step-1', title: 'Inspect', description: 'Inspect fixture', status: 'todo' }],
    openRisks: [],
    nextAction: 'Inspect fixture',
    budgetLedgers: [],
    changedFiles: [],
    workspaceBaseline: await captureWorkspaceBaseline(directory),
  };
  const store = new DurableStore(storeRoot);
  await store.saveTaskState(task);
  await store.saveCheckpoint(task);
  const beforeControls = await store.loadTaskState(task.taskId);
  // Ignore fixture storage so its writes do not create repository drift.
  await writeFile(join(directory, '.git', 'info', 'exclude'), 'store/\n');
  const ui = await startWorkspaceUiServer({ standalone: true, token: TOKEN, port: 0, repoRoot: directory, storeRoot });
  try {
    const compact = await fetch(`${ui.url}/api/uc04/tasks/${task.taskId}/compact`, { method: 'POST', headers: HEADERS, body: '{}' });
    assert.equal(compact.status, 200);
    const compactBody = (await compact.json()) as { result: { controlScope: string; output: string } };
    assert.equal(compactBody.result.controlScope, 'workspace-local');
    assert.match(compactBody.result.output, /Compacted Task Context/u);
    assert.deepEqual(await store.loadTaskState(task.taskId), beforeControls, 'compact remains read-only');
    const pause = await fetch(`${ui.url}/api/uc04/tasks/${task.taskId}/pause`, { method: 'POST', headers: HEADERS, body: '{}' });
    assert.equal(pause.status, 200);
    assert.equal((await store.loadTaskState(task.taskId))?.status, 'paused');
    const conflict = await fetch(`${ui.url}/api/uc04/tasks/${task.taskId}/pause`, { method: 'POST', headers: HEADERS, body: '{}' });
    assert.equal(conflict.status, 409);
    const conflictBody = (await conflict.json()) as { error: { code: string } };
    assert.equal(conflictBody.error.code, 'UC04_TASK_ACTION_FAILED');
    const resume = await fetch(`${ui.url}/api/uc04/tasks/${task.taskId}/resume`, { method: 'POST', headers: HEADERS, body: '{}' });
    assert.equal(resume.status, 200);
    assert.equal((await store.loadTaskState(task.taskId))?.status, 'running');
    assert.equal((await store.loadPauseRecord(task.taskId))?.active, false);
  } finally {
    await ui.close();
    await rm(directory, { recursive: true, force: true });
  }
});
