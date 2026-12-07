import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import { isProtectedPayload } from '../foundation/telemetry.ts';
import { BudgetTracker } from '../persistence/accounting.ts';
import { UC01AccountingAdapter } from '../persistence/adapters/uc01-adapter.ts';
import { DurableStore } from '../persistence/store.ts';
import type { AssessmentPorts, OperationContext, ReserveCeiling, SafeEvent } from './assessment-ports.ts';
import { composeIssueAssessor, COMPOSITION_VERSION, type AdapterDelivery, type CompositionResult } from './compose.ts';
import { sha256Text, type Assessment, type Limits, type Usage } from './contracts.ts';
import type { Pricing, ProductionBinding, ProductionProfile } from './production-profile.ts';
import { createUC01RealRepositoryAdapter } from './real-repository.ts';
import { getTrustedUC01ModelDelivery } from './real-model.ts';

export { buildUC01IntakeEvidence, createUC01RealRepositoryAdapter, type UC01RealRepositoryOptions } from './real-repository.ts';
export { createUC01RealModelAdapter, resolveUC01ProviderFromEnv, type UC01RealModelOptions } from './real-model.ts';

export const UC01_DEFAULT_REVISION = 'a'.repeat(40);

export interface UC01PolicyDecision {
  readonly ok: true;
}

export interface UC01PolicyDenial {
  readonly ok: false;
  readonly status: 'denied' | 'pending-approval';
  readonly reasonCode: string;
}

export interface UC01PolicyGuardOptions {
  readonly allow?: (context: OperationContext, action: Readonly<{ kind: 'model' | 'read' | 'search'; inputDigest: string }>) => UC01PolicyDecision | UC01PolicyDenial;
}

export function createUC01PolicyGuardAdapter(options: UC01PolicyGuardOptions = {}): Pick<AssessmentPorts, 'guard'> {
  return {
    async guard(context, action): Promise<unknown> {
      if (isProtectedPayload(context) || isProtectedPayload(action)) {
        return { kind: 'failure', status: 'denied', reasonCode: 'protected-content', eventRef: 'uc05-policy' };
      }
      if (!options.allow) {
        return { kind: 'failure', status: 'denied', reasonCode: 'policy-unavailable', eventRef: 'uc05-policy' };
      }
      const decision = options.allow(context, action);
      if (!decision.ok) {
        return { kind: 'failure', status: decision.status, reasonCode: decision.reasonCode, eventRef: 'uc05-policy' };
      }
      return {
        kind: 'admitted',
        admissionRef: `uc05-adm-${context.requestId}`,
        requestId: context.requestId,
        contextDigest: computeCanonicalSha256(context).slice(7),
      };
    },
  };
}

interface PersistedReservationRecord {
  readonly reservationRef: string;
  readonly requestId: string;
  readonly contextDigest: string;
  readonly state: 'pending' | 'reserved' | 'settling' | 'closed' | 'failed';
  readonly ceiling: ReserveCeiling;
}

export interface UC01DurableAccountingOptions {
  readonly storeRoot: string;
  readonly maxTokensPerTask?: number | undefined;
  readonly maxCostPerTask?: number | undefined;
  readonly now?: (() => number) | undefined;
}

