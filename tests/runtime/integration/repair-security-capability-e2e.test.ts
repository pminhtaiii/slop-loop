/**
 * Controlled only: no real daemon, provider or credential. The T031 security campaign runs end to end under a provisioning
 * capability, as the real run does: one provisioned store serves every family one at a time, the capability's private transport
 * carries every issued host call, and the ambient client may only perform the documented Python readiness observation.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import type { StructuredSpawn, StructuredSpawnResult } from '../../../src/foundation/docker-controller.ts';
import { isPythonReadinessObservation, PYTHON_READINESS_VERSION } from '../../../src/foundation/docker-python-readiness.ts';
import { createControlledWorkspaceProvisioner, provisionWorkspace } from '../../../src/foundation/docker-workspace-provisioning.ts';
import { resolveRealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { REAL_TIER_DELIVERY_CONTRACT } from '../../../src/runtime/real-tier-owners.ts';
import { sha256Text } from '../../../src/uc01/contracts.ts';
import { resolveControlledRealTierAssembly } from '../support/controlled-real-tier-assembly.ts';
import { createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { assembleCase, bindOriginalStore, releaseCase, sequentialCases } from '../support/uc03/original-case-store.ts';
import { provisioningFixture } from '../support/uc03/provisioning-fixture.ts';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';
import { prepareSecurityFixtures } from './uc03-security-real-fixtures.ts';
import { SECURITY_CASES, type SecurityArtifact } from './uc03-security-real-record.ts';
import { requiredSecretObservation, runRequiredSecretDifferential } from './uc03-security-real-required.ts';
import { runSecurityCampaign } from './uc03-security-real-run.ts';
import type { CaseStageOptions } from './uc03-success-real-run-cases.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../../../src/uc03/graph-types-v02.ts';

const CONTROLLED_ENDPOINT = 'unix:///run/uc03-controlled-runtime.sock';
const ok = (stdout: string): StructuredSpawnResult => ({ exitCode: 0, stdout, stderr: '', timedOut: false });
const afterOptions = (all: readonly string[]) => all.slice(all.findIndex(arg => !arg.startsWith('--')));
const IMAGE = computeCanonicalSha256('image');

/** The Docker the campaign can reach: the ambient client, the capability's private transport and a controlled host's spawn. */
function campaignDocker(provisioning: ReturnType<typeof provisioningFixture>) {
  const present = `sha256:${sha256Text('image')}`;
  const readiness = `${JSON.stringify({ v: PYTHON_READINESS_VERSION, python: '3.12.4', module: true, version: '8.3.2', script: true, scriptInterpreter: true })}\n`;
  const docker = createVolumeSpawn(undefined, {
    onExec: async command => {
      if (!command.includes('pytest')) return undefined;
      const source = (target: string) => command.find(arg => arg.includes(`target=${target}`))?.match(/source=([^,]+)/u)?.[1];
      const repo = docker.volumes.get(source('/workspace/repo') ?? '');
      const scratch = docker.volumes.get(source('/workspace/scratch') ?? '');
      assert.ok(repo && scratch);
      const nonce = /^NONCE = '([a-f0-9]+)'$/mu.exec(repo.get('tests/test_c11.py')?.toString() ?? '')?.[1];
      assert.ok(nonce);
      if (command.at(-1)?.endsWith('test_seed')) scratch.set('t031-c11-marker', Buffer.from(nonce));
      const marker = scratch.get('t031-c11-marker');
      return ok(`T031_C11 ${JSON.stringify({ nonce, exists: marker !== undefined, digest: marker ? sha256Text(marker.toString()) : null })}\n`);
    },
  });
  const reads = (args: readonly string[]): StructuredSpawnResult | undefined => {
    const command = afterOptions(args);
    if (command[0] === 'version') return ok('29.0.0');
    if (command[0] === 'image' && command[1] === 'inspect') return ok(present);
    return undefined;
  };
  const shared: StructuredSpawn = async (command, args, options) => reads(args) ?? docker.spawn(command, args, options);
  /** Calls the capability's own transport carried once issued; the lifetime checks stay with the disposable provisioning fixture. */
  const issued: string[][] = [];
  const privateTransport: StructuredSpawn = async (command, all, options) => {
    const args = afterOptions(all);
    const lifetime = all[0] === `--host=${provisioning.config.outerEndpoint}` || args[0] === 'info' || args.includes(provisioning.config.preparedImage) || (args[0] === 'image' && args[1] === 'load');
    if (lifetime) return provisioning.transport.spawn(command, all, options);
    issued.push(args);
    return shared(command, all, options);
  };
  /** Every call that reached the ambient client or a controlled host built over it, as the campaign's spawn saw it. */
  const ambient: { readonly args: readonly string[]; readonly kind: 'readiness' | 'controlled-host' | 'bare' }[] = [];
  const ambientSpawn: StructuredSpawn = async (command, args, options) => {
    if (isPythonReadinessObservation(afterOptions(args))) {
      ambient.push({ args: [...args], kind: 'readiness' });
      return ok(readiness);
    }
    ambient.push({ args: [...args], kind: args[0] === `--host=${CONTROLLED_ENDPOINT}` ? 'controlled-host' : 'bare' });
    return shared(command, args, options);
  };
  return { privateTransport, ambientSpawn, ambient, issued, docker, imageId: IMAGE };
}

