/** Host-only portable ledger records. Serialized data is validated before it can recreate reservation authority. */
import { computeCanonicalSha256 } from '../contracts/foundation/uc03.ts';
import type { QuestionBudgetProfileV1 } from '../contracts/questions/contracts.ts';
import type {
  QuestionBudgetLedger,
  QuestionBudgetAccountingReceiptV1,
  QuestionBudgetExecutionResultV1,
  QuestionBudgetPricingV1,
  QuestionBudgetRefusalCodeV1,
  QuestionBudgetOperationKindV1,
  QuestionBudgetWorkV1,
} from './budget.ts';
import { COUNTER_KEYS, WORK_KEYS, emptyCounters, counterLimits, fitsCounters, isRecord, type BudgetCounters } from './budget-ledger-counters.ts';
import type { InternalReservation } from './budget-ledger-reservations.ts';

export interface QuestionStoredReservation {
  readonly id: string;
  readonly kind: QuestionBudgetOperationKindV1;
  readonly maximumWork: Readonly<QuestionBudgetWorkV1>;
  readonly counters: Readonly<BudgetCounters>;
  readonly maximumInputTokens: number | null;
  readonly maximumOutputTokens: number | null;
  readonly status: InternalReservation['status'];
  readonly holdReason: QuestionBudgetRefusalCodeV1 | null;
  readonly maxElapsedMs: number;
  readonly settlementDigest: string | null;
}
export interface QuestionBudgetCheckpoint {
  readonly schemaVersion: 'question-ledger-checkpoint/1';
  readonly profileDigest: string;
  readonly pricingDigest: string;
  readonly status: 'open' | 'blocked' | 'cancelled' | 'exhausted';
  readonly reasonCode: QuestionBudgetRefusalCodeV1 | null;
  readonly consumed: Readonly<BudgetCounters>;
  readonly reserved: Readonly<BudgetCounters>;
  readonly nextReservation: number;
  readonly reservations: readonly QuestionStoredReservation[];
}
export interface QuestionBudgetDurability {
  /** Called after a conservative running reservation is captured and before every adapter effect, and after settlement. */
  readonly persist: (record: QuestionBudgetCheckpoint) => Promise<void>;
  readonly restore?: unknown;
}
interface RecoveryOwner {
  capture(): QuestionBudgetCheckpoint;
  flush(): Promise<void>;
  reconcile(id: string, receipt: QuestionBudgetAccountingReceiptV1, elapsedMs: number): Promise<QuestionBudgetExecutionResultV1<void>>;
}
const owners = new WeakMap<QuestionBudgetLedger, RecoveryOwner>();
export const budgetRecordDigest = computeCanonicalSha256;
export function registerQuestionBudgetRecovery(ledger: QuestionBudgetLedger, owner: RecoveryOwner): void {
  owners.set(ledger, owner);
}
export function captureQuestionBudget(ledger: QuestionBudgetLedger): QuestionBudgetCheckpoint | undefined {
  return owners.get(ledger)?.capture();
}
export async function flushQuestionBudget(ledger: QuestionBudgetLedger): Promise<void> {
  const owner = owners.get(ledger);
  if (!owner) throw new TypeError('Question ledger owner unavailable');
  await owner.flush();
}
/** The caller is the trusted accounting owner; never expose this capability through conversation HTTP. */
export async function reconcileQuestionBudget(ledger: QuestionBudgetLedger, id: string, receipt: QuestionBudgetAccountingReceiptV1, elapsedMs: number): Promise<QuestionBudgetExecutionResultV1<void>> {
  return owners.get(ledger)?.reconcile(id, receipt, elapsedMs) ?? { ok: false, reasonCode: 'accounting-unknown' };
}
const kinds: readonly string[] = [
  'snapshot-admission',
  'repository-list',
  'repository-search',
  'repository-read',
  'retrieval-index',
  'retrieval-query',
  'model-call',
  'model-compilation',
  'final-validation',
  'summary',
  'clarification',
];
const reasons: readonly string[] = [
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
];
const integer = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const oneOf = (value: unknown, allowed: readonly string[]): value is string => typeof value === 'string' && allowed.includes(value);
function counters(v: unknown): v is BudgetCounters {
  return isRecord(v) && Object.keys(v).length === COUNTER_KEYS.length && COUNTER_KEYS.every(k => integer(v[k]));
}

