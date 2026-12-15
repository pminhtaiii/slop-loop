import { createHash, randomUUID } from 'node:crypto';
import { IssueAssessor } from '../uc01/assess.ts';
import type { AssessmentPorts } from '../uc01/assessment-ports.ts';
import { projectCitations } from './uc01-http-store.ts';
import { sha256Text, fixtureLimits, type Catalog, type Continuation, type Evidence, type Invocation, type Outcome, type TrustedContext } from '../uc01/contracts.ts';
import {
  buildUC01IntakeEvidence,
  createUC01DurableAccountingAdapter,
  createUC01DurableContinuationAdapter,
  createUC01PolicyGuardAdapter,
  createUC01ProductionPolicyAdapter,
  createUC01ProductionAssessor,
  createUC01RealRepositoryAdapter,
  createUC01SafeTelemetryAdapter,
} from '../uc01/real-adapters.ts';
import type { ConsoleUc01Port } from './console-server.ts';
import {
  acceptAssessedOutcome,
  buildPriorAnswerEvidence,
  captureRepositorySnapshot,
  createUc01HttpStore,
  DEFAULT_UC01_CEILING as ceiling,
  DEFAULT_UC01_CATALOG as DEFAULT_CATALOG,
  DEFAULT_UC01_LIMITS as DEFAULT_LIMITS,
  DEFAULT_UC01_PRICING as DEFAULT_PRICING,
  isPlainObject,
  resolveSnapshotDigest,
  resolveUc01ModelAdapter,
  SnapshotDriftError,
  SnapshotLimitError,
  wrapControlledRepoForFixture,
  type CapturedRepositorySnapshot,
  type TriageSessionRecord,
  type Uc01HttpServiceOptions,
} from './uc01-http-support.ts';

import type { ServiceResult } from './evaluation-service-types.ts';
import { dispatchConsoleUc01Route } from './uc01-http-routes.ts';
export { dispatchConsoleUc01Route, type Uc01HttpServiceOptions };

type Citation = NonNullable<TriageSessionRecord['citations']>[number];
const ID = /^[A-Za-z0-9._:-]{1,128}$/u;

