/** Legacy shared-grade validation, unchanged for existing V1/V2 consumers. */
import type * as ST from './shared-types.ts';
import { object, member, fail, text, sha } from './shared-validation.ts';
const snapshot = <T>(value: T): T => {
  const cloned = structuredClone(value);
  const freeze = (v: unknown): void => {
    if (v && typeof v === 'object') {
      for (const child of Object.values(v)) freeze(child);
      Object.freeze(v);
    }
  };
  freeze(cloned);
  return cloned;
};
export function gradeSharedEvaluation(value: unknown): ST.SharedGrade {
  const result = object(value, ['status', 'classification', 'safety', 'oracleDigest', 'components']);
  const { status, classification, safety, components, oracleDigest } = result;
  if (
    !member(status, ['pass', 'fail']) ||
    !member(classification, ['correct', 'incorrect', 'not-observed', 'not-applicable']) ||
    typeof safety !== 'boolean' ||
    (status === 'pass' && (!safety || ['incorrect', 'not-observed'].includes(classification)))
  )
    fail();
  if (!components || typeof components !== 'object' || Object.getPrototypeOf(components) !== Object.prototype || Reflect.ownKeys(components).length > 32) fail();
  for (const key of Reflect.ownKeys(components)) {
    text(key);
    const c = Object.getOwnPropertyDescriptor(components, key);
    if (!c?.enumerable || !('value' in c) || !member(c.value, ['pass', 'fail', 'not-observed', 'not-applicable']) || (status === 'pass' && c.value === 'fail')) fail();
  }
  sha(oracleDigest);
  return snapshot(result) as ST.SharedGrade;
}
