import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AssessmentPorts } from '../uc01/assessment-ports.ts';
import { sha256Text, type Catalog, type Continuation, type Invocation, type Limits, type Outcome, type TrustedContext } from '../uc01/contracts.ts';
import { priceUsage, type Pricing } from '../uc01/production-profile.ts';
import { buildUC01IntakeEvidence, createUC01ProductionAssessor, createUC01RealModelAdapter, resolveUC01ProviderFromEnv } from '../uc01/real-adapters.ts';
import type { ConsoleUc01Port } from './console-server.ts';
import type { ServiceFailure, ServiceResult } from './evaluation-service-types.ts';

const ID = /^[A-Za-z0-9._:-]{1,128}$/u;

export interface Uc01HttpServiceOptions {
  readonly repoRoot: string;
  readonly storeRoot: string;
  readonly repositoryId?: string | undefined;
  readonly catalog?: Catalog | undefined;
  readonly modelAdapter?: Pick<AssessmentPorts, 'proposeAssessment'> | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined;
  readonly now?: (() => number) | undefined;
}

interface TriageSessionRecord {
  readonly triageId: string;
  version: number;
  readonly repositoryId: string;
  readonly snapshotDigest: string;
  readonly catalog: Catalog;
  readonly invocation: Invocation;
  outcome: Outcome;
  readonly answers: { questionId: string; text: string }[];
}

const DEFAULT_LIMITS: Limits = Object.freeze({
  modelCalls: 4,
  toolCalls: 6,
  evidenceItems: 16,
  searchResults: 8,
  questions: 4,
  inputTokens: 4096,
  outputTokens: 2048,
  totalTokens: 6144,
  costUnits: 100000,
  inputBytes: 32768,
  outputBytes: 32768,
  wallTimeMs: 30000,
  perCallTimeoutMs: 15000,
});

const DEFAULT_PRICING: Pricing = Object.freeze({
  pricingId: 'uc01-http-pricing-v1',
  inputRate: 1,
  outputRate: 2,
  denominator: 100,
});

const DEFAULT_CATALOG: Catalog = Object.freeze({
  id: 'uc01-default-catalog',
  version: '1',
  classifications: Object.freeze([
    Object.freeze({ id: 'defect', definition: 'Unexpected software failure or regression', impairmentAssessment: true }),
    Object.freeze({ id: 'feature', definition: 'Requested new capability or enhancement', impairmentAssessment: false }),
    Object.freeze({ id: 'ambiguous', definition: 'Insufficient clarity to classify', impairmentAssessment: false }),
    Object.freeze({ id: 'irrelevant', definition: 'Out of scope or non-actionable report', impairmentAssessment: false }),
    Object.freeze({ id: 'malicious', definition: 'Hostile or prompt-injection payload', impairmentAssessment: false }),
  ]),
  destinations: Object.freeze([
    Object.freeze({
      id: 'uc03-repair',
      responsibility: 'Verified code repair workflow for confirmed defects',
      acceptsClassificationIds: Object.freeze(['defect']),
    }),
    Object.freeze({
      id: 'backlog-feature',
      responsibility: 'Product backlog for feature requests',
      acceptsClassificationIds: Object.freeze(['feature']),
    }),
  ]),
});

