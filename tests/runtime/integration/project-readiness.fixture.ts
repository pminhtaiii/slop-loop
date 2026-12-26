import { projectFixture, token } from './project-library.fixture.ts';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import type { BaselineTask } from '../../../src/runtime/project-readiness.ts';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

interface Fixture {
  url: string;
  control: { admission: 'admitted' | 'denied' | 'docker' | 'input'; status: string; collected: number };
  post(suffix: string, body: unknown, caller?: string): Promise<Response>;
  selection: unknown;
  runs: BaselineTask[];
  state(): unknown[];
  save(text: string): void;
  doc(text: string): void;
  check(requestId: string): Promise<unknown>;
  close(): Promise<void>;
}
export async function readinessFixture(): Promise<Fixture> {
  const f = await projectFixture();
  const runs: BaselineTask[] = [];
  const control: Fixture['control'] = { admission: 'admitted', status: 'passed', collected: 3 };
  const server = await startWorkspaceUiServer({
    port: 0,
    token,
    standalone: true,
    uc02TargetUrl: 'http://127.0.0.1:1',
    studio: {
      projects: {
        directory: f.directory,
        pick: async () => f.root,
        checks: ['pytest', 'unittest'],
        refresh: async source => ({
          revision: source.revision,
          fetch: async url => {
            const answer = source.files.find(item => item.path === 'payments.py')?.text;
            const result = String(url).endsWith('/sessions')
              ? { sessionId: 's', sessionVersion: 1 }
              : {
                  sessionId: 's',
                  taskId: 'task',
                  operationId: 'op',
                  sessionVersion: 2,
                  status: 'completed',
                  result: { kind: 'answered', answer, citations: [{ path: 'payments.py', excerpt: answer }] },
                };
            return Response.json({ ok: true, result });
          },
        }),
        baseline: {
          admit: async () =>
            control.admission !== 'admitted'
              ? { status: control.admission }
              : {
                  status: 'admitted',
                  timeoutMs: control.status === 'hang' ? 25 : 5000,
                  run: async (task: BaselineTask) => {
                    runs.push(task);
                    if (control.status === 'hang') return new Promise(() => undefined);
                    if (control.status === 'lost') throw Error('EXCLUDED_CANARY');
                    return { operationId: task.operationId, status: control.status, collected: control.collected };
                  },
                },
        },
      },
    },
  });
  const post = (suffix: string, body: unknown, caller = 'test') =>
    fetch(server.url + '/api/conversations/projects' + suffix, {
      headers: { 'x-studio-caller': caller, 'x-operator-token': token, 'content-type': 'application/json' },
      method: 'POST',
      body: JSON.stringify(body),
    });
  const selected: unknown = await (await post('', {})).json();
  if (!selected || typeof selected !== 'object' || !('result' in selected) || !selected.result || typeof selected.result !== 'object' || !('selection' in selected.result))
    throw Error('Missing project');
  const selection = selected.result.selection;
  return {
    url: server.url,
    control,
    post,
    selection,
    runs,
    state: f.state,
    save: f.save,
    doc: (text: string) => writeFileSync(join(f.root, 'README.md'), text),
    check: async (requestId: string) => (await post('/readiness', { selection, requestId })).json(),
    async close() {
      await server.close();
      await f.close();
    },
  };
}
