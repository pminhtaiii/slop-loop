import { createActivityObservationContext, type WorkspaceActivityObservation } from '../foundation/docker-workspace-activity.ts';
/** Quiescent real-owner approval control by default; supports opt-in in-flight cancellation tracking without releasing uncertain claims. */
import { ApprovalServiceError } from '../approvals/service-data.ts';
import type { ApprovalActivity } from '../approvals/control.ts';
import { journalSnapshotV02 } from '../approvals/control-v02.ts';
import { validateApprovalRequestRecord, validateDeveloperDirection, validateHumanResolution, type PolicyIdentity, type TrustedOperatorIdentity } from '../contracts/approvals/contracts.ts';
import type { DockerWorkspaceManager } from '../foundation/docker-workspace-manager.ts';
import type { DurableStatePortV02 } from '../persistence/adapters/state-port-v02.ts';
import type { DurableApprovalStore } from '../persistence/adapters/approval-store-adapter.ts';
import type { TaskState } from '../contracts/foundation/uc03.ts';
import type { TrustedReplanDirection } from '../uc03/repair-types.ts';

export type ApprovalWorkspaceActivity = Pick<DockerWorkspaceManager, 'getWorkspace' | 'hasActiveReaderLease' | 'hasActiveWriterLease'> &
  Partial<Pick<DockerWorkspaceManager, 'observeApprovalActivity'>>;

const ACTIVITY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,126}$/u;

export type InFlightAttemptState = 'outstanding' | 'completed' | 'cancelled' | 'uncertain';
export type InFlightCancelOutcome = 'cancelled' | 'completed' | 'uncertain';

export interface InFlightOperationSpec {
  readonly taskId: string;
  readonly claimId: string;
  readonly attemptId?: string | undefined;
  /** Claim-only operations have an operation identity before the owner issues an attempt. */
  readonly operationId?: string | undefined;
  readonly releasesWorkspaceLease?: boolean | undefined;
  readonly cancel: () => InFlightCancelOutcome;
}

export interface InFlightCancellationRecord {
  readonly attemptId: string | null;
  readonly operationId?: string | undefined;
  readonly claimId: string;
  readonly taskId: string;
  readonly epoch: number;
  readonly cancellationRequested: boolean;
  readonly state: InFlightAttemptState;
}

interface JournalActivitySlice {
  readonly epoch: number;
  readonly activeClaimId: string | null;
  readonly claims: readonly { readonly claimId: string; readonly status: string; readonly attemptId: string | null }[];
  readonly attempts: readonly { readonly attemptId: string; readonly claimId: string; readonly status: string; readonly outcomeReceiptId: string | null }[];
}

export interface RealTierInFlightTracker {
  registerCancellable(spec: InFlightOperationSpec): () => void;
  listOutstanding(taskId: string): readonly InFlightOperationSpec[];
  /** Reports this invocation's observed work; retained cancellation history is available through recordsFor. */
  requestCancellation(
    taskId: string,
    journal: JournalActivitySlice | null,
    hasActiveLease: boolean | null,
  ): { readonly outcome: 'ok' | 'unavailable'; readonly value: readonly InFlightCancellationRecord[] };
  /** Latest observations first, followed by earlier confirmed local cancellations not superseded by them. */
  recordsFor(taskId: string): readonly InFlightCancellationRecord[];
}

