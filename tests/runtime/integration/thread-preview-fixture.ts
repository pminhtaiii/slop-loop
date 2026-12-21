import { createDeepSeekTransport } from '../../../src/foundation/deepseek-transport.ts';
import { createRunUsageLimiter, type RunUsageCounters } from '../../../src/foundation/run-usage-limit.ts';
import { GEMINI_ENDPOINT } from '../../../src/foundation/gemini.ts';
import { buildTransportPayload } from '../../../src/foundation/model.ts';
import { createFixtureProviderRequest, createFixtureTaskState } from '../support/uc03/port-fixtures.ts';
import { observeSpecialist } from '../../../src/runtime/repair-commentary.ts';
import { splitProposalCommentary } from '../../../src/runtime/specialist-commentary.ts';
import { reportRepairUpdate } from '../../../src/runtime/repair-progress.ts';
import { createServer } from 'node:http';
import { realpathSync } from 'node:fs';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { observeCommentary } from '../../../src/runtime/repair-commentary.ts';
import { observeInvocation } from '../../../src/runtime/repair-tools.ts';
import { withRepairProgress, finishRepairProgress } from '../../../src/runtime/repair-progress.ts';
import { token } from './studio-intake-fixture.ts';
import { high, extract } from './studio-auto-repair-fixture.ts';

interface PreviewFixture {
  ui: Awaited<ReturnType<typeof startWorkspaceUiServer>>;
  effects: string[];
  stopped: string[];
  request: ReturnType<typeof createFixtureProviderRequest>;
  metrics: { calls: number; settles: number };
  counters: () => RunUsageCounters | undefined;
  release: PromiseWithResolvers<undefined>;
  finish: PromiseWithResolvers<undefined>;
  confirmation: PromiseWithResolvers<'stopped' | 'completed' | 'unknown'>;
  close: () => Promise<void>;
}
export async function previewFixture(mode: 'live' | 'timeout' | '429' | 'missing' | 'buffered' = 'live'): Promise<PreviewFixture> {
  const model = 'gemini-3.5-flash-lite';
  const request = createFixtureProviderRequest({ taskId: 'task1', runId: 'run1', modelId: model, purpose: 'propose-plan', maxInputTokens: 16384, maxBillableTokens: 20000 });
  const payload = buildTransportPayload(createFixtureTaskState({ taskId: 'task1', runId: 'run1' }), [], request);
  const limiter = createRunUsageLimiter({ totalModelCalls: 3, perRunInputTokens: 100000, perRunOutputTokens: 100000 });
  const usage = { prompt_tokens: 37, completion_tokens: 153, total_tokens: 190 };
  const start = '{"commentary":{"purpose":"intention","text":"I will inspect';
  const end = ' the failure."},"kind":"stop","proposalId":"private-proposal","reasonCode":"blocked","summary":"ok","evidenceRefs":[]}';
  const metrics = { calls: 0, settles: 0 };
  const adapter = createDeepSeekTransport({
    endpoint: GEMINI_ENDPOINT,
    apiKey: 'controlled-test-key',
    liveStreaming: mode !== 'buffered',
    pricing: { inputRate: 1, outputRate: 1, cacheRate: 1, overheadRate: 0, denominator: 1 },
    runLimiter: {
      ...limiter,
      settle(call, usage) {
        metrics.settles++;
        limiter.settle(call, usage);
      },
    },
    fetch: async () => {
      metrics.calls++;
      if (mode === '429') return new Response('private-response', { status: 429 });
      if (mode === 'timeout') throw new DOMException('private-timeout', 'TimeoutError');
      if (mode === 'buffered') return Response.json({ model, usage, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: start + end } }] });
      return new Response(
        new ReadableStream({
          async start(controller) {
            const send = (content: string, stop = false) =>
              controller.enqueue(
                new TextEncoder().encode(
                  'data: ' +
                    JSON.stringify({
                      model,
                      choices: [{ index: 0, delta: { role: 'assistant', content, reasoning: 'private-reasoning' }, finish_reason: stop ? 'stop' : null }],
                      usage: mode === 'missing' ? undefined : usage,
                    }) +
                    '\n\n',
                ),
              );
            send(start);
            await finish.promise;
            send(end);
            send('', true);
            controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
            controller.close();
          },
        }),
      );
    },
  });
  const release = Promise.withResolvers<undefined>(),
    finish = Promise.withResolvers<undefined>();
  const effects: string[] = [],
    stopped: string[] = [];
  const confirmation = Promise.withResolvers<'stopped' | 'completed' | 'unknown'>();
  const stopExperiment = async (owner: typeof fetch, id: string) => {
    if (owner !== transport) throw Error('Wrong repair owner');
    stopped.push(id);
    return confirmation.promise;
  };
  const transport: typeof fetch = fetch;
  const experiment = { id: 'task1', runId: 'run1', status: 'failed', version: 2 };
  const server = createServer(async (req, res) => {
    req.resume();
    if (req.method === 'GET') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: true, result: req.url === '/api/catalog' ? { profileId: 'python', repositoryIds: ['calc'], checkSetIds: ['unit'] } : { experiment } }));
      return;
    }
    effects.push(req.url ?? '');
    await withRepairProgress(req, res, async admit => {
      admit('task1');
      await observeCommentary(
        'run1',
        () => undefined,
        async tracker => {
          tracker.assign('investigator', 'assignment_start');
          await observeInvocation('read-file', () => release.promise, 'runtime');
          await observeSpecialist(request, async () => {
            const preview = { preview: true as const, role: 'investigator', runId: 'run1', eventId: 'run1:preview:1:1:investigator', assignment: 1, turn: 1, revision: 12, text: 'I will trace' };
            reportRepairUpdate({ ...preview, turn: 2, eventId: 'run1:preview:1:2:investigator' });
            reportRepairUpdate({ ...preview, text: 'private-draft' });
            reportRepairUpdate({ ...preview, revision: 0 });
            const result = await adapter.execute(payload);
            if (!('proposal' in result)) return { ok: false };
            const parsed = splitProposalCommentary(result.proposal.content);
            if (parsed.malformed) return { ok: false };
            tracker.onProposal({ role: 'investigator', proposalKind: 'stop', commentary: parsed.commentary });
            return { ok: true };
          });
        },
      );
      finishRepairProgress(res, 200, { ok: true, result: { experiment } });
    });
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error('test host');
  const target = { name: 'Calculator', root: realpathSync('.'), language: 'python', revision: 'one', repair: { profileId: 'python', repositoryId: 'calc', checkSetId: 'unit' } };
  const common = { allowed: true, permitsText: () => true, maxCalls: 3, maxConcurrent: 1, maxTokens: 500000, timeoutMs: 5000 };
  const ui = await startWorkspaceUiServer({
    port: 0,
    targetUrl: 'http://127.0.0.1:' + addr.port,
    token,
    studio: {
      targets: { current: () => [target], fetchForRoot: () => transport, stopExperiment },
      auto: { ...common, complete: async () => high },
      intake: { ...common, complete: async body => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(extract(JSON.parse(body).messages[1].content)) } }] }) },
    },
  });
  return {
    ui,
    effects,
    metrics,
    request,
    counters: () => limiter.countersFor('task1', 'run1'),
    release,
    finish,
    confirmation,
    stopped,
    close: async () => {
      confirmation.resolve('unknown');
      release.resolve(undefined);
      finish.resolve(undefined);
      await ui.close();
      server.closeAllConnections();
      server.close();
    },
  };
}
