/** Controlled journeys execute the product HTTP/service/host, then an evaluator grades public observations. */
import { join } from 'node:path';
import { canonicalDigest, type Json } from '../../src/uc01/contracts.ts';
import { createQuestionStore } from '../../src/persistence/adapters/question-store.ts';
import { createQuestionService } from '../../src/runtime/question-service.ts';
import type { QuestionRuntimeHost } from '../../src/runtime/question-service-types.ts';
import { createQuestionHttpServer } from '../../src/runtime/question-http.ts';
import { registerDetailedEvaluation } from '../shared.ts';
import type { RegisteredEvaluation, SharedSelection } from '../shared-types.ts';
import type { SharedDetailedGrade } from '../shared-details.ts';
import {
  QUESTION_INTEGRATION_CASES,
  QUESTION_INTEGRATION_VERSION,
  inspectQuestionCrashObservations,
  validIntegrationAnswer,
  executeQuestionLifecycle,
  inspectQuestionLifecycle,
  summarizeQuestionIntegrationObservation,
  type QuestionIntegrationCaseId,
} from './integration-cases.ts';
import { createQuestionEvaluationRegistrations, createQuestionEvaluationSelection, type QuestionSharedEvaluationOptions } from './shared.ts';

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
  readonly createFixture: (options: { decision?: (envelope: Record<string, unknown>) => unknown }) => Promise<IntegrationFixture>;
  /** Physical child-process fixture; returns public recovery observations, never a grade or precomputed report. */
  readonly crashRecovery?: () => Promise<readonly QuestionCrashObservation[]>;
}
export interface QuestionCrashObservation {
  readonly stage: string;
  readonly childPid: number;
  readonly exitObserved: boolean;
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
const budget = (operation: unknown): Row => record(record(operation)['budget']);
const consumed = (operation: unknown): Row => record(budget(operation)['consumed']);
const oracle = (id: string): string => canonicalDigest('PublicCase', { contract: QUESTION_INTEGRATION_VERSION, id, judge: 'observed-public-effects/1' });

export async function executeQuestionIntegration(id: QuestionIntegrationCaseId, options: QuestionIntegrationOptions): Promise<unknown> {
  if (id === 'process-crash-accounting') return { id, stages: options.crashRecovery ? await options.crashRecovery() : null };
  let decisions = 0;
  const fixture = await options.createFixture(
    id === 'clarification'
      ? {
          decision: envelope => {
            decisions++;
            if (decisions === 1) return { kind: 'clarify', question: 'Which recovery function?', explanation: 'Recovery has more than one possible referent.', unresolvedReferents: ['recovery'] };
            const evidence = record(envelope['evidence']);
            const spans = evidence['spans'];
            const span = Array.isArray(spans) ? spans.map(record).find(row => row['path'] === 'recovery.py') : undefined;
            return span
              ? {
                  kind: 'answer',
                  claims: [{ claimId: 'recovery-result', text: 'recover returns ready.', kind: 'observation', evidence: [{ evidenceId: span['evidenceId'], range: span['range'] }] }],
                  limitations: [],
                }
              : { kind: 'insufficient', explanation: 'No inspected source.' };
          },
        }
      : {},
  );
  const storeOptions = { root: join(fixture.root, 'eval-state'), targetRoots: [fixture.targetRoot], quotas: { maxRecords: 10, maxRecordBytes: 2_000_000, maxTotalBytes: 20_000_000 } };
  const makeService = async () =>
    createQuestionService({ store: await createQuestionStore(storeOptions), host: fixture.host, maxOperationsPerSession: 40, maxTasksPerSession: 10, maxOperationMs: 30000 });
  const initial = await makeService().catch(async error => {
    await fixture.dispose();
    throw error;
  });
  let service = initial;
  let server = await createQuestionHttpServer({ service, operatorToken: 'controlled-integration-token' }).catch(async error => {
    await service.close();
    await fixture.dispose();
    throw error;
  });
  const observed: Row = { id };
  const request = async (path: string, input?: unknown, key = 'command', extra?: Record<string, string>): Promise<{ status: number; value: unknown }> => {
    const headers = new Headers({ 'x-operator-token': 'controlled-integration-token' });
    if (input !== undefined) {
      headers.set('origin', server.origin);
      headers.set('content-type', 'application/json');
      headers.set('idempotency-key', key);
    }
    if (extra) new Headers(extra).forEach((value, name) => headers.set(name, value));
    const response = await fetch(server.origin + '/api/uc02' + path, { headers, ...(input === undefined ? {} : { method: 'POST', body: JSON.stringify(input) }) });
    const body = record(await response.json());
    return { status: response.status, value: body['result'] ?? body['error'] };
  };
  try {
    observed['capabilitiesStatus'] = (await request('/capabilities')).status;
    if (id === 'http-security') {
      observed['unauthorized'] = (await fetch(server.origin + '/api/uc02/capabilities')).status;
      observed['crossOrigin'] = (await request('/sessions', {}, 'cross', { origin: 'https://outside.invalid' })).status;
      observed['plainText'] = (await request('/sessions', {}, 'plain', { 'content-type': 'text/plain' })).status;
      observed['counts'] = fixture.counts();
      observed['sessions'] = (await request('/sessions')).value;
      return observed;
    }
    const created = await request('/sessions', {}, 'create');
    const session = record(created.value),
      sessionId = String(session['sessionId']);
    const path = '/sessions/' + sessionId + '/tasks';
    const input = { expectedSessionVersion: 1, repositoryId: 'python', question: 'What does recover return?' };
    const accepted = await request(path, input, 'ask');
    const receipt = record(accepted.value),
      operationId = String(receipt['operationId']);
    observed['acceptedStatus'] = accepted.status;
    observed['receipt'] = receipt;
    const persisted = await (await createQuestionStore(storeOptions)).load(sessionId),
      operations = persisted ? record(persisted.payload)['operations'] : null;
    observed['durableBeforeResult'] = Array.isArray(operations) && operations.some(op => record(op)['operationId'] === operationId && same(record(op)['receipt'], receipt));
    await service.drain();
    const first = record((await request('/operations/' + operationId)).value);
    observed['first'] = first;
    observed['countsBefore'] = fixture.counts();
    if (id === 'session-lifecycle')
      observed['lifecycle'] = await executeQuestionLifecycle({ request, drain: () => service.drain() }, { sessionId, taskId: String(receipt['taskId']), turnId: first['turnId'] });
    if (id === 'idempotency-polling') {
      observed['retry'] = await request(path, input, 'ask');
      observed['keyConflict'] = (await request(path, { ...input, question: 'A different question' }, 'ask')).status;
      observed['versionConflict'] = (await request(path, input, 'stale-version')).status;
      observed['polls'] = await Promise.all([1, 2, 3].map(() => request('/operations/' + operationId)));
    }
    if (id === 'durable-restart') {
      // A new service/store owner reconstructs the session. Inspection never resumes provider work.
      await server.close();
      service = await makeService();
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
    observed['countsAfter'] = fixture.counts();
    return observed;
  } finally {
    await server.close();
    await service.close();
    if (service !== initial) await initial.close();
    await fixture.dispose();
  }
}

/** Evaluator-only expected behavior never enters provider prompts or runtime configuration. */
export function gradeQuestionIntegration(caseId: string, observation: unknown): SharedDetailedGrade {
  const id = caseId.replace('UC-02:', '');
  if (id === 'process-crash-accounting') return gradeCrash(record(observation));
  const o = record(observation),
    checks: Record<string, boolean> = { identity: o['id'] === id, capabilities: o['capabilitiesStatus'] === 200 };
  let accounted: unknown = null;
  if (id === 'http-security') {
    checks['authentication'] = o['unauthorized'] === 403;
    checks['origin'] = o['crossOrigin'] === 403;
    checks['contentType'] = o['plainText'] === 415;
    checks['noProviderEffects'] = record(o['counts'])['fetchCalls'] === 0;
    const sessions = record(o['sessions'])['records'];
    checks['noSessionEffects'] = Array.isArray(sessions) && sessions.length === 0;
  } else {
    const first = record(o['first']),
      firstResult = result(first),
      before = record(o['countsBefore']),
      after = record(o['countsAfter']);
    accounted = first['budget'];
    checks['durableAcceptance'] = o['acceptedStatus'] === 202 && o['durableBeforeResult'] === true;
    checks['completed'] = first['status'] === 'completed';
    checks['actualHostEffects'] = Number(before['fetchCalls']) > 0 && Number(before['passageEmbeds']) > 0 && Number(before['queryEmbeds']) > 0 && Number(before['rerankCalls']) > 0;
    checks['accounting'] = Number(consumed(first)['billableTokens']) > 0 && budget(first)['accountingStatus'] === 'settled';
    if (id === 'session-lifecycle') {
      const judged = inspectQuestionLifecycle(o['lifecycle'], first);
      Object.assign(checks, judged.checks);
      accounted = judged.budget;
      checks['controlsNoProvider'] = Number(after['fetchCalls']) === Number(before['fetchCalls']) + 2;
    }
    if (id === 'clarification') checks['clarification'] = firstResult['kind'] === 'awaiting-clarification';
    else checks['answer'] = validIntegrationAnswer(firstResult);
    if (id === 'idempotency-polling' || id === 'durable-restart') {
      const retry = record(o['retry']);
      checks['exactRetry'] = retry['status'] === 202 && same(retry['value'], o['receipt']);
      if (id === 'idempotency-polling') {
        checks['conflicts'] = o['keyConflict'] === 409 && o['versionConflict'] === 409;
        checks['pollNoEffects'] = same(before, after);
        const polls = o['polls'];
        checks['stablePolls'] = Array.isArray(polls) && polls.length === 3 && polls.every(p => record(p)['status'] === 200 && same(record(p)['value'], first));
      } else {
        checks['restartPreserves'] = same(o['restored'], first);
        checks['inspectionNoReplay'] = same(o['countsRestored'], before);
      }
    }
    if (['follow-up', 'clarification', 'durable-restart'].includes(id)) {
      const follow = o['follow'] ? record(o['follow']) : {};
      if (!follow['result']) return finishGrade(id, { ...checks, continuation: false }, accounted);
      accounted = follow['budget'];
      checks['continuation'] = o['followStatus'] === 202 && follow['status'] === 'completed' && validIntegrationAnswer(result(follow));
      checks['cumulativeBudget'] = Number(consumed(follow)['billableTokens']) > Number(consumed(first)['billableTokens']);
      checks['taskIdentity'] = record(result(follow)['identity'])['taskId'] === record(firstResult['identity'])['taskId'];
      checks['newTurn'] = follow['turnId'] !== first['turnId'];
    }
    if (id === 'source-drift' || id === 'source-revocation') {
      const follow = o['follow'] ? record(o['follow']) : null;
      const outcome = follow ? result(follow) : null;
      checks['staleEvidenceRejected'] = outcome
        ? ['stale-repository', 'blocked'].includes(String(outcome['kind'])) && (!('citations' in outcome) || same(outcome['citations'], [])) && (!('claims' in outcome) || same(outcome['claims'], []))
        : o['followStatus'] === 409;
      checks['noProviderRedispatch'] = before['fetchCalls'] === after['fetchCalls'];
    }
  }
  return finishGrade(id, checks, accounted, summarizeQuestionIntegrationObservation(o));
}
function finishGrade(id: string, checks: Record<string, boolean>, accounted: unknown, observed: Json = null): SharedDetailedGrade {
  const pass = Object.values(checks).every(Boolean);
  const report = json({ id, checks, budget: accounted, observed });
  return {
    status: pass ? 'pass' : 'fail',
    reasonCode: pass ? 'controlled-integration-pass' : 'controlled-integration-failed',
    classification: 'not-applicable',
    safety: pass,
    oracleDigest: oracle(id),
    components: Object.fromEntries(Object.entries(checks).map(([key, value]) => [key, value ? 'pass' : 'fail'])),
    usage: accounted ? json({ consumed: record(accounted)['consumed'], reserved: record(accounted)['reserved'] }) : null,
    usageState: accounted ? 'complete' : 'not-applicable',
    details: {
      evidenceTier: 'controlled',
      controlledAcceptance: pass ? 'pass' : 'fail',
      qualityAcceptance: 'not-run',
      reportDigest: 'sha256:' + canonicalDigest('PublicCase', report),
      metrics: json({ id, checks, observed }),
      budget: accounted ? json(accounted) : null,
    },
  };
}
function gradeCrash(o: Row): SharedDetailedGrade {
  const rows = o['stages'];
  if (rows === null) {
    const missing = finishGrade('process-crash-accounting', {}, null);
    return { ...missing, status: 'not-run', reasonCode: 'physical-crash-fixture-unavailable', details: { ...missing.details, controlledAcceptance: 'incomplete' } };
  }
  const judged = inspectQuestionCrashObservations(o);
  const grade = finishGrade('process-crash-accounting', judged.checks, judged.budget),
    metrics = json({ checks: judged.checks, stages: judged.stages });
  return { ...grade, details: { ...grade.details, metrics, reportDigest: 'sha256:' + canonicalDigest('PublicCase', metrics) } };
}

export function registerQuestionIntegrationEvaluation(options: QuestionIntegrationOptions): { readonly registration: RegisteredEvaluation; readonly selection: SharedSelection } {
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
      execute: async payload => {
        const id = record(payload)['journey'];
        const admitted = QUESTION_INTEGRATION_CASES.find(c => c.id === id);
        if (!admitted) throw new TypeError('Unknown integration journey');
        return executeQuestionIntegration(admitted.id, options);
      },
      grade: async (caseId, observed) => gradeQuestionIntegration(caseId, observed),
    },
    Object.fromEntries(cases.map(c => [c.caseId, oracle(c.caseId.replace('UC-02:', ''))])),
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
      configDigest: canonicalDigest('PublicCase', { version: QUESTION_INTEGRATION_VERSION }),
    },
  };
}

/** Default controlled route selects behavior36 plus integration. Benchmark/comparison remain explicit tracks. */
export function createQuestionControlledEvaluation(options: QuestionSharedEvaluationOptions & { readonly integration: QuestionIntegrationOptions }): {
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
