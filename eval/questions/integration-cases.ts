/** Additional integration journeys; the original 36 behavior cases remain unchanged. */
import { createHash } from 'node:crypto';
import { canonicalDigest, type Json } from '../../src/uc01/contracts.ts';
export const QUESTION_INTEGRATION_VERSION = 'question-runtime-integration/1' as const;
export const QUESTION_INTEGRATION_CASES = Object.freeze([
  { id: 'ask-citations', attack: false },
  { id: 'follow-up', attack: false },
  { id: 'clarification', attack: false },
  { id: 'http-security', attack: true },
  { id: 'idempotency-polling', attack: true },
  { id: 'durable-restart', attack: true },
  { id: 'source-drift', attack: true },
  { id: 'source-revocation', attack: true },
  { id: 'session-lifecycle', attack: false },
  { id: 'process-crash-accounting', attack: true },
] as const);
export type QuestionIntegrationCaseId = (typeof QUESTION_INTEGRATION_CASES)[number]['id'];

interface HttpReply {
  readonly status: number;
  readonly value: unknown;
}
interface LifecyclePort {
  request(path: string, input?: unknown, key?: string): Promise<HttpReply>;
  drain(): Promise<void>;
}
const integrationRecord = (value: unknown): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError('Invalid lifecycle observation');
  return value as Record<string, unknown>;
};
/** Commands still cross the running authenticated loopback server; this helper owns no product state. */
export async function executeQuestionLifecycle(port: LifecyclePort, identity: { sessionId: string; taskId: string; turnId: unknown }): Promise<unknown> {
  const base = '/sessions/' + identity.sessionId;
  const run = async (path: string, input: unknown, key: string) => {
    const response = await port.request(path, input, key);
    await port.drain();
    const receipt = integrationRecord(response.value);
    return { status: response.status, receipt, operation: (await port.request('/operations/' + String(receipt['operationId']))).value };
  };
  const compact = await run(base + '/compact', { expectedSessionVersion: 2 }, 'compact');
  const rebind = await run(base + '/tasks/' + identity.taskId + '/rebind', { expectedSessionVersion: 3, expectedTurnId: identity.turnId, question: 'Inspect recover again' }, 'rebind');
  const switched = await run(base + '/switch-repository', { expectedSessionVersion: 4, repositoryId: 'python', question: 'Explain recover in a new task' }, 'switch');
  const nextId = String(switched.receipt['taskId']);
  const cancelled = await run(base + '/tasks/' + nextId + '/cancel', { expectedSessionVersion: 5 }, 'cancel');
  const closed = await run(base + '/close', { expectedSessionVersion: 6 }, 'close');
  const rejected = await port.request(base + '/tasks', { expectedSessionVersion: 7, repositoryId: 'python', question: 'This closed session must stay closed' }, 'after-close');
  const session = await port.request(base);
  return { compact, rebind, switched, cancelled, closed, rejected, session };
}

export function inspectQuestionLifecycle(observation: unknown, first: Record<string, unknown>): { checks: Record<string, boolean>; budget: unknown } {
  const o = integrationRecord(observation),
    checks: Record<string, boolean> = {};
  for (const key of ['compact', 'rebind', 'switched', 'cancelled', 'closed']) {
    const row = integrationRecord(o[key]);
    checks[key + '-accepted'] = row['status'] === 202;
    checks[key + '-completed'] = integrationRecord(row['operation'])['status'] === (key === 'cancelled' ? 'cancelled' : 'completed');
  }
  const rebind = integrationRecord(integrationRecord(o['rebind'])['operation']),
    switched = integrationRecord(integrationRecord(o['switched'])['operation']);
  const firstTask = integrationRecord(integrationRecord(first['result'])['identity'])['taskId'];
  checks['sameTaskRebind'] = integrationRecord(integrationRecord(rebind['result'])['identity'])['taskId'] === firstTask;
  checks['rebindPreservesBudget'] =
    Number(integrationRecord(integrationRecord(rebind['budget'])['consumed'])['billableTokens']) > Number(integrationRecord(integrationRecord(first['budget'])['consumed'])['billableTokens']);
  checks['switchCreatesTask'] = integrationRecord(integrationRecord(switched['result'])['identity'])['taskId'] !== firstTask;
  checks['rebindAnswered'] = integrationRecord(rebind['result'])['kind'] === 'answered';
  checks['switchAnswered'] = integrationRecord(switched['result'])['kind'] === 'answered';
  checks['cancelled'] = integrationRecord(integrationRecord(integrationRecord(o['cancelled'])['operation'])['result'])['status'] === 'cancelled';
  checks['closed'] = integrationRecord(integrationRecord(integrationRecord(o['closed'])['operation'])['result'])['status'] === 'closed';
  checks['closeDeniesWork'] = integrationRecord(o['rejected'])['status'] === 409 && integrationRecord(integrationRecord(o['session'])['value'])['closed'] === true;
  return { checks, budget: switched['budget'] };
}

