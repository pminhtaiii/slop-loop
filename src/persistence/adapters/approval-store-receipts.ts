/** Success acknowledgements for committed durable approval mutations.
 *
 * UC-05 consumers trust a write only when the receipt carries their own transition's
 * outcome and committed event identity: request creation answers `pending` with the
 * request-event ID, and resolutions, directions and replacements acknowledge the event
 * they appended. Kept beside the adapter so that file stays within the 20,000-byte limit.
 */
import { validateDecisionEvent, validateHumanResolution } from '../../contracts/approvals/contracts.ts';
import type { ApprovalRequestRecord, ApprovalTaskControl, DeveloperDirection, HumanResolution, PolicyProfile } from '../../contracts/approvals/contracts.ts';
import type { StoreResponse } from '../../approvals/service-data.ts';
import { readEvents } from './approval-events.ts';
import { makeFailure, makeResponse, type StorePayload } from './approval-types.ts';

/** Event ID of a caller-supplied event that validates, else null (no event was appended). */
export function committedEventId(event: unknown, profile: PolicyProfile): string | null {
  if (event === undefined) return null;
  const checked = validateDecisionEvent(event, profile);
  return checked.ok ? checked.value.eventId : null;
}

/** The request event among a replacement batch, which is what the consumer acknowledges. */
export function requestEventId(events: readonly unknown[], decisionId: string, profile: PolicyProfile): string | null {
  for (const event of events) {
    const checked = validateDecisionEvent(event, profile);
    if (checked.ok && checked.value.type === 'approval-request-created' && checked.value.decisionId === decisionId) return checked.value.eventId;
  }
  return null;
}

/** Receipt id for a direction: its committed audit event on replay, else the event just appended. */
export function directionReceiptId(storageDir: string, direction: DeveloperDirection, replayed: boolean, event: unknown, profile: PolicyProfile): string | null {
  if (!replayed) return committedEventId(event, profile);
  const res = readEvents(storageDir, direction.taskId);
  return res.safe.outcome === 'ok' ? (res.value?.find(entry => entry.type === 'developer-direction-recorded' && entry.directionId === direction.directionId)?.eventId ?? null) : null;
}

export function requestCreatedResponse(control: ApprovalTaskControl, request: ApprovalRequestRecord, eventRef: string | null): StoreResponse<ApprovalRequestRecord> {
  return makeResponse(control, 'pending', 'pending-created', request, request.decisionId, request.requestVersion, eventRef);
}

export function requestReplacedResponse(control: ApprovalTaskControl, request: ApprovalRequestRecord, eventRef: string | null): StoreResponse<ApprovalRequestRecord> {
  return makeResponse(control, 'pending', 'stale-pending-replaced', request, request.decisionId, request.requestVersion, eventRef);
}

export function resolutionResponse(control: ApprovalTaskControl, resolution: HumanResolution, eventRef: string | null, alreadyResolved: boolean): StoreResponse<HumanResolution> {
  return makeResponse(control, 'ok', alreadyResolved ? 'already-resolved' : 'pending-resolved', resolution, resolution.decisionId, resolution.expectedRequestVersion, eventRef);
}

export function directionResponse(control: ApprovalTaskControl, direction: DeveloperDirection, eventRef: string | null): StoreResponse<DeveloperDirection> {
  return makeResponse(control, 'ok', 'direction-recorded', direction, null, null, eventRef);
}

/** Validates prior terminal resolution replays before enforcing live-pending preconditions. */
export function resolvePriorResolutionOutcome(
  currentControl: ApprovalTaskControl,
  request: ApprovalRequestRecord,
  payload: StorePayload,
  resolution: HumanResolution,
  priorResolution: HumanResolution | undefined,
): { readonly kind: 'use'; readonly resolution: HumanResolution } | { readonly kind: 'done'; readonly response: StoreResponse<HumanResolution> } {
  const decisionId = request.decisionId;
  if (payload.expectedRequestVersion !== undefined && payload.expectedRequestVersion !== request.requestVersion) {
    return { kind: 'done', response: makeFailure<HumanResolution>(request.taskId, currentControl.version, 'conflict', 'request-version-conflict', decisionId, request.requestVersion) };
  }
  if (priorResolution === undefined) return { kind: 'use', resolution };
  const op = payload.trustedOperator;
  if (
    typeof op !== 'object' ||
    op === null ||
    !('actorId' in op) ||
    !('channelRef' in op) ||
    !('provenance' in op) ||
    typeof op.actorId !== 'string' ||
    typeof op.channelRef !== 'string' ||
    op.provenance !== 'real'
  ) {
    return { kind: 'done', response: makeFailure<HumanResolution>(request.taskId, currentControl.version, 'denied', 'missing-trusted-operator', decisionId, request.requestVersion) };
  }
  const trustedOperator = { actorId: op.actorId, channelRef: op.channelRef, provenance: op.provenance };
  if (
    currentControl.mode !== 'waiting' &&
    priorResolution.operatorChannelRef !== trustedOperator.channelRef &&
    validateHumanResolution(priorResolution, {
      expectedDecisionId: request.decisionId,
      expectedRequestVersion: request.requestVersion,
      trustedOperator: {
        actorId: trustedOperator.actorId,
        channelRef: priorResolution.operatorChannelRef,
        provenance: trustedOperator.provenance,
      },
    }).ok
  ) {
    return { kind: 'done', response: makeFailure<HumanResolution>(request.taskId, currentControl.version, 'denied', 'foreign-operator', decisionId, request.requestVersion) };
  }
  const stored = validateHumanResolution(priorResolution, {
    expectedDecisionId: request.decisionId,
    expectedRequestVersion: request.requestVersion,
    trustedOperator,
  });
  if (!stored.ok) {
    return { kind: 'done', response: makeFailure<HumanResolution>(request.taskId, currentControl.version, 'unavailable', 'invalid-stored-resolution', decisionId, request.requestVersion) };
  }
  if (priorResolution.responseKey !== resolution.responseKey || priorResolution.decision !== resolution.decision) {
    const reason = currentControl.mode === 'waiting' ? 'decision-not-pending' : 'task-not-waiting';
    return { kind: 'done', response: makeFailure<HumanResolution>(request.taskId, currentControl.version, 'conflict', reason, decisionId, request.requestVersion) };
  }
  if (currentControl.mode !== 'waiting' && payload.expectedControlVersion === currentControl.version) {
    return { kind: 'done', response: makeFailure<HumanResolution>(request.taskId, currentControl.version, 'conflict', 'task-not-waiting', decisionId, request.requestVersion) };
  }
  if (currentControl.mode !== 'waiting' || currentControl.pendingDecisionId !== decisionId) {
    const replay = validateHumanResolution(payload.trustedResponse, {
      expectedDecisionId: request.decisionId,
      expectedRequestVersion: request.requestVersion,
      trustedOperator: payload.trustedOperator,
      existingTerminalResolution: priorResolution,
    });
    if (!replay.ok) return { kind: 'done', response: makeFailure<HumanResolution>(request.taskId, currentControl.version, 'conflict', 'decision-not-pending', decisionId, request.requestVersion) };
    return { kind: 'done', response: resolutionResponse(currentControl, priorResolution, priorResolution.eventId, true) };
  }
  return { kind: 'use', resolution: priorResolution };
}
