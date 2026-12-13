/**
 * The approved-plan patch admission for the real tier (Patch and Repair).
 *
 * It binds the current owner head, the approved plan decision and plan binding digest, the current
 * revision, the exact admitted patch and its target paths, and issues a UC-05 receipt through the
 * production evaluator. It refuses a patch whose target paths leave the approved plan's
 * `scopedChanges`, and refuses a stale plan decision. The receipt is what the execution guard and
 * the patch receiver act on; this module performs no effect.
 */
import type { PolicyFactsV02 } from '../approvals/policy.ts';
import { computeActionDigest, computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import type { BugTask } from '../contracts/foundation/uc03.ts';
import type { UC03PatchAdmissionRequest, UC03PatchPending, UC03RepositoryAdmission } from '../uc03/graph-types.ts';
import type { WorkspaceFilesystemPort } from '../foundation/host-filesystem-port.ts';
import { buildRoleAdmission } from './real-tier-role-admission.ts';
import type { RealTierAssembly } from './real-tier-assembly.ts';
import { executionProfileOf } from './real-tier-execution-profile.ts';
import { realTierApprovalProfile, type RealTierBoundOwners } from './real-tier-owners.ts';
import { inspectAdmittedStructuralPatch, PatchInspectionRefusal } from './real-tier-patch-receiver.ts';
import { admitPatchDecision, repositoryActionDecision } from './real-tier-patch-gate.ts';

export type PatchAdmissionRequest = UC03PatchAdmissionRequest;

/** The production UC-05 profile the batch is admitted under: the task's pinned policy identity and its checks. */
export function realTierPolicyProfile(assembly: RealTierAssembly, task: BugTask): Record<string, unknown> {
  return {
    ...realTierApprovalProfile(assembly.profile.approvalPolicy.profileVersion, {
      policyId: task.configId,
      policyVersion: task.configVersion,
      configId: task.configId,
      configVersion: task.configVersion,
    }),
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

export async function patchAdmission(
  assembly: RealTierAssembly,
  task: BugTask,
  owners: RealTierBoundOwners,
  filesystem: WorkspaceFilesystemPort,
  request: PatchAdmissionRequest,
): Promise<UC03RepositoryAdmission | UC03PatchPending | undefined> {
  const port = owners.statePort;
  const refuse = (code: string): undefined => {
    request.reportRefusal?.(code);
    return undefined;
  };
  const { state, patchContent, targetPaths } = request;
  if (computeCanonicalSha256(request.task) !== computeCanonicalSha256(task) || state.taskId !== task.taskId || (state.node !== 'Patch' && state.node !== 'Repair')) return refuse('task-state-invalid');
  const admission = await buildRoleAdmission(task, port, { role: 'patch', state, requestedTask: request.task });
  if (!admission.ok) return refuse(admission.reason);
  const { plan, decisionRef, planBindingDigest, owner } = admission;
  // A patch may write only the paths its approved plan scoped, and only a fresh, ordered path set.
  const scoped = new Set(plan.scopedChanges);
  const targets = [...targetPaths];
  if (targets.length === 0 || new Set(targets).size !== targets.length) return refuse('path-set-invalid');
  if (targets.some(path => !scoped.has(path))) return refuse('plan-scope');
  const ownerIdentity = owner.policyIdentity;
  const actionId = request.actionId ?? `patch-${computeCanonicalSha256([state.taskId, state.stateVersion, planBindingDigest]).slice('sha256:'.length, 'sha256:'.length + 24)}`;
  const action = { actionId, kind: 'apply_patch' as const, patchContent, targetPaths: targets, baseRevisionDigest: state.repositoryRevisionDigest };
  const bounds = executionProfileOf(task, assembly.profile.image.label, state).patchBounds;
  if (Buffer.byteLength(patchContent, 'utf8') > bounds.maxPatchBytes || targets.length > bounds.maxChangedPaths) return refuse('patch-bounds');
  if ((await filesystem.getCurrentRevisionDigest(task.limits.maxOutputBytes)) !== state.repositoryRevisionDigest) return refuse('revision-drift');
  let measured;
  try {
    measured = await inspectAdmittedStructuralPatch(filesystem, action, task.limits.maxOutputBytes, { allowDeletion: true, allowRename: true });
  } catch (error) {
    // A malformed, unsupported or forbidden physical patch is a refusal, never a prompt.
    if (error instanceof PatchInspectionRefusal) return refuse(error.refusalCode);
    const code = error instanceof Error ? error.message.split(':', 1)[0] : undefined;
    const knownCodes = [
      'PATCH_UNPARSEABLE',
      'PATCH_DELETION_REFUSED',
      'PATCH_PATH_REFUSED',
      'PATCH_TEST_PROTECTION_REFUSED',
      'PATCH_CONTAINMENT_REFUSED',
      'PATCH_CONTEXT_MISMATCH',
      'FILE_TOO_LARGE',
      'WORKSPACE_ESCAPE',
    ];
    return refuse(code !== undefined && knownCodes.includes(code) ? code : 'patch-inspection-failed');
  }
  if ((await filesystem.getCurrentRevisionDigest(task.limits.maxOutputBytes)) !== state.repositoryRevisionDigest) return refuse('revision-drift');
  const facts: PolicyFactsV02 = { ...admission.facts('approved-plan-patch', computeActionDigest(action)), patch: { ...measured, productionCode: true } };
  // The reporting callback is local to this attempt; retained approval requests must stay cloneable.
  const retainedRequest = { ...request };
  delete retainedRequest.reportRefusal;
  const result = await admitPatchDecision(owners, retainedRequest, action, facts);
  if ('outcome' in result) return result;
  if (result.evaluation.result === 'FORBIDDEN') return refuse('policy-forbidden');
  if (!(await admission.isCurrent())) return refuse('authority-drift');
  const receipt = result.evaluation;
  const actionDecision = result.decision === undefined ? undefined : repositoryActionDecision(result.decision);
  const evaluationBody = {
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
  const context = {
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
    executionProfileId: assembly.profile.image.label,
    action,
    actionDigest: computeActionDigest(action),
    policyAuthorityRef: { ...ownerIdentity, decisionAuthorityGeneration: owner.decisionAuthorityGeneration },
    policyEvaluationReceipt: { ...evaluationBody, receiptDigest: computeCanonicalSha256(evaluationBody) },
    ...(actionDecision === undefined ? {} : { actionDecisionReceipt: actionDecision }),
    planBindingDigest,
    planDecisionRef: decisionRef,
    baseRevision: state.repositoryRevisionDigest,
    targetPaths: targets,
    patchDigest: computeCanonicalSha256(patchContent),
    finiteBounds: {
      maxPatchBytes: executionProfileOf(task, assembly.profile.image.label, state).patchBounds.maxPatchBytes,
      maxChangedPaths: executionProfileOf(task, assembly.profile.image.label, state).patchBounds.maxChangedPaths,
    },
    reservationRefs: [`repair-slot:${state.taskId}:${state.stateVersion}`],
  };
  const trustedContext = {
    subjectKind: 'repository-action' as const,
    taskStateSchemaVersion: context.taskStateSchemaVersion,
    expectedTaskStateVersion: context.expectedTaskStateVersion,
    controlSchemaVersion: context.controlSchemaVersion,
    expectedControlVersion: context.expectedControlVersion,
    expectedEpoch: context.expectedEpoch,
    taskId: context.taskId,
    runId: context.runId,
    workspaceId: context.workspaceId,
    repositoryId: context.repositoryId,
    runnableNode: context.runnableNode,
    canonicalRevision: context.canonicalRevision,
    executionProfileId: context.executionProfileId,
    planApplicability: context.planApplicability,
    planBindingDigest: context.planBindingDigest,
    planDecisionRef: context.planDecisionRef,
    policyAuthorityRef: context.policyAuthorityRef,
    policyEvaluationReceiptRef: context.policyEvaluationReceipt.receiptId,
    policyEvaluationReceiptDigest: context.policyEvaluationReceipt.receiptDigest,
    freshnessContextDigest: context.policyEvaluationReceipt.freshnessContextDigest,
    ...(actionDecision === undefined ? {} : { actionDecisionReceiptRef: actionDecision['decisionId'], actionDecisionReceiptDigest: actionDecision['decisionDigest'] }),
    executionProfile: executionProfileOf(task, assembly.profile.image.label, state),
    allowedDiagnosticChecks: [],
    allowedDiagnosticTestPaths: [],
  };
  return { context, trustedContext } as unknown as UC03RepositoryAdmission;
}
