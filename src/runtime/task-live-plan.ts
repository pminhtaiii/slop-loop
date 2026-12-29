/** The operator's approved instruction and exact capture are the authority for this single-file plan. */
import type { ApprovedInvestigation } from './task-host.ts';
import { computeCanonicalSha256 as hash, computeCheckSetDigest, validateBugTask, type BugTask, type TaskState, type VerificationAuthoritySnapshotV02 } from '../contracts/foundation/uc03.ts';
import { FREE_GROQ } from '../contracts/foundation/free-groq.ts';
import type { Authority } from './task-live-config.ts';
import { ensure } from './task-state.ts';
import { currentPlanBindingDigest } from '../uc03/graph-validation.ts';

export interface Diagnostic {
  task: BugTask;
  state: TaskState;
  owner: VerificationAuthoritySnapshotV02;
}
export interface Approved extends Diagnostic {
  decision: string;
  binding: string;
}
export function diagnostic(host: Authority, revision: string, evidenceRef: string): Diagnostic {
  return liveState(host, revision, 'Investigate', 'diagnostic-' + host.approval.slice(0, 32), [evidenceRef]);
}
export function approved(host: Authority, revision: string, node: 'Patch' | 'Repair' | 'Review', findings?: TaskState['reviewFindings'], investigation?: ApprovedInvestigation): Approved {
  const decision = 'plan-' + (investigation?.binding ?? host.approval).slice(0, 32);
  const evidenceRefs = investigation ? [host.approval, investigation.evidenceRef] : [host.approval];
  const base = liveState(host, revision, node, decision, evidenceRefs, findings, investigation);
  return { ...base, decision, binding: currentPlanBindingDigest(base.task, base.state) };
}
function liveState(
  host: Authority,
  revision: string,
  node: 'Investigate' | 'Patch' | 'Repair' | 'Review',
  decision: string,
  evidenceRefs: string[],
  findings?: TaskState['reviewFindings'],
  investigation?: ApprovedInvestigation,
): Diagnostic {
  const { scope, id } = host;
  ensure(host.current() && scope.approved && scope.tree === id.tree);
  const { taskId, projectId } = id,
    runId = 'studio-' + taskId.slice(0, 32);
  const task: BugTask = {
    taskId,
    repositoryId: projectId,
    initialRevisionDigest: revision,
    goal: scope.instruction,
    observedBehavior: 'The selected pytest check failed on the captured tree.',
    expectedBehavior: scope.instruction,
    reproduction: 'Run pytest on ' + scope.test,
    acceptanceCriteria: [scope.instruction, 'Pass ' + scope.test],
    constraints: ['Modify only ' + scope.source, 'Preserve tests and the public API'],
    requiredChecks: [{ checkId: 'pytest', executable: 'python', argv: ['-m', 'pytest', scope.test], purpose: 'focused', timeoutMs: 45000, maxOutputBytes: 65536 }],
    limits: { timeoutMs: 45000, maxOutputBytes: 65536, maxCpuCores: 1, maxMemoryBytes: 268435456, maxPids: 48 },
    budgetLimits: { maxReplanCount: 0, maxTokens: scope.calls * 20480, maxCostUsd: 0, maxRepairAttempts: 3, maxReviewIterations: 8 },
    configId: FREE_GROQ,
    configVersion: '1',
  };
  ensure(validateBugTask(task).ok);
  const state: TaskState = {
    schemaVersion: '0.1.0',
    stateVersion: 1,
    taskId,
    runId,
    workspaceId: id.binding,
    repositoryId: projectId,
    repositoryRevisionDigest: revision,
    goal: task.goal,
    acceptanceCriteria: task.acceptanceCriteria,
    constraints: task.constraints,
    taskContext: task,
    node,
    planVersion: 1,
    replanCount: 0,
    ...(node === 'Investigate'
      ? {}
      : {
          plan: {
            planVersion: 1,
            diagnosis: investigation?.fixPlan.diagnosis ?? task.observedBehavior,
            suspectedCauseLocations: [scope.source],
            strategy: investigation?.fixPlan.strategy ?? scope.instruction,
            scopedChanges: [scope.source],
            strategyDigest: hash(investigation?.fixPlan.strategy ?? scope),
            checkSetDigest: computeCheckSetDigest(task.requiredChecks),
            decisionRef: decision,
            baselineRef: id.tree,
            evidenceRefs,
          },
        }),
    changedPaths: [],
    evidenceRefs,
    risks: [],
    nextAction: node === 'Investigate' ? 'propose-fix-plan' : node,
    approvalDecisionRefs: node === 'Investigate' ? [] : [decision],
    ...(findings ? { reviewFindings: findings, reviewRefs: [findings.reviewId], latestReviewRef: findings.reviewId } : {}),
  };
  const owner: VerificationAuthoritySnapshotV02 = {
    taskId,
    runId,
    stateVersion: state.stateVersion,
    repositoryRevisionDigest: revision,
    controlVersion: 1,
    epoch: 1,
    decisionAuthorityGeneration: 1,
    policyIdentity: { configId: FREE_GROQ, configVersion: '1', policyId: FREE_GROQ, policyVersion: '1', issuerKeyRef: decision },
    controlMode: 'runnable',
    holdRef: null,
    activeClaimId: null,
  };
  return { task, state, owner };
}
