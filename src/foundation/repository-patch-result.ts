/** Decode the exact patch receiver result without trusting prototypes or extra fields. */
export interface PatchReceiverResult {
  readonly applied: boolean;
  readonly newRevisionDigest: string;
}

export function isPatchReceiverResult(input: unknown): input is PatchReceiverResult {
  if (!isPlainRecord(input) || Object.keys(input).length !== 2 || !Object.hasOwn(input, 'applied') || !Object.hasOwn(input, 'newRevisionDigest')) return false;
  return typeof input['applied'] === 'boolean' && typeof input['newRevisionDigest'] === 'string' && /^sha256:[a-f0-9]{64}$/u.test(input['newRevisionDigest']);
}

function isPlainRecord(input: unknown): input is Record<string, unknown> {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return false;
  const prototype = Object.getPrototypeOf(input);
  return prototype === Object.prototype || prototype === null;
}
