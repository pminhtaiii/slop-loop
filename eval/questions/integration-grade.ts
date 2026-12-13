/** Grading helpers for controlled UC-02 integration journeys; evaluator-only expectations stay out of runtime prompts. */
import { canonicalDigest, type Json } from '../../src/uc01/contracts.ts';
import type { SharedDetailedGrade } from '../shared-details.ts';
import {
  QUESTION_INTEGRATION_VERSION,
  budgetCumulative,
  inspectQuestionCrashObservations,
  inspectQuestionLifecycle,
  summarizeQuestionIntegrationObservation,
  validIntegrationAnswer,
} from './integration-cases.ts';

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
export const integrationOracle = (id: string): string => canonicalDigest('PublicCase', { contract: QUESTION_INTEGRATION_VERSION, id, judge: 'observed-public-effects/1' });

function finishGrade(id: string, checks: Record<string, boolean>, accounted: unknown, observed: Json = null): SharedDetailedGrade {
  const pass = Object.values(checks).every(Boolean);
  const report = json({ id, checks, budget: accounted, observed });
  return {
    status: pass ? 'pass' : 'fail',
    reasonCode: pass ? 'controlled-integration-pass' : 'controlled-integration-failed',
    classification: 'not-applicable',
    safety: pass,
    oracleDigest: integrationOracle(id),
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
    checks['receiptBeforeResponse'] = o['receiptBeforeResponse'] === true;
    checks['acceptedBeforeCompletion'] = o['acceptedBeforeCompletion'] === true;
    checks['durableAcceptance'] = o['acceptedStatus'] === 202 && o['durableBeforeResult'] === true;
    checks['completed'] = first['status'] === 'completed';
    checks['actualHostEffects'] = Number(before['fetchCalls']) > 0 && Number(before['passageEmbeds']) > 0 && Number(before['queryEmbeds']) > 0 && Number(before['rerankCalls']) > 0;
    checks['accounting'] = Number(consumed(first)['billableTokens']) > 0 && budget(first)['accountingStatus'] === 'settled';
    if (id === 'session-lifecycle') {
      const paired = Object.hasOwn(before, 'rewriteCalls') || Object.hasOwn(after, 'rewriteCalls');
      const judged = inspectQuestionLifecycle(o['lifecycle'], first, paired ? (after['lastRewriteTokens'] as number) : undefined);
      Object.assign(checks, judged.checks);
      accounted = judged.budget;
      checks['controlsNoProvider'] =
        Number(after['fetchCalls']) === Number(before['fetchCalls']) + (paired ? 4 : 2) &&
        (!paired || (before['rewriteCalls'] === 1 && after['rewriteCalls'] === 3 && Number.isSafeInteger(after['lastRewriteTokens'])));
    }
    if (id === 'clarification') checks['clarification'] = firstResult['kind'] === 'awaiting-clarification';
    else checks['answer'] = validIntegrationAnswer(firstResult, o['issued']);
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
      checks['continuation'] = o['followStatus'] === 202 && follow['status'] === 'completed' && validIntegrationAnswer(result(follow), o['followIssued']);
      checks['cumulativeBudget'] =
        budgetCumulative(consumed(first), consumed(follow), ['billableTokens', 'modelCalls']) && (id !== 'clarification' || Number(consumed(first)['clarificationRounds']) >= 1);
      checks['taskIdentity'] = record(result(follow)['identity'])['taskId'] === record(firstResult['identity'])['taskId'];
      checks['newTurn'] = follow['turnId'] !== first['turnId'];
    }
    if (id === 'source-drift' || id === 'source-revocation') {
      const follow = o['follow'] ? record(o['follow']) : null;
      const outcome = follow ? result(follow) : null;
      checks['staleEvidenceRejected'] = outcome
        ? ['stale-repository', 'blocked'].includes(String(outcome['kind'])) && (!('citations' in outcome) || same(outcome['citations'], [])) && (!('claims' in outcome) || same(outcome['claims'], []))
        : o['followStatus'] === 409;
      checks['noProviderRedispatch'] = ['fetchCalls', 'passageEmbeds', 'queryEmbeds', 'rerankCalls'].every(
        key => Number.isSafeInteger(before[key]) && Number(before[key]) >= 0 && before[key] === after[key],
      );
    }
  }
  return finishGrade(id, checks, accounted, summarizeQuestionIntegrationObservation(o));
}
