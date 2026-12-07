/** Pure command admission after durable idempotency lookup; the host owns profiles and repository bindings. */
import { randomUUID } from 'node:crypto';
import type { QuestionBudgetProfileV1, RepositoryBindingV1 } from '../contracts/questions/contracts.ts';
import { selectQuestionProductProfile } from '../questions/config.ts';
import { safeSessionText, copySessionConstraints } from '../questions/session-projection.ts';
import { QUESTION_MODEL_QUESTION_MAX_BYTES } from '../questions/model-compiler.ts';
import { serviceRecord, serviceId, versionValid, type StoredQuestionSession } from './question-service-state.ts';
import type { QuestionCommand, QuestionRuntimeHost } from './question-service-types.ts';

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
