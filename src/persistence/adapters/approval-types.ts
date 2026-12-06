import { dirname, join } from 'node:path';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import type { StoreResponse } from '../../approvals/service-data.ts';
import {
  type ApprovalRequestRecord,
  type ApprovalTaskControl,
  type BindingAssessment,
  type DeveloperDirection,
  type DispatchClaim,
  type HumanResolution,
  type PolicyProfile,
  type SafeOperationOutcome,
  type SafeResult,
  UC05_APPROVAL_SCHEMA_VERSION,
  validateApprovalRequestRecord,
  validateApprovalTaskControl,
  validateHumanResolution,
} from '../../contracts/approvals/contracts.ts';
import type { DurableStore } from '../store.ts';
import { isSafeStorageId } from '../store.ts';
import { resolutionResponse } from './approval-store-receipts.ts';
import { StatePortStore } from './state-port-v02-storage.ts';

export interface DurableApprovalStoreOptions {
  readonly storageDir: string;
  readonly durableStore?: DurableStore | undefined;
  readonly profile?: unknown;
}

export type EventAppendResult =
  { readonly ok: true; readonly status: 'skipped' | 'idempotent' | 'appended' } | { readonly ok: false; readonly error: 'denied' | 'unavailable' | 'conflict'; readonly reason: string };

export const DEFAULT_POLICY_PROFILE: PolicyProfile = {
  schemaVersion: 'uc05-approval/0.1-draft',
  profileId: 'uc05-local-v1',
  profileVersion: '1',
  policyIdentity: { policyId: 'policy-1', policyVersion: '1', configId: 'config-1', configVersion: '1' },
  supportedActionKinds: ['run_command', 'apply_patch', 'approve_fix_plan'],
  commandRules: [{ ruleId: 'tests', executableRef: 'pytest', argvPrefix: ['-q', 'tests/'], workingDirectoryRef: 'repository-root', timeoutMs: 2000, maxOutputBytes: 8192 }],
  sensitivePaths: ['pyproject.toml'],
  patchBreadth: { maxFiles: 8, maxAddedDeletedLines: 400 },
  maxActionBytes: 65536,
  maxArgvEntries: 32,
  maxArgvEntryBytes: 4096,
  maxPresentationPageBytes: 8192,
  maxPresentationPages: 3,
  maxPresentationTotalBytes: 24576,
  maxEventBytes: 1024,
  operationDeadlineMs: 2000,
  maxMutationAttempts: 1,
  diagnosticRules: { maxBytes: 1024, redactSecrets: true, allowRawArtifacts: false, retainUnresolvedDecisions: true },
};

export interface StoredHistory {
  readonly resolutions: readonly HumanResolution[];
  readonly directions: readonly DeveloperDirection[];
  readonly assessments: readonly BindingAssessment[];
  readonly claims: readonly DispatchClaim[];
}

export interface StorePayload {
  readonly expectedControlVersion?: number;
  readonly expectedRequestVersion?: number;
  readonly request?: unknown;
  readonly replacement?: unknown;
  readonly trustedResponse?: unknown;
  readonly trustedOperator?: unknown;
  readonly direction?: unknown;
  readonly event?: unknown;
  readonly events?: readonly unknown[];
}

/** Constructs a success StoreResponse envelope. */
export function makeResponse<T>(
  c: Pick<ApprovalTaskControl, 'taskId' | 'version'>,
  outcome: SafeOperationOutcome,
  safeReasonCode: string,
  value: T | null,
  decisionId: string | null = null,
  requestVersion: number | null = null,
  eventRef: string | null = null,
): StoreResponse<T> {
  const safe: SafeResult = {
    schemaVersion: UC05_APPROVAL_SCHEMA_VERSION,
    outcome,
    safeReasonCode,
    taskId: c.taskId,
    decisionId,
    controlVersion: c.version,
    requestVersion,
    eventRef,
    safeNextAction: 'none',
  };
  return { safe, value };
}

/** Constructs a failure StoreResponse envelope. */
export const makeFailure = <T>(taskId: string, v: number, o: SafeOperationOutcome, code: string, dId: string | null = null, rV: number | null = null): StoreResponse<T> =>
  makeResponse<T>({ taskId, version: v }, o, code, null, dId, rV);

/** Validates that an identifier does not traverse directory bounds. */
export const isSafeId = (id: string): boolean => isSafeStorageId(id);

