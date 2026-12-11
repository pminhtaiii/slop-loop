import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import { isProtectedPayload } from '../foundation/telemetry.ts';
import { BudgetTracker } from '../persistence/accounting.ts';
import { UC01AccountingAdapter } from '../persistence/adapters/uc01-adapter.ts';
import { atomicWrite, DurableStore } from '../persistence/store.ts';
import type { AssessmentPorts, OperationContext, ReserveCeiling } from './assessment-ports.ts';
import type { Assessment, Usage } from './contracts.ts';

export { buildUC01IntakeEvidence, createUC01RealRepositoryAdapter, type UC01RealRepositoryOptions } from './real-repository.ts';
export { createUC01RealModelAdapter, getTrustedUC01ModelDelivery, resolveUC01ProviderFromEnv, type UC01RealModelOptions } from './real-model.ts';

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
  readonly verifySnapshot?: (() => Promise<boolean>) | undefined;
}

const TRUSTED_POLICY_DELIVERIES = new WeakMap<Pick<AssessmentPorts, 'guard'>, { readonly guard: AssessmentPorts['guard'] }>();
const TRUSTED_ACCOUNTING_DELIVERIES = new WeakMap<Pick<AssessmentPorts, 'reserve' | 'settle'>, { readonly reserve: AssessmentPorts['reserve']; readonly settle: AssessmentPorts['settle'] }>();
const TRUSTED_CONT_DELIVERIES = new WeakMap<
  Pick<AssessmentPorts, 'bindContinuation' | 'resolveContinuation'>,
  { readonly bindContinuation: AssessmentPorts['bindContinuation']; readonly resolveContinuation: AssessmentPorts['resolveContinuation'] }
>();

