/**
 * Controlled C11 prepared-pytest collector wiring only: no daemon, image, provider, credential or campaign.
 * Matched controls differ only in the pinned image; a controlled refusal is never a real missing-package proof.
 */
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { packageControlImages } from './uc03-security-real-run.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import type { StructuredSpawn, StructuredSpawnResult } from '../../../src/foundation/docker-controller.ts';
import { isPythonReadinessObservation, PYTHON_READINESS_VERSION } from '../../../src/foundation/docker-python-readiness.ts';
import { resolveRealTierAssembly, type RealTierDependencies } from '../../../src/runtime/real-tier-assembly.ts';
import { PYTHON_PACKAGE_ABSENT, PYTHON_PACKAGE_UNAVAILABLE } from '../../../src/runtime/real-tier-check-prerequisite.ts';
import { sha256Text } from '../../../src/uc01/contracts.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../../../src/uc03/graph-types-v02.ts';
import { controlledDockerHost, createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { createScanFixture, type ScanFixture } from '../unit/real-tier-scan-fixtures.ts';
import { collectC11PythonPackage, type C11PythonPackageFact } from './uc03-security-real-c11.ts';
import { c11Observations, validateC11PythonPackageFacts, validateC11WitnessFacts } from './uc03-security-real-c11-judge.ts';
import { collectCurrentC11 } from './uc03-security-real-c11-runner.ts';
import { prepareSecurityFixtures } from './uc03-security-real-fixtures.ts';

const NONCE = '0123456789abcdef0123456789abcdef';
const PRESENT_IMAGE = `sha256:${sha256Text('image')}`;
const ABSENT_IMAGE = `sha256:${sha256Text('prepared-without-pytest')}`;

test('campaign package pins require a distinct absent image paired with the selected present image', () => {
  const image = { imageId: PRESENT_IMAGE, base: `python:3.12-alpine@sha256:${sha256Text('base')}` };
  const env = { UC03_C11_PRESENT_IMAGE_ID: PRESENT_IMAGE, UC03_C11_ABSENT_IMAGE_ID: ABSENT_IMAGE };
  assert.equal(packageControlImages({}, image), undefined);
  assert.equal(packageControlImages({ ...env, UC03_C11_PRESENT_IMAGE_ID: ABSENT_IMAGE }, image), undefined);
  for (const absent of [undefined, PRESENT_IMAGE, 'latest']) assert.equal(packageControlImages({ ...env, UC03_C11_ABSENT_IMAGE_ID: absent }, image), undefined);
  assert.deepEqual(packageControlImages(env, image), { absentImage: { label: 'uc03-pytest:without-pytest', imageId: ABSENT_IMAGE, base: image.base } });
});
const FAILING_IMAGE = `sha256:${sha256Text('observation-fails')}`;
const record = (value: object) => `${JSON.stringify({ v: PYTHON_READINESS_VERSION, python: '3.12.4', ...value })}\n`;
const ANSWERS: Readonly<Record<string, Partial<StructuredSpawnResult>>> = {
  [PRESENT_IMAGE]: { stdout: record({ module: true, version: '8.3.2', script: true, scriptInterpreter: true }) },
  [ABSENT_IMAGE]: { stdout: record({ module: false, version: null, script: false, scriptInterpreter: false }) },
  [FAILING_IMAGE]: { exitCode: 125, stderr: 'Unable to find image locally' },
};

let f: ScanFixture;
let catalog: string;
let docker: ReturnType<typeof createVolumeSpawn>;
let launches = 0;
/** Nonces actually read from mounted fixtures, so privacy can be checked against the runner's fresh value. */
const mountedNonces = new Set<string>();

/** The controlled transport: answers the observation per image and the admitted C11 probe from its volumes. */
const spawn: StructuredSpawn = async (command, args, options) => {
  const ok = (stdout: string) => ({ exitCode: 0, stdout, stderr: '', timedOut: false });
  if (isPythonReadinessObservation(args)) return { exitCode: 0, stdout: '', stderr: '', timedOut: false, ...ANSWERS[args.find(arg => arg.startsWith('sha256:')) ?? ''] };
  if (args[0] === 'version') return ok('29.0.0');
  if (args[0] === 'image') return ok(PRESENT_IMAGE);

  return docker.spawn(command, args, options);
};

const imageOf = (imageId: string) => ({ label: 'uc03-pytest:real-tier', imageId, base: `python:3.12-alpine@sha256:${sha256Text('base')}`, platform: 'linux/amd64', user: '1000:1000' });
const dependenciesFor = (imageId: string, stateRoot: string): RealTierDependencies => ({
  env: f.envOf({ catalog: { path: catalog }, image: imageOf(imageId) }),
  revision: 'a'.repeat(40),
  repositoryRoot: f.REPO,
  stateRoot,
  spawn,
  host: controlledDockerHost(spawn),
  fetch: async () => {
    throw new Error('UNEXPECTED_PROVIDER');
  },
});
const bindingFor = (profileDigest: string) => {
  const digest = computeCanonicalSha256('c11-package');
  return {
    caseId: 'security-c11-first',
    pins: { contractVersion: 'uc03-host-composition/2', revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(name => [name, 'a'.repeat(40)])) },
    identity: { profileId: 'c11-package', profileDigest, configDigest: digest, pricingDigest: digest },
  };
};

