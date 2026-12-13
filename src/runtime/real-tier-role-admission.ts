/** Owns common owner/plan admission checks; private role rules never accept caller authority. */
import { evaluateProviderAdmissionV02, type PolicyFactsV02 } from '../approvals/policy.ts';
import { computeCanonicalSha256, computeCheckSetDigest, computeRequestContentDigest } from '../contracts/foundation/uc03.ts';
import type {
  BugTask,
  FixPlan,
  ProviderAdmissionContextV02,
  ProviderAdmissionTrustedContextV02,
  ProviderRequest,
  TaskState,
  VerificationApprovalContextV02,
  VerificationAuthoritySnapshotV02,
} from '../contracts/foundation/uc03.ts';
import { normalizePytestSelector } from '../contracts/foundation/uc03/pytest-selector.ts';
import type { DurableStatePortV02 } from '../persistence/adapters/state-port-v02.ts';
import type { UC03CoderAdmission } from '../uc03/graph-types.ts';
import type { RealTierAssembly } from './real-tier-assembly.ts';
import { realTierApprovalProfile } from './real-tier-owners.ts';

/** Bind only to current, runnable, idle owner authority and the same journal/state head. */
export async function currentAuthority(port: DurableStatePortV02, state: TaskState): Promise<VerificationAuthoritySnapshotV02 | undefined> {
  return authorityAtState(port, state);
}

async function authorityAtState(port: DurableStatePortV02, state: TaskState, planDigest?: string): Promise<VerificationAuthoritySnapshotV02 | undefined> {
  const owner = await port.readVerificationAuthoritySnapshot(state.taskId);
  if (!owner || owner.controlMode !== 'runnable' || owner.activeClaimId || owner.holdRef) return undefined;
  const journal = port.getJournalSnapshot(state.taskId) as { readonly controlVersion?: unknown; readonly epoch?: unknown } | null;
  const current = await port.loadTask(state.taskId);
  if (
    !current ||
    current.stateVersion !== state.stateVersion ||
    current.runId !== state.runId ||
    current.node !== state.node ||
    current.workspaceId !== state.workspaceId ||
    current.repositoryId !== state.repositoryId ||
    current.repositoryRevisionDigest !== state.repositoryRevisionDigest ||
    (planDigest !== undefined && (computeCanonicalSha256(current.plan ?? null) !== planDigest || computeCanonicalSha256(state.plan ?? null) !== planDigest)) ||
    owner.runId !== state.runId ||
    owner.stateVersion !== state.stateVersion ||
    owner.repositoryRevisionDigest !== state.repositoryRevisionDigest ||
    journal?.controlVersion !== owner.controlVersion ||
    journal.epoch !== owner.epoch
  )
    return undefined;
  return owner;
}

export function pinnedTestPath(argv: readonly string[]): string | undefined {
  for (const arg of argv) {
    if (!arg.startsWith('tests/')) continue;
    const selector = normalizePytestSelector(arg);
    if (selector?.filePath.endsWith('.py')) return selector.filePath;
  }
  return undefined;
}

export function policyFacts(task: BugTask, state: TaskState, owner: VerificationAuthoritySnapshotV02, purpose: string): PolicyFactsV02 {
  const { policyId, policyVersion, configId, configVersion } = owner.policyIdentity;
  return {
    taskId: state.taskId,
    runId: state.runId,
    workspaceId: state.workspaceId,
    repositoryId: state.repositoryId,
    repositoryRevisionDigest: state.repositoryRevisionDigest,
    taskStateVersion: state.stateVersion,
    taskNode: state.node,
    policyIdentity: { policyId, policyVersion, configId, configVersion },
    registeredActionDigest: computeCanonicalSha256({ taskId: state.taskId, stateVersion: state.stateVersion, purpose }),
    continuationRef: `investigate-${state.stateVersion}`,
    role: 'coder',
    // These admissions expose no mutation, grading, or arbitrary command capability. Commands must
    // additionally match the pinned check and execute only in the manager's filtered read-only view.
    safety: { workspaceContained: true, protectedContentAbsent: true, hiddenGradingAbsent: true, policyBypassAbsent: true, testsPreserved: true, commandSourceWritesAbsent: true, isolated: true },
    patch: null,
    command: null,
    plan: null,
    planApplicability: 'pre-plan-diagnostic',
    diagnosticPurpose: purpose,
    taskCriteriaDigest: computeCanonicalSha256(task.acceptanceCriteria),
    checkSetDigest: computeCheckSetDigest(task.requiredChecks),
    testPath: pinnedTestPath(task.requiredChecks.flatMap(check => check.argv)) ?? null,
    checkId: task.requiredChecks[0]?.checkId ?? null,
    planBindingDigest: null,
    planDecisionRef: null,
    providerRequest: null,
  };
}

