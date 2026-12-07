import { createHash, randomUUID } from 'node:crypto';
import { IssueAssessor } from '../uc01/assess.ts';
import type { AssessmentPorts } from '../uc01/assessment-ports.ts';
import { sha256Text, fixtureLimits, type Catalog, type Continuation, type Invocation, type Outcome, type TrustedContext } from '../uc01/contracts.ts';
import { priceUsage } from '../uc01/production-profile.ts';
import {
  buildUC01IntakeEvidence,
  createUC01DurableAccountingAdapter,
  createUC01DurableContinuationAdapter,
  createUC01PolicyGuardAdapter,
  createUC01ProductionAssessor,
  createUC01RealModelAdapter,
  createUC01RealRepositoryAdapter,
  createUC01SafeTelemetryAdapter,
  getTrustedUC01ModelDelivery,
  resolveUC01ProviderFromEnv,
} from '../uc01/real-adapters.ts';
import type { ConsoleUc01Port } from './console-server.ts';
import type { ServiceResult } from './evaluation-service-types.ts';
import { dispatchConsoleUc01Route } from './uc01-http-routes.ts';
import {
  captureRepositorySnapshot,
  createUc01HttpStore,
  DEFAULT_UC01_CATALOG as DEFAULT_CATALOG,
  DEFAULT_UC01_LIMITS as DEFAULT_LIMITS,
  DEFAULT_UC01_PRICING as DEFAULT_PRICING,
  isPlainObject,
  resolveSnapshotDigest,
  SnapshotDriftError,
  SnapshotLimitError,
  wrapControlledRepoForFixture,
  type CapturedRepositorySnapshot,
  type TriageSessionRecord,
  type Uc01HttpServiceOptions,
} from './uc01-http-support.ts';

export { dispatchConsoleUc01Route, type Uc01HttpServiceOptions };

const ID = /^[A-Za-z0-9._:-]{1,128}$/u;

