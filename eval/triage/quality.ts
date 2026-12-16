/** Single-turn UC-01 model-quality driver. No filesystem tools or dispatch are exposed to the model. */
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { DEFAULT_UC01_CEILING as ceiling, DEFAULT_UC01_PRICING as pricing, DEFAULT_UC01_LIMITS } from '../../src/runtime/uc01-http-support.ts';
import { failed, observedUsage } from '../../src/uc01/assessment-protocol.ts';
import type { Admission, ModelRequest, OperationContext } from '../../src/uc01/assessment-ports.ts';
import { sha256Text, validateIntake, validateModelResponse, validateOutcome, type PublicCase, type TrustedContext, type Outcome } from '../../src/uc01/contracts.ts';
import { createUC01ProductionPolicyAdapter, createUC01DurableAccountingAdapter, createUC01RealModelAdapter, createUC01DurableContinuationAdapter } from '../../src/uc01/real-adapters.ts';
import { buildUC01IntakeEvidence } from '../../src/uc01/real-repository.ts';
import { bindClarification, projectClarification } from '../../src/uc01/clarify.ts';
import { projectRecommendation } from '../../src/uc01/recommend.ts';

const limits = {
  ...DEFAULT_UC01_LIMITS,
  modelCalls: 11,
  perCallTimeoutMs: 15000,
  wallTimeMs: 55000,
  inputTokens: 11 * ceiling.inputTokens,
  outputTokens: 11 * ceiling.outputTokens,
  totalTokens: 11 * ceiling.totalTokens,
  costUnits: 11 * ceiling.costUnits,
};
export const qualityProfile = {
  limits,
  pricing,
  ceiling,
  requestedModel: 'gemini-3.5-flash-lite',
  endpoint: 'https://generativelanguage.googleapis.com/v1beta/models',
  temperature: 0,
  retryStepMs: 250,
};
export const instructions = {
  baseline: 'Last model call. No tools are available.',
  grounded:
    'Last model call. No tools are available. Assess only the supplied evidence. Check every decision against the catalog and every assertion against the report. Ask only for information that would change a decision.',
};
interface Settings {
  apiKey: string;
  storeRoot: string;
  treatment: keyof typeof instructions;
  log: (event: Record<string, unknown>) => void;
}
/** A model proposal may contain arbitrary extra fields. Only adapter failures identify transport errors. */
export function providerFailure(raw: unknown): string | undefined {
  return raw && typeof raw === 'object' && 'kind' in raw && raw.kind === 'failure' && 'reasonCode' in raw && typeof raw.reasonCode === 'string' ? raw.reasonCode : undefined;
}
export function retryDelay(reason: unknown, attempt: number): number {
  return reason === 'provider-http-503' && Number.isInteger(attempt) && attempt >= 0 && attempt < 10 ? (attempt + 1) * qualityProfile.retryStepMs : 0;
}

export function qualityInput(input: PublicCase['input'], context: TrustedContext, treatment: keyof typeof instructions): Omit<ModelRequest, 'reservationRef'> {
  const { originalReport, reportDigest } = input.invocation.issue;
  if (sha256Text(originalReport) !== reportDigest || input.invocation.answers.length || input.invocation.suppliedEvidence.length) throw new Error('Unexpected quality input');
  const invocation = {
    ...input.invocation,
    invocationId: 'invocation',
    taskId: 'task',
    runId: 'run',
    repositoryId: 'repository',
    issue: { id: 'issue', title: 'Issue report', originalReport, reportDigest },
  };
  const report = buildUC01IntakeEvidence(invocation, new Map())[0];
  if (!report) throw new Error('Missing report');
  return { role: 'triage', progress: instructions[treatment], invocation, priorQuestions: [], catalog: context.catalog, evidence: [{ evidence: report, boundedExcerpt: originalReport }] };
}

