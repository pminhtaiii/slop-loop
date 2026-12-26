import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import type { ProjectSnapshot } from '../../../src/runtime/project-snapshot.ts';
import { token } from './project-library.fixture.ts';

interface CaptureFixture {
  readonly base: string;
  readonly root: string;
  readonly directory: string;
  readonly url: string;
  readonly snapshots: ProjectSnapshot[];
  readonly calls: string[];
  control: { edit: () => void };
  git(...args: string[]): string;
  save(path: string, text: string): void;
  commit(): string;
  state(): unknown[];
  post(suffix: string, body: unknown, caller?: string): Promise<Response>;
  select(): Promise<string>;
  close(): Promise<void>;
}

export async function captureFixture(): Promise<CaptureFixture> {
  const base = mkdtempSync(join(tmpdir(), 'studio-capture-'));
  const root = join(base, 'Checkout'),
    directory = join(base, 'profiles');
  mkdirSync(root);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
  const save = (path: string, text: string) => writeFileSync(join(root, path), text);
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  for (const path of ['main.py', 'a.py', 'b.py', 'notes.md']) save(path, 'initial');
  git('add', '.');
  const commit = () => git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'fixture');
  commit();
  const snapshots: ProjectSnapshot[] = [];
  const calls: string[] = [];
  const control: { edit: () => void } = { edit: () => undefined };
  const server = await startWorkspaceUiServer({
    port: 0,
    token,
    standalone: true,
    uc02TargetUrl: 'http://127.0.0.1:1',
    fetch: async url => {
      calls.push(String(url));
      throw Error('unexpected');
    },
    studio: { projects: { directory, pick: async () => root, onCapture: (s: ProjectSnapshot) => snapshots.push(s), beforeCompare: () => control.edit() } },
  });
  const post = (suffix: string, body: unknown, caller = 'test') =>
    fetch(server.url + '/api/conversations/projects' + suffix, {
      headers: { 'x-studio-caller': caller, 'x-operator-token': token, 'content-type': 'application/json' },
      method: 'POST',
      body: JSON.stringify(body),
    });
  const select = async () => {
    const response = await (await post('', {})).json();
    if (!response || typeof response !== 'object' || !('result' in response)) throw Error('Selection failed');
    const row = response.result;
    if (!row || typeof row !== 'object' || !('selection' in row) || typeof row.selection !== 'string') throw Error('Missing selection');
    return row.selection;
  };
  const state = () => [git('rev-parse', 'HEAD'), git('symbolic-ref', 'HEAD'), readFileSync(join(root, '.git/index')), readFileSync(join(root, 'main.py')), existsSync(join(root, 'sentinel'))];
  return {
    root,
    base,
    directory,
    git,
    save,
    commit,
    state,
    control,
    calls,
    snapshots,
    post,
    select,
    url: server.url,
    async close() {
      await server.close();
      rmSync(base, { recursive: true, force: true });
    },
  };
}
