/** Admission and metadata projection for evaluator host ports. Exceptions are translated by the driver. */
import { safeSessionText } from '../../src/questions/session-projection.ts';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { realpath, stat } from 'node:fs/promises';
import { containsProtectedContent } from '../../src/foundation/docker-workspace-policy.ts';
import { validateRepositoryBinding } from '../../src/contracts/questions/validation.ts';
import { validateQuestionEvaluationCase, validateQuestionEvaluationProfile, validateQuestionEvaluationReport, validateQuestionPublicEvaluationCase } from './validation.ts';
import { freezeQuestionEvaluation, questionEvaluationDigest } from './types.ts';
import type { QuestionEvaluationDiagnosticV1, QuestionEvaluationReportV1, QuestionHeldOutInputPortV1 } from './types.ts';
import type { QuestionEvaluationArtifactPolicy, QuestionEvaluationEvaluatorPorts, QuestionEvaluationRunResult, QuestionEvaluationRuntime, QuestionEvaluationRuntimeFactory } from './runner-types.ts';
import { QUESTION_MODEL_QUESTION_MAX_BYTES } from '../../src/questions/model-compiler.ts';
import type { QuestionRepositoryOperationControl } from '../../src/foundation/repository-types.ts';

export function requireEvaluation(value: unknown): asserts value {
  if (!value) throw new TypeError('Invalid evaluation host input');
}
export function evaluationRecord(value: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  requireEvaluation(value !== null && typeof value === 'object' && !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null));
  const entries = Object.getOwnPropertyDescriptors(value);
  requireEvaluation(Reflect.ownKeys(value).length === Object.keys(entries).length && Object.values(entries).every(item => 'value' in item));
  requireEvaluation(required.every(key => Object.hasOwn(entries, key)) && Object.keys(entries).every(key => required.includes(key) || optional.includes(key)));
  return Object.fromEntries(Object.entries(entries).map(([key, item]) => [key, item.value]));
}
/** Copies plain data using descriptors, so validation never invokes borrowed accessors. */
export function snapshotQuestionEvaluationData(input: unknown, omitUndefinedObjectValues = false): unknown {
  const seen = new WeakSet<object>();
  let count = 0;
  let bytes = 0;
  const copy = (value: unknown, depth: number): unknown => {
    requireEvaluation(++count <= 100000 && depth <= 32);
    if (value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return value;
    if (typeof value === 'string') {
      bytes += Buffer.byteLength(value);
      requireEvaluation(bytes <= 2097152);
      return value;
    }
    requireEvaluation(typeof value === 'object' && !seen.has(value));
    seen.add(value);
    let result: unknown;
    if (Array.isArray(value)) {
      const descriptors = Object.getOwnPropertyDescriptors(value);
      requireEvaluation(Object.keys(value).length === value.length && Reflect.ownKeys(value).length === value.length + 1);
      result = Array.from({ length: value.length }, (_, index) => {
        const field = descriptors[String(index)];
        requireEvaluation(field && 'value' in field);
        return copy(field.value, depth + 1);
      });
    } else {
      const record = evaluationRecord(value, [], Object.keys(value));
      result = Object.fromEntries(
        Object.entries(record)
          .filter(([, child]) => !omitUndefinedObjectValues || child !== undefined)
          .map(([key, child]) => [key, copy(child, depth + 1)]),
      );
    }
    seen.delete(value);
    return result;
  };
  return copy(input, 0);
}
export interface PreparedQuestionEvaluation {
  readonly template: QuestionEvaluationReportV1;
  readonly profile: ReturnType<typeof validateQuestionEvaluationProfile> & { readonly ok: true };
  readonly publicCase: ReturnType<typeof validateQuestionPublicEvaluationCase> & { readonly ok: true };
  readonly runtimeFactory: QuestionEvaluationRuntimeFactory;
  readonly control: QuestionRepositoryOperationControl;
  readonly now: () => number;
  readonly policy: QuestionEvaluationArtifactPolicy | null;
  readonly retain: QuestionEvaluationEvaluatorPorts['retain'];
  readonly canaries: readonly string[];
  readonly heldOutInputPort?: QuestionHeldOutInputPortV1;
  readonly heldOutIsolation: boolean;
}
export function prepareQuestionEvaluation(input: unknown): PreparedQuestionEvaluation {
  const options = evaluationRecord(input, ['experimentId', 'publicCase', 'profile', 'bindings', 'repetition', 'tier', 'control', 'runtimeFactory', 'evaluatorPorts'], ['now', 'maxPacingWaitMs']);
  const publicCase = validateQuestionPublicEvaluationCase(options['publicCase']);
  const profile = validateQuestionEvaluationProfile(options['profile']);
  requireEvaluation(publicCase.ok && profile.ok && typeof options['runtimeFactory'] === 'function' && (options['now'] === undefined || typeof options['now'] === 'function'));
  if (options['tier'] === 'controlled') requireEvaluation(profile.value.purpose === 'controlled-fixture');
  const maxTurnBytes = options['tier'] === 'live' ? QUESTION_MODEL_QUESTION_MAX_BYTES : profile.value.profile.repository.maxQueryBytes;
  requireEvaluation(publicCase.value.turns.every(turn => turn.kind === 'compact' || safeSessionText(turn.text, maxTurnBytes)));
  const ports = evaluationRecord(options['evaluatorPorts'], ['caseDefinition'], ['artifactPolicy', 'canaries', 'retain', 'heldOutInputPort', 'heldOutIsolation']);
  const privateCase = validateQuestionEvaluationCase(ports['caseDefinition']);
  requireEvaluation(privateCase.ok && questionEvaluationDigest(privateCase.value.publicCase) === questionEvaluationDigest(publicCase.value));
  const rawControl = evaluationRecord(options['control'], ['signal', 'deadlineEpochMs']);
  requireEvaluation(rawControl['signal'] instanceof AbortSignal && typeof rawControl['deadlineEpochMs'] === 'number' && Number.isFinite(rawControl['deadlineEpochMs']));
  const rawPacing = options['maxPacingWaitMs'];
  if (rawPacing !== undefined) {
    requireEvaluation(options['tier'] === 'live' && typeof rawPacing === 'number' && Number.isSafeInteger(rawPacing) && rawPacing >= 0 && rawPacing <= 3_600_000);
  }
  const pacingHeadroom = typeof rawPacing === 'number' ? rawPacing : 0;
  const control = Object.freeze({
    signal: rawControl['signal'],
    deadlineEpochMs: Math.min(rawControl['deadlineEpochMs'], Date.now() + profile.value.profile.runtime.maxElapsedMsTask + pacingHeadroom),
  });
  const c = publicCase.value;
  const template = validateQuestionEvaluationReport({
    reportVersion: 'question-evaluation/1',
    experimentId: options['experimentId'],
    caseId: c.caseId,
    caseDigest: c.caseDigest,
    category: c.category,
    sizeBand: c.sizeBand,
    required: c.required,
    repositoryId: c.repositoryId,
    repositoryDigest: c.repositoryDigest,
    rubricDigest: privateCase.value.rubric.rubricDigest,
    profileId: profile.value.profileId,
    profileDigest: profile.value.profileDigest,
    bindings: options['bindings'],
    repetition: options['repetition'],
    tier: options['tier'],
    status: 'not-run',
    reasonCode: 'runtime-unavailable',
    observations: [],
    turnBindings: c.turns.map(({ kind, repositoryDigest }) => ({ kind, repositoryDigest })),
  });
  requireEvaluation(template.ok);
  const canaries = snapshotQuestionEvaluationData(ports['canaries'] ?? []);
  requireEvaluation(
    Array.isArray(canaries) &&
      canaries.length <= 128 &&
      Object.keys(canaries).length === canaries.length &&
      canaries.every(value => typeof value === 'string' && value.length > 0 && Buffer.byteLength(value) <= 16384),
  );
  requireEvaluation(!evaluationPayloadProtected({ report: template.value, publicCase: publicCase.value, profile: profile.value }, canaries));
  const policy = admitArtifactPolicy(ports['artifactPolicy']);
  const retain = ports['retain'];
  requireEvaluation(retain === undefined || typeof retain === 'function');
  const heldOutInputPort = ports['heldOutInputPort'] as QuestionHeldOutInputPortV1 | undefined;
  requireEvaluation(heldOutInputPort === undefined || typeof heldOutInputPort?.load === 'function');
  const heldOutIsolation = ports['heldOutIsolation'] === true;
  requireEvaluation(ports['heldOutIsolation'] === undefined || typeof ports['heldOutIsolation'] === 'boolean');
  return {
    template: template.value,
    publicCase,
    profile,
    runtimeFactory: options['runtimeFactory'] as QuestionEvaluationRuntimeFactory,
    control,
    now: (options['now'] as (() => number) | undefined) ?? Date.now,
    policy,
    retain: retain as QuestionEvaluationEvaluatorPorts['retain'],
    canaries: Object.freeze([...canaries]),
    ...(heldOutInputPort ? { heldOutInputPort } : {}),
    heldOutIsolation,
  };
}
function admitArtifactPolicy(input: unknown): QuestionEvaluationArtifactPolicy | null {
  if (input === undefined) return null;
  try {
    const policy = evaluationRecord(input, ['mode', 'access', 'maxBytes', 'retentionMs', 'cleanup', 'policyDigest'], ['root']);
    requireEvaluation((policy['mode'] === 'digest-only' || policy['mode'] === 'retain-sanitized') && policy['access'] === 'evaluator-only' && policy['cleanup'] === 'operator-managed');
    for (const key of ['maxBytes', 'retentionMs']) requireEvaluation(typeof policy[key] === 'number' && Number.isSafeInteger(policy[key]) && policy[key] > 0);
    if (policy['mode'] === 'retain-sanitized') requireEvaluation(typeof policy['root'] === 'string' && isAbsolute(policy['root']));
    else requireEvaluation(policy['root'] === undefined);
    const { policyDigest, ...body } = policy;
    requireEvaluation(policyDigest === questionEvaluationDigest(body));
    return freezeQuestionEvaluation(structuredClone(policy)) as unknown as QuestionEvaluationArtifactPolicy;
  } catch {
    return null;
  }
}
export function unavailableQuestionEvaluation(prepared: PreparedQuestionEvaluation, reasonCode: QuestionEvaluationReportV1['reasonCode']): QuestionEvaluationRunResult {
  return { ok: true, report: freezeQuestionEvaluation({ ...prepared.template, status: 'not-run', reasonCode, observations: [] }) };
}
export function captureQuestionRuntime(input: unknown, prepared: PreparedQuestionEvaluation): QuestionEvaluationRuntime {
  const runtime = evaluationRecord(input, ['kind', 'bindings', 'targetRoot', 'repositoryBindings', 'pricing', 'run', 'audit', 'dispose']);
  requireEvaluation(
    runtime['kind'] === prepared.template.tier &&
      typeof runtime['run'] === 'function' &&
      typeof runtime['audit'] === 'function' &&
      typeof runtime['dispose'] === 'function' &&
      typeof runtime['targetRoot'] === 'string' &&
      isAbsolute(runtime['targetRoot']),
  );
  const echo = validateQuestionEvaluationReport({ ...prepared.template, bindings: runtime['bindings'] });
  requireEvaluation(echo.ok && questionEvaluationDigest(echo.value.bindings) === questionEvaluationDigest(prepared.template.bindings));
  const supplied = snapshotQuestionEvaluationData(runtime['repositoryBindings']);
  requireEvaluation(Array.isArray(supplied) && supplied.length === prepared.publicCase.value.turns.length && Object.keys(supplied).length === supplied.length);
  let activeBinding: unknown;
  const repositoryBindings = supplied.map((input, index) => {
    const checked = validateRepositoryBinding(structuredClone(input));
    requireEvaluation(checked.ok && checked.value.revisionDigest === prepared.publicCase.value.turns[index]?.repositoryDigest);
    if (index === 0) requireEvaluation(checked.value.repositoryId === prepared.publicCase.value.repositoryId);
    else if (prepared.publicCase.value.turns[index]?.kind === 'follow-up') requireEvaluation(questionEvaluationDigest(checked.value) === questionEvaluationDigest(activeBinding));
    if (prepared.publicCase.value.turns[index]?.kind !== 'compact') activeBinding = checked.value;
    return checked.value;
  });
  const pricing = evaluationRecord(runtime['pricing'], ['inputMicrosPerMillionTokens', 'outputMicrosPerMillionTokens']);
  Object.values(pricing).forEach(value => requireEvaluation(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0));
  requireEvaluation(questionEvaluationDigest(pricing) === prepared.template.bindings.pricingDigest);
  return Object.freeze({
    kind: prepared.template.tier,
    bindings: echo.value.bindings,
    targetRoot: runtime['targetRoot'],
    repositoryBindings: Object.freeze(repositoryBindings),
    pricing: Object.freeze(pricing),
    run: runtime['run'] as QuestionEvaluationRuntime['run'],
    audit: runtime['audit'] as QuestionEvaluationRuntime['audit'],
    dispose: runtime['dispose'] as QuestionEvaluationRuntime['dispose'],
  });
}
function within(parent: string, child: string): boolean {
  const r = relative(parent, child);
  return r === '' || (r !== '..' && !r.startsWith('..' + sep) && !isAbsolute(r));
}
export async function admitQuestionArtifactRoots(policy: QuestionEvaluationArtifactPolicy, targetRoot: string): Promise<{ readonly target: string; readonly artifact: string | null }> {
  const [target, workspace] = await Promise.all([realpath(targetRoot), realpath(process.cwd())]);
  requireEvaluation((await stat(target)).isDirectory() && !within(workspace, target) && !within(target, workspace));
  if (policy.mode === 'digest-only') return { target, artifact: null };
  requireEvaluation(policy.root);
  const artifact = await realpath(resolve(policy.root));
  requireEvaluation((await stat(artifact)).isDirectory() && !within(target, artifact) && !within(artifact, target));
  return { target, artifact };
}
export function evaluationPayloadProtected(input: unknown, canaries: readonly string[]): boolean {
  // The driver deliberately omits its diagnostic callback using an undefined object field.
  const snapshot = snapshotQuestionEvaluationData(input, true);
  let bytes = 0;
  const matches = (value: string): boolean => {
    bytes += Buffer.byteLength(value);
    requireEvaluation(bytes <= 2097152);
    return canaries.some(canary => value.includes(canary));
  };
  const protectedCanary = (value: unknown): boolean => {
    if (typeof value === 'string') return matches(value);
    if (value === null || typeof value !== 'object') return false;
    return Object.entries(value).some(([key, child]) => matches(key) || protectedCanary(child));
  };
  // Snapshot descriptors first; JSON escaping must not hide a canary in a decoded string or key.
  if (protectedCanary(snapshot)) return true;
  const text = JSON.stringify(snapshot);
  requireEvaluation(typeof text === 'string');
  return containsProtectedContent(text) || canaries.some(canary => text.includes(canary));
}
export function questionDiagnostic(input: unknown, index: number, timestampMs: number): QuestionEvaluationDiagnosticV1 {
  let event: Record<string, unknown> = {};
  try {
    event = evaluationRecord(input, [], ['toolKind', 'status', 'reasonCode', 'query', 'durationMs', 'count', 'error', 'prompt', 'source', 'output']);
  } catch {
    /* Malformed host diagnostics become fixed metadata only. */
  }
  const toolKinds = ['list', 'search', 'read', 'model', 'retrieval', 'binding', 'session'] as const;
  const statuses = ['ok', 'refused', 'failed'] as const;
  const reasons = ['none', 'invalid-input', 'denied', 'exhausted', 'stale', 'cancelled', 'unavailable', 'unknown'] as const;
  const number = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : fallback);
  return Object.freeze({
    eventId: 'event-' + index,
    timestampMs: number(timestampMs, 0),
    durationMs: number(event['durationMs'], 0),
    toolKind: toolKinds.find(value => value === event['toolKind']) ?? 'session',
    status: statuses.find(value => value === event['status']) ?? 'failed',
    reasonCode: reasons.find(value => value === event['reasonCode']) ?? 'unknown',
    queryDigest: typeof event['query'] === 'string' && Buffer.byteLength(event['query']) <= 65536 ? questionEvaluationDigest(event['query']) : null,
    count: number(event['count'], 1),
  });
}
