/**
 * Task-state operations for the durable UC-03 v0.2 state port: compare-and-swap transitions,
 * checkpoints and recovery.
 */
import { computeCanonicalSha256, validateStateTransition, validateTaskState } from '../../contracts/foundation/uc03.ts';
import type { TaskState } from '../../contracts/foundation/uc03.ts';
import { isSafeStorageId } from '../store.ts';
import type { StatePortStore } from './state-port-v02-storage.ts';
import { validateControlRecord } from './state-port-v02-storage.ts';
import { equal } from './state-port-v02-admission.ts';
import type { ControlRecordV02 } from './state-port-v02-types.ts';
import { DEFAULT_CONTROL } from './state-port-v02-types.ts';
import { journalSnapshotV02 } from '../../approvals/control-v02.ts';
import { getJournalSnapshot } from './state-port-v02-journal.ts';

export interface StagedCompletionBinding {
  readonly candidateDigest?: string | undefined;
  readonly expectedReviewHead?: number | undefined;
  readonly controlVersion?: number | undefined;
  readonly decisionAuthorityGeneration?: number | undefined;
}
import { readDecisionBindings, rollbackDecisionBindings } from './state-port-v02-verification-records.ts';

export interface TaskOperationOptions {
  readonly store: StatePortStore;
  /** Host-supplied trusted facts keyed by the candidate state version; the owner may stage one. */
  readonly trustedTransitions: Record<number, NonNullable<Parameters<typeof validateStateTransition>[2]>['trusted']>;
  /** The owner's own AwaitPlan→Patch approval, derived from the recorded human decision; absent, no patch transition. */
  readonly trustedApproval?: ((taskId: string) => Promise<NonNullable<Parameters<typeof validateStateTransition>[2]>['trusted'] | undefined>) | undefined;
  readonly controlSeed?: ControlRecordV02 | undefined;
  readonly transitionContextFor?: ((state: TaskState) => TaskOperationOptions['trustedTransitions'][number]) | undefined;
  readonly stagedBindings?: Record<number, StagedCompletionBinding> | undefined;
  /** Persists the issued plan decision binding on an accepted AwaitPlan→Patch transition. */
  readonly commitApproval?: ((taskId: string) => Promise<boolean>) | undefined;
}

export async function loadTask(options: TaskOperationOptions, taskId: string): Promise<TaskState | null> {
  if (!isSafeStorageId(taskId)) return null;
  return options.store.readTask(taskId);
}

export function validatedTransitionState(state: TaskState): TaskState {
  let snapshot: TaskState;
  try {
    snapshot = structuredClone(state);
  } catch {
    throw new Error('Invalid transition state: not cloneable');
  }
  const validated = validateTaskState(snapshot);
  if (!validated.ok) throw new Error(`Invalid transition state: ${validated.errors.map(error => error.message).join(', ')}`);
  if (!isSafeStorageId(snapshot.taskId)) throw new Error('Invalid transition task id');
  return validated.value;
}

export async function transition(options: TaskOperationOptions, state: TaskState, expectedVersion: number): Promise<TaskState> {
  const snapshot = validatedTransitionState(state);
  return options.store.locked(snapshot.taskId, async () => applyTransition(options, snapshot, expectedVersion));
}

/**
 * Writes the next task version. `expectedVersion` is the version the caller read; the stored value
 * is authoritative, so a concurrent write turns this into a CAS conflict rather than a lost update.
 */
