import { createHostCoderGeneration } from '../../../src/runtime/host-coder.ts';
import { createFixtureBugTask, createFixtureTaskState, createFixtureProviderRequest, createFixtureProviderAdmissionContextV02 } from '../support/uc03/port-fixtures.ts';
import { createTestProviderAdmissionTrustedContextV02 } from '../support/uc03/state-fixtures.ts';
import { currentPlanBindingDigest } from '../../../src/uc03/graph-validation.ts';
import { computeCanonicalSha256, type RepositoryPortV02 } from '../../../src/contracts/foundation/uc03.ts';
import { FakeRepositoryPort } from '../support/uc03/fake-repository.ts';
import { computeContextDigest } from '../../../src/foundation/model.ts';
import { computeFileDigest } from '../../../src/foundation/docker-workspace-policy.ts';

import { createHead, type Push } from '../../../src/runtime/task-publication-push.ts';
import type { Draft, DraftOutcome, PublicationHost } from '../../../src/runtime/task-publication-cli.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import { token } from './project-library.fixture.ts';
import { automaticFixture } from './task-automatic.fixture.ts';

const instruction = 'Repair captured line';
interface Controls {
  account: string;
  visibility: string;
  denied: boolean;
  race: boolean;
  losePush: boolean;
  drift: boolean;
  reject: boolean;
  loseDraft: boolean;
  modify?(pull: Record<string, unknown>): void;
}
type Reply = Record<string, unknown>;
type Fixture = Omit<Awaited<ReturnType<typeof automaticFixture>>, 'repair' | 'control'> & {
  readonly control: Controls;
  readonly pushes: readonly Push[];
  readonly drafts: readonly Draft[];
  readonly instruction: string;
  bare(...args: string[]): string;
  repair(): Promise<{ branch: string; commit: unknown; act(fields: Reply, caller?: string): Promise<Reply>; preview(head: string): Promise<Reply> }>;
};
export async function publicationFixture(combined = false): Promise<Fixture> {
  const f = await automaticFixture();
  const prompt = combined ? instruction + ' and open a draft PR' : instruction;
  if (combined) {
    const resolve = f.repairOwners.resolve;
    f.repairOwners.resolve = id => {
      const owner = resolve(id);
      assert.ok(owner);
      return {
        ...owner,
        async admit(request) {
          assert.equal(request.instruction, prompt);
          const plan = await owner.admit({ ...request, instruction });
          assert.ok(plan);
          const { taskId, projectId } = id;
          // Keep the fixture edit grant but bind the provider turn to the complete combined instruction.
          return {
            ...plan,
            async turn(files) {
              assert.equal(files['main.py'], 'captured\n');
              assert.equal(Object.hasOwn(files, '.env'), false);
              const bytes = Object.entries(files)
                .map(([path, text]) => path + '\0' + computeFileDigest(Buffer.from(text)) + '\n')
                .sort()
                .join('');
              const task = createFixtureBugTask({ taskId, repositoryId: projectId, initialRevisionDigest: computeCanonicalSha256(bytes), goal: request.instruction });
              const state = createFixtureTaskState({
                taskId,
                repositoryId: projectId,
                repositoryRevisionDigest: task.initialRevisionDigest,
                taskContext: task,
                goal: task.goal,
                node: 'Patch',
                plan: {
                  planVersion: 1,
                  diagnosis: 'wrong line',
                  suspectedCauseLocations: ['main.py'],
                  strategy: 'replace',
                  scopedChanges: ['main.py'],
                  strategyDigest: computeCanonicalSha256('replace'),
                  checkSetDigest: computeCanonicalSha256(['line']),
                  decisionRef: 'dec-plan-001',
                  baselineRef: 'baseline-001',
                  evidenceRefs: [],
                },
              });
              const provider = createFixtureProviderRequest({ taskId, runId: state.runId, purpose: 'propose-patch', contextDigest: computeContextDigest(state, []) });
              const context = createFixtureProviderAdmissionContextV02({ providerRequest: provider, runnableNode: 'Patch', planBindingDigest: currentPlanBindingDigest(task, state) });
              const generation = createHostCoderGeneration({
                model: {
                  provenance: 'mock',
                  async propose(state) {
                    assert.equal(state.goal, prompt);
                    const content = JSON.stringify({
                      kind: 'propose-patch',
                      proposalId: 'proposal-1',
                      approvedPlanRef: 'dec-plan-001',
                      targetPaths: ['main.py'],
                      diff: '--- a/main.py\n+++ b/main.py\n@@ -1 +1 @@\n-captured\n+fixed\n',
                    });
                    return { outcome: 'observed', result: { proposal: { proposalId: provider.providerRequestId, content } } };
                  },
                },
                repository: new FakeRepositoryPort({ initialRevision: task.initialRevisionDigest, initialFiles: { ...files } }) as unknown as RepositoryPortV02,
                budget: { maxModelCalls: 1, maxActiveMs: 10000, maxRepairs: 0, maxReplans: 0 },
                guardedRead: {
                  provenance: 'mock',
                  capabilityId: 'read',
                  taskId,
                  workspaceId: state.workspaceId,
                  async mediateRead() {
                    throw Error('Unexpected read');
                  },
                },
                admissionContextForCheck: () => undefined,
              });
              return {
                generation,
                input: { task, state, purpose: 'propose-patch', evidence: [], admission: { request: provider, context, trustedContext: createTestProviderAdmissionTrustedContextV02(context) } },
              };
            },
          };
        },
      };
    };
  }
  const remote = join(f.base, 'origin.git');
  f.git('push', '-q', remote, 'HEAD:refs/heads/main');
  f.git('remote', 'set-url', 'origin', 'git@github.com:team/demo.git');
  const bare = (...args: string[]) => execFileSync('git', ['--git-dir', remote, ...args], { encoding: 'utf8' }).trim();
  const control: Controls = { account: 'ada', visibility: 'private', denied: false, race: false, losePush: false, drift: false, reject: false, loseDraft: false };
  const pushes: Push[] = [];
  const drafts: Draft[] = [];
  const github = async (path: string) => {
    if (path === 'user') return { login: control.account, id: 101 };
    if (path === 'repos/team/demo') return { full_name: 'team/demo', id: 42, visibility: control.visibility, permissions: { push: !control.denied }, default_branch: 'main' };
    if (path.startsWith('repos/team/demo/rules/branches/')) return [];
    const prefix = 'repos/team/demo/git/matching-refs/heads/';
    assert.ok(path.startsWith(prefix));
    const branch = path.slice(prefix.length);
    return bare('for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads/')
      .split('\n')
      .filter(row => row.startsWith('refs/heads/' + branch))
      .map(row => {
        const [ref, sha] = row.split(' ');
        return { ref, object: { sha, type: 'commit' } };
      });
  };
  const host: PublicationHost = {
    github,
    async push(input) {
      pushes.push(input);
      if (control.race) bare('update-ref', 'refs/heads/' + input.head, bare('rev-parse', 'refs/heads/main'));
      const result = await createHead(input, url => {
        assert.equal(url, 'https://github.com/team/demo.git');
        return remote;
      });
      if (control.losePush) throw Error('response lost');
      if (control.drift) control.account = 'drift';
      return result;
    },
    async draft(repository, input): Promise<DraftOutcome> {
      drafts.push(input);
      assert.equal(repository, 'team/demo');
      if (control.reject) return { status: 'rejected' };
      if (control.loseDraft) throw Error('no response');
      const side = (ref: string) => ({ ref, sha: bare('rev-parse', 'refs/heads/' + ref), repo: { full_name: 'Team/Demo', id: 42 } });
      const pull = { number: 17, html_url: 'https://github.com/Team/Demo/pull/17', user: { id: 101, login: 'ada' }, head: side(input.head), base: side(input.base), state: 'open', draft: input.draft };
      control.modify?.(pull);
      return { status: 'created', pull };
    },
  };
  const server = await startWorkspaceUiServer({
    port: 0,
    token,
    standalone: true,
    uc02TargetUrl: 'http://127.0.0.1:1',
    studio: { projects: { directory: f.directory, pick: async () => f.root, repairOwners: f.repairOwners, localDelivery: f.policy, publication: host } },
  });
  async function post(path: string, body: unknown, caller = 'test') {
    const res = await fetch(server.url + '/api/conversations/projects' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-operator-token': token, 'x-studio-caller': caller, connection: 'close' },
      body: JSON.stringify(body),
    });
    const reply: unknown = await res.json();
    assert.ok(isObj(reply) && isObj(reply.result), JSON.stringify(reply));
    return reply.result;
  }
  async function repair() {
    const { selection } = await post('', {});
    const setup = { selection, requestId: crypto.randomUUID(), instruction, source: 'unspecified' };
    const preview = await post('/task', setup);
    const { taskId, receipt, branch } = await post('/task', { ...setup, source: preview.source, policy: preview.policy });
    const key = { selection, taskId };
    const progress = await post('/progress', { ...key, instruction, receipt });
    assert.match(JSON.stringify(progress), /"status":"committed"/);
    const delivery = await post('/deliver', key);
    assert.equal(delivery.status, 'delivered');
    assert.ok(typeof branch === 'string');
    const act = (fields: Record<string, unknown>, caller?: string) => post('/publication', { ...key, ...fields }, caller);
    return { branch, commit: delivery.commit, act, preview: (head: string) => act({ intent: 'draft', head }) };
  }
  return {
    ...f,
    repair,
    bare,
    control,
    pushes,
    drafts,
    instruction: prompt,
    url: server.url,
    async close() {
      await server.close();
      await f.close();
    },
  };
}
