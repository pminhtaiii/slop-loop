/** Owns in-memory task identity, serialized turns and advisory context; run effects stay behind the injected boundary. */
import type { QuestionResultV1 } from '../contracts/questions/contracts.ts';
import { validateQuestionBudgetProfile, validateQuestionIdentity, validateQuestionResult, validateRepositoryBinding } from '../contracts/questions/validation.ts';
import { validateId, validateDigest, isRecord } from '../contracts/questions/validation/shared.ts';
import type { QuestionRepositoryOperationControl } from '../foundation/repository-types.ts';
import { createQuestionBudgetLedger } from './budget.ts';
import { completedExchange, copySessionConstraints, projectQuestionSession, safeSessionText } from './session-projection.ts';
import { copyQuestionSourceReferences } from './graph-continuation.ts';
import { captureQuestionSessionState, restoreQuestionSessionState, registerQuestionSessionRecovery, type RecoverableQuestionTask as Task } from './session-recovery.ts';
import { sameBinding } from './retrieval-admission.ts';
import { withRetrievalControl } from './retrieval-control.ts';
import { QUESTION_MODEL_QUESTION_MAX_BYTES } from './model-compiler.ts';
import { captureSessionControl, createQuestionSessionControls, onlySessionKeys, sessionRefused as refused } from './session-controls.ts';
import type { OpenQuestionSessionOptions, QuestionSession, QuestionSessionCreation, QuestionSessionTurn } from './session-types.ts';
export type {
  OpenQuestionSessionOptions,
  QuestionSession,
  QuestionSessionCreation,
  QuestionSessionRunRequest,
  QuestionSessionProjection,
  QuestionSessionSnapshot,
  QuestionSessionTurn,
} from './session-types.ts';

interface PreparedTask {
  readonly task: Task;
  readonly control: QuestionRepositoryOperationControl;
}