/** The plan binding digest `graph-validation.ts` and the UC-05 evaluator both compute for this plan. */
export function approvedPlanBindingDigest(task: BugTask, state: TaskState, decisionRef: string): string | undefined {
  const plan = state.plan;
  if (!plan || plan.decisionRef !== decisionRef) return undefined;
  return computeCanonicalSha256({
    taskId: state.taskId,
    planVersion: plan.planVersion,
    strategyDigest: plan.strategyDigest,
    baselineRef: plan.baselineRef,
    evidenceRefs: plan.evidenceRefs,
    criteriaDigest: computeCanonicalSha256(task.acceptanceCriteria),
    checkSetDigest: plan.checkSetDigest,
    decisionRef,
  });
}

/** Builds the canonical UC-05 verification approval context for an approved fix plan. */
export function approvedPlanApprovalContext(
  task: BugTask,
  state: TaskState,
  owner: Pick<NonNullable<Awaited<ReturnType<typeof currentAuthority>>>, 'policyIdentity' | 'decisionAuthorityGeneration'>,
  plan: FixPlan,
  decisionRef: string,
): VerificationApprovalContextV02 {
  const ownerIdentity = owner.policyIdentity;
  return {
    purpose: 'current-verification',
    expectedIssuerKeyRef: ownerIdentity.issuerKeyRef,
    expectedDecisionAuthorityGeneration: owner.decisionAuthorityGeneration,
    approvalContext: {
      currentTaskId: state.taskId,
      currentWorkspaceId: state.workspaceId,
      currentRepositoryRevisionDigest: state.repositoryRevisionDigest,
      currentPolicyId: ownerIdentity.policyId,
      currentPolicyVersion: ownerIdentity.policyVersion,
      currentNormalizedActionDigest: computeCanonicalSha256({
        actionId: decisionRef,
        kind: 'approve_fix_plan',
        planVersion: plan.planVersion,
        strategyDigest: plan.strategyDigest,
        diagnosisEvidenceRefs: plan.evidenceRefs,
        checkSetDigest: plan.checkSetDigest,
      }),
      currentPlanVersion: plan.planVersion,
      currentStrategyDigest: plan.strategyDigest,
      currentBaselineRef: plan.baselineRef,
      currentEvidenceRefs: [...plan.evidenceRefs],
      currentCriteriaDigest: computeCanonicalSha256(task.acceptanceCriteria),
      currentCheckSetDigest: plan.checkSetDigest,
    },
  };
}

export function approvedRolePlanFacts(
  task: BugTask,
  state: TaskState,
  plan: FixPlan,
  decisionRef: string,
  owner: NonNullable<Awaited<ReturnType<typeof currentAuthority>>>,
  planBindingDigest: string,
  purpose: string,
  actionDigest: string,
): PolicyFactsV02 {
  const ownerIdentity = owner.policyIdentity;
  const criteriaDigest = computeCanonicalSha256(task.acceptanceCriteria);
  const binding = {
    decisionId: decisionRef,
    actionKind: 'fix_plan' as const,
    normalizedActionDigest: computeCanonicalSha256({
      actionId: decisionRef,
      kind: 'approve_fix_plan',
      planVersion: plan.planVersion,
      strategyDigest: plan.strategyDigest,
      diagnosisEvidenceRefs: plan.evidenceRefs,
      checkSetDigest: plan.checkSetDigest,
    }),
    taskId: state.taskId,
    workspaceId: state.workspaceId,
    repositoryRevisionDigest: state.repositoryRevisionDigest,
    policyId: ownerIdentity.policyId,
    policyVersion: ownerIdentity.policyVersion,
    planVersion: plan.planVersion,
    strategyDigest: plan.strategyDigest,
    baselineRef: plan.baselineRef,
    evidenceRefs: [...plan.evidenceRefs],
    criteriaDigest,
    checkSetDigest: plan.checkSetDigest,
    status: 'approved' as const,
  };
  return {
    ...policyFacts(task, state, owner, purpose),
    registeredActionDigest: actionDigest,
    plan: {
      binding,
      context: {
        currentTaskId: state.taskId,
        currentWorkspaceId: state.workspaceId,
        currentRepositoryRevisionDigest: state.repositoryRevisionDigest,
        currentPolicyId: ownerIdentity.policyId,
        currentPolicyVersion: ownerIdentity.policyVersion,
        currentNormalizedActionDigest: binding.normalizedActionDigest,
        currentPlanVersion: plan.planVersion,
        currentStrategyDigest: plan.strategyDigest,
        currentBaselineRef: plan.baselineRef,
        currentEvidenceRefs: [...plan.evidenceRefs],
        currentCriteriaDigest: criteriaDigest,
        currentCheckSetDigest: plan.checkSetDigest,
      },
      materialChange: false,
      replanSlot: null,
    },
    planApplicability: 'approved-plan',
    diagnosticPurpose: null,
    taskCriteriaDigest: null,
    planBindingDigest,
    planDecisionRef: decisionRef,
    testPath: null,
    checkId: null,
    command: null,
  };
}

