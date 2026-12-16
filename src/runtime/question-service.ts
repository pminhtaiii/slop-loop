/** Durable asynchronous question lifecycle. Accepted receipts precede investigation; polling only reads stored state. */
import { randomUUID } from 'node:crypto';
import { createQuestionServiceReads } from './question-service-reads.ts';
import type { QuestionStore } from '../persistence/adapters/question-store.ts';
import { QuestionStoreError } from '../persistence/adapters/question-store.ts';
import { openSession } from '../questions/session.ts';
import type { QuestionSession } from '../questions/session-types.ts';
import { captureQuestionSession, flushQuestionSession, type QuestionSessionCheckpoint } from '../questions/session-recovery.ts';
import { QUESTION_PRODUCT_PROFILES, QUESTION_DEFAULT_PROFILE_ID } from '../questions/config.ts';
import type { QuestionBudgetProfileV1 } from '../contracts/questions/contracts.ts';
import {
  admitQuestionCommand,
  buildAcceptedOperationRecord,
  estimateOperationStorageBytes,
  executeServiceOperation,
  prepareStartTaskCore,
  questionContinuationConflict,
  validateQuestionServiceOptions,
  type QuestionCommandAdmission,
} from './question-service-admission.ts';
import {
  applyQuestionOperationOutcome,
  buildInitialStoredQuestionSession,
  clearQuestionJobActive,
  cloneServiceValue as clone,
  keyValid,
  markQuestionJobActive,
  projectInterruptedJobs,
  questionOperationOwnerActive,
  questionServiceDigest,
  recoverInterruptedOperation,
  serviceId,
  serviceRecord,
  synchronizeQuestionServiceCore,
  validateStoredQuestionSession,
  versionValid,
  type QuestionOperationRecord,
  type StoredQuestionSession,
} from './question-service-state.ts';
import type { QuestionCommand, QuestionService, QuestionServiceResult, QuestionRuntimeHost } from './question-service-types.ts';
export type * from './question-service-types.ts';

export interface QuestionServiceOptions {
  readonly store: QuestionStore;
  readonly host: QuestionRuntimeHost;
  readonly profiles?: Readonly<Record<string, QuestionBudgetProfileV1>>;
  readonly maxOperationsPerSession: number;
  readonly maxTasksPerSession: number;
  readonly maxOperationMs: number;
  /** Host-owned checkpoint observer for supervision/controlled crash tests, never supplied through HTTP. */
  readonly checkpoint?: (stage: 'accepted' | 'running' | 'ledger' | 'result' | 'completed', state: QuestionSessionCheckpoint | null) => Promise<void>;
}
interface LiveSession {
  readonly session: QuestionSession;
  record: StoredQuestionSession;
  storeVersion: number;
  tail: Promise<void>;
  failed: boolean;
  active: number;
}
const failure = (status: Extract<QuestionServiceResult, { ok: false }>['status'], reasonCode: string): QuestionServiceResult => ({ ok: false, status, reasonCode });
const success = (value: unknown, httpStatus: 200 | 201 | 202 = 200): QuestionServiceResult => ({ ok: true, value, httpStatus });
const busyOperation = (record: StoredQuestionSession) => record.operations.find(op => op.status === 'accepted' || op.status === 'running');
class ServiceClosedError extends Error {}

