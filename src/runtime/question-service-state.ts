/** Durable lifecycle records and safe read projections; model and HTTP callers cannot mint these records. */
import { computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import type { RepositoryBindingV1 } from '../contracts/questions/contracts.ts';
import { validateRepositoryBinding } from '../contracts/questions/validation.ts';
import { containsProtectedContent } from '../foundation/docker-workspace-policy.ts';
import { isProcessAlive } from '../persistence/lock.ts';
import type { QuestionBudgetLedger } from '../questions/budget.ts';
import { counterLimits, COUNTER_KEYS } from '../questions/budget-ledger-counters.ts';
import { validateQuestionBudgetCheckpointStructure } from '../questions/budget-recovery.ts';
import { restoreQuestionSessionState, type QuestionSessionCheckpoint } from '../questions/session-recovery.ts';
import type { QuestionCommandKind, QuestionRuntimeHost } from './question-service-types.ts';

export type QuestionOperationStatus = 'accepted' | 'running' | 'completed' | 'interrupted' | 'accounting-pending' | 'cancelled' | 'failed';
export interface QuestionOperationRecord {
  readonly operationId: string;
  readonly kind: QuestionCommandKind;
  readonly key: string;
  readonly requestDigest: string;
  readonly taskId: string | null;
  readonly sessionVersion: number;
  readonly receipt: Readonly<Record<string, unknown>>;
  readonly ownerId: string;
  readonly ownerPid: number;
  readonly leaseExpiresAt: number;
  examinedBinding: RepositoryBindingV1 | null;
  turnId: string | null;
  runId: string | null;
  readonly reservationIds: string[];
  status: QuestionOperationStatus;
  result: unknown;
  reasonCode: string | null;
}
export interface QuestionTaskHistory {
  readonly taskId: string;
  readonly profileId: string;
  readonly configDigest: string;
  checkpoint: QuestionSessionCheckpoint['task'];
}
export interface StoredQuestionSession {
  readonly schemaVersion: 'question-service-session/1';
  readonly sessionId: string;
  version: number;
  core: QuestionSessionCheckpoint;
  readonly creation: Readonly<{ key: string; digest: string; receipt: Readonly<Record<string, unknown>> }>;
  readonly operations: QuestionOperationRecord[];
  readonly tasks: QuestionTaskHistory[];
}
export const questionServiceDigest = computeCanonicalSha256;
export const cloneServiceValue = <T>(value: T): T => structuredClone(value);
export const serviceRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const serviceId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(v);
export const keyValid = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(v);
export const versionValid = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;
const OP_KEYS = 'examinedBinding,key,kind,leaseExpiresAt,operationId,ownerId,ownerPid,reasonCode,receipt,requestDigest,reservationIds,result,runId,sessionVersion,status,taskId,turnId';
const OP_KINDS = ['start-task', 'continue-task', 'rebind', 'switch-repository', 'compact', 'close', 'cancel'];
const OP_STATUSES = ['accepted', 'running', 'completed', 'interrupted', 'accounting-pending', 'cancelled', 'failed'];
const TURN_OP_KINDS = ['start-task', 'continue-task', 'rebind', 'switch-repository'];

export function validateStoredQuestionSession(input: unknown, id: string): input is StoredQuestionSession {
  if (
    !serviceRecord(input) ||
    Object.keys(input).sort().join(',') !== 'core,creation,operations,schemaVersion,sessionId,tasks,version' ||
    input['schemaVersion'] !== 'question-service-session/1' ||
    input['sessionId'] !== id ||
    !versionValid(input['version']) ||
    !serviceRecord(input['creation']) ||
    !keyValid(input['creation']['key']) ||
    typeof input['creation']['digest'] !== 'string' ||
    !serviceRecord(input['creation']['receipt']) ||
    !Array.isArray(input['operations']) ||
    input['operations'].length > 10000 ||
    !Array.isArray(input['tasks']) ||
    input['tasks'].length > 10000
  )
    return false;
  const checkLedger = (profile: Parameters<typeof validateQuestionBudgetCheckpointStructure>[1], budget: unknown) =>
    validateQuestionBudgetCheckpointStructure(budget, profile) ? ({} as QuestionBudgetLedger) : undefined;
  const restoredCore = restoreQuestionSessionState(input['core'], id, checkLedger);
  if (!restoredCore) return false;
  const keys = new Set<string>(),
    ids = new Set<string>();
  for (const op of input['operations'] as unknown[]) {
    if (
      !serviceRecord(op) ||
      Object.keys(op).sort().join(',') !== OP_KEYS ||
      !serviceId(op['operationId']) ||
      !keyValid(op['key']) ||
      keys.has(op['key']) ||
      ids.has(op['operationId']) ||
      typeof op['requestDigest'] !== 'string' ||
      !/^sha256:[a-f0-9]{64}$/u.test(op['requestDigest']) ||
      !versionValid(op['sessionVersion']) ||
      op['sessionVersion'] > input['version'] ||
      typeof op['kind'] !== 'string' ||
      !OP_KINDS.includes(op['kind']) ||
      typeof op['status'] !== 'string' ||
      !OP_STATUSES.includes(op['status']) ||
      !serviceRecord(op['receipt']) ||
      typeof op['ownerId'] !== 'string' ||
      !Number.isSafeInteger(op['ownerPid']) ||
      !Number.isSafeInteger(op['leaseExpiresAt']) ||
      Number(op['leaseExpiresAt']) <= 0 ||
      !(op['taskId'] === null || serviceId(op['taskId'])) ||
      !(op['examinedBinding'] === null || validateRepositoryBinding(op['examinedBinding']).ok) ||
      !Array.isArray(op['reservationIds']) ||
      op['reservationIds'].some(rowId => typeof rowId !== 'string' || !/^qb-[1-9][0-9]*$/u.test(rowId)) ||
      new Set(op['reservationIds']).size !== op['reservationIds'].length ||
      !(op['turnId'] === null || typeof op['turnId'] === 'string') ||
      !(op['runId'] === null || typeof op['runId'] === 'string') ||
      !(op['reasonCode'] === null || typeof op['reasonCode'] === 'string')
    )
      return false;
    keys.add(op['key']);
    ids.add(op['operationId']);
  }
  const taskIds = new Set<string>();
  const coreTask = (input['core'] as Record<string, unknown>)['task'];
  const coreTaskDigest = coreTask !== null ? questionServiceDigest(coreTask) : null;
  for (const task of input['tasks'] as unknown[]) {
    if (
      !serviceRecord(task) ||
      Object.keys(task).sort().join(',') !== 'checkpoint,configDigest,profileId,taskId' ||
      !serviceId(task['taskId']) ||
      taskIds.has(task['taskId']) ||
      typeof task['profileId'] !== 'string' ||
      typeof task['configDigest'] !== 'string' ||
      !/^sha256:[a-f0-9]{64}$/u.test(task['configDigest']) ||
      !('checkpoint' in task)
    )
      return false;
    if (task['checkpoint'] !== null) {
      if (
        !serviceRecord(task['checkpoint']) ||
        task['checkpoint']['id'] !== task['taskId'] ||
        task['checkpoint']['configDigest'] !== task['configDigest'] ||
        !restoreQuestionSessionState({ ...(input['core'] as Record<string, unknown>), task: task['checkpoint'] }, id, checkLedger)
      )
        return false;
    }
    if (restoredCore.task && task['taskId'] === restoredCore.task.id && (task['checkpoint'] === null || questionServiceDigest(task['checkpoint']) !== coreTaskDigest)) return false;
    taskIds.add(task['taskId']);
  }
  if (restoredCore.task && !taskIds.has(restoredCore.task.id)) return false;
  return !containsProtectedContent(JSON.stringify(input));
}

export function synchronizeQuestionServiceCore(record: StoredQuestionSession, core: QuestionSessionCheckpoint): void {
  record.core = cloneServiceValue(core);
  const current = core.task;
  if (!current) return;
  const task = record.tasks.find(row => row.taskId === current.id);
  if (task) task.checkpoint = cloneServiceValue(current);
  const op = record.operations.find(row => row.taskId === current.id && row.status === 'running' && (TURN_OP_KINDS.includes(row.kind) || row.kind === 'compact'));
  if (!op) return;
  const prior = new Set(record.operations.filter(row => row !== op && row.taskId === op.taskId).flatMap(row => row.reservationIds));
  for (const row of current.budget.reservations) if (!prior.has(row.id) && !op.reservationIds.includes(row.id)) op.reservationIds.push(row.id);
  if (op.kind === 'compact') {
    op.examinedBinding = cloneServiceValue(current.binding);
    return;
  }
  if (current.turnId !== null && !record.operations.some(row => row !== op && row.taskId === op.taskId && row.turnId === current.turnId)) {
    op.turnId = current.turnId;
    op.runId = 'run:' + core.sequence;
    op.examinedBinding = cloneServiceValue(current.binding);
  }
}

// Positive in-process job tracking plus bounded operation lease prevent PID reuse from keeping dead workers alive.
const activeLocalJobs = new Map<string, string>();
export function markQuestionJobActive(id: string, ownerId: string): void {
  activeLocalJobs.set(id, ownerId);
}
export function clearQuestionJobActive(id: string): void {
  activeLocalJobs.delete(id);
}
export function questionOperationOwnerActive(op: QuestionOperationRecord, now = Date.now()): boolean {
  if (now >= op.leaseExpiresAt) return false;
  if (op.ownerPid === process.pid) return activeLocalJobs.get(op.operationId) === op.ownerId;
  return isProcessAlive(op.ownerPid);
}
const hasPendingAccounting = (budget: NonNullable<QuestionSessionCheckpoint['task']>['budget']): boolean =>
  budget.status === 'blocked' || Object.values(budget.reserved).some(n => n > 0) || budget.reservations.some(row => ['reserved', 'running', 'held'].includes(row.status));
const matchesTaskResult = (task: QuestionSessionCheckpoint['task'], op: QuestionOperationRecord): boolean =>
  Boolean(task?.result && op.runId !== null && op.turnId !== null && op.runId === task.result.identity.runId && op.turnId === task.turnId);

export function recoverInterruptedOperation(record: StoredQuestionSession, op: QuestionOperationRecord, reason = 'runtime-interrupted', forceAccountingPending = false): QuestionOperationRecord {
  const task = record.tasks.find(row => row.taskId === op.taskId)?.checkpoint;
  const pending = Boolean(task?.budget && hasPendingAccounting(task.budget));
  if (forceAccountingPending || pending || task?.ownerBlocked) return { ...op, status: 'accounting-pending', reasonCode: reason, result: null };
  if (matchesTaskResult(task ?? null, op) && task?.result) return { ...op, status: 'completed', reasonCode: null, result: cloneServiceValue(task.result) };
  return { ...op, status: 'interrupted', reasonCode: reason, result: null };
}

export function effectiveQuestionOperation(record: StoredQuestionSession, op: QuestionOperationRecord): QuestionOperationRecord {
  if ((op.status === 'accepted' || op.status === 'running') && !questionOperationOwnerActive(op)) return recoverInterruptedOperation(record, op);
  if (op.status === 'accounting-pending') {
    const task = record.tasks.find(row => row.taskId === op.taskId)?.checkpoint ?? null;
    if (task && !task.ownerBlocked && !hasPendingAccounting(task.budget) && matchesTaskResult(task, op) && task.result) {
      return { ...op, status: 'completed', reasonCode: null, result: cloneServiceValue(task.result) };
    }
  }
  return op;
}

export function applyQuestionOperationOutcome(op: QuestionOperationRecord, result: unknown): void {
  if (serviceRecord(result) && result['status'] === 'refused') {
    op.status = result['reasonCode'] === 'accounting-pending' ? 'accounting-pending' : 'failed';
    op.reasonCode = String(result['reasonCode']);
    op.result = null;
  } else {
    op.status = serviceRecord(result) && result['status'] === 'cancelled' ? 'cancelled' : 'completed';
    op.result = serviceRecord(result) && 'result' in result ? result['result'] : result;
  }
}

export function questionBudgetView(core: QuestionSessionCheckpoint): unknown {
  const task = core.task;
  if (!task) return null;
  const ledger = task.budget,
    limits = counterLimits(task.profile);
  const remaining = Object.fromEntries(COUNTER_KEYS.map(key => [key, Math.max(0, limits[key] - ledger.consumed[key] - ledger.reserved[key])]));
  return {
    status: ledger.status,
    consumed: ledger.consumed,
    reserved: ledger.reserved,
    remaining,
    accountingStatus: hasPendingAccounting(ledger) ? 'pending' : 'settled',
  };
}
export function buildInitialStoredQuestionSession(id: string, key: string, digest: string, core: QuestionSessionCheckpoint): StoredQuestionSession {
  return {
    schemaVersion: 'question-service-session/1',
    sessionId: id,
    version: 1,
    core,
    creation: { key, digest, receipt: { sessionId: id, sessionVersion: 1, status: 'created' } },
    operations: [],
    tasks: [],
  };
}

export function questionOperationView(record: StoredQuestionSession, op: QuestionOperationRecord, host: QuestionRuntimeHost): unknown {
  const task = record.tasks.find(row => row.taskId === op.taskId),
    core = { ...record.core, task: task?.checkpoint ?? null },
    resultIdentity = serviceRecord(op.result) && serviceRecord(op.result['identity']) ? op.result['identity'] : null;
  return {
    operationId: op.operationId,
    sessionId: record.sessionId,
    taskId: op.taskId,
    status: op.status,
    sessionVersion: record.version,
    acceptedSessionVersion: op.sessionVersion,
    result: op.result,
    reasonCode: op.reasonCode,
    budget: questionBudgetView(core),
    examinedBinding: resultIdentity?.['binding'] ?? op.examinedBinding ?? null,
    turnId: op.turnId,
    configDigest: task?.configDigest ?? null,
    evidenceTier: host.tier === 'host' ? 'host-unverified' : 'controlled',
  };
}

export function projectInterruptedJobs(record: StoredQuestionSession): string[] {
  const recovered: string[] = [];
  const operations = record.operations.map(op => {
    const next = effectiveQuestionOperation(record, op);
    if (next !== op) recovered.push(op.operationId);
    return next;
  });
  record.operations.splice(0, operations.length, ...operations);
  return recovered;
}
