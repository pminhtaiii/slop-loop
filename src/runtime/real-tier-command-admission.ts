/** Constrained non-allowlisted command admission after explicit human approval. */
import { computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import type { BugTask, RunCommandAction, TaskState } from '../contracts/foundation/uc03.ts';
import type { TrustedHostExpectedContext } from '../uc03/investigation-types.ts';
import type { HostActionContext } from './host-action-context.ts';
import { currentAuthority, pinnedTestPath } from './real-tier-admissions.ts';
import type { RealTierAssembly } from './real-tier-assembly.ts';
import type { RealTierBoundOwners } from './real-tier-owners.ts';
import { repositoryActionDecision } from './real-tier-patch-gate.ts';
import { admitCommandView, approvedPlanBindingDigest, approvedPlanFacts, buildCommandAdmissionContext, executorIdentityOf } from './real-tier-verify-admission.ts';

type CheckAdmission = Awaited<ReturnType<NonNullable<TrustedHostExpectedContext['admissionContextForCheck']>>>;

export type ConstrainedCommandAdmission = { readonly outcome: 'pending-approval'; readonly decisionId: string } | { readonly outcome: 'admitted'; readonly context: NonNullable<CheckAdmission> };

const SAFE_CONSTRAINED_ARG = /^[A-Za-z0-9._/:=-]{1,256}$/;

async function hasCommittedRequest(owners: RealTierBoundOwners, taskId: string, decisionId: string): Promise<boolean> {
  const first = await owners.approvalService.history(taskId, 1);
  for (let page = 1; page <= first.pageCount; page++) {
    const current = page === 1 ? first : await owners.approvalService.history(taskId, page);
    const entries: unknown = JSON.parse(current.content);
    if (!Array.isArray(entries)) return false;
    if (entries.some(entry => typeof entry === 'object' && entry !== null && entry.kind === 'request' && entry.decisionId === decisionId)) return true;
  }
  return false;
}

/** Admits a supported constrained command outside the allowlist only after explicit human approval. */
export async function constrainedCommandAdmission(
  task: BugTask,
  assembly: RealTierAssembly,
  owners: RealTierBoundOwners,
  action: RunCommandAction,
  state: TaskState,
): Promise<ConstrainedCommandAdmission | undefined> {
  if (state.taskId !== task.taskId || (state.node !== 'Verify' && state.node !== 'Patch' && state.node !== 'Repair') || action.kind !== 'run_command') return undefined;
  const plan = state.plan;
  const decisionRef = plan?.decisionRef;
  const planBindingDigest = decisionRef === undefined ? undefined : approvedPlanBindingDigest(task, state, decisionRef);
  if (!plan || !decisionRef || !planBindingDigest) return undefined;
  const testPath = pinnedTestPath(action.argv);
  if (
    action.executable !== 'pytest' ||
    !testPath ||
    action.workingDirectory !== '/workspace/repo' ||
    action.argv.length === 0 ||
    action.argv.length > 32 ||
    action.argv.some(arg => !SAFE_CONSTRAINED_ARG.test(arg) || arg === '-c' || arg === '--eval')
  )
    return undefined;
  const listed = await owners.approvalService.list(state.taskId);
  if (listed.control.mode === 'waiting' && listed.control.pendingDecisionId === action.actionId) {
    return { outcome: 'pending-approval', decisionId: action.actionId };
  }
  const owner = await currentAuthority(owners.statePort, state);
  if (!owner) return undefined;
  const source = owners.contextSource as Partial<HostActionContext>;
  if (typeof source.register !== 'function') return undefined;
  const facts = approvedPlanFacts(task, state, plan, decisionRef, owner, planBindingDigest, action);
  const elements = {
    action: `${action.executable} ${action.argv.join(' ')}`,
    necessity: plan.strategy,
    targets: [testPath],
    consequences: 'Runs constrained pytest command in read-only repository container',
    verificationStatus: 'Command has not executed; container remains read-only',
  };
  await source.register({ action, facts, elements });
  const evaluation = await owners.approvalService.evaluatePolicy(action, {
    planApplicability: 'approved-plan',
    planBindingDigest,
    planDecisionRef: decisionRef,
  });
  if (evaluation.result === 'FORBIDDEN') return undefined;
  let actionDecision: Readonly<Record<string, unknown>> | undefined;
  if (evaluation.result === 'APPROVAL_REQUIRED') {
    const requested = await hasCommittedRequest(owners, state.taskId, action.actionId);
    if (!requested) {
      const pending = await owners.approvalService.requestDecision({
        decisionId: action.actionId,
        actionKind: 'action',
        normalizedActionDigest: facts.registeredActionDigest,
        taskId: facts.taskId,
        workspaceId: facts.workspaceId,
        repositoryRevisionDigest: facts.repositoryRevisionDigest,
        policyId: facts.policyIdentity.policyId,
        policyVersion: facts.policyIdentity.policyVersion,
        status: 'pending',
      });
      return pending.status === 'pending' ? { outcome: 'pending-approval', decisionId: pending.decisionId } : undefined;
    }
    const resolved = await owners.approvalService.resolve(action.actionId);
    if (resolved.status !== 'approved' || !(await owners.approvalService.validateBinding(resolved))) return undefined;
    actionDecision = repositoryActionDecision(await owners.approvalService.issueActionDecision(resolved.decisionId, evaluation.receiptId));
  }
  const view = await admitCommandView(assembly, state, testPath);
  if (
    !view ||
    computeCanonicalSha256((await currentAuthority(owners.statePort, state)) ?? null) !== computeCanonicalSha256(owner) ||
    computeCanonicalSha256(executorIdentityOf(assembly)) !== computeCanonicalSha256(view.executor)
  )
    return undefined;
  const evaluationBody = {
    receiptId: evaluation.receiptId,
    actionDigest: evaluation.actionDigest,
    freshnessContextDigest: evaluation.freshnessContextDigest,
    policyId: evaluation.policyId,
    policyVersion: evaluation.policyVersion,
    configId: evaluation.configId,
    configVersion: evaluation.configVersion,
    decisionAuthorityGeneration: evaluation.decisionAuthorityGeneration,
    result: evaluation.result,
  };
  return {
    outcome: 'admitted',
    context: buildCommandAdmissionContext(task, state, action, owner, plan, planBindingDigest, decisionRef, view, evaluationBody, actionDecision),
  };
}
