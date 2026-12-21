import type { IncomingMessage, ServerResponse } from 'node:http';
import { createIssueReader, type IssueSource, type ImportedIssue } from './issue-pilot-import.ts';
import { readBody, sendJson, only, isObj } from './workspace-ui-repair-request.ts';

export type { ImportedIssue };
export interface IssuePilotConfig extends IssueSource {
  /** Defaults to 30 seconds. Slow Docker operations may request up to 20 minutes within the shared live pilot deadline. */
  readonly operationTimeoutMs?: number;
  readonly continueIssue?: (report: ImportedIssue, action: Readonly<Record<string, unknown>>, signal: AbortSignal, registerCancel?: (cancel: () => boolean) => void) => Promise<unknown>;
}

/** The caller enforces Studio operator authentication. Never forward a
 * client-supplied report. Every continuation re-reads the registered source.
 * Workflow-specific action validation and replay belong to its owner.
 */
export function createIssuePilot(config: IssuePilotConfig, observe?: (req: IncomingMessage, result: unknown) => unknown): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const read = createIssueReader(config);
  // This authenticated server handles one operator. Only a pending start can register a cancellation.
  const pending = new Map<string, () => boolean>();
  const { continueIssue, operationTimeoutMs = 30000 } = config;
  if (!Number.isSafeInteger(operationTimeoutMs) || operationTimeoutMs < 1 || operationTimeoutMs > 1_200_000) throw Error('INVALID_OPERATION_TIMEOUT');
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
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(operationTimeoutMs)]);
    const result = await read(url, signal);
    if (result.status !== 'ready') return sendJson(res, 200, result);
    if (!continueIssue || !isObj(action)) return sendJson(res, 200, { ...result, automatic: Boolean(continueIssue) });
    const binding = JSON.stringify([url, result.report.issueId, digest, action['key']]);
    if (result.report.digest !== digest) {
      if (action['kind'] === 'cancel' && only(action, ['kind', 'key']) && pending.get(binding)?.()) return sendJson(res, 200, { ...result, result: { message: 'Cancelled.' } });
      return sendJson(res, 409, { status: 'blocked', reason: 'Issue changed. Refresh before continuing.' });
    }
    signal.throwIfAborted();
    const interrupted = new Promise<undefined>(resolve => signal.addEventListener('abort', () => resolve(undefined), { once: true }));
    let cancel: (() => boolean) | undefined;
    const register = (stop: () => boolean) => {
      if (!signal.aborted && action['kind'] === 'start' && !pending.has(binding)) {
        cancel = stop;
        pending.set(binding, stop);
      }
    };
    const outcome = await Promise.race([interrupted, continueIssue(result.report, action, signal, register)]).finally(() => {
      if (cancel && pending.get(binding) === cancel) pending.delete(binding);
    });
    if (signal.aborted) return sendJson(res, 504, { status: 'blocked', reason: 'Issue operation timed out. Inspect owner state.' });
    sendJson(res, 200, { ...result, result: observe?.(req, outcome) ?? outcome });
  };
}
