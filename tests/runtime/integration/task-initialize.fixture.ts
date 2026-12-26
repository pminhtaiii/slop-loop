import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { token } from './project-library.fixture.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import assert from 'node:assert/strict';

interface InitializationFixture {
  readonly base: string;
  readonly root: string;
  readonly directory: string;
  readonly url: string;
  readonly calls: string[];
  readonly control: { beforeCompare: () => void };
  git(...args: string[]): string;
  save(path: string, text: string): void;
  request(path: string, body?: unknown): Promise<Response>;
  post(suffix: string, body: unknown): Promise<Record<string, unknown>>;
  reload(): Promise<unknown>;
  close(): Promise<void>;
}
export async function initialization(taskSetup = true): Promise<InitializationFixture> {
  const base = mkdtempSync(join(tmpdir(), 'studio-setup-'));
  const root = join(base, 'Existing');
  mkdirSync(root);
  const directory = join(base, 'profiles');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
  const save = (p: string, text: string) => writeFileSync(join(root, p), text);
  const calls: string[] = [];
  const control: { beforeCompare: () => void } = { beforeCompare: () => undefined };
  const start = () =>
    startWorkspaceUiServer({
      port: 0,
      token,
      standalone: true,
      uc02TargetUrl: 'http://127.0.0.1:1',
      fetch: async url => {
        calls.push(String(url));
        throw Error('unexpected');
      },
      studio: { projects: { directory, taskSetup, beforeCompare: () => control.beforeCompare(), pick: async () => root } },
    });
  let server = await start();
  const request = (path: string, body?: unknown) =>
    fetch(server.url + '/api/conversations/' + path, {
      headers: { 'x-studio-caller': 'test', 'x-operator-token': token, 'content-type': 'application/json' },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    });
  const post = async (suffix: string, body: unknown) => {
    const response = await request('projects' + suffix, body);
    const value: unknown = await response.json();
    assert.ok(isObj(value) && isObj(value.result), JSON.stringify(value));
    return value.result;
  };
  async function reload() {
    await server.close();
    server = await start();
    const value: unknown = await (await request('targets')).json();
    assert.ok(isObj(value) && Array.isArray(value.result) && isObj(value.result[0]));
    return value.result[0].selection;
  }
  return {
    base,
    root,
    git,
    save,
    calls,
    request,
    post,
    reload,
    directory,
    control,
    get url() {
      return server.url;
    },
    async close() {
      await server.close();
      rmSync(base, { recursive: true, force: true });
    },
  };
}
