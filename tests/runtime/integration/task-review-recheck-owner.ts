/** Controlled UC-03 turns for repeated changes to one isolated task. */
import assert from 'node:assert/strict';
import type { RepairAssignment, CorrectionOwner } from '../../../src/runtime/task-review-assignment.ts';
import { createHostCoderGeneration } from '../../../src/runtime/host-coder.ts';
import { createFixtureBugTask, createFixtureTaskState, createFixtureProviderRequest, createFixtureProviderAdmissionContextV02 } from '../support/uc03/port-fixtures.ts';
import { createTestProviderAdmissionTrustedContextV02 } from '../support/uc03/state-fixtures.ts';
import { currentPlanBindingDigest } from '../../../src/uc03/graph-validation.ts';
import { computeCanonicalSha256, type RepositoryPortV02 } from '../../../src/contracts/foundation/uc03.ts';
import { FakeRepositoryPort } from '../support/uc03/fake-repository.ts';
import { computeContextDigest } from '../../../src/foundation/model.ts';
import { computeFileDigest } from '../../../src/foundation/docker-workspace-policy.ts';

export function correctionOwner(assignments: RepairAssignment[], attempts: string[], limit: number): CorrectionOwner {
  return {
    limit,
    permitted: () => true,
    async admit(assignment) {
      const { taskId, projectId } = assignment;
      assignments.push(assignment);
      const round = assignments.length;
      return {
        scope: ['main.py'],
        authorize: () => true,
        state: () => ({ approval: null, budgets: [{ name: 'tokens', limit: 100, consumed: 1 + attempts.length, reserved: 0 }], evidence: [] }),
        async turn(files) {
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
          const provider = createFixtureProviderRequest({
            taskId,
            runId: state.runId,
            purpose: 'propose-repair',
            contextDigest: computeContextDigest(state, []),
            providerRequestId: 'coder-repair-' + round,
            reservationRef: 'coder-reservation-' + round,
          });
          const context = createFixtureProviderAdmissionContextV02({ providerRequest: provider, runnableNode: 'Repair', planBindingDigest: currentPlanBindingDigest(task, state) });
          const generation = createHostCoderGeneration({
            model: {
              provenance: 'mock',
              async propose() {
                attempts.push(taskId);
                assert.ok(round <= limit);
                const hunk = round === 1 ? '@@ -1 +1,2 @@\n-fixed\n+corrected1\n+untouched\n' : '@@ -1 +1 @@\n-corrected' + (round - 1) + '\n+corrected' + round + '\n';
                const content = JSON.stringify({
                  kind: 'propose-patch',
                  proposalId: 'proposal-' + (round + 1),
                  approvedPlanRef: 'dec-plan-001',
                  targetPaths: ['main.py'],
                  diff: '--- a/main.py\n+++ b/main.py\n' + hunk,
                });
                return { outcome: 'observed', result: { proposal: { proposalId: provider.providerRequestId, content } } };
              },
            },
            repository: new FakeRepositoryPort({ initialRevision: task.initialRevisionDigest, initialFiles: { ...files } }) as unknown as RepositoryPortV02,
            budget: { maxModelCalls: 1, maxActiveMs: 10000, maxRepairs: limit, maxReplans: 0 },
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
          return { actionId: 'patch-' + (round + 1), kind: 'apply_patch', patchContent: patch.diff, targetPaths: patch.targetPaths, baseRevisionDigest: input.state.repositoryRevisionDigest };
        },
      };
    },
  };
}
