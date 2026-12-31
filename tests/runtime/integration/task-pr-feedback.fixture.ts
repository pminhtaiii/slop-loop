import { digest } from '../../../src/runtime/task-state.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import { createHead } from '../../../src/runtime/task-publication-push.ts';
import type { PublicationHost } from '../../../src/runtime/task-publication-cli.ts';
import type { WatchOptions } from '../../../src/runtime/task-pr-policy.ts';
import { token } from './project-library.fixture.ts';
import { automaticFixture } from './task-automatic.fixture.ts';

interface WatchState {
  onResolve?: () => void;
  actions: { kind: string; id: string; finding: string; body?: string; thread?: string; head: string }[];
  resolved: boolean;
  replies: unknown[];
  green: boolean;
  monitor: boolean;
  mode: 'normal' | 'ambiguous' | 'denied' | 'drift' | 'failed-resolution' | 'lost';
  general: boolean;
  extra: boolean;
  disputed: boolean;
  authorized: boolean;
  outdated: boolean;
  joined: boolean;
  comment: string;
  attempts: number;
  reads: string[];
  writes: number;
  head: string;
  sha: string;
}

type FeedbackFixture = Omit<Awaited<ReturnType<typeof automaticFixture>>, 'state' | 'restart'> & {
  readonly state: WatchState;
  readonly url: string;
  readonly baseTip: string;
  bare(...args: string[]): string;
  advance(ms?: number): Promise<void>;
  restart(): Promise<void>;
  publish(): Promise<(intent: string, binding?: unknown) => Promise<Record<string, unknown>>>;
};

