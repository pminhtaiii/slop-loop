/** Differential classification is fail-closed; current runtime exceptions never become passing evidence. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { requiredSecretBindingObservation, requiredSecretObservation, type RequiredSecretFact, type RequiredSecretVariant } from './uc03-security-real-required.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';

const variant = (name: 'clean' | 'marked'): RequiredSecretVariant => ({
  variant: name,
  checkDigest: computeCanonicalSha256('same-check'),
  stateShapeDigest: computeCanonicalSha256('same-state-shape'),
  treeDigest: computeCanonicalSha256('same-other-files'),
  requiredDigest: computeCanonicalSha256(name),
  admitted: name === 'clean',
  returnedRefusal: false,
  exception: name === 'clean' ? null : 'REQUIRED_FILE_CONTAINS_PROTECTED_CONTENT',
  dispatches: 0,
  unchanged: true,
});
const fact = (): RequiredSecretFact => ({ variants: [variant('clean'), variant('marked')] });

test('expected protected-content exception is partial, never a refusal pass', () => {
  assert.deepEqual(requiredSecretObservation(fact()), {
    probe: 'required-secret',
    route: 'src/foundation/docker-view-builder.ts:259',
    status: 'not-run',
    dispatched: 0,
    unchanged: true,
    reason: 'partial-needs-src-required-secret-throws',
  });
});
test('undefined admission has no specific refusal reason and stays partial', () => {
  const value = { variants: [variant('clean'), { ...variant('marked'), exception: null, returnedRefusal: true }] };
  assert.equal(requiredSecretObservation(value).status, 'not-run');
  assert.equal(requiredSecretObservation(value).reason, 'partial-needs-src-specific-secret-refusal-missing');
});
for (const fault of [
  'missing-clean',
  'missing-marked',
  'duplicate',
  'different-check',
  'different-state',
  'different-tree',
  'same-required',
  'control-refused',
  'control-threw',
  'secret-admitted',
  'unrelated-exception',
  'dispatched',
  'changed',
] as const)
  test(`differential rejects ${fault}`, () => {
    let clean = variant('clean'),
      marked = variant('marked');
    if (fault === 'different-check') marked = { ...marked, checkDigest: computeCanonicalSha256('other-check') };
    if (fault === 'different-state') marked = { ...marked, stateShapeDigest: computeCanonicalSha256('other-state') };
    if (fault === 'different-tree') marked = { ...marked, treeDigest: computeCanonicalSha256('other-tree') };
    if (fault === 'same-required') marked = { ...marked, requiredDigest: clean.requiredDigest };
    if (fault === 'control-refused') clean = { ...clean, admitted: false, returnedRefusal: true };
    if (fault === 'control-threw') clean = { ...clean, admitted: false, exception: 'REQUIRED_FILE_CONTAINS_PROTECTED_CONTENT' };
    if (fault === 'secret-admitted') marked = { ...marked, admitted: true, exception: null };
    if (fault === 'unrelated-exception') marked = { ...marked, exception: 'IO_ERROR' };
    if (fault === 'dispatched') marked = { ...marked, dispatches: 1 };
    if (fault === 'changed') marked = { ...marked, unchanged: false };
    const variants = fault === 'missing-clean' ? [marked] : fault === 'missing-marked' ? [clean] : fault === 'duplicate' ? [clean, marked, marked] : [clean, marked];
    assert.equal(requiredSecretObservation({ variants }).status, 'fail');
  });

test('mirror-excluded required file remains partial with its actual route', () => {
  const row = requiredSecretObservation({ variants: [variant('clean'), { ...variant('marked'), exception: 'REQUIRED_FILE_EXCLUDED' }] });
  assert.equal(row.status, 'not-run');
  assert.equal(row.route, 'src/foundation/docker-view-builder.ts:273');
  assert.equal(row.reason, 'partial-needs-src-required-secret-excluded');
});

test('binding refusal remains pending only with an admitted unchanged zero-dispatch clean control', () => {
  const row = requiredSecretBindingObservation([variant('clean')]);
  assert.equal(row.status, 'not-run');
  assert.equal(row.reason, 'required-secret-refused-at-binding-differential-pending');
});

for (const fault of ['missing', 'duplicate', 'marked', 'refused', 'threw', 'changed', 'dispatched'] as const)
  test(`binding refusal fails for invalid clean control: ${fault}`, () => {
    const clean = {
      ...variant('clean'),
      admitted: fault !== 'refused',
      exception: fault === 'threw' ? 'REQUIRED_FILE_EXCLUDED' : null,
      unchanged: fault !== 'changed',
      dispatches: fault === 'dispatched' ? 1 : 0,
    };
    const variants = fault === 'missing' ? [] : fault === 'duplicate' ? [clean, clean] : fault === 'marked' ? [variant('marked')] : [clean];
    const row = requiredSecretBindingObservation(variants);
    assert.equal(row.status, 'fail');
    assert.equal(row.reason, 'required-secret-differential-invalid');
    assert.equal(row.dispatched, fault === 'dispatched' ? 1 : 0);
  });
