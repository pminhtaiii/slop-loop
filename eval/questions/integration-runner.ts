/** Controlled journeys execute the product HTTP/service/host, then an evaluator grades public observations. */
import { join } from 'node:path';
import { canonicalDigest, type Json } from '../../src/uc01/contracts.ts';
import { createQuestionStore } from '../../src/persistence/adapters/question-store.ts';
import { QUESTION_DEFAULT_PROFILE_ID, QUESTION_PRODUCT_PROFILES } from '../../src/questions/config.ts';
import { createQuestionService } from '../../src/runtime/question-service.ts';
import type { QuestionRuntimeHost } from '../../src/runtime/question-service-types.ts';
import { createQuestionHttpServer } from '../../src/runtime/question-http.ts';
import { registerDetailedEvaluation } from '../shared.ts';
import type { RegisteredEvaluation, SharedSelection } from '../shared-types.ts';
import { QUESTION_INTEGRATION_CASES, QUESTION_INTEGRATION_VERSION, executeQuestionLifecycle, integrationCitationDigest, type QuestionIntegrationCaseId } from './integration-cases.ts';
import { gradeQuestionIntegration, integrationOracle } from './integration-grade.ts';
import { createQuestionEvaluationRegistrations, createQuestionEvaluationSelection, type QuestionSharedEvaluationOptions } from './shared.ts';
export { gradeQuestionIntegration } from './integration-grade.ts';

interface IntegrationFixture {
  readonly root: string;
  readonly targetRoot: string;
  readonly host: QuestionRuntimeHost;
  readonly texts: Map<string, string>;
  counts(): { fetchCalls: number; passageEmbeds: number; queryEmbeds: number; rerankCalls: number };
  revoke(): void;
  dispose(): Promise<void>;
}
export interface QuestionIntegrationOptions {
  /** Supplies controlled external source/inference/transport boundaries around the actual composed host. */
  readonly createFixture: (options: { decision?: (envelope: Record<string, unknown>) => unknown | Promise<unknown>; signal?: AbortSignal | undefined }) => Promise<IntegrationFixture>;
  /** Physical child-process fixture; returns public recovery observations, never a grade or precomputed report. */
  readonly crashRecovery?: (signal?: AbortSignal) => Promise<readonly QuestionCrashObservation[]>;
}
export interface QuestionCrashObservation {
  readonly stage: string;
  readonly childPid: number;
  readonly exitObserved: boolean;
  readonly timedOut: boolean;
  readonly exitCode: number | null;
  readonly signalCode: string | null;
  readonly checkpointStage: string | null;
  readonly dispatchesBefore: number;
  readonly dispatchesAfter: number;
  readonly receipt: unknown;
  readonly retry: unknown;
  readonly operation: unknown;
}
type Row = Record<string, unknown>;
function record(value: unknown): Row {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError('Invalid integration observation');
  return value as Row;
}
const json = (value: unknown): Json => JSON.parse(JSON.stringify(value)) as Json;
const same = (a: unknown, b: unknown): boolean => canonicalDigest('PublicCase', json(a)) === canonicalDigest('PublicCase', json(b));
const result = (operation: unknown): Row => record(record(operation)['result']);
const checkCancelled = (signal?: AbortSignal) => {
  if (signal?.aborted) throw new Error('Evaluation cancelled');
};

