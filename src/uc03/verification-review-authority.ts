/** Review evidence port readiness and fresh owner authority, shared by lookup and persistence. */
import { isVerificationAuthoritySnapshotV02 } from '../contracts/foundation/uc03.ts';
import type { TaskState, BugTask, StatePortV02 } from '../contracts/foundation/uc03.ts';
import type { ReviewAuthorityV1 } from '../contracts/review.ts';
import type { UC03GraphConfig } from './graph-types.ts';
import { currentPlanBindingDigest } from './graph-patch-ancestry.ts';

/** Port shape and declared tier are prerequisites, never proof of an owner delivery. */
export function boundReviewPortReady(config: UC03GraphConfig): boolean {
  const port = config.reviewEvidence;
  return (
    !!port &&
    port.reviewEvidenceApiVersion === 'uc06-review-evidence/1' &&
    port.provenance === (config.mode === 'production' ? 'real' : 'mock') &&
    ['persistObservation', 'loadObservation', 'recoverObservation'].every(key => typeof port[key as keyof typeof port] === 'function')
  );
}

export async function currentReviewAuthority(owner: StatePortV02 | undefined, task: BugTask, state: TaskState): Promise<ReviewAuthorityV1 | undefined> {
  const snapshot = await owner?.readVerificationAuthoritySnapshot?.(task.taskId);
  if (
    !snapshot ||
    !isVerificationAuthoritySnapshotV02(snapshot) ||
    snapshot.taskId !== task.taskId ||
    snapshot.runId !== state.runId ||
    snapshot.stateVersion !== state.stateVersion ||
    snapshot.repositoryRevisionDigest !== state.repositoryRevisionDigest ||
    snapshot.controlMode !== 'runnable' ||
    snapshot.holdRef !== null ||
    snapshot.activeClaimId !== null ||
    !state.plan?.decisionRef
  )
    return undefined;
  return {
    taskStateVersion: state.stateVersion,
    controlVersion: snapshot.controlVersion,
    epoch: snapshot.epoch,
    decisionAuthorityGeneration: snapshot.decisionAuthorityGeneration,
    planDecisionRef: state.plan.decisionRef,
    planBindingDigest: currentPlanBindingDigest(task, state),
  };
}