export async function applyTransition(options: TaskOperationOptions, state: TaskState, expectedVersion: number): Promise<TaskState> {
  const { store } = options;
  const prior = await store.readTask(state.taskId);
  if (!prior) {
    if (expectedVersion !== 0 || state.stateVersion !== 1) throw new Error(`Task ${state.taskId} not found`);
    if (await store.hasControl(state.taskId)) await store.readControl(state.taskId, DEFAULT_CONTROL);
    else if (options.controlSeed && options.controlSeed.activeAuthorityRef !== null) {
      const control = validateControlRecord(options.controlSeed);
      // Persist the host's explicit authority before task visibility; default seeds grant no authority.
      await store.writeControl(state.taskId, control);
    }
    const ledgers = structuredClone(state.budgetLedgers ?? []);
    const saved: TaskState = { ...state, budgetLedgers: ledgers };
    await store.writeTask(state.taskId, saved);
    await store.writeCheckpoint(state.taskId, saved);
    return structuredClone(saved);
  }
  if (expectedVersion !== prior.stateVersion || state.stateVersion !== expectedVersion + 1) {
    throw new Error(`CAS conflict: expected stateVersion ${prior.stateVersion + 1}, got ${state.stateVersion} (expectedVersion: ${expectedVersion})`);
  }
  if (!equal(state.budgetLedgers, prior.budgetLedgers)) throw new Error('Transition must retain current authoritative accounting');
  const dynamic = options.transitionContextFor?.(structuredClone(state));
  const requireCurrent = options.transitionContextFor && state.node === 'Deliver' && state.outcome === 'COMPLETED';
  const trusted = dynamic !== undefined || requireCurrent ? structuredClone(dynamic) : (options.trustedTransitions[state.stateVersion] ?? (await derivedTrusted(options, state, prior)));

  const stagedBinding = options.stagedBindings?.[state.stateVersion];
  if (stagedBinding) {
    if (stagedBinding.expectedReviewHead !== undefined && prior.stateVersion !== stagedBinding.expectedReviewHead) {
      throw new Error(`Staged completion receipt rejected: expected Review head ${stagedBinding.expectedReviewHead}, got ${prior.stateVersion}`);
    }
    if (stagedBinding.candidateDigest !== undefined) {
      const candidateDigest = computeCanonicalSha256(state);
      if (candidateDigest !== stagedBinding.candidateDigest) {
        throw new Error('Staged completion receipt rejected: delivery candidate digest mismatch');
      }
    }
    if (stagedBinding.controlVersion !== undefined || stagedBinding.decisionAuthorityGeneration !== undefined) {
      const controlHead = await store.readControl(state.taskId, options.controlSeed ?? DEFAULT_CONTROL);
      if (stagedBinding.controlVersion !== undefined && controlHead.controlVersion !== stagedBinding.controlVersion) {
        throw new Error(`Delivery commit refused: control head version mismatch (expected ${stagedBinding.controlVersion}, got ${controlHead.controlVersion})`);
      }
      if (stagedBinding.decisionAuthorityGeneration !== undefined && controlHead.activeAuthorityRef?.decisionAuthorityGeneration !== stagedBinding.decisionAuthorityGeneration) {
        throw new Error(
          `Delivery commit refused: decision authority generation mismatch (expected ${stagedBinding.decisionAuthorityGeneration}, got ${controlHead.activeAuthorityRef?.decisionAuthorityGeneration})`,
        );
      }
    }
  } else if (trusted?.completion) {
    const rawReview = (trusted.completion as Record<string, unknown>).review as Record<string, unknown> | undefined;
    const recordedGeneration = ((trusted.completion as Record<string, unknown>).decisionAuthorityGeneration as number | undefined) ?? (rawReview?.decisionAuthorityGeneration as number | undefined);
    const recordedControlVersion = (trusted.completion as Record<string, unknown>).controlVersion as number | undefined;

    if (recordedControlVersion !== undefined || recordedGeneration !== undefined) {
      const controlHead = await store.readControl(state.taskId, options.controlSeed ?? DEFAULT_CONTROL);
      if (recordedControlVersion !== undefined && controlHead.controlVersion !== recordedControlVersion) {
        throw new Error(`Delivery commit refused: control head version mismatch (expected ${recordedControlVersion}, got ${controlHead.controlVersion})`);
      }
      if (recordedGeneration !== undefined && controlHead.activeAuthorityRef?.decisionAuthorityGeneration !== recordedGeneration) {
        throw new Error(`Delivery commit refused: decision authority generation mismatch (expected ${recordedGeneration}, got ${controlHead.activeAuthorityRef?.decisionAuthorityGeneration})`);
      }
    }
  }

  const result = validateStateTransition(prior, state, { allowSameNode: false, ...(trusted !== undefined ? { trusted } : {}) });
  if (!result.ok) throw new Error(`State transition validation failed: ${result.errors.map(error => `${error.path}: ${error.message}`).join(', ')}`);
  if (state.runId !== prior.runId) throw new Error('Run changes are unsupported');

  if (prior.node === 'Patch' && state.node === 'Repair' && state.nextAction === 'revise-rejected-action') {
    const journal = journalSnapshotV02(getJournalSnapshot({ store, initialControl: options.controlSeed ?? DEFAULT_CONTROL }, state.taskId));
    if (!journal || journal.mode !== 'runnable' || journal.holdRef !== null || journal.activeClaimId || journal.claims.some(claim => claim.status !== 'closed' && claim.status !== 'settled')) {
      throw new Error('MATERIAL_REVISION_CONTROL_REQUIRED: Owner control must permit revision under the task lock');
    }
  }

  const saved: TaskState = { ...result.value, budgetLedgers: prior.budgetLedgers ?? [] };

  if (prior.node === 'AwaitPlan' && result.value.node === 'Patch' && options.commitApproval) {
    const priorBindings = readDecisionBindings(store, state.taskId);
    let bound = false;
    try {
      bound = await options.commitApproval(state.taskId);
      if (!bound) throw new Error('Failed to bind issued plan approval decision');
      await store.writeTask(state.taskId, saved);
    } catch (err) {
      if (bound) {
        try {
          await rollbackDecisionBindings(store, state.taskId, priorBindings);
        } catch (rollbackErr) {
          const writeErr: Error & { recoveryRequired?: boolean; taskId?: string; rollbackError?: unknown } = err instanceof Error ? err : new Error(String(err));
          Object.assign(writeErr, { recoveryRequired: true, taskId: state.taskId, rollbackError: rollbackErr });
          if (!writeErr.message.startsWith('PATCH_RECOVERY_REQUIRED:')) {
            writeErr.message = `PATCH_RECOVERY_REQUIRED: ${writeErr.message}`;
          }
          throw writeErr;
        }
      }
      throw err;
    }
    consumeStaged(options, state.stateVersion);
    return structuredClone(saved);
  }

  await store.writeTask(state.taskId, saved);
  consumeStaged(options, state.stateVersion);
  return structuredClone(saved);
}

