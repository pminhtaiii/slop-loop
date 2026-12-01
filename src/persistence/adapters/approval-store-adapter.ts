import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { ApprovalStore, StoreResponse } from '../../approvals/service-data.ts';
import type { PortProvenance } from '../../contracts/foundation/uc03.ts';
import {
  type ApprovalRequestRecord,
  type ApprovalTaskControl,
  type DecisionEvent,
  type DeveloperDirection,
  type HumanResolution,
  type PolicyProfile,
  validateApprovalRequestRecord,
  validateDeveloperDirection,
  validateHumanResolution,
  validatePolicyProfile,
} from '../../contracts/approvals/contracts.ts';
import type { DurableStore } from '../store.ts';

import {
  DEFAULT_POLICY_PROFILE,
  type DurableApprovalStoreOptions,
  type EventAppendResult,
  type StoredHistory,
  type StorePayload,
  checkDirectionPreconditions,
  checkReplacePreconditions,
  checkResolvePreconditions,
  decisionDir,
  isSafeId,
  makeFailure,
  initialControlMapping,
  initialControl,
  makeInitialControl,
  makeResponse,
  readStoredTaskControl,
  readStoredRequest,
  readStoredHistory,
  taskDir,
  writeJsonAtomic,
} from './approval-types.ts';
import { committedEventId, directionReceiptId, directionResponse, requestCreatedResponse, requestEventId, requestReplacedResponse, resolutionResponse } from './approval-store-receipts.ts';
import { appendEvent, appendEvents, readEvents } from './approval-events.ts';
import { type ApprovalJournalControl, mutationTaskId, withApprovalJournal } from './approval-journal-control.ts';

/** Durable file-backed approval store adapter implementing UC-05 contracts. */
export class DurableApprovalStore implements ApprovalStore {
  readonly provenance: PortProvenance;
  private readonly storageDir: string;
  readonly durableStore?: DurableStore | undefined;
  readonly profile: PolicyProfile;

  /** Initializes DurableApprovalStore with isolated directory and policy profile. */
  constructor(options: DurableApprovalStoreOptions & { readonly provenance?: PortProvenance }) {
    this.provenance = options.provenance ?? 'mock';
    if (this.provenance !== 'mock' && this.provenance !== 'real') throw new Error('Invalid approval store provenance');
    this.storageDir = options.storageDir;
    this.durableStore = options.durableStore;
    if (options.profile === undefined) {
      this.profile = DEFAULT_POLICY_PROFILE;
    } else {
      const profRes = validatePolicyProfile(options.profile);
      if (!profRes.ok) {
        const msg = profRes.errors.map(e => e.message).join('; ');
        throw new Error(`Invalid policy profile: ${msg}`);
      }
      this.profile = profRes.value;
    }
    mkdirSync(this.storageDir, { recursive: true });
  }

  /** Loads or initializes task control metadata. */
  loadTaskControl(taskId: string): StoreResponse<ApprovalTaskControl> {
    if (!isSafeId(taskId)) return makeFailure<ApprovalTaskControl>('unknown', 1, 'denied', 'invalid-id');
    const res = this.readTaskControl(taskId);
    if (res.safe.safeReasonCode !== 'control-not-found') return res;
    const initial = initialControl(taskId, initialControlMapping(this.durableStore, taskId, undefined));
    if (initial.value !== null) writeJsonAtomic(join(taskDir(this.storageDir, taskId), 'control.json'), initial.value);
    return initial;
  }

  private readTaskControl(taskId: string): StoreResponse<ApprovalTaskControl> {
    return readStoredTaskControl(this.storageDir, taskId);
  }

  readRequest(decisionId: string): StoreResponse<ApprovalRequestRecord> {
    return readStoredRequest(this.storageDir, decisionId);
  }

  readHistory(taskId: string): StoreResponse<StoredHistory> {
    return readStoredHistory(this.storageDir, taskId);
  }

