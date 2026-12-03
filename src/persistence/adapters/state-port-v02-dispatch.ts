/**
 * Dispatch confirmation for the durable UC-03 v0.2 state port.
 *
 * Moves an open claim and its attempt from `attempting` to `dispatched` in write order
 * (attempt -> claim -> control last). Exact replays and interrupted partial writes converge
 * safely; stale, malformed, fenced, or mismatched callers refuse with zero effects.
 */
import type { DispatchConfirmationRequestV02, DispatchConfirmationResultV02 } from '../../contracts/foundation/uc03.ts';
import { NEUTRAL_DISPATCH_CONFIRMATION_RESULT_V02, parseDispatchConfirmationRequestV02 } from '../../contracts/foundation/uc03.ts';
import { actorPayloadDigest, equal } from './state-port-v02-admission.ts';
import type { StatePortStore } from './state-port-v02-storage.ts';
import type { ControlRecordV02, StoredAttemptV02 } from './state-port-v02-types.ts';
import { DEFAULT_CONTROL } from './state-port-v02-types.ts';

export async function confirmDispatch(store: StatePortStore, request: DispatchConfirmationRequestV02, initialControl?: ControlRecordV02): Promise<DispatchConfirmationResultV02> {
  const snapshot = parseDispatchConfirmationRequestV02(request);
  if (!snapshot) return NEUTRAL_DISPATCH_CONFIRMATION_RESULT_V02;
  const located = await store.findClaimTask(snapshot.claimId);
  if (!located) return NEUTRAL_DISPATCH_CONFIRMATION_RESULT_V02;
  const taskId = located.taskId;
  return store.locked(taskId, async () => {
    const control = await store.readControl(taskId, initialControl ?? DEFAULT_CONTROL);
    const claimRecord = await store.readClaim(taskId, snapshot.claimId);
    const attempt = claimRecord?.attemptId ? await store.readAttempt(taskId, claimRecord.attemptId) : null;
    const task = await store.readTask(taskId);
    const fence = await store.readFence(taskId, snapshot.claimId);
    if (
      !claimRecord ||
      !attempt ||
      !task ||
      fence !== null ||
      claimRecord.receipt.taskId !== taskId ||
      attempt.claimId !== snapshot.claimId ||
      claimRecord.attemptId !== snapshot.attemptId ||
      attempt.receipt.attemptId !== snapshot.attemptId ||
      attempt.outcomeReceiptId !== undefined ||
      control.activeClaimId !== snapshot.claimId ||
      control.epoch !== snapshot.expectedEpoch ||
      claimRecord.receipt.epoch !== snapshot.expectedEpoch ||
      attempt.receipt.epoch !== snapshot.expectedEpoch ||
      !control.activeAuthorityRef ||
      !equal(control.activeAuthorityRef, claimRecord.authorityRef) ||
      task.stateVersion !== attempt.receipt.postBeginTaskStateVersion ||
      snapshot.payloadDigest !== attempt.receipt.executorIdentity.payloadDigest ||
      snapshot.payloadDigest !== actorPayloadDigest(claimRecord.context) ||
      snapshot.expectedControlVersion !== attempt.receipt.postBeginControlVersion
    ) {
      return NEUTRAL_DISPATCH_CONFIRMATION_RESULT_V02;
    }

    const nextControlVersion = attempt.receipt.postBeginControlVersion + 1;
    const alreadyCommittedControl = control.controlVersion > nextControlVersion || (control.controlVersion === nextControlVersion && control.mode === 'runnable' && control.holdRef === null);
    if (claimRecord.status === 'dispatched' && attempt.status === 'dispatched' && alreadyCommittedControl) {
      return {
        outcome: 'already-dispatched',
        claimId: snapshot.claimId,
        attemptId: snapshot.attemptId,
        controlVersion: nextControlVersion,
      };
    }

    const validPending =
      (claimRecord.status === 'attempting' && (attempt.status === 'attempting' || attempt.status === 'dispatched')) || (claimRecord.status === 'dispatched' && attempt.status === 'dispatched');
    if (!validPending || control.mode !== 'runnable' || control.holdRef !== null || control.controlVersion !== attempt.receipt.postBeginControlVersion) {
      return NEUTRAL_DISPATCH_CONFIRMATION_RESULT_V02;
    }

    if (attempt.status !== 'dispatched' || attempt.dispatchConfirmed !== true) {
      await store.writeJson(store.statePath(taskId, `attempt-${attempt.receipt.attemptId}.json`), {
        ...attempt,
        status: 'dispatched',
        dispatchConfirmed: true,
      } satisfies StoredAttemptV02);
    }
    if (claimRecord.status !== 'dispatched' || claimRecord.dispatchConfirmed !== true) {
      await store.writeClaim(taskId, { ...claimRecord, status: 'dispatched', dispatchConfirmed: true });
    }
    await store.writeControl(taskId, { ...control, controlVersion: nextControlVersion });

    return {
      outcome: 'dispatched',
      claimId: snapshot.claimId,
      attemptId: snapshot.attemptId,
      controlVersion: nextControlVersion,
    };
  });
}
