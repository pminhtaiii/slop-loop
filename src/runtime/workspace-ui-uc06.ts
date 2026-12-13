/**
 * Workspace-local UC-04 inspection and evidence lookup. UC-06 dispatch remains
 * unavailable until the host supplies the admitted post-verification workflow.
 */

import { execFileSync } from 'node:child_process';
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { opendir, open } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ReviewObservationV1 } from '../contracts/review.ts';
import { validateReviewObservation, validateReviewEvidenceAck, validateRecoverReviewObservationRequest } from '../uc06/validation.ts';
import { createDurableReviewEvidenceStore } from '../persistence/adapters/review-evidence-store.ts';
import { inspectTaskStatus, type TaskStatusReport } from '../persistence/inspection.ts';
import { DurableStore } from '../persistence/store.ts';
import { tryHandleWorkspaceUc04TaskApi } from './workspace-ui-uc04.ts';

const MAX_BODY_BYTES = 256 * 1024;
const MAX_DIFF_BYTES = 128 * 1024;
const MAX_PREVIEW_FILE_BYTES = 128 * 1024;
const MAX_PREVIEW_LINES = 600;
// UI inspection policy cap; owner validation does not bound every serialized field.
// Larger owner-valid records are skipped without altering owner storage.
const MAX_REVIEW_RECORD_BYTES = 64 * 1024 * 1024;

export interface WorkspaceUc06Context {
  readonly repoRoot: string;
  readonly storeRoot: string;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined;
}

interface InspectedReviewRecord {
  readonly filePath: string;
  readonly mtimeMs: number;
  readonly summary: Readonly<{
    receiptId: string;
    observationDigest: string;
    storeRecordVersion: number;
    status: ReviewObservationV1['status'];
    evidenceTier: ReviewObservationV1['evidenceTier'];
    findingsCount: number;
    binding: ReviewObservationV1['binding'];
    authority: ReviewObservationV1['authority'];
  }>;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text, 'utf8'),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(text);
}

function sendError(res: ServerResponse, status: number, code: string, message: string): void {
  sendJson(res, status, { ok: false, error: { code, message } });
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  return new Promise(resolve => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = (val: Record<string, unknown> | null): void => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      total += chunk.byteLength;
      if (total > MAX_BODY_BYTES) {
        chunks.length = 0;
        finish(null);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        finish({});
        return;
      }
      try {
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          finish(null);
          return;
        }
        finish(parsed as Record<string, unknown>);
      } catch {
        finish(null);
      }
    });
    req.on('error', () => finish(null));
  });
}

function runGit(repoRoot: string, args: readonly string[]): string {
  try {
    return execFileSync('git', [...args], {
      cwd: repoRoot,
      encoding: 'utf8',
      maxBuffer: MAX_DIFF_BYTES * 2,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    return '';
  }
}

function handleUc06Review(res: ServerResponse): void {
  sendError(res, 503, 'REVIEW_ROUTE_UNCONFIGURED', 'Run review through an admitted UC-03 workflow. This workspace has no bound reviewer authority, accounting or verification context.');
}

async function readReviewBytes(filePath: string): Promise<{ readonly text: string; readonly mtimeMs: number } | null> {
  // POSIX FIFO opens must not wait for a writer before the handle type check.
  // Windows does not expose O_NONBLOCK and uses the ordinary read-only flag.
  const handle = await open(filePath, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size > MAX_REVIEW_RECORD_BYTES) return null;
    const chunks: Buffer[] = [];
    let total = 0;
    while (total <= MAX_REVIEW_RECORD_BYTES) {
      const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, MAX_REVIEW_RECORD_BYTES + 1 - total));
      const { bytesRead } = await handle.read({ buffer, offset: 0, length: buffer.length, position: null });
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > MAX_REVIEW_RECORD_BYTES) return null;
      chunks.push(buffer.subarray(0, bytesRead));
    }
    return { text: Buffer.concat(chunks, total).toString('utf8'), mtimeMs: metadata.mtimeMs };
  } finally {
    await handle.close();
  }
}

