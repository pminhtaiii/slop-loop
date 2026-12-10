/**
 * Workspace-local UC-04 inspection and evidence lookup. UC-06 dispatch remains
 * unavailable until the host supplies the admitted post-verification workflow.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ReviewObservationV1, ReviewEvidenceAckV1 } from '../contracts/review.ts';
import { validateReviewObservation, validateReviewEvidenceAck, validateRecoverReviewObservationRequest } from '../uc06/validation.ts';
import { createDurableReviewEvidenceStore } from '../persistence/adapters/review-evidence-store.ts';
import { inspectTaskStatus, type TaskStatusReport } from '../persistence/inspection.ts';
import { DurableStore } from '../persistence/store.ts';
import { tryHandleWorkspaceUc04TaskApi } from './workspace-ui-uc04.ts';

const MAX_BODY_BYTES = 256 * 1024;
const MAX_DIFF_BYTES = 128 * 1024;

export interface WorkspaceUc06Context {
  readonly repoRoot: string;
  readonly storeRoot: string;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined;
}

interface InspectedReviewRecord {
  readonly filePath: string;
  readonly mtimeMs: number;
  readonly observation: ReviewObservationV1;
  readonly ack: ReviewEvidenceAckV1;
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

function readStoredReview(filePath: string): InspectedReviewRecord | null {
  try {
    const stat = statSync(filePath, { throwIfNoEntry: false });
    if (!stat?.isFile()) return null;
    const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if (Object.keys(record).length !== 3 || !Number.isSafeInteger(record['recordVersion']) || Number(record['recordVersion']) < 1) return null;
    const observation = validateReviewObservation(record['observation']);
    if (!observation.ok) return null;
    const ack = validateReviewEvidenceAck(record['ack'], observation.value);
    if (!ack.ok || record['recordVersion'] !== ack.value.storeRecordVersion) return null;
    return { filePath, mtimeMs: stat.mtimeMs, observation: observation.value, ack: ack.value };
  } catch {
    // Corrupt or unavailable records cannot become accepted inspection metadata.
    return null;
  }
}

function readStoredReviews(storeRoot: string): { readonly count: number; readonly skippedCount: number; readonly recent: readonly unknown[] } {
  const recordsDir = join(storeRoot, 'review-evidence', 'records');
  const dirStat = statSync(recordsDir, { throwIfNoEntry: false });
  if (!dirStat || !dirStat.isDirectory()) return { count: 0, skippedCount: 0, recent: [] };
  const files = readdirSync(recordsDir).filter(f => f.endsWith('.json'));
  const valid = files.map(file => readStoredReview(join(recordsDir, file))).filter(record => record !== null);
  valid.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.filePath < b.filePath ? -1 : a.filePath > b.filePath ? 1 : 0));
  const recent: unknown[] = [];
  for (const parsed of valid.slice(0, 10)) {
    recent.push({
      receiptId: parsed.ack.receiptId,
      observationDigest: parsed.ack.observationDigest,
      storeRecordVersion: parsed.ack.storeRecordVersion,
      status: parsed.observation.status,
      evidenceTier: parsed.observation.evidenceTier,
      findingsCount: parsed.observation.result?.findings.length ?? 0,
      binding: parsed.observation.binding,
      authority: parsed.observation.authority,
    });
  }
  return { count: valid.length, skippedCount: files.length - valid.length, recent };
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
  const reviews = readStoredReviews(ctx.storeRoot);
  const currentBranch = runGit(ctx.repoRoot, ['branch', '--show-current']).trim();
  const rawBranches = runGit(ctx.repoRoot, ['branch', '--format=%(refname:short)'])
    .split(/\r?\n/)
    .map(b => b.trim())
    .filter(Boolean);
  const branches = [...new Set(currentBranch ? [currentBranch, ...rawBranches] : rawBranches)].slice(0, 30);
  const rawFiles = runGit(ctx.repoRoot, ['ls-files'])
    .split(/\r?\n/)
    .map(f => f.trim())
    .filter(Boolean)
    .slice(0, 100);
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
  if (urlPath === '/api/uc04/recover' && method === 'POST') {
    await handleUc04Recover(req, res, ctx);
    return true;
  }
  if (await tryHandleWorkspaceUc04TaskApi(req, res, urlPath, ctx)) {
    return true;
  }
  return false;
}
