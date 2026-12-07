/** Durable asynchronous question lifecycle. Accepted receipts precede investigation; polling only reads stored state. */
import { randomUUID } from 'node:crypto';
import { createQuestionServiceReads } from './question-service-reads.ts';
import { isProcessAlive } from '../persistence/lock.ts';
import type { QuestionStore } from '../persistence/adapters/question-store.ts';
import { QuestionStoreError } from '../persistence/adapters/question-store.ts';
import { openSession } from '../questions/session.ts';
import type { QuestionSession } from '../questions/session-types.ts';
import { captureQuestionSession, prepareQuestionSessionTask, runPreparedQuestionSessionTask, flushQuestionSession, type QuestionSessionCheckpoint } from '../questions/session-recovery.ts';
import { QUESTION_PRODUCT_PROFILES, QUESTION_DEFAULT_PROFILE_ID, selectQuestionProductProfile } from '../questions/config.ts';
import type { QuestionBudgetProfileV1 } from '../contracts/questions/contracts.ts';
import { admitQuestionCommand, questionContinuationConflict, type QuestionCommandAdmission } from './question-service-admission.ts';
import { keyValid, serviceId, serviceRecord, questionServiceDigest, validateStoredQuestionSession, type StoredQuestionSession, type QuestionOperationRecord } from './question-service-state.ts';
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
}
const failure = (status: Extract<QuestionServiceResult, { ok: false }>['status'], reasonCode: string): QuestionServiceResult => ({ ok: false, status, reasonCode });
const success = (value: unknown, httpStatus: 200 | 201 | 202 = 200): QuestionServiceResult => ({ ok: true, value, httpStatus });
const clone = <T>(value: T): T => structuredClone(value);
const busyOperation = (record: StoredQuestionSession) => record.operations.find(op => op.status === 'accepted' || op.status === 'running');