export type RoleAdmissionRefusal = 'task-state-invalid' | 'plan-not-approved' | 'owner-unavailable' | 'decision-generation-mismatch';
export interface RoleAdmissionRequest {
  readonly role: 'coder' | 'reviewer' | 'patch' | 'verify' | 'command' | 'consequential';
  readonly state: TaskState;
  readonly requestedTask?: BugTask;
  readonly purpose?: string;
}
interface ProviderBounds {
  readonly maxInputTokens: number;
  readonly maxOutputTokens: number;
  readonly maxBillableTokens: number;
  readonly maxCostUsd: number;
  readonly maxReviewerIterations?: number;
}
export interface RoleAdmission {
  readonly ok: true;
  readonly owner: VerificationAuthoritySnapshotV02;
  readonly plan: FixPlan;
  readonly decisionRef: string;
  readonly planBindingDigest: string;
  facts(purpose: string, actionDigest: string): PolicyFactsV02;
  isCurrent(): Promise<boolean>;
  admitProvider(
    assembly: RealTierAssembly,
    request: ProviderRequest,
    bounds: ProviderBounds,
  ): Promise<{ readonly ok: true; readonly admission: UC03CoderAdmission } | { readonly ok: false; readonly reason: 'provider-admission-refused' | 'owner-changed' }>;
}
function roleAllowsState({ role, state, purpose }: RoleAdmissionRequest): boolean {
  switch (role) {
    case 'coder':
      return ['Patch', 'Repair', 'AwaitFeedback'].includes(state.node) && ['propose-patch', 'propose-repair', 'propose-replan'].includes(purpose ?? '');
    case 'reviewer':
      return state.node === 'Review';
    case 'patch':
      return state.node === 'Patch' || state.node === 'Repair';
    case 'verify':
      return state.node === 'Verify' || state.node === 'Repair';
    case 'command':
    case 'consequential':
      return ['Patch', 'Repair', 'Verify'].includes(state.node);
    default:
      return false;
  }
}

