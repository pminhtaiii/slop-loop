/** Persisted read projections. Reads never schedule an investigation or mutate the store. */
import type { QuestionStore } from '../persistence/adapters/question-store.ts';
import type { StoredQuestionSession } from './question-service-state.ts';
import { questionBudgetView, questionOperationView } from './question-service-state.ts';
import type { QuestionService, QuestionServiceResult, QuestionRuntimeHost } from './question-service-types.ts';
export function createQuestionServiceReads(
  store: QuestionStore,
  host: QuestionRuntimeHost,
  observe: (id: string) => Promise<{ record: StoredQuestionSession; version: number } | null>,
  pending?: ReadonlyMap<string, Promise<void>>,
  retrieval?: (id: string) => Promise<void> | undefined,
): Pick<QuestionService, 'listSessions' | 'session' | 'task' | 'operation'> {
  const failure = (status: Extract<QuestionServiceResult, { ok: false }>['status'], reasonCode: string): QuestionServiceResult => ({ ok: false, status, reasonCode });
  const success = (value: unknown): QuestionServiceResult => ({ ok: true, value, httpStatus: 200 });
  const page = (cursor: unknown, limit: unknown) => (cursor === undefined || typeof cursor === 'string') && Number.isSafeInteger(limit) && Number(limit) > 0 && Number(limit) <= 100;
  return {
    async listSessions(input) {
      try {
        if (!page(input.cursor, input.limit)) return failure('invalid-input', 'INVALID_PAGE');
        return success(await store.list(input));
      } catch {
        return failure('blocked', 'STATE_UNAVAILABLE');
      }
    },
    async session(id) {
      try {
        const stored = await observe(id);
        return stored
          ? success({
              sessionId: id,
              sessionVersion: stored.record.version,
              closed: stored.record.core.closed,
              taskId: stored.record.core.task?.id ?? null,
              turnId: stored.record.core.task?.turnId ?? null,
              projection: stored.record.core.task?.projection ?? null,
              budget: questionBudgetView(stored.record.core),
              taskIds: stored.record.tasks.map(t => t.taskId),
            })
          : failure('not-found', 'SESSION_NOT_FOUND');
      } catch {
        return failure('blocked', 'STATE_UNAVAILABLE');
      }
    },
    async task(id, taskId, input) {
      try {
        if (!page(input.cursor, input.limit)) return failure('invalid-input', 'INVALID_PAGE');
        const stored = await observe(id),
          task = stored?.record.tasks.find(t => t.taskId === taskId);
        if (!stored || !task) return failure('not-found', 'TASK_NOT_FOUND');
        const ops = stored.record.operations.filter(op => op.taskId === taskId),
          start = input.cursor === undefined ? 0 : ops.findIndex(op => op.operationId === input.cursor) + 1;
        if (input.cursor !== undefined && start === 0) return failure('invalid-input', 'INVALID_CURSOR');
        const rows = ops.slice(start, start + input.limit);
        return success({
          sessionId: id,
          taskId,
          profileId: task.profileId,
          configDigest: task.configDigest,
          turnId: task.checkpoint?.turnId ?? null,
          result: task.checkpoint?.result ?? null,
          operations: rows.map(op => questionOperationView(stored.record, op, host)),
          nextCursor: start + rows.length < ops.length ? (rows.at(-1)?.operationId ?? null) : null,
        });
      } catch {
        return failure('blocked', 'STATE_UNAVAILABLE');
      }
    },
    async operation(id, wait, onRetrieval) {
      const job = wait && pending?.get(id);
      if (job) {
        const started = retrieval?.(id);
        if (started && onRetrieval && (await Promise.race([started.then(() => true), job.then(() => false)]))) onRetrieval();
        await job;
      }
      try {
        const match = /^op_(s_[a-f0-9]{32})__[a-f0-9-]{36}$/u.exec(id);
        if (!match) return failure('not-found', 'OPERATION_NOT_FOUND');
        const stored = await observe(match[1] ?? '');
        const op = stored?.record.operations.find(row => row.operationId === id);
        return stored && op ? success(questionOperationView(stored.record, op, host)) : failure('not-found', 'OPERATION_NOT_FOUND');
      } catch {
        return failure('blocked', 'STATE_UNAVAILABLE');
      }
    },
  };
}