  /** Reads decision events for a task. */
  readEvents(taskId: string): StoreResponse<readonly DecisionEvent[]> {
    return readEvents(this.storageDir, taskId);
  }

  /** Creates a pending approval request and transitions task to waiting mode. */
  createPendingAndPause(input: unknown): StoreResponse<ApprovalRequestRecord> {
    return withApprovalJournal(
      this.durableStore,
      this.provenance === 'real',
      mutationTaskId(input, 'request', id => this.readRequest(id).value),
      this.storageDir,
      this.profile,
      journal => this.createPendingAndPauseLocked(input, journal),
    );
  }

  private createPendingAndPauseLocked(input: unknown, journal?: ApprovalJournalControl): StoreResponse<ApprovalRequestRecord> {
    if (!input || typeof input !== 'object') return makeFailure<ApprovalRequestRecord>('unknown', 1, 'denied', 'invalid-input');

    const payload = input as StorePayload;

    const validReq = validateApprovalRequestRecord(payload.request);
    if (!validReq.ok) return makeFailure<ApprovalRequestRecord>('unknown', 1, 'denied', 'invalid-request');
    const request = validReq.value;

    const currentControlRes = this.readTaskControl(request.taskId);
    let currentControl: ApprovalTaskControl;
    if (currentControlRes.safe.outcome === 'ok' && currentControlRes.value) {
      currentControl = currentControlRes.value;
    } else if (currentControlRes.safe.safeReasonCode === 'control-not-found') {
      currentControl = makeInitialControl(request.taskId, request);
    } else {
      return makeFailure<ApprovalRequestRecord>(request.taskId, 1, 'denied', 'control-unavailable');
    }

    if (payload.expectedControlVersion !== undefined && currentControl.version !== payload.expectedControlVersion) {
      return makeFailure<ApprovalRequestRecord>(request.taskId, currentControl.version, 'conflict', 'version-conflict', request.decisionId);
    }
    if (currentControl.mode !== 'runnable') {
      return makeFailure<ApprovalRequestRecord>(request.taskId, currentControl.version, 'conflict', 'task-not-runnable', request.decisionId);
    }
    const decPath = decisionDir(this.storageDir, request.decisionId);
    if (existsSync(join(decPath, 'request.json'))) {
      return makeFailure<ApprovalRequestRecord>(request.taskId, currentControl.version, 'conflict', 'decision-id-in-use', request.decisionId);
    }

    const updatedControl: ApprovalTaskControl = {
      ...currentControl,
      version: currentControl.version + 1,
      epoch: currentControl.epoch + 1,
      mode: 'waiting',
      pendingDecisionId: request.decisionId,
      continuationRef: request.continuationRef,
      reasonCode: 'waiting-approval',
    };

    const reqPath = join(decPath, 'request.json');
    journal?.pause(request, payload.event);
    let eventRef: string | null;
    try {
      writeJsonAtomic(reqPath, request);
      const evRes = this.appendEvent(request.taskId, payload.event);
      if (!evRes.ok) {
        rmSync(reqPath, { force: true });
        return makeFailure<ApprovalRequestRecord>(request.taskId, currentControl.version, evRes.error, evRes.reason, request.decisionId);
      }
      writeJsonAtomic(join(taskDir(this.storageDir, request.taskId), 'control.json'), updatedControl);
      eventRef = committedEventId(payload.event, this.profile);
    } catch {
      rmSync(reqPath, { force: true });
      return makeFailure<ApprovalRequestRecord>(request.taskId, currentControl.version, 'unavailable', 'storage-error', request.decisionId);
    }

    return requestCreatedResponse(updatedControl, request, eventRef);
  }

  /** Resolves a pending decision with trusted operator decision. */
  resolvePending(input: unknown): StoreResponse<HumanResolution> {
    return withApprovalJournal(
      this.durableStore,
      this.provenance === 'real',
      mutationTaskId(input, 'trustedResponse', id => this.readRequest(id).value),
      this.storageDir,
      this.profile,
      journal => this.resolvePendingLocked(input, journal),
    );
  }

