import assert from 'node:assert/strict';
import { reviewFixture } from './task-review.fixture.ts';
import type { RepairAssignment, CorrectionOwner } from '../../../src/runtime/task-review-assignment.ts';
import { createHostCoderGeneration } from '../../../src/runtime/host-coder.ts';
import { createFixtureBugTask, createFixtureTaskState, createFixtureProviderRequest, createFixtureProviderAdmissionContextV02 } from '../support/uc03/port-fixtures.ts';
import { createTestProviderAdmissionTrustedContextV02 } from '../support/uc03/state-fixtures.ts';
import { currentPlanBindingDigest } from '../../../src/uc03/graph-validation.ts';
import { computeCanonicalSha256, type RepositoryPortV02 } from '../../../src/contracts/foundation/uc03.ts';
import { FakeRepositoryPort } from '../support/uc03/fake-repository.ts';
import { computeContextDigest } from '../../../src/foundation/model.ts';
import { computeFileDigest } from '../../../src/foundation/docker-workspace-policy.ts';

interface Fixture extends Awaited<ReturnType<typeof reviewFixture>> {
  readonly assignments: RepairAssignment[];
  readonly attempts: string[];
  readonly authority: { allowed: boolean; grant: boolean };
}

export async function assignmentFixture(limit?: number, advisory = false): Promise<Fixture> {
  const f = await reviewFixture('blocked');
  const resolve = f.repairOwners.resolve;
  const assignments: RepairAssignment[] = [];
  const attempts: string[] = [];
  const authority = { allowed: true, grant: true };
  f.repairOwners.resolve = id => {
    const owner = resolve(id);
    if (!owner?.review) return;
    const { model } = owner.review;
    const correction: CorrectionOwner = {
      ...(limit !== undefined ? { limit } : {}),
      permitted: () => authority.allowed,
      async admit(assignment) {
        assignments.push(assignment);
        const { taskId, projectId } = id;
        return {
          scope: ['main.py'],
          authorize: () => authority.allowed,
          state: () => ({ approval: null, budgets: [{ name: 'tokens', limit: 100, consumed: 1 + attempts.length, reserved: 0 }], evidence: [] }),
          async turn(files) {
            assert.equal(files['main.py'], 'fixed\n');
            const bytes = Object.entries(files)
              .map(([path, text]) => path + '\0' + computeFileDigest(Buffer.from(text)) + '\n')
              .sort()
              .join('');
            const task = createFixtureBugTask({ taskId, repositoryId: projectId, initialRevisionDigest: computeCanonicalSha256(bytes), goal: 'Repair captured line' });
            const state = createFixtureTaskState({
              taskId,
              repositoryId: projectId,
              repositoryRevisionDigest: task.initialRevisionDigest,
              taskContext: task,
              goal: task.goal,
              node: 'Repair',
              latestReviewRef: assignment.binding,
              reviewRefs: [assignment.binding],
              reviewFindings: assignment.reviewFindings,
              plan: {
                planVersion: 1,
                diagnosis: 'missing result',
                suspectedCauseLocations: ['main.py'],
                strategy: 'return',
                scopedChanges: ['main.py'],
                strategyDigest: computeCanonicalSha256('return'),
                checkSetDigest: computeCanonicalSha256(['line']),
                decisionRef: 'dec-plan-001',
                baselineRef: 'baseline-001',
                evidenceRefs: [],
              },
            });
            const provider = createFixtureProviderRequest({ taskId, runId: state.runId, purpose: 'propose-repair', contextDigest: computeContextDigest(state, []) });
            const context = createFixtureProviderAdmissionContextV02({ providerRequest: provider, runnableNode: 'Repair', planBindingDigest: currentPlanBindingDigest(task, state) });
            const generation = createHostCoderGeneration({
              model: {
                provenance: 'mock',
                async propose(state) {
                  attempts.push(state.taskId);
                  assert.deepEqual(
                    state.reviewFindings?.findings.map(item => item.message),
                    ['Missing return value. Impact: callers receive nothing.', 'No logging. Impact: dropped audit event.'],
                  );
                  const content = JSON.stringify({
                    kind: 'propose-patch',
                    proposalId: 'proposal-2',
                    approvedPlanRef: 'dec-plan-001',
                    targetPaths: ['main.py'],
                    diff: '--- a/main.py\n+++ b/main.py\n@@ -1 +1 @@\n-fixed\n+corrected\n',
                  });
                  return { outcome: 'observed', result: { proposal: { proposalId: provider.providerRequestId, content } } };
                },
              },
              repository: new FakeRepositoryPort({ initialRevision: task.initialRevisionDigest, initialFiles: { ...files } }) as unknown as RepositoryPortV02,
              budget: { maxModelCalls: 1, maxActiveMs: 10000, maxRepairs: 1, maxReplans: 0 },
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
              input: { task, state, purpose: 'propose-repair', evidence: [], admission: { request: provider, context, trustedContext: createTestProviderAdmissionTrustedContextV02(context) } },
            };
          },
          async grant(input, patch) {
            if (!authority.grant) return;
            return { actionId: 'patch-2', kind: 'apply_patch', patchContent: patch.diff, targetPaths: patch.targetPaths, baseRevisionDigest: input.state.repositoryRevisionDigest };
          },
        };
      },
    };
    return {
      ...owner,
      correction,
      review: {
        ...owner.review,
        model: {
          ...model,
          async propose(...args: Parameters<typeof model.propose>) {
            const reply = await model.propose(...args);
            if (reply.outcome !== 'observed') return reply;
            const issue = {
              file: 'main.py',
              line: 1,
              side: 'new',
              severity: advisory ? 'warning' : 'error',
              evidenceRef: 'criteria',
              message: 'Missing return value. Impact: callers receive nothing.',
            };
            const findings =
              args[2].providerRequestId === 'req-standards'
                ? [issue, { ...issue, severity: 'warning', message: 'Naming preference. Impact: readability.' }]
                : [issue, { ...issue, message: 'No logging. Impact: dropped audit event.' }];
            return { ...reply, result: { proposal: { proposalId: args[2].providerRequestId, content: JSON.stringify({ status: 'findings', findings }) } } };
          },
        },
      },
    };
  };
  return { ...f, assignments, attempts, authority };
}
