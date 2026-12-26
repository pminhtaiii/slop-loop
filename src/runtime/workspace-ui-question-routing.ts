export const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;
export const SAFE_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const SAFE_CODE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u;
export const rec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
export const idOr = (v: unknown, fb: string): string => (typeof v === 'string' && SAFE_ID.test(v) ? v : fb);
export const codeOf = (v: unknown, fb: string): string => (typeof v === 'string' && SAFE_CODE.test(v) ? v : fb);
export const posInt = (v: unknown, fb: number): number => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 ? v : fb);
export const badStr = (v: unknown, re?: RegExp): boolean => v !== undefined && (typeof v !== 'string' || (re !== undefined && !re.test(v)));

export function decId(raw: string): string | null {
  try {
    const d = decodeURIComponent(raw);
    return SAFE_ID.test(d) ? d : null;
  } catch {
    return null;
  }
}