/** Tracks abortable host operations so rejection can request cancellation without releasing uncertain claims. */
export function createRealTierInFlightTracker(): RealTierInFlightTracker {
  const outstanding = new Map<string, InFlightOperationSpec>();
  const recordsByTask = new Map<string, readonly InFlightCancellationRecord[]>();

  return {
    registerCancellable(spec) {
      const operationId = spec.attemptId ?? spec.operationId;
      if (
        !ACTIVITY_ID_RE.test(spec.taskId) ||
        !ACTIVITY_ID_RE.test(spec.claimId) ||
        !operationId ||
        !ACTIVITY_ID_RE.test(operationId) ||
        (spec.attemptId !== undefined && spec.operationId !== undefined)
      ) {
        throw new ApprovalServiceError('invalid');
      }
      const key = `${spec.taskId}\0${operationId}`;
      outstanding.set(key, spec);
      return () => {
        if (outstanding.get(key) === spec) outstanding.delete(key);
      };
    },
    listOutstanding(taskId) {
      return [...outstanding.values()].filter(item => item.taskId === taskId);
    },
    requestCancellation(taskId, journal, hasActiveLease) {
      if (!ACTIVITY_ID_RE.test(taskId)) return { outcome: 'unavailable', value: [] };
      const activeEntries = [...outstanding.entries()].filter(([, item]) => item.taskId === taskId);
      const cancelled = new Map<string, InFlightCancelOutcome>();
      let cancellationFailed = false;
      for (const [key, item] of activeEntries) {
        try {
          cancelled.set(key, item.cancel());
        } catch {
          // One failed abort cannot prevent requests to the remaining known operations.
          cancellationFailed = true;
          cancelled.set(key, 'uncertain');
        }
      }
      if (!journal || !Number.isSafeInteger(journal.epoch) || journal.epoch <= 0) return { outcome: 'unavailable', value: [] };
      const coveredClaims = new Set(activeEntries.map(([, item]) => item.claimId));
      const coveredAttempts = new Set(activeEntries.map(([, item]) => item.attemptId));
      const uncertainClaimIds = new Set(journal.claims.filter(c => c.status === 'uncertain').map(c => c.claimId));
      const activeClaims = journal.claims.filter(c => c.status !== 'settled' && c.status !== 'closed' && c.status !== 'uncertain');
      const activeAttempts = journal.attempts.filter(a => a.status !== 'settled' && a.status !== 'closed' && a.status !== 'uncertain');
      const leaseHeldByUncertainClaim = activeEntries.length === 0 && journal.activeClaimId !== null && uncertainClaimIds.has(journal.activeClaimId);

      const incomplete =
        cancellationFailed ||
        hasActiveLease === null ||
        (hasActiveLease && !leaseHeldByUncertainClaim && !activeEntries.some(([, item]) => item.releasesWorkspaceLease === true)) ||
        activeClaims.some(c => !coveredClaims.has(c.claimId)) ||
        activeAttempts.some(a => !coveredAttempts.has(a.attemptId)) ||
        (journal.activeClaimId !== null && !uncertainClaimIds.has(journal.activeClaimId) && !coveredClaims.has(journal.activeClaimId));

      const priorCancellations = new Map<string, InFlightCancellationRecord>(
        (recordsByTask.get(taskId) ?? []).filter(record => record.state === 'cancelled').map(record => [record.attemptId ?? record.operationId ?? record.claimId, record]),
      );
      const byAttempt = new Map<string, InFlightCancellationRecord>();
      const pushRecord = (record: InFlightCancellationRecord): boolean => {
        const operationId = record.attemptId ?? record.operationId;
        if (!operationId || !ACTIVITY_ID_RE.test(operationId) || !ACTIVITY_ID_RE.test(record.claimId)) return false;
        byAttempt.set(operationId, record);
        return true;
      };

      for (const attempt of journal.attempts) {
        if (attempt.status === 'settled' && !pushRecord({ attemptId: attempt.attemptId, claimId: attempt.claimId, taskId, epoch: journal.epoch, cancellationRequested: false, state: 'completed' })) {
          return { outcome: 'unavailable', value: [] };
        }
        if (attempt.status === 'uncertain' && !pushRecord({ attemptId: attempt.attemptId, claimId: attempt.claimId, taskId, epoch: journal.epoch, cancellationRequested: true, state: 'uncertain' })) {
          return { outcome: 'unavailable', value: [] };
        }
      }
      for (const claim of journal.claims) {
        if (claim.status === 'uncertain') {
          const attemptId = claim.attemptId ?? claim.claimId;
          if (
            !byAttempt.has(attemptId) &&
            !priorCancellations.has(attemptId) &&
            !pushRecord({ attemptId, claimId: claim.claimId, taskId, epoch: journal.epoch, cancellationRequested: true, state: 'uncertain' })
          ) {
            return { outcome: 'unavailable', value: [] };
          }
        }
      }

      for (const [key, item] of activeEntries) {
        const state = cancelled.get(key) ?? 'uncertain';
        if (state !== 'uncertain' && outstanding.get(key) === item) outstanding.delete(key);
        if (
          !pushRecord({
            attemptId: item.attemptId ?? null,
            ...(item.operationId === undefined ? {} : { operationId: item.operationId }),
            claimId: item.claimId,
            taskId,
            epoch: journal.epoch,
            cancellationRequested: true,
            state,
          })
        ) {
          return { outcome: 'unavailable', value: [] };
        }
      }

      const records = Object.freeze([...byAttempt.values()]);
      // Coverage-only retries retain confirmed local facts without reporting an old abort as new work.
      for (const [id, record] of priorCancellations) if (!byAttempt.has(id)) byAttempt.set(id, record);
      const retained = Object.freeze([...byAttempt.values()]);
      if (retained.length > 128) return { outcome: 'unavailable', value: [] };
      recordsByTask.set(taskId, retained);
      return { outcome: incomplete ? 'unavailable' : 'ok', value: records };
    },
    recordsFor(taskId) {
      return recordsByTask.get(taskId) ?? [];
    },
  };
}

