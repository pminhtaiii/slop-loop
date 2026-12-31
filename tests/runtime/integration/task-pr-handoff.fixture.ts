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
  reads: string[];
  writes: number;
  pulls: number;
  head: string;
  sha: string;
  draft: boolean;
  mergeable: boolean | null;
  approved: boolean;
  stale: boolean;
  ready: number;
  confirmed: boolean;
  losesAck: boolean;
  comments: string[];
  onReady?: () => void;
  onProof?: () => void;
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

type WatchFixture = Omit<Awaited<ReturnType<typeof automaticFixture>>, 'state' | 'restart'> & {
  readonly state: WatchState;
  readonly url: string;
  readonly baseTip: string;
  bare(...args: string[]): string;
  advance(ms?: number): Promise<void>;
  scheduled(): boolean;
  restart(): Promise<void>;
  publish(): Promise<(binding?: unknown) => Promise<Record<string, unknown>>>;
};

export async function handoffFixture(monitorOnly = false): Promise<WatchFixture> {
  const f = await automaticFixture();
  const remote = join(f.base, 'origin.git');
  f.git('push', '-q', remote, 'HEAD:refs/heads/main');
  f.git('remote', 'set-url', 'origin', 'git@github.com:team/demo.git');
  const bare = (...args: string[]) => execFileSync('git', ['--git-dir', remote, ...args], { encoding: 'utf8' }).trim();
  const baseTip = bare('rev-parse', 'refs/heads/main');
  let clock = 100;
  let tick: (() => Promise<void>) | undefined;
  const state: WatchState = {
    reads: [],
    writes: 0,
    pulls: 0,
    head: '',
    sha: '',
    draft: true,
    mergeable: true,
    approved: true,
    stale: false,
    ready: 0,
    confirmed: true,
    losesAck: false,
    comments: [],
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
    base: { ref: 'main', sha: baseTip, repo },
    state: 'open',
    draft: state.draft,
    mergeable: state.mergeable,
  });
  const host: PublicationHost = {
    async reviewPage({ connection }) {
      const nodes =
        connection === 'comments'
          ? state.comments.map((body, i) => ({ id: 'source' + i, author: { login: 'dev', __typename: 'User' }, url: pull().html_url + '#issuecomment-' + i, body, updatedAt: '2026-12-01T12:00:00Z' }))
          : [];
      return { data: { repository: { pullRequest: { headRefOid: state.sha, baseRefOid: baseTip, [connection]: { nodes, pageInfo: { hasNextPage: false } } } } } };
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
      if (path.startsWith(prefix + '/rules/branches/')) return [];
      if (path === prefix + '/pulls/17') {
        state.pulls++;
        return pull();
      }
      if (path === prefix + '/branches/main')
        return { name: 'main', commit: { sha: baseTip }, protected: state.required.length > 0, protection: { required_status_checks: { contexts: state.required } } };
      if (path.includes('/actions/workflows?')) return { total_count: state.workflows.length, workflows: state.workflows.map(id => ({ id, state: 'active' })) };
      if (path.includes('/check-runs?')) {
        if (state.denied) throw Error('forbidden');
        const runs = state.checks;
        await state.barrier?.();
        return { total_count: runs.length + Number(state.incomplete), check_runs: runs };
      }
      if (path.includes('/statuses?')) return state.statuses;
      throw Error('unexpected read ' + path);
    },
  };
  const watch: WatchOptions = {
    monitorOnly,
    handoff: {
      proof(identity) {
        state.onProof?.();
        return { head: identity.commit, baseTip, verification: identity.commit, standards: identity.commit, spec: state.stale ? baseTip : identity.commit, unblocked: state.approved };
      },
      async promote(intent) {
        assert.equal(intent.head, state.sha);
        assert.equal(intent.baseTip, baseTip);
        assert.equal(intent.identity.url, pull().html_url);
        assert.ok(state.draft);
        state.ready++;
        state.draft = false;
        state.onReady?.();
        if (state.losesAck) throw Error('Acknowledgement lost');
      },
      async confirm() {
        return state.confirmed ? 'confirmed' : 'ambiguous';
      },
    },
    intervalMs: 2000,
    windowMs: 120000,
    now: () => clock,
    schedule(callback) {
      tick = callback;
      return () => {
        tick = undefined;
      };
    },
    ownerPolicy: () => state.policy,
  };
  const open = () =>
    startWorkspaceUiServer({
      port: 0,
      token,
      standalone: true,
      uc02TargetUrl: 'http://127.0.0.1:1',
      studio: { projects: { directory: f.directory, pick: async () => f.root, repairOwners: f.repairOwners, localDelivery: f.policy, publication: host, watch } },
    });
  let server = await open();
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
      server = await open();
      active = (await post('', {})).selection;
    },
    state,
    baseTip,
    bare,
    async close() {
      await server.close();
      await f.close();
    },
    scheduled: () => !!tick,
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
      active = selection;
      const key = { selection, taskId };
      await post('/progress', { ...key, receipt, instruction });
      assert.equal((await post('/deliver', key)).status, 'delivered');
      const act = (intent: string, extra: Record<string, unknown> = {}) => post('/publication', { selection: active, taskId, intent, ...extra });
      const { binding } = await act('draft', { head: 'repair/watch' });
      const result = await act('approve', { binding });
      assert.equal(result.status, 'published');
      return binding => (binding ? act('watch-follow-up', { binding }) : act('watch'));
    },
  };
}
