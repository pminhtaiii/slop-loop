/** Durable lifecycle records and safe read projections; model and HTTP callers cannot mint these records. */
import { computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import { containsProtectedContent } from '../foundation/docker-workspace-policy.ts';
import { counterLimits, COUNTER_KEYS } from '../questions/budget-ledger-counters.ts';
import type { QuestionSessionCheckpoint } from '../questions/session-recovery.ts';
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
  readonly input: Readonly<Record<string, unknown>>;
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
export const serviceRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const serviceId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(v);
export const keyValid = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(v);
export const versionValid = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;

export function validateStoredQuestionSession(input: unknown, id: string): input is StoredQuestionSession {
  if (
    !serviceRecord(input) ||
    input['schemaVersion'] !== 'question-service-session/1' ||
    input['sessionId'] !== id ||
    !versionValid(input['version']) ||
    !serviceRecord(input['core']) ||
    input['core']['sessionId'] !== id ||
    input['core']['schemaVersion'] !== 'question-session-checkpoint/1' ||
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
  const keys = new Set<string>(),
    ids = new Set<string>();
  for (const op of input['operations'] as unknown[]) {
    if (
      !serviceRecord(op) ||
      !serviceId(op['operationId']) ||
      !keyValid(op['key']) ||
      keys.has(op['key']) ||
      ids.has(op['operationId']) ||
      typeof op['requestDigest'] !== 'string' ||
      !/^sha256:[a-f0-9]{64}$/u.test(op['requestDigest']) ||
      !versionValid(op['sessionVersion']) ||
      op['sessionVersion'] > input['version'] ||
      !['start-task', 'continue-task', 'rebind', 'switch-repository', 'compact', 'close', 'cancel'].includes(String(op['kind'])) ||
      !['accepted', 'running', 'completed', 'interrupted', 'accounting-pending', 'cancelled', 'failed'].includes(String(op['status'])) ||
      !serviceRecord(op['receipt']) ||
      !serviceRecord(op['input']) ||
      typeof op['ownerId'] !== 'string' ||
      !Number.isSafeInteger(op['ownerPid']) ||
      !(op['taskId'] === null || serviceId(op['taskId'])) ||
      !Array.isArray(op['reservationIds']) ||
      op['reservationIds'].some(id => typeof id !== 'string' || !/^qb-[1-9][0-9]*$/u.test(id)) ||
      new Set(op['reservationIds']).size !== op['reservationIds'].length ||
      !(op['turnId'] === null || typeof op['turnId'] === 'string') ||
      !(op['runId'] === null || typeof op['runId'] === 'string')
    )
      return false;
    keys.add(op['key']);
    ids.add(op['operationId']);
  }
  const taskIds = new Set<string>();
  for (const task of input['tasks'] as unknown[]) {
    if (
      !serviceRecord(task) ||
      !serviceId(task['taskId']) ||
      taskIds.has(task['taskId']) ||
      typeof task['profileId'] !== 'string' ||
      typeof task['configDigest'] !== 'string' ||
      !('checkpoint' in task)
    )
      return false;
    taskIds.add(task['taskId']);
  }
  return !containsProtectedContent(JSON.stringify(input));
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
    accountingStatus: ledger.status === 'blocked' || Object.values(ledger.reserved).some(n => n > 0) ? 'pending' : 'settled',
  };
}
export function questionOperationView(record: StoredQuestionSession, op: QuestionOperationRecord, host: QuestionRuntimeHost): unknown {
  const task = record.tasks.find(row => row.taskId === op.taskId),
    core = task?.checkpoint ? { ...record.core, task: task.checkpoint } : record.core,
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
    examinedBinding: resultIdentity?.['binding'] ?? task?.checkpoint?.binding ?? null,
    turnId: op.turnId,
    configDigest: task?.configDigest ?? null,
    evidenceTier: host.tier === 'host' ? 'host-unverified' : 'controlled',
  };
}
