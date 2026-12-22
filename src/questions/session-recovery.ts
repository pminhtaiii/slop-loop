/** Host-owned session checkpoint validation; source references remain data requiring guarded readmission. */
import type { QuestionBudgetProfileV1, QuestionResultV1, RepositoryBindingV1 } from '../contracts/questions/contracts.ts';
import { validateQuestionBudgetProfile, validateQuestionResult, validateRepositoryBinding } from '../contracts/questions/validation.ts';
import { validateId, validateDigest, isRecord } from '../contracts/questions/validation/shared.ts';
import type { QuestionBudgetLedger } from './budget.ts';
import { captureQuestionBudget, type QuestionBudgetCheckpoint } from './budget-recovery.ts';
import type { QuestionSourceReference } from './graph-types.ts';
import { copyQuestionSourceReferences } from './graph-continuation.ts';
import type { QuestionSession, QuestionSessionProjection, QuestionSessionTurn } from './session-types.ts';
import type { QuestionRepositoryOperationControl } from '../foundation/repository-types.ts';
import { copyConversation, copySessionConstraints, projectQuestionSession, safeSessionText } from './session-projection.ts';
import { QUESTION_MODEL_QUESTION_MAX_BYTES } from './model-compiler.ts';

export interface RecoverableQuestionTask {
  readonly id: string;
  readonly configDigest: string;
  readonly profile: QuestionBudgetProfileV1;
  readonly budget: QuestionBudgetLedger;
  readonly binding: RepositoryBindingV1;
  projection: QuestionSessionProjection;
  turnId: string | null;
  result: QuestionResultV1 | null;
  contextBlocked: boolean;
  sourceReferences: readonly QuestionSourceReference[];
  ownerBlocked: boolean;
}
export interface QuestionSessionCheckpoint {
  readonly schemaVersion: 'question-session-checkpoint/2';
  readonly sessionId: string;
  readonly sequence: number;
  readonly closed: boolean;
  readonly usedTasks: readonly string[];
  readonly task: (Omit<RecoverableQuestionTask, 'budget'> & { readonly budget: QuestionBudgetCheckpoint }) | null;
}
export interface QuestionSessionDurability {
  readonly restore?: unknown;
  readonly persist: (record: QuestionSessionCheckpoint) => Promise<void>;
}
interface SessionOwner {
  capture(): QuestionSessionCheckpoint;
  flush(): Promise<void>;
  ledger(): QuestionBudgetLedger | undefined;
  prepare?(input: unknown, control: QuestionRepositoryOperationControl): { readonly status: 'prepared' } | Extract<QuestionSessionTurn, { status: 'refused' }>;
  runPrepared?(taskId: string, control: QuestionRepositoryOperationControl): Promise<QuestionSessionTurn>;
}
const owners = new WeakMap<QuestionSession, SessionOwner>();
export function registerQuestionSessionRecovery(session: QuestionSession, owner: SessionOwner): void {
  owners.set(session, owner);
}
export function captureQuestionSession(session: QuestionSession): QuestionSessionCheckpoint | undefined {
  return owners.get(session)?.capture();
}
export function questionSessionLedger(session: QuestionSession): QuestionBudgetLedger | undefined {
  return owners.get(session)?.ledger();
}
/** Host admission stages a validated task/ledger for durable acceptance without entering investigation. */
export function prepareQuestionSessionTask(
  session: QuestionSession,
  input: unknown,
  control: QuestionRepositoryOperationControl,
): { readonly status: 'prepared' } | Extract<QuestionSessionTurn, { status: 'refused' }> {
  return owners.get(session)?.prepare?.(input, control) ?? { status: 'refused', reasonCode: 'invalid-request' };
}
export async function runPreparedQuestionSessionTask(session: QuestionSession, taskId: string, control: QuestionRepositoryOperationControl): Promise<QuestionSessionTurn> {
  return owners.get(session)?.runPrepared?.(taskId, control) ?? { status: 'refused', reasonCode: 'task-mismatch' };
}
export async function flushQuestionSession(session: QuestionSession): Promise<void> {
  const owner = owners.get(session);
  if (!owner) throw new TypeError('Question session owner unavailable');
  await owner.flush();
}
export function captureQuestionSessionState(
  sessionId: string,
  sequence: number,
  closed: boolean,
  usedTasks: ReadonlySet<string>,
  task: RecoverableQuestionTask | undefined,
): QuestionSessionCheckpoint {
  const budget = task ? captureQuestionBudget(task.budget) : undefined;
  if (task && !budget) throw new TypeError('Question ledger checkpoint unavailable');
  return structuredClone({ schemaVersion: 'question-session-checkpoint/2', sessionId, sequence, closed, usedTasks: [...usedTasks], task: task && budget ? { ...task, budget } : null });
}