export function createUC01DurableAccountingAdapter(options: UC01DurableAccountingOptions): Pick<AssessmentPorts, 'reserve' | 'settle'> {
  const store = new DurableStore(options.storeRoot);
  const tracker = new BudgetTracker([
    { scope: 'task', kind: 'tokens', limit: options.maxTokensPerTask ?? 500_000, consumed: 0, reservations: [], configurationId: 'uc01-config', version: 1 },
    { scope: 'task', kind: 'cost', limit: options.maxCostPerTask ?? 1_000_000, consumed: 0, reservations: [], configurationId: 'uc01-config', version: 1 },
  ]);
  const adapter = new UC01AccountingAdapter(tracker, store, options.storeRoot);
  const now = options.now ?? Date.now;
  const receiptsDir = join(options.storeRoot, 'uc01-accounting');

  const receiptPath = (reservationRef: string): string => {
    const digest = createHash('sha256').update(reservationRef).digest('hex');
    return join(receiptsDir, `${digest}.json`);
  };

  const loadReceipt = (reservationRef: string): PersistedReservationRecord | undefined => {
    const file = receiptPath(reservationRef);
    if (!existsSync(file)) return undefined;
    return JSON.parse(readFileSync(file, 'utf8')) as PersistedReservationRecord;
  };

  const saveReceipt = (rec: PersistedReservationRecord): void => {
    mkdirSync(receiptsDir, { recursive: true });
    writeFileSync(receiptPath(rec.reservationRef), JSON.stringify(rec), 'utf8');
  };

  const safeTaskContext = (context: OperationContext): OperationContext => ({
    ...context,
    taskId: context.taskId.replace(/[^A-Za-z0-9._-]/gu, '_'),
  });

  const hasOpenJournalReservation = async (taskId: string, ref: string): Promise<boolean> => {
    const journal = await store.loadBudgetJournal(taskId);
    if (!journal) return false;
    return journal.ledgers.some(ledger => ledger.reservations.some(res => res.reservationId === ref || res.keyedId === ref));
  };

  return {
    async reserve(context, admission, ceiling): Promise<unknown> {
      const current = now();
      if (!Number.isSafeInteger(current) || current < 0 || context.deadlineEpochMs <= current) {
        return { kind: 'failure', status: 'timeout', reasonCode: 'deadline-exceeded', eventRef: 'uc04-accounting' };
      }
      const contextDigest = computeCanonicalSha256(context).slice(7);
      if (admission.kind !== 'admitted' || admission.requestId !== context.requestId || admission.contextDigest !== contextDigest) {
        return { kind: 'failure', status: 'conflict', reasonCode: 'accounting-binding', eventRef: 'uc04-accounting' };
      }
      const existingReceipt = loadReceipt(context.requestId);
      if (existingReceipt && existingReceipt.state !== 'failed') {
        return { kind: 'failure', status: 'conflict', reasonCode: 'reservation-binding', eventRef: 'uc04-accounting' };
      }
      const safeCtx = safeTaskContext(context);
      if (await hasOpenJournalReservation(safeCtx.taskId, context.requestId)) {
        return { kind: 'failure', status: 'conflict', reasonCode: 'reservation-binding', eventRef: 'uc04-accounting' };
      }
      saveReceipt({
        reservationRef: context.requestId,
        requestId: context.requestId,
        contextDigest,
        state: 'pending',
        ceiling,
      });
      const res = await adapter.reserve(safeCtx, ceiling);
      if (!res.ok) {
        saveReceipt({
          reservationRef: context.requestId,
          requestId: context.requestId,
          contextDigest,
          state: 'failed',
          ceiling,
        });
        return {
          kind: 'failure',
          status: res.reasonCode === 'call-budget-exhausted' ? 'exhausted' : 'uncertain',
          reasonCode: res.reasonCode ?? 'reservation-failed',
          eventRef: 'uc04-accounting',
        };
      }
      const reservationRef = res.reservationRef ?? context.requestId;
      saveReceipt({
        reservationRef,
        requestId: context.requestId,
        contextDigest,
        state: 'reserved',
        ceiling,
      });
      return { kind: 'reserved', reservationRef, requestId: context.requestId };
    },

    async settle(context, reservationRef, usage): Promise<unknown> {
      const receipt = loadReceipt(reservationRef);
      const contextDigest = computeCanonicalSha256(context).slice(7);
      if (!receipt || receipt.state === 'closed' || receipt.state === 'failed' || receipt.requestId !== context.requestId || receipt.contextDigest !== contextDigest) {
        return { kind: 'failure', status: 'conflict', reasonCode: 'reservation-binding', eventRef: 'uc04-accounting' };
      }
      const safeCtx = safeTaskContext(context);
      if (receipt.state === 'pending' || receipt.state === 'settling') {
        const stillOpen = await hasOpenJournalReservation(safeCtx.taskId, reservationRef);
        if (!stillOpen) {
          saveReceipt({ ...receipt, state: 'closed' });
          return { kind: 'failure', status: 'conflict', reasonCode: 'reservation-binding', eventRef: 'uc04-accounting' };
        }
      }
      const uncertain =
        usage.state !== 'settled' ||
        usage.reservationRef !== reservationRef ||
        usage.totalTokens !== usage.inputTokens + usage.outputTokens ||
        usage.inputTokens > receipt.ceiling.inputTokens ||
        usage.outputTokens > receipt.ceiling.outputTokens ||
        usage.totalTokens > receipt.ceiling.totalTokens ||
        usage.costUnits > receipt.ceiling.costUnits;
      const charge: Usage = uncertain
        ? {
            inputTokens: receipt.ceiling.inputTokens,
            outputTokens: receipt.ceiling.outputTokens,
            totalTokens: receipt.ceiling.totalTokens,
            costUnits: receipt.ceiling.costUnits,
            state: 'uncertain',
            reservationRef,
          }
        : usage;
      saveReceipt({ ...receipt, state: 'settling' });
      try {
        const settled = await adapter.settle(safeCtx, reservationRef, charge);
        if (settled.kind !== 'settled' || settled.accountingRef !== context.accountingRef) {
          return { kind: 'failure', status: 'uncertain', reasonCode: 'settlement-uncertain', eventRef: 'uc04-accounting' };
        }
        saveReceipt({ ...receipt, state: 'closed' });
        if (uncertain) {
          return { kind: 'failure', status: 'uncertain', reasonCode: 'usage-uncertain', eventRef: 'uc04-accounting' };
        }
        return { kind: 'settled', accountingRef: settled.accountingRef };
      } catch {
        return { kind: 'failure', status: 'uncertain', reasonCode: 'settlement-uncertain', eventRef: 'uc04-accounting' };
      }
    },
  };
}