/** The caller supplies real store/source/provider owners. No test-only repair state or implicit provider is created. */
export function createQuestionService(options: QuestionServiceOptions): QuestionService {
  const { store, host } = options,
    profiles = options.profiles ?? QUESTION_PRODUCT_PROFILES;
  validateQuestionServiceOptions(options, profiles);
  const ownerId = randomUUID(),
    live = new Map<string, LiveSession>(),
    pending = new Map<string, Promise<void>>(),
    admissions = new Set<Promise<unknown>>(),
    controllers = new Map<
      string,
      { readonly retrieval: ReturnType<typeof Promise.withResolvers<undefined>>; readonly controller: AbortController; readonly sessionId: string; readonly taskId: string | null }
    >(),
    admitting = new Set<string>();
  const runHost: QuestionRuntimeHost['run'] = (request, bounded) => {
    const job = [...controllers.values()].find(item => item.sessionId === request.identity.sessionId && item.taskId === request.identity.taskId);
    return host.run(request, bounded, () => job?.retrieval.resolve(undefined));
  };
  let closing = false;
  const control = () => ({ signal: new AbortController().signal, deadlineEpochMs: Date.now() + options.maxOperationMs });
  async function read(id: string): Promise<{ record: StoredQuestionSession; version: number } | null> {
    if (!serviceId(id)) return null;
    const loaded = await store.load(id);
    if (!loaded) return null;
    if (!validateStoredQuestionSession(loaded.payload, id)) throw new QuestionStoreError('invalid-record');
    return { record: clone(loaded.payload), version: loaded.version };
  }
  async function write(
    entry: LiveSession,
    mutate: (draft: StoredQuestionSession) => void,
    writeOptions?: Readonly<{ reserveBytes?: number; admission?: boolean; control?: boolean; operationId?: string }>,
  ): Promise<void> {
    const perform = async () => {
      const draft = clone(entry.record);
      mutate(draft);
      const reuseControl = writeOptions?.control === true && Boolean(busyOperation(entry.record));
      const nextReserve = busyOperation(draft) ? (reuseControl ? 1 : (writeOptions?.reserveBytes ?? 1)) : 0;
      const written = await store.compareAndSet(draft.sessionId, entry.storeVersion, draft, { reserveBytes: nextReserve, newAdmission: writeOptions?.admission === true && !reuseControl });
      if (!written.ok) {
        if (writeOptions?.operationId && !['conflict', 'quota-exhausted'].includes(written.reasonCode)) {
          const verified = await read(draft.sessionId).catch(() => null);
          if (verified && verified.version === entry.storeVersion + 1 && verified.record.operations.some(row => row.operationId === writeOptions.operationId)) {
            entry.record = verified.record;
            entry.storeVersion = verified.version;
            return;
          }
          if (entry.active > 0 && verified === null) entry.failed = true;
          else if (entry.active === 0) live.delete(entry.record.sessionId);
          throw new QuestionStoreError(written.reasonCode);
        }
        if (!writeOptions?.admission) entry.failed = true;
        else if (entry.active === 0) live.delete(entry.record.sessionId);
        throw new QuestionStoreError(written.reasonCode);
      }
      entry.record = draft;
      entry.storeVersion = written.value.version;
    };
    const next = entry.tail.then(perform);
    entry.tail = next.catch(() => undefined);
    await next;
  }
  function open(record: StoredQuestionSession, version: number): LiveSession | undefined {
    const existing = live.get(record.sessionId);
    if (existing) {
      if (existing.active > 0) return existing.failed ? undefined : existing;
      if (!existing.failed && existing.storeVersion === version) return existing;
      live.delete(record.sessionId);
    }
    const task = record.core.task;
    if (task && task.configDigest !== host.configurationDigest(task.profile)) return undefined;
    const created = openSession({
      sessionId: record.sessionId,
      pricing: host.pricing,
      run: runHost,
      durability: {
        restore: record.core,
        persist: async core => {
          await write(entry, draft => synchronizeQuestionServiceCore(draft, core));
          await options.checkpoint?.('ledger', clone(core));
        },
      },
    });
    if (!created.ok) return undefined;
    const entry: LiveSession = { session: created.value, record, storeVersion: version, tail: Promise.resolve(), failed: false, active: 0 };
    live.set(record.sessionId, entry);
    return entry;
  }
  async function observe(id: string, persistRecovery = false): Promise<{ record: StoredQuestionSession; version: number } | null> {
    const stored = await read(id);
    if (!stored) return null;
    const recovered = projectInterruptedJobs(stored.record);
    if (persistRecovery && recovered.length && !busyOperation(stored.record)) {
      const saved = await store.compareAndSet(id, stored.version, stored.record);
      if (!saved.ok) throw new QuestionStoreError(saved.reasonCode);
      stored.version = saved.value.version;
    }
    return stored;
  }
  async function create(command: QuestionCommand, digest: string): Promise<QuestionServiceResult> {
    const id = 's_' + questionServiceDigest({ key: command.idempotencyKey }).slice(7, 39),
      old = await read(id);
    if (closing) return failure('blocked', 'SERVICE_CLOSED');
    if (old) return old.record.creation.digest === digest ? success(old.record.creation.receipt, 201) : failure('conflict', 'IDEMPOTENCY_CONFLICT');
    if (!serviceRecord(command.input) || Object.keys(command.input).length) return failure('invalid-input', 'INVALID_SESSION_INPUT');
    const session = openSession({ sessionId: id, pricing: host.pricing, run: runHost });
    if (!session.ok) return failure('blocked', 'HOST_UNAVAILABLE');
    const core = captureQuestionSession(session.value);
    if (!core) return failure('blocked', 'STATE_UNAVAILABLE');
    const record = buildInitialStoredQuestionSession(id, command.idempotencyKey, digest, core);
    const saved = await store.compareAndSet(id, 0, record);
    if (!saved.ok && saved.reasonCode === 'conflict') {
      const winner = await read(id);
      if (winner?.record.creation.digest === digest) return success(winner.record.creation.receipt, 201);
    }
    return saved.ok ? success(record.creation.receipt, 201) : failure(saved.reasonCode === 'conflict' ? 'conflict' : 'blocked', saved.reasonCode.toUpperCase().replaceAll('-', '_'));
  }
  async function run(entry: LiveSession, operationId: string, kind: QuestionCommand['kind'], admission: QuestionCommandAdmission, leaseExpiresAt: number): Promise<void> {
    const entryCtrl = controllers.get(operationId)?.controller ?? new AbortController();
    if (closing) entryCtrl.abort();
    const bounded = { signal: entryCtrl.signal, deadlineEpochMs: leaseExpiresAt };
    let committed = false;
    try {
      await options.checkpoint?.('accepted', clone(entry.record.core));
      await write(entry, draft => {
        const op = draft.operations.find(row => row.operationId === operationId);
        if (op) op.status = 'running';
      });
      await options.checkpoint?.('running', clone(entry.record.core));
      const result = await executeServiceOperation(
        entry.session,
        kind,
        admission,
        bounded,
        entry.record.core.task?.binding.repositoryId,
        id => host.binding(id),
        () => {
          for (const [id, item] of controllers) {
            if (id !== operationId && item.sessionId === entry.record.sessionId && item.taskId === admission.taskId) item.controller.abort();
          }
        },
      );
      await flushQuestionSession(entry.session);
      await options.checkpoint?.('result', clone(entry.record.core));
      await write(entry, draft => {
        const op = draft.operations.find(row => row.operationId === operationId);
        if (op) applyQuestionOperationOutcome(op, result);
      });
      committed = true;
    } catch {
      if (!committed) {
        clearQuestionJobActive(operationId);
        const core = captureQuestionSession(entry.session);
        try {
          await write(entry, draft => {
            if (core) synchronizeQuestionServiceCore(draft, core);
            const op = draft.operations.find(row => row.operationId === operationId);
            if (op) Object.assign(op, recoverInterruptedOperation(draft, op, 'STATE_OR_ACCOUNTING_UNAVAILABLE', !core));
          });
        } catch {
          entry.failed = true;
          try {
            await observe(entry.record.sessionId, true);
          } catch {
            // Keep the cleared active lease for recovery on the next read or command.
          }
        }
      }
    } finally {
      clearQuestionJobActive(operationId);
      controllers.delete(operationId);
      entry.active--;
    }
    if (committed) {
      try {
        await options.checkpoint?.('completed', clone(entry.record.core));
      } catch {
        // Post-commit observer failures cannot discard committed results.
      }
    }
  }
  function schedule(entry: LiveSession, op: QuestionOperationRecord, admission: QuestionCommandAdmission): void {
    entry.active++;
    const controller = new AbortController();
    controllers.set(op.operationId, { retrieval: Promise.withResolvers<undefined>(), controller, sessionId: entry.record.sessionId, taskId: op.taskId });
    if (closing) controller.abort();
    const job = new Promise<void>(resolve => {
      setImmediate(() => {
        void run(entry, op.operationId, op.kind, admission, op.leaseExpiresAt).finally(resolve);
      });
    });
    pending.set(op.operationId, job);
    void job.finally(() => pending.delete(op.operationId));
  }
  async function admitCommand(request: QuestionCommand): Promise<QuestionServiceResult> {
    if (closing) return failure('blocked', 'SERVICE_CLOSED');
    if (!request || !keyValid(request.idempotencyKey) || !serviceRecord(request.input)) return failure('invalid-input', 'INVALID_REQUEST');
    let captured: QuestionCommand;
    try {
      captured = clone(request);
    } catch {
      return failure('invalid-input', 'INVALID_REQUEST');
    }
    const digest = questionServiceDigest(captured);
    const admissionId = captured.sessionId ?? 'create:' + captured.idempotencyKey;
    if (admitting.has(admissionId)) return failure('busy', 'SESSION_BUSY');
    admitting.add(admissionId);
    let activeOpId: string | undefined;
    let scheduled = false;
    try {
      if (captured.kind === 'create-session') return await create(captured, digest);
      if (!serviceId(captured.sessionId)) return failure('invalid-input', 'INVALID_SESSION_ID');
      const stored = await observe(captured.sessionId, false);
      if (closing) return failure('blocked', 'SERVICE_CLOSED');
      if (!stored) return failure('not-found', 'SESSION_NOT_FOUND');
      const retry = stored.record.operations.find(op => op.key === captured.idempotencyKey);
      if (retry) return retry.requestDigest === digest ? success(retry.receipt, 202) : failure('conflict', 'IDEMPOTENCY_CONFLICT');
      if (!serviceRecord(captured.input) || !versionValid(captured.input['expectedSessionVersion'])) return failure('invalid-input', 'INVALID_COMMAND');
      if (captured.input['expectedSessionVersion'] !== stored.record.version) return failure('conflict', 'SESSION_VERSION_CONFLICT');
      if (stored.record.core.closed) return failure('conflict', 'SESSION_CLOSED');
      const busy = busyOperation(stored.record),
        interrupt = ['cancel', 'close', 'switch-repository'].includes(captured.kind);
      if (busy && !interrupt) return failure('busy', 'SESSION_BUSY');
      if (busy && busy.ownerId !== ownerId && questionOperationOwnerActive(busy)) return failure('busy', 'SESSION_OWNED');
      const admission = admitQuestionCommand(captured, stored.record, host, profiles);
      if (!admission) return failure('invalid-input', 'INVALID_COMMAND');
      if (captured.kind === 'continue-task' || captured.kind === 'rebind') {
        const conflict = questionContinuationConflict(admission, stored.record);
        if (conflict) return failure('conflict', conflict);
      }
      // Leave one durable receipt each for cancelling the task and closing the session.
      const controlSlots = captured.kind === 'close' ? 0 : captured.kind === 'cancel' ? 1 : 2;
      if (stored.record.operations.length + controlSlots >= options.maxOperationsPerSession || (admission.selected && stored.record.tasks.length >= options.maxTasksPerSession))
        return failure('blocked', 'SESSION_QUOTA_EXHAUSTED');
      const entry = open(stored.record, stored.version);
      if (!entry || entry.failed) return failure('blocked', 'STATE_OR_CONFIG_UNAVAILABLE');
      const prepared = prepareStartTaskCore(captured, admission, entry.session, control());
      if (prepared && 'ok' in prepared) return prepared;
      const preparedCore = prepared;
      const reserveBytes = estimateOperationStorageBytes(captured.kind, admission, stored.record);
      const operationId = 'op_' + entry.record.sessionId + '__' + randomUUID();
      const leaseExpiresAt = Date.now() + options.maxOperationMs;
      activeOpId = operationId;
      markQuestionJobActive(operationId, ownerId);
      let committedOp!: QuestionOperationRecord;
      let committedReceipt!: Readonly<Record<string, unknown>>;
      const expectedSessionVersion = stored.record.version;
      await write(
        entry,
        draft => {
          if (closing) throw new ServiceClosedError();
          projectInterruptedJobs(draft);
          if (draft.version !== expectedSessionVersion || draft.core.closed || draft.operations.some(op => op.key === captured.idempotencyKey)) {
            throw new QuestionStoreError('conflict');
          }
          if (preparedCore) synchronizeQuestionServiceCore(draft, preparedCore);
          ({ op: committedOp, receipt: committedReceipt } = buildAcceptedOperationRecord(draft, {
            operationId,
            kind: captured.kind,
            key: captured.idempotencyKey,
            requestDigest: digest,
            admission,
            ownerId,
            leaseExpiresAt,
          }));
        },
        { reserveBytes, admission: true, control: captured.kind === 'cancel' || captured.kind === 'close', operationId },
      );
      schedule(entry, committedOp, admission);
      scheduled = true;
      return success(committedReceipt, 202);
    } catch (error) {
      if (error instanceof ServiceClosedError) return failure('blocked', 'SERVICE_CLOSED');
      if (error instanceof QuestionStoreError && error.reasonCode === 'conflict') return failure('conflict', 'SESSION_VERSION_CONFLICT');
      return failure('blocked', error instanceof QuestionStoreError ? error.reasonCode.toUpperCase().replaceAll('-', '_') : 'STATE_UNAVAILABLE');
    } finally {
      if (!scheduled && activeOpId) clearQuestionJobActive(activeOpId);
      admitting.delete(admissionId);
    }
  }
  async function command(request: QuestionCommand): Promise<QuestionServiceResult> {
    const attempt = admitCommand(request);
    admissions.add(attempt);
    try {
      return await attempt;
    } finally {
      admissions.delete(attempt);
    }
  }
  const service: QuestionService = {
    capabilities: () =>
      success({
        apiVersion: 'question-http/1',
        basePath: '/api/uc02',
        defaultProfileId: QUESTION_DEFAULT_PROFILE_ID,
        repositoryIds: [...host.repositoryIds],
        profileIds: Object.keys(profiles),
        evidenceTier: host.tier === 'host' ? 'host-unverified' : 'controlled',
      }),
    command,
    ...createQuestionServiceReads(store, host, observe, pending, id => controllers.get(id)?.retrieval.promise),
    async drain() {
      while (pending.size) await Promise.allSettled([...pending.values()]);
    },
    async close() {
      closing = true;
      for (const { controller } of controllers.values()) controller.abort();
      while (admissions.size || pending.size) {
        await Promise.allSettled([...admissions, ...pending.values()]);
        for (const { controller } of controllers.values()) controller.abort();
      }
      await host.close();
    },
  };
  return Object.freeze(service);
}
