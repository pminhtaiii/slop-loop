import type { QuestionSource } from '../../../src/runtime/project-questions.ts';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';

export const token = 'studio-local-operator';
interface ProjectFixture {
  control: { online: boolean; stale: boolean };
  root: string;
  base: string;
  directory: string;
  linked: string;
  save(s: string): void;
  picks: (string | undefined)[];
  requests: string[];
  state(): unknown[];
  request(path: string, body?: unknown, caller?: string): Promise<Response>;
  readonly url: string;
  expire(): void;
  restart(): Promise<void>;
  close(): Promise<void>;
}
export async function projectFixture(): Promise<ProjectFixture> {
  const base = mkdtempSync(join(tmpdir(), 'studio-library-'));
  const root = join(base, 'Payments');
  const linked = join(base, 'Sandbox');
  const directory = join(base, 'profiles');
  mkdirSync(root);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true });
  git('init', '-q');
  const save = (s: string) => writeFileSync(join(root, 'payments.py'), s);
  save('limit = 7');
  writeFileSync(join(root, '.env'), 'EXCLUDED_CANARY');
  mkdirSync(join(root, 'node_modules'));
  writeFileSync(join(root, 'node_modules', 'dependency.py'), 'EXCLUDED_CANARY');
  writeFileSync(join(root, 'credentials.json'), 'EXCLUDED_CANARY');
  writeFileSync(join(root, '.gitignore'), 'private.py\n');
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '-qm', 'initial');
  git('worktree', 'add', '-q', '--detach', linked);
  writeFileSync(join(root, 'private.py'), 'EXCLUDED_CANARY');
  git('config', 'core.fsmonitor', 'touch sentinel');
  git('config', 'filter.trap.clean', 'touch sentinel');
  writeFileSync(join(root, '.gitattributes'), '*.py filter=trap');
  const state = () => [readFileSync(join(root, '.git', 'index')), git('rev-parse', 'HEAD'), readFileSync(join(root, 'payments.py'), 'utf8'), existsSync(join(root, 'sentinel'))];
  const picks: (string | undefined)[] = [];
  let clock = 0;
  const requests: string[] = [];
  const control = { online: true, stale: false };
  const refresh = async (source: QuestionSource) => {
    requests.push(JSON.stringify(source));
    if (!control.online) throw Error('offline EXCLUDED_CANARY');
    const answer = source.files.find(f => f.path === 'payments.py')?.text;
    const owner: typeof fetch = async (url, init) => {
      requests.push(JSON.stringify([url, init?.body]));
      const path = new URL(String(url)).pathname;
      const result = path.endsWith('/sessions')
        ? { sessionId: 's', sessionVersion: 1 }
        : { sessionId: 's', taskId: 'task', operationId: 'op', sessionVersion: 2, status: 'completed', result: { kind: 'answered', answer, citations: [{ path: 'payments.py', excerpt: answer }] } };
      return Response.json({ ok: true, result });
    };
    return { revision: control.stale ? 'old' : source.revision, fetch: owner };
  };
  const start = () =>
    startWorkspaceUiServer({
      port: 0,
      token,
      uc02TargetUrl: 'http://127.0.0.1:1',
      standalone: true,
      fetch: async url => {
        requests.push(String(url));
        throw Error('unexpected');
      },
      studio: { projects: { directory, refresh, pick: async () => picks.shift(), now: () => clock } },
    });
  let server = await start();
  const request = (path: string, body?: unknown, caller = 'caller') =>
    fetch(server.url + '/api/' + path, {
      headers: { 'x-studio-caller': caller, 'x-operator-token': token, 'content-type': 'application/json' },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    });
  return {
    control,
    root,
    base,
    directory,
    linked,
    save,
    picks,
    requests,
    state,
    request,
    get url() {
      return server.url;
    },
    expire: () => {
      clock += 3600000;
    },
    async restart() {
      await server.close();
      server = await start();
    },
    async close() {
      await server.close();
      rmSync(base, { recursive: true, force: true });
    },
  };
}
