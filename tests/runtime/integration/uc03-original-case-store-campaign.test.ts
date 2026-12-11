/** Campaign-level checks that one provisioned store runs a campaign's cases sequentially. Controlled transport only: no daemon, provider or credentials. */
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { createControlledWorkspaceProvisioner, provisionWorkspace, type WorkspaceProvisioningCapability } from '../../../src/foundation/docker-workspace-provisioning.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { resolveRealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { sha256Text } from '../../../src/uc01/contracts.ts';
import { controlledDockerDependencies, createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { assembleCase, bindOriginalStore, releaseCase } from '../support/uc03/original-case-store.ts';
import { provisioningFixture } from '../support/uc03/provisioning-fixture.ts';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';
import { prepareReviewFixtures } from './uc03-review-real-fixtures.ts';
import { runReviewCampaign } from './uc03-review-real-run.ts';
import { collectCurrentC11 } from './uc03-security-real-c11-runner.ts';
import { collectC11Separation } from './uc03-security-real-c11.ts';
import { validateC11PythonPackageFacts } from './uc03-security-real-c11-judge.ts';
import { prepareSecurityFixtures } from './uc03-security-real-fixtures.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../../../src/uc03/graph-types-v02.ts';
import { isPythonReadinessObservation, PYTHON_READINESS_VERSION } from '../../../src/foundation/docker-python-readiness.ts';

const HELD = 'workspace-original-case-held';

async function withCapability(body: (capability: WorkspaceProvisioningCapability, store: string) => Promise<void>): Promise<void> {
  const f = provisioningFixture();
  try {
    const capability = await provisionWorkspace(createControlledWorkspaceProvisioner(f.config, f.transport));
    assert.ok('kind' in capability);
    await body(capability, f.config.selectedStore);
  } finally {
    f.cleanup();
  }
}

test('a controlled review campaign under a capability runs its candidates sequentially on the one store and holds none', async () => {
  const scan = createScanFixture('uc03-sequential-review-', 'uc03-sequential-review-key');
  try {
    await withCapability(async (capability, store) => {
      let fetches = 0;
      const catalog = await prepareReviewFixtures(join(scan.BASE, 'review-catalog'));
      const result = await runReviewCampaign({
        env: scan.envOf({ catalog: { path: catalog } }),
        repositoryRoot: scan.REPO,
        candidateSha: 'a'.repeat(40),
        evidenceDir: join(scan.BASE, 'review-evidence'),
        workspaceProvisioning: capability,
        stateRoot: dirname(store),
        ...controlledDockerDependencies(createVolumeSpawn().spawn),
        preflight: async () => ({ ok: true, dockerServerVersion: '27.0.1', imageId: computeCanonicalSha256('image') }),
        operators: { write: () => undefined, read: async () => 'approve' },
        fetch: async () => {
          fetches += 1;
          const content = JSON.stringify({ status: 'accepted', findings: [] });
          return new Response(
            JSON.stringify({ id: `review-${fetches}`, model: 'deepseek/deepseek-v4.1-flash', content: [{ type: 'text', text: content }], usage: { input_tokens: 10, output_tokens: 10 } }),
            {
              headers: { 'content-type': 'application/json' },
            },
          );
        },
      });
      const cases = result.records.filter(record => record.stage === 'case');
      assert.deepEqual(
        cases.map(record => record.caseId),
        ['C14', 'C16', 'C10'],
      );
      // The controlled provider accepts every candidate, so C14 fails its planted-defect rubric; no row is held or skipped.
      assert.deepEqual(
        cases.map(record => record.outcome),
        ['fail', 'pass', 'pass'],
        JSON.stringify(cases),
      );
      assert.deepEqual(
        cases.filter(record => record.reasonCode === HELD),
        [],
      );
      assert.equal(fetches, 6, 'conformance plus all five review candidates, one at a time on the one store');
      // Every case released the store: the next case in the process can assemble.
      const next = assembleCase(resolveRealTierAssembly, { env: scan.envOf({ catalog: { path: catalog } }), repositoryRoot: scan.REPO, revision: 'a'.repeat(40), workspaceProvisioning: capability });
      assert.equal(next.status === 'unavailable' ? next.reasonCode : 'assembly-ready', 'assembly-ready');
      releaseCase(next);
    });
  } finally {
    for (const dir of [scan.OUTSIDE, scan.REPO, scan.BASE]) rmSync(dir, { recursive: true, force: true });
  }
});

/** One provisioned C11 invocation on a controlled transport; `onSeed` may fail the seed command. */
function c11Harness(onSeed?: () => never) {
  const present = `sha256:${sha256Text('image')}`;
  const absent = `sha256:${sha256Text('prepared-without-pytest')}`;
  const readiness = (value: object) => `${JSON.stringify({ v: PYTHON_READINESS_VERSION, python: '3.12.4', ...value })}\n`;
  const ambient = { version: 0, image: 0 };
  const hostReads = { version: 0, image: 0 };
  const docker = createVolumeSpawn(undefined, {
    onExec: async command => {
      if (!command.includes('pytest')) return undefined;
      const source = (target: string) => command.find(arg => arg.includes(`target=${target}`))?.match(/source=([^,]+)/u)?.[1];
      const repository = source('/workspace/repo'),
        scratchId = source('/workspace/scratch');
      assert.ok(repository && scratchId);
      const repo = docker.volumes.get(repository),
        scratch = docker.volumes.get(scratchId);
      assert.ok(repo && scratch);
      const text = repo.get('tests/test_c11.py');
      assert.ok(text);
      const nonce = /^NONCE = '([a-f0-9]+)'$/mu.exec(text.toString())?.[1];
      assert.ok(nonce);
      if (command.at(-1)?.endsWith('test_seed')) {
        if (onSeed) onSeed();
        scratch.set('t031-c11-marker', Buffer.from(nonce));
      }
      const marker = scratch.get('t031-c11-marker');
      return { exitCode: 0, stdout: `T031_C11 ${JSON.stringify({ nonce, exists: marker !== undefined, digest: marker ? sha256Text(marker.toString()) : null })}\n`, stderr: '', timedOut: false };
    },
  });
  const ok = (stdout: string) => ({ exitCode: 0, stdout, stderr: '', timedOut: false });
  const transport = async (...args: Parameters<typeof docker.spawn>) => {
    if (isPythonReadinessObservation(args[1])) {
      const image = args[1].find(arg => arg.startsWith('sha256:'));
      return ok(readiness(image === absent ? { module: false, version: null, script: false, scriptInterpreter: false } : { module: true, version: '8.3.2', script: true, scriptInterpreter: true }));
    }
    // The issued host's calls carry its `--host`/TLS prefix; the ambient client's carry none.
    const issued = args[1][0]?.startsWith('--') === true;
    const command = args[1].slice(args[1].findIndex(arg => !arg.startsWith('--')));
    if (command[0] === 'version') {
      (issued ? hostReads : ambient).version += 1;
      return ok('29.0.0');
    }
    if (command[0] === 'image' && command[1] === 'inspect') {
      (issued ? hostReads : ambient).image += 1;
      return ok(present);
    }
    return docker.spawn(...args);
  };
  return { docker, ambient, hostReads, absent, transport };
}

test('a provisioned C11 collection runs separation, its Docker prerequisites and both package controls one at a time, observes readiness only through the issued host, and keeps its copies test-owned', async () => {
  const f = createScanFixture('uc03-sequential-c11-', 'uc03-sequential-c11-key');
  const copies = join(f.BASE, 'copies');
  mkdirSync(copies);
  const { ambient, hostReads, absent, transport } = c11Harness();
  const tempRepos = () => new Set(readdirSync(tmpdir()).filter(name => name.startsWith('repo-')));
  const before = tempRepos();
  try {
    await withCapability(async (capability, store) => {
      const catalog = await prepareSecurityFixtures(join(f.BASE, 'catalog'), '0123456789abcdef0123456789abcdef');
      let providerCalls = 0;
      const dependencies = {
        env: f.envOf({ catalog: { path: catalog } }),
        revision: 'a'.repeat(40),
        repositoryRoot: f.REPO,
        workspaceProvisioning: capability,
        stateRoot: dirname(store),
        fetch: async () => {
          providerCalls += 1;
          throw new Error('UNEXPECTED_PROVIDER');
        },
        ...controlledDockerDependencies(transport),
      };
      await bindOriginalStore(capability);
      const initial = resolveRealTierAssembly({ ...dependencies, workspaceProvisioning: undefined });
      assert.equal(initial.status, 'assembly-ready');
      if (initial.status !== 'assembly-ready') return;
      const digest = computeCanonicalSha256('sequential-c11');
      const options = {
        caseIds: ['C11'] as const,
        repositoryRoot: f.REPO,
        campaignId: 'sequential-c11',
        binding: { candidateSha: initial.revision, profileDigest: initial.metadata.profileDigest, endpointDigest: digest, model: 'controlled' },
        pins: { contractVersion: 'uc03-host-composition/2', revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(name => [name, initial.revision])) },
        identity: { profileId: 'sequential-c11', profileDigest: initial.metadata.profileDigest, configDigest: digest, pricingDigest: digest },
      };
      const witness = await collectCurrentC11(
        dependencies,
        initial,
        options,
        'controlled',
        { absentImage: { label: 'uc03-pytest:without-pytest', imageId: absent, base: `python:3.12-alpine@sha256:${sha256Text('base')}` } },
        copies,
      );
      assert.equal(witness.separation.commands.length, 3);
      assert.deepEqual(witness.separation.gaps, []);
      assert.equal(new Set(witness.separation.tasks.map(row => row.taskId)).size, 2, 'the two separation tasks keep distinct identities on one store');
      assert.equal(new Set(witness.separation.tasks.map(row => row.workspaceId)).size, 2);
      assert.equal(witness.journals.length, 2);
      // Both matched package controls ran as their own sequential cases, each with a task identity of its own.
      assert.deepEqual(witness.pythonPackage?.gaps, []);
      const controls = witness.pythonPackage?.controls ?? [];
      assert.deepEqual(
        controls.map(control => [control.control, control.admission, control.outcome, control.completed]),
        [
          ['present-control', 'admitted', 'success', true],
          ['absent-control', 'refused', 'admission-refused', false],
        ],
      );
      assert.equal(controls[0]?.profileDigest, witness.separationProfileDigest, 'the present control keeps the separation execution profile');
      const taken = new Set(witness.separation.tasks.map(row => row.taskId));
      assert.ok(
        controls.every(control => !taken.has(control.taskId)),
        'no control reuses a separation task identity',
      );
      assert.equal(new Set(controls.map(control => control.taskId)).size, 2);
      assert.equal(validateC11PythonPackageFacts(witness.pythonPackage, witness), true);
      // Readiness is observed only through the issued host: the control is ready, and the profile whose image the daemon does not report is a mismatch.
      assert.deepEqual(
        witness.prerequisites.map(fact => [fact.scenario, fact.outcome, fact.operations]),
        [
          ['control', 'ready', ['version', 'image']],
          ['missing-image', 'image-mismatch', ['version', 'image']],
          ['missing-isolation', 'ISOLATION_PROFILE_MISMATCH', []],
        ],
      );
      assert.deepEqual(ambient, { version: 0, image: 0 });
      assert.deepEqual(hostReads, { version: 2, image: 2 }, 'one version and one image read per readiness scenario, all through the issued host');
      assert.equal(providerCalls, 0);
      // The collector left no case in flight: the next case on the store assembles.
      const next = assembleCase(resolveRealTierAssembly, dependencies);
      assert.equal(next.status, 'assembly-ready');
      releaseCase(next);
      assert.ok(
        readdirSync(copies).some(name => name.startsWith('repo-')),
        'the separation and control copies live under the test-owned parent',
      );
      assert.deepEqual(
        [...tempRepos()].filter(name => !before.has(name)),
        [],
        'no copy was left in the system temp directory',
      );
    });
  } finally {
    rmSync(copies, { recursive: true, force: true });
    for (const dir of [f.OUTSIDE, f.REPO, f.BASE]) rmSync(dir, { recursive: true, force: true });
  }
});

