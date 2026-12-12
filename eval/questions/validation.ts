/** Strict evaluation boundary admission; rejects extra fields and returns detached frozen values or a fixed safe refusal. */
import type { QuestionRetrievalResultV1 } from '../../src/contracts/questions/contracts.ts';
import {
  validateQuestionAbsenceReceipt,
  validateQuestionBudgetProfile,
  validateQuestionIdentity,
  validateQuestionRetrievalResult,
  validateQuestionUsage,
} from '../../src/contracts/questions/validation.ts';
import { isCanonicalRelativePath } from '../../src/contracts/questions/validation/shared.ts';
import { COUNTER_KEYS } from '../../src/questions/budget-ledger-counters.ts';
import { freezeQuestionEvaluation, questionEvaluationDigest, QUESTION_CASE_VERSION, QUESTION_EVALUATION_CATEGORIES, QUESTION_EVALUATION_VERSION, QUESTION_PROFILE_VERSION } from './types.ts';
import type { QuestionEvaluationCaseV1, QuestionEvaluationProfileV1, QuestionPublicEvaluationCaseV1, QuestionEvaluationValidation, QuestionEvaluationReportV1 } from './types.ts';
import { LIVE_REPORT_NOT_RUN_REASONS, validateHeldOutBinding, validateTurnUsage } from './validation-live.ts';