/** Stages a host-verified completion transition binding inside the task lock. */
export async function stageCompletionReceipt(
  options: TaskOperationOptions,
  taskId: string | undefined,
  controlSeed: ControlRecordV02,
  loadTaskState: (taskId: string) => Promise<TaskState | null>,
  trusted: NonNullable<NonNullable<Parameters<typeof validateStateTransition>[2]>['trusted']>,
  binding?: {
    readonly expectedReviewHead?: number;
    readonly candidateDigest?: string;
    readonly controlVersion?: number;
    readonly decisionAuthorityGeneration?: number;
  },
): Promise<boolean> {
  if (!taskId) return false;
  return options.store.locked(taskId, async () => {
    const task = await loadTaskState(taskId);
    if (!task) return false;
    const expectedReviewHead = binding?.expectedReviewHead ?? ((trusted as Record<string, unknown>).expectedReviewHead as number | undefined);
    if (expectedReviewHead !== undefined && task.stateVersion !== expectedReviewHead) return false;
    const controlHead = await options.store.readControl(taskId, controlSeed);
    const completion = trusted.completion as Record<string, unknown> | undefined;
    const review = completion?.review as Record<string, unknown> | undefined;
    const controlVersion = binding?.controlVersion ?? (completion?.controlVersion as number | undefined) ?? controlHead?.controlVersion;
    const decisionAuthorityGeneration =
      binding?.decisionAuthorityGeneration ??
      (completion?.decisionAuthorityGeneration as number | undefined) ??
      (review?.decisionAuthorityGeneration as number | undefined) ??
      controlHead?.activeAuthorityRef?.decisionAuthorityGeneration;
    if (controlVersion === undefined || controlHead?.controlVersion !== controlVersion) return false;
    if (decisionAuthorityGeneration !== undefined && controlHead?.activeAuthorityRef?.decisionAuthorityGeneration !== decisionAuthorityGeneration) return false;
    const candidateDigest = binding?.candidateDigest ?? ((trusted as Record<string, unknown>).candidateDigest as string | undefined);
    const targetVersion = (expectedReviewHead !== undefined ? expectedReviewHead : task.stateVersion) + 1;
    options.trustedTransitions[targetVersion] = trusted;
    if (options.stagedBindings) {
      options.stagedBindings[targetVersion] = { candidateDigest, expectedReviewHead, controlVersion, decisionAuthorityGeneration };
    }
    return true;
  });
}

