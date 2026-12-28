import { bindIssueProject } from './issue-live-control.ts';
import { authenticatedOperator, checkpointDigest } from './issue-pilot-checkpoint.ts';
import type { issueThreads, IssueObservation } from './issue-pilot-thread.ts';
import type { createTargetRegistry } from './studio-targets.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createIssueReader, type IssueSource, type ImportedIssue } from './issue-pilot-import.ts';
import { readBody, sendJson, only, isObj } from './workspace-ui-repair-request.ts';

export type { ImportedIssue };
export interface IssuePilotConfig extends IssueSource {
  /** Defaults to 30 seconds. Slow Docker operations may request up to 20 minutes within the shared live pilot deadline. */
  readonly operationTimeoutMs?: number;
  readonly continueIssue?: (
    report: ImportedIssue,
    action: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
    registerCancel?: (cancel: () => boolean) => void,
    observer?: IssueObservation,
  ) => Promise<unknown>;
}

/** Only decorate targets whose signed selection resolves to the registered issue checkout. */
export function threadIssueTarget(
  req: IncomingMessage,
  store: IssuePilotConfig | undefined,
  targets: ReturnType<typeof createTargetRegistry> | undefined,
): { eligible: (selection: unknown) => Promise<boolean>; list: () => Promise<unknown> } {
  const eligible = async (selection: unknown) => {
    if (!store || !targets) return false;
    const target = (await targets.resolve(req, selection))?.target;
    if (target) bindIssueProject(req, target);
    return target?.root === store.source && (target.revision === store.revision || target.revision === store.commit) && (!target.repair || target.repair.repositoryId === store.repositoryId);
  };
  return {
    eligible,
    async list() {
      const rows = (await targets?.list(req)) ?? [];
      if (!store) return rows;
      const issue = { issueProject: store.project, issueCommit: store.commit };
      if (!targets) return [{ name: store.project, ...issue }];
      return Promise.all(rows.map(async row => ((await eligible(row.selection)) ? { ...row, ...issue } : row)));
    },
  };
}

/** The caller enforces Studio operator authentication. Never forward a
 * client-supplied report. Every continuation re-reads the registered source.
 * Workflow-specific action validation and replay belong to its owner.
 */
export function createIssuePilot(
  config: IssuePilotConfig,
  observe?: (req: IncomingMessage, result: unknown) => unknown,
  threads?: ReturnType<typeof issueThreads>,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const read = createIssueReader(config);
  // This authenticated server handles one operator. Only a pending start can register a cancellation.
  const pending = new Map<string, () => boolean>();
  const { continueIssue, operationTimeoutMs = 30000 } = config;
  if (!Number.isSafeInteger(operationTimeoutMs) || operationTimeoutMs < 1 || operationTimeoutMs > 1200000) throw Error('INVALID_OPERATION_TIMEOUT');
  if (continueIssue !== undefined && typeof continueIssue !== 'function') throw Error('INVALID_ISSUE_HANDLER');
  return async (req, res) => {
    if (req.method !== 'POST') return sendJson(res, 405, { status: 'blocked' });
    const body = await readBody(req);
    if (Array.isArray(body)) return sendJson(res, body[0], { status: 'blocked' });
    if (threads && req.headers['x-studio-thread'] === '1' && body['recovery'] !== undefined && req.headers['x-studio-action'] === undefined && req.headers['x-studio-read'] === undefined)
      return threads.recover(req, res, body);
    const { url, action, digest } = body;
    if (
      threads &&
      req.headers['x-studio-thread'] === '1' &&
      req.headers['x-studio-read'] === '1' &&
      req.headers['x-studio-action'] === undefined &&
      body['recovery'] === 'open' &&
      typeof url === 'string' &&
      typeof body['id'] === 'string' &&
      only(body, ['recovery', 'id', 'url'])
    ) {
      const result = await read(url, AbortSignal.timeout(operationTimeoutMs));
      if (result.status !== 'ready') return sendJson(res, 409, { status: 'blocked', recoveryError: result.readUnavailable ? 'read-unavailable' : 'unverified' });
      return threads.open(req, res, body['id'], result.report);
    }
    if (
      typeof url !== 'string' ||
      !only(body, action === undefined ? ['url'] : ['url', 'action', 'digest']) ||
      (action !== undefined && (!continueIssue || !isObj(action) || typeof digest !== 'string' || !/^[a-f0-9]{64}$/u.test(digest)))
    )
      return sendJson(res, 400, { status: 'blocked' });
    const controller = new AbortController();
    const threaded = threads && req.headers['x-studio-thread'] === '1' && req.headers['x-studio-action'] !== undefined;
    if (!threaded && (req.headers['x-studio-read'] !== undefined || req.headers['x-studio-action'] !== undefined)) return sendJson(res, 400, { status: 'blocked' });
    if (!threaded) res.once('close', () => controller.abort());
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(operationTimeoutMs)]);
    const result = await read(url, signal);
    if (result.status !== 'ready') return sendJson(res, 200, { status: result.status, reason: result.reason });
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
    const identity = req.headers['x-operator-token'];
    const run = async (observer?: IssueObservation) =>
      authenticatedOperator
        .run(typeof identity === 'string' ? checkpointDigest(identity) : '', () => Promise.race([interrupted, continueIssue(result.report, action, signal, register, observer)]))
        .finally(() => {
          if (cancel && pending.get(binding) === cancel) pending.delete(binding);
        });
    if (threaded) return threads.accept(req, res, body, binding, run);
    const outcome = await run();
    if (signal.aborted) return sendJson(res, 504, { status: 'blocked', reason: 'Issue operation timed out. Inspect owner state.' });
    sendJson(res, 200, { ...result, result: observe?.(req, outcome) ?? outcome });
  };
}