  private resolvePendingLocked(input: unknown, journal?: ApprovalJournalControl): StoreResponse<HumanResolution> {
    if (!input || typeof input !== 'object') return makeFailure<HumanResolution>('unknown', 1, 'denied', 'invalid-input');

    const payload = input as StorePayload;

    const rawResponse = payload.trustedResponse as Record<string, unknown> | undefined;
    const decisionId = typeof rawResponse?.['decisionId'] === 'string' ? rawResponse['decisionId'] : '';

    const reqRes = this.readRequest(decisionId);
    if (reqRes.safe.outcome !== 'ok' || !reqRes.value) {
      return makeFailure<HumanResolution>('unknown', 1, 'denied', 'decision-not-found', decisionId);
    }
    const request = reqRes.value;

    const currentControlRes = this.readTaskControl(request.taskId);
    if (currentControlRes.safe.outcome !== 'ok' || !currentControlRes.value) {
      return makeFailure<HumanResolution>(request.taskId, 1, 'denied', 'control-unavailable', decisionId);
    }
    const currentControl = currentControlRes.value;

    const preErr = checkResolvePreconditions(currentControl, request, payload);
    if (preErr) {
      const outcome = preErr === 'missing-trusted-operator' ? 'denied' : 'conflict';
      return makeFailure<HumanResolution>(request.taskId, currentControl.version, outcome, preErr, decisionId, request.requestVersion);
    }

    const validResponse = validateHumanResolution(payload.trustedResponse, {
      expectedDecisionId: request.decisionId,
      expectedRequestVersion: request.requestVersion,
      trustedOperator: payload.trustedOperator,
    });
    if (!validResponse.ok) return makeFailure<HumanResolution>(request.taskId, currentControl.version, 'denied', 'invalid-resolution', decisionId);
    const resolution = validResponse.value;

    const historyRes = this.readHistory(request.taskId);
    if (historyRes.safe.outcome !== 'ok' || !historyRes.value) {
      return makeFailure<HumanResolution>(request.taskId, currentControl.version, 'unavailable', 'history-unavailable', decisionId);
    }

    const priorResolution = historyRes.value.resolutions.find(r => r.decisionId === resolution.decisionId);
    // A replay must match the stored decision too: the response key comes from the operator, so a retry could otherwise rewrite control under the committed event's identity.
    if (priorResolution !== undefined && (priorResolution.responseKey !== resolution.responseKey || priorResolution.decision !== resolution.decision)) {
      return makeFailure<HumanResolution>(request.taskId, currentControl.version, 'conflict', 'decision-not-pending', decisionId);
    }

    const nextMode = resolution.decision === 'approved' ? 'runnable' : 'rejected';
    const commitJournal = journal?.resolution(request, resolution.decision === 'approved');
    const updatedControl: ApprovalTaskControl = {
      ...currentControl,
      version: currentControl.version + 1,
      epoch: currentControl.epoch + 1,
      mode: nextMode,
      pendingDecisionId: null,
      continuationRef: null,
      reasonCode: resolution.decision === 'approved' ? 'developer-approved' : 'developer-rejected',
    };

    if (priorResolution === undefined) {
      const evRes = this.appendEvent(request.taskId, payload.event);
      if (!evRes.ok) {
        return makeFailure<HumanResolution>(request.taskId, currentControl.version, evRes.error, evRes.reason, decisionId);
      }
      writeJsonAtomic(join(taskDir(this.storageDir, request.taskId), 'history.json'), {
        ...historyRes.value,
        resolutions: [...historyRes.value.resolutions, resolution],
      });
    }

    writeJsonAtomic(join(taskDir(this.storageDir, request.taskId), 'control.json'), updatedControl);

    commitJournal?.();

    // The receipt names the event the store committed: the replayed resolution's own event, never a new one.
    return resolutionResponse(updatedControl, resolution, priorResolution?.eventId ?? committedEventId(payload.event, this.profile), priorResolution !== undefined);
  }

