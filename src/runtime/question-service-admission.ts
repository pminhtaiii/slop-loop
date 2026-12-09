/** Pure command admission after durable idempotency lookup; the host owns profiles and repository bindings. */
import { randomUUID } from 'node:crypto';
import type { QuestionBudgetProfileV1, RepositoryBindingV1 } from '../contracts/questions/contracts.ts';
import { QUESTION_DEFAULT_PROFILE_ID, selectQuestionProductProfile } from '../questions/config.ts';
import { captureQuestionSession, prepareQuestionSessionTask, runPreparedQuestionSessionTask, type QuestionSessionCheckpoint } from '../questions/session-recovery.ts';
import type { QuestionSession } from '../questions/session-types.ts';
import type { QuestionRepositoryOperationControl } from '../foundation/repository-types.ts';
import { safeSessionText, copySessionConstraints } from '../questions/session-projection.ts';
import { QUESTION_MODEL_QUESTION_MAX_BYTES } from '../questions/model-compiler.ts';
import { cloneServiceValue as clone, serviceRecord, serviceId, versionValid, type QuestionOperationRecord, type StoredQuestionSession } from './question-service-state.ts';
import type { QuestionCommand, QuestionRuntimeHost, QuestionServiceResult } from './question-service-types.ts';

export interface QuestionCommandAdmission {
  readonly input: Readonly<Record<string, unknown>>;
  readonly taskId: string | null;
  readonly selected?: Readonly<{ profileId: string; profile: QuestionBudgetProfileV1; configDigest: string; binding: RepositoryBindingV1 }>;
}
/** Checks saved continuation authority before receipt/version persistence; replay lookup remains the caller's first step. */
export function questionContinuationConflict(admission: QuestionCommandAdmission, record: StoredQuestionSession): string | undefined {
  const task = record.core.task;
  if (!task || admission.taskId !== task.id) return 'TASK_MISMATCH';
  if (admission.input['expectedTurnId'] !== task.turnId) return 'TURN_MISMATCH';
  if (task.result?.kind === 'awaiting-clarification' && admission.input['clarificationId'] !== task.result.clarification.clarificationId) return 'CLARIFICATION_REQUIRED';
  return undefined;
}
export function admitQuestionCommand(
  command: QuestionCommand,
  record: StoredQuestionSession,
  host: QuestionRuntimeHost,
  profiles: Readonly<Record<string, QuestionBudgetProfileV1>>,
): QuestionCommandAdmission | undefined {
  const input = command.input;
  if (!serviceRecord(input) || !versionValid(input['expectedSessionVersion'])) return undefined;
  const fields: Readonly<Record<string, readonly string[]>> = {
    'start-task': ['expectedSessionVersion', 'repositoryId', 'profileId', 'question', 'constraints'],
    'switch-repository': ['expectedSessionVersion', 'repositoryId', 'profileId', 'question', 'constraints'],
    'continue-task': ['expectedSessionVersion', 'expectedTurnId', 'clarificationId', 'question'],
    rebind: ['expectedSessionVersion', 'expectedTurnId', 'clarificationId', 'question'],
    compact: ['expectedSessionVersion'],
    close: ['expectedSessionVersion'],
    cancel: ['expectedSessionVersion'],
  };
  const allowed = fields[command.kind];
  if (!allowed || Object.keys(input).some(k => !allowed.includes(k))) return undefined;
  const textKinds = ['start-task', 'switch-repository', 'continue-task', 'rebind'];
  if (textKinds.includes(command.kind) && !safeSessionText(input['question'], QUESTION_MODEL_QUESTION_MAX_BYTES)) return undefined;
  if (command.kind === 'start-task' || command.kind === 'switch-repository') {
    const selected = selectQuestionProductProfile(input['profileId'], profiles),
      binding = host.binding(input['repositoryId']);
    if (!selected.ok || !binding || !copySessionConstraints(input['constraints'] ?? [], selected.value.profile.runtime.maxConversationBytes)) return undefined;
    return {
      input: structuredClone(input),
      taskId: 't_' + randomUUID(),
      selected: { profileId: selected.value.profileId, profile: selected.value.profile, configDigest: host.configurationDigest(selected.value.profile), binding },
    };
  }
  if (command.taskId !== undefined && (!serviceId(command.taskId) || record.core.task?.id !== command.taskId)) return undefined;
  if (['continue-task', 'rebind'].includes(command.kind) && !(input['expectedTurnId'] === null || typeof input['expectedTurnId'] === 'string')) return undefined;
  if (input['clarificationId'] !== undefined && typeof input['clarificationId'] !== 'string') return undefined;
  return { input: structuredClone(input), taskId: command.taskId ?? record.core.task?.id ?? null };
}

const CONTROL_HEADROOM = 4096;

/** Estimates worst-case durable write headroom required before dispatching an accepted operation. */
export function estimateOperationStorageBytes(kind: QuestionCommand['kind'], admission: QuestionCommandAdmission, record: StoredQuestionSession): number {
  if (kind === 'close') return CONTROL_HEADROOM;
  if (kind === 'cancel') return 2 * CONTROL_HEADROOM;
  const profile = admission.selected?.profile ?? record.core.task?.profile;
  if (!profile) return 2 * CONTROL_HEADROOM;
  if (kind === 'compact') return profile.runtime.maxConversationBytes + 8192 + 2 * CONTROL_HEADROOM;
  const ledger = record.core.task?.budget;
  const freshTask = kind === 'start-task' || kind === 'switch-repository' || !ledger;
  const remainingToolCalls = freshTask ? profile.runtime.maxToolCalls : Math.max(0, profile.runtime.maxToolCalls - ledger.consumed.toolCalls);
  const remainingModelCalls = freshTask ? profile.runtime.maxModelCalls : Math.max(0, profile.runtime.maxModelCalls - ledger.consumed.modelCalls);
  return (
    3 * profile.runtime.maxFinalBytes +
    2 * profile.runtime.maxConversationBytes +
    (remainingToolCalls + remainingModelCalls) * 1200 +
    (kind === 'switch-repository' ? 16384 : 4096) +
    2 * CONTROL_HEADROOM
  );
}

