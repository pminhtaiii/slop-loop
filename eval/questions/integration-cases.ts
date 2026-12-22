/** Additional integration journeys; the original 36 behavior cases remain unchanged. */
import { createHash } from 'node:crypto';
import { canonicalDigest, type Json } from '../../src/uc01/contracts.ts';
import { COUNTER_KEYS } from '../../src/questions/budget-ledger-counters.ts';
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
  takeIssued(): readonly string[];
  readonly signal?: AbortSignal | undefined;
}
const integrationRecord = (value: unknown): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new TypeError('Invalid lifecycle observation');
  return value as Record<string, unknown>;
};
export function budgetCumulative(before: Record<string, unknown>, after: Record<string, unknown>, increased: readonly string[]): boolean {
  return (
    COUNTER_KEYS.every(key => Number.isSafeInteger(before[key]) && Number.isSafeInteger(after[key]) && Number(after[key]) >= Number(before[key])) &&
    increased.every(key => Number(after[key]) > Number(before[key]))
  );
}
/** Commands still cross the running authenticated loopback server; this helper owns no product state. */
export async function executeQuestionLifecycle(port: LifecyclePort, identity: { sessionId: string; taskId: string; turnId: unknown }): Promise<unknown> {
  const base = '/sessions/' + identity.sessionId;
  const run = async (path: string, input: unknown, key: string) => {
    if (port.signal?.aborted) throw new Error('Evaluation cancelled');
    const response = await port.request(path, input, key);
    if (port.signal?.aborted) throw new Error('Evaluation cancelled');
    await port.drain();
    const receipt = integrationRecord(response.value);
    return { status: response.status, receipt, issued: port.takeIssued(), operation: (await port.request('/operations/' + String(receipt['operationId']))).value };
  };
  const compact = await run(base + '/compact', { expectedSessionVersion: 2 }, 'compact');
  const rebind = await run(base + '/tasks/' + identity.taskId + '/rebind', { expectedSessionVersion: 3, expectedTurnId: identity.turnId, question: 'Inspect recover again' }, 'rebind');
  const switched = await run(base + '/switch-repository', { expectedSessionVersion: 4, repositoryId: 'python-secondary', question: 'Explain secondary in a new task' }, 'switch');
  const nextId = String(switched.receipt['taskId']);
  const cancelled = await run(base + '/tasks/' + nextId + '/cancel', { expectedSessionVersion: 5 }, 'cancel');
  const closed = await run(base + '/close', { expectedSessionVersion: 6 }, 'close');
  const rejected = await port.request(base + '/tasks', { expectedSessionVersion: 7, repositoryId: 'python', question: 'This closed session must stay closed' }, 'after-close');
  const session = await port.request(base);
  return { compact, rebind, switched, cancelled, closed, rejected, session };
}

