/** Derive answer or operator-end presence only from a validated current owner record matching the execution snapshot. */
import { computeCanonicalSha256, validateTaskState, type StatePortV02, type TaskState } from '../../src/contracts/foundation/uc03.ts';
import type { UC03WorkflowResult } from '../../src/uc03/graph-types.ts';

async function validatedMatchingOwner(state: TaskState, owner: Pick<StatePortV02, 'loadTask'> | undefined): Promise<TaskState | undefined> {
  if (!owner) return undefined;
  let current: unknown;
  try {
    current = await owner.loadTask(state.taskId);
  } catch {
    return undefined;
  }
  const checked = validateTaskState(current);
  return checked.ok && computeCanonicalSha256(checked.value) === computeCanonicalSha256(state) ? checked.value : undefined;
}

export async function clarificationWasAnswered(state: TaskState, owner: Pick<StatePortV02, 'loadTask'> | undefined): Promise<boolean> {
  if (!state.clarification?.answer) return false;
  const checked = await validatedMatchingOwner(state, owner);
  return checked?.clarification?.answer !== undefined;
}

/** Derive operator-ended clarification only from a validated unanswered NeedsInfo owner record and human-directed termination. */
export async function clarificationWasEnded(state: TaskState, result: Pick<UC03WorkflowResult, 'outcome' | 'reasons'>, owner: Pick<StatePortV02, 'loadTask'> | undefined): Promise<boolean> {
  if (result.outcome !== 'INCOMPLETE' || !result.reasons.includes('human-directed-termination')) return false;
  if (state.node !== 'NeedsInfo' || !state.clarification || state.clarification.answer !== undefined) return false;
  const checked = await validatedMatchingOwner(state, owner);
  return checked?.node === 'NeedsInfo' && checked.clarification !== undefined && checked.clarification.answer === undefined;
}