async function requestModel(settings: Settings, context: TrustedContext, payload: ReturnType<typeof qualityInput>) {
  const { apiKey, storeRoot, log } = settings;
  const snapshot = sha256Text(JSON.stringify(payload));
  const policy = createUC01ProductionPolicyAdapter({ verifySnapshot: async () => sha256Text(JSON.stringify(payload)) === snapshot });
  const accounting = createUC01DurableAccountingAdapter({ storeRoot, maxTokensPerTask: limits.totalTokens, maxCostPerTask: limits.costUnits });
  const model = createUC01RealModelAdapter({
    gemini: true,
    apiKey,
    endpoint: qualityProfile.endpoint,
    model: qualityProfile.requestedModel,
    pricing,
    maxInputTokens: ceiling.inputTokens,
    maxOutputTokens: ceiling.outputTokens,
  });
  const taskId = randomUUID();
  const binding = {
    taskId,
    runId: taskId,
    repositoryId: 'synthetic',
    workspaceId: 'evaluation',
    repositorySnapshotDigest: snapshot,
    configId: 'quality',
    configVersion: '1',
    policyId: 'model-only',
    policyVersion: '1',
    accountingRef: 'acct-' + taskId,
  };
  const profile = { profileId: 'uc01-production-v1' as const, binding, catalogDigest: sha256Text(JSON.stringify(context.catalog)), limits, pricing };
  const deadlineEpochMs = Date.now() + limits.wallTimeMs;
  for (let attempt = 0; attempt < limits.modelCalls; attempt++) {
    if (Date.now() + 500 >= deadlineEpochMs) break;
    const requestId = taskId + '-' + attempt;
    const operation: OperationContext = { ...binding, invocationId: taskId, operationId: requestId, requestId, deadlineEpochMs, limits };
    const admission = (await policy.guard(operation, { kind: 'model', inputDigest: sha256Text(JSON.stringify(payload)) })) as Admission;
    if (admission.kind !== 'admitted') throw new Error('Policy denial');
    const reservation = (await accounting.reserve(operation, admission, ceiling)) as { kind: string; reservationRef: string };
    if (reservation.kind !== 'reserved') throw new Error('Reservation denied');
    const { reservationRef } = reservation;
    const start = Date.now();
    log({ event: 'reserved', attempt, reservationRef });
    const raw = await model.proposeAssessment(operation, admission, { ...payload, reservationRef });
    const usage = observedUsage(raw, reservationRef, ceiling, profile);
    const reason = providerFailure(raw);
    const settlement = (await accounting.settle(operation, reservationRef, usage)) as { kind: string; reasonCode?: string };
    log({ event: 'response', attempt, ms: Date.now() - start, usage, reason, settlement: settlement.kind });
    if (settlement.kind !== 'settled' && settlement.reasonCode !== 'usage-uncertain') throw new Error('Settlement failed');
    const wait = usage.state === 'uncertain' ? retryDelay(reason, attempt) : 0;
    if (wait) {
      await delay(wait);
      continue;
    }
    if (usage.state !== 'settled' || settlement.kind !== 'settled') throw new Error('Provider usage unavailable');
    return { raw, operation };
  }
  throw new Error('Case deadline');
}

/** Grade against the original invocation. Rebind only the opaque reporter citation after validation. */
export async function observeQuality(input: PublicCase['input'], frozen: TrustedContext, settings: Settings): Promise<{ context: TrustedContext; outcome: Outcome }> {
  const { invocation } = input;
  const payload = qualityInput(input, frozen, settings.treatment);
  const reporter = buildUC01IntakeEvidence(invocation, new Map())[0];
  const ref = frozen.evidenceRegistry.find(e => e.kind === 'reporter');
  if (!reporter || !ref || reporter.contentDigest !== ref.contentDigest) throw new Error('Report mismatch');
  const context = { ...frozen, evidenceRegistry: frozen.evidenceRegistry.map(e => (e === ref ? { ...reporter, id: ref.id } : e)) };
  const intake = bindClarification(invocation, context);
  if (!intake.ok || !validateIntake(invocation, context).ok) throw new Error('Invalid frozen intake');
  const { raw, operation } = await requestModel(settings, context, payload);
  const response = validateModelResponse(raw, { ...context, limits, evidenceRegistry: payload.evidence.map(e => e.evidence) });
  const reject = (reason: string) => ({ context, outcome: failed('error', reason) });
  if (!response.ok) {
    settings.log({ event: 'invalid', path: response.path });
    return reject('invalid-model-output');
  }
  if (response.value.kind !== 'assessment') return reject(response.value.kind === 'failure' ? response.value.reasonCode : 'tool-request');
  const proposal: unknown = JSON.parse(JSON.stringify(response.value.proposal, (key, value: unknown) => (key === 'evidenceIds' && Array.isArray(value) ? value.map(() => ref.id) : value)));
  const clarified = projectClarification(proposal, intake.value, context);
  if (!clarified.ok) return reject(clarified.reasonCode);
  const routed = projectRecommendation(clarified.value, context);
  if (!routed.ok) return reject(routed.reasonCode);
  const assessment = {
    ...routed.value,
    assessmentId: invocation.invocationId + ':assessment',
    issueId: invocation.issue.id,
    reportDigest: invocation.issue.reportDigest,
    repositoryId: context.repositoryId,
    repositorySnapshotDigest: context.repositorySnapshotDigest,
    catalogId: context.catalog.id,
    catalogVersion: context.catalog.version,
    provenance: 'real' as const,
  };
  const eventRef = operation.requestId;
  let outcome: Outcome = { status: 'assessed', assessment, eventRef };
  if (assessment.questions.length) {
    const bound = (await createUC01DurableContinuationAdapter(settings.storeRoot).bindContinuation(
      {
        ...operation,
        taskId: context.taskId,
        runId: context.runId,
        repositoryId: context.repositoryId,
        repositorySnapshotDigest: context.repositorySnapshotDigest,
        configId: context.configId,
        configVersion: context.configVersion,
      },
      assessment,
    )) as { kind: string; continuationRef: string };
    if (!bound.continuationRef) throw new Error('Missing continuation');
    outcome = { status: 'needs-info', assessment, eventRef, continuationRef: bound.continuationRef };
  }
  const validated = validateOutcome(outcome, invocation, context);
  if (!validated.ok) return reject('invalid-model-output');
  return { context, outcome: validated.value };
}