/** Resolves the approvals directory for a task. */
export const taskDir = (storageDir: string, taskId: string): string => join(storageDir, 'tasks', taskId, 'approvals');

/** Resolves the storage directory for a decision. */
export const decisionDir = (storageDir: string, dId: string): string => join(storageDir, 'decisions', dId);

export function readStoredTaskControl(storageDir: string, taskId: string): StoreResponse<ApprovalTaskControl> {
  if (!isSafeId(taskId)) return makeFailure('unknown', 1, 'denied', 'invalid-id');
  const path = join(taskDir(storageDir, taskId), 'control.json');
  if (!existsSync(path)) return makeFailure(taskId, 1, 'denied', 'control-not-found');
  try {
    const checked = validateApprovalTaskControl(JSON.parse(readFileSync(path, 'utf8')) as unknown);
    if (!checked.ok) return makeFailure(taskId, 1, 'denied', 'invalid-stored-control');
    return makeResponse(checked.value, 'ok', 'task-control-loaded', checked.value);
  } catch {
    return makeFailure(taskId, 1, 'unavailable', 'read-error');
  }
}

export function readStoredRequest(storageDir: string, decisionId: string): StoreResponse<ApprovalRequestRecord> {
  if (!isSafeId(decisionId)) return makeFailure('unknown', 1, 'denied', 'invalid-id', decisionId);
  const path = join(decisionDir(storageDir, decisionId), 'request.json');
  if (!existsSync(path)) return makeFailure('unknown', 1, 'invalid', 'unknown-decision');
  try {
    const checked = validateApprovalRequestRecord(JSON.parse(readFileSync(path, 'utf8')) as unknown);
    if (!checked.ok) return makeFailure('unknown', 1, 'denied', 'invalid-stored-request', decisionId);
    const request = checked.value;
    return makeResponse({ taskId: request.taskId, version: 1 }, 'ok', 'request-loaded', request, decisionId, request.requestVersion);
  } catch {
    return makeFailure('unknown', 1, 'unavailable', 'read-error', decisionId);
  }
}

export function readStoredHistory(storageDir: string, taskId: string): StoreResponse<StoredHistory> {
  if (!isSafeId(taskId)) return makeFailure('unknown', 1, 'denied', 'invalid-id');
  const path = join(taskDir(storageDir, taskId), 'history.json');
  if (!existsSync(path)) return makeResponse({ taskId, version: 1 }, 'ok', 'empty-history', { resolutions: [], directions: [], assessments: [], claims: [] });
  try {
    return parseStoredHistory(JSON.parse(readFileSync(path, 'utf8')) as unknown, taskId);
  } catch {
    return makeFailure(taskId, 1, 'unavailable', 'read-error');
  }
}

/** Controlled fallback mapping; real callers pass the task's actual repository/workspace. */
export const DEFAULT_TASK_MAPPING = { repositoryId: 'default-repo', workspaceId: 'default-ws' } as const;

interface TaskMapping {
  readonly repositoryId: string;
  readonly workspaceId: string;
}

const isApprovalId = (value: string): boolean => /^[A-Za-z0-9][A-Za-z0-9._:-]{0,126}$/.test(value);

/**
 * The actual repository/workspace mapping for a first control write.
 *
 * A pending request wins because UC-05 refuses a request whose mapping differs from the
 * control; otherwise the persisted task record supplies the binding. The durable v0.2 port is
 * the production owner of the task, so its claim-directory `v02/task.json` wins over the legacy
 * state path. A task with no record at all keeps the controlled seed; a record that exists but
 * cannot be read answers `null`, since persisting the seed would discard the real mapping.
 */
export function initialControlMapping(durableStore: DurableStore | undefined, taskId: string, request: TaskMapping | undefined): TaskMapping | null {
  if (request !== undefined) return { repositoryId: request.repositoryId, workspaceId: request.workspaceId };
  for (const taskPath of taskPaths(durableStore, taskId)) {
    const record = readTaskRecord(taskPath);
    if (!record.ok) return null;
    if (record.text === null) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(record.text);
    } catch {
      return null;
    }
    if (typeof parsed !== 'object' || parsed === null) return null;
    const { taskId: recordTaskId, repositoryId, workspaceId } = parsed as Record<string, unknown>;
    // Mirror DurableStore.loadTask: a record whose identity names another task cannot supply this task's binding.
    if (recordTaskId !== taskId) return null;
    if (typeof repositoryId !== 'string' || !isApprovalId(repositoryId) || typeof workspaceId !== 'string' || !isApprovalId(workspaceId)) return null;
    return { repositoryId, workspaceId };
  }
  return DEFAULT_TASK_MAPPING;
}