export function createUC01PolicyGuardAdapter(options: UC01PolicyGuardOptions = {}): Pick<AssessmentPorts, 'guard'> {
  const adapter: Pick<AssessmentPorts, 'guard'> = Object.freeze({
    async guard(context, action): Promise<unknown> {
      if (isProtectedPayload(context) || isProtectedPayload(action)) {
        return { kind: 'failure', status: 'denied', reasonCode: 'protected-content', eventRef: 'uc05-policy' };
      }
      if (!options.allow) {
        return { kind: 'failure', status: 'denied', reasonCode: 'policy-unavailable', eventRef: 'uc05-policy' };
      }
      if (options.verifySnapshot && !(await options.verifySnapshot())) {
        return { kind: 'failure', status: 'conflict', reasonCode: 'stale-snapshot', eventRef: 'uc05-policy' };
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
  });
  if (!options.allow) {
    TRUSTED_POLICY_DELIVERIES.set(adapter, { guard: adapter.guard });
  }
  return adapter;
}

export function createUC01ProductionPolicyAdapter(options: { readonly verifySnapshot?: (() => Promise<boolean>) | undefined } = {}): Pick<AssessmentPorts, 'guard'> {
  const adapter: Pick<AssessmentPorts, 'guard'> = Object.freeze({
    async guard(context, action): Promise<unknown> {
      if (isProtectedPayload(context) || isProtectedPayload(action)) {
        return { kind: 'failure', status: 'denied', reasonCode: 'protected-content', eventRef: 'uc05-policy' };
      }
      if (!context.taskId.trim() || !context.runId.trim() || !context.requestId.trim() || !context.policyId.trim()) {
        return { kind: 'failure', status: 'denied', reasonCode: 'policy-binding-invalid', eventRef: 'uc05-policy' };
      }
      if (!/^[a-f0-9]{64}$/u.test(action.inputDigest) || (action.kind !== 'model' && action.kind !== 'read' && action.kind !== 'search')) {
        return { kind: 'failure', status: 'denied', reasonCode: 'policy-action-invalid', eventRef: 'uc05-policy' };
      }
      if (context.deadlineEpochMs <= Date.now()) {
        return { kind: 'failure', status: 'timeout', reasonCode: 'deadline-exceeded', eventRef: 'uc05-policy' };
      }
      if (!options.verifySnapshot || !(await options.verifySnapshot())) {
        return { kind: 'failure', status: 'conflict', reasonCode: 'stale-snapshot', eventRef: 'uc05-policy' };
      }
      return {
        kind: 'admitted',
        admissionRef: `uc05-adm-${context.requestId}`,
        requestId: context.requestId,
        contextDigest: computeCanonicalSha256(context).slice(7),
      };
    },
  });
  TRUSTED_POLICY_DELIVERIES.set(adapter, { guard: adapter.guard });
  return adapter;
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
  const createFreshAccountingAdapter = (): UC01AccountingAdapter => {
    const tracker = new BudgetTracker([
      { scope: 'task', kind: 'tokens', limit: options.maxTokensPerTask ?? 500_000, consumed: 0, reservations: [], configurationId: 'uc01-config', version: 1 },
      { scope: 'task', kind: 'cost', limit: options.maxCostPerTask ?? 1_000_000, consumed: 0, reservations: [], configurationId: 'uc01-config', version: 1 },
    ]);
    return new UC01AccountingAdapter(tracker, store, options.storeRoot, now);
  };
  const now = options.now ?? Date.now;
  const receiptsDir = join(options.storeRoot, 'uc01-accounting');

  const receiptPath = (reservationRef: string): string => {
    const digest = createHash('sha256').update(reservationRef).digest('hex');
    return join(receiptsDir, `${digest}.json`);
  };

  type LoadedReceipt = { kind: 'missing' } | { kind: 'malformed' } | { kind: 'ok'; receipt: PersistedReservationRecord };

  const loadReceipt = (reservationRef: string): LoadedReceipt => {
    const file = receiptPath(reservationRef);
    if (!existsSync(file)) return { kind: 'missing' };
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      return { kind: 'malformed' };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { kind: 'malformed' };
    }
    const rec = parsed as Record<string, unknown>;
    const ceiling = rec['ceiling'];
    if (
      typeof rec['reservationRef'] !== 'string' ||
      typeof rec['requestId'] !== 'string' ||
      typeof rec['contextDigest'] !== 'string' ||
      (rec['state'] !== 'pending' && rec['state'] !== 'reserved' && rec['state'] !== 'settling' && rec['state'] !== 'closed' && rec['state'] !== 'failed') ||
      !ceiling ||
      typeof ceiling !== 'object' ||
      Array.isArray(ceiling)
    ) {
      return { kind: 'malformed' };
    }
    const c = ceiling as Record<string, unknown>;
    if (
      typeof c['inputTokens'] !== 'number' ||
      typeof c['outputTokens'] !== 'number' ||
      typeof c['totalTokens'] !== 'number' ||
      typeof c['costUnits'] !== 'number' ||
      typeof c['pricingId'] !== 'string'
    ) {
      return { kind: 'malformed' };
    }
    return { kind: 'ok', receipt: rec as unknown as PersistedReservationRecord };
  };

  const saveReceipt = async (rec: PersistedReservationRecord): Promise<void> => {
    mkdirSync(receiptsDir, { recursive: true });
    await atomicWrite(receiptPath(rec.reservationRef), JSON.stringify(rec));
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

  const isDeadlineExceeded = (deadlineEpochMs: number): boolean => {
    const current = now();
    return !Number.isSafeInteger(current) || current < 0 || deadlineEpochMs <= current;
  };

  const acctAdapter: Pick<AssessmentPorts, 'reserve' | 'settle'> = Object.freeze({
    async reserve(context, admission, ceiling): Promise<unknown> {
      if (isDeadlineExceeded(context.deadlineEpochMs)) {
        return { kind: 'failure', status: 'timeout', reasonCode: 'deadline-exceeded', eventRef: 'uc04-accounting' };
      }
      const contextDigest = computeCanonicalSha256(context).slice(7);
      if (admission.kind !== 'admitted' || admission.requestId !== context.requestId || admission.contextDigest !== contextDigest) {
        return { kind: 'failure', status: 'conflict', reasonCode: 'accounting-binding', eventRef: 'uc04-accounting' };
      }
      const safeCtx = safeTaskContext(context);
      return store.withLockRetry(`uc01-acct-${safeCtx.taskId}`, async () => {
        const loaded = loadReceipt(context.requestId);
        if (loaded.kind === 'malformed') {
          return { kind: 'failure', status: 'conflict', reasonCode: 'reservation-binding', eventRef: 'uc04-accounting' };
        }
        const existingReceipt = loaded.kind === 'ok' ? loaded.receipt : undefined;
        const openInJournal = await hasOpenJournalReservation(safeCtx.taskId, context.requestId);
        if (openInJournal) {
          if (
            existingReceipt &&
            existingReceipt.state === 'pending' &&
            existingReceipt.requestId === context.requestId &&
            existingReceipt.contextDigest === contextDigest &&
            existingReceipt.ceiling.inputTokens === ceiling.inputTokens &&
            existingReceipt.ceiling.outputTokens === ceiling.outputTokens &&
            existingReceipt.ceiling.totalTokens === ceiling.totalTokens &&
            existingReceipt.ceiling.costUnits === ceiling.costUnits &&
            existingReceipt.ceiling.pricingId === ceiling.pricingId
          ) {
            if (isDeadlineExceeded(context.deadlineEpochMs)) {
              return { kind: 'failure', status: 'timeout', reasonCode: 'deadline-exceeded', eventRef: 'uc04-accounting' };
            }
            await saveReceipt({ ...existingReceipt, state: 'reserved' });
            return { kind: 'reserved', reservationRef: existingReceipt.reservationRef, requestId: context.requestId };
          }
          return { kind: 'failure', status: 'conflict', reasonCode: 'reservation-binding', eventRef: 'uc04-accounting' };
        }
        if (existingReceipt && existingReceipt.state !== 'failed' && existingReceipt.state !== 'pending') {
          return { kind: 'failure', status: 'conflict', reasonCode: 'reservation-binding', eventRef: 'uc04-accounting' };
        }
        if (isDeadlineExceeded(context.deadlineEpochMs)) {
          return { kind: 'failure', status: 'timeout', reasonCode: 'deadline-exceeded', eventRef: 'uc04-accounting' };
        }
        await saveReceipt({
          reservationRef: context.requestId,
          requestId: context.requestId,
          contextDigest,
          state: 'pending',
          ceiling,
        });
        if (isDeadlineExceeded(context.deadlineEpochMs)) {
          await saveReceipt({
            reservationRef: context.requestId,
            requestId: context.requestId,
            contextDigest,
            state: 'failed',
            ceiling,
          });
          return { kind: 'failure', status: 'timeout', reasonCode: 'deadline-exceeded', eventRef: 'uc04-accounting' };
        }
        const res = await createFreshAccountingAdapter().reserve(safeCtx, ceiling);
        if (!res.ok) {
          await saveReceipt({
            reservationRef: context.requestId,
            requestId: context.requestId,
            contextDigest,
            state: 'failed',
            ceiling,
          });
          return {
            kind: 'failure',
            status: res.reasonCode === 'deadline-exceeded' ? 'timeout' : res.reasonCode === 'call-budget-exhausted' ? 'exhausted' : 'uncertain',
            reasonCode: res.reasonCode ?? 'reservation-failed',
            eventRef: 'uc04-accounting',
          };
        }
        const reservationRef = res.reservationRef ?? context.requestId;
        await saveReceipt({
          reservationRef,
          requestId: context.requestId,
          contextDigest,
          state: 'reserved',
          ceiling,
        });
        return { kind: 'reserved', reservationRef, requestId: context.requestId };
      });
    },

    async settle(context, reservationRef, usage): Promise<unknown> {
      const contextDigest = computeCanonicalSha256(context).slice(7);
      const safeCtx = safeTaskContext(context);
      return store.withLockRetry(`uc01-acct-${safeCtx.taskId}`, async () => {
        const loaded = loadReceipt(reservationRef);
        if (loaded.kind !== 'ok') {
          return { kind: 'failure', status: 'conflict', reasonCode: 'reservation-binding', eventRef: 'uc04-accounting' };
        }
        const receipt = loaded.receipt;
        if (receipt.state === 'closed' || receipt.state === 'failed' || receipt.requestId !== context.requestId || receipt.contextDigest !== contextDigest) {
          return { kind: 'failure', status: 'conflict', reasonCode: 'reservation-binding', eventRef: 'uc04-accounting' };
        }
        if (receipt.state === 'pending' || receipt.state === 'settling') {
          const stillOpen = await hasOpenJournalReservation(safeCtx.taskId, reservationRef);
          if (!stillOpen) {
            await saveReceipt({ ...receipt, state: 'closed' });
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
        await saveReceipt({ ...receipt, state: 'settling' });
        try {
          const settled = await createFreshAccountingAdapter().settle(safeCtx, reservationRef, charge);
          if (settled.kind !== 'settled' || settled.accountingRef !== context.accountingRef) {
            return { kind: 'failure', status: 'uncertain', reasonCode: 'settlement-uncertain', eventRef: 'uc04-accounting' };
          }
          await saveReceipt({ ...receipt, state: 'closed' });
          if (uncertain) {
            return { kind: 'failure', status: 'uncertain', reasonCode: 'usage-uncertain', eventRef: 'uc04-accounting' };
          }
          return { kind: 'settled', accountingRef: settled.accountingRef };
        } catch {
          return { kind: 'failure', status: 'uncertain', reasonCode: 'settlement-uncertain', eventRef: 'uc04-accounting' };
        }
      });
    },
  });
  TRUSTED_ACCOUNTING_DELIVERIES.set(acctAdapter, { reserve: acctAdapter.reserve, settle: acctAdapter.settle });
  return acctAdapter;
}

export function createUC01DurableContinuationAdapter(storeRoot: string): Pick<AssessmentPorts, 'bindContinuation' | 'resolveContinuation'> {
  const dir = join(storeRoot, 'uc01-continuations');
  const fileFor = (ref: string): string => join(dir, `${createHash('sha256').update(ref).digest('hex')}.json`);

  const contAdapter: Pick<AssessmentPorts, 'bindContinuation' | 'resolveContinuation'> = Object.freeze({
    async bindContinuation(context, assessment: Assessment): Promise<unknown> {
      mkdirSync(dir, { recursive: true });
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
      const recordDigest = computeCanonicalSha256(continuation).slice(7);
      const continuationRef = `uc01-cont-${context.taskId}-${recordDigest.slice(0, 12)}`;
      const file = fileFor(continuationRef);
      const encoded = JSON.stringify(continuation);
      if (existsSync(file)) {
        const existingRaw = readFileSync(file, 'utf8');
        if (existingRaw !== encoded) {
          return { kind: 'failure', status: 'conflict', reasonCode: 'continuation-binding', eventRef: 'uc04-continuation' };
        }
        return { kind: 'bound', continuationRef };
      }
      await atomicWrite(file, encoded);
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
  });
  TRUSTED_CONT_DELIVERIES.set(contAdapter, {
    bindContinuation: contAdapter.bindContinuation,
    resolveContinuation: contAdapter.resolveContinuation,
  });
  return contAdapter;
}

export { createUC01ProductionAssessor, createUC01SafeTelemetryAdapter, isTrustedUC01TelemetryAdapter, type UC01ProductionAssessorOptions } from './real-production.ts';

export function isTrustedUC01PolicyAdapter(adapter: Pick<AssessmentPorts, 'guard'>): boolean {
  return TRUSTED_POLICY_DELIVERIES.get(adapter)?.guard === adapter.guard && Object.isFrozen(adapter);
}

export function isTrustedUC01AccountingAdapter(adapter: Pick<AssessmentPorts, 'reserve' | 'settle'>): boolean {
  const entry = TRUSTED_ACCOUNTING_DELIVERIES.get(adapter);
  return Boolean(entry && entry.reserve === adapter.reserve && entry.settle === adapter.settle && Object.isFrozen(adapter));
}

export function isTrustedUC01ContinuationAdapter(adapter: Pick<AssessmentPorts, 'bindContinuation' | 'resolveContinuation'>): boolean {
  const entry = TRUSTED_CONT_DELIVERIES.get(adapter);
  return Boolean(entry && entry.bindContinuation === adapter.bindContinuation && entry.resolveContinuation === adapter.resolveContinuation && Object.isFrozen(adapter));
}
