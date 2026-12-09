/**
 * Local UC-04 task control & recovery endpoints (`pause`, `resume`, `compact`)
 * for the Coding Agent Studio UI (`workspace-ui`).
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { runCli } from '../persistence/cli.ts';
import { DurableStore } from '../persistence/store.ts';

const SAFE_TASK_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const TASK_ACTION_RE = /^\/api\/uc04\/tasks\/([^/]+)\/(pause|resume|compact)$/u;

export interface WorkspaceUc04TaskContext {
  readonly repoRoot: string;
  readonly storeRoot: string;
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

/**
 * Handles `POST /api/uc04/tasks/:taskId/(pause|resume|compact)`.
 * Returns `true` if the route matched, `false` otherwise.
 */
export async function tryHandleWorkspaceUc04TaskApi(req: IncomingMessage, res: ServerResponse, urlPath: string, ctx: WorkspaceUc04TaskContext): Promise<boolean> {
  if ((req.method ?? 'GET') !== 'POST') return false;
  const match = TASK_ACTION_RE.exec(urlPath);
  if (!match) return false;

  let taskId: string;
  try {
    taskId = decodeURIComponent(match[1] ?? '');
  } catch {
    sendJson(res, 400, { ok: false, error: { code: 'INVALID_TASK_ID', message: 'Malformed taskId path segment.' } });
    return true;
  }

  if (!SAFE_TASK_ID.test(taskId)) {
    sendJson(res, 400, { ok: false, error: { code: 'INVALID_TASK_ID', message: 'Invalid taskId format.' } });
    return true;
  }

  const action = match[2] as 'pause' | 'resume' | 'compact';
  const store = new DurableStore(ctx.storeRoot);
  const cliRes = await runCli([action, taskId], store, { repoRoot: ctx.repoRoot });
  if (cliRes.exitCode !== 0) {
    const status = cliRes.output.includes('not found in storage') ? 404 : 409;
    sendJson(res, status, { ok: false, error: { code: 'UC04_TASK_ACTION_FAILED', message: cliRes.output } });
    return true;
  }

  sendJson(res, 200, { ok: true, result: { taskId, action, output: cliRes.output, controlScope: 'workspace-local' } });
  return true;
}