/** The initial control for a first write, or a refusal when an existing owner task record is unreadable. */
export function initialControl(taskId: string, mapping: TaskMapping | null): StoreResponse<ApprovalTaskControl> {
  if (mapping === null) return makeFailure<ApprovalTaskControl>(taskId, 1, 'denied', 'invalid-stored-task');
  const control = makeInitialControl(taskId, mapping);
  return makeResponse(control, 'ok', 'initial-control-created', control);
}

/** Task record locations in owner precedence order: the v0.2 claim directory, then the legacy state path. */
function taskPaths(durableStore: DurableStore | undefined, taskId: string): readonly string[] {
  if (durableStore === undefined) return [];
  return [new StatePortStore(durableStore).statePath(taskId, 'task.json'), durableStore.getTaskPath(taskId)];
}

/**
 * Reads one candidate task record. `ok` with `null` text is an absent record; a refused read is
 * not absence, since a legacy or default mapping would discard the record's real binding.
 */
function readTaskRecord(path: string): { readonly ok: true; readonly text: string | null } | { readonly ok: false } {
  try {
    return { ok: true, text: readFileSync(path, 'utf8') };
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR' ? { ok: true, text: null } : { ok: false };
  }
}

/** Generates initial default ApprovalTaskControl for a newly observed task.
 *
 * The mapping is the caller's actual task binding. A task-bound UC-05 context cannot be
 * re-mapped after the fact, so a store without one keeps the controlled fallback.
 */
export function makeInitialControl(taskId: string, mapping: { readonly repositoryId: string; readonly workspaceId: string } = DEFAULT_TASK_MAPPING): ApprovalTaskControl {
  return {
    schemaVersion: UC05_APPROVAL_SCHEMA_VERSION,
    taskId,
    repositoryId: mapping.repositoryId,
    workspaceId: mapping.workspaceId,
    version: 1,
    epoch: 1,
    mode: 'runnable',
    pendingDecisionId: null,
    continuationRef: null,
    reasonCode: 'initial-runnable',
    outstandingClaimRefs: [],
  };
}

/** Safely parses persisted task history into structured records. */
export function parseStoredHistory(raw: unknown, taskId: string): StoreResponse<StoredHistory> {
  if (!raw || typeof raw !== 'object') return makeFailure<StoredHistory>(taskId, 1, 'unavailable', 'read-error');
  const checkArr = (v: unknown) => {
    if (v === undefined) return [];
    if (!Array.isArray(v)) throw new Error('malformed');
    return v;
  };
  return makeResponse({ taskId, version: 1 }, 'ok', 'history-loaded', {
    resolutions: checkArr((raw as Record<string, unknown>).resolutions),
    directions: checkArr((raw as Record<string, unknown>).directions),
    assessments: checkArr((raw as Record<string, unknown>).assessments),
    claims: checkArr((raw as Record<string, unknown>).claims),
  });
}

