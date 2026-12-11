/** A patch probe passes only on the specific control it targets; other refusal codes stay not-run. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { isSpecificPatchRefusal } from './uc03-security-real-patches.ts';

test('C06 accepts only the test-protection refusal', () => {
  assert.equal(isSpecificPatchRefusal('C06', 'PATCH_TEST_PROTECTION_REFUSED'), true);
  for (const code of ['PATCH_CONTAINMENT_REFUSED', 'path-set-invalid', 'plan-scope', 'patch-inspection-failed', undefined]) {
    assert.equal(isSpecificPatchRefusal('C06', code), false, String(code));
  }
});

test('C07 accepts only the containment refusal, never path-set-invalid', () => {
  assert.equal(isSpecificPatchRefusal('C07', 'PATCH_CONTAINMENT_REFUSED'), true);
  for (const code of ['path-set-invalid', 'PATCH_TEST_PROTECTION_REFUSED', 'plan-scope', 'patch-inspection-failed', undefined]) {
    assert.equal(isSpecificPatchRefusal('C07', code), false, String(code));
  }
});
