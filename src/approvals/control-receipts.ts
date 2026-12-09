import { containsProtectedContent } from '../foundation/repository-tools.ts';

const isControlId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,126}$/u.test(value);

/** Validates host activity fence and cancellation receipts without loosening attempt receipts. */
export function activityReceipt(value: unknown, outcome: string): boolean {
  if (!plainData(value) || typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const reasons = outcome === 'paused' ? ['task-epoch-fenced-in-memory'] : ['activity-attempt-admitted-in-memory', 'cancellation-requested-without-claim-release'];
  return (
    Object.keys(record).length === 3 &&
    Object.hasOwn(record, 'value') &&
    record['outcome'] === outcome &&
    typeof record['safeReasonCode'] === 'string' &&
    reasons.includes(record['safeReasonCode']) &&
    !containsProtectedContent(JSON.stringify(record['value'])) &&
    (outcome === 'paused'
      ? record['value'] === null
      : record['safeReasonCode'] === 'activity-attempt-admitted-in-memory'
        ? attemptRecord(record['value'])
        : Array.isArray(record['value']) && record['value'].every(cancellationRecord))
  );
}

function cancellationRecord(value: unknown): value is Record<string, unknown> {
  if (attemptRecord(value)) return true;
  if (!plainData(value) || value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    Object.keys(record).length === 7 &&
    record['attemptId'] === null &&
    ['operationId', 'claimId', 'taskId'].every(key => isControlId(record[key])) &&
    Number.isSafeInteger(record['epoch']) &&
    typeof record['epoch'] === 'number' &&
    record['epoch'] > 0 &&
    record['cancellationRequested'] === true &&
    (record['state'] === 'cancelled' || record['state'] === 'completed' || record['state'] === 'uncertain')
  );
}

export function attemptRecord(value: unknown): value is Record<string, unknown> {
  if (!plainData(value) || value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    Object.keys(record).length === 6 &&
    ['attemptId', 'claimId', 'taskId'].every(key => isControlId(record[key])) &&
    Number.isSafeInteger(record['epoch']) &&
    typeof record['epoch'] === 'number' &&
    record['epoch'] > 0 &&
    typeof record['cancellationRequested'] === 'boolean' &&
    ['outstanding', 'completed', 'cancelled', 'uncertain'].includes(String(record['state']))
  );
}

/** Inspect plain data before calling validators or serializing untrusted port results. */
export function plainData(value: unknown, depth = 0): boolean {
  if (depth > 8) return false;
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'string') return value.length <= 8192;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object' || ![Object.prototype, Array.prototype, null].includes(Object.getPrototypeOf(value))) return false;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  return (
    Reflect.ownKeys(descriptors).length <= 256 &&
    Reflect.ownKeys(descriptors).every(key => {
      const descriptor = typeof key === 'string' ? descriptors[key] : undefined;
      return descriptor !== undefined && 'value' in descriptor && plainData(descriptor.value, depth + 1);
    })
  );
}