export function createUc01HttpService(options: Uc01HttpServiceOptions): ConsoleUc01Port {
  const { loadSession, saveSession, loadIdempotency, saveIdempotency, recoverCommittedReplay } = createUc01HttpStore(options.storeRoot);
  const now = options.now ?? Date.now;
  const configuredRepoId = options.repositoryId ?? 'repo-1';

  const resolveModelAdapter = (): { adapter: Pick<AssessmentPorts, 'proposeAssessment'>; isControlled: boolean } | undefined => {
    if (options.modelAdapter) {
      return { adapter: options.modelAdapter, isControlled: !getTrustedUC01ModelDelivery(options.modelAdapter) };
    }
    const resolved = resolveUC01ProviderFromEnv(options.env ?? process.env);
    if (!resolved) return undefined;
    return {
      adapter: createUC01RealModelAdapter({
        apiKey: resolved.apiKey,
        endpoint: resolved.endpoint,
        model: resolved.model,
        pricing: DEFAULT_PRICING,
        fetch: options.fetch,
      }),
      isControlled: Boolean(options.fetch),
    };
  };

  const runAssessment = async (
    invocation: Invocation,
    repositoryId: string,
    snapshot: CapturedRepositorySnapshot,
    catalog: Catalog,
    resolvedModel: { adapter: Pick<AssessmentPorts, 'proposeAssessment'>; isControlled: boolean },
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
    const verifySnapshot = async (): Promise<boolean> => {
      try {
        const localValid = (await resolveSnapshotDigest(options.repoRoot, options.storeRoot)) === snapshot.digest;
        if (!localValid) return false;
        return options.policyOptions?.verifySnapshot ? await options.policyOptions.verifySnapshot() : true;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (err instanceof SnapshotLimitError || err instanceof SnapshotDriftError || code === 'ENOENT') {
          return false;
        }
        throw err;
      }
    };
    const binding = {
      taskId: invocation.taskId,
      runId: invocation.runId,
      repositoryId,
      workspaceId: 'console-workspace',
      repositorySnapshotDigest: snapshot.digest,
      configId: 'uc01-console-config',
      configVersion: '1',
      policyId: 'uc01-console-policy',
      policyVersion: '1',
      accountingRef: `uc01-acct-${invocation.taskId}`,
    };
    const context: TrustedContext = {
      ...binding,
      catalog,
      limits: DEFAULT_LIMITS,
      evidenceRegistry,
      continuation,
    };
    if (resolvedModel.isControlled) {
      const policy = createUC01PolicyGuardAdapter(options.policyOptions ? { ...options.policyOptions, verifySnapshot } : { verifySnapshot });
      const accounting = createUC01DurableAccountingAdapter({ storeRoot: options.storeRoot, now });
      const repository = createUC01RealRepositoryAdapter({
        repoRoot: options.repoRoot,
        repositoryId,
        snapshotDigest: snapshot.digest,
        excerptStore,
        verifySnapshot,
        snapshotManifest: snapshot.manifest,
        snapshotHasOmittedFiles: snapshot.hasOmittedFiles,
        snapshotOmittedFiles: snapshot.omittedFiles,
      });
      const cont = createUC01DurableContinuationAdapter(options.storeRoot);
      const telemetry = createUC01SafeTelemetryAdapter();
      const controlledRepo = wrapControlledRepoForFixture(repository);
      const ports: AssessmentPorts = {
        ...policy,
        ...accounting,
        proposeAssessment: resolvedModel.adapter.proposeAssessment.bind(resolvedModel.adapter),
        ...controlledRepo,
        ...cont,
        ...telemetry,
        provenance: 'mock',
      };
      const controlledContext: TrustedContext = {
        ...context,
        limits: fixtureLimits,
        evidenceRegistry: evidenceRegistry.map(entry => ({ ...entry, provenance: 'mock' as const })),
      };
      const controlledCeiling = {
        inputTokens: 500,
        outputTokens: 250,
        totalTokens: 750,
        costUnits: 750,
        pricingId: 'uc01-fixture-token-units-v1',
      };
      return new IssueAssessor({ ports, excerpts: repository, now, profileId: 'uc01-fixture-v1', ceiling: controlledCeiling }).assessIssue(invocation, controlledContext);
    }
    const composed = createUC01ProductionAssessor({
      binding,
      catalogDigest: sha256Text(JSON.stringify(catalog)),
      limits: DEFAULT_LIMITS,
      pricing: DEFAULT_PRICING,
      ceiling,
      repoRoot: options.repoRoot,
      storeRoot: options.storeRoot,
      modelAdapter: resolvedModel.adapter,
      policyOptions: options.policyOptions,
      excerptStore,
      verifySnapshot,
      snapshotManifest: snapshot.manifest,
      snapshotHasOmittedFiles: snapshot.hasOmittedFiles,
      snapshotOmittedFiles: snapshot.omittedFiles,
      now,
    });
    if (composed.status !== 'ready') {
      return { error: composed.reasonCode };
    }
    return composed.assessor.assessIssue(invocation, context);
  };

  const acceptAssessedOutcome = (
    rawOutcome: Outcome | { error: string },
    key: string,
    fingerprint: string,
    triageId: string,
    expectedVersion: number,
  ): { ok: true; outcome: Extract<Outcome, { status: 'assessed' | 'needs-info' }> } | { ok: false; result: ServiceResult<unknown> } => {
    if ('error' in rawOutcome) {
      saveIdempotency(key, { state: 'retryable', fingerprint, triageId, expectedVersion });
      return { ok: false, result: { ok: false, status: 'blocked', reasonCode: rawOutcome.error } };
    }
    if (rawOutcome.status !== 'assessed' && rawOutcome.status !== 'needs-info') {
      if (rawOutcome.status === 'denied' || rawOutcome.status === 'invalid-input' || (rawOutcome.status === 'conflict' && rawOutcome.reasonCode === 'stale-snapshot')) {
        saveIdempotency(key, { state: 'retryable', fingerprint, triageId, expectedVersion });
      }
      const status = rawOutcome.status === 'invalid-input' ? 'invalid-input' : rawOutcome.status === 'conflict' ? 'conflict' : 'blocked';
      const reasonCode = rawOutcome.reasonCode === 'stale-snapshot' ? 'STALE_SNAPSHOT' : (rawOutcome.reasonCode ?? rawOutcome.status.toUpperCase());
      return { ok: false, result: { ok: false, status, reasonCode } };
    }
    return { ok: true, outcome: rawOutcome };
  };

  const checkIdempotencyReplay = (key: string, fingerprint: string): ServiceResult<unknown> | undefined => {
    const cached = loadIdempotency(key);
    if (!cached) return undefined;
    if (cached.fingerprint !== fingerprint) return { ok: false, status: 'conflict', reasonCode: 'CONFLICTING_REPLAY' };
    if (cached.state !== 'retryable') {
      const recovered = recoverCommittedReplay(key, cached);
      return recovered !== undefined ? { ok: true, value: recovered } : { ok: false, status: 'blocked', reasonCode: 'PENDING_RETRY_UNCERTAIN' };
    }
    return undefined;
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

      if (input['repositoryId'] !== undefined) {
        if (typeof input['repositoryId'] !== 'string' || !ID.test(input['repositoryId'])) {
          return { ok: false, status: 'invalid-input', reasonCode: 'INVALID_REQUEST' };
        }
        if (input['repositoryId'] !== configuredRepoId) {
          return { ok: false, status: 'conflict', reasonCode: 'REPOSITORY_MISMATCH' };
        }
      }
      if (rawIssue && rawIssue['id'] !== undefined) {
        if (typeof rawIssue['id'] !== 'string' || !ID.test(rawIssue['id'])) {
          return { ok: false, status: 'invalid-input', reasonCode: 'INVALID_REQUEST' };
        }
      }
      if (rawIssue && rawIssue['url'] !== undefined) {
        if (typeof rawIssue['url'] !== 'string' || !URL.canParse(rawIssue['url'])) {
          return { ok: false, status: 'invalid-input', reasonCode: 'INVALID_REQUEST' };
        }
      }
      const requestedIssueId = rawIssue && typeof rawIssue['id'] === 'string' ? rawIssue['id'] : undefined;
      const issueUrl = rawIssue && typeof rawIssue['url'] === 'string' ? rawIssue['url'] : undefined;

      const fingerprint = createHash('sha256')
        .update(
          JSON.stringify({
            op: 'start',
            issueId: requestedIssueId ?? null,
            ...(issueUrl !== undefined ? { issueUrl } : {}),
            title,
            body,
            repositoryId: input['repositoryId'] ?? null,
          }),
        )
        .digest('hex');
      const replay = checkIdempotencyReplay(key, fingerprint);
      if (replay) return replay;

      const resolvedModel = resolveModelAdapter();
      if (!resolvedModel) {
        return { ok: false, status: 'blocked', reasonCode: 'UC01_PROVIDER_UNCONFIGURED' };
      }

      const uniqueSuffix = randomUUID().slice(0, 8);
      const triageId = `triage-${sha256Text(key).slice(0, 8)}-${uniqueSuffix}`;
      const repositoryId = configuredRepoId;
      let snapshot: CapturedRepositorySnapshot;
      try {
        snapshot = await captureRepositorySnapshot(options.repoRoot, options.storeRoot);
      } catch (err) {
        if (err instanceof SnapshotLimitError) {
          return { ok: false, status: 'blocked', reasonCode: 'SNAPSHOT_TOO_LARGE' };
        }
        if (err instanceof SnapshotDriftError || (err as NodeJS.ErrnoException).code === 'ENOENT') {
          return { ok: false, status: 'conflict', reasonCode: 'STALE_SNAPSHOT' };
        }
        throw err;
      }
      saveIdempotency(key, { state: 'pending', fingerprint, triageId, expectedVersion: 0 });
      const catalog = options.catalog ?? DEFAULT_CATALOG;
      const issueId = requestedIssueId ?? `issue-${uniqueSuffix}`;
      const reportText = issueUrl ? `${title}\n\n${body}\n\nURL: ${issueUrl}` : `${title}\n\n${body}`;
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

      const accepted = acceptAssessedOutcome(await runAssessment(invocation, repositoryId, snapshot, catalog, resolvedModel), key, fingerprint, triageId, 0);
      if (!accepted.ok) return accepted.result;
      const outcome = accepted.outcome;

      const response = {
        triageId,
        version: 1,
        status: outcome.status,
        outcome,
        invocation,
        ...(outcome.status === 'needs-info' && outcome.continuationRef ? { continuationRef: outcome.continuationRef } : {}),
      };
      const record: TriageSessionRecord = {
        triageId,
        version: 1,
        repositoryId,
        snapshotDigest: snapshot.digest,
        catalog,
        invocation,
        outcome,
        answers: [],
        lastOperationFingerprint: fingerprint,
        replayResults: { [key]: { fingerprint, result: response } },
      };
      saveSession(record);
      saveIdempotency(key, { state: 'committed', fingerprint, triageId, expectedVersion: 0, result: response });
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
      const rawAnswers = input['answers'];
      const validAnswers = Array.isArray(rawAnswers) && rawAnswers.length > 0 && rawAnswers.every((a): a is string => typeof a === 'string' && a.trim().length > 0);
      if (!id || !key || expectedVersion === undefined || !validAnswers) {
        return { ok: false, status: 'invalid-input', reasonCode: 'INVALID_REQUEST' };
      }
      const answers = rawAnswers.map(a => a.trim());
      if (input['questionId'] !== undefined && (typeof input['questionId'] !== 'string' || !input['questionId'].trim())) {
        return { ok: false, status: 'invalid-input', reasonCode: 'INVALID_REQUEST' };
      }
      const requestedQuestionId = typeof input['questionId'] === 'string' ? input['questionId'].trim() : undefined;
      if (requestedQuestionId !== undefined && answers.length !== 1) {
        return { ok: false, status: 'invalid-input', reasonCode: 'INVALID_REQUEST' };
      }

      const fingerprint = createHash('sha256')
        .update(JSON.stringify({ op: 'answer', id, expectedVersion, questionId: requestedQuestionId ?? null, answers }))
        .digest('hex');
      const replay = checkIdempotencyReplay(key, fingerprint);
      if (replay) return replay;

      const rec = loadSession(id);
      if (!rec) return { ok: false, status: 'not-found', reasonCode: 'UNKNOWN_TRIAGE' };
      if (rec.version !== expectedVersion) return { ok: false, status: 'conflict', reasonCode: 'STALE_VERSION' };
      if (rec.outcome.status !== 'needs-info') return { ok: false, status: 'conflict', reasonCode: 'NOT_WAITING_FOR_ANSWERS' };
      let snapshot: CapturedRepositorySnapshot;
      try {
        snapshot = await captureRepositorySnapshot(options.repoRoot, options.storeRoot);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (err instanceof SnapshotLimitError || err instanceof SnapshotDriftError || code === 'ENOENT') {
          return { ok: false, status: 'conflict', reasonCode: 'STALE_SNAPSHOT' };
        }
        throw err;
      }
      if (snapshot.digest !== rec.snapshotDigest) {
        return { ok: false, status: 'conflict', reasonCode: 'STALE_SNAPSHOT' };
      }

      const resolvedModel = resolveModelAdapter();
      if (!resolvedModel) return { ok: false, status: 'blocked', reasonCode: 'UC01_PROVIDER_UNCONFIGURED' };

      const priorQuestions = rec.outcome.assessment.questions;
      const mappedAnswers = answers.map((text, idx) => ({
        questionId: requestedQuestionId ?? priorQuestions[idx]?.id ?? `q-${idx + 1}`,
        text,
      }));
      const nextAnswers = [...rec.answers, ...mappedAnswers];
      const priorAnswerEvidence = rec.answers.map((a, idx) => {
        const content = `Prior answer to ${a.questionId}: ${a.text}`;
        return {
          id: `prior-ans-${idx + 1}`,
          sourceRef: `${rec.invocation.issue.id}:${a.questionId}`,
          content,
          digest: sha256Text(content),
        };
      });
      const attemptId = randomUUID().slice(0, 8);
      saveIdempotency(key, { state: 'pending', fingerprint, triageId: rec.triageId, expectedVersion });

      const nextInvocation: Invocation = {
        ...rec.invocation,
        runId: `${rec.triageId}-run-${rec.version + 1}-${attemptId}`,
        invocationId: `${rec.triageId}-inv-${rec.version + 1}-${attemptId}`,
        continuationRef: rec.outcome.continuationRef,
        suppliedEvidence: [...rec.invocation.suppliedEvidence, ...priorAnswerEvidence],
        answers: mappedAnswers,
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

      const accepted = acceptAssessedOutcome(
        await runAssessment(nextInvocation, rec.repositoryId, snapshot, rec.catalog, resolvedModel, continuation),
        key,
        fingerprint,
        rec.triageId,
        expectedVersion,
      );
      if (!accepted.ok) return accepted.result;
      const outcome = accepted.outcome;

      const response = {
        triageId: rec.triageId,
        version: rec.version + 1,
        status: outcome.status,
        outcome,
        ...(outcome.status === 'needs-info' && outcome.continuationRef ? { continuationRef: outcome.continuationRef } : {}),
      };
      const updated: TriageSessionRecord = {
        ...rec,
        version: rec.version + 1,
        outcome,
        answers: nextAnswers,
        lastOperationFingerprint: fingerprint,
        replayResults: { ...rec.replayResults, [key]: { fingerprint, result: response } },
      };
      saveSession(updated);
      saveIdempotency(key, { state: 'committed', fingerprint, triageId: updated.triageId, expectedVersion, result: response });
      return { ok: true, value: response };
    },
  };
}
