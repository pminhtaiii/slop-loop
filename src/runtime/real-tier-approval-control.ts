/** Quiescent real-owner approval control; active work is refused because this adapter cannot cancel it. */
import { ApprovalServiceError } from '../approvals/service.ts';
import type { ApprovalActivity } from '../approvals/control.ts';
import { journalSnapshotV02 } from '../approvals/control-v02.ts';
import { validateApprovalRequestRecord, validateHumanResolution, type PolicyIdentity, type TrustedOperatorIdentity } from '../contracts/approvals/contracts.ts';
import type { DockerWorkspaceManager } from '../foundation/docker-workspace-manager.ts';
import type { DurableStatePortV02 } from '../persistence/adapters/state-port-v02.ts';
import type { DurableApprovalStore } from '../persistence/adapters/approval-store-adapter.ts';

export type ApprovalWorkspaceActivity = Pick<DockerWorkspaceManager, 'getWorkspace' | 'hasActiveReaderLease' | 'hasActiveWriterLease'>;

/** Reflects the existing journal fence; never creates a dispatch or claims cancellation of active work. */
export function createQuiescentApprovalActivity(taskId: string, workspaceId: string, state: Pick<DurableStatePortV02, 'getJournalSnapshot'>, workspace: ApprovalWorkspaceActivity): ApprovalActivity {
  const snapshot = () => {
    const bound = workspace.getWorkspace(workspaceId);
    const current = journalSnapshotV02(state.getJournalSnapshot(taskId));
    if (!bound || bound.taskId !== taskId || bound.workspaceId !== workspaceId || !current) throw new ApprovalServiceError('unavailable');
    return current;
  };
  const inspectOutstanding = (task: string): readonly unknown[] => {
    if (task !== taskId) throw new ApprovalServiceError('unavailable');
    const current = snapshot();
    const claims = current.claims.filter(claim => claim.status !== 'settled' && claim.status !== 'closed');
    const attempts = current.attempts.filter(attempt => attempt.status !== 'settled' && attempt.status !== 'closed');
    const outstanding: unknown[] = [...claims, ...attempts];
    if (current.activeClaimId !== null) outstanding.push({ activeClaimId: current.activeClaimId });
    if (workspace.hasActiveReaderLease(workspaceId)) outstanding.push({ kind: 'workspace-reader' });
    if (workspace.hasActiveWriterLease(workspaceId)) outstanding.push({ kind: 'workspace-writer' });
    if (outstanding.length > 128) throw new ApprovalServiceError('unavailable');
    return outstanding;
  };
  return {
    provenance: 'real',
    // The v0.2 executor owns dispatch claims; the legacy synchronous hook is unsupported here.
    admitAttempt: () => ({ outcome: 'unavailable', value: null }),
    inspectOutstanding,
    fenceTask: input => {
      const current = snapshot();
      // Preserve the existing activity receipt vocabulary; the observed fence is the durable owner fence.
      return {
        outcome: input.taskId === taskId && input.epoch === current.epoch && current.mode !== 'runnable' ? 'paused' : 'unavailable',
        safeReasonCode: 'task-epoch-fenced-in-memory',
        value: null,
      };
    },
    requestCancellation: task => ({ outcome: inspectOutstanding(task).length === 0 ? 'ok' : 'unavailable', safeReasonCode: 'cancellation-requested-without-claim-release', value: [] }),
  };
}

/** Loads the actual interrupted request of the current rejection, rather than inventing a plan scope. */
export async function loadRejectedApprovalTask(
  taskId: string,
  state: DurableStatePortV02,
  store: DurableApprovalStore,
  operator: TrustedOperatorIdentity,
  policyIdentity: PolicyIdentity,
): Promise<unknown> {
  const current = await state.loadTask(taskId);
  const control = store.loadTaskControl(taskId);
  const history = store.readHistory(taskId);
  const resolution = history.value?.resolutions.at(-1);
  if (!current || control.safe.outcome !== 'ok' || control.value?.mode !== 'rejected' || history.safe.outcome !== 'ok' || resolution?.decision !== 'rejected')
    throw new ApprovalServiceError('unavailable');
  const recorded = store.readRequest(resolution.decisionId);
  const request = recorded.value;
  if (
    recorded.safe.outcome !== 'ok' ||
    !request ||
    !validateApprovalRequestRecord(request).ok ||
    !validateHumanResolution(resolution, { expectedDecisionId: request.decisionId, expectedRequestVersion: request.requestVersion, trustedOperator: operator }).ok ||
    request.taskId !== taskId ||
    request.repositoryId !== current.repositoryId ||
    request.workspaceId !== current.workspaceId ||
    request.createdRunId !== current.runId ||
    request.binding.repositoryRevisionDigest !== current.repositoryRevisionDigest ||
    request.policyId !== policyIdentity.policyId ||
    request.policyVersion !== policyIdentity.policyVersion
  )
    throw new ApprovalServiceError('unavailable');
  return { taskId, repositoryId: current.repositoryId, workspaceId: current.workspaceId, runId: current.runId, safeScopeRef: request.actionRef, policyIdentity };
}
