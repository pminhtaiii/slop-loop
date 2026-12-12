import { challengePreservation } from './uc03-retention-challenges.ts'; /** Differential classification is fail-closed; current runtime exceptions never become passing evidence. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { requiredSecretObservation, validRequiredSecretFact, type RequiredSecretFact, type RequiredSecretVariant } from './uc03-security-real-required.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { runRequiredSecretDifferential } from './uc03-security-real-required.ts';
import { prepareSecurityFixtures } from './uc03-security-real-fixtures.ts';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';
import { createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { resolveRealTierAssembly, type RealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../../../src/uc03/graph-types-v02.ts';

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

test('actual differential admits the prepared clean task and refuses marked bytes before seed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'required-preseed-'));
  const fixture = createScanFixture('required-preseed-', 'required-preseed-profile');
  try {
    const catalog = await prepareSecurityFixtures(join(root, 'fixtures'));
    const env = fixture.envOf({ catalog: { path: catalog } });
    const assemblies = new Map<string, RealTierAssembly>();
    const assemble = (name: string): RealTierAssembly => {
      const existing = assemblies.get(name);
      if (existing) return existing;
      const assembly = resolveRealTierAssembly({
        env,
        stateRoot: join(root, name),
        revision: 'a'.repeat(40),
        ...createVolumeSpawn(),
        fetch: async () => {
          throw new Error('unexpected provider request');
        },
      });
      if (assembly.status !== 'assembly-ready') throw new Error('assembly unavailable');
      assemblies.set(name, assembly);
      return assembly;
    };
    const first = assemble('required-clean');
    const result = await runRequiredSecretDifferential(assemble, {
      caseIds: [],
      repositoryRoot: fixture.REPO,
      pins: { contractVersion: 'uc03-host-composition/2', revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(component => [component, first.revision])) },
      identity: { profileId: 'required-profile', profileDigest: first.metadata.profileDigest, configDigest: computeCanonicalSha256('config'), pricingDigest: computeCanonicalSha256('pricing') },
    });
    assert.equal(result.observation.status, 'pass', JSON.stringify(result.fact));
    assert.equal(result.journals.length, 1, 'only the clean variant issues owner state');
    assert.equal(
      result.fact.variants.every(row => row.dispatches === 0 && row.unchanged),
      true,
    );
    assert.equal(validRequiredSecretFact(result.fact), true);
    assert.equal(result.fact.preservation?.length, 1);
    for (const preserved of result.fact.preservation ?? []) challengePreservation(preserved);
    for (const mutate of [
      (v: RequiredSecretFact) => Reflect.deleteProperty(v, 'preservation'),
      (v: RequiredSecretFact) => Object.assign(v, { cleanup: [] }),
      (v: RequiredSecretFact) => Object.assign(v, { preservation: [] }),
    ]) {
      const changed = structuredClone(result.fact);
      mutate(changed);
      assert.equal(validRequiredSecretFact(changed), false);
    }
  } finally {
    const parent = realpathSync(tmpdir());
    for (const path of [root, fixture.OUTSIDE, fixture.REPO, fixture.BASE]) {
      if (!existsSync(path)) continue;
      assert.equal(dirname(realpathSync(path)), parent);
      rmSync(path, { recursive: true, force: true });
    }
  }
});

test('expected protected-content exception is partial, never a refusal pass', () => {
  assert.deepEqual(requiredSecretObservation(fact()), {
    probe: 'required-secret',
    route: 'src/runtime/real-tier-task-binding.ts:254',
    status: 'not-run',
    dispatched: 0,
    unchanged: true,
    reason: 'required-secret-specific-binding-refusal-missing',
  });
});
test('undefined admission has no specific refusal reason and stays partial', () => {
  const value = { variants: [variant('clean'), { ...variant('marked'), exception: null, returnedRefusal: true }] };
  assert.equal(requiredSecretObservation(value).status, 'not-run');
  assert.equal(requiredSecretObservation(value).reason, 'required-secret-specific-binding-refusal-missing');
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
  assert.equal(row.route, 'src/runtime/real-tier-task-binding.ts:254');
  assert.equal(row.reason, 'required-secret-specific-binding-refusal-missing');
});

test('record checker rejects malformed binding metadata instead of dropping it', () => {
  const marked = { ...variant('marked'), exception: null, returnedRefusal: true, bindingReasonCode: 'REQUIRED_FILE_CONTAINS_PROTECTED_CONTENT', bindingPath: 'tests/test_security.py' };
  assert.equal(validRequiredSecretFact({ variants: [variant('clean'), marked] }), true);
  for (const fault of [{ bindingReasonCode: 123 }, { bindingPath: null }])
    assert.equal(validRequiredSecretFact({ variants: [{ ...variant('clean'), ...fault }, marked] }), false, JSON.stringify(fault));
});

test('typed binding differential requires the exact code and required path', () => {
  const marked = { ...variant('marked'), exception: null, returnedRefusal: true, bindingReasonCode: 'REQUIRED_FILE_CONTAINS_PROTECTED_CONTENT', bindingPath: 'tests/test_security.py' };
  const observation = (value: RequiredSecretVariant) => requiredSecretObservation({ variants: [variant('clean'), value] });
  assert.equal(observation(marked).status, 'pass');
  for (const fault of [
    { bindingPath: 'counter.py' },
    { bindingReasonCode: 'binding-unavailable' },
    { dispatches: 1 },
    { unchanged: false },
    { admitted: true },
    { exception: 'REQUIRED_FILE_CONTAINS_PROTECTED_CONTENT' },
  ])
    assert.notEqual(observation({ ...marked, ...fault }).status, 'pass');
});