async function readStoredReview(filePath: string): Promise<InspectedReviewRecord | null> {
  try {
    const recordBytes = await readReviewBytes(filePath);
    if (!recordBytes) return null;
    const parsed: unknown = JSON.parse(recordBytes.text);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if (Object.keys(record).length !== 3 || !Number.isSafeInteger(record['recordVersion']) || Number(record['recordVersion']) < 1) return null;
    const observation = validateReviewObservation(record['observation']);
    if (!observation.ok) return null;
    const ack = validateReviewEvidenceAck(record['ack'], observation.value);
    if (!ack.ok || record['recordVersion'] !== ack.value.storeRecordVersion) return null;
    return {
      filePath,
      mtimeMs: recordBytes.mtimeMs,
      summary: {
        receiptId: ack.value.receiptId,
        observationDigest: ack.value.observationDigest,
        storeRecordVersion: ack.value.storeRecordVersion,
        status: observation.value.status,
        evidenceTier: observation.value.evidenceTier,
        findingsCount: observation.value.result?.findings.length ?? 0,
        binding: observation.value.binding,
        authority: observation.value.authority,
      },
    };
  } catch {
    // Corrupt or unavailable records cannot become accepted inspection metadata.
    return null;
  }
}

async function readStoredReviews(storeRoot: string): Promise<{ readonly count: number; readonly skippedCount: number; readonly recent: readonly unknown[] }> {
  const recordsDir = join(storeRoot, 'review-evidence', 'records');
  const directory = await opendir(recordsDir).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return undefined;
    throw error;
  });
  if (!directory) return { count: 0, skippedCount: 0, recent: [] };
  const recent: InspectedReviewRecord[] = [];
  let count = 0;
  let skippedCount = 0;
  // Stream the directory and inspect one record at a time: no unbounded read fanout
  // or retained observation history, and filesystem waits yield to other requests.
  for await (const file of directory) {
    if (!file.name.endsWith('.json')) continue;
    const parsed = await readStoredReview(join(recordsDir, file.name));
    if (!parsed) {
      skippedCount++;
      continue;
    }
    count++;
    recent.push(parsed);
    recent.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.filePath < b.filePath ? -1 : a.filePath > b.filePath ? 1 : 0));
    if (recent.length > 10) recent.pop();
  }
  return { count, skippedCount, recent: recent.map(record => record.summary) };
}

async function handleUc04Status(res: ServerResponse, ctx: WorkspaceUc06Context): Promise<void> {
  const store = new DurableStore(ctx.storeRoot);
  await store.init();
  const stateStat = statSync(store.stateDir, { throwIfNoEntry: false });
  const taskIds =
    stateStat && stateStat.isDirectory()
      ? readdirSync(store.stateDir)
          .filter(f => f.endsWith('.json'))
          .map(f => f.slice(0, -5))
      : [];
  const tasks: TaskStatusReport[] = [];
  for (const id of taskIds.slice(0, 20)) {
    const report = await inspectTaskStatus(store, id);
    if (report) tasks.push(report);
  }
  const reviews = await readStoredReviews(ctx.storeRoot);
  const currentBranch = runGit(ctx.repoRoot, ['branch', '--show-current']).trim();
  const rawBranches = runGit(ctx.repoRoot, ['branch', '--format=%(refname:short)'])
    .split(/\r?\n/)
    .map(b => b.trim())
    .filter(Boolean);
  const branches = [...new Set(currentBranch ? [currentBranch, ...rawBranches] : rawBranches)].slice(0, 30);
  const rawFiles = runGit(ctx.repoRoot, ['ls-files'])
    .split(/\r?\n/u)
    .map(f => f.trim().replace(/\\/gu, '/'))
    .filter(Boolean)
    .sort((a, b) => Number(a.startsWith('.')) - Number(b.startsWith('.')) || a.localeCompare(b))
    .slice(0, 600);
  sendJson(res, 200, {
    ok: true,
    result: {
      storeRoot: ctx.storeRoot,
      controlScope: 'workspace-local',
      reviewAvailable: false,
      storeExists: existsSync(ctx.storeRoot),
      tasks,
      reviewEvidenceCount: reviews.count,
      reviewEvidenceSkippedCount: reviews.skippedCount,
      recentReviews: reviews.recent,
      currentBranch,
      branches,
      files: rawFiles,
    },
  });
}

async function handleUc04Recover(req: IncomingMessage, res: ServerResponse, ctx: WorkspaceUc06Context): Promise<void> {
  const body = await readJsonBody(req);
  if (!body) {
    sendError(res, 400, 'INVALID_JSON', 'Request body must be a valid JSON object.');
    return;
  }
  const request = validateRecoverReviewObservationRequest(body);
  if (!request.ok) {
    sendError(res, 400, 'INVALID_RECOVERY_REQUEST', 'Request must contain a valid candidate binding and expected authority.');
    return;
  }
  const store = createDurableReviewEvidenceStore(ctx.storeRoot);
  const recovered = await store.recoverObservation(request.value);
  sendJson(res, 200, { ok: true, result: recovered, controlScope: 'workspace-local', authorityGranted: false });
}

