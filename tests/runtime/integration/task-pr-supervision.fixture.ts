import assert from 'node:assert/strict';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import type { WatchOptions } from '../../../src/runtime/task-pr-policy.ts';
import type { PullIdentity } from '../../../src/runtime/task-pr-github.ts';
import { restore } from '../../../src/runtime/task-pr-store.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import { token } from './project-library.fixture.ts';
import type { feedbackFixture } from './task-pr-feedback.fixture.ts';
import type { handoffFixture } from './task-pr-handoff.fixture.ts';

type Source = Awaited<ReturnType<typeof handoffFixture | typeof feedbackFixture>>;

/** A second attached Studio session after a host change, using the original draft and Git checkout. */
export async function reopen(
  f: Source,
  options: WatchOptions = {},
  draft = true,
): Promise<{ close(): Promise<void>; call(intent?: string, binding?: unknown): Promise<Record<string, unknown>>; poll(): Promise<void>; readonly ready: number; messages: unknown[] }> {
  const identities: PullIdentity[] = [];
  await restore(
    f.directory,
    async () => true,
    id => identities.push(id),
  );
  const identity = identities[0];
  assert.ok(identity);
  const { state, baseTip } = f;
  const prefix = 'repos/team/demo';
  const repo = { id: 42, full_name: 'team/demo', default_branch: 'main', visibility: 'private', permissions: { push: true } };
  const user = { id: 101, login: 'ada' };
  const messages: unknown[] = [];
  const source = { id: 'source', body: 'Correct the fallback', updatedAt: '2026-12-01T12:00:00Z', author: { login: 'reviewer', __typename: 'User' }, url: identity.url + '#issuecomment-1' };
  if (!draft) messages.push(source);
  let tick: (() => Promise<void>) | undefined;
  let ready = 0;
  const watch: WatchOptions = {
    intervalMs: 2000,
    windowMs: 120000,
    now: () => 3000,
    schedule(fn) {
      tick = fn;
      return () => {
        tick = undefined;
      };
    },
    handoff: {
      proof(_, head, baseTip) {
        return { head, baseTip, spec: head, verification: head, standards: head, unblocked: true };
      },
      async promote() {
        ready++;
        draft = false;
      },
      async confirm() {
        return 'confirmed';
      },
    },
    conversations: {
      async send(request) {
        assert.equal(request.kind, 'reply');
        messages.push({ ...source, id: 'reply', url: identity.url + '#issuecomment-2', body: request.body, author: { login: user.login, __typename: 'User' } });
      },
      async confirm() {
        return 'confirmed';
      },
    },
    ...options,
  };
  const server = await startWorkspaceUiServer({
    port: 0,
    token,
    standalone: true,
    uc02TargetUrl: 'http://127.0.0.1:1',
    studio: {
      projects: {
        directory: f.directory,
        pick: async () => f.root,
        repairOwners: f.repairOwners,
        localDelivery: f.policy,
        watch,
        publication: {
          async reviewPage({ connection }) {
            return {
              data: {
                repository: { pullRequest: { headRefOid: state.sha, baseRefOid: baseTip, [connection]: { nodes: connection === 'comments' ? messages : [], pageInfo: { hasNextPage: false } } } },
              },
            };
          },
          async github(path) {
            if (path === 'user') return user;
            if (path === prefix) return repo;
            if (path === prefix + '/pulls/17')
              return { number: 17, html_url: identity.url, user, draft, state: 'open', mergeable: true, head: { ref: state.head, sha: state.sha, repo }, base: { ref: 'main', sha: baseTip, repo } };
            if (path === prefix + '/branches/main') return { name: 'main', commit: { sha: baseTip }, protected: false };
            if (path === prefix + '/branches/' + encodeURIComponent(state.head)) return { protected: false, commit: { sha: state.sha } };
            if (path.startsWith(prefix + '/git/matching-refs/heads/'))
              return [state.head, 'main'].map(name => ({ ref: 'refs/heads/' + name, object: { type: 'commit', sha: name === 'main' ? baseTip : state.sha } }));
            if (path.includes('/statuses?') || path.includes('/rules/branches/')) return [];
            if (path.includes('/actions/workflows?')) return { total_count: 0, workflows: [] };
            if (path.includes('/check-runs?')) return { total_count: 0, check_runs: [] };
            throw Error('unexpected read ' + path);
          },
        },
      },
    },
  });
  async function post(path: string, body: unknown) {
    const response = await fetch(server.url + '/api/conversations/projects' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-studio-caller': 'test', 'x-operator-token': token, connection: 'close' },
      body: JSON.stringify(body),
    });
    const reply: unknown = await response.json();
    assert.ok(isObj(reply) && isObj(reply.result), JSON.stringify(reply));
    return reply.result;
  }
  const { selection } = await post('', {});
  return {
    close: () => server.close(),
    call: (intent = 'watch', binding?: unknown) =>
      post('/publication', { selection, taskId: identity.taskId, intent, binding, ...(intent === 'repair-approve' ? { replies: true, resolutions: false } : {}) }),
    async poll() {
      assert.ok(tick);
      await tick();
    },
    get ready() {
      return ready;
    },
    messages,
  };
}