/** The caller supplies real store/source/provider owners. No test-only repair state or implicit provider is created. */
export function createQuestionService(options: QuestionServiceOptions): QuestionService {
  const { store, host } = options,
    profiles = options.profiles ?? QUESTION_PRODUCT_PROFILES;
  if (
    !store ||
    !host ||
    ![options.maxOperationsPerSession, options.maxTasksPerSession, options.maxOperationMs].every(n => Number.isSafeInteger(n) && n > 0) ||
    options.maxOperationsPerSession > 10000 ||
    options.maxTasksPerSession > 10000 ||
    !selectQuestionProductProfile(QUESTION_DEFAULT_PROFILE_ID, profiles).ok
  )
    throw new TypeError('Invalid question service configuration');
  const ownerId = randomUUID(),
    live = new Map<string, LiveSession>(),
    pending = new Set<Promise<void>>(),
    controllers = new Map<string, AbortController>(),
    admitting = new Set<string>();
  let closing = false;
  const control = () => ({ signal: new AbortController().signal, deadlineEpochMs: Date.now() + options.maxOperationMs });
  async function read(id: string): Promise<{ record: StoredQuestionSession; version: number } | null> {
    if (!serviceId(id)) return null;
    const loaded = await store.load(id);
    if (!loaded) return null;
    if (!validateStoredQuestionSession(loaded.payload, id)) throw new QuestionStoreError('invalid-record');
    return { record: clone(loaded.payload), version: loaded.version };
  }
  function synchronizeCore(entry: LiveSession, core: QuestionSessionCheckpoint): void {
    entry.record.core = clone(core);
    const current = core.task;
    if (current) {
      const task = entry.record.tasks.find(row => row.taskId === current.id);
      if (task) task.checkpoint = clone(current);
    }
    if (core.task?.turnId) {
      const op = entry.record.operations.find(row => row.taskId === current?.id && row.status === 'running' && ['start-task', 'continue-task', 'rebind', 'switch-repository'].includes(row.kind));
      if (op) {
        op.turnId = core.task.turnId;
        op.runId = 'run:' + core.sequence;
        const prior = new Set(entry.record.operations.filter(row => row !== op && row.taskId === op.taskId).flatMap(row => row.reservationIds));
        for (const row of core.task.budget.reservations) if (!prior.has(row.id) && !op.reservationIds.includes(row.id)) op.reservationIds.push(row.id);
      }
    }
  }
  async function write(entry: LiveSession): Promise<void> {
    const perform = async () => {
      const written = await store.compareAndSet(entry.record.sessionId, entry.storeVersion, clone(entry.record));
      if (!written.ok) {
        entry.failed = true;
        throw new QuestionStoreError(written.reasonCode);
      }
      entry.storeVersion = written.value.version;
    };
    const next = entry.tail.then(perform);
    entry.tail = next.catch(() => undefined);
    await next;
  }
  function open(record: StoredQuestionSession, version: number): LiveSession | undefined {
    const existing = live.get(record.sessionId);
    if (existing && existing.storeVersion === version) return existing;
    const task = record.core.task;
    if (task && task.configDigest !== host.configurationDigest(task.profile)) return undefined;
    const created = openSession({
      sessionId: record.sessionId,
      pricing: host.pricing,
      run: host.run.bind(host),
      durability: {
        restore: record.core,
        persist: async core => {
          synchronizeCore(entry, core);
          await write(entry);
          await options.checkpoint?.('ledger', clone(core));
        },
      },
    });
    if (!created.ok) return undefined;
    const entry: LiveSession = { session: created.value, record, storeVersion: version, tail: Promise.resolve(), failed: false };
    live.set(record.sessionId, entry);
    return entry;
  }
  function effective(record: StoredQuestionSession, op: QuestionOperationRecord): QuestionOperationRecord {
    if ((op.status === 'accepted' || op.status === 'running') && op.ownerId !== ownerId && !isProcessAlive(op.ownerPid)) {
      const task = record.tasks.find(row => row.taskId === op.taskId)?.checkpoint;
      if (task?.result && op.runId === task.result.identity.runId && op.turnId === task.turnId) return { ...op, status: 'completed', reasonCode: null, result: task.result };
      const reserved = record.core.task?.budget.reserved;
      return { ...op, status: reserved && Object.values(reserved).some(n => n > 0) ? 'accounting-pending' : 'interrupted', reasonCode: 'runtime-interrupted', result: null };
    }
    return op;
  }
  async function observe(id: string): Promise<{ record: StoredQuestionSession; version: number } | null> {
    const stored = await read(id);
    if (!stored) return null;
    stored.record.operations.splice(0, stored.record.operations.length, ...stored.record.operations.map(op => effective(stored.record, op)));
    return stored;
  }
  async function create(command: QuestionCommand, digest: string): Promise<QuestionServiceResult> {
    const id = 's_' + questionServiceDigest({ key: command.idempotencyKey }).slice(7, 39),
      old = await read(id);
    if (old) return old.record.creation.digest === digest ? success(old.record.creation.receipt, 201) : failure('conflict', 'IDEMPOTENCY_CONFLICT');
    if (!serviceRecord(command.input) || Object.keys(command.input).length) return failure('invalid-input', 'INVALID_SESSION_INPUT');
    const session = openSession({ sessionId: id, pricing: host.pricing, run: host.run.bind(host) });
    if (!session.ok) return failure('blocked', 'HOST_UNAVAILABLE');
    const core = captureQuestionSession(session.value);
    if (!core) return failure('blocked', 'STATE_UNAVAILABLE');
    const receipt = { sessionId: id, sessionVersion: 1, status: 'created' };
    const record: StoredQuestionSession = {
      schemaVersion: 'question-service-session/1',
      sessionId: id,
      version: 1,
      core,
      creation: { key: command.idempotencyKey, digest, receipt },
      operations: [],
      tasks: [],
    };
    const saved = await store.compareAndSet(id, 0, record);
    if (!saved.ok && saved.reasonCode === 'conflict') {
      const winner = await read(id);
      if (winner?.record.creation.digest === digest) return success(winner.record.creation.receipt, 201);
    }
    return saved.ok ? success(receipt, 201) : failure(saved.reasonCode === 'conflict' ? 'conflict' : 'blocked', saved.reasonCode.toUpperCase().replaceAll('-', '_'));
  }
  async function run(entry: LiveSession, op: QuestionOperationRecord, admission: QuestionCommandAdmission): Promise<void> {
    const controller = new AbortController();
    controllers.set(op.operationId, controller);
    if (closing) controller.abort();
    const bounded = { signal: controller.signal, deadlineEpochMs: Date.now() + options.maxOperationMs };
    try {
      await options.checkpoint?.('accepted', clone(entry.record.core));
      op.status = 'running';
      await write(entry);
      await options.checkpoint?.('running', clone(entry.record.core));
      let result: unknown;
      const i = admission.input,
        taskId = admission.taskId;
      if (op.kind === 'start-task') {
        if (!taskId) throw new TypeError('Missing admitted task');
        result = await runPreparedQuestionSessionTask(entry.session, taskId, bounded);
      } else if (op.kind === 'switch-repository') {
        const selected = admission.selected;
        if (!selected) throw new TypeError('Missing admitted repository');
        result = await entry.session.switchRepository(
          { taskId, question: i['question'], constraints: i['constraints'] ?? [], binding: selected.binding, profile: selected.profile, configDigest: selected.configDigest },
          bounded,
        );
      } else if (op.kind === 'continue-task' || op.kind === 'rebind') {
        const binding = entry.record.core.task ? host.binding(entry.record.core.task.binding.repositoryId) : undefined;
        result = await entry.session.continueTask(
          {
            taskId,
            turnId: i['expectedTurnId'],
            question: i['question'],
            ...(i['clarificationId'] === undefined ? {} : { clarificationId: i['clarificationId'] }),
            ...(op.kind === 'rebind' ? { rebind: { binding } } : {}),
          },
          bounded,
        );
      } else if (op.kind === 'compact') result = await entry.session.compactSession();
      else if (op.kind === 'cancel') result = entry.session.cancelTask({ taskId });
      else {
        entry.session.closeSession();
        result = { status: 'closed' };
      }
      await flushQuestionSession(entry.session);
      await options.checkpoint?.('result', clone(entry.record.core));
      if (serviceRecord(result) && result['status'] === 'refused') {
        op.status = result['reasonCode'] === 'accounting-pending' ? 'accounting-pending' : 'failed';
        op.reasonCode = String(result['reasonCode']);
        op.result = null;
      } else {
        op.status = serviceRecord(result) && result['status'] === 'cancelled' ? 'cancelled' : 'completed';
        op.result = serviceRecord(result) && 'result' in result ? result['result'] : result;
      }
      await write(entry);
      await options.checkpoint?.('completed', clone(entry.record.core));
    } catch {
      op.status = 'accounting-pending';
      op.reasonCode = 'STATE_OR_ACCOUNTING_UNAVAILABLE';
      op.result = null;
      const core = captureQuestionSession(entry.session);
      if (core) synchronizeCore(entry, core);
      try {
        await write(entry);
      } catch {
        entry.failed = true;
      }
    } finally {
      controllers.delete(op.operationId);
    }
  }
  function schedule(entry: LiveSession, op: QuestionOperationRecord, admission: QuestionCommandAdmission): void {
    const job = new Promise<void>(resolve => {
      setImmediate(() => {
        void run(entry, op, admission).finally(resolve);
      });
    });
    pending.add(job);
    void job.finally(() => pending.delete(job));
  }
  async function command(request: QuestionCommand): Promise<QuestionServiceResult> {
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
    try {
      if (captured.kind === 'create-session') return await create(captured, digest);
      if (!serviceId(captured.sessionId)) return failure('invalid-input', 'INVALID_SESSION_ID');
      const stored = await observe(captured.sessionId);
      if (!stored) return failure('not-found', 'SESSION_NOT_FOUND');
      const retry = stored.record.operations.find(op => op.key === captured.idempotencyKey);
      if (retry) return retry.requestDigest === digest ? success(retry.receipt, 202) : failure('conflict', 'IDEMPOTENCY_CONFLICT');
      if (!serviceRecord(captured.input) || captured.input['expectedSessionVersion'] !== stored.record.version) return failure('conflict', 'SESSION_VERSION_CONFLICT');
      if (stored.record.core.closed) return failure('conflict', 'SESSION_CLOSED');
      const busy = busyOperation(stored.record),
        interrupt = ['cancel', 'close', 'switch-repository'].includes(captured.kind);
      if (busy && !interrupt) return failure('busy', 'SESSION_BUSY');
      if (busy && busy.ownerId !== ownerId && isProcessAlive(busy.ownerPid)) return failure('busy', 'SESSION_OWNED');
      const admission = admitQuestionCommand(captured, stored.record, host, profiles);
      if (!admission) return failure('invalid-input', 'INVALID_COMMAND');
      if (captured.kind === 'continue-task' || captured.kind === 'rebind') {
        const conflict = questionContinuationConflict(admission, stored.record);
        if (conflict) return failure('conflict', conflict);
      }
      if (stored.record.operations.length >= options.maxOperationsPerSession || (admission.selected && stored.record.tasks.length >= options.maxTasksPerSession))
        return failure('blocked', 'SESSION_QUOTA_EXHAUSTED');
      const entry = open(stored.record, stored.version);
      if (!entry || entry.failed) return failure('blocked', 'STATE_OR_CONFIG_UNAVAILABLE');
      if (captured.kind === 'start-task') {
        const selected = admission.selected;
        if (!selected) return failure('blocked', 'STATE_UNAVAILABLE');
        const prepared = prepareQuestionSessionTask(
          entry.session,
          {
            taskId: admission.taskId,
            question: admission.input['question'],
            constraints: admission.input['constraints'] ?? [],
            binding: selected.binding,
            profile: selected.profile,
            configDigest: selected.configDigest,
          },
          control(),
        );
        if (prepared.status !== 'prepared') return failure('conflict', prepared.reasonCode);
        const core = captureQuestionSession(entry.session);
        if (!core) return failure('blocked', 'STATE_UNAVAILABLE');
        synchronizeCore(entry, core);
      }
      entry.record.version++;
      const operationId = 'op_' + entry.record.sessionId + '__' + randomUUID();
      const receipt = { operationId, sessionId: entry.record.sessionId, taskId: admission.taskId, sessionVersion: entry.record.version, status: 'accepted' };
      const op: QuestionOperationRecord = {
        operationId,
        kind: captured.kind,
        key: captured.idempotencyKey,
        requestDigest: digest,
        taskId: admission.taskId,
        sessionVersion: entry.record.version,
        receipt,
        ownerId,
        ownerPid: process.pid,
        input: admission.input,
        turnId: null,
        runId: null,
        reservationIds: [],
        status: 'accepted',
        result: null,
        reasonCode: null,
      };
      if (admission.selected && admission.taskId)
        entry.record.tasks.push({
          taskId: admission.taskId,
          profileId: admission.selected.profileId,
          configDigest: admission.selected.configDigest,
          checkpoint: captured.kind === 'start-task' ? clone(entry.record.core.task) : null,
        });
      entry.record.operations.push(op);
      await write(entry);
      schedule(entry, op, admission);
      return success(receipt, 202);
    } catch (error) {
      return failure('blocked', error instanceof QuestionStoreError ? error.reasonCode.toUpperCase().replaceAll('-', '_') : 'STATE_UNAVAILABLE');
    } finally {
      admitting.delete(admissionId);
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
    ...createQuestionServiceReads(store, host, observe),
    async drain() {
      while (pending.size) await Promise.allSettled([...pending]);
    },
    async close() {
      closing = true;
      for (const controller of controllers.values()) controller.abort();
      while (pending.size) await Promise.allSettled([...pending]);
      await host.close();
    },
  };
  return Object.freeze(service);
}