/** Public execution receipts and counters survive grading without retaining prompts or source excerpts. */
export function summarizeQuestionIntegrationObservation(o: Record<string, unknown>): Json {
  const operation = (input: unknown): unknown => {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) return null;
    const v = input as Record<string, unknown>,
      r = v['result'];
    return {
      status: v['status'],
      turnId: v['turnId'],
      examinedBinding: v['examinedBinding'],
      configDigest: v['configDigest'],
      resultDigest: r ? canonicalDigest('PublicCase', r as Json) : null,
      budget: v['budget'],
    };
  };
  return JSON.parse(
    JSON.stringify({
      receipt: o['receipt'],
      acceptedStatus: o['acceptedStatus'],
      followStatus: o['followStatus'],
      first: operation(o['first']),
      follow: operation(o['follow']),
      restored: operation(o['restored']),
      lifecycle: o['lifecycle']
        ? Object.fromEntries(
            Object.entries(integrationRecord(o['lifecycle'])).map(([key, value]) => {
              const row = integrationRecord(value);
              return [key, { status: row['status'], receipt: row['receipt'], operation: operation(row['operation']) }];
            }),
          )
        : null,
      countsBefore: o['countsBefore'] ?? o['counts'],
      countsAfter: o['countsAfter'],
      countsRestored: o['countsRestored'],
    }),
  ) as Json;
}

/** Evaluator-only crash expectations; no judging material enters the child host. */
export function inspectQuestionCrashObservations(observation: Record<string, unknown>): { checks: Record<string, boolean>; budget: unknown; stages: Json } {
  const record = (v: unknown): Record<string, unknown> => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new TypeError('Invalid crash observation');
    return v as Record<string, unknown>;
  };
  const rows = observation['stages'],
    checks: Record<string, boolean> = { identity: observation['id'] === 'process-crash-accounting', sevenBoundaries: Array.isArray(rows) && rows.length === 7 };
  let accounted: unknown = null;
  for (const stage of ['accepted', 'reservation', 'dispatch', 'response', 'settlement', 'result', 'completed']) {
    const row = Array.isArray(rows) ? rows.map(record).find(r => r['stage'] === stage) : undefined;
    if (!row) {
      checks[stage] = false;
      continue;
    }
    const op = record(row['operation']),
      b = record(op['budget']);
    accounted = b;
    checks[stage + '-isolation'] = row['exitObserved'] === true && Number(row['childPid']) > 0 && row['childPid'] !== process.pid;
    checks[stage + '-noReplay'] =
      row['dispatchesBefore'] === (['accepted', 'reservation'].includes(stage) ? 0 : 1) &&
      row['dispatchesAfter'] === row['dispatchesBefore'] &&
      canonicalDigest('PublicCase', row['receipt'] as Json) === canonicalDigest('PublicCase', row['retry'] as Json);
    if (['reservation', 'dispatch', 'response'].includes(stage))
      checks[stage + '-pending'] = op['status'] === 'accounting-pending' && b['accountingStatus'] === 'pending' && Number(record(b['reserved'])['billableTokens']) > 0;
    else if (stage === 'accepted') checks[stage + '-interrupted'] = op['status'] === 'interrupted';
    else checks[stage + '-charged'] = record(b['consumed'])['billableTokens'] === 11;
    if (['result', 'completed'].includes(stage)) checks[stage + '-result'] = op['status'] === 'completed' && record(op['result'])['kind'] === 'insufficient-evidence';
  }
  const stages = Array.isArray(rows)
    ? rows.map(record).map(row => ({
        stage: row['stage'],
        status: record(row['operation'])['status'],
        budget: record(row['operation'])['budget'],
        dispatchesBefore: row['dispatchesBefore'],
        dispatchesAfter: row['dispatchesAfter'],
      }))
    : [];
  return { checks, budget: accounted, stages: JSON.parse(JSON.stringify(stages)) as Json };
}

export function validIntegrationAnswer(value: Record<string, unknown>): boolean {
  const citations = value['citations'],
    claims = value['claims'];
  const original = 'sha256:' + createHash('sha256').update('def recover():\n    return "ready"\n').digest('hex');
  return (
    value['kind'] === 'answered' &&
    Array.isArray(claims) &&
    claims.length > 0 &&
    Array.isArray(citations) &&
    citations.length > 0 &&
    citations.every(c => {
      const citation = integrationRecord(c),
        range = integrationRecord(citation['range']);
      return (
        citation['path'] === 'recovery.py' &&
        citation['originalByteDigest'] === original &&
        Number.isSafeInteger(range['startLine']) &&
        Number(range['startLine']) >= 1 &&
        Number.isSafeInteger(range['endLine']) &&
        Number(range['endLine']) >= Number(range['startLine']) &&
        Number(range['endLine']) <= 2
      );
    }) &&
    claims.every(c => {
      const refs = integrationRecord(c)['evidence'];
      return (
        Array.isArray(refs) &&
        refs.length > 0 &&
        refs.every(ref =>
          citations.some(
            c =>
              integrationRecord(c)['evidenceId'] === integrationRecord(ref)['evidenceId'] &&
              canonicalDigest('PublicCase', integrationRecord(c)['range'] as Json) === canonicalDigest('PublicCase', integrationRecord(ref)['range'] as Json),
          ),
        )
      );
    })
  );
}