export function createUC01DurableContinuationAdapter(storeRoot: string): Pick<AssessmentPorts, 'bindContinuation' | 'resolveContinuation'> {
  const dir = join(storeRoot, 'uc01-continuations');
  const fileFor = (ref: string): string => join(dir, `${createHash('sha256').update(ref).digest('hex')}.json`);

  return {
    async bindContinuation(context, assessment: Assessment): Promise<unknown> {
      mkdirSync(dir, { recursive: true });
      const continuationRef = `uc01-cont-${context.taskId}-${sha256Text(JSON.stringify({ runId: context.runId, q: assessment.questions.map(q => q.id) })).slice(0, 12)}`;
      const continuation = {
        taskId: context.taskId,
        issueId: assessment.issueId,
        reportDigest: assessment.reportDigest,
        repositoryId: context.repositoryId,
        repositorySnapshotDigest: context.repositorySnapshotDigest,
        configId: context.configId,
        configVersion: context.configVersion,
        priorAssessmentId: assessment.assessmentId,
        questions: assessment.questions,
      };
      writeFileSync(fileFor(continuationRef), JSON.stringify(continuation), 'utf8');
      return { kind: 'bound', continuationRef };
    },

    async resolveContinuation(_context, continuationRef): Promise<unknown> {
      const file = fileFor(continuationRef);
      if (!existsSync(file)) {
        return { kind: 'failure', status: 'not-found', reasonCode: 'continuation-not-found', eventRef: 'uc04-continuation' };
      }
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      return { kind: 'resolved', continuation: parsed };
    },
  };
}

export function createUC01SafeTelemetryAdapter(sink?: (event: SafeEvent) => void): Pick<AssessmentPorts, 'emitSafeEvent'> {
  return {
    async emitSafeEvent(event: SafeEvent): Promise<unknown> {
      if (!isProtectedPayload(event)) {
        sink?.(event);
      }
      return { eventRef: event.eventId };
    },
  };
}

export interface UC01ProductionAssessorOptions {
  readonly binding: ProductionBinding;
  readonly catalogDigest: string;
  readonly limits: Limits;
  readonly pricing: Pricing;
  readonly ceiling: ReserveCeiling;
  readonly repoRoot: string;
  readonly storeRoot: string;
  readonly modelAdapter: Pick<AssessmentPorts, 'proposeAssessment'>;
  readonly policyOptions?: UC01PolicyGuardOptions | undefined;
  readonly telemetrySink?: ((event: SafeEvent) => void) | undefined;
  readonly excerptStore?: Map<string, string> | undefined;
  readonly now?: (() => number) | undefined;
}