/** Restores only validated task data and a fresh owner-created ledger. No operation or provider is replayed. */
export function restoreQuestionSessionState(
  input: unknown,
  sessionId: string,
  makeLedger: (profile: QuestionBudgetProfileV1, record: unknown) => QuestionBudgetLedger | undefined,
): { readonly sequence: number; readonly closed: boolean; readonly usedTasks: readonly string[]; readonly task?: RecoverableQuestionTask } | undefined {
  if (
    !isRecord(input) ||
    Object.keys(input).some(k => !['schemaVersion', 'sessionId', 'sequence', 'closed', 'usedTasks', 'task'].includes(k)) ||
    (input['schemaVersion'] !== 'question-session-checkpoint/2' && input['schemaVersion'] !== 'question-session-checkpoint/1') ||
    input['sessionId'] !== sessionId ||
    !Number.isSafeInteger(input['sequence']) ||
    (input['sequence'] as number) < 0 ||
    typeof input['closed'] !== 'boolean' ||
    !Array.isArray(input['usedTasks']) ||
    input['usedTasks'].length > 100000 ||
    input['usedTasks'].some(id => validateId(id, 'taskId')) ||
    new Set(input['usedTasks']).size !== input['usedTasks'].length
  )
    return undefined;
  const state = { sequence: input['sequence'] as number, closed: input['closed'], usedTasks: input['usedTasks'] as string[] };
  const raw = input['task'];
  if (raw === null) return state;
  if (
    !isRecord(raw) ||
    Object.keys(raw).some(k => !['id', 'configDigest', 'profile', 'budget', 'binding', 'projection', 'turnId', 'result', 'contextBlocked', 'sourceReferences', 'ownerBlocked'].includes(k)) ||
    validateId(raw['id'], 'taskId') ||
    !state.usedTasks.includes(raw['id'] as string) ||
    validateDigest(raw['configDigest'], 'configDigest') ||
    typeof raw['contextBlocked'] !== 'boolean' ||
    typeof raw['ownerBlocked'] !== 'boolean'
  )
    return undefined;
  const profile = validateQuestionBudgetProfile(raw['profile']),
    binding = validateRepositoryBinding(raw['binding']),
    p = raw['projection'];
  if (
    !profile.ok ||
    !binding.ok ||
    !isRecord(p) ||
    Object.keys(p).sort().join(',') !== 'binding,constraints,conversation,intent,pendingClarification,taskId' ||
    p['taskId'] !== raw['id'] ||
    !safeSessionText(p['intent'], QUESTION_MODEL_QUESTION_MAX_BYTES) ||
    !Array.isArray(p['conversation']) ||
    p['conversation'].length > 1000 ||
    !(raw['turnId'] === null || !validateId(raw['turnId'], 'turnId')) ||
    !(p['pendingClarification'] === null || safeSessionText(p['pendingClarification'], profile.value.runtime.maxConversationBytes))
  )
    return undefined;
  const projectedBinding = validateRepositoryBinding(p['binding']),
    constraints = copySessionConstraints(p['constraints'], profile.value.runtime.maxConversationBytes);
  if (!projectedBinding.ok || JSON.stringify(projectedBinding.value) !== JSON.stringify(binding.value) || !constraints) return undefined;
  const conversation = copyConversation(p['conversation'], profile.value.runtime.maxConversationBytes, input['schemaVersion'] === 'question-session-checkpoint/1');
  if (!conversation || Buffer.byteLength(JSON.stringify(p)) > profile.value.runtime.maxConversationBytes) return undefined;
  const projection = projectQuestionSession(
    { taskId: raw['id'] as string, binding: binding.value, intent: p['intent'], constraints, pendingClarification: p['pendingClarification'] as string | null, conversation },
    profile.value.runtime.maxConversationBytes,
  );
  if (!projection || projection.conversation.length !== conversation.length) return undefined;
  const result = raw['result'] === null ? null : validateQuestionResult(raw['result']);
  if (result !== null && (!result.ok || result.value.identity.sessionId !== sessionId || result.value.identity.taskId !== raw['id'] || result.value.identity.configDigest !== raw['configDigest']))
    return undefined;
  const refs = result?.ok
    ? copyQuestionSourceReferences(raw['sourceReferences'], result.value.identity, profile.value)
    : Array.isArray(raw['sourceReferences']) && raw['sourceReferences'].length === 0
      ? []
      : undefined;
  if (!refs) return undefined;
  const budget = makeLedger(profile.value, raw['budget']);
  if (!budget) return undefined;
  return {
    ...state,
    task: {
      id: raw['id'] as string,
      configDigest: raw['configDigest'] as string,
      profile: profile.value,
      budget,
      binding: binding.value,
      projection,
      turnId: raw['turnId'] as string | null,
      result: result?.ok ? result.value : null,
      contextBlocked: raw['contextBlocked'],
      sourceReferences: refs,
      ownerBlocked: raw['ownerBlocked'],
    },
  };
}
