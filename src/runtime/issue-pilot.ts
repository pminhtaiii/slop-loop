import type { IncomingMessage, ServerResponse } from 'node:http';
import { createIssueReader, type IssueSource, type ImportedIssue } from './issue-pilot-import.ts';
import { readBody, sendJson, only, isObj } from './workspace-ui-repair-request.ts';

export type { ImportedIssue };
export interface IssuePilotConfig extends IssueSource {
  readonly continueIssue?: (report: ImportedIssue, action: Readonly<Record<string, unknown>>, signal: AbortSignal) => Promise<unknown>;
}

/** The caller enforces Studio operator authentication. Never forward a
 * client-supplied report. Every continuation re-reads the registered source.
 * Workflow-specific action validation and replay belong to its owner.
 */
export function createIssuePilot(config: IssuePilotConfig): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const read = createIssueReader(config);
  const { continueIssue } = config;
  if (continueIssue !== undefined && typeof continueIssue !== 'function') throw Error('INVALID_ISSUE_HANDLER');
  return async (req, res) => {
    if (req.method !== 'POST') return sendJson(res, 405, { status: 'blocked' });
    const body = await readBody(req);
    if (Array.isArray(body)) return sendJson(res, body[0], { status: 'blocked' });
    const { url, action, digest } = body;
    if (
      typeof url !== 'string' ||
      !only(body, action === undefined ? ['url'] : ['url', 'action', 'digest']) ||
      (action !== undefined && (!continueIssue || !isObj(action) || typeof digest !== 'string' || !/^[a-f0-9]{64}$/u.test(digest)))
    )
      return sendJson(res, 400, { status: 'blocked' });
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
    const result = await read(url, signal);
    if (result.status !== 'ready') return sendJson(res, 200, result);
    if (!continueIssue || !isObj(action)) return sendJson(res, 200, { ...result, automatic: Boolean(continueIssue) });
    if (result.report.digest !== digest) return sendJson(res, 409, { status: 'blocked', reason: 'Issue changed. Refresh before continuing.' });
    signal.throwIfAborted();
    const interrupted = new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(Error('INTERRUPTED')), { once: true }));
    const outcome = await Promise.race([interrupted, continueIssue(result.report, action, signal)]);
    sendJson(res, 200, { ...result, result: outcome });
  };
}