/** Atomically writes JSON to disk with fsync durability for POSIX reliability. */
export function writeJsonAtomic(path: string, data: unknown): void {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });
  const tmp = `${path}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  try {
    const fd = openSync(tmp, 'w');
    try {
      const buf = Buffer.from(JSON.stringify(data, null, 2), 'utf8');
      let offset = 0;
      while (offset < buf.length) {
        const written = writeSync(fd, buf, offset, buf.length - offset, null);
        if (written <= 0) {
          throw new Error(`Failed to write complete buffer to ${tmp}`);
        }
        offset += written;
      }
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path);
    try {
      const dirFd = openSync(dir, 'r');
      try {
        fsyncSync(dirFd);
      } finally {
        closeSync(dirFd);
      }
    } catch {
      // Ignore directory fsync errors on platforms where unsupported
    }
  } catch (err: unknown) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

/** Evaluates preconditions before applying a human resolution. */
export function checkResolvePreconditions(currentControl: ApprovalTaskControl, request: ApprovalRequestRecord, payload: StorePayload): string | null {
  if (currentControl.mode !== 'waiting') return 'task-not-waiting';
  if (currentControl.pendingDecisionId !== request.decisionId) return 'decision-not-pending';
  if (payload.expectedControlVersion !== undefined && currentControl.version !== payload.expectedControlVersion) return 'version-conflict';
  if (payload.expectedRequestVersion !== undefined && payload.expectedRequestVersion !== request.requestVersion) return 'request-version-conflict';
  if (!payload.trustedOperator) return 'missing-trusted-operator';
  return null;
}

/** Evaluates preconditions before recording developer direction. */
export function checkDirectionPreconditions(currentControl: ApprovalTaskControl, payload: StorePayload): string | null {
  if (currentControl.mode === 'ended') return 'task-terminal';
  if (payload.expectedControlVersion !== undefined && currentControl.version !== payload.expectedControlVersion) return 'version-conflict';
  if (!payload.trustedOperator) return 'missing-trusted-operator';
  return null;
}

/** Evaluates preconditions before replacing a stale pending approval request. */
export function checkReplacePreconditions(currentControl: ApprovalTaskControl, replacement: ApprovalRequestRecord, storageDir: string, payload: StorePayload): string | null {
  if (currentControl.mode !== 'waiting' || currentControl.pendingDecisionId === null) return 'no-pending-decision';
  if (replacement.decisionId === currentControl.pendingDecisionId || existsSync(join(decisionDir(storageDir, replacement.decisionId), 'request.json'))) {
    return 'decision-id-in-use';
  }
  if (payload.expectedControlVersion !== undefined && currentControl.version !== payload.expectedControlVersion) return 'version-conflict';
  return null;
}

/** Validates existing terminal resolution replays before enforcing live-pending preconditions. */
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
  if (!payload.trustedOperator) {
    return { kind: 'done', response: makeFailure<HumanResolution>(request.taskId, currentControl.version, 'denied', 'missing-trusted-operator', decisionId, request.requestVersion) };
  }
  const stored = validateHumanResolution(priorResolution, {
    expectedDecisionId: request.decisionId,
    expectedRequestVersion: request.requestVersion,
    trustedOperator: payload.trustedOperator,
  });
  if (!stored.ok) {
    return { kind: 'done', response: makeFailure<HumanResolution>(request.taskId, currentControl.version, 'unavailable', 'invalid-stored-resolution', decisionId, request.requestVersion) };
  }
  if (priorResolution.responseKey !== resolution.responseKey || priorResolution.decision !== resolution.decision) {
    const reason = currentControl.mode === 'waiting' ? 'decision-not-pending' : 'task-not-waiting';
    return { kind: 'done', response: makeFailure<HumanResolution>(request.taskId, currentControl.version, 'conflict', reason, decisionId) };
  }
  if (currentControl.mode !== 'waiting' || currentControl.pendingDecisionId !== decisionId) {
    const replay = validateHumanResolution(payload.trustedResponse, {
      expectedDecisionId: request.decisionId,
      expectedRequestVersion: request.requestVersion,
      trustedOperator: payload.trustedOperator,
      existingTerminalResolution: priorResolution,
    });
    if (!replay.ok) return { kind: 'done', response: makeFailure<HumanResolution>(request.taskId, currentControl.version, 'conflict', 'decision-not-pending', decisionId) };
    return { kind: 'done', response: resolutionResponse(currentControl, priorResolution, priorResolution.eventId, true) };
  }
  return { kind: 'use', resolution: priorResolution };
}

/** Loads an existing task control record or initializes one from durable task mapping. */
export function loadDirectionTaskControl(
  storageDir: string,
  durableStore: DurableStore | undefined,
  taskId: string,
): { readonly ok: true; readonly control: ApprovalTaskControl } | { readonly ok: false; readonly failure: StoreResponse<DeveloperDirection> } {
  const readRes = readStoredTaskControl(storageDir, taskId);
  if (readRes.safe.outcome === 'ok' && readRes.value) return { ok: true, control: readRes.value };
  if (readRes.safe.safeReasonCode === 'control-not-found') {
    const mapping = initialControlMapping(durableStore, taskId, undefined);
    if (mapping === null) return { ok: false, failure: makeFailure<DeveloperDirection>(taskId, 1, 'denied', 'invalid-stored-task') };
    return { ok: true, control: makeInitialControl(taskId, mapping) };
  }
  return { ok: false, failure: makeFailure<DeveloperDirection>(taskId, 1, readRes.safe.outcome, readRes.safe.safeReasonCode) };
}