  /** Records an operator direction to pause, resume, or end task execution. */
  recordDirection(input: unknown): StoreResponse<DeveloperDirection> {
    return withApprovalJournal(
      this.durableStore,
      this.provenance === 'real',
      mutationTaskId(input, 'direction', id => this.readRequest(id).value),
      this.storageDir,
      this.profile,
      journal => this.recordDirectionLocked(input, journal),
    );
  }

  private recordDirectionLocked(input: unknown, journal?: ApprovalJournalControl): StoreResponse<DeveloperDirection> {
    if (!input || typeof input !== 'object') return makeFailure<DeveloperDirection>('unknown', 1, 'denied', 'invalid-input');

    const payload = input as StorePayload;

    const rawDir = payload.direction as Record<string, unknown> | undefined;
    const taskId = typeof rawDir?.['taskId'] === 'string' ? rawDir['taskId'] : '';
    if (!isSafeId(taskId)) return makeFailure<DeveloperDirection>('unknown', 1, 'denied', 'invalid-id');

    const controlReadRes = this.readTaskControl(taskId);
    let currentControl: ApprovalTaskControl;
    if (controlReadRes.safe.outcome === 'ok' && controlReadRes.value) {
      currentControl = controlReadRes.value;
    } else if (controlReadRes.safe.safeReasonCode === 'control-not-found') {
      const mapping = initialControlMapping(this.durableStore, taskId, undefined);
      if (mapping === null) return makeFailure<DeveloperDirection>(taskId, 1, 'denied', 'invalid-stored-task');
      currentControl = makeInitialControl(taskId, mapping);
    } else {
      return makeFailure<DeveloperDirection>(taskId, 1, controlReadRes.safe.outcome, controlReadRes.safe.safeReasonCode);
    }

    const preErr = checkDirectionPreconditions(currentControl, payload);
    if (preErr) {
      const outcome = preErr === 'missing-trusted-operator' ? 'denied' : 'conflict';
      return makeFailure<DeveloperDirection>(taskId, currentControl.version, outcome, preErr);
    }

    const validDir = validateDeveloperDirection(payload.direction, {
      expectedTaskId: taskId,
      expectedVersion: currentControl.version,
      expectedEpoch: currentControl.epoch,
      trustedOperator: payload.trustedOperator,
    });
    if (!validDir.ok) return makeFailure<DeveloperDirection>(taskId, currentControl.version, 'denied', 'invalid-direction');
    const direction = validDir.value;

    const historyRes = this.readHistory(direction.taskId);
    if (historyRes.safe.outcome !== 'ok' || !historyRes.value) {
      return makeFailure<DeveloperDirection>(taskId, currentControl.version, 'unavailable', 'history-unavailable');
    }

    const priorDirection = historyRes.value.directions.find(d => d.directionId === direction.directionId);
    if (priorDirection !== undefined && priorDirection.responseKey !== direction.responseKey) {
      return makeFailure<DeveloperDirection>(direction.taskId, currentControl.version, 'conflict', 'invalid-direction');
    }

    const nextMode = direction.direction === 'end' ? 'ended' : 'runnable';
    const commitJournal = journal?.direction(currentControl, direction);
    const updatedControl: ApprovalTaskControl = {
      ...currentControl,
      version: currentControl.version + 1,
      epoch: currentControl.epoch + 1,
      mode: nextMode,
      pendingDecisionId: null,
      continuationRef: null,
      reasonCode: `direction-${direction.direction}`,
    };

    if (priorDirection === undefined) {
      const evRes = this.appendEvent(direction.taskId, payload.event);
      if (!evRes.ok) {
        return makeFailure<DeveloperDirection>(direction.taskId, currentControl.version, evRes.error, evRes.reason);
      }
      writeJsonAtomic(join(taskDir(this.storageDir, direction.taskId), 'history.json'), {
        ...historyRes.value,
        directions: [...historyRes.value.directions, direction],
      });
    }

    writeJsonAtomic(join(taskDir(this.storageDir, direction.taskId), 'control.json'), updatedControl);

    commitJournal?.();

    // A replay acknowledges the stored direction's own event, never a freshly supplied id.
    return directionResponse(updatedControl, direction, directionReceiptId(this.storageDir, direction, priorDirection !== undefined, payload.event, this.profile));
  }