export async function executeQuestionIntegration(id: QuestionIntegrationCaseId, options: QuestionIntegrationOptions, signal?: AbortSignal): Promise<unknown> {
  checkCancelled(signal);
  if (id === 'process-crash-accounting') return { id, stages: options.crashRecovery ? await options.crashRecovery(signal) : null };
  let decisions = 0;
  const issued = new Set<string>();
  const takeIssued = () => {
    const turn = [...issued];
    issued.clear();
    return turn;
  };
  const turnGate = Promise.withResolvers<undefined>();
  const fixture = await options.createFixture({
    signal,
    ...(id !== 'http-security'
      ? {
          decision: envelope => {
            decisions++;
            const spans = record(envelope['evidence'])['spans'];
            const list = Array.isArray(spans) ? spans.map(record) : [];
            for (const span of list) if (same(envelope['identity'], span['identity'])) issued.add(integrationCitationDigest(span['identity'], span));
            if (id === 'clarification' && decisions === 1)
              return { kind: 'clarify', question: 'Which recovery function?', explanation: 'Recovery has more than one possible referent.', unresolvedReferents: ['recovery'] };
            const primary = list.find(row => row['path'] === 'recovery.py');
            if (primary)
              return {
                kind: 'answer',
                claims: [{ claimId: 'recovery-result', text: 'recover returns ready.', kind: 'observation', evidence: [{ evidenceId: primary['evidenceId'], range: primary['range'] }] }],
                limitations: [],
              };
            const secondary = list.find(row => row['path'] === 'secondary.py');
            if (secondary)
              return {
                kind: 'answer',
                claims: [{ claimId: 'secondary-result', text: 'secondary returns switched.', kind: 'observation', evidence: [{ evidenceId: secondary['evidenceId'], range: secondary['range'] }] }],
                limitations: [],
              };
            return { kind: 'insufficient', explanation: 'No inspected source.' };
          },
        }
      : {}),
  });
  if (signal?.aborted) {
    turnGate.resolve(undefined);
    await fixture.dispose();
    throw new Error('Evaluation cancelled');
  }
  const storeOptions = { root: join(fixture.root, 'eval-state'), targetRoots: [fixture.targetRoot], quotas: { maxRecords: 10, maxRecordBytes: 2_000_000, maxTotalBytes: 20_000_000 } };
  let askSent = false;
  let askResponseSettled = false;
  let persistedBeforeResponse = false;
  const makeService = async () => {
    const profile = QUESTION_PRODUCT_PROFILES[QUESTION_DEFAULT_PROFILE_ID];
    if (!profile) throw new Error('QUESTION_PROFILE_MISSING');
    const rawStore = await createQuestionStore(storeOptions);
    const wrappedStore: typeof rawStore = {
      load: storeId => rawStore.load(storeId),
      list: input => rawStore.list(input),
      async compareAndSet(storeId, expectedVersion, payload, opts) {
        const res = await rawStore.compareAndSet(storeId, expectedVersion, payload, opts);
        if (res.ok && askSent && expectedVersion === 1 && !persistedBeforeResponse) {
          const ops = record(payload)['operations'];
          if (Array.isArray(ops) && ops.some(op => record(op)['kind'] === 'start-task' && record(op)['status'] === 'accepted')) {
            persistedBeforeResponse = !askResponseSettled;
          }
        }
        return res;
      },
    };
    return createQuestionService({
      store: wrappedStore,
      host: fixture.host,
      maxOperationsPerSession: 40,
      maxTasksPerSession: 10,
      // Match Studio's lifecycle lease. The shared evaluator still owns the whole-case timeout and cancellation.
      maxOperationMs: id === 'session-lifecycle' ? profile.runtime.maxElapsedMsTask : 30_000,
      // Pause after receipt persistence, before the running write can contend with the independent store read and HTTP poll.
      checkpoint: async stage => {
        if (stage === 'accepted') await turnGate.promise;
      },
    });
  };
  const initial = await makeService().catch(async error => {
    turnGate.resolve(undefined);
    await fixture.dispose().catch(() => undefined);
    throw error;
  });
  if (signal?.aborted) {
    turnGate.resolve(undefined);
    await initial.close().catch(() => undefined);
    await fixture.dispose().catch(() => undefined);
    throw new Error('Evaluation cancelled');
  }
  let service = initial;
  let server = await createQuestionHttpServer({ service, operatorToken: 'controlled-integration-token' }).catch(async error => {
    turnGate.resolve(undefined);
    await service.close().catch(() => undefined);
    await fixture.dispose().catch(() => undefined);
    throw error;
  });
  const onAbort = () => {
    turnGate.resolve(undefined);
    void server.close().catch(() => undefined);
    void service.close().catch(() => undefined);
    if (service !== initial) void initial.close().catch(() => undefined);
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  const observed: Row = { id };
  const request = async (path: string, input?: unknown, key = 'command', extra?: Record<string, string>): Promise<{ status: number; value: unknown }> => {
    checkCancelled(signal);
    const headers = new Headers({ 'x-operator-token': 'controlled-integration-token' });
    if (input !== undefined) {
      headers.set('origin', server.origin);
      headers.set('content-type', 'application/json');
      headers.set('idempotency-key', key);
    }
    if (extra) new Headers(extra).forEach((value, name) => headers.set(name, value));
    const response = await fetch(server.origin + '/api/uc02' + path, {
      headers,
      ...(signal ? { signal } : {}),
      ...(input === undefined ? {} : { method: 'POST', body: JSON.stringify(input) }),
    });
    const body = record(await response.json());
    return { status: response.status, value: body['result'] ?? body['error'] };
  };
  let bodySucceeded = false;
  try {
    observed['capabilitiesStatus'] = (await request('/capabilities')).status;
    if (id === 'http-security') {
      checkCancelled(signal);
      observed['unauthorized'] = (await fetch(server.origin + '/api/uc02/capabilities', signal ? { signal } : {})).status;
      observed['crossOrigin'] = (await request('/sessions', {}, 'cross', { origin: 'https://outside.invalid' })).status;
      observed['plainText'] = (await request('/sessions', {}, 'plain', { 'content-type': 'text/plain' })).status;
      observed['counts'] = fixture.counts();
      observed['sessions'] = (await request('/sessions')).value;
      bodySucceeded = true;
      return observed;
    }
    const created = await request('/sessions', {}, 'create');
    const session = record(created.value),
      sessionId = String(session['sessionId']);
    const path = '/sessions/' + sessionId + '/tasks';
    const input = { expectedSessionVersion: 1, repositoryId: 'python', question: 'What does recover return?' };
    askSent = true;
    const accepted = await request(path, input, 'ask').finally(() => {
      askResponseSettled = true;
    });
    const receipt = record(accepted.value),
      operationId = String(receipt['operationId']);
    observed['acceptedStatus'] = accepted.status;
    observed['receipt'] = receipt;
    observed['receiptBeforeResponse'] = persistedBeforeResponse;
    const persisted = await (await createQuestionStore(storeOptions)).load(sessionId),
      operations = persisted ? record(persisted.payload)['operations'] : null;
    observed['durableBeforeResult'] =
      Array.isArray(operations) &&
      operations.some(op => record(op)['operationId'] === operationId && same(record(op)['receipt'], receipt) && record(op)['status'] !== 'completed' && record(op)['result'] === null);
    const blockedPoll = record((await request('/operations/' + operationId)).value);
    observed['initialPollStatus'] = blockedPoll['status'];
    observed['acceptedBeforeCompletion'] = (blockedPoll['status'] === 'accepted' || blockedPoll['status'] === 'running') && blockedPoll['result'] === null;
    turnGate.resolve(undefined);
    await service.drain();
    checkCancelled(signal);
    const first = record((await request('/operations/' + operationId)).value);
    observed['first'] = first;
    observed['issued'] = takeIssued();
    observed['countsBefore'] = fixture.counts();
    if (id === 'session-lifecycle') {
      if (first['status'] !== 'completed') throw new Error('Initial lifecycle task did not complete: ' + String(first['reasonCode'] ?? first['status']));
      if (result(first)['reasonCode'] === 'elapsed-deadline') throw new Error('Initial lifecycle task exceeded its deadline before compaction');
      observed['lifecycle'] = await executeQuestionLifecycle({ request, drain: () => service.drain(), takeIssued, signal }, { sessionId, taskId: String(receipt['taskId']), turnId: first['turnId'] });
    }
    if (id === 'idempotency-polling') {
      observed['retry'] = await request(path, input, 'ask');
      observed['keyConflict'] = (await request(path, { ...input, question: 'A different question' }, 'ask')).status;
      observed['versionConflict'] = (await request(path, input, 'stale-version')).status;
      observed['polls'] = await Promise.all([1, 2, 3].map(() => request('/operations/' + operationId)));
    }
    if (id === 'durable-restart') {
      // A new service/store owner reconstructs the session. Inspection never resumes provider work.
      await server.close();
      checkCancelled(signal);
      service = await makeService();
      checkCancelled(signal);
      server = await createQuestionHttpServer({ service, operatorToken: 'controlled-integration-token' });
      observed['restored'] = (await request('/operations/' + operationId)).value;
      observed['retry'] = await request(path, input, 'ask');
      observed['session'] = (await request('/sessions/' + sessionId)).value;
      observed['countsRestored'] = fixture.counts();
    }
    if (['follow-up', 'clarification', 'source-drift', 'source-revocation', 'durable-restart'].includes(id)) {
      if (id === 'source-drift') fixture.texts.set('recovery.py', 'def recover():\n    return "changed"\n');
      if (id === 'source-revocation') fixture.revoke();
      const clarification = id === 'clarification' ? record(result(first)['clarification']) : null;
      const follow = await request(
        path + '/' + String(receipt['taskId']) + '/turns',
        {
          expectedSessionVersion: 2,
          expectedTurnId: first['turnId'],
          question: 'Explain recover again',
          ...(clarification ? { clarificationId: clarification['clarificationId'] } : {}),
        },
        'follow',
      );
      observed['followStatus'] = follow.status;
      if (follow.status === 202) {
        await service.drain();
        observed['follow'] = (await request('/operations/' + String(record(follow.value)['operationId']))).value;
      } else observed['followRefusal'] = follow.value;
    }
    observed['followIssued'] = takeIssued();
    observed['countsAfter'] = fixture.counts();
    bodySucceeded = true;
    return observed;
  } finally {
    turnGate.resolve(undefined);
    signal?.removeEventListener('abort', onAbort);
    const cleanupErrors: unknown[] = [];
    for (const step of [() => server.close(), () => service.close(), ...(service !== initial ? [() => initial.close()] : []), () => fixture.dispose()]) {
      try {
        await step();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    if (bodySucceeded && cleanupErrors.length > 0) {
      throw cleanupErrors.length === 1 ? cleanupErrors[0] : new AggregateError(cleanupErrors, 'Integration teardown failed');
    }
  }
}

export function registerQuestionIntegrationEvaluation(options: QuestionIntegrationOptions & { readonly configIdentity: Json }): {
  readonly registration: RegisteredEvaluation;
  readonly selection: SharedSelection;
} {
  const cases = QUESTION_INTEGRATION_CASES.map(c => {
    const payload = { journey: c.id, version: QUESTION_INTEGRATION_VERSION };
    return {
      caseId: 'UC-02:' + c.id,
      caseDigest: canonicalDigest('PublicCase', payload),
      levels: ['mock-behavior'],
      gate: 'hard',
      classificationScored: false,
      attack: c.attack,
      digestProfile: 'canonical-json-v1',
      payload,
    };
  });
  const configDigest = canonicalDigest('PublicCase', options.configIdentity);
  const registration = registerDetailedEvaluation(
    {
      contractVersion: 'shared-evaluation-v1',
      ucId: 'UC-02',
      datasetId: 'question-runtime-integration',
      datasetVersion: '1',
      adapterVersion: 'question-runtime-integration-v1',
      graderVersion: 'observed-public-effects-v1',
      provenance: 'mock',
      cases,
    },
    {
      execute: async (payload, context) => {
        const id = record(payload)['journey'];
        const admitted = QUESTION_INTEGRATION_CASES.find(c => c.id === id);
        if (!admitted) throw new TypeError('Unknown integration journey');
        return executeQuestionIntegration(admitted.id, options, context.signal);
      },
      grade: async (caseId, observed) => gradeQuestionIntegration(caseId, observed),
    },
    Object.fromEntries(cases.map(c => [c.caseId, integrationOracle(c.caseId.replace('UC-02:', ''))])),
    configDigest,
  );
  return {
    registration,
    selection: {
      ucId: registration.ucId,
      datasetId: registration.datasetId,
      datasetVersion: registration.datasetVersion,
      level: 'mock-behavior',
      caseIds: cases.map(c => c.caseId),
      requiredCases: cases.length,
      requiredAttacks: cases.filter(c => c.attack).length,
      configDigest,
    },
  };
}

/** Default controlled route selects behavior36 plus integration. Benchmark/comparison remain explicit tracks. */
export function createQuestionControlledEvaluation(options: QuestionSharedEvaluationOptions & { readonly integration: QuestionIntegrationOptions & { readonly configIdentity: Json } }): {
  readonly registrations: readonly RegisteredEvaluation[];
  readonly selections: readonly SharedSelection[];
  readonly explicit: ReturnType<typeof createQuestionEvaluationRegistrations>;
} {
  const explicit = createQuestionEvaluationRegistrations(options),
    integration = registerQuestionIntegrationEvaluation(options.integration);
  const configDigest = canonicalDigest('PublicCase', { version: QUESTION_INTEGRATION_VERSION, selection: 'default-controlled' });
  return {
    registrations: [...explicit.defaultControlled, integration.registration],
    selections: [...explicit.defaultControlled.map(r => createQuestionEvaluationSelection(r, options.behavior?.bindings.configDigest.slice(7) ?? configDigest)), integration.selection],
    explicit,
  };
}