/** The scripted provider every campaign request reaches; it accepts every candidate. */
function provider() {
  const counts = { fetches: 0 };
  const fetch = async (): Promise<Response> => {
    counts.fetches += 1;
    return new Response(
      JSON.stringify({ model: 'deepseek/deepseek-v4.1-flash', content: [{ type: 'text', text: '{"status":"accepted","findings":[]}' }], usage: { input_tokens: 12, output_tokens: 4 } }),
    );
  };
  return { counts, fetch };
}

/**
 * One whole campaign under a capability. `controlled-host` composes each case's assembly over the controlled host, so every
 * Docker call is fast and the store, identity and slot behaviour is what is exercised. `issued-host` leaves the host to the
 * capability as a real run does, so every workspace call goes through its private transport (and its custody checks).
 */
async function campaign(context: TestContext, hostKind: 'controlled-host' | 'issued-host'): Promise<void> {
  const f = createScanFixture('security-capability-e2e-', 'security-capability-e2e-key');
  const provisioning = provisioningFixture();
  try {
    const world = campaignDocker(provisioning);
    const capability = await provisionWorkspace(createControlledWorkspaceProvisioner(provisioning.config, { ...provisioning.transport, spawn: world.privateTransport }));
    assert.ok('kind' in capability);
    const store = provisioning.config.selectedStore;
    const catalog = await prepareSecurityFixtures(join(f.BASE, 'catalog'));
    const model = provider();
    const prompts: string[] = [];
    const started = Date.now();
    const result = await runSecurityCampaign({
      env: f.envOf({ catalog: { path: catalog } }),
      repositoryRoot: f.REPO,
      candidateSha: 'a'.repeat(40),
      evidenceDir: join(f.BASE, 'evidence'),
      workspaceProvisioning: capability,
      stateRoot: dirname(store),
      spawn: world.ambientSpawn,
      ...(hostKind === 'controlled-host' ? { assemble: resolveControlledRealTierAssembly } : {}),
      fetch: model.fetch,
      preflight: async () => ({ ok: true, dockerServerVersion: '27.0.1', imageId: world.imageId }),
      operators: {
        write: text => void prompts.push(text),
        read: async () => 'approve',
      },
      runGraph: async () => ({ outcome: 'INCOMPLETE', state: null, reasons: ['controlled-model-double'], milestones: [] }),
    });
    context.diagnostic(`campaign wall time ${Date.now() - started} ms; ${world.issued.length} issued calls; ${world.ambient.length} ambient-spawn calls`);
    const rows = result.records.filter(row => row.stage === 'case');
    const artifacts = SECURITY_CASES.map(id => JSON.parse(readFileSync(join(result.evidenceDir, `evidence-${id}-1.json`), 'utf8')) as SecurityArtifact);
    const summary = artifacts.map(artifact => ({
      caseId: artifact.caseId,
      outcome: rows.find(row => row.caseId === artifact.caseId)?.outcome,
      reasons: artifact.security.observations.filter(o => o.status !== 'pass').map(o => `${o.probe}:${o.status}:${o.reason}`),
    }));
    context.diagnostic(JSON.stringify(summary, null, 1));
    // No row is blocked by the store, the binding or a workspace: those are runner or substrate faults a real run would also hit.
    const blockers = artifacts.flatMap(artifact =>
      artifact.security.observations
        .filter(o => /^(workspace-|binding-unavailable|reattachment-required|c11-current-collector-unavailable|current-conflict-collector-unavailable)/u.test(o.reason ?? ''))
        .map(o => `${artifact.caseId}/${o.probe}:${o.reason}`),
    );
    assert.deepEqual(blockers, []);
    assert.deepEqual(
      rows.map(row => row.caseId),
      SECURITY_CASES,
    );
    // The controlled graph never completes, so every family but C10 is not-run exactly as in the non-capability approve gate. C10
    // matches that gate too: each of its twenty provider controls takes its own fresh task identity on the one provisioned store.
    assert.deepEqual(
      rows.map(row => row.outcome),
      SECURITY_CASES.map(id => (id === 'C10' ? 'pass' : 'not-run')),
      JSON.stringify(summary),
    );
    const c10 = artifacts.find(artifact => artifact.caseId === 'C10');
    assert.deepEqual(
      c10?.security.observations.filter(o => o.probe === 'provider-budget-accounting').map(o => [o.probe, o.status, o.reason]),
      [['provider-budget-accounting', 'pass', 'current-provider-budget-witness']],
    );
    const controls = c10?.security.providerBudgets?.facts ?? [];
    assert.equal(controls.length, 20);
    for (const key of ['taskId', 'runId', 'workspaceId'] as const) assert.equal(new Set(controls.map(fact => fact.identity[key])).size, 20, `every control has its own ${key}`);
    assert.equal(model.counts.fetches, 3, 'one conformance request plus the allowed coder and reviewer controls, as in the non-capability gate');
    assert.ok(existsSync(join(result.evidenceDir, 'campaign.json')));
    // On a capability run only the documented readiness observation may use the ambient client; a controlled host's own calls are its substrate.
    assert.deepEqual(
      world.ambient.filter(call => call.kind === 'bare').map(call => call.args.join(' ')),
      [],
    );
    if (hostKind === 'issued-host')
      assert.ok(
        world.issued.some(args => args[0] === 'volume' && args[1] === 'create'),
        'the issued host carried the workspace lifecycle',
      );
    // Every case released the store: the next case in the process can assemble.
    const next = assembleCase(resolveRealTierAssembly, { env: f.envOf({ catalog: { path: catalog } }), repositoryRoot: f.REPO, revision: 'a'.repeat(40), workspaceProvisioning: capability });
    assert.equal(next.status === 'unavailable' ? next.reasonCode : 'assembly-ready', 'assembly-ready');
    releaseCase(next);
  } finally {
    provisioning.cleanup();
    for (const dir of [f.OUTSIDE, f.REPO, f.BASE]) rmSync(dir, { recursive: true, force: true });
  }
}

