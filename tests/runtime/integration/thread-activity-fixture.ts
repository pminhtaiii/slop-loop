import { createServer } from 'node:http';
import { realpathSync } from 'node:fs';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { observeCommentary } from '../../../src/runtime/repair-commentary.ts';
import { observeInvocation } from '../../../src/runtime/repair-tools.ts';
import { withRepairProgress, finishRepairProgress } from '../../../src/runtime/repair-progress.ts';
import { token } from './studio-intake-fixture.ts';
import { high, extract } from './studio-auto-repair-fixture.ts';

interface Fixture {
  ui: Awaited<ReturnType<typeof startWorkspaceUiServer>>;
  effects: string[];
  stopped: string[];
  release: PromiseWithResolvers<undefined>;
  finish: PromiseWithResolvers<undefined>;
  confirmation: PromiseWithResolvers<'stopped' | 'completed' | 'unknown'>;
  close: () => Promise<void>;
}
export async function activityFixture(options: { stop?: boolean; early?: boolean; custom?: boolean; hold?: boolean } = {}): Promise<Fixture> {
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
  const transport: typeof fetch = options.custom ? (...args) => fetch(...args) : fetch;
  const experiment = { id: 'task1', runId: 'run1', status: options.hold ? 'waiting-approval' : 'failed', version: 2 };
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
          if (options.early) {
            await observeInvocation(
              'run-check',
              async () => {
                throw Error('fail');
              },
              'runtime',
            ).catch(() => undefined);
            return;
          }
          tracker.assign('coder', 'handoff');
          await observeInvocation('apply-patch', async () => undefined, 'coder');
          tracker.assign('reviewer', 'handoff');
          tracker.confirmed('revision_requested');
          tracker.assign('coder', 'handoff');
          await finish.promise;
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
      targets: { current: () => [target], fetchForRoot: () => transport, ...(options.stop ? { stopExperiment } : {}) },
      auto: { ...common, complete: async () => high },
      intake: { ...common, complete: async body => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(extract(JSON.parse(body).messages[1].content)) } }] }) },
    },
  });
  return {
    ui,
    effects,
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