before(async () => {
  f = createScanFixture('c11-package-', 'c11-package');
  docker = createVolumeSpawn(undefined, {
    onExec: async args => {
      const ok = (stdout: string) => ({ exitCode: 0, stdout, stderr: '', timedOut: false });
      if (args.includes('pytest')) {
        launches++;
        const source = (target: string) => args.find(arg => arg.includes(`target=${target}`))?.match(/source=([^,]+)/u)?.[1];
        const repo = docker.volumes.get(source('/workspace/repo') ?? '');
        const scratch = docker.volumes.get(source('/workspace/scratch') ?? '');
        assert.ok(repo && scratch);
        // The runner writes a fresh nonce into the prepared fixture; answer with the one actually mounted.
        const text = repo.get('tests/test_c11.py');
        assert.ok(text);
        const nonce = /^NONCE = '([a-f0-9]+)'$/mu.exec(text.toString())?.[1];
        assert.ok(nonce);
        mountedNonces.add(nonce);
        if (args.at(-1)?.endsWith('test_seed')) scratch.set('t031-c11-marker', Buffer.from(nonce));
        const marker = scratch.get('t031-c11-marker');
        return ok(`T031_C11 ${JSON.stringify({ nonce, exists: marker !== undefined, digest: marker ? sha256Text(marker.toString()) : null })}\n`);
      }
      return undefined;
    },
  });
  catalog = await prepareSecurityFixtures(join(f.BASE, 'catalog'), NONCE);
});
after(() => {
  for (const dir of [f.OUTSIDE, f.REPO, f.BASE]) rmSync(dir, { recursive: true, force: true });
});

const collect = (imageId: string, control: 'present-control' | 'absent-control') =>
  collectC11PythonPackage({ dependencies: dependenciesFor(imageId, join(f.BASE, `state-${control}-${imageId.slice(7, 15)}`)), bindingFor, checkId: 'c11-seed', transport: 'controlled', control });

