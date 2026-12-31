import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import { createHead } from '../../../src/runtime/task-publication-push.ts';
import type { PublicationHost } from '../../../src/runtime/task-publication-cli.ts';
import type { WatchOptions, OwnerPolicy } from '../../../src/runtime/task-pr-policy.ts';
import { restore, transition } from '../../../src/runtime/task-pr-store.ts';
import type { PullIdentity } from '../../../src/runtime/task-pr-github.ts';
import { token } from './project-library.fixture.ts';
import { automaticFixture } from './task-automatic.fixture.ts';

interface WatchState {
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

type RecoverFixture = Omit<Awaited<ReturnType<typeof automaticFixture>>, 'state' | 'restart'> & {
  readonly state: WatchState;
  readonly url: string;
  readonly baseTip: string;
  bare(...args: string[]): string;
  advance(ms?: number): Promise<void>;
  restart(interruption?: 'confirmed' | 'ambiguous'): Promise<void>;
  secondSession(): Promise<(intent: string, binding?: unknown) => Promise<Record<string, unknown>>>;
  publish(): Promise<(intent: string, binding?: unknown) => Promise<Record<string, unknown>>>;
};

export async function recoverFixture(): Promise<RecoverFixture> {
  const f = await automaticFixture();
  const remote = join(f.base, 'origin.git');
  f.git('push', '-q', remote, 'HEAD:refs/heads/main');
  f.git('remote', 'set-url', 'origin', 'git@github.com:team/demo.git');
  const bare = (...args: string[]) => execFileSync('git', ['--git-dir', remote, ...args], { encoding: 'utf8' }).trim();
  const baseTip = bare('rev-parse', 'refs/heads/main');
  let clock = 100;
  let tick: (() => Promise<void>) | undefined;
  const state: WatchState = {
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
  });
  const host: PublicationHost = {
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
    async restart(interruption) {
      await server.close();
      if (interruption) {
        // Simulate the trusted repair host crashing after recording its push intent, before recording the acknowledgement.
        const identities: PullIdentity[] = [];
        await restore(
          f.directory,
          async () => true,
          identity => identities.push(identity),
        );
        const [identity] = identities;
        assert.ok(identity);
        await transition(f.directory, identity, async record => {
          assert.ok(record);
          record.rounds = 2;
          record.operation = { kind: 'push', id: crypto.randomUUID(), head: interruption === 'confirmed' ? state.sha : 'd'.repeat(40), status: 'pending' };
          return record;
        });
      }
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