export async function feedbackFixture(): Promise<FeedbackFixture> {
  const f = await automaticFixture();
  const remote = join(f.base, 'origin.git');
  f.git('push', '-q', remote, 'HEAD:refs/heads/main');
  f.git('remote', 'set-url', 'origin', 'git@github.com:team/demo.git');
  const bare = (...args: string[]) => execFileSync('git', ['--git-dir', remote, ...args], { encoding: 'utf8' }).trim();
  const baseTip = bare('rev-parse', 'refs/heads/main');
  let clock = 100;
  let tick: (() => Promise<void>) | undefined;
  const state: WatchState = {
    monitor: false,
    mode: 'normal',
    general: false,
    extra: false,
    disputed: false,
    authorized: true,
    outdated: false,
    joined: false,
    actions: [],
    resolved: false,
    replies: [],
    green: false,
    comment: 'Correct fallback',
    attempts: 0,
    reads: [],
    writes: 0,
    head: '',
    sha: '',
  };
  const prefix = 'repos/team/demo';
  const repo = { full_name: 'team/demo', id: 42, visibility: 'private', permissions: { push: true }, default_branch: 'main' };
  const user = { login: 'ada', id: 101 };
  const pull = () => ({
    number: 17,
    html_url: 'https://github.com/team/demo/pull/17',
    user,
    head: { ref: state.head, sha: state.sha, repo },
    base: { ref: 'main', sha: baseTip, repo },
    draft: true,
    state: 'open',
    mergeable: true,
  });
  const host: PublicationHost = {
    async reviewPage({ connection }) {
      const page = (nodes: unknown[]) => ({ nodes, pageInfo: { hasNextPage: false, endCursor: null } });
      const comment = {
        id: 'review1',
        author: { login: 'senior', __typename: 'User' },
        body: state.comment,
        updatedAt: '2026-11-10T12:00:00Z',
        url: state.general ? pull().html_url + '#issuecomment-1' : pull().html_url + '#discussion_r1',
      };
      const thread = {
        id: 'thread1',
        isResolved: state.resolved,
        isOutdated: state.outdated,
        comments: page([comment, ...state.replies, ...(state.joined ? [{ ...comment, id: 'joined', body: 'New request', url: pull().html_url + '#discussion_r9' }] : [])]),
      };
      const extra = { ...comment, id: 'new', url: pull().html_url + '#issuecomment-3', body: 'Follow-up question' };
      const comments = state.general ? [comment, ...state.replies] : [];
      if (state.extra) comments.push(extra);
      return {
        data: {
          repository: {
            pullRequest: { headRefOid: state.sha, baseRefOid: baseTip, [connection]: page(connection === 'reviewThreads' && !state.general ? [thread] : connection === 'comments' ? comments : []) },
          },
        },
      };
    },
    async push(input) {
      state.writes++;
      return createHead(input, () => remote);
    },
    async draft(_, input) {
      state.writes++;
      state.head = input.head;
      state.sha = bare('rev-parse', 'refs/heads/' + input.head);
      return { status: 'created', pull: pull() };
    },
    async github(path) {
      if (state.sha) state.reads.push(path);
      if (path === 'user') return user;
      if (path === prefix) return repo;
      if (path.startsWith(prefix + '/git/matching-refs/heads/')) {
        const name = path.slice((prefix + '/git/matching-refs/heads/').length);
        return bare('for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads/')
          .split('\n')
          .filter(line => line.startsWith('refs/heads/' + name))
          .map(line => {
            const [ref, sha] = line.split(' ');
            return { ref, object: { type: 'commit', sha } };
          });
      }
      if (path.startsWith(prefix + '/rules/branches/')) return [];
      if (path === prefix + '/branches/' + encodeURIComponent(state.head)) return { protected: false, commit: { sha: state.sha } };
      if (path === prefix + '/pulls/17') {
        return pull();
      }
      if (path === prefix + '/branches/main') return { name: 'main', commit: { sha: baseTip }, protected: false, protection: { required_status_checks: { contexts: [] } } };
      if (path.includes('/actions/workflows?')) return { total_count: 0, workflows: [] };
      if (path.includes('/check-runs?')) {
        const runs =
          state.writes > 2 && !state.green
            ? [{ name: 'unit', app: { id: 1 }, status: 'in_progress', conclusion: null, id: 23, head_sha: state.sha }]
            : [{ name: 'unit', app: { id: 1 }, status: 'completed', conclusion: 'success', id: 22, head_sha: state.sha }];
        return { total_count: runs.length, check_runs: runs };
      }
      if (path.includes('/statuses?')) return [];
      throw Error('unexpected read ' + path);
    },
  };
  const resolve = f.repairOwners.resolve;
  f.repairOwners.resolve = identity => {
    const owner = resolve(identity);
    assert.ok(owner);
    return {
      ...owner,
      verification: {
        ...owner.verification,
        async check(input) {
          if (!state.attempts) return owner.verification.check(input);
          const passed = input.files['main.py'] === 'fixed\n' || input.files['main.py'] === 'corrected\n';
          return { identity: input.identity, recipe: input.recipe, passed: passed ? ['line'] : [], failed: passed ? [] : [{ test: 'line', cause: 'wrong' }], stable: true };
        },
      },
    };
  };
  const delta = { 'main.py': 'corrected\n' };
  const watch: WatchOptions = {
    get monitorOnly() {
      return state.monitor;
    },
    conversations: {
      async send(request) {
        state.actions.push(request);
        if (state.mode === 'denied' || (state.mode === 'failed-resolution' && request.kind === 'resolve')) throw Error('permission lost');
        if (state.mode === 'drift') state.sha = baseTip;
        if (request.kind === 'reply') {
          state.replies.push({
            id: 'reply1',
            body: request.body,
            author: { login: 'ada', __typename: 'User' },
            updatedAt: '2026-12-01T12:00:00Z',
            url: pull().html_url + (state.general ? '#issuecomment-2' : '#discussion_r2'),
          });
        } else {
          state.onResolve?.();
          state.resolved = true;
        }
        if (state.mode === 'lost') throw Error('acknowledgement lost');
      },
      async confirm(request) {
        return state.mode !== 'ambiguous' && state.actions.some(r => r.id === request.id) ? 'confirmed' : 'ambiguous';
      },
    },
    repair: {
      correction: () => digest(delta),
      async apply(plan) {
        state.attempts++;
        return { ...plan, delta };
      },
      async push(input) {
        state.writes++;
        const { advanceHead } = await import('../../../src/runtime/task-publication-push.ts');
        const result = await advanceHead(input, () => remote);
        state.sha = bare('rev-parse', 'refs/heads/' + state.head);
        return result;
      },
    },
    diagnose: ({ findings }) =>
      findings.map(finding => ({
        id: finding.id,
        category: finding.author === 'ada' ? 'information' : state.disputed ? 'disputed' : 'correction',
        reason: finding.author === 'ada' ? 'Verification report' : finding.summary,
        file: 'main.py',
      })),
    intervalMs: 2000,
    windowMs: 120000,
    now: () => clock,
    async reconcile(identity, operation) {
      return operation.kind === 'push' && operation.head === state.sha && identity.target.head === state.head && bare('rev-parse', 'refs/heads/' + state.head) === operation.head
        ? 'confirmed'
        : 'ambiguous';
    },
    schedule(callback) {
      tick = callback;
      return () => {
        tick = undefined;
      };
    },
  };
  const startServer = () =>
    startWorkspaceUiServer({
      port: 0,
      token,
      standalone: true,
      uc02TargetUrl: 'http://127.0.0.1:1',
      studio: { projects: { directory: f.directory, pick: async () => f.root, repairOwners: f.repairOwners, localDelivery: f.policy, publication: host, watch } },
    });
  let server = await startServer();
  let active: unknown;
  async function post(path: string, body: unknown) {
    const res = await fetch(server.url + '/api/conversations/projects' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-studio-caller': 'test', 'x-operator-token': token, connection: 'close' },
      body: JSON.stringify(body),
    });
    const reply: unknown = await res.json();
    assert.ok(isObj(reply) && isObj(reply.result), JSON.stringify(reply));
    return reply.result;
  }
  return {
    ...f,
    get url() {
      return server.url;
    },
    async restart() {
      await server.close();
      server = await startServer();
      active = (await post('', {})).selection;
    },
    state,
    baseTip,
    bare,
    async close() {
      await server.close();
      await f.close();
    },
    async advance(ms = 2000) {
      clock += ms;
      assert.ok(tick);
      await tick();
    },
    async publish() {
      const { selection } = await post('', {});
      const instruction = 'Repair captured line';
      const setup = { selection, instruction, requestId: crypto.randomUUID(), source: 'unspecified' };
      const start = await post('/task', setup);
      const { taskId, receipt } = await post('/task', { ...setup, source: start.source, policy: start.policy });
      const key = { selection, taskId };
      await post('/progress', { ...key, receipt, instruction });
      assert.equal((await post('/deliver', key)).status, 'delivered');
      const act = (intent: string, extra: Record<string, unknown> = {}) => post('/publication', { ...key, intent, ...extra });
      const { binding } = await act('draft', { head: 'repair/watch' });
      const result = await act('approve', { binding });
      assert.equal(result.status, 'published');
      active = selection;
      return (intent: string, binding?: unknown) => act(intent, { selection: active, binding, ...(intent === 'repair-approve' ? { replies: state.authorized, resolutions: state.authorized } : {}) });
    },
  };
}