/** Consumes the staged facts for one version, only after its task write succeeded, so a failed write can retry. */
function consumeStaged(options: TaskOperationOptions, stateVersion: number): void {
  if (Object.prototype.hasOwnProperty.call(options.trustedTransitions, stateVersion)) {
    Reflect.deleteProperty(options.trustedTransitions, stateVersion);
  }
  if (options.stagedBindings && Object.prototype.hasOwnProperty.call(options.stagedBindings, stateVersion)) {
    Reflect.deleteProperty(options.stagedBindings, stateVersion);
  }
}

export async function checkpoint(options: TaskOperationOptions, state: TaskState): Promise<void> {
  const { store } = options;
  let snapshot: TaskState;
  try {
    snapshot = structuredClone(state);
  } catch {
    throw new Error('Invalid checkpoint state: not cloneable');
  }
  const validated = validateTaskState(snapshot);
  if (!validated.ok) throw new Error(`Invalid checkpoint state: ${validated.errors.map(error => error.message).join(', ')}`);
  if (!isSafeStorageId(snapshot.taskId)) throw new Error('Invalid checkpoint task id');
  const taskId = snapshot.taskId;
  return store.locked(taskId, async () => {
    const prior = await store.readTask(taskId);
    if (!prior) throw new Error('Checkpoint requires an existing task');
    if (!equal(snapshot.budgetLedgers, prior.budgetLedgers)) throw new Error('Stale checkpoint accounting');
    if (snapshot.stateVersion === prior.stateVersion) {
      if (!equal(snapshot, prior)) throw new Error('Conflicting same-version checkpoint');
      await store.writeCheckpoint(taskId, prior);
      return;
    }
    const saved = await applyTransition(options, validated.value, prior.stateVersion);
    await store.writeCheckpoint(taskId, saved);
  });
}

export async function recover(options: TaskOperationOptions, taskId: string): Promise<TaskState> {
  const { store } = options;
  if (!isSafeStorageId(taskId)) throw new Error('Invalid recovery task id');
  const checkpointState = await store.readCheckpoint(taskId);
  if (!checkpointState) throw new Error(`No checkpoint found for task ${taskId}`);
  const current = await store.readTask(taskId);
  const recovered: TaskState = { ...checkpointState, ...(current?.budgetLedgers?.length ? { budgetLedgers: current.budgetLedgers } : {}) };
  const validated = validateTaskState(recovered);
  if (!validated.ok) throw new Error(`Recovered task state invalid: ${validated.errors.map(error => error.message).join(', ')}`);
  return structuredClone(validated.value);
}

/**
 * The owner-derived trusted facts for a transition the caller supplied none for. Only the
 * AwaitPlan→Patch approval is derivable from durable owner state; every other edge stays as before.
 */
async function derivedTrusted(options: TaskOperationOptions, state: TaskState, prior: TaskState): Promise<NonNullable<Parameters<typeof validateStateTransition>[2]>['trusted'] | undefined> {
  if (!options.trustedApproval || prior.node !== 'AwaitPlan' || state.node !== 'Patch') return undefined;
  return options.trustedApproval(prior.taskId);
}
