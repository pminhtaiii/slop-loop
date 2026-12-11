/** Constrained non-allowlisted command admission after explicit human approval. */
import { computeActionDigest, computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import type { ActionDecisionReceiptV02, BugTask, RunCommandAction, TaskState } from '../contracts/foundation/uc03.ts';
import type { TrustedHostExpectedContext } from '../uc03/investigation-types.ts';
import type { HostActionContext } from './host-action-context.ts';
import { currentAuthority, pinnedTestPath } from './real-tier-admissions.ts';
import type { RealTierAssembly } from './real-tier-assembly.ts';
import type { RealTierBoundOwners } from './real-tier-owners.ts';
import { repositoryActionDecision } from './real-tier-patch-gate.ts';
import { bindRealTierActionDecision } from './real-tier-plan-context.ts';
import {
  admitCommandView,
  approvedPlanApprovalContext,
  approvedPlanBindingDigest,
  approvedPlanFacts,
  buildCommandAdmissionContext,
  evaluationReceiptBody,
  executorIdentityOf,
} from './real-tier-verify-admission.ts';

type CheckAdmission = Awaited<ReturnType<NonNullable<TrustedHostExpectedContext['admissionContextForCheck']>>>;

export type ConstrainedCommandAdmission = { readonly outcome: 'pending-approval'; readonly decisionId: string } | { readonly outcome: 'admitted'; readonly context: NonNullable<CheckAdmission> };

const SAFE_CONSTRAINED_ARG = /^[A-Za-z0-9._/:=-]{1,256}$/;

async function existingDecisionForAction(
  owners: RealTierBoundOwners,
  taskId: string,
  actionId: string,
): Promise<{ readonly decisionId: string; readonly status: 'pending' | 'approved' | 'rejected' | 'expired' | 'invalid' | 'stale' } | undefined> {
  const first = await owners.approvalService.history(taskId, 1);
  let latestId: string | undefined;
  for (let page = 1; page <= first.pageCount; page++) {
    const current = page === 1 ? first : await owners.approvalService.history(taskId, page);
    const entries: unknown = JSON.parse(current.content);
    if (!Array.isArray(entries)) return undefined;
    for (const entry of entries) {
      if (
        typeof entry === 'object' &&
        entry !== null &&
        entry.kind === 'request' &&
        typeof entry.decisionId === 'string' &&
        (entry.decisionId === actionId || entry.decisionId.startsWith(`${actionId}.r`))
      ) {
        latestId = entry.decisionId;
      }
    }
  }
  if (latestId === undefined) return undefined;
  const resolved = await owners.approvalService.resolve(latestId);
  return { decisionId: latestId, status: resolved.status };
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
  const head = owners.statePort.readControlHead(state.taskId);
  const ownerAuthority = head?.activeAuthorityRef;
  if (!ownerAuthority) return undefined;
  const approvalOwner = {
    policyIdentity: ownerAuthority,
    decisionAuthorityGeneration: ownerAuthority.decisionAuthorityGeneration,
    controlVersion: head.controlVersion,
    epoch: head.epoch,
  };
  const planApproved = await owners.statePort.planDecisionIsApproved(decisionRef, approvedPlanApprovalContext(task, state, approvalOwner, plan, decisionRef));
  if (!planApproved) return undefined;

  // Idempotent return when this exact action already owns the active waiting request.
  if (listed.control.mode === 'waiting' && listed.control.pendingDecisionId) {
    const pendingId = listed.control.pendingDecisionId;
    if (pendingId !== action.actionId && !pendingId.startsWith(`${action.actionId}.r`)) return undefined;
    const shown = await owners.approvalService.show(state.taskId, pendingId);
    if (shown.binding.normalizedActionDigest !== computeActionDigest(action) || shown.binding.repositoryRevisionDigest !== state.repositoryRevisionDigest) {
      return undefined;
    }
    return { outcome: 'pending-approval', decisionId: pendingId };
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
    consequences: 'Risk: HIGH. Runs constrained pytest command in read-only repository container',
    verificationStatus: 'Command has not executed; container remains read-only',
  };
  await source.register({ action, facts, elements });
  const evaluation = await owners.approvalService.evaluatePolicy(action, {
    planApplicability: 'approved-plan',
    planBindingDigest,
    planDecisionRef: decisionRef,
  });
  if (evaluation.result === 'FORBIDDEN') return undefined;

  let actionDecision: ActionDecisionReceiptV02 | undefined;
  if (evaluation.result === 'APPROVAL_REQUIRED') {
    const existing = await existingDecisionForAction(owners, state.taskId, action.actionId);
    if (!existing || existing.status === 'rejected' || existing.status === 'expired' || existing.status === 'stale') {
      if (listed.control.mode !== 'runnable') return undefined;
      const targetDecisionId = !existing ? action.actionId : `${action.actionId}.r${owner.controlVersion}`;
      if (existing) await bindRealTierActionDecision(owners.contextSource, facts.taskId, action.actionId, targetDecisionId);
      const pending = await owners.approvalService.requestDecision({
        decisionId: targetDecisionId,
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
    if (existing.status === 'pending') return { outcome: 'pending-approval', decisionId: existing.decisionId };
    const resolved = await owners.approvalService.resolve(existing.decisionId);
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
  return {
    outcome: 'admitted',
    context: buildCommandAdmissionContext({
      task,
      state,
      action,
      owner,
      plan,
      planBindingDigest,
      decisionRef,
      view,
      evaluationBody: evaluationReceiptBody(evaluation),
      actionDecision,
    }),
  };
}