export function validateQuestionServiceOptions(
  options: Readonly<{ store: unknown; host: unknown; maxOperationsPerSession: number; maxTasksPerSession: number; maxOperationMs: number }>,
  profiles: Readonly<Record<string, QuestionBudgetProfileV1>>,
): void {
  if (
    !options.store ||
    !options.host ||
    ![options.maxOperationsPerSession, options.maxTasksPerSession, options.maxOperationMs].every(n => Number.isSafeInteger(n) && n > 0) ||
    options.maxOperationsPerSession > 10000 ||
    options.maxTasksPerSession > 10000 ||
    !selectQuestionProductProfile(QUESTION_DEFAULT_PROFILE_ID, profiles).ok
  )
    throw new TypeError('Invalid question service configuration');
}

export function buildAcceptedOperationRecord(
  draft: StoredQuestionSession,
  params: Readonly<{
    operationId: string;
    kind: QuestionCommand['kind'];
    key: string;
    requestDigest: string;
    admission: QuestionCommandAdmission;
    ownerId: string;
    leaseExpiresAt: number;
  }>,
): { op: QuestionOperationRecord; receipt: Readonly<Record<string, unknown>> } {
  draft.version++;
  const receipt = { operationId: params.operationId, sessionId: draft.sessionId, taskId: params.admission.taskId, sessionVersion: draft.version, status: 'accepted' };
  const op: QuestionOperationRecord = {
    operationId: params.operationId,
    kind: params.kind,
    key: params.key,
    requestDigest: params.requestDigest,
    taskId: params.admission.taskId,
    sessionVersion: draft.version,
    receipt,
    ownerId: params.ownerId,
    ownerPid: process.pid,
    leaseExpiresAt: params.leaseExpiresAt,
    examinedBinding: params.kind === 'start-task' && params.admission.selected ? clone(params.admission.selected.binding) : null,
    turnId: null,
    runId: null,
    reservationIds: [],
    status: 'accepted',
    result: null,
    reasonCode: null,
  };
  if (params.admission.selected && params.admission.taskId) {
    draft.tasks.push({
      taskId: params.admission.taskId,
      profileId: params.admission.selected.profileId,
      configDigest: params.admission.selected.configDigest,
      checkpoint: params.kind === 'start-task' ? clone(draft.core.task) : null,
    });
  }
  draft.operations.push(op);
  return { op, receipt };
}

export function prepareStartTaskCore(
  command: QuestionCommand,
  admission: QuestionCommandAdmission,
  session: QuestionSession,
  control: QuestionRepositoryOperationControl,
): QuestionSessionCheckpoint | Extract<QuestionServiceResult, { ok: false }> | undefined {
  if (command.kind !== 'start-task') return undefined;
  const selected = admission.selected;
  if (!selected) return { ok: false, status: 'blocked', reasonCode: 'STATE_UNAVAILABLE' };
  const prepared = prepareQuestionSessionTask(
    session,
    {
      taskId: admission.taskId,
      question: admission.input['question'],
      constraints: admission.input['constraints'] ?? [],
      binding: selected.binding,
      profile: selected.profile,
      configDigest: selected.configDigest,
    },
    control,
  );
  if (prepared.status !== 'prepared') return { ok: false, status: 'conflict', reasonCode: prepared.reasonCode };
  return captureQuestionSession(session) ?? { ok: false, status: 'blocked', reasonCode: 'STATE_UNAVAILABLE' };
}

export async function executeServiceOperation(
  session: QuestionSession,
  kind: QuestionCommand['kind'],
  admission: QuestionCommandAdmission,
  bounded: QuestionRepositoryOperationControl,
  currentRepoId: string | undefined,
  resolveBinding: (id: string) => RepositoryBindingV1 | undefined,
  onCancelAccepted: () => void,
): Promise<unknown> {
  const i = admission.input,
    taskId = admission.taskId;
  if (kind === 'start-task') {
    if (!taskId) throw new TypeError('Missing admitted task');
    return runPreparedQuestionSessionTask(session, taskId, bounded);
  }
  if (kind === 'switch-repository') {
    if (!admission.selected) throw new TypeError('Missing admitted repository');
    return session.switchRepository(
      { taskId, question: i['question'], constraints: i['constraints'] ?? [], binding: admission.selected.binding, profile: admission.selected.profile, configDigest: admission.selected.configDigest },
      bounded,
    );
  }
  if (kind === 'continue-task' || kind === 'rebind') {
    const binding = currentRepoId ? resolveBinding(currentRepoId) : undefined;
    return session.continueTask(
      {
        taskId,
        turnId: i['expectedTurnId'],
        question: i['question'],
        ...(i['clarificationId'] === undefined ? {} : { clarificationId: i['clarificationId'] }),
        ...(kind === 'rebind' ? { rebind: { binding } } : {}),
      },
      bounded,
    );
  }
  if (kind === 'compact') return session.compactSession();
  if (kind === 'cancel') {
    const result = session.cancelTask({ taskId });
    if (!serviceRecord(result) || result['status'] !== 'refused') onCancelAccepted();
    return result;
  }
  session.closeSession();
  return { status: 'closed' };
}
