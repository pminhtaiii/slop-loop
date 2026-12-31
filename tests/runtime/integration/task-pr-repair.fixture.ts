import { digest } from '../../../src/runtime/task-state.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import { createHead } from '../../../src/runtime/task-publication-push.ts';
import type { PublicationHost } from '../../../src/runtime/task-publication-cli.ts';
import type { WatchOptions, OwnerPolicy } from '../../../src/runtime/task-pr-policy.ts';
import { token } from './project-library.fixture.ts';
import { automaticFixture } from './task-automatic.fixture.ts';

interface WatchState {
  onPull?: () => void;
  monitor: boolean;
  comment: string;
  fail: boolean;
  deviation: string;
  lost: boolean;
  conflict: boolean;
  attempts: number;
  protected: boolean;
  draft: boolean;
  closed: boolean;
  base: string;
  hold: 'approval' | 'rejected' | undefined;
  reconciled: number;
  reads: string[];
  writes: number;
  pulls: number;
  head: string;
  sha: string;
  lose: boolean;
  login: string;
  required: string[];
  workflows: number[];
  checks: unknown[];
  statuses: unknown[];
  incomplete: boolean;
  denied: boolean;
  policy: OwnerPolicy | undefined;
  barrier: (() => Promise<void>) | undefined;
}

type RepairFixture = Omit<Awaited<ReturnType<typeof automaticFixture>>, 'state' | 'restart'> & {
  readonly state: WatchState;
  readonly url: string;
  readonly baseTip: string;
  bare(...args: string[]): string;
  advance(ms?: number): Promise<void>;
  restart(): Promise<void>;
  secondSession(): Promise<(intent: string, binding?: unknown) => Promise<Record<string, unknown>>>;
  publish(): Promise<(intent: string, binding?: unknown) => Promise<Record<string, unknown>>>;
};

export async function repairFixture(): Promise<RepairFixture> {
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
    comment: 'Correct fallback',
    fail: false,
    deviation: '',
    lost: false,
    conflict: false,
    attempts: 0,
    protected: false,
    draft: true,
    closed: false,
    base: 'main',
    hold: undefined,
    reconciled: 0,
    reads: [],
    writes: 0,
    pulls: 0,
    head: '',
    sha: '',
    lose: false,
    login: 'ada',
    required: [],
    workflows: [],
    checks: [],
    statuses: [],
    incomplete: false,
    denied: false,
    policy: undefined,
    barrier: undefined,
  };
  const prefix = 'repos/team/demo';
  const repo = { full_name: 'team/demo', id: 42, visibility: 'private', permissions: { push: true }, default_branch: 'main' };
  const user = { login: 'ada', id: 101 };
  const pull = () => ({
    number: 17,
    html_url: 'https://github.com/team/demo/pull/17',
    user,
    head: { ref: state.head, sha: state.sha, repo },
    base: { ref: state.base, sha: baseTip, repo },
    state: state.closed ? 'closed' : 'open',
    draft: state.draft,
    mergeable: !state.conflict,
  });
  const host: PublicationHost = {
    async reviewPage({ connection }) {
      const page = (nodes: unknown[]) => ({ nodes, pageInfo: { hasNextPage: false, endCursor: null } });
      const comment = {
        id: 'review1',
        author: { login: 'senior', __typename: 'User' },
        body: state.comment,
        updatedAt: '2026-11-10T12:00:00Z',
        url: 'https://github.com/team/demo/pull/17#discussion_r1',
      };
      const thread = { id: 'thread1', isResolved: false, isOutdated: false, comments: page([comment]) };
      return { data: { repository: { pullRequest: { headRefOid: state.sha, baseRefOid: baseTip, [connection]: page(connection === 'reviewThreads' ? [thread] : []) } } } };
    },
    async push(input) {
      state.writes++;
      return createHead(input, () => remote);
    },
    async draft(_, input) {
      state.writes++;
      state.head = input.head;
      state.sha = bare('rev-parse', 'refs/heads/' + input.head);
      if (state.lose) return { status: 'unknown' };
      return { status: 'created', pull: pull() };
    },
    async github(path) {
      if (state.sha) state.reads.push(path);
      if (path === 'user') return { ...user, login: state.login };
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
      if (path.startsWith(prefix + '/rules/branches/')) return state.protected ? [{ type: 'update' }] : [];
      if (path === prefix + '/branches/' + encodeURIComponent(state.head)) return { protected: state.protected, commit: { sha: state.sha } };
      if (path === prefix + '/pulls/17') {
        state.pulls++;
        state.onPull?.();
        return pull();
      }
      if (path === prefix + '/branches/main')
        return { name: 'main', commit: { sha: baseTip }, protected: state.required.length > 0, protection: { required_status_checks: { contexts: state.required } } };
      if (path.includes('/actions/workflows?')) return { total_count: state.workflows.length, workflows: state.workflows.map(id => ({ id, state: 'active' })) };
      if (path.includes('/check-runs?')) {
        if (state.denied) throw Error('forbidden');
        const runs = [{ name: 'unit', app: { id: 1 }, status: 'completed', conclusion: 'success', id: 22, head_sha: state.sha }];
        await state.barrier?.();
        return { total_count: runs.length + Number(state.incomplete), check_runs: runs };
      }
      if (path.includes('/statuses?')) return state.statuses;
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
          const passed = input.files['main.py'] === 'fixed\n' || (input.files['main.py'] === 'corrected\n' && !state.fail);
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
    repair: {
      correction: () => digest(delta),
      async apply(plan) {
        state.attempts++;
        if (state.deviation === 'workflow') return { ...plan, delta: { ...delta, '.github/workflows/x.yml': 'change' } };
        if (state.deviation === 'body') return { ...plan, delta: { 'main.py': 'unexplained' } };
        if (state.deviation) return { ...plan, [state.deviation]: 'changed', delta };
        return { ...plan, delta };
      },
      async push(input) {
        state.writes++;
        const { advanceHead } = await import('../../../src/runtime/task-publication-push.ts');
        const result = await advanceHead(input, () => remote);
        state.sha = bare('rev-parse', 'refs/heads/' + state.head);
        if (state.lost) throw Error('acknowledgement lost');
        return result;
      },
    },
    diagnose: ({ findings }) => findings.map(finding => ({ id: finding.id, category: 'correction', reason: finding.summary, file: 'main.py' })),
    intervalMs: 2000,
    windowMs: 120000,
    now: () => clock,
    taskHold: () => state.hold,
    async reconcile(identity, operation) {
      state.reconciled++;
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
    ownerPolicy: () => state.policy,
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
  let active: unknown, activeTask: unknown;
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
    async secondSession() {
      const { selection } = await post('', {});
      return (intent, binding) => post('/publication', { selection, taskId: activeTask, intent, binding });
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
      assert.equal(result.status, state.lose ? 'draft-unknown' : 'published');
      active = selection;
      activeTask = taskId;
      return (intent: string, binding?: unknown) => act(intent, { selection: active, binding });
    },
  };
}
