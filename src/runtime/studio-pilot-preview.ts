/** A single injected synthetic issue per server. The operator token is checked by Studio before this handler. */
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createDecisionEvaluation } from './studio-decision.ts';
import type { IntakeProvider } from './studio-intake-provider.ts';
import { recommend } from './issue-intent.ts';
import { permitted } from './studio-extraction.ts';
import { readBody, only, idOf, sendJson } from './workspace-ui-repair-request.ts';
export interface PreviewConfig {
  readonly provider: IntakeProvider;
  readonly report: { readonly project: string; readonly revision: string; readonly issueId: string; readonly text: string; readonly comments: readonly string[] };
}
/**
 * Keep up to 256 replay keys for this server instance and synthetic report.
 * Cancel before evaluation reserves a cancelled result. Later retries share
 * the same result. Reject mismatched bindings and excess keys without dispatch.
 */
export function createPreview(config: PreviewConfig): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const { project, revision, issueId, text, comments } = config.report;
  if (
    ![project, revision, issueId, text].every(v => typeof v === 'string' && v.trim() && Buffer.byteLength(v) <= 4096) ||
    !Array.isArray(comments) ||
    comments.length > 20 ||
    !comments.every(c => typeof c === 'string' && Buffer.byteLength(c) <= 4096)
  )
    throw Error('INVALID_PREVIEW');
  const report = { project, revision, issueId, text, comments: [...comments] };
  const binding = randomUUID(),
    input = JSON.stringify({ text, comments });
  const evaluate = createDecisionEvaluation(config.provider);
  const receipts = new Map<string, { result: Promise<string>; controller: AbortController }>();
  async function preview(signal: AbortSignal) {
    if (!permitted(text) || !report.comments.every(permitted) || Buffer.byteLength(input) > 4096) return 'denied';
    const scores = await evaluate(input, signal);
    return typeof scores === 'string' ? scores : recommend(text, report.comments, scores);
  }
  return async (req, res) => {
    if (req.method === 'GET') return sendJson(res, 200, { report, binding });
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'method' });
    const body = await readBody(req);
    if (Array.isArray(body)) return sendJson(res, body[0], { error: 'invalid' });
    const key = idOf(body['idempotencyKey']);
    if (!key || !only(body, ['idempotencyKey', 'binding', 'cancel']) || ('cancel' in body && body['cancel'] !== true) || body['binding'] !== binding) return sendJson(res, 409, { error: 'conflict' });
    let result = receipts.get(key);
    if (!result) {
      if (receipts.size >= 256) return sendJson(res, 429, { error: 'capacity' });
      const controller = new AbortController();
      result = { controller, result: body['cancel'] ? Promise.resolve('cancelled') : preview(controller.signal) };
      receipts.set(key, result);
    }
    if (body['cancel']) result.controller.abort();
    sendJson(res, 200, { recommendation: await result.result });
  };
}
