/** Request, result, and strict request parser for confirming launch of an admitted v0.2 attempt. */
import { isProxy } from 'node:util/types';

export interface DispatchConfirmationRequestV02 {
  readonly claimId: string;
  readonly attemptId: string;
  readonly payloadDigest: string;
  readonly expectedControlVersion: number;
  readonly expectedEpoch: number;
}

export interface DispatchConfirmationResultV02 {
  readonly outcome: 'dispatched' | 'already-dispatched' | 'refused';
  readonly claimId: string;
  readonly attemptId: string;
  readonly controlVersion?: number | undefined;
}

export const NEUTRAL_DISPATCH_CONFIRMATION_RESULT_V02: DispatchConfirmationResultV02 = Object.freeze({
  outcome: 'refused',
  claimId: '',
  attemptId: '',
});

const SAFE_STORAGE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const SHA256_DIGEST = /^sha256:[0-9a-f]{64}$/u;
const REQUEST_KEYS = ['claimId', 'attemptId', 'payloadDigest', 'expectedControlVersion', 'expectedEpoch'] as const;

export function parseDispatchConfirmationRequestV02(input: unknown): DispatchConfirmationRequestV02 | null {
  if (input === null || typeof input !== 'object' || Array.isArray(input) || isProxy(input)) return null;
  const proto = Object.getPrototypeOf(input);
  if (proto !== Object.prototype && proto !== null) return null;
  const ownKeys = Reflect.ownKeys(input);
  if (ownKeys.length !== REQUEST_KEYS.length || ownKeys.some(key => typeof key !== 'string')) return null;
  const descriptors = Object.getOwnPropertyDescriptors(input);
  for (const key of REQUEST_KEYS) {
    const desc = descriptors[key];
    if (!desc || !desc.enumerable || !('value' in desc)) return null;
  }
  const record = input as Record<string, unknown>;
  const claimId = record['claimId'];
  const attemptId = record['attemptId'];
  const payloadDigest = record['payloadDigest'];
  const expectedControlVersion = record['expectedControlVersion'];
  const expectedEpoch = record['expectedEpoch'];
  if (
    typeof claimId !== 'string' ||
    !SAFE_STORAGE_ID.test(claimId) ||
    claimId.includes('..') ||
    typeof attemptId !== 'string' ||
    !SAFE_STORAGE_ID.test(attemptId) ||
    attemptId.includes('..') ||
    typeof payloadDigest !== 'string' ||
    !SHA256_DIGEST.test(payloadDigest) ||
    typeof expectedControlVersion !== 'number' ||
    !Number.isSafeInteger(expectedControlVersion) ||
    expectedControlVersion < 0 ||
    typeof expectedEpoch !== 'number' ||
    !Number.isSafeInteger(expectedEpoch) ||
    expectedEpoch < 0
  ) {
    return null;
  }
  return {
    claimId,
    attemptId,
    payloadDigest,
    expectedControlVersion,
    expectedEpoch,
  };
}