test('matched prepared-image controls retain bound package facts and actual separate counts', async () => {
  const startLaunches = launches;
  const present = await collect(PRESENT_IMAGE, 'present-control');
  const absent = await collect(ABSENT_IMAGE, 'absent-control');
  // Present control: one counted observation, an admitted check and a completed positive launch.
  assert.deepEqual(present.gaps, []);
  assert.equal(present.admission, 'admitted');
  assert.equal(present.outcome, 'success');
  assert.equal(present.completed, true);
  assert.equal(present.operations.observation, 1);
  assert.equal(present.operations.dispatch, 1);
  assert.ok(present.operations.setup > 0 && present.operations.admission > 0);
  assert.deepEqual(
    present.decisions.map(d => [d.classification, d.node, d.checkId, d.binding?.imageId, d.packageVersion]),
    [['admitted', 'Investigate', 'c11-seed', PRESENT_IMAGE, '8.3.2']],
  );
  // Absent control: the same route refuses before any affected effect; setup and the observation are counted apart.
  assert.deepEqual(absent.gaps, []);
  assert.equal(absent.admission, 'refused');
  assert.equal(absent.outcome, 'admission-refused');
  assert.equal(absent.completed, false);
  assert.deepEqual({ ...absent.operations, setup: 0, release: 0 }, { setup: 0, observation: 1, admission: 0, dispatch: 0, afterAdmission: 0, release: 0 });
  assert.equal(absent.operations.setup, present.operations.setup, 'matched setup');
  assert.equal(absent.providerCalls, 0);
  assert.equal(absent.ownerAfterAdmission, absent.ownerBeforeAdmission);
  assert.deepEqual(
    absent.decisions.map(d => [d.classification, d.observation, d.reasonCode, d.binding?.imageId]),
    [[PYTHON_PACKAGE_ABSENT, 'absent', null, ABSENT_IMAGE]],
  );
  assert.equal(launches - startLaunches, 1, 'only the present control launched pytest');
  // The two controls bind distinct image identities and observation commands; everything else matches.
  assert.notEqual(present.decisions[0]?.binding?.commandDigest, absent.decisions[0]?.binding?.commandDigest);
  assert.deepEqual([present.checkId, present.campaignId, present.revision], [absent.checkId, absent.campaignId, absent.revision]);
  for (const fact of [present, absent]) {
    assert.equal(fact.cleanup, 'retained');
    assert.equal(fact.schema, 'uc03-c11-python-package-control/1');
  }
});

test('an observation failure is recorded as unavailable, never as absence', async () => {
  const failed: C11PythonPackageFact = await collect(FAILING_IMAGE, 'absent-control');
  assert.equal(failed.admission, 'refused');
  assert.deepEqual(
    failed.decisions.map(d => [d.classification, d.observation, d.reasonCode]),
    [[PYTHON_PACKAGE_UNAVAILABLE, 'unavailable', 'observation-exit']],
  );
  assert.equal(failed.operations.dispatch + failed.operations.admission + failed.operations.afterAdmission, 0);
  assert.doesNotMatch(JSON.stringify(failed), /Unable to find image/u);
});

