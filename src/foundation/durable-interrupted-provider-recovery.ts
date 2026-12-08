/** Conservative provider recovery over selected durable owner facts; never resumes execution. */
import type { DurableStatePortV02 } from '../persistence/adapters/state-port-v02.ts';
import type { InterruptedAttemptObservationV02, InterruptedAttemptQueryV02 } from '../persistence/adapters/state-port-v02-interrupted-attempt.ts';
import { inspectPossibleLaunchEvidence } from '../contracts/foundation/uc03/v02/provider-launch-evidence.ts';
import { buildProviderOutcomeReceipt } from './model-v02-dispatch.ts';

export interface InterruptedProviderRecoveryResultV02 {
  readonly status: 'uncertain-held' | 'reconciliation-required';
  readonly limitation?: 'launch-history-not-observable';
  readonly observation: InterruptedAttemptObservationV02;
}

/**
 * Records only missing knowledge using the closed E1 query and its task-bound owner. Replays
 * exact existing uncertainty to complete owner tails, then rereads; conflicting observed outcomes
 * remain authoritative. Missing/corrupt/unsupported facts refuse with null; infrastructure errors
 * and lost recording replies propagate. Bounded live lock contention may reject; callers can
 * retry from a fresh E1 read after the owner releases the lock. No result grants continuation
 * or billing authority. Initial refusal writes nothing, but authority can change between the
 * separately locked read and recording: null may then follow persisted conservative uncertainty.
 * A null result never authorizes continuation or promises absence of a committed outcome.
 * E1 hides private dispatch history after uncertainty, so receipts without public launch evidence
 * explicitly require reconciliation even when the owner may retain confirmed dispatch privately.
 */
export async function recoverDurableInterruptedProviderAttempt(
  statePort: Pick<DurableStatePortV02, 'taskId' | 'readInterruptedAttempt' | 'recordOutcome'>,
  query: InterruptedAttemptQueryV02,
): Promise<InterruptedProviderRecoveryResultV02 | null> {
  let request: InterruptedAttemptQueryV02;
  try {
    request = structuredClone(query);
  } catch {
    return null;
  }
  if (!request || !statePort.taskId || statePort.taskId !== request.taskId) return null;
  let observation = await statePort.readInterruptedAttempt(request);
  if (!observation || observation.admission.taskId !== request.taskId || observation.admission.subjectKind !== 'provider-request') return null;
  const prior = observation.outcome.status === 'recorded-outcome' ? observation.outcome.receipt : undefined;
  if (!prior || prior.outcome === 'uncertain') {
    const receipt =
      prior ??
      buildProviderOutcomeReceipt(
        observation.admission,
        observation.claim,
        observation.attempt,
        'uncertain',
        { outcome: 'uncertain', reason: 'INTERRUPTED_PROVIDER_ATTEMPT' },
        undefined,
        observation.claimStatus === 'attempting',
      );
    // Always replay uncertainty: both uncertain statuses can still precede the control write.
    await statePort.recordOutcome(receipt);
    observation = await statePort.readInterruptedAttempt(request);
  }
  if (!observation || observation.admission.taskId !== request.taskId || observation.admission.subjectKind !== 'provider-request' || observation.outcome.status !== 'recorded-outcome') return null;
  const receipt = observation.outcome.receipt;
  if (receipt.outcome !== 'uncertain') return { status: 'reconciliation-required', observation };
  if (observation.claimStatus !== 'uncertain' || observation.attemptStatus !== 'uncertain') return null;
  if (inspectPossibleLaunchEvidence(observation.admission, observation.claim, observation.attempt, receipt) !== 'present-valid') {
    return { status: 'reconciliation-required', limitation: 'launch-history-not-observable', observation };
  }
  return { status: 'uncertain-held', observation };
}
