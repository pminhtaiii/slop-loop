import assert from 'node:assert/strict';
import test from 'node:test';
import { constants } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';

const token = 'controlled-record-file-token';
const headers = { 'x-operator-token': token };

test('workspace status skips nonregular JSON directory entries', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'workspace-record-directory-'));
  await mkdir(join(directory, 'review-evidence', 'records', 'entry.json'), { recursive: true });
  const ui = await startWorkspaceUiServer({ standalone: true, token, port: 0, storeRoot: directory, repoRoot: directory });
  try {
    const response = await fetch(`${ui.url}/api/uc04/status`, { headers });
    assert.equal(response.status, 200);
    const body = (await response.json()) as { result: { reviewEvidenceCount: number; reviewEvidenceSkippedCount: number } };
    assert.equal(body.result.reviewEvidenceCount, 0);
    assert.equal(body.result.reviewEvidenceSkippedCount, 1);
  } finally {
    await ui.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('POSIX status skips a JSON FIFO with no writer without blocking admission', { skip: process.platform === 'win32' }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'workspace-record-fifo-'));
  const records = join(directory, 'review-evidence', 'records');
  await mkdir(records, { recursive: true });
  const fifo = join(records, 'entry.json');
  execFileSync('mkfifo', [fifo]);
  const ui = await startWorkspaceUiServer({ standalone: true, token, port: 0, storeRoot: directory, repoRoot: directory });
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      fetch(`${ui.url}/api/uc04/status`, { headers, signal: controller.signal }).then(async response => ({
        status: response.status,
        body: (await response.json()) as { result: { reviewEvidenceSkippedCount: number } },
      })),
      new Promise<undefined>(resolve => {
        timer = setTimeout(() => resolve(undefined), 2000);
      }),
    ]);
    assert.ok(result, 'FIFO_STATUS_MUST_NOT_BLOCK');
    assert.equal(result.status, 200);
    assert.equal(result.body.result.reviewEvidenceSkippedCount, 1);
  } finally {
    clearTimeout(timer);
    controller.abort();
    // Release a blocked reader in a failing implementation so the assertion,
    // rather than an orphan filesystem worker, determines the test outcome.
    const writer = await open(fifo, constants.O_WRONLY | constants.O_NONBLOCK).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENXIO') return undefined;
      throw error;
    });
    await writer?.close();
    await ui.close();
    await rm(directory, { recursive: true, force: true });
  }
});
