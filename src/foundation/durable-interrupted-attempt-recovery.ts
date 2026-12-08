/** Conservative patch recovery records missing knowledge; it never executes or settles an effect. */
import type { DurableStatePortV02 } from '../persistence/adapters/state-port-v02.ts';
import type { InterruptedAttemptObservationV02, InterruptedAttemptQueryV02 } from '../persistence/adapters/state-port-v02-interrupted-attempt.ts';
import { createPatchOutcomeReceipt } from './repository-outcome.ts';

export interface InterruptedPatchRecoveryResultV02 {
  readonly status: 'uncertain-held' | 'reconciliation-required';
  readonly observation: InterruptedAttemptObservationV02;
}

/**
 * Uses the closed query unchanged with its task-bound owner. Missing, stale, corrupt or unsupported facts
 * refuse with null. Deterministic uncertainty holds reservations; existing observed outcomes
 * require their existing reconciliation route. Storage/locking errors propagate, including a
 * lost recording reply: another invocation discovers the committed owner outcome without replay.
 * Neither result grants continuation authority.
 */
export async function recoverDurableInterruptedPatchAttempt(
  statePort: Pick<DurableStatePortV02, 'taskId' | 'readInterruptedAttempt' | 'recordOutcome'>,
  query: InterruptedAttemptQueryV02,
): Promise<InterruptedPatchRecoveryResultV02 | null> {
  let observation = await statePort.readInterruptedAttempt(query);
  if (!observation || statePort.taskId !== observation.admission.taskId || observation.admission.subjectKind !== 'repository-action' || observation.admission.action.kind !== 'apply_patch')
    return null;
  const prior = observation.outcome.status === 'recorded-outcome' ? observation.outcome.receipt : undefined;
  if (!prior || (prior.outcome === 'uncertain' && (observation.claimStatus !== 'uncertain' || observation.attemptStatus !== 'uncertain'))) {
    const receipt = prior ?? createPatchOutcomeReceipt(observation.claim, observation.attempt, observation.admission, 'uncertain');
    await statePort.recordOutcome(receipt);
    // A neutral/conflicting reply is not truth; a concurrent recorder may have won.
    observation = await statePort.readInterruptedAttempt(query);
  }
  if (!observation || observation.outcome.status !== 'recorded-outcome') return null;
  if (observation.outcome.receipt.outcome === 'uncertain' && (observation.claimStatus !== 'uncertain' || observation.attemptStatus !== 'uncertain')) return null;
  return { status: observation.outcome.receipt.outcome === 'uncertain' ? 'uncertain-held' : 'reconciliation-required', observation };
}