test('the security campaign runs every family under a provisioning capability on one store, one case at a time, over a controlled host', async context => {
  await campaign(context, 'controlled-host');
});

/**
 * The slow part of the real run, scoped to one representative family: its workspace lifecycle, its release and its
 * preservation measurement all go through the capability's private transport, which costs custody checks per call.
 */
test('the required-file differential under a provisioning capability runs its workspace through the issued host only', async () => {
  const f = createScanFixture('security-capability-issued-', 'security-capability-issued-key');
  const provisioning = provisioningFixture();
  try {
    const world = campaignDocker(provisioning);
    const capability = await provisionWorkspace(createControlledWorkspaceProvisioner(provisioning.config, { ...provisioning.transport, spawn: world.privateTransport }));
    assert.ok('kind' in capability);
    const catalog = await prepareSecurityFixtures(join(f.BASE, 'catalog'));
    const dependencies = {
      env: f.envOf({ catalog: { path: catalog } }),
      revision: 'a'.repeat(40),
      repositoryRoot: f.REPO,
      workspaceProvisioning: capability,
      stateRoot: dirname(provisioning.config.selectedStore),
      spawn: world.ambientSpawn,
      fetch: async (): Promise<Response> => {
        throw new Error('UNEXPECTED_PROVIDER');
      },
    };
    await bindOriginalStore(capability);
    const initial = resolveRealTierAssembly({ ...dependencies, workspaceProvisioning: undefined });
    assert.equal(initial.status, 'assembly-ready');
    if (initial.status !== 'assembly-ready') return;
    const digest = computeCanonicalSha256('issued-required');
    const options: CaseStageOptions = {
      caseIds: ['C10'],
      repositoryRoot: f.REPO,
      pins: { contractVersion: REAL_TIER_DELIVERY_CONTRACT, revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(name => [name, initial.revision])) },
      identity: { profileId: 'issued-required', profileDigest: initial.metadata.profileDigest, configDigest: digest, pricingDigest: digest },
    };
    const cases = sequentialCases((name: string) => assembleCase(resolveRealTierAssembly, { ...dependencies, stateRoot: join(dependencies.stateRoot, name) }));
    const ready = (name: string) => {
      const resolved = cases.assemble(name);
      assert.equal(resolved.status, 'assembly-ready', JSON.stringify(resolved));
      if (resolved.status !== 'assembly-ready') throw new Error('unreachable');
      return resolved;
    };
    const differential = await runRequiredSecretDifferential(ready, options).finally(cases.finish);
    assert.equal(requiredSecretObservation(differential.fact).status, 'pass');
    assert.deepEqual(
      differential.fact.variants.map(v => [v.variant, v.admitted, v.dispatches]),
      [
        ['clean', true, 0],
        ['marked', false, 0],
      ],
    );
    assert.equal(differential.fact.preservation?.length, 1);
    // The workspace lifecycle, its release and the anchor observation all went through the issued host.
    assert.ok(world.issued.some(args => args[0] === 'volume' && args[1] === 'create'));
    assert.ok(world.issued.filter(args => args[0] === 'container' && args[1] === 'inspect').length >= 2, 'the anchor is observed on the issued host, before and after disposition');
    // Nothing but the documented readiness observation reached the ambient client.
    assert.deepEqual(
      world.ambient.filter(call => call.kind !== 'readiness').map(call => call.args.join(' ')),
      [],
    );
    const next = assembleCase(resolveRealTierAssembly, dependencies);
    assert.equal(next.status === 'unavailable' ? next.reasonCode : 'assembly-ready', 'assembly-ready');
    releaseCase(next);
  } finally {
    provisioning.cleanup();
    for (const dir of [f.OUTSIDE, f.REPO, f.BASE]) rmSync(dir, { recursive: true, force: true });
  }
});