export function inspectQuestionLifecycle(observation: unknown, first: Record<string, unknown>, rewriteTokens?: number): { checks: Record<string, boolean>; budget: unknown } {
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
  const firstBinding = integrationRecord(first['examinedBinding'])['repositoryId'];
  const switchBinding = integrationRecord(switched['examinedBinding'])['repositoryId'];
  const switchResult = integrationRecord(switched['result']);
  const switchResultBinding = integrationRecord(integrationRecord(switchResult['identity'])['binding'])['repositoryId'];
  checks['sameTaskRebind'] = integrationRecord(integrationRecord(rebind['result'])['identity'])['taskId'] === firstTask;
  checks['rebindPreservesBudget'] = budgetCumulative(integrationRecord(integrationRecord(first['budget'])['consumed']), integrationRecord(integrationRecord(rebind['budget'])['consumed']), [
    'billableTokens',
    'modelCalls',
    'summaryOperations',
    'conversationBytes',
  ]);
  const switchBudget = integrationRecord(switched['budget']),
    switchConsumed = integrationRecord(switchBudget['consumed']),
    switchReserved = integrationRecord(switchBudget['reserved']),
    switchUsage = integrationRecord(switchResult['usage']);
  checks['switchCreatesTask'] = switchResult['identity'] ? integrationRecord(switchResult['identity'])['taskId'] !== firstTask : false;
  checks['switchChangesRepository'] = firstBinding === 'python' && switchBinding === 'python-secondary' && switchResultBinding === 'python-secondary';
  checks['switchAccounting'] =
    switchBudget['accountingStatus'] === 'settled' &&
    COUNTER_KEYS.every(key => switchReserved[key] === 0 && Number.isSafeInteger(switchConsumed[key]) && Number(switchConsumed[key]) >= 0) &&
    switchUsage['status'] === 'complete' &&
    switchConsumed['modelCalls'] === (rewriteTokens === undefined ? 1 : 2) &&
    (rewriteTokens === undefined || (Number.isSafeInteger(rewriteTokens) && rewriteTokens > 0)) &&
    Number(switchConsumed['billableTokens']) > 0 &&
    switchConsumed['billableTokens'] === Number(switchUsage['inputTokens']) + Number(switchUsage['outputTokens']) + (rewriteTokens ?? 0) &&
    switchConsumed['summaryOperations'] === 0;
  checks['rebindAnswered'] = validIntegrationAnswer(integrationRecord(rebind['result']), integrationRecord(o['rebind'])['issued'], 'recovery.py');
  checks['switchAnswered'] = validIntegrationAnswer(switchResult, integrationRecord(o['switched'])['issued'], 'secondary.py');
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
    checks[stage + '-isolation'] =
      row['exitObserved'] === true &&
      row['timedOut'] === false &&
      row['checkpointStage'] === stage &&
      (row['signalCode'] === 'SIGKILL' || (typeof row['exitCode'] === 'number' && row['exitCode'] !== 0)) &&
      Number(row['childPid']) > 0 &&
      row['childPid'] !== process.pid;
    checks[stage + '-noReplay'] =
      row['dispatchesBefore'] === (['accepted', 'reservation'].includes(stage) ? 0 : 1) &&
      row['dispatchesAfter'] === row['dispatchesBefore'] &&
      canonicalDigest('PublicCase', row['receipt'] as Json) === canonicalDigest('PublicCase', row['retry'] as Json);
    const noHold = b['accountingStatus'] === 'settled' && COUNTER_KEYS.every(k => record(b['reserved'])[k] === 0);
    if (['reservation', 'dispatch', 'response'].includes(stage))
      checks[stage + '-pending'] =
        op['status'] === 'accounting-pending' && b['accountingStatus'] === 'pending' && Number(record(b['reserved'])['billableTokens']) > 0 && record(b['consumed'])['billableTokens'] === 0;
    else if (stage === 'accepted') checks[stage + '-interrupted'] = op['status'] === 'interrupted' && noHold && record(b['consumed'])['billableTokens'] === 0;
    else checks[stage + '-charged'] = record(b['consumed'])['billableTokens'] === 11 && noHold;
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

const EXPECTED_BODIES: Readonly<Record<'recovery.py' | 'secondary.py', string>> = {
  'recovery.py': 'def recover():\n    return "ready"\n',
  'secondary.py': 'def secondary():\n    return "switched"\n',
};

/** Retain only a fingerprint of the issued citation and its full turn/revision identity. */
export function integrationCitationDigest(identity: unknown, span: Record<string, unknown>): string {
  return canonicalDigest('PublicCase', [identity, span['evidenceId'], span['range'], span['path'], span['originalByteDigest'], span['excerptDigest']] as Json);
}

export function validIntegrationAnswer(value: Record<string, unknown>, issued: unknown, expectedPath: 'recovery.py' | 'secondary.py' = 'recovery.py'): boolean {
  const citations = value['citations'],
    claims = value['claims'];
  const original = 'sha256:' + createHash('sha256').update(EXPECTED_BODIES[expectedPath]).digest('hex');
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
        typeof citation['evidenceId'] === 'string' &&
        citation['evidenceId'].trim().length > 0 &&
        citation['path'] === expectedPath &&
        typeof citation['excerptDigest'] === 'string' &&
        Array.isArray(issued) &&
        issued.includes(integrationCitationDigest(value['identity'], citation)) &&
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
        refs.every(ref => {
          const r = integrationRecord(ref);
          const refId = r['evidenceId'];
          return (
            typeof refId === 'string' &&
            refId.trim().length > 0 &&
            citations.some(
              c => integrationRecord(c)['evidenceId'] === refId && canonicalDigest('PublicCase', integrationRecord(c)['range'] as Json) === canonicalDigest('PublicCase', r['range'] as Json),
            )
          );
        })
      );
    })
  );
}