export function createUc01HttpService(options: Uc01HttpServiceOptions): ConsoleUc01Port {
  const { loadSession, saveSession, loadIdempotency, saveIdempotency, markPending, withSessionLock, claimIdempotency } = createUc01HttpStore(options.storeRoot);
  const now = options.now ?? Date.now;
  const configuredRepoId = options.repositoryId ?? 'repo-1';

  const resolveModelAdapter = () => resolveUc01ModelAdapter(options, DEFAULT_PRICING, ceiling);

  const runAssessment = async (
    invocation: Invocation,
    repositoryId: string,
    snapshot: CapturedRepositorySnapshot,
    catalog: Catalog,
    resolvedModel: { adapter: Pick<AssessmentPorts, 'proposeAssessment'>; isControlled: boolean },
    citations: Citation[],
    continuation?: Continuation,
  ): Promise<Outcome | { error: string }> => {
    const collect = (entries: readonly Evidence[]): void => {
      citations.push(...projectCitations(entries, excerptStore));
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
      const policy =
        options.fetch && !options.modelAdapter && !options.policyOptions?.allow
          ? createUC01ProductionPolicyAdapter({ verifySnapshot })
          : createUC01PolicyGuardAdapter(options.policyOptions ? { ...options.policyOptions, verifySnapshot } : { verifySnapshot });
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
      return new IssueAssessor({ ports, excerpts: repository, now, profileId: 'uc01-fixture-v1', ceiling: controlledCeiling }).assessIssue(invocation, controlledContext, collect);
    }
    const composed = createUC01ProductionAssessor({
      binding,
      catalogDigest: sha256Text(JSON.stringify(catalog)),
      limits: DEFAULT_LIMITS,
      pricing: DEFAULT_PRICING,
      ceiling,
      repoRoot: options.repoRoot,
      storeRoot: options.storeRoot,
      report: invocation.issue.originalReport,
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
    return composed.assessor.assessIssue(invocation, context, collect);
  };

  const releaseClaimIfUndispatched = (key: string, fingerprint: string, triageId: string, expectedVersion: number): void => {
    const current = loadIdempotency(key);
    if (!current || current.state === 'claimed') {
      saveIdempotency(key, { state: 'retryable', fingerprint, triageId, expectedVersion });
    }
  };

  return {
    async startTriage(input: unknown): Promise<ServiceResult<unknown>> {
      if (!isPlainObject(input)) return { ok: false, status: 'invalid-input', reasonCode: 'INVALID_REQUEST' };
      const key = typeof input['idempotencyKey'] === 'string' && input['idempotencyKey'].trim() ? input['idempotencyKey'].trim() : undefined;
      const rawIssue = isPlainObject(input['issue']) ? input['issue'] : undefined;
      const title = rawIssue && typeof rawIssue['title'] === 'string' ? rawIssue['title'] : '';
      const body = rawIssue && typeof rawIssue['body'] === 'string' ? rawIssue['body'] : '';
      if (!key || !title.trim() || !body.trim()) {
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
      const uniqueSuffix = randomUUID().slice(0, 8);
      const triageId = `triage-${sha256Text(key).slice(0, 8)}-${uniqueSuffix}`;
      const claim = await claimIdempotency(key, fingerprint, triageId, 0);
      if (!claim.ok) return claim.result;

      const resolvedModel = resolveModelAdapter();
      if (!resolvedModel) {
        releaseClaimIfUndispatched(key, fingerprint, triageId, 0);
        return { ok: false, status: 'blocked', reasonCode: 'UC01_PROVIDER_UNCONFIGURED' };
      }

      const repositoryId = configuredRepoId;
      let snapshot: CapturedRepositorySnapshot;
      try {
        snapshot = await captureRepositorySnapshot(options.repoRoot, options.storeRoot);
      } catch (err) {
        releaseClaimIfUndispatched(key, fingerprint, triageId, 0);
        if (err instanceof SnapshotLimitError) {
          return { ok: false, status: 'blocked', reasonCode: 'SNAPSHOT_TOO_LARGE' };
        }
        if (err instanceof SnapshotDriftError || (err as NodeJS.ErrnoException).code === 'ENOENT') {
          return { ok: false, status: 'conflict', reasonCode: 'STALE_SNAPSHOT' };
        }
        throw err;
      }
      await markPending(key, { state: 'pending', fingerprint, triageId, expectedVersion: 0 });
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

      const citations: Citation[] = [];
      const accepted = acceptAssessedOutcome(await runAssessment(invocation, repositoryId, snapshot, catalog, resolvedModel, citations), key, fingerprint, triageId, 0, saveIdempotency);
      if (!accepted.ok) return accepted.result;
      const outcome = accepted.outcome;

      const response = {
        triageId,
        version: 1,
        status: outcome.status,
        citations,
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
        citations,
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
          citations: rec.citations,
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
      const claim = await claimIdempotency(key, fingerprint, id, expectedVersion);
      if (!claim.ok) return claim.result;

      try {
        return await withSessionLock(id, async () => {
          const rec = loadSession(id);
          if (!rec) {
            releaseClaimIfUndispatched(key, fingerprint, id, expectedVersion);
            return { ok: false, status: 'not-found', reasonCode: 'UNKNOWN_TRIAGE' };
          }
          if (rec.version !== expectedVersion) {
            releaseClaimIfUndispatched(key, fingerprint, id, expectedVersion);
            return { ok: false, status: 'conflict', reasonCode: 'STALE_VERSION' };
          }
          if (rec.outcome.status !== 'needs-info') {
            releaseClaimIfUndispatched(key, fingerprint, id, expectedVersion);
            return { ok: false, status: 'conflict', reasonCode: 'NOT_WAITING_FOR_ANSWERS' };
          }
          let snapshot: CapturedRepositorySnapshot;
          try {
            snapshot = await captureRepositorySnapshot(options.repoRoot, options.storeRoot);
          } catch (err) {
            releaseClaimIfUndispatched(key, fingerprint, id, expectedVersion);
            const code = (err as NodeJS.ErrnoException).code;
            if (err instanceof SnapshotLimitError || err instanceof SnapshotDriftError || code === 'ENOENT') {
              return { ok: false, status: 'conflict', reasonCode: 'STALE_SNAPSHOT' };
            }
            throw err;
          }
          if (snapshot.digest !== rec.snapshotDigest) {
            releaseClaimIfUndispatched(key, fingerprint, id, expectedVersion);
            return { ok: false, status: 'conflict', reasonCode: 'STALE_SNAPSHOT' };
          }

          const resolvedModel = resolveModelAdapter();
          if (!resolvedModel) {
            releaseClaimIfUndispatched(key, fingerprint, id, expectedVersion);
            return { ok: false, status: 'blocked', reasonCode: 'UC01_PROVIDER_UNCONFIGURED' };
          }

          const priorQuestions = rec.outcome.assessment.questions;
          const currentAssessmentId = rec.outcome.assessment.assessmentId;
          const mappedAnswers = answers.map((text, idx) => {
            const questionId = requestedQuestionId ?? priorQuestions[idx]?.id ?? `q-${idx + 1}`;
            const matchedQuestion = priorQuestions.find(q => q.id === questionId);
            return {
              questionId,
              text,
              questionText: matchedQuestion?.text,
              assessmentId: currentAssessmentId,
            };
          });
          const nextAnswers = [...rec.answers, ...mappedAnswers];
          const priorAnswerEvidence = buildPriorAnswerEvidence(rec.invocation.issue.id, rec.answers);
          const attemptId = randomUUID().slice(0, 8);
          await markPending(key, { state: 'pending', fingerprint, triageId: rec.triageId, expectedVersion });

          const nextInvocation: Invocation = {
            ...rec.invocation,
            runId: `${rec.triageId}-run-${rec.version + 1}-${attemptId}`,
            invocationId: `${rec.triageId}-inv-${rec.version + 1}-${attemptId}`,
            continuationRef: rec.outcome.continuationRef,
            suppliedEvidence: [...rec.invocation.suppliedEvidence, ...priorAnswerEvidence],
            answers: mappedAnswers.map(a => ({ questionId: a.questionId, text: a.text })),
          };
          const continuation: Continuation = {
            taskId: rec.invocation.taskId,
            issueId: rec.invocation.issue.id,
            reportDigest: rec.invocation.issue.reportDigest,
            repositoryId: rec.repositoryId,
            repositorySnapshotDigest: rec.snapshotDigest,
            configId: 'uc01-console-config',
            configVersion: '1',
            priorAssessmentId: currentAssessmentId,
            questions: rec.outcome.assessment.questions,
          };

          const citations: Citation[] = [];
          const accepted = acceptAssessedOutcome(
            await runAssessment(nextInvocation, rec.repositoryId, snapshot, rec.catalog, resolvedModel, citations, continuation),
            key,
            fingerprint,
            rec.triageId,
            expectedVersion,
            saveIdempotency,
          );
          if (!accepted.ok) return accepted.result;
          const outcome = accepted.outcome;

          const latestBeforeSave = loadSession(id);
          if (!latestBeforeSave || latestBeforeSave.version !== expectedVersion) {
            return { ok: false, status: 'conflict', reasonCode: 'STALE_VERSION' };
          }
          const response = {
            triageId: rec.triageId,
            version: rec.version + 1,
            status: outcome.status,
            citations,
            outcome,
            ...(outcome.status === 'needs-info' && outcome.continuationRef ? { continuationRef: outcome.continuationRef } : {}),
          };
          const updated: TriageSessionRecord = {
            ...rec,
            version: rec.version + 1,
            citations,
            outcome,
            answers: nextAnswers,
            lastOperationFingerprint: fingerprint,
            replayResults: { ...rec.replayResults, [key]: { fingerprint, result: response } },
          };
          saveSession(updated);
          saveIdempotency(key, { state: 'committed', fingerprint, triageId: updated.triageId, expectedVersion, result: response });
          return { ok: true, value: response };
        });
      } catch (err) {
        releaseClaimIfUndispatched(key, fingerprint, id, expectedVersion);
        throw err;
      }
    },
  };
}