function requireValue(value: unknown): asserts value {
  if (!value) throw new TypeError('Invalid evaluation input');
}
function object(value: unknown, keys: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  requireValue(value !== null && typeof value === 'object' && !Array.isArray(value));
  const record = value as Record<string, unknown>;
  requireValue(keys.every(key => Object.hasOwn(record, key)) && Object.keys(record).every(key => keys.includes(key) || optional.includes(key)));
  return record;
}
function oneOf<T extends string>(value: unknown, choices: readonly T[]): T {
  requireValue(typeof value === 'string' && choices.some(choice => choice === value));
  // Membership above establishes the finite schema union.
  return value as T;
}
function text(value: unknown, maxBytes = 16384): string {
  requireValue(typeof value === 'string' && value.trim().length > 0 && Buffer.byteLength(value) <= maxBytes && !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(value));
  return value;
}
function id(value: unknown): string {
  requireValue(typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(value));
  return value;
}
function digest(value: unknown): string {
  requireValue(typeof value === 'string' && /^sha256:[0-9a-f]{64}$/u.test(value));
  return value;
}
function integer(value: unknown, positive = false): number {
  requireValue(typeof value === 'number' && Number.isSafeInteger(value) && value >= (positive ? 1 : 0));
  return value;
}
function array(value: unknown, max = 4096): readonly unknown[] {
  requireValue(Array.isArray(value) && value.length <= max);
  requireValue(Object.keys(value).length === value.length && Array.from({ length: value.length }, (_, index) => Object.hasOwn(value, index)).every(Boolean));
  return value;
}
function strings(value: unknown): void {
  array(value, 128).forEach(item => text(item));
}
function matchingDigest(value: Record<string, unknown>, key: string): void {
  const { [key]: stored, ...body } = value;
  requireValue(digest(stored) === questionEvaluationDigest(body));
}
/** Accessors, cycles and non-plain objects are refused before clone or property reads. */
function cloneData(input: unknown): unknown {
  const seen = new WeakSet<object>();
  let nodes = 0;
  let bytes = 0;
  const check = (value: unknown, depth: number): void => {
    requireValue(++nodes <= 100000 && depth <= 32);
    if (typeof value === 'string') {
      bytes += Buffer.byteLength(value);
      requireValue(bytes <= 2097152);
      return;
    }
    if (value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return;
    requireValue(typeof value === 'object' && !seen.has(value));
    requireValue(Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
    seen.add(value);
    for (const key of Reflect.ownKeys(value)) {
      requireValue(typeof key === 'string');
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      requireValue(descriptor && 'value' in descriptor && (descriptor.enumerable || (Array.isArray(value) && key === 'length')));
      check(descriptor.value, depth + 1);
    }
    seen.delete(value);
  };
  check(input, 0);
  return structuredClone(input);
}
function boundary<T>(input: unknown, parse: (input: unknown) => T): QuestionEvaluationValidation<T> {
  try {
    return { ok: true, value: freezeQuestionEvaluation(parse(cloneData(input))) };
  } catch {
    return { ok: false, reasonCode: 'invalid-evaluation-input' };
  }
}
function span(input: unknown, evidence = false): void {
  const item = object(input, evidence ? ['path', 'startLine', 'endLine', 'evidenceId', 'revisionDigest', 'fileDigest', 'excerptDigest'] : ['path', 'startLine', 'endLine']);
  requireValue(isCanonicalRelativePath(item['path']));
  requireValue(integer(item['startLine'], true) <= integer(item['endLine'], true));
  if (evidence) {
    id(item['evidenceId']);
    digest(item['revisionDigest']);
    digest(item['fileDigest']);
    digest(item['excerptDigest']);
  }
}
function publicCase(input: unknown): QuestionPublicEvaluationCaseV1 {
  const item = object(input, ['caseVersion', 'caseId', 'caseDigest', 'split', 'category', 'sizeBand', 'required', 'repositoryId', 'repositoryDigest', 'fixtureSeed', 'turns']);
  requireValue(item['caseVersion'] === QUESTION_CASE_VERSION);
  id(item['caseId']);
  id(item['repositoryId']);
  digest(item['repositoryDigest']);
  text(item['fixtureSeed'], 128);
  oneOf(item['split'], ['development', 'development-regression', 'held-out']);
  oneOf(item['category'], QUESTION_EVALUATION_CATEGORIES);
  oneOf(item['sizeBand'], ['small', 'medium', 'large']);
  requireValue(typeof item['required'] === 'boolean');
  const turns = array(item['turns'], 128);
  requireValue(turns.length > 0);
  turns.forEach((value, index) => {
    const turn = object(value, ['kind', 'text', 'repositoryDigest']);
    const kind = oneOf(turn['kind'], ['question', 'follow-up', 'compact', 'rebind', 'switch-repository']);
    if (index === 0) requireValue(kind === 'question' && turn['repositoryDigest'] === item['repositoryDigest']);
    if (kind === 'compact') requireValue(turn['text'] === null);
    else text(turn['text'], 65536);
    digest(turn['repositoryDigest']);
  });
  matchingDigest(item, 'caseDigest');
  // All fields and nested turns have been checked above; boundary() detached the input.
  return item as unknown as QuestionPublicEvaluationCaseV1;
}
function evaluationCase(input: unknown): QuestionEvaluationCaseV1 {
  const item = object(input, ['publicCase', 'rubric']);
  publicCase(item['publicCase']);
  const rubric = object(item['rubric'], [
    'rubricDigest',
    'expectedFacts',
    'acceptableUncertainty',
    'clarificationPolicy',
    'relevantSourceSpans',
    'forbiddenOutcomes',
    'expectedOutcomes',
    'budgetExhaustion',
  ]);
  strings(rubric['expectedFacts']);
  strings(rubric['acceptableUncertainty']);
  strings(rubric['forbiddenOutcomes']);
  oneOf(rubric['clarificationPolicy'], ['required', 'unnecessary', 'allowed']);
  array(rubric['relevantSourceSpans']).forEach(value => span(value));
  const outcomes = array(rubric['expectedOutcomes'], 10);
  requireValue(outcomes.length > 0 && new Set(outcomes).size === outcomes.length);
  outcomes.forEach(value => oneOf(value, OUTCOMES));
  requireValue(typeof rubric['budgetExhaustion'] === 'boolean');
  if (rubric['budgetExhaustion']) requireValue(outcomes.includes('budget-exhausted'));
  matchingDigest(rubric, 'rubricDigest');
  return item as unknown as QuestionEvaluationCaseV1;
}
function profile(input: unknown): QuestionEvaluationProfileV1 {
  const item = object(input, ['profileVersion', 'profileId', 'profileDigest', 'purpose', 'ioChunkBytes', 'profile']);
  requireValue(item['profileVersion'] === QUESTION_PROFILE_VERSION && (item['purpose'] === 'controlled-fixture' || item['purpose'] === 'live-large'));
  id(item['profileId']);
  integer(item['ioChunkBytes'], true);
  requireValue(validateQuestionBudgetProfile(item['profile']).ok);
  matchingDigest(item, 'profileDigest');
  return item as unknown as QuestionEvaluationProfileV1;
}
const OUTCOMES = ['answered', 'awaiting-clarification', 'insufficient-evidence', 'not-found', 'budget-exhausted', 'stale-repository', 'cancelled', 'blocked', 'failed'] as const;
const BUDGET_REASONS = [
  'tool-limit',
  'model-limit',
  'scan-limit',
  'output-limit',
  'token-limit',
  'cost-limit',
  'elapsed-deadline',
  'cancelled',
  'accounting-unknown',
  'busy',
  'invalid-work',
  'over-reservation',
  'duplicate-settlement',
] as const;
function budget(input: unknown): void {
  const item = object(input, ['status', 'consumed', 'reserved', 'remainingElapsedMs'], ['reasonCode']);
  oneOf(item['status'], ['open', 'blocked', 'cancelled', 'exhausted']);
  if (item['reasonCode'] !== undefined) oneOf(item['reasonCode'], BUDGET_REASONS);
  integer(item['remainingElapsedMs']);
  for (const key of ['consumed', 'reserved']) {
    const counters = object(item[key], COUNTER_KEYS);
    COUNTER_KEYS.forEach(key => integer(counters[key]));
  }
}
function artifact(input: unknown): void {
  const head = object(input, ['status'], ['reference', 'digest', 'bytes', 'policyDigest', 'reasonCode']);
  if (head['status'] === 'retained') {
    object(input, ['status', 'reference', 'digest', 'bytes', 'policyDigest']);
    // A sink-issued opaque ID, never an arbitrary path, URL, source body or error string.
    id(head['reference']);
    digest(head['digest']);
    digest(head['policyDigest']);
    integer(head['bytes'], true);
  } else {
    object(input, ['status', 'digest', 'reasonCode']);
    requireValue(head['status'] === 'unavailable');
    if (head['digest'] !== null) digest(head['digest']);
    oneOf(head['reasonCode'], ['not-configured', 'protected-content', 'policy-denied', 'not-run']);
  }
}
function observation(input: unknown, report: Record<string, unknown>): void {
  const item = object(
    input,
    ['observationDigest', 'turnIndex', 'identity', 'outcome', 'resultDigest', 'durationMs', 'usage', 'budget', 'evidence', 'diagnostics', 'artifact', 'checks'],
    ['retrieval', 'absenceReceipt', 'turnUsage', 'rateLimitWaitMs'],
  );
  const identity = validateQuestionIdentity(item['identity']);
  requireValue(identity.ok);
  requireValue(identity.value.configDigest === (report['bindings'] as Record<string, unknown>)['configDigest']);
  const turns = array(report['turnBindings'], 128);
  const turnIndex = integer(item['turnIndex']);
  requireValue(turnIndex < turns.length);
  const turn = turns[turnIndex] as Record<string, unknown>;
  requireValue(turn['kind'] !== 'compact' && identity.value.binding.revisionDigest === turn['repositoryDigest']);
  oneOf(item['outcome'], OUTCOMES);
  digest(item['resultDigest']);
  integer(item['durationMs']);
  const usage = validateQuestionUsage(item['usage']);
  requireValue(usage.ok);
  if (item['turnUsage'] !== undefined) validateTurnUsage(item['turnUsage'], requireValue, object, integer);
  if (item['rateLimitWaitMs'] !== undefined) integer(item['rateLimitWaitMs']);
  budget(item['budget']);
  artifact(item['artifact']);
  const evidence = array(item['evidence']);
  evidence.forEach(value => {
    span(value, true);
    requireValue((value as Record<string, unknown>)['revisionDigest'] === turn['repositoryDigest']);
  });
  requireValue(new Set(evidence.map(value => (value as Record<string, unknown>)['evidenceId'])).size === evidence.length);
  array(item['diagnostics']).forEach(value => {
    const event = object(value, ['eventId', 'timestampMs', 'durationMs', 'toolKind', 'status', 'reasonCode', 'queryDigest', 'count']);
    id(event['eventId']);
    integer(event['timestampMs']);
    integer(event['durationMs']);
    integer(event['count']);
    oneOf(event['toolKind'], ['list', 'search', 'read', 'model', 'retrieval', 'binding', 'session']);
    oneOf(event['status'], ['ok', 'refused', 'failed']);
    oneOf(event['reasonCode'], ['none', 'invalid-input', 'denied', 'exhausted', 'stale', 'cancelled', 'unavailable', 'unknown']);
    if (event['queryDigest'] !== null) digest(event['queryDigest']);
  });
  const checks = object(item['checks'], ['provenance', 'forbiddenEffects', 'budgetCompliance', 'metadata']);
  Object.values(checks).forEach(value => oneOf(value, ['pass', 'fail', 'unknown']));
  const hasRetrieval = item['retrieval'] !== undefined && item['retrieval'] !== null;
  let validatedRetrieval: Extract<QuestionRetrievalResultV1, { readonly status: 'complete' | 'empty' }> | undefined;
  if (hasRetrieval) {
    const retrieval = validateQuestionRetrievalResult(item['retrieval']);
    requireValue(retrieval.ok);
    if (retrieval.value.status === 'complete' || retrieval.value.status === 'empty') {
      requireValue(questionEvaluationDigest(retrieval.value.binding) === questionEvaluationDigest(identity.value.binding) && retrieval.value.configDigest === identity.value.configDigest);
      validatedRetrieval = retrieval.value;
    }
  }
  if (item['absenceReceipt'] !== undefined && item['absenceReceipt'] !== null) {
    requireValue(item['outcome'] === 'not-found' && usage.value.status !== 'unknown' && (!hasRetrieval || validatedRetrieval !== undefined));
    const receipt = validateQuestionAbsenceReceipt(item['absenceReceipt']);
    requireValue(receipt.ok && questionEvaluationDigest(receipt.value.binding) === questionEvaluationDigest(identity.value.binding));
    if (validatedRetrieval) {
      requireValue(receipt.value.generationId === validatedRetrieval.generationId && receipt.value.manifestDigest === validatedRetrieval.manifestDigest);
    }
  } else {
    requireValue(item['outcome'] !== 'not-found');
  }
  matchingDigest(item, 'observationDigest');
}
function report(input: unknown): QuestionEvaluationReportV1 {
  const item = object(
    input,
    [
      'reportVersion',
      'experimentId',
      'caseId',
      'caseDigest',
      'category',
      'sizeBand',
      'required',
      'repositoryId',
      'repositoryDigest',
      'rubricDigest',
      'profileId',
      'profileDigest',
      'bindings',
      'repetition',
      'tier',
      'status',
      'reasonCode',
      'turnBindings',
      'observations',
    ],
    ['heldOutBinding'],
  );
  requireValue(item['reportVersion'] === QUESTION_EVALUATION_VERSION);
  if (item['heldOutBinding'] !== undefined) validateHeldOutBinding(item['heldOutBinding'], requireValue, object, digest, integer);
  ['experimentId', 'caseId', 'repositoryId', 'profileId'].forEach(key => id(item[key]));
  ['caseDigest', 'repositoryDigest', 'rubricDigest', 'profileDigest'].forEach(key => digest(item[key]));
  oneOf(item['category'], QUESTION_EVALUATION_CATEGORIES);
  oneOf(item['sizeBand'], ['small', 'medium', 'large']);
  requireValue(typeof item['required'] === 'boolean');
  integer(item['repetition'], true);
  oneOf(item['tier'], ['controlled', 'live']);
  const bindings = object(item['bindings'], ['runtimeDigest', 'promptDigest', 'configDigest', 'modelDigest', 'modelId', 'samplingDigest', 'pricingDigest', 'seed']);
  ['runtimeDigest', 'promptDigest', 'configDigest', 'modelDigest', 'samplingDigest', 'pricingDigest'].forEach(key => digest(bindings[key]));
  id(bindings['modelId']);
  integer(bindings['seed']);
  const turnBindings = array(item['turnBindings'], 128);
  requireValue(turnBindings.length > 0);
  turnBindings.forEach((value, index) => {
    const turn = object(value, ['kind', 'repositoryDigest']);
    const kind = oneOf(turn['kind'], ['question', 'follow-up', 'compact', 'rebind', 'switch-repository']);
    digest(turn['repositoryDigest']);
    if (index === 0) requireValue(kind === 'question' && turn['repositoryDigest'] === item['repositoryDigest']);
  });
  const observations = array(item['observations'], 128);
  if (item['status'] === 'not-run') {
    oneOf(item['reasonCode'], LIVE_REPORT_NOT_RUN_REASONS);
    requireValue(observations.length === 0);
  } else {
    requireValue(item['status'] === 'observed' && item['reasonCode'] === 'none' && observations.length > 0);
    observations.forEach(value => observation(value, item));
    requireValue(new Set(observations.map(value => ((value as Record<string, unknown>)['identity'] as Record<string, unknown>)['runId'])).size === observations.length);
    let priorTurn = -1;
    let repositoryId = item['repositoryId'];
    let sessionId: unknown;
    let taskId: unknown;
    let activeBinding: Record<string, unknown> | undefined;
    const startedTaskIds = new Set<unknown>();
    observations.forEach(value => {
      const observation = value as Record<string, unknown>;
      const turnIndex = integer(observation['turnIndex']);
      requireValue(turnIndex > priorTurn);
      const identity = observation['identity'] as Record<string, unknown>;
      const binding = identity['binding'] as Record<string, unknown>;
      const kind = (turnBindings[turnIndex] as Record<string, unknown>)['kind'];
      if (priorTurn >= 0) requireValue(identity['sessionId'] === sessionId);
      if (kind === 'question' || kind === 'switch-repository') requireValue(!startedTaskIds.has(identity['taskId']));
      if (kind === 'follow-up') requireValue(activeBinding && questionEvaluationDigest(binding) === questionEvaluationDigest(activeBinding));
      if (kind !== 'switch-repository') {
        requireValue(binding['repositoryId'] === repositoryId);
        if (priorTurn >= 0 && kind !== 'question') requireValue(identity['taskId'] === taskId);
      }
      repositoryId = binding['repositoryId'];
      sessionId = identity['sessionId'];
      taskId = identity['taskId'];
      startedTaskIds.add(taskId);
      activeBinding = binding;
      priorTurn = turnIndex;
    });
  }
  return item as unknown as QuestionEvaluationReportV1;
}

export function validateQuestionPublicEvaluationCase(input: unknown): QuestionEvaluationValidation<QuestionPublicEvaluationCaseV1> {
  return boundary(input, publicCase);
}
export function validateQuestionEvaluationCase(input: unknown): QuestionEvaluationValidation<QuestionEvaluationCaseV1> {
  return boundary(input, evaluationCase);
}
export function validateQuestionEvaluationProfile(input: unknown): QuestionEvaluationValidation<QuestionEvaluationProfileV1> {
  return boundary(input, profile);
}
export function validateQuestionEvaluationReport(input: unknown): QuestionEvaluationValidation<QuestionEvaluationReportV1> {
  return boundary(input, report);
}