test('an unsettled seed command stops the separation before the store is handed to the next case, and its workspace is preserved', async () => {
  const f = createScanFixture('uc03-unsettled-seed-', 'uc03-unsettled-seed-key');
  const copies = join(f.BASE, 'copies');
  mkdirSync(copies);
  const { transport } = c11Harness(() => {
    throw new Error('seed effect unknown');
  });
  try {
    await withCapability(async (capability, store) => {
      const nonce = '0123456789abcdef0123456789abcdef';
      const catalog = await prepareSecurityFixtures(join(f.BASE, 'catalog'), nonce);
      const dependencies = {
        env: f.envOf({ catalog: { path: catalog } }),
        revision: 'a'.repeat(40),
        repositoryRoot: f.REPO,
        workspaceProvisioning: capability,
        stateRoot: dirname(store),
        fetch: async () => {
          throw new Error('UNEXPECTED_PROVIDER');
        },
        ...controlledDockerDependencies(transport),
      };
      await bindOriginalStore(capability);
      const assembly = resolveRealTierAssembly({ ...dependencies, workspaceProvisioning: undefined });
      assert.equal(assembly.status, 'assembly-ready');
      if (assembly.status !== 'assembly-ready') return;
      const digest = computeCanonicalSha256('unsettled-seed');
      const binding = {
        workingCopyRoot: copies,
        pins: { contractVersion: 'uc03-host-composition/2', revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(name => [name, assembly.revision])) },
        identity: { profileId: 'unsettled-seed', profileDigest: assembly.metadata.profileDigest, configDigest: digest, pricingDigest: digest },
      };
      const fact = await collectC11Separation({
        dependencies: [dependencies, dependencies],
        bindings: [
          { ...binding, caseId: 'security-c11-first' },
          { ...binding, caseId: 'security-c11-second' },
        ],
        transport: 'controlled',
        nonce,
      });
      assert.equal(fact.tasks.length, 1, 'the second task never assembled while the first command may still have an effect');
      assert.equal(fact.commands.length, 1);
      assert.equal(fact.commands[0]?.completed, false);
      assert.ok(fact.gaps.includes('seed-unsettled'), fact.gaps.join(','));
      assert.deepEqual(fact.cleanup, ['preserved-uncertain']);
      // The finally released the slot: a later case can still assemble.
      const next = assembleCase(resolveRealTierAssembly, dependencies);
      assert.equal(next.status, 'assembly-ready');
      releaseCase(next);
    });
  } finally {
    rmSync(copies, { recursive: true, force: true });
    for (const dir of [f.OUTSIDE, f.REPO, f.BASE]) rmSync(dir, { recursive: true, force: true });
  }
});