  /** Replaces a stale pending approval request with a refreshed request. */
  replaceStalePending(input: unknown): StoreResponse<ApprovalRequestRecord> {
    return withApprovalJournal(
      this.durableStore,
      this.provenance === 'real',
      mutationTaskId(input, 'replacement', id => this.readRequest(id).value),
      this.storageDir,
      this.profile,
      journal => this.replaceStalePendingLocked(input, journal),
    );
  }

  private replaceStalePendingLocked(input: unknown, journal?: ApprovalJournalControl): StoreResponse<ApprovalRequestRecord> {
    if (!input || typeof input !== 'object') return makeFailure<ApprovalRequestRecord>('unknown', 1, 'denied', 'invalid-input');

    const payload = input as StorePayload;

    const validReq = validateApprovalRequestRecord(payload.replacement);
    if (!validReq.ok) return makeFailure<ApprovalRequestRecord>('unknown', 1, 'denied', 'invalid-replacement');
    const replacement = validReq.value;

    const controlRes = this.readTaskControl(replacement.taskId);
    if (controlRes.safe.outcome !== 'ok' || !controlRes.value) {
      return makeFailure<ApprovalRequestRecord>(replacement.taskId, 1, 'denied', 'control-unavailable');
    }
    const currentControl = controlRes.value;

    const preErr = checkReplacePreconditions(currentControl, replacement, this.storageDir, payload);
    if (preErr) {
      return makeFailure<ApprovalRequestRecord>(replacement.taskId, currentControl.version, 'conflict', preErr, replacement.decisionId);
    }

    if (payload.events !== undefined && !Array.isArray(payload.events)) {
      return makeFailure<ApprovalRequestRecord>(replacement.taskId, currentControl.version, 'denied', 'invalid-events', replacement.decisionId);
    }

    const updatedControl: ApprovalTaskControl = {
      ...currentControl,
      version: currentControl.version + 1,
      epoch: currentControl.epoch + 1,
      mode: 'waiting',
      pendingDecisionId: replacement.decisionId,
      continuationRef: replacement.continuationRef,
      reasonCode: 'stale-pending-replaced',
    };

    const repFile = join(decisionDir(this.storageDir, replacement.decisionId), 'request.json');
    const pendingEvent = payload.events?.find(event => committedEventId(event, this.profile) === requestEventId(payload.events ?? [], replacement.decisionId, this.profile));
    journal?.pause(replacement, pendingEvent, currentControl.pendingDecisionId ?? undefined);
    let eventRef: string | null;
    try {
      writeJsonAtomic(repFile, replacement);
      const evRes = this.appendEvents(replacement.taskId, payload.events);
      if (!evRes.ok) {
        rmSync(repFile, { force: true });
        return makeFailure<ApprovalRequestRecord>(replacement.taskId, currentControl.version, evRes.error, evRes.reason, replacement.decisionId);
      }
      writeJsonAtomic(join(taskDir(this.storageDir, replacement.taskId), 'control.json'), updatedControl);
      eventRef = requestEventId(payload.events ?? [], replacement.decisionId, this.profile);
    } catch {
      rmSync(repFile, { force: true });
      return makeFailure<ApprovalRequestRecord>(replacement.taskId, currentControl.version, 'unavailable', 'storage-error', replacement.decisionId);
    }

    return requestReplacedResponse(updatedControl, replacement, eventRef);
  }

  /** Appends a decision event to the task audit log. */
  appendEvent(taskId: string, event: unknown): EventAppendResult {
    return appendEvent(this.storageDir, taskId, event, this.profile);
  }

  appendEvents(taskId: string, events: readonly unknown[] | undefined): EventAppendResult {
    return appendEvents(this.storageDir, taskId, events, this.profile);
  }
}
