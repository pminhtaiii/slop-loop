import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { fixture, client, token } from './studio-local-projects.fixture.ts';
import type { PartialBaseline, CheckRequest } from '../../../src/runtime/studio-local-readiness.ts';

export async function readinessFixture(): Promise<Awaited<ReturnType<typeof create>>> {
  return create();
}
async function create() {
  const f = fixture();
  const question = Promise.withResolvers<string>();
  const starts: CheckRequest[] = [];
  const required: string[] = [];
  const control: { gate: 'docker' | 'denied' | 'held' | 'approved' | 'timeout'; result: PartialBaseline | 'timeout' } = { gate: 'approved', result: { status: 'passed', collected: 2 } };
  const ui = await startWorkspaceUiServer({
    port: 0,
    targetUrl: 'http://127.0.0.1:1',
    token,
    studio: {
      targets: {
        current: () => [],
        fetchForRoot: () => {
          throw Error('unexpected host fallback');
        },
        localProjects: {
          profileDirectory: join(f.dir, 'profiles'),
          pickFolder: async () => f.root,
          refresh: async source => ({
            revision: source.revision,
            fetch: async url => {
              const path = new URL(String(url)).pathname;
              f.calls.push(path);
              question.resolve(path);
              return Response.json({
                ok: true,
                result: path.endsWith('/sessions') ? { sessionId: 's', sessionVersion: 1 } : { sessionId: 's', taskId: 't', operationId: 'op', status: 'completed', sessionVersion: 2, result: null },
              });
            },
          }),
          capture: { requiredFiles: () => required },
          checkCatalog: ['pytest', 'unittest'],
          baseline: {
            timeoutMs: 100,
            admit: async request =>
              control.gate === 'timeout'
                ? Promise.withResolvers<never>().promise
                : control.gate !== 'approved'
                  ? control.gate
                  : {
                      run: async () => {
                        starts.push(request);
                        return control.result === 'timeout' ? Promise.withResolvers<never>().promise : control.result;
                      },
                    },
          },
        },
      },
    },
  });
  const request = client(ui.url);
  await request('targets', {});
  const rows = (await (await request('targets')).json()) as { result: { selection: string }[] };
  const selection = rows.result[0]?.selection;
  if (!selection) throw Error('selection');
  const check = async (key: string, choice?: string) => ((await (await request('targets', { action: 'validate', selection, key, choice })).json()) as { result: unknown }).result;
  return {
    ...f,
    ui,
    question: question.promise,
    control,
    starts,
    required,
    check,
    selection,
    request,
    write: (name: string, value: string) => writeFileSync(join(f.root, name), value),
    close: async () => {
      await ui.close();
      f.cleanup();
    },
  };
}