/** Creates a fresh process-local capability. No serialized session, summary or result can reopen it. */
export function openSession(options: OpenQuestionSessionOptions): QuestionSessionCreation {
  const { sessionId: suppliedId, run: runner, pricing: suppliedPricing, now, expiresAtEpochMs: expiry } = options ?? {};
  if (
    validateId(suppliedId, 'sessionId') ||
    typeof runner !== 'function' ||
    (now !== undefined && typeof now !== 'function') ||
    (expiry !== undefined && (!Number.isFinite(expiry) || expiry <= Date.now()))
  )
    return { ok: false, reasonCode: 'invalid-config' };
  const durability = options.durability;
  if (durability && typeof durability.persist !== 'function') return { ok: false, reasonCode: 'invalid-config' };
  const sessionId = suppliedId as string;
  const pricing = isRecord(suppliedPricing) ? Object.freeze({ ...suppliedPricing }) : suppliedPricing;
  let closed = false;
  let busy = false;
  let compacting = false;
  let preparing = false;
  let switching = false;
  let inFlight: Promise<QuestionSessionTurn> | undefined;
  let sequence = 0;
  let active: Task | undefined;
  let retainedClosedTask: Task | undefined;
  let controller: AbortController | undefined;
  const usedTasks = new Set<string>();
  const checkpoint = () => captureQuestionSessionState(sessionId, sequence, closed, usedTasks, active ?? retainedClosedTask);
  const persist = async () => {
    await durability?.persist(checkpoint());
  };
  const ledgerDurability = (restore?: unknown) => (durability ? { persist: async () => persist(), ...(restore === undefined ? {} : { restore }) } : undefined);
  if (durability?.restore !== undefined) {
    const restored = restoreQuestionSessionState(durability.restore, sessionId, (profile, record) => {
      const made = createQuestionBudgetLedger(profile, { pricing, ...(now ? { now } : {}), durability: { ...durability, restore: record, persist: async () => persist() } });
      return made.ok ? made.value : undefined;
    });
    if (!restored) return { ok: false, reasonCode: 'invalid-config' };
    sequence = restored.sequence;
    closed = restored.closed;
    for (const id of restored.usedTasks) usedTasks.add(id);
    if (closed) retainedClosedTask = restored.task;
    else active = restored.task;
  }
  function isClosed() {
    if (expiry !== undefined && Date.now() >= expiry) closeSession();
    return closed;
  }
  function closeSession(): void {
    closed = true;
    controller?.abort();
    active?.budget.cancel();
    retainedClosedTask = active ?? retainedClosedTask;
    active = undefined;
  }
  function gate() {
    return isClosed() ? refused('closed') : busy || switching || preparing ? refused('busy') : undefined;
  }
  async function execute(task: Task, question: string, control: QuestionRepositoryOperationControl): Promise<QuestionSessionTurn> {
    busy = true;
    const current = new AbortController();
    controller = current;
    const deadlineEpochMs = Math.min(control.deadlineEpochMs, expiry ?? Infinity);
    let interruption: 'cancelled' | 'deadline' | undefined;
    const abort = () => {
      current.abort();
      task.budget.cancel();
    };
    control.signal.addEventListener('abort', abort, { once: true });
    const previous = task.projection;
    const turnId = 'turn:' + ++sequence;
    const identity = validateQuestionIdentity({ sessionId, taskId: task.id, runId: 'run:' + sequence, questionId: 'question:' + sequence, binding: task.binding, configDigest: task.configDigest });
    if (!identity.ok) {
      busy = false;
      return refused('invalid-request');
    }
    task.turnId = turnId;
    const stop = (): QuestionSessionTurn | undefined => {
      if (control.signal.aborted) abort();
      if (isClosed()) return refused('closed');
      const deadline = interruption === 'deadline' || Date.now() >= deadlineEpochMs;
      if (!deadline && interruption !== 'cancelled' && !current.signal.aborted) return undefined;
      abort();
      const result: QuestionResultV1 = Object.freeze({
        schemaVersion: 'repository-question/1',
        identity: identity.value,
        usage: { status: 'missing' as const },
        ...(deadline ? { kind: 'budget-exhausted' as const, reasonCode: 'elapsed-deadline' as const } : { kind: 'cancelled' as const, reasonCode: 'cancelled' as const }),
      });
      task.projection = previous;
      task.result = result;
      task.sourceReferences = [];
      return Object.freeze({ status: 'completed', turnId, result, retrieval: null });
    };
    let persistFailed = false;
    const save = async () => {
      try {
        await persist();
      } catch (error) {
        persistFailed = true;
        throw error;
      }
    };
    const finishStop = async (turn: QuestionSessionTurn): Promise<QuestionSessionTurn> => {
      if (turn.status === 'refused') return turn;
      if (durability) await save();
      return isClosed() ? refused('closed') : turn;
    };
    try {
      const early = stop();
      if (early) return await finishStop(early);
      if (durability) {
        await save();
        const before = stop();
        if (before) return await finishStop(before);
      }
      const run = await withRetrievalControl<Awaited<ReturnType<typeof runner>> | null>(
        Object.freeze({ ...control, deadlineEpochMs, signal: current.signal }),
        bounded =>
          stop()
            ? Promise.resolve(null)
            : runner(Object.freeze({ identity: identity.value, question, profile: task.profile, budget: task.budget, context: task.projection, sourceReferences: task.sourceReferences }), bounded),
        failure => {
          interruption = failure.reasonCode === 'deadline' ? 'deadline' : 'cancelled';
          if (expiry !== undefined && Date.now() >= expiry) closeSession();
          else abort();
          return null;
        },
      );
      const after = stop();
      if (after) return await finishStop(after);
      if (!run) return refused('accounting-pending');
      const checked = validateQuestionResult(run.result);
      const result: QuestionResultV1 = current.signal.aborted
        ? Object.freeze({ schemaVersion: 'repository-question/1', identity: identity.value, usage: { status: 'missing' as const }, kind: 'cancelled', reasonCode: 'cancelled' })
        : checked.ok && JSON.stringify(checked.value.identity) === JSON.stringify(identity.value)
          ? checked.value
          : Object.freeze({ schemaVersion: 'repository-question/1', identity: identity.value, usage: { status: 'missing' as const }, kind: 'failed', reasonCode: 'invalid-decision' });
      task.budget.exhaustIfModelLimitReached();
      task.result = result;
      task.sourceReferences = copyQuestionSourceReferences(run.sourceReferences ?? [], identity.value, task.profile) ?? [];
      const pending = result.kind === 'awaiting-clarification' ? result.clarification.question : null;
      const projected = projectQuestionSession(
        { ...task.projection, pendingClarification: pending, conversation: [...previous.conversation, ...completedExchange(question, result, task.profile.runtime.maxConversationBytes)] },
        task.profile.runtime.maxConversationBytes,
      );
      if (!projected) {
        const blocked: QuestionResultV1 = Object.freeze({ schemaVersion: 'repository-question/1', identity: identity.value, usage: result.usage, kind: 'blocked', reasonCode: 'context-limit' });
        task.contextBlocked = true;
        task.result = blocked;
        if (durability) await save();
        const late = stop();
        return late ? await finishStop(late) : Object.freeze({ status: 'completed', turnId, result: blocked, retrieval: null });
      }
      task.projection = projected;
      if (durability) await save();
      const late = stop();
      return late ? await finishStop(late) : Object.freeze({ status: 'completed', turnId, result, retrieval: run.retrieval });
    } catch {
      if (isClosed()) return refused('closed');
      if (!persistFailed) {
        const stopped = stop();
        if (stopped) {
          if (stopped.status === 'refused' || !durability) return stopped;
          try {
            await save();
            return isClosed() ? refused('closed') : stopped;
          } catch {
            // Fall through to mark ownerBlocked when terminal checkpoint fails.
          }
        }
      }
      task.projection = previous;
      task.ownerBlocked = true;
      task.budget.cancel();
      return refused('accounting-pending');
    } finally {
      control.signal.removeEventListener('abort', abort);
      if (controller === current) controller = undefined;
      busy = false;
    }
  }
  function prepareTask(input: unknown, control: QuestionRepositoryOperationControl): PreparedTask | Extract<QuestionSessionTurn, { status: 'refused' }> {
    if (!isRecord(input) || !onlySessionKeys(input, ['taskId', 'question', 'constraints', 'binding', 'configDigest', 'profile'])) return refused('invalid-request');
    const { taskId, question, constraints: suppliedConstraints, binding: suppliedBinding, configDigest, profile: suppliedProfile } = input;
    const capturedControl = captureSessionControl(control);
    if (!capturedControl || validateId(taskId, 'taskId') || usedTasks.has(taskId as string) || validateDigest(configDigest, 'configDigest')) return refused('invalid-request');
    const profile = validateQuestionBudgetProfile(suppliedProfile);
    const binding = validateRepositoryBinding(isRecord(suppliedBinding) ? { ...suppliedBinding } : suppliedBinding);
    if (!profile.ok || !binding.ok || !safeSessionText(question, QUESTION_MODEL_QUESTION_MAX_BYTES)) return refused('invalid-request');
    const constraints = copySessionConstraints(suppliedConstraints ?? [], profile.value.runtime.maxConversationBytes);
    if (!constraints) return refused('invalid-request');
    const projection = projectQuestionSession(
      { taskId: taskId as string, binding: binding.value, intent: question, constraints, pendingClarification: null, conversation: [] },
      profile.value.runtime.maxConversationBytes,
    );
    if (!projection) return refused('context-limit');
    const durableLedger = ledgerDurability();
    const budget = createQuestionBudgetLedger(profile.value, { pricing, ...(now ? { now } : {}), ...(durableLedger ? { durability: durableLedger } : {}) });
    if (!budget.ok) return refused('invalid-request');
    const task: Task = {
      id: projection.taskId,
      configDigest: configDigest as string,
      profile: profile.value,
      binding: binding.value,
      budget: budget.value,
      projection,
      turnId: null,
      result: null,
      contextBlocked: false,
      sourceReferences: [],
      ownerBlocked: false,
    };
    return { task, control: capturedControl };
  }
  function accountingPending(task: Task): boolean {
    const state = task.budget.snapshot();
    return task.ownerBlocked || state.status === 'blocked' || Object.values(state.reserved).some(value => value > 0);
  }
  function launch(task: Task, question: string, control: QuestionRepositoryOperationControl): Promise<QuestionSessionTurn> {
    if (isClosed()) return Promise.resolve(refused('closed'));
    active = task;
    usedTasks.add(task.id);
    const operation = execute(task, question, control);
    inFlight = operation;
    return operation.finally(() => {
      if (inFlight === operation) inFlight = undefined;
    });
  }
  async function startTask(input: unknown, control: QuestionRepositoryOperationControl): Promise<QuestionSessionTurn> {
    const denial = gate();
    if (denial) return denial;
    preparing = true;
    try {
      const prepared = prepareTask(input, control);
      if ('status' in prepared) return prepared;
      if (active && accountingPending(active)) return refused('accounting-pending');
      if (active && (active.binding.repositoryId !== prepared.task.binding.repositoryId || active.binding.workspaceId !== prepared.task.binding.workspaceId)) return refused('switch-required');
      return launch(prepared.task, prepared.task.projection.intent, prepared.control);
    } finally {
      preparing = false;
    }
  }
  async function switchRepository(input: unknown, control: QuestionRepositoryOperationControl): Promise<QuestionSessionTurn> {
    if (isClosed()) return refused('closed');
    if (switching || compacting || preparing) return refused('busy');
    switching = true;
    try {
      let prepared: ReturnType<typeof prepareTask>;
      preparing = true;
      try {
        prepared = prepareTask(input, control);
      } finally {
        preparing = false;
      }
      if ('status' in prepared) return prepared;
      if (isClosed()) return refused('closed');
      if (!captureSessionControl(prepared.control)) return refused('invalid-request');
      const old = active;
      if (old) {
        controller?.abort();
        old.budget.cancel();
      }
      const pending = inFlight;
      if (pending) {
        const settled = await withRetrievalControl(
          prepared.control,
          async () => {
            await pending;
            return true;
          },
          () => false,
        );
        if (!settled) return refused(isClosed() ? 'closed' : 'accounting-pending');
      }
      if (isClosed()) return refused('closed');
      if (old && accountingPending(old)) return refused('accounting-pending');
      if (!captureSessionControl(prepared.control)) return refused('invalid-request');
      return launch(prepared.task, prepared.task.projection.intent, prepared.control);
    } finally {
      switching = false;
    }
  }
  async function continueTask(input: unknown, control: QuestionRepositoryOperationControl): Promise<QuestionSessionTurn> {
    const denial = gate();
    if (denial) return denial;
    preparing = true;
    try {
      if (!active || !isRecord(input) || !onlySessionKeys(input, ['taskId', 'turnId', 'question', 'clarificationId', 'rebind'])) return refused('invalid-request');
      const { taskId, turnId, question, clarificationId, rebind } = input;
      const capturedControl = captureSessionControl(control);
      if (isClosed()) return refused('closed');
      if (!capturedControl) return refused('invalid-request');
      if (taskId !== active.id) return refused(usedTasks.size > 1 && taskId === undefined ? 'clarification-required' : 'task-mismatch');
      if (turnId !== active.turnId) return refused('turn-mismatch');
      if (active.contextBlocked) return refused('context-limit');
      if (active.result?.kind === 'awaiting-clarification' && clarificationId !== active.result.clarification.clarificationId) return refused('clarification-required');
      if (!safeSessionText(question, QUESTION_MODEL_QUESTION_MAX_BYTES)) return refused('invalid-request');
      if (active.result?.kind === 'stale-repository' && rebind === undefined) return refused('rebind-required');
      if (active.budget.snapshot().status !== 'open' || active.budget.exhaustIfModelLimitReached()) return refused('budget-closed');
      let task = active;
      if (rebind !== undefined) {
        if (!isRecord(rebind) || !onlySessionKeys(rebind, ['binding'])) return refused('invalid-request');
        const rawBinding = rebind['binding'];
        const binding = validateRepositoryBinding(isRecord(rawBinding) ? { ...rawBinding } : rawBinding);
        if (!binding.ok) return refused('invalid-request');
        if (binding.value.repositoryId !== task.binding.repositoryId || binding.value.workspaceId !== task.binding.workspaceId || binding.value.policyDigest !== task.binding.policyDigest)
          return refused('switch-required');
        task = { ...task, binding: binding.value, sourceReferences: [], projection: { ...task.projection, binding: binding.value, pendingClarification: null, conversation: [] } };
      }
      if (isClosed()) return refused('closed');
      if (!sameBinding(task.binding, task.projection.binding)) return refused('rebind-required');
      const projection = projectQuestionSession(task.projection, task.profile.runtime.maxConversationBytes);
      if (!projection) return refused('context-limit');
      task.projection = projection;
      return launch(task, question, capturedControl);
    } finally {
      preparing = false;
    }
  }
  const controls = createQuestionSessionControls({
    sessionId,
    current: () => active,
    isClosed,
    isBusy: () => busy || switching || preparing,
    gate,
    busy: value => {
      busy = value;
    },
    compacting: value => {
      compacting = value;
    },
    abort: () => controller?.abort(),
    ...(durability ? { persist } : {}),
  });
  const session: QuestionSession = Object.freeze({
    startTask,
    submitQuestion: startTask,
    continueTask,
    switchRepository,
    closeSession,
    ...controls,
  });
  registerQuestionSessionRecovery(session, {
    capture: checkpoint,
    flush: persist,
    ledger: () => (active ?? retainedClosedTask)?.budget,
    prepare(input, control) {
      const denial = gate();
      if (denial) return denial;
      preparing = true;
      try {
        const prepared = prepareTask(input, control);
        if ('status' in prepared) return prepared;
        if (active && accountingPending(active)) return refused('accounting-pending');
        if (active && (active.binding.repositoryId !== prepared.task.binding.repositoryId || active.binding.workspaceId !== prepared.task.binding.workspaceId)) return refused('switch-required');
        active = prepared.task;
        usedTasks.add(active.id);
        return { status: 'prepared' };
      } finally {
        preparing = false;
      }
    },
    async runPrepared(taskId, control) {
      const denial = gate();
      if (denial) return denial;
      if (!active || active.id !== taskId || active.turnId !== null) return refused('task-mismatch');
      return launch(active, active.projection.intent, control);
    },
  });
  return Object.freeze({ ok: true, value: session });
}
