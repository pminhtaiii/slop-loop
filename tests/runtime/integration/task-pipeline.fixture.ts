import assert from 'node:assert/strict';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { captureFixture } from './project-capture.fixture.ts';
import { token } from './project-library.fixture.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import type { RepairOwners } from '../../../src/runtime/task-pipeline.ts';
import { createHostCoderGeneration } from '../../../src/runtime/host-coder.ts';
import { createFixtureBugTask, createFixtureTaskState, createFixtureProviderRequest, createFixtureProviderAdmissionContextV02 } from '../support/uc03/port-fixtures.ts';
import { createTestProviderAdmissionTrustedContextV02 } from '../support/uc03/state-fixtures.ts';
import { currentPlanBindingDigest } from '../../../src/uc03/graph-validation.ts';
import { computeCanonicalSha256, type RepositoryPortV02 } from '../../../src/contracts/foundation/uc03.ts';
import { FakeRepositoryPort } from '../support/uc03/fake-repository.ts';
import { computeContextDigest } from '../../../src/foundation/model.ts';
import { computeFileDigest } from '../../../src/foundation/docker-workspace-policy.ts';

const instruction = 'Repair captured line';
type Fixture = Omit<Awaited<ReturnType<typeof captureFixture>>, 'post' | 'select'> & {
  repairOwners: RepairOwners;
  restart(authority?: 'current' | 'stale' | 'exhausted'): Promise<string>;
  start(): Promise<{ selection: string; taskId: string; receipt: string; instruction: string }>;
  post(suffix: string, body: unknown): Promise<Record<string, unknown> & { verification: Record<string, unknown> | undefined }>;
};
export async function pipelineFixture(mode: 'pass' | 'failed' | 'unavailable' | 'denied' | 'exhausted' | 'reserved' | 'stale' | 'interrupted' = 'pass'): Promise<Fixture> {
  const f = await captureFixture();
  f.save('main.py', 'staged\n');
  f.git('add', 'main.py');
  f.save('main.py', 'captured\n');
  f.save('.env', 'excluded');
  const calls: string[] = [];
  let authority = 'current';
  const repairOwners: RepairOwners = {
    resolve(identity) {
      const { taskId, projectId } = identity;
      return {
        released: true,
        async resumeChecks(checkpoint) {
          assert.equal(checkpoint.taskId, taskId);
          assert.equal(checkpoint.projectId, projectId);
          assert.equal(checkpoint.tree, f.git('rev-parse', 'refs/studio/' + taskId + '/checkpoint^{tree}'));
          return {
            scope: ['main.py'],
            authorize: () => authority !== 'stale',
            state: () => ({ next: 'checks', approval: null, budgets: [{ name: 'tokens', limit: 100, consumed: authority === 'exhausted' ? 100 : 1, reserved: 0 }], evidence: [] }),
          };
        },
        verification: {
          released: true,
          policy: {
            id: 'local',
            target: 'line',
            checks: [{ recipe: 'pytest', environment: 'python312', dependencies: 'locked', selection: 'unit' }],
            allowUnrelated: false,
            retries: 0,
            timeoutMs: 15000,
          },
          permitted: () => true,
          assess: () => 'sensitive',
          independent: () => false,
          async check({ phase, files, identity, recipe }) {
            calls.push(phase);
            const candidate = phase === 'candidate';
            const pass = candidate && mode !== 'failed';
            assert.equal(files['main.py'], candidate ? 'fixed\n' : 'captured\n');
            assert.equal(Object.hasOwn(files, '.env'), false);
            if (candidate) assert.equal(f.git('show', 'refs/studio/' + taskId + '/checkpoint:main.py'), 'fixed');
            if (candidate && mode === 'unavailable') throw Error('runner unavailable');
            return { identity, recipe, passed: pass ? ['line'] : [], failed: pass ? [] : [{ test: 'line', cause: 'wrong' }], stable: true };
          },
        },
        async admit(request) {
          if (mode === 'reserved') calls.push('admit');
          assert.equal(request.instruction, instruction);
          return {
            scope: ['main.py'],
            authorize: event => mode !== 'interrupted' || event !== 'handoff',
            state: () => ({ approval: null, budgets: [{ name: 'tokens', limit: 100, consumed: mode === 'exhausted' ? 100 : 1, reserved: mode === 'reserved' ? 10 : 0 }], evidence: [] }),
            async turn(files) {
              assert.equal(files['main.py'], 'captured\n');
              assert.equal(Object.hasOwn(files, '.env'), false);
              const bytes = Object.entries(files)
                .map(([path, text]) => path + '\0' + computeFileDigest(Buffer.from(text)) + '\n')
                .sort()
                .join('');
              const task = createFixtureBugTask({ taskId, repositoryId: projectId, initialRevisionDigest: computeCanonicalSha256(mode === 'stale' ? 'stale' : bytes), goal: request.instruction });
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
                    calls.push('coder');
                    assert.equal(state.goal, instruction);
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
            async grant(input, patch) {
              calls.push('grant');
              if (mode === 'denied') return;
              return { actionId: 'patch-1', kind: 'apply_patch', patchContent: patch.diff, targetPaths: patch.targetPaths, baseRevisionDigest: input.state.repositoryRevisionDigest };
            },
          };
        },
      };
    },
  };
  const open = () =>
    startWorkspaceUiServer({
      port: 0,
      token,
      standalone: true,
      uc02TargetUrl: 'http://127.0.0.1:1',
      studio: { projects: { directory: f.directory, pick: async () => f.root, repairOwners } },
    });
  let server = await open();
  async function post(suffix: string, body: unknown) {
    const response = await fetch(server.url + '/api/conversations/projects' + suffix, {
      method: 'POST',
      headers: { 'x-studio-caller': 'test', 'x-operator-token': token, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data: unknown = await response.json();
    assert.ok(isObj(data) && isObj(data.result));
    return Object.assign(data.result, { verification: isObj(data.result.verification) ? data.result.verification : undefined });
  }
  return {
    ...f,
    post,
    calls,
    get url() {
      return server.url;
    },
    async restart(current = 'current') {
      await server.close();
      authority = current;
      server = await open();
      const { selection } = await post('', {});
      assert.equal(typeof selection, 'string');
      return String(selection);
    },
    repairOwners,
    async start() {
      const { selection } = await post('', {});
      const { taskId, receipt } = await post('/task', { selection, requestId: crypto.randomUUID() });
      assert.ok(typeof taskId === 'string' && typeof selection === 'string' && typeof receipt === 'string');
      return { selection, taskId, receipt, instruction };
    },
    async close() {
      await server.close();
      await f.close();
    },
  };
}
