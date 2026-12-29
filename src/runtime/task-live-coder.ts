import type { ApprovedInvestigation } from './task-host.ts';
import { computeCanonicalSha256, type TaskState } from '../contracts/foundation/uc03.ts';
import { computeFileDigest } from '../foundation/docker-workspace-policy.ts';
import { computeContextDigest } from '../foundation/model.ts';
import { createCoderAgentV02 } from '../uc03/agent.ts';
import { digest, ensure } from './task-state.ts';
import { approved } from './task-live-plan.ts';
import { admittedFiles, type Authority } from './task-live-config.ts';
import { admitProvider } from './task-live-admission.ts';
import { provider } from './task-live-provider.ts';
import type { RepairPlan } from './task-pipeline.ts';

async function denied(): Promise<never> {
  throw Error('Direct access denied');
}

export function coderPlan(host: Authority, key: string, send: typeof fetch, findings?: TaskState['reviewFindings'], investigation?: ApprovedInvestigation): RepairPlan {
  const { source } = host.scope;
  return {
    scope: [source],
    authorize: (_, delta) => host.current() && Object.keys(delta).every(path => path === source && typeof delta[path] === 'string'),
    state: () => ({
      approval: investigation ? { id: 'plan', status: 'approved', binding: investigation.binding } : null,
      evidence: [host.approval, ...(investigation ? [investigation.evidenceRef] : [])],
      budgets: [{ name: 'corrections', limit: 4, consumed: 0, reserved: 0 }],
    }),
    async turn(files) {
      const revision = computeCanonicalSha256(
        Object.entries(files)
          .map(([path, text]) => path + '\0' + computeFileDigest(Buffer.from(text)) + '\n')
          .sort()
          .join(''),
      );
      const plan = approved(host, revision, findings ? 'Repair' : 'Patch', findings, investigation);
      const { state, task } = plan;
      const evidence = Object.entries(admittedFiles(host.scope, files)).map(([path, boundedExcerpt]) => ({ path, revisionDigest: revision, boundedExcerpt, resultCount: 1, truncated: false }));
      const operation = digest([task.taskId, 'coder', investigation?.assignment ?? findings?.reviewId ?? null]);
      const admission = admitProvider(host, plan, 'coder', operation, computeContextDigest(state, evidence));
      if (!admission) return;
      // Input evidence is supplied in full. There is no repository tool loop or direct write capability.
      const agent = createCoderAgentV02({
        model: provider(host, key, send, undefined, Boolean(investigation), investigation?.assignment),
        repository: { provenance: 'real', listDir: denied, readFile: denied, searchCode: denied, applyPatch: denied, runCommand: denied, runTests: denied, inspectDiff: denied },
        budget: { maxModelCalls: 1, maxActiveMs: 75000, maxRepairs: 1, maxReplans: 0 },
      });
      return { generation: { agent }, input: { task, state, purpose: findings ? 'propose-repair' : 'propose-patch', evidence, admission } };
    },
    async grant(input, patch) {
      ensure(host.current() && patch.targetPaths.length === 1 && patch.targetPaths[0] === source && patch.approvedPlanRef === input.state.plan?.decisionRef);
      return { actionId: patch.proposalId, kind: 'apply_patch', targetPaths: patch.targetPaths, patchContent: patch.diff, baseRevisionDigest: input.state.repositoryRevisionDigest };
    },
  };
}
