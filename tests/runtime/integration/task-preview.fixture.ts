import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import { deliveryFixture } from './task-local-delivery.fixture.ts';
import { seedCorrection } from './task-delivery-summary.fixture.ts';
import { token } from './project-library.fixture.ts';

type PreviewFixture = Omit<Awaited<ReturnType<typeof deliveryFixture>>, 'commit' | 'calls'> &
  Awaited<ReturnType<typeof seedCorrection>> & {
    readonly remote: string;
    readonly config: { account: string; push: boolean; defaultBranch: string; missing: boolean };
    readonly calls: readonly string[];
    preview(fields?: Record<string, unknown>): Promise<Record<string, unknown>>;
    bare(...args: string[]): string;
  };

export async function previewFixture(inherited = false): Promise<PreviewFixture> {
  const f = await deliveryFixture();
  if (!inherited) f.git('restore', '--source=HEAD', '--staged', '--worktree', 'main.py');
  f.git('branch', '-M', 'main');
  const remote = join(f.root, '..', 'upstream.git');
  const bare = (...args: string[]) => execFileSync('git', ['--git-dir', remote, ...args], { encoding: 'utf8' }).trim();
  bare('init', '--bare', '-q');
  f.git('push', '-q', remote, 'HEAD:refs/heads/main');
  f.git('remote', 'add', 'origin', 'git@github.com:team/demo.git');
  const receipt = await seedCorrection(f);
  const calls: string[] = [];
  const config = { account: 'ada', push: true, defaultBranch: 'main', missing: false };
  const github = async (path: string) => {
    calls.push(path);
    if (config.missing) throw Error('private detail');
    if (path === 'user') return { login: config.account, id: 101 };
    if (path === 'repos/team/demo') return { full_name: 'team/demo', id: 42, visibility: 'private', permissions: { push: config.push }, default_branch: config.defaultBranch };
    if (path.startsWith('repos/team/demo/rules/branches/')) return [];
    if (path.startsWith('repos/team/demo/git/matching-refs/heads/')) {
      const ref = 'refs/heads/' + decodeURIComponent(path.slice('repos/team/demo/git/matching-refs/heads/'.length));
      const refs = bare('for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads/');
      return refs
        .split('\n')
        .filter(row => row.startsWith(ref))
        .map(row => {
          const [name, sha] = row.split(' ');
          return { ref: name, object: { type: 'commit', sha } };
        });
    }
    throw Error('Unexpected GitHub request');
  };
  const server = await startWorkspaceUiServer({
    port: 0,
    token,
    standalone: true,
    uc02TargetUrl: 'http://127.0.0.1:1',
    studio: { projects: { directory: f.directory, pick: async () => f.root, repairOwners: f.repairOwners, localDelivery: f.policy, publication: { github } } },
  });
  async function post(path: string, body: unknown) {
    const response = await fetch(server.url + '/api/conversations/projects' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-operator-token': token, 'x-studio-caller': 'test', connection: 'close' },
      body: JSON.stringify(body),
    });
    const data: unknown = await response.json();
    assert.ok(isObj(data) && isObj(data.result), JSON.stringify(data));
    return data.result;
  }
  const { selection } = await post('', {});
  const preview = (fields: Record<string, unknown> = {}) => post('/publication', { selection, taskId: receipt.taskId, intent: 'draft', ...fields });
  return {
    ...f,
    ...receipt,
    remote,
    config,
    preview,
    calls,
    bare,
    url: server.url,
    async close() {
      await server.close();
      await f.close();
    },
  };
}
