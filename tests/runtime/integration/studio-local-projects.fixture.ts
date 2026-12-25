import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';

export const token = 'controlled-local-projects';
export function fixture(): ReturnType<typeof createFixture> {
  return createFixture();
}
function createFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'studio-'));
  const root = join(dir, 'Payments');
  mkdirSync(root);
  function git(...args: string[]) {
    return execFileSync('git', ['-c', 'user.name=Studio', '-c', 'user.email=test@example.org', ...args], { cwd: root, encoding: 'utf8' });
  }
  git('init', '-q');
  writeFileSync(join(root, 'payment.py'), 'amount = 1');
  writeFileSync(join(root, '.env'), 'MARKER_SECRET_ENV');
  writeFileSync(join(root, '.gitignore'), 'ignored.py');
  git('add', '.');
  git('commit', '-qm', 'first');
  writeFileSync(join(root, 'ignored.py'), 'hidden = 123');
  const control = { folder: root as string | undefined, now: 1 };
  const observed: { revision: string; files: Readonly<Record<string, string>> }[] = [];
  const calls: string[] = [];
  const health = { stale: false, offline: false };
  const owner: typeof fetch = async (url, init) => {
    const path = new URL(String(url)).pathname;
    calls.push(path);
    const send = (result: unknown) => Response.json({ ok: true, result });
    if (path === '/api/uc02/sessions') return send({ sessionId: 's', sessionVersion: 1 });
    if (path.endsWith('/tasks')) assert.equal((JSON.parse(String(init?.body)) as { repositoryId: string }).repositoryId, 'workspace');
    return send({ sessionId: 's', taskId: 't', operationId: 'op', status: 'completed', sessionVersion: 2, result: null });
  };
  const start = () =>
    startWorkspaceUiServer({
      port: 0,
      targetUrl: 'http://127.0.0.1:1',
      token,
      studio: {
        targets: {
          current: () => [],
          fetchForRoot: () => {
            throw Error('unexpected dispatch');
          },
          now: () => control.now,
          localProjects: {
            profileDirectory: join(dir, 'profiles'),
            pickFolder: async () => control.folder,
            refresh: async source => {
              observed.push(source);
              if (health.offline) throw Error('offline');
              return { revision: health.stale ? 'old' : source.revision, fetch: owner };
            },
          },
        },
      },
    });
  return { dir, root, git, control, start, calls, observed, health, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
export function client(url: string): (endpoint: string, body?: unknown, caller?: string) => Promise<Response> {
  return (endpoint: string, body?: unknown, caller = 'a') =>
    fetch(url + '/api/conversations/' + endpoint, {
      headers: { 'x-studio-caller': caller, 'x-operator-token': token, 'content-type': 'application/json' },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    });
}