function validateCheckpoint(input: unknown, profile: QuestionBudgetProfileV1, pricing?: QuestionBudgetPricingV1): QuestionBudgetCheckpoint | undefined {
  if (
    !isRecord(input) ||
    input['schemaVersion'] !== 'question-ledger-checkpoint/1' ||
    input['profileDigest'] !== budgetRecordDigest(profile) ||
    (pricing ? input['pricingDigest'] !== budgetRecordDigest(pricing) : typeof input['pricingDigest'] !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(input['pricingDigest'])) ||
    !oneOf(input['status'], ['open', 'blocked', 'cancelled', 'exhausted']) ||
    !(input['reasonCode'] === null || oneOf(input['reasonCode'], reasons)) ||
    !counters(input['consumed']) ||
    !counters(input['reserved']) ||
    !integer(input['nextReservation']) ||
    input['nextReservation'] < 1 ||
    !Array.isArray(input['reservations']) ||
    input['reservations'].length > 100000
  )
    return undefined;
  const limits = counterLimits(profile),
    totals = emptyCounters(),
    ids = new Set<string>();
  for (const raw of input['reservations'] as unknown[]) {
    if (
      !isRecord(raw) ||
      typeof raw['id'] !== 'string' ||
      !/^qb-[1-9][0-9]*$/u.test(raw['id']) ||
      ids.has(raw['id']) ||
      Number(raw['id'].slice(3)) >= input['nextReservation'] ||
      !oneOf(raw['kind'], kinds) ||
      !oneOf(raw['status'], ['reserved', 'running', 'held', 'settled', 'released']) ||
      !counters(raw['counters']) ||
      COUNTER_KEYS.some(k => (raw['counters'] as BudgetCounters)[k] > limits[k]) ||
      !isRecord(raw['maximumWork']) ||
      Object.entries(raw['maximumWork']).some(
        ([k, v]) =>
          !WORK_KEYS.includes(k as (typeof WORK_KEYS)[number]) ||
          !integer(v) ||
          v > (raw['counters'] as BudgetCounters)[k as (typeof WORK_KEYS)[number]] ||
          v > limits[k as (typeof WORK_KEYS)[number]],
      ) ||
      !integer(raw['maxElapsedMs']) ||
      raw['maxElapsedMs'] > profile.runtime.maxElapsedMsTask ||
      !(raw['maximumInputTokens'] === null || integer(raw['maximumInputTokens'])) ||
      !(raw['maximumOutputTokens'] === null || integer(raw['maximumOutputTokens'])) ||
      !(raw['holdReason'] === null || oneOf(raw['holdReason'], reasons)) ||
      !(raw['settlementDigest'] === null || (typeof raw['settlementDigest'] === 'string' && /^sha256:[a-f0-9]{64}$/u.test(raw['settlementDigest'])))
    )
      return undefined;
    if (raw['kind'] === 'model-call') {
      if (
        Object.keys(raw['maximumWork']).length !== 0 ||
        !integer(raw['maximumInputTokens']) ||
        !integer(raw['maximumOutputTokens']) ||
        raw['maximumInputTokens'] > profile.runtime.maxInputTokensPerCall ||
        raw['maximumOutputTokens'] > profile.runtime.maxOutputTokensPerCall ||
        raw['maximumInputTokens'] + raw['maximumOutputTokens'] > raw['counters']['billableTokens']
      )
        return undefined;
    } else if (raw['maximumInputTokens'] !== null || raw['maximumOutputTokens'] !== null) {
      return undefined;
    }
    ids.add(raw['id']);
    if (oneOf(raw['status'], ['reserved', 'running', 'held']))
      for (const k of COUNTER_KEYS) {
        totals[k] += raw['counters'][k];
        if (!integer(totals[k])) return undefined;
      }
  }
  if (COUNTER_KEYS.some(k => totals[k] !== (input['reserved'] as BudgetCounters)[k]) || !fitsCounters(input['consumed'], input['reserved'], limits)) return undefined;
  return structuredClone(input) as unknown as QuestionBudgetCheckpoint;
}

/** Rejects incompatible/corrupt state and impossible aggregates; copying alone never validates a checkpoint. */
export function validateQuestionBudgetCheckpoint(input: unknown, profile: QuestionBudgetProfileV1, pricing: QuestionBudgetPricingV1): QuestionBudgetCheckpoint | undefined {
  return validateCheckpoint(input, profile, pricing);
}

/** Structural checkpoint validator for session inspection paths that do not hold the current host pricing. */
export function validateQuestionBudgetCheckpointStructure(input: unknown, profile: QuestionBudgetProfileV1): QuestionBudgetCheckpoint | undefined {
  return validateCheckpoint(input, profile);
}

export function storeQuestionReservation(value: InternalReservation, maxElapsedMs: number): QuestionStoredReservation {
  return Object.freeze({
    id: value.id,
    kind: value.kind,
    maximumWork: Object.freeze({ ...value.maximumWork }),
    counters: Object.freeze({ ...value.reservedCounters }),
    maximumInputTokens: value.maximumInputTokens ?? null,
    maximumOutputTokens: value.maximumOutputTokens ?? null,
    status: value.status,
    holdReason: value.holdReason ?? null,
    maxElapsedMs,
    settlementDigest: value.settlementDigest ?? null,
  });
}

/** Rebuild fresh runtime cancellation objects, holding every possibly active reservation without replay. */
export function restoreQuestionReservations(record: QuestionBudgetCheckpoint, now: number): Map<string, InternalReservation> {
  const result = new Map<string, InternalReservation>();
  for (const row of record.reservations)
    result.set(row.id, {
      id: row.id,
      kind: row.kind,
      maximumWork: Object.freeze({ ...row.maximumWork }),
      reservedCounters: { ...row.counters },
      maximumInputTokens: row.maximumInputTokens ?? undefined,
      maximumOutputTokens: row.maximumOutputTokens ?? undefined,
      controller: new AbortController(),
      deadlineAt: now + row.maxElapsedMs,
      status: ['reserved', 'running'].includes(row.status) ? 'held' : row.status,
      holdReason: ['reserved', 'running'].includes(row.status) ? 'accounting-unknown' : (row.holdReason ?? undefined),
      startedAt: undefined,
      timer: undefined,
      settlementDigest: row.settlementDigest ?? undefined,
      recoveryElapsedMs: row.counters.elapsedMs || row.maxElapsedMs,
    });
  return result;
}