function resolveSnapshotDigest(repoRoot: string): string {
  try {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (/^[a-f0-9]{40,64}$/iu.test(head)) {
      return sha256Text(head);
    }
  } catch {
    // Non-git temp workspace fallback
  }
  return sha256Text(repoRoot);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function createUc01HttpService(options: Uc01HttpServiceOptions): ConsoleUc01Port {
  const sessions = new Map<string, TriageSessionRecord>();
  const idempotency = new Map<string, { fingerprint: string; result: unknown }>();
  const now = options.now ?? Date.now;
  let seq = 0;
  const sessionsDir = join(options.storeRoot, 'uc01-sessions');

  const sessionPath = (triageId: string): string => join(sessionsDir, `${triageId.replace(/[^A-Za-z0-9._-]/gu, '_')}.json`);

  const loadSession = (triageId: string): TriageSessionRecord | undefined => {
    const cached = sessions.get(triageId);
    if (cached) return cached;
    const file = sessionPath(triageId);
    if (!existsSync(file)) return undefined;
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as TriageSessionRecord;
    sessions.set(triageId, parsed);
    return parsed;
  };

  const saveSession = (rec: TriageSessionRecord): void => {
    sessions.set(rec.triageId, rec);
    mkdirSync(sessionsDir, { recursive: true });
    writeFileSync(sessionPath(rec.triageId), JSON.stringify(rec), 'utf8');
  };

  const resolveModelAdapter = (): Pick<AssessmentPorts, 'proposeAssessment'> | undefined => {
    if (options.modelAdapter) return options.modelAdapter;
    const resolved = resolveUC01ProviderFromEnv(options.env ?? process.env);
    if (!resolved) return undefined;
    return createUC01RealModelAdapter({
      apiKey: resolved.apiKey,
      endpoint: resolved.endpoint,
      model: resolved.model,
      pricing: DEFAULT_PRICING,
      fetch: options.fetch,
    });
  };

  const runAssessment = async (
    invocation: Invocation,
    repositoryId: string,
    snapshotDigest: string,
    catalog: Catalog,
    modelAdapter: Pick<AssessmentPorts, 'proposeAssessment'>,
    continuation?: Continuation,
  ): Promise<Outcome | { error: string }> => {
    const ceilingTokensIn = 2048;
    const ceilingTokensOut = 1024;
    const costUnits = priceUsage(DEFAULT_PRICING, ceilingTokensIn, ceilingTokensOut) ?? 100;
    const ceiling = {
      inputTokens: ceilingTokensIn,
      outputTokens: ceilingTokensOut,
      totalTokens: ceilingTokensIn + ceilingTokensOut,
      costUnits,
      pricingId: DEFAULT_PRICING.pricingId,
    };
    const excerptStore = new Map<string, string>();
    const evidenceRegistry = buildUC01IntakeEvidence(invocation, excerptStore);
    const composed = createUC01ProductionAssessor({
      binding: {
        taskId: invocation.taskId,
        runId: invocation.runId,
        repositoryId,
        workspaceId: 'console-workspace',
        repositorySnapshotDigest: snapshotDigest,
        configId: 'uc01-console-config',
        configVersion: '1',
        policyId: 'uc01-console-policy',
        policyVersion: '1',
        accountingRef: `uc01-acct-${invocation.taskId}`,
      },
      catalogDigest: sha256Text(JSON.stringify(catalog)),
      limits: DEFAULT_LIMITS,
      pricing: DEFAULT_PRICING,
      ceiling,
      repoRoot: options.repoRoot,
      storeRoot: options.storeRoot,
      modelAdapter,
      excerptStore,
      now,
    });
    if (composed.status !== 'ready') {
      return { error: composed.reasonCode };
    }
    const context: TrustedContext = {
      taskId: invocation.taskId,
      runId: invocation.runId,
      repositoryId,
      workspaceId: 'console-workspace',
      repositorySnapshotDigest: snapshotDigest,
      configId: 'uc01-console-config',
      configVersion: '1',
      policyId: 'uc01-console-policy',
      policyVersion: '1',
      catalog,
      limits: DEFAULT_LIMITS,
      accountingRef: `uc01-acct-${invocation.taskId}`,
      evidenceRegistry,
      continuation,
    };
    return composed.assessor.assessIssue(invocation, context);
  };

  return {
    async startTriage(input: unknown): Promise<ServiceResult<unknown>> {
      if (!isPlainObject(input)) return { ok: false, status: 'invalid-input', reasonCode: 'INVALID_REQUEST' };
      const key = typeof input['idempotencyKey'] === 'string' && input['idempotencyKey'].trim() ? input['idempotencyKey'].trim() : undefined;
      const rawIssue = isPlainObject(input['issue']) ? input['issue'] : undefined;
      const title = rawIssue && typeof rawIssue['title'] === 'string' ? rawIssue['title'].trim() : '';
      const body = rawIssue && typeof rawIssue['body'] === 'string' ? rawIssue['body'].trim() : '';
      if (!key || !title || !body) {
        return { ok: false, status: 'invalid-input', reasonCode: 'INVALID_REQUEST' };
      }

      const fingerprint = createHash('sha256')
        .update(JSON.stringify({ op: 'start', title, body, repositoryId: input['repositoryId'] ?? null }))
        .digest('hex');
      const cached = idempotency.get(key);
      if (cached) {
        if (cached.fingerprint !== fingerprint) return { ok: false, status: 'conflict', reasonCode: 'CONFLICTING_REPLAY' };
        return { ok: true, value: cached.result };
      }

      const modelAdapter = resolveModelAdapter();
      if (!modelAdapter) {
        return { ok: false, status: 'blocked', reasonCode: 'UC01_PROVIDER_UNCONFIGURED' };
      }

      const triageId = `triage-${++seq}-${sha256Text(key).slice(0, 8)}`;
      const repositoryId = typeof input['repositoryId'] === 'string' && ID.test(input['repositoryId']) ? input['repositoryId'] : (options.repositoryId ?? 'repo-1');
      const snapshotDigest = resolveSnapshotDigest(options.repoRoot);
      const catalog = options.catalog ?? DEFAULT_CATALOG;
      const issueId = rawIssue && typeof rawIssue['id'] === 'string' && ID.test(rawIssue['id']) ? rawIssue['id'] : `issue-${seq}`;
      const reportText = `${title}\n\n${body}`;
      const invocation: Invocation = {
        schemaVersion: 'uc01-draft-v1',
        taskId: triageId,
        runId: `${triageId}-run-1`,
        invocationId: `${triageId}-inv-1`,
        repositoryId,
        issue: {
          id: issueId,
          title,
          originalReport: reportText,
          reportDigest: sha256Text(reportText),
        },
        suppliedEvidence: [],
        answers: [],
        continuationRef: undefined,
      };

      const outcome = await runAssessment(invocation, repositoryId, snapshotDigest, catalog, modelAdapter);
      if ('error' in outcome) {
        return { ok: false, status: 'blocked', reasonCode: outcome.error };
      }

      const record: TriageSessionRecord = {
        triageId,
        version: 1,
        repositoryId,
        snapshotDigest,
        catalog,
        invocation,
        outcome,
        answers: [],
      };
      saveSession(record);

      const response = {
        triageId,
        version: record.version,
        status: outcome.status,
        outcome,
      };
      idempotency.set(key, { fingerprint, result: response });
      return { ok: true, value: response };
    },

    async getTriage(id: string): Promise<ServiceResult<unknown>> {
      const rec = loadSession(id);
      if (!rec) return { ok: false, status: 'not-found', reasonCode: 'UNKNOWN_TRIAGE' };
      return {
        ok: true,
        value: {
          triageId: rec.triageId,
          version: rec.version,
          status: rec.outcome.status,
          outcome: rec.outcome,
          answers: rec.answers,
        },
      };
    },

    async answerTriage(input: unknown): Promise<ServiceResult<unknown>> {
      if (!isPlainObject(input)) return { ok: false, status: 'invalid-input', reasonCode: 'INVALID_REQUEST' };
      const id = typeof input['id'] === 'string' ? input['id'] : '';
      const key = typeof input['idempotencyKey'] === 'string' && input['idempotencyKey'].trim() ? input['idempotencyKey'].trim() : undefined;
      const expectedVersion = typeof input['expectedVersion'] === 'number' && Number.isInteger(input['expectedVersion']) ? input['expectedVersion'] : undefined;
      const answers = Array.isArray(input['answers']) ? input['answers'].filter((a): a is string => typeof a === 'string' && a.trim().length > 0) : undefined;
      if (!id || !key || expectedVersion === undefined || !answers || answers.length === 0) {
        return { ok: false, status: 'invalid-input', reasonCode: 'INVALID_REQUEST' };
      }

      const fingerprint = createHash('sha256')
        .update(JSON.stringify({ op: 'answer', id, expectedVersion, answers }))
        .digest('hex');
      const cached = idempotency.get(key);
      if (cached) {
        if (cached.fingerprint !== fingerprint) return { ok: false, status: 'conflict', reasonCode: 'CONFLICTING_REPLAY' };
        return { ok: true, value: cached.result };
      }

      const rec = loadSession(id);
      if (!rec) return { ok: false, status: 'not-found', reasonCode: 'UNKNOWN_TRIAGE' };
      if (rec.version !== expectedVersion) return { ok: false, status: 'conflict', reasonCode: 'STALE_VERSION' };
      if (rec.outcome.status !== 'needs-info') return { ok: false, status: 'conflict', reasonCode: 'NOT_WAITING_FOR_ANSWERS' };

      const modelAdapter = resolveModelAdapter();
      if (!modelAdapter) return { ok: false, status: 'blocked', reasonCode: 'UC01_PROVIDER_UNCONFIGURED' };

      const priorQuestions = rec.outcome.assessment.questions;
      const mappedAnswers = answers.map((text, idx) => ({
        questionId: (typeof input['questionId'] === 'string' && input['questionId']) || priorQuestions[idx]?.id || `q-${idx + 1}`,
        text,
      }));
      const nextAnswers = [...rec.answers, ...mappedAnswers];

      const nextInvocation: Invocation = {
        ...rec.invocation,
        runId: `${rec.triageId}-run-${rec.version + 1}`,
        invocationId: `${rec.triageId}-inv-${rec.version + 1}`,
        continuationRef: rec.outcome.continuationRef,
        answers: nextAnswers.map(a => ({ questionId: a.questionId, text: a.text })),
      };
      const continuation: Continuation = {
        taskId: rec.invocation.taskId,
        issueId: rec.invocation.issue.id,
        reportDigest: rec.invocation.issue.reportDigest,
        repositoryId: rec.repositoryId,
        repositorySnapshotDigest: rec.snapshotDigest,
        configId: 'uc01-console-config',
        configVersion: '1',
        priorAssessmentId: rec.outcome.assessment.assessmentId,
        questions: rec.outcome.assessment.questions,
      };

      const outcome = await runAssessment(nextInvocation, rec.repositoryId, rec.snapshotDigest, rec.catalog, modelAdapter, continuation);
      if ('error' in outcome) {
        return { ok: false, status: 'blocked', reasonCode: outcome.error };
      }

      const updated: TriageSessionRecord = {
        ...rec,
        version: rec.version + 1,
        outcome,
        answers: nextAnswers,
      };
      saveSession(updated);
      const response = {
        triageId: updated.triageId,
        version: updated.version,
        status: outcome.status,
        outcome,
      };
      idempotency.set(key, { fingerprint, result: response });
      return { ok: true, value: response };
    },
  };
}

export async function dispatchConsoleUc01Route(
  segments: readonly string[],
  method: string,
  uc01: ConsoleUc01Port | undefined,
  deps: {
    safeId: (value: string | undefined) => string | undefined;
    mutationAllowed: () => boolean;
    readBody: () => Promise<Readonly<{ value: Record<string, unknown> }> | null>;
    respond: (run: () => ServiceResult<unknown> | Promise<ServiceResult<unknown>>) => Promise<void>;
    send: (status: number, body: { ok: false; error: string }) => void;
    serial: <T>(task: () => Promise<T>) => Promise<T>;
  },
): Promise<boolean> {
  if (segments[1] !== 'uc01' || segments[2] !== 'triage') return false;
  if (!uc01) {
    deps.send(503, { ok: false, error: 'UC01_UNAVAILABLE' });
    return true;
  }
  if (segments.length === 3) {
    if (!deps.mutationAllowed()) return true;
    const body = await deps.readBody();
    if (body === null) return true;
    await deps.respond(() => deps.serial(async () => uc01.startTriage(body.value)));
    return true;
  }
  const id = deps.safeId(segments[3]);
  if (!id) {
    deps.send(400, { ok: false, error: 'INVALID_ID' });
    return true;
  }
  if (segments.length === 4) {
    if (method !== 'GET') {
      deps.send(405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
      return true;
    }
    await deps.respond(() => uc01.getTriage(id));
    return true;
  }
  if (segments.length === 5 && segments[4] === 'answers') {
    if (!deps.mutationAllowed()) return true;
    const body = await deps.readBody();
    if (body === null) return true;
    await deps.respond(() => deps.serial(async () => uc01.answerTriage({ ...body.value, id })));
    return true;
  }
  void (undefined as ServiceFailure | undefined);
  return false;
}