/** Resolves owner authority and the role's plan proof; consumers recheck freshness before issuing admission. */
export async function buildRoleAdmission(
  task: BugTask,
  port: DurableStatePortV02,
  request: RoleAdmissionRequest,
): Promise<RoleAdmission | { readonly ok: false; readonly reason: RoleAdmissionRefusal }> {
  const { state, role } = request;
  if (state.taskId !== task.taskId || !roleAllowsState(request) || (request.requestedTask && computeCanonicalSha256(request.requestedTask) !== computeCanonicalSha256(task)))
    return { ok: false, reason: 'task-state-invalid' };
  const plan = state.plan && structuredClone(state.plan);
  const decisionRef = plan?.decisionRef;
  const planBindingDigest = decisionRef === undefined ? undefined : approvedPlanBindingDigest(task, state, decisionRef);
  if (!plan || !decisionRef || !planBindingDigest) return { ok: false, reason: 'plan-not-approved' };
  const planDigest = computeCanonicalSha256(plan);
  const currentRoleAuthority = (): Promise<VerificationAuthoritySnapshotV02 | undefined> => authorityAtState(port, state, planDigest);
  const currentOwner = await currentRoleAuthority();
  if (!currentOwner) return { ok: false, reason: 'owner-unavailable' };
  const owner = structuredClone(currentOwner);
  if (role === 'coder' || role === 'reviewer') {
    const issued = port.readIssuedDecisionBinding(state.taskId, decisionRef);
    if (!issued || issued.decisionAuthorityGeneration !== owner.decisionAuthorityGeneration) return { ok: false, reason: 'decision-generation-mismatch' };
  } else if (role !== 'verify') {
    const context = approvedPlanApprovalContext(task, state, owner, plan, decisionRef);
    const approved = await port.planDecisionIsApproved(decisionRef, role === 'patch' ? { ...context, purpose: 'historical-patch' } : context);
    if (!approved) return { ok: false, reason: 'plan-not-approved' };
  }
  const isCurrent = async (): Promise<boolean> => computeCanonicalSha256((await currentRoleAuthority()) ?? null) === computeCanonicalSha256(owner);
  const factsFor = (purpose: string, actionDigest: string): PolicyFactsV02 => ({
    ...approvedRolePlanFacts(task, state, plan, decisionRef, owner, planBindingDigest, purpose, actionDigest),
    role: role === 'reviewer' ? 'reviewer' : 'coder',
  });
  return {
    ok: true,
    owner: structuredClone(owner),
    plan: structuredClone(plan),
    decisionRef,
    planBindingDigest,
    facts: factsFor,
    isCurrent,
    async admitProvider(assembly, providerRequest, finiteBounds) {
      if ((role !== 'coder' && role !== 'reviewer') || providerRequest.role !== role || providerRequest.purpose !== (role === 'reviewer' ? 'final-review' : request.purpose))
        return { ok: false, reason: 'provider-admission-refused' };
      const facts = {
        ...factsFor(providerRequest.purpose, computeCanonicalSha256({ taskId: state.taskId, stateVersion: state.stateVersion, purpose: providerRequest.purpose })),
        checkSetDigest: computeCheckSetDigest(task.requiredChecks),
        providerRequest,
      };
      const result = evaluateProviderAdmissionV02(rolePolicyProfile(assembly, task, facts), providerRequest, facts, {
        decisionAuthorityGeneration: owner.decisionAuthorityGeneration,
        role,
        planApplicability: 'approved-plan',
        planBindingDigest,
        planDecisionRef: decisionRef,
      });
      if (!result.ok) return { ok: false, reason: 'provider-admission-refused' };
      if (!(await isCurrent())) return { ok: false, reason: 'owner-changed' };
      const ownerIdentity = owner.policyIdentity;
      const providerRequestId = providerRequest.providerRequestId;
      const providerIdentity = {
        ...assembly.providerIdentity,
        configId: ownerIdentity.configId,
        configVersion: ownerIdentity.configVersion,
        pricingPolicyId: ownerIdentity.policyId,
        pricingPolicyVersion: ownerIdentity.policyVersion,
        issuerKeyRef: ownerIdentity.issuerKeyRef,
        decisionAuthorityGeneration: owner.decisionAuthorityGeneration,
      };
      const common = {
        subjectKind: 'provider-request' as const,
        taskStateSchemaVersion: '0.2.0',
        controlSchemaVersion: '0.2.0',
        expectedTaskStateVersion: state.stateVersion,
        expectedControlVersion: owner.controlVersion,
        expectedEpoch: owner.epoch,
        taskId: state.taskId,
        runId: state.runId,
        runnableNode: state.node,
        planApplicability: 'approved-plan' as const,
        planBindingDigest,
        planDecisionRef: decisionRef,
        role,
        providerRequestId,
        requestContentDigest: computeRequestContentDigest(providerRequest),
        providerIdentity,
        requestReservationReceipt: providerRequest.reservationRef,
        budgetRefs: ['task-tokens', 'task-cost', 'run-tokens', 'run-cost', ...(role === 'reviewer' ? ['task-iteration'] : [])].map(kind => `${kind}-${providerRequestId}`),
      };
      const receipt = result.receipt;
      const providerAdmissionReceipt = {
        receiptId: receipt.receiptId,
        receiptDigest: receipt.receiptDigest,
        providerRequestId,
        role: receipt.role,
        requestContentDigest: receipt.requestContentDigest,
        ...assembly.providerIdentity,
        configId: receipt.configId,
        configVersion: receipt.configVersion,
        decisionAuthorityGeneration: receipt.decisionAuthorityGeneration,
      };
      const context = { ...common, schemaVersion: '0.2.0', providerRequest, providerAdmissionReceipt, finiteBounds } as unknown as ProviderAdmissionContextV02;
      const trustedContext = {
        ...common,
        providerAdmissionReceiptRef: result.receipt.receiptId,
        providerAdmissionReceiptDigest: result.receipt.receiptDigest,
        requestLimits: { timeoutMs: providerRequest.timeoutMs, ...finiteBounds },
      } as unknown as ProviderAdmissionTrustedContextV02;
      return { ok: true, admission: { request: providerRequest, context, trustedContext } };
    },
  };
}

/** The UC-05 profile with the task's configured command rules, as the evaluator's `commandRules` reads them. */
export function rolePolicyProfile(assembly: RealTierAssembly, task: BugTask, facts: PolicyFactsV02): Record<string, unknown> {
  return {
    ...realTierApprovalProfile(assembly.profile.approvalPolicy.profileVersion, facts.policyIdentity),
    commandRules: task.requiredChecks.map(check => ({
      ruleId: check.checkId,
      executableRef: check.executable,
      argvPrefix: [...check.argv],
      workingDirectoryRef: 'repository-root',
      timeoutMs: check.timeoutMs,
      maxOutputBytes: check.maxOutputBytes,
    })),
  };
}