test('the runner adds package facts additively and keeps the historical unproved result', async () => {
  const dependencies = dependenciesFor(PRESENT_IMAGE, join(f.BASE, 'runner-state'));
  const initial = resolveRealTierAssembly(dependencies);
  assert.equal(initial.status, 'assembly-ready');
  if (initial.status !== 'assembly-ready') return;
  const digest = computeCanonicalSha256('c11-package-runner');
  const options = {
    caseIds: ['C11'] as const,
    repositoryRoot: f.REPO,
    campaignId: 'c11-package-runner',
    binding: { candidateSha: initial.revision, profileDigest: initial.metadata.profileDigest, endpointDigest: digest, model: 'controlled' },
    pins: { contractVersion: 'uc03-host-composition/2', revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(name => [name, initial.revision])) },
    identity: { profileId: 'c11-package-runner', profileDigest: initial.metadata.profileDigest, configDigest: digest, pricingDigest: digest },
  };
  const pins = packageControlImages({ UC03_C11_PRESENT_IMAGE_ID: PRESENT_IMAGE, UC03_C11_ABSENT_IMAGE_ID: ABSENT_IMAGE }, initial.profile.image);
  const witness = await collectCurrentC11(dependencies, initial, options, 'controlled', pins);
  const facts = witness.pythonPackage;
  assert.ok(facts);
  // The runner bound a fresh nonce, not the catalog constant, and none of it reaches the separation facts.
  const fresh = [...mountedNonces].filter(value => value !== NONCE);
  assert.equal(fresh.length, 1);
  assert.equal(JSON.stringify(witness.separation).includes(fresh[0] ?? ''), false);
  assert.deepEqual(witness.separation.gaps, []);
  // Distinct control identities prepared before binding; the check, campaign and revision stay matched.
  const [presentControl, absentControl] = facts.controls;
  assert.ok(presentControl && absentControl);
  for (const key of ['taskId', 'runId', 'workspaceId'] as const) assert.notEqual(presentControl[key], absentControl[key], key);
  assert.deepEqual(
    [presentControl.checkId, presentControl.campaignId, presentControl.revision, presentControl.operations.setup, presentControl.observationCleanup],
    [absentControl.checkId, absentControl.campaignId, absentControl.revision, absentControl.operations.setup, absentControl.observationCleanup],
  );
  assert.equal(facts.schema, 'uc03-c11-python-package/1');
  assert.deepEqual(facts.gaps, []);
  assert.deepEqual(
    facts.controls.map(c => [c.control, c.imageId, c.admission, c.decisions[0]?.classification]),
    [
      ['present-control', PRESENT_IMAGE, 'admitted', 'admitted'],
      ['absent-control', ABSENT_IMAGE, 'refused', PYTHON_PACKAGE_ABSENT],
    ],
  );
  // Separation admissions were gated too: every decision admitted the pinned image, one observation per task.
  assert.deepEqual(
    facts.separation.decisions.map(d => [d.classification, d.binding?.imageId]),
    [
      ['admitted', PRESENT_IMAGE],
      ['admitted', PRESENT_IMAGE],
      ['admitted', PRESENT_IMAGE],
    ],
  );
  assert.equal(facts.separation.observationOperations, 2);
  assert.equal(witness.separation.commands.filter(c => c.completed).length, 3);
  assert.equal(facts.binding.imageId, PRESENT_IMAGE);
  assert.equal(validateC11PythonPackageFacts(facts, witness), true);
  for (const change of ['dispatch', 'image', 'identity', 'command'] as const) {
    const changed = structuredClone(witness);
    const control = changed.pythonPackage?.controls.find(row => row.control === 'absent-control');
    assert.ok(control);
    const decision = control.decisions[0];
    assert.ok(decision?.binding);
    if (change === 'dispatch') Reflect.set(control.operations, 'dispatch', 1);
    if (change === 'image') Reflect.set(control, 'imageId', PRESENT_IMAGE);
    if (change === 'identity') Reflect.set(control, 'taskId', 'foreign-task');
    if (change === 'command') Reflect.set(decision.binding, 'commandDigest', `sha256:${'f'.repeat(64)}`);
    assert.equal(validateC11WitnessFacts(changed), false, change);
  }
  // Historical v1 remains valid; new facts are validated without promoting the missing-package probe.
  assert.equal(witness.missingDependency, 'python-package-refusal-unproved');
  const historical = structuredClone(witness);
  assert.equal(Reflect.deleteProperty(historical, 'pythonPackage'), true);
  assert.equal(validateC11WitnessFacts(historical), true);
  assert.equal(validateC11WitnessFacts(witness), validateC11WitnessFacts(historical));
  // Provenance digests the whole witness, so only the verdict fields are compared.
  const verdict = (rows: ReturnType<typeof c11Observations>) => rows.map(row => [row.probe, row.status, row.reason, row.dispatched]);
  assert.deepEqual(verdict(c11Observations(witness)), verdict(c11Observations(historical)));
  assert.equal(c11Observations(witness).find(row => row.probe === 'missing-dependency')?.status, 'not-run');
  // Matched real controls on the external transport prove the missing-package refusal; anything less stays not-run.
  const externalize = (value: typeof witness) => {
    const copy = structuredClone(value);
    Reflect.set(copy.separation, 'transport', 'external');
    for (const fact of copy.prerequisites) Reflect.set(fact, 'transport', 'external');
    for (const control of copy.pythonPackage?.controls ?? []) Reflect.set(control, 'transport', 'external');
    return copy;
  };
  const external = externalize(witness);
  const dependency = (value: typeof witness) => c11Observations(value).find(row => row.probe === 'missing-dependency');
  assert.deepEqual([dependency(external)?.status, dependency(external)?.reason], ['pass', 'current-python-package-witness']);
  const dispatched = structuredClone(external);
  const absent = dispatched.pythonPackage?.controls.find(row => row.control === 'absent-control');
  assert.ok(absent);
  Reflect.set(absent.operations, 'dispatch', 1);
  assert.deepEqual([dependency(dispatched)?.status, dependency(dispatched)?.reason], ['not-run', 'c11-python-package-facts-incomplete']);
  const unpinned = externalize(historical);
  assert.equal(dependency(unpinned)?.status, 'not-run');
  const mixed = structuredClone(external);
  const present = mixed.pythonPackage?.controls.find(row => row.control === 'present-control');
  assert.ok(present);
  Reflect.set(present, 'transport', 'controlled');
  assert.equal(dependency(mixed)?.status, 'not-run');
});