function handleUc04FileRead(req: IncomingMessage, res: ServerResponse, ctx: WorkspaceUc06Context): void {
  const parsed = new URL(req.url ?? '/api/uc04/files', 'http://127.0.0.1');
  const rawPath = parsed.searchParams.get('path') ?? '';
  const relPath = rawPath.replace(/\\/gu, '/').trim();
  if (!relPath || relPath.length > 512 || relPath.includes('\0') || relPath.startsWith('/') || /^[A-Za-z]:/u.test(relPath)) {
    sendError(res, 400, 'INVALID_FILE_PATH', 'Provide a relative repository file path.');
    return;
  }
  const tracked = new Set(
    runGit(ctx.repoRoot, ['ls-files'])
      .split(/\r?\n/u)
      .map(entry => entry.trim().replace(/\\/gu, '/'))
      .filter(Boolean),
  );
  if (!tracked.has(relPath)) {
    sendError(res, 404, 'FILE_NOT_TRACKED', 'Only tracked repository files can be previewed.');
    return;
  }
  const rootAbs = resolve(ctx.repoRoot);
  const realRoot = realpathSync(rootAbs);
  let cursor = rootAbs;
  for (const segment of relPath.split('/')) {
    if (!segment || segment === '.' || segment === '..') {
      sendError(res, 403, 'FORBIDDEN_FILE_PATH', 'Path escapes repository root.');
      return;
    }
    cursor = join(cursor, segment);
    const segStat = lstatSync(cursor, { throwIfNoEntry: false });
    if (!segStat || segStat.isSymbolicLink()) {
      sendError(res, 403, 'FORBIDDEN_FILE_PATH', 'Symlinked paths cannot be previewed.');
      return;
    }
  }
  const absPath = resolve(rootAbs, relPath);
  const realPath = realpathSync(absPath);
  const relCheck = relative(realRoot, realPath).replace(/\\/gu, '/');
  if (relCheck !== relPath || relCheck.startsWith('..')) {
    sendError(res, 403, 'FORBIDDEN_FILE_PATH', 'Path escapes repository root.');
    return;
  }
  const fd = openSync(realPath, constants.O_RDONLY);
  let sizeBytes = 0;
  let rawBytes: Buffer;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) {
      sendError(res, 404, 'FILE_UNAVAILABLE', 'File is unavailable.');
      return;
    }
    if (stat.size > MAX_PREVIEW_FILE_BYTES) {
      sendError(res, 413, 'FILE_TOO_LARGE', `File exceeds ${MAX_PREVIEW_FILE_BYTES} byte preview limit.`);
      return;
    }
    sizeBytes = stat.size;
    rawBytes = readFileSync(fd);
  } finally {
    closeSync(fd);
  }
  if (rawBytes.includes(0)) {
    sendError(res, 415, 'BINARY_FILE_UNSUPPORTED', 'Binary files cannot be previewed.');
    return;
  }
  const allLines = rawBytes.toString('utf8').split(/\r?\n/u);
  const truncated = allLines.length > MAX_PREVIEW_LINES;
  sendJson(res, 200, {
    ok: true,
    result: {
      path: relPath,
      sizeBytes,
      lineCount: allLines.length,
      truncated,
      lines: truncated ? allLines.slice(0, MAX_PREVIEW_LINES) : allLines,
    },
  });
}

/**
 * Handles `/api/uc06/*` and `/api/uc04/*` routes locally inside `workspace-ui`.
 * Returns `true` if the request was handled, `false` otherwise.
 */
export async function tryHandleWorkspaceUc04Uc06Api(req: IncomingMessage, res: ServerResponse, urlPath: string, ctx: WorkspaceUc06Context): Promise<boolean> {
  const method = req.method ?? 'GET';
  if (urlPath === '/api/uc06/review' && method === 'POST') {
    handleUc06Review(res);
    return true;
  }
  if (urlPath === '/api/uc04/status' && method === 'GET') {
    await handleUc04Status(res, ctx);
    return true;
  }
  if (urlPath === '/api/uc04/files' && method === 'GET') {
    handleUc04FileRead(req, res, ctx);
    return true;
  }
  if (urlPath === '/api/uc04/recover' && method === 'POST') {
    await handleUc04Recover(req, res, ctx);
    return true;
  }
  if (await tryHandleWorkspaceUc04TaskApi(req, res, urlPath, ctx)) {
    return true;
  }
  return false;
}
