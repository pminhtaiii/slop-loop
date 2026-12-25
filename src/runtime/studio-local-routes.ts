/** Operator-authenticated Studio project actions. The host owns the folder picker. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { requestTargets } from './studio-targets.ts';
import { sendWorkspaceJsonError } from './workspace-ui-proxy.ts';

export async function projectRoute(req: IncomingMessage, res: ServerResponse, list: (() => Promise<unknown>) | undefined): Promise<void> {
  const pick = requestTargets(req)?.pickLocal;
  try {
    if (req.method === 'POST' && pick) return await pick(req, res);
    if (!list || req.method !== 'GET') return sendWorkspaceJsonError(res, 404, 'UNAVAILABLE', 'Targets unavailable.');
    const rows = await list();
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ok: true, result: rows }));
  } catch {
    sendWorkspaceJsonError(res, 503, 'UNAVAILABLE', 'Targets unavailable.');
  }
}
