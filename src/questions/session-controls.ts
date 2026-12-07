/** Local control and inspection methods share the session owner's live guards and retained task ledger. */
import { isRecord } from '../contracts/questions/validation/shared.ts';
import type { RecoverableQuestionTask } from './session-recovery.ts';
import type { QuestionSession, QuestionSessionTurn } from './session-types.ts';
import { projectQuestionSession } from './session-projection.ts';

type Refused = Extract<QuestionSessionTurn, { status: 'refused' }>;
interface SessionControlOwner {
  readonly sessionId: string;
  current(): RecoverableQuestionTask | undefined;
  isClosed(): boolean;
  isBusy(): boolean;
  gate(): Refused | undefined;
  busy(value: boolean): void;
  compacting(value: boolean): void;
  abort(): void;
  readonly persist?: () => Promise<void>;
}
const refused = (reasonCode: Refused['reasonCode']): Refused => ({ status: 'refused', reasonCode });
export function createQuestionSessionControls(owner: SessionControlOwner): Pick<QuestionSession, 'compactSession' | 'cancelTask' | 'snapshot'> {
  return {
    async compactSession() {
      const denial = owner.gate();
      if (denial) return denial;
      owner.compacting(true);
      owner.busy(true);
      try {
        const task = owner.current();
        if (!task) return refused('invalid-request');
        if (task.contextBlocked) return refused('context-limit');
        const projection = projectQuestionSession(task.projection, task.profile.runtime.maxConversationBytes);
        if (!projection) return refused('context-limit');
        const bytes = Buffer.byteLength(JSON.stringify(projection)),
          admission = task.budget.reserveSummary(bytes);
        if (!admission.ok) return refused('budget-closed');
        const result = await admission.value.execute(
          async () => projection,
          () => ({ kind: 'work', work: { conversationBytes: bytes } }),
        );
        if (owner.isClosed()) return refused('closed');
        if (!result.ok) return refused('budget-closed');
        task.projection = projection;
        if (owner.persist) await owner.persist();
        return { status: 'compacted', projection };
      } finally {
        owner.compacting(false);
        owner.busy(false);
      }
    },
    cancelTask(input) {
      if (owner.isClosed()) return refused('closed');
      const task = owner.current();
      if (!task || !isRecord(input) || Object.keys(input).some(k => k !== 'taskId')) return refused('task-mismatch');
      const taskId = input['taskId'];
      if (owner.isClosed()) return refused('closed');
      if (owner.current() !== task || taskId !== task.id) return refused('task-mismatch');
      owner.abort();
      task.budget.cancel();
      return { status: 'cancelled' };
    },
    snapshot() {
      const closed = owner.isClosed(),
        task = owner.current();
      return Object.freeze({
        sessionId: owner.sessionId,
        closed,
        busy: owner.isBusy(),
        taskId: task?.id ?? null,
        turnId: task?.turnId ?? null,
        projection: task?.projection ?? null,
        budget: task?.budget.snapshot() ?? null,
      });
    },
  };
}