/** Reflects the existing journal fence; refuses un-tracked active work and delegates cancellation only when a tracker owns it. */
export function createQuiescentApprovalActivity(
  taskId: string,
  workspaceId: string,
  state: Pick<DurableStatePortV02, 'getJournalSnapshot'>,
  workspace: ApprovalWorkspaceActivity,
  tracker?: RealTierInFlightTracker,
): ApprovalActivity & { within<T>(use: () => T): Promise<T> } {
  const observation = createActivityObservationContext<WorkspaceActivityObservation>();
  const facts = () => {
    if (workspace.observeApprovalActivity) return observation.current();
    const bound = workspace.getWorkspace(workspaceId);
    return bound ? { workspace: bound, reader: workspace.hasActiveReaderLease(workspaceId), writer: workspace.hasActiveWriterLease(workspaceId) } : null;
  };
  const journal = () => journalSnapshotV02(state.getJournalSnapshot(taskId));
  const snapshot = () => {
    const observed = facts();
    const current = journal();
    if (!observed || observed.workspace.taskId !== taskId || observed.workspace.workspaceId !== workspaceId || !current) throw new ApprovalServiceError('unavailable');
    return { current, observed };
  };
  const inspectOutstanding = (task: string): readonly unknown[] => {
    if (task !== taskId) throw new ApprovalServiceError('unavailable');
    const { current, observed } = snapshot();
    const claims = current.claims.filter(claim => claim.status !== 'settled' && claim.status !== 'closed');
    const attempts = current.attempts.filter(attempt => attempt.status !== 'settled' && attempt.status !== 'closed');
    const tracked = tracker?.listOutstanding(task) ?? [];
    const outstanding: unknown[] = [...claims, ...attempts, ...tracked.map(item => ({ claimId: item.claimId, attemptId: item.attemptId ?? null }))];
    if (current.activeClaimId !== null) outstanding.push({ activeClaimId: current.activeClaimId });
    if (observed.reader) outstanding.push({ kind: 'workspace-reader' });
    if (observed.writer) outstanding.push({ kind: 'workspace-writer' });
    if (outstanding.length > 128) throw new ApprovalServiceError('unavailable');
    return outstanding;
  };
  return {
    provenance: 'real',
    within: use => (workspace.observeApprovalActivity ? workspace.observeApprovalActivity(workspaceId, value => observation.within(value, use)) : Promise.resolve(use())),
    // The v0.2 executor owns dispatch claims; the legacy synchronous hook is unsupported here.
    admitAttempt: () => ({ outcome: 'unavailable', value: null }),
    inspectOutstanding,
    fenceTask: input => {
      const current = journal();
      // Preserve the existing activity receipt vocabulary; the observed fence is the durable owner fence.
      return {
        outcome: input.taskId === taskId && current !== null && input.epoch === current.epoch && current.mode !== 'runnable' ? 'paused' : 'unavailable',
        safeReasonCode: 'task-epoch-fenced-in-memory',
        value: null,
      };
    },
    requestCancellation: task => {
      if (!tracker) {
        return { outcome: inspectOutstanding(task).length === 0 ? 'ok' : 'unavailable', safeReasonCode: 'cancellation-requested-without-claim-release', value: [] };
      }
      if (task !== taskId) throw new ApprovalServiceError('unavailable');
      let current: ReturnType<typeof journal> = null;
      let observed: WorkspaceActivityObservation | null = null;
      try {
        current = journal();
        observed = facts();
      } catch {
        // Unknown coverage still requests every known local cancellation below.
      }
      const bound = observed?.workspace.taskId === taskId && observed.workspace.workspaceId === workspaceId;
      const result = tracker.requestCancellation(task, current, bound && observed ? observed.reader || observed.writer : null);
      return { outcome: result.outcome, safeReasonCode: 'cancellation-requested-without-claim-release', value: result.value };
    },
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

const DEFAULT_HOST_OPERATOR: TrustedOperatorIdentity = Object.freeze({ actorId: 'host-operator', channelRef: 'host-console', provenance: 'real' });

/** Reads the current durable revise direction and the rejection it releases. */
function currentRevisionAuthority(state: TaskState, store: DurableApprovalStore, operator: TrustedOperatorIdentity = DEFAULT_HOST_OPERATOR) {
  const control = store.readTaskControl(state.taskId);
  const history = store.readHistory(state.taskId);
  const direction = history.value?.directions.at(-1);
  const resolution = history.value?.resolutions.at(-1);
  if (
    control.safe.outcome !== 'ok' ||
    control.value?.mode !== 'runnable' ||
    history.safe.outcome !== 'ok' ||
    !direction ||
    direction.direction !== 'revise' ||
    !resolution ||
    resolution.decision !== 'rejected' ||
    direction.taskId !== state.taskId ||
    direction.expectedVersion !== control.value.version - 1 ||
    direction.expectedEpoch !== control.value.epoch - 1 ||
    !validateDeveloperDirection(direction, {
      expectedTaskId: state.taskId,
      expectedVersion: direction.expectedVersion,
      expectedEpoch: direction.expectedEpoch,
      trustedOperator: operator,
    }).ok
  )
    return undefined;
  const request = store.readRequest(resolution.decisionId);
  if (
    request.safe.outcome !== 'ok' ||
    !request.value ||
    !validateApprovalRequestRecord(request.value).ok ||
    !validateHumanResolution(resolution, {
      expectedDecisionId: request.value.decisionId,
      expectedRequestVersion: request.value.requestVersion,
      trustedOperator: operator,
    }).ok ||
    direction.safeScopeRef !== request.value.actionRef ||
    request.value.taskId !== state.taskId ||
    request.value.createdRunId !== state.runId ||
    request.value.workspaceId !== state.workspaceId ||
    request.value.repositoryId !== state.repositoryId ||
    request.value.binding.repositoryRevisionDigest !== state.repositoryRevisionDigest ||
    !state.plan ||
    state.activeDecisionId !== state.plan.decisionRef
  )
    return undefined;
  return { direction, resolution, request: request.value };
}

/** A rejected action can enter Repair only after its current explicit revise, without issuing consent. */
export async function prepareMaterialRevision(state: DurableStatePortV02, store: DurableApprovalStore, taskId: string, operator?: TrustedOperatorIdentity): Promise<TaskState> {
  const current = await state.loadTask(taskId);
  const journal = journalSnapshotV02(state.getJournalSnapshot(taskId));
  if (
    !current ||
    !currentRevisionAuthority(current, store, operator) ||
    !journal ||
    journal.mode !== 'runnable' ||
    journal.holdRef !== null ||
    journal.activeClaimId ||
    journal.claims.some(claim => claim.status !== 'closed' && claim.status !== 'settled')
  )
    throw new ApprovalServiceError('denied', 'material-revision-authority-required');
  if (current.node === 'Patch') {
    return state.transition({ ...current, node: 'Repair', nextAction: 'revise-rejected-action', stateVersion: current.stateVersion + 1 }, current.stateVersion);
  }
  if (current.node !== 'Repair' && current.node !== 'AwaitFeedback') throw new ApprovalServiceError('denied', 'material-revision-node-invalid');
  return current;
}

/** Binds material plan replacement to the latest persisted human revise and its original rejected action. */
export function verifyMaterialRevisionDirection(state: TaskState, direction: TrustedReplanDirection, store: DurableApprovalStore, operator?: TrustedOperatorIdentity): boolean {
  return (
    !!currentRevisionAuthority(state, store, operator) &&
    direction.taskId === state.taskId &&
    direction.workspaceId === state.workspaceId &&
    direction.repositoryRevisionDigest === state.repositoryRevisionDigest &&
    direction.stateVersion === state.stateVersion &&
    direction.planVersion === state.planVersion &&
    direction.rejectedDecisionId === state.activeDecisionId &&
    direction.strategyDigest === state.plan?.strategyDigest
  );
}

/** Registers claim-only patch operations before attempt dispatch and invokes any runtime pause hook safely. */
export function bindPatchClaimCancellation(
  tracker: RealTierInFlightTracker | undefined,
  hook: ((entry: { readonly taskId: string; readonly claimId: string }) => Promise<void>) | undefined,
): ((entry: { readonly taskId: string; readonly claimId: string; readonly cancel: () => InFlightCancelOutcome }) => Promise<(() => void) | undefined>) | undefined {
  if (!tracker && !hook) return undefined;
  return async entry => {
    const unregister = tracker?.registerCancellable({ ...entry, operationId: entry.claimId, releasesWorkspaceLease: true });
    try {
      await hook?.(entry);
      return unregister;
    } catch (error) {
      unregister?.();
      throw error;
    }
  };
}