export function createUC01ProductionAssessor(options: UC01ProductionAssessorOptions): CompositionResult {
  const profile: ProductionProfile = {
    profileId: 'uc01-production-v1',
    binding: options.binding,
    catalogDigest: options.catalogDigest,
    limits: options.limits,
    pricing: options.pricing,
  };
  const policy = createUC01PolicyGuardAdapter(options.policyOptions);
  const accounting = createUC01DurableAccountingAdapter({ storeRoot: options.storeRoot, now: options.now });
  const repository = createUC01RealRepositoryAdapter({
    repoRoot: options.repoRoot,
    repositoryId: options.binding.repositoryId,
    snapshotDigest: options.binding.repositorySnapshotDigest,
    excerptStore: options.excerptStore,
  });
  const continuation = createUC01DurableContinuationAdapter(options.storeRoot);
  const telemetry = createUC01SafeTelemetryAdapter(options.telemetrySink);

  const modelDelivery = getTrustedUC01ModelDelivery(options.modelAdapter);

  const registry: readonly AdapterDelivery[] = [
    {
      id: 'uc05-policy-real',
      component: 'policy',
      contractVersion: 'uc01-consumer-v1',
      revision: UC01_DEFAULT_REVISION,
      provenance: 'real',
      capabilities: ['bound-action-policy', 'current-snapshot', 'cumulative-operation-limits'],
      evidenceRef: 'uc05-policy-v02',
      adapter: policy,
    },
    {
      id: 'uc04-accounting-real',
      component: 'accounting',
      contractVersion: 'uc01-consumer-v1',
      revision: UC01_DEFAULT_REVISION,
      provenance: 'real',
      capabilities: ['durable-task-run-reservation', 'uncertain-ceiling-retained', 'restart-reconciliation'],
      evidenceRef: 'uc04-durable-accounting',
      adapter: accounting,
    },
    {
      id: 'uc01-model-real',
      component: 'model',
      contractVersion: 'uc01-consumer-v1',
      revision: modelDelivery?.revision ?? UC01_DEFAULT_REVISION,
      provenance: modelDelivery?.provenance ?? 'mock',
      capabilities: ['triage-role', 'bounded-provider-dispatch', 'usage-and-pricing'],
      evidenceRef: modelDelivery?.evidenceRef ?? 'unregistered-model-adapter',
      adapter: options.modelAdapter,
    },
    {
      id: 'foundation-repo-real',
      component: 'repository',
      contractVersion: 'uc01-consumer-v1',
      revision: UC01_DEFAULT_REVISION,
      provenance: 'real',
      capabilities: ['guarded-read-search', 'verified-locators', 'protected-content'],
      evidenceRef: 'foundation-guarded-read',
      adapter: repository,
    },
    {
      id: 'uc04-continuation-real',
      component: 'continuation',
      contractVersion: 'uc01-consumer-v1',
      revision: UC01_DEFAULT_REVISION,
      provenance: 'real',
      capabilities: ['durable-immutable-binding'],
      evidenceRef: 'uc04-durable-continuation',
      adapter: continuation,
    },
    {
      id: 'foundation-telemetry-real',
      component: 'telemetry',
      contractVersion: 'uc01-consumer-v1',
      revision: UC01_DEFAULT_REVISION,
      provenance: 'real',
      capabilities: ['sanitized-events'],
      evidenceRef: 'foundation-safe-telemetry',
      adapter: telemetry,
    },
    {
      id: 'uc01-excerpts-real',
      component: 'excerpts',
      contractVersion: 'uc01-consumer-v1',
      revision: UC01_DEFAULT_REVISION,
      provenance: 'real',
      capabilities: ['digest-bound-excerpts'],
      evidenceRef: 'uc01-excerpt-admission',
      adapter: repository,
    },
  ];

  return composeIssueAssessor(
    {
      version: COMPOSITION_VERSION,
      selected: {
        policy: 'uc05-policy-real',
        accounting: 'uc04-accounting-real',
        model: 'uc01-model-real',
        repository: 'foundation-repo-real',
        continuation: 'uc04-continuation-real',
        telemetry: 'foundation-telemetry-real',
        excerpts: 'uc01-excerpts-real',
      },
      profile,
      ceiling: options.ceiling,
    },
    registry,
    options.now,
  );
}
