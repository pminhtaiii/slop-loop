/**
 * The approved-plan (`Verify`) check admission for the real tier.
 *
 * It binds the current owner head, the approved plan decision and plan binding digest, the current
 * revision and the exact pinned check, and issues a UC-05 receipt for exactly one `run_command` in
 * exactly the manager's measured read-only view. `Repair` re-checks are the same action shape on a
 * new revision, so they resolve through this branch too. Everything it reads is owner state; the
 * receipt is issued by the production UC-05 evaluator (`evaluatePolicyV02`).
 */
import { evaluatePolicyV02, type PolicyFactsV02 } from '../approvals/policy.ts';
import { computeActionDigest, computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import type { ActionDecisionReceiptV02, BugTask, FixPlan, RunCommandAction, TaskState } from '../contracts/foundation/uc03.ts';
import { admissionCommandView } from '../foundation/repository-admission.ts';
import type { IssuedCommandView } from '../foundation/docker-view-builder.ts';
import type { DurableStatePortV02 } from '../persistence/adapters/state-port-v02.ts';
import type { TrustedHostExpectedContext } from '../uc03/investigation-types.ts';
import { type currentAuthority, pinnedTestPath, buildRoleAdmission, approvedRolePlanFacts } from './real-tier-role-admission.ts';
import type { RealTierAssembly } from './real-tier-assembly.ts';
import { executionProfileOf } from './real-tier-execution-profile.ts';

type CheckRequest = Parameters<NonNullable<TrustedHostExpectedContext['admissionContextForCheck']>>[0];
type CheckAdmission = Awaited<ReturnType<NonNullable<TrustedHostExpectedContext['admissionContextForCheck']>>>;

/** Default working directory used when a pinned check omits workingDirectory, matching uc03 verification-checks.ts. */
export const DEFAULT_CHECK_WORKING_DIRECTORY = 'tests';

export { approvedPlanBindingDigest, approvedPlanApprovalContext } from './real-tier-role-admission.ts';

export interface ExecutorIdentitySummary {
  readonly adapterIdentity: string;
  readonly processIncarnation: string;
  readonly fencingGeneration: number;
}

export interface AdmittedCommandView {
  readonly executor: ExecutorIdentitySummary;
  readonly isolationProfileRef: string;
  readonly view: IssuedCommandView['view'];
  readonly measured: NonNullable<IssuedCommandView['measured']>;
}

export function executorIdentityOf(assembly: RealTierAssembly): ExecutorIdentitySummary {
  return {
    adapterIdentity: assembly.executor.getAdapterIdentity(),
    processIncarnation: assembly.executor.getProcessIncarnation(),
    fencingGeneration: assembly.executor.getFencingGeneration(),
  };
}

export function approvedPlanFacts(
  task: BugTask,
  state: TaskState,
  plan: FixPlan,
  decisionRef: string,
  owner: NonNullable<Awaited<ReturnType<typeof currentAuthority>>>,
  planBindingDigest: string,
  action: RunCommandAction,
): PolicyFactsV02 {
  return {
    ...approvedRolePlanFacts(task, state, plan, decisionRef, owner, planBindingDigest, action.purpose ?? 'reproduction', computeActionDigest(action)),
    command: {
      executableRef: action.executable,
      resolvedExecutable: action.executable,
      workingDirectoryRef: 'repository-root',
      workingDirectory: action.workingDirectory,
      constrainedCapability: 'constrained-tests',
    },
  };
}

export async function admitCommandView(
  assembly: RealTierAssembly,
  state: TaskState,
  testPath: string,
  owner?: NonNullable<Awaited<ReturnType<typeof currentAuthority>>>,
): Promise<AdmittedCommandView | undefined> {
  const manager = assembly.workspaceManager;
  const executor = executorIdentityOf(assembly);
  if (!executor.adapterIdentity || !executor.processIncarnation) return undefined;
  const fencingGeneration = await manager.within(state.workspaceId, 'admission-metadata', undefined, async () => manager.getFencingGeneration(state.workspaceId));
  if (executor.fencingGeneration !== fencingGeneration) return undefined;
  const isolationProfileRef = assembly.profile.image.label;
  const reuseBinding =
    owner && computeCanonicalSha256([state.runId, state.taskId, state.repositoryId, owner.epoch, owner.policyIdentity, owner.decisionAuthorityGeneration, executor, isolationProfileRef]);
  const { view } = await manager.admitMeasuredCommandView({ reuseBinding, workspaceId: state.workspaceId, expectedRevisionDigest: state.repositoryRevisionDigest, requiredFiles: [testPath] });
  const issued = await manager.admitMeasuredCommandView({
    reuseBinding,
    workspaceId: state.workspaceId,
    expectedRevisionDigest: state.repositoryRevisionDigest,
    requiredFiles: [testPath],
    trustedIsolationProfileRef: isolationProfileRef,
    ownerView: {
      canonicalRevision: view.canonicalRevisionDigest,
      exclusionsPolicyVersion: view.exclusionsPolicyVersion,
      scratchIdentity: view.scratchIdentity,
      admittedFiles: view.admittedFiles,
      mountedReadOnly: true,
      isolationProfileRef,
    },
  });
  return issued.measured ? { executor, isolationProfileRef, view: issued.view, measured: issued.measured } : undefined;
}

export interface EvaluationBody {
  readonly receiptId: string;
  readonly actionDigest: string;
  readonly freshnessContextDigest: string;
  readonly policyId: string;
  readonly policyVersion: string;
  readonly configId: string;
  readonly configVersion: string;
  readonly decisionAuthorityGeneration: number;
  readonly result: 'ALLOWED' | 'APPROVAL_REQUIRED' | 'FORBIDDEN';
}

/** Foundation's receipt wire shape omits UC-05's schema tag and hashes that exact body. */
export function evaluationReceiptBody(receipt: EvaluationBody): EvaluationBody {
  return {
    receiptId: receipt.receiptId,
    actionDigest: receipt.actionDigest,
    freshnessContextDigest: receipt.freshnessContextDigest,
    policyId: receipt.policyId,
    policyVersion: receipt.policyVersion,
    configId: receipt.configId,
    configVersion: receipt.configVersion,
    decisionAuthorityGeneration: receipt.decisionAuthorityGeneration,
    result: receipt.result,
  };
}

export interface CommandAdmissionContextInput {
  readonly task: BugTask;
  readonly state: TaskState;
  readonly action: RunCommandAction;
  readonly owner: NonNullable<Awaited<ReturnType<typeof currentAuthority>>>;
  readonly plan: FixPlan;
  readonly planBindingDigest: string;
  readonly decisionRef: string;
  readonly view: AdmittedCommandView;
  readonly evaluationBody: EvaluationBody;
  readonly actionDecision?: ActionDecisionReceiptV02 | undefined;
  readonly checkId?: string | undefined;
}

export function buildCommandAdmissionContext({
  task,
  state,
  action,
  owner,
  plan,
  planBindingDigest,
  decisionRef,
  view,
  evaluationBody,
  actionDecision,
  checkId,
}: CommandAdmissionContextInput): NonNullable<CheckAdmission> {
  const profile = executionProfileOf(task, view.isolationProfileRef, state);
  return {
    schemaVersion: '0.2.0',
    subjectKind: 'repository-action',
    planApplicability: 'approved-plan',
    taskStateSchemaVersion: '0.2.0',
    controlSchemaVersion: '0.2.0',
    expectedTaskStateVersion: state.stateVersion,
    expectedControlVersion: owner.controlVersion,
    expectedEpoch: owner.epoch,
    taskId: state.taskId,
    runId: state.runId,
    workspaceId: state.workspaceId,
    repositoryId: state.repositoryId,
    runnableNode: state.node,
    canonicalRevision: state.repositoryRevisionDigest,
    executionProfileId: view.isolationProfileRef,
    action,
    actionDigest: computeActionDigest(action),
    policyAuthorityRef: { ...owner.policyIdentity, decisionAuthorityGeneration: owner.decisionAuthorityGeneration },
    policyEvaluationReceipt: { ...evaluationBody, receiptDigest: computeCanonicalSha256(evaluationBody) },
    ...(actionDecision === undefined ? {} : { actionDecisionReceipt: actionDecision }),
    commandView: admissionCommandView(view.view, view.measured),
    finiteBounds: { ...profile.commandBounds, isolationProfileRef: view.isolationProfileRef },
    reservationRefs: (['task', 'run'] as const).flatMap(scope =>
      ['timeoutMs', 'maxOutputBytes', 'maxCpuSeconds', 'maxMemoryBytes', 'maxProcessCount'].map(kind => `${scope}-${kind}-${action.actionId}`),
    ),
    planBindingDigest,
    planDecisionRef: decisionRef,
    checkSetDigest: plan.checkSetDigest,
    ...(checkId === undefined ? {} : { checkId }),
  };
}

export async function verifyCheckAdmission(
  task: BugTask,
  policyFor: (facts: PolicyFactsV02) => unknown,
  assembly: RealTierAssembly,
  port: DurableStatePortV02,
  { check, action, currentState: state }: CheckRequest,
): Promise<CheckAdmission> {
  if (state.taskId !== task.taskId || (state.node !== 'Verify' && state.node !== 'Repair') || action.kind !== 'run_command') return undefined;
  const admission = await buildRoleAdmission(task, port, { role: 'verify', state });
  if (!admission.ok) return undefined;
  const { plan, decisionRef, planBindingDigest, owner } = admission;
  const pinned = task.requiredChecks.find(candidate => computeCanonicalSha256(candidate) === computeCanonicalSha256(check));
  const testPath = pinned && pinnedTestPath(pinned.argv);
  if (
    !pinned ||
    !testPath ||
    action.purpose !== pinned.purpose ||
    action.executable !== pinned.executable ||
    action.workingDirectory !== (pinned.workingDirectory ?? DEFAULT_CHECK_WORKING_DIRECTORY) ||
    computeCanonicalSha256(action.argv) !== computeCanonicalSha256(pinned.argv)
  )
    return undefined;
  const executor = executorIdentityOf(assembly);
  const view = await admitCommandView(assembly, state, testPath, owner);
  if (!view) return undefined;
  const facts = approvedPlanFacts(task, state, plan, decisionRef, owner, planBindingDigest, action);
  const result = evaluatePolicyV02(policyFor(facts), action, facts, {
    decisionAuthorityGeneration: owner.decisionAuthorityGeneration,
    planApplicability: 'approved-plan',
    planBindingDigest,
    planDecisionRef: decisionRef,
  });
  if (!result.ok || result.receipt.result !== 'ALLOWED' || !(await admission.isCurrent()) || computeCanonicalSha256(executorIdentityOf(assembly)) !== computeCanonicalSha256(executor))
    return undefined;
  return buildCommandAdmissionContext({
    task,
    state,
    action,
    owner,
    plan,
    planBindingDigest,
    decisionRef,
    view,
    evaluationBody: evaluationReceiptBody(result.receipt),
    checkId: check.checkId,
  });
}
