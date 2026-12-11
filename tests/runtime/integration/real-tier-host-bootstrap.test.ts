/** Controlled checks of the trusted operator host bootstrap: CLI, capability loading and campaign composition. Zero real Docker effects. */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { runHostBootstrap } from '../../../src/cli/real-tier-host-bootstrap.ts';
import { createControlledWorkspaceProvisioner, provisionWorkspace, type WorkspaceProvisionerConfig } from '../../../src/foundation/docker-workspace-provisioning.ts';
import { issueIsolatedDockerHost, pinnedHostOf, validateWorkspaceLifecycleHostConfig, workspaceHostProvider } from '../../../src/foundation/docker-workspace-host.ts';
import { HOST_OPERATOR_ENV, lifecycleSectionOf, loadOperatorProvisioning, operatorProvisioningFor } from '../../../src/runtime/real-tier-host-operator.ts';
import type { RealTierDependencies } from '../../../src/runtime/real-tier-assembly.ts';
import type { DurableStore } from '../../../src/persistence/store.ts';
import { PROVISIONED_CONTAINER_ID, provisioningFixture } from '../support/uc03/provisioning-fixture.ts';
import { runCampaign } from './uc03-success-real-run.ts';
import { runSecurityCampaign } from './uc03-security-real-run.ts';

type Fixture = ReturnType<typeof provisioningFixture>;
const controlledFor = (f: Fixture) => (config: WorkspaceProvisionerConfig) => createControlledWorkspaceProvisioner(config, f.transport);
function bootstrap(f: Fixture, args: readonly string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const run = runHostBootstrap(args, { stdout: text => void out.push(text), stderr: text => void err.push(text) }, controlledFor(f));
  return run.then(code => ({ code, out: out.join(''), err: err.join('') }));
}
let written = 0;
const configFile = (f: Fixture, config: unknown = f.config) => {
  const path = join(f.root, `operator-${written++}.json`);
  writeFileSync(path, JSON.stringify(config));
  return path;
};

test('provision prints only the non-secret lifecycle section and refuses a second attempt without holding the issuance', async () => {
  const f = provisioningFixture();
  try {
    const path = configFile(f);
    const first = await bootstrap(f, ['provision', path]);
    assert.equal(first.code, 0);
    assert.equal(first.err, '');
    const section = (JSON.parse(first.out) as { workspaceLifecycle: Record<string, unknown> }).workspaceLifecycle;
    assert.deepEqual(Object.keys(section).sort(), ['daemonIdentity', 'endpoint', 'namespace', 'provisioning', 'provisioningReference', 'selectedStore', 'tls']);
    assert.equal(section['endpoint'], f.config.endpoint);
    assert.equal(section['daemonIdentity'], 'inner-daemon-01');
    assert.equal(section['namespace'], f.config.namespace);
    assert.equal(section['selectedStore'], f.config.selectedStore);
    assert.deepEqual(section['provisioning'], { endpoint: f.config.outerEndpoint, containerId: PROVISIONED_CONTAINER_ID });
    assert.deepEqual(section['tls'], {
      caCert: join(f.config.authorityRoot, 'ca.pem'),
      clientCert: join(f.config.authorityRoot, 'client.pem'),
      clientKey: join(f.config.authorityRoot, 'client-key.pem'),
    });
    assert.notEqual(validateWorkspaceLifecycleHostConfig(section), null);
    // No key bytes, in any common encoding, and no custody paths other than the three client files.
    for (const name of readdirSync(f.config.authorityRoot).filter(entry => entry.endsWith('.pem'))) {
      const bytes = readFileSync(join(f.config.authorityRoot, name));
      for (const encoded of [bytes.toString('hex'), bytes.toString('base64'), bytes.toString('latin1')]) assert.ok(!first.out.includes(encoded), name);
    }
    assert.ok(!/BEGIN|ca-key|server-key/u.test(first.out));
    assert.equal(f.calls.filter(args => args.includes('create')).length, 1);

    const before = f.calls.length;
    const second = await bootstrap(f, ['provision', path]);
    assert.deepEqual([second.code, second.out, second.err], [2, '', 'HOST_BOOTSTRAP_REFUSED already-attempted\n']);
    assert.equal(f.calls.length, before, 'a second attempt makes no Docker call');
    assert.equal(existsSync(join(f.config.authorityRoot, '06-held.json')), false, 'a refused repeat must not hold the good issuance');
  } finally {
    f.cleanup();
  }
});

test('concurrent provision commands claim the single attempt atomically: exactly one reaches Docker', async () => {
  const f = provisioningFixture();
  try {
    const path = configFile(f);
    const results = await Promise.all([bootstrap(f, ['provision', path]), bootstrap(f, ['provision', path])]);
    assert.deepEqual(results.map(result => result.code).sort(), [0, 2]);
    assert.equal(results.find(result => result.code === 2)?.err, 'HOST_BOOTSTRAP_REFUSED already-attempted\n');
    assert.equal(f.calls.filter(args => args.includes('create')).length, 1);
    assert.equal(existsSync(join(f.config.authorityRoot, '06-held.json')), false);
  } finally {
    f.cleanup();
  }
});

test('a looping config path refuses as config-invalid instead of escaping a filesystem error', async t => {
  const f = provisioningFixture();
  try {
    const loop = join(f.root, 'loop.json');
    try {
      symlinkSync(loop, loop);
    } catch {
      t.skip('symbolic links are unavailable on this host');
      return;
    }
    const result = await bootstrap(f, ['status', loop]);
    assert.deepEqual([result.code, result.out, result.err], [2, '', 'HOST_BOOTSTRAP_REFUSED config-invalid\n']);
    assert.equal(f.calls.length, 0);
  } finally {
    f.cleanup();
  }
});

test('status loads the existing issuance through a fresh operator, prints the same section and never creates or starts', async () => {
  const f = provisioningFixture();
  try {
    const path = configFile(f);
    const provisioned = await bootstrap(f, ['provision', path]);
    const effects = () => f.calls.filter(args => args.includes('create') || args.includes('start')).length;
    const calls = f.calls.length;
    const effectsBefore = effects();
    const status = await bootstrap(f, ['status', path]);
    assert.equal(status.code, 0);
    assert.equal(status.out, provisioned.out);
    assert.equal(effects(), effectsBefore, 'status never creates or starts');
    assert.ok(f.calls.length > calls, 'status observes the daemon');
  } finally {
    f.cleanup();
  }
});

test('status on an unprovisioned or malformed config refuses with fixed codes, creating nothing and calling no Docker', async () => {
  const f = provisioningFixture();
  try {
    const refused = await bootstrap(f, ['status', configFile(f)]);
    assert.deepEqual([refused.code, refused.out, refused.err], [2, '', 'HOST_BOOTSTRAP_REFUSED status-refused\n']);
    assert.equal(existsSync(f.config.authorityRoot), false, 'status never initializes records');
    assert.equal(f.calls.length, 0);
    const invalid = [
      ['status'],
      ['unknown', configFile(f)],
      ['provision', join(f.root, 'missing.json')],
      ['provision', configFile(f, { ...f.config, extra: 'x' })],
      ['provision', configFile(f, { ...f.config, namespace: 'X' })],
      ['provision', configFile(f, { ...f.config, limits: { memoryBytes: 0, cpus: 1, pids: 1 } })],
    ] as const;
    const codes: string[] = [];
    for (const args of invalid) codes.push((await bootstrap(f, args)).err.trim());
    assert.deepEqual(codes, [
      'HOST_BOOTSTRAP_REFUSED usage',
      'HOST_BOOTSTRAP_REFUSED usage',
      'HOST_BOOTSTRAP_REFUSED config-invalid',
      'HOST_BOOTSTRAP_REFUSED config-invalid',
      'HOST_BOOTSTRAP_REFUSED config-invalid',
      'HOST_BOOTSTRAP_REFUSED config-invalid',
    ]);
    assert.equal(f.calls.length, 0);
    assert.equal(existsSync(f.config.authorityRoot), false);
  } finally {
    f.cleanup();
  }
});

test('a lost provisioning reply refuses with a fixed code and leaves the unknown effect held', async () => {
  const f = provisioningFixture();
  try {
    f.facts.unknownStart = true;
    const result = await bootstrap(f, ['provision', configFile(f)]);
    assert.deepEqual([result.code, result.out, result.err], [2, '', 'HOST_BOOTSTRAP_REFUSED provisioning-refused\n']);
    assert.equal(f.calls.filter(args => args.includes('create')).length, 1);
  } finally {
    f.cleanup();
  }
});

test('the operator capability loads once from the operator environment; absence, bad config and refusing loads grant nothing', async () => {
  const f = provisioningFixture();
  try {
    const path = configFile(f);
    assert.deepEqual(await loadOperatorProvisioning({}, controlledFor(f)), {});
    assert.deepEqual(await loadOperatorProvisioning({ [HOST_OPERATOR_ENV]: '' }, controlledFor(f)), {});
    // Nothing provisioned yet: the load refuses, initializes nothing and calls no Docker.
    assert.deepEqual(await loadOperatorProvisioning({ [HOST_OPERATOR_ENV]: path }, controlledFor(f)), { refusal: 'host-operator-load-refused' });
    assert.deepEqual(await loadOperatorProvisioning({ [HOST_OPERATOR_ENV]: join(f.root, 'missing.json') }, controlledFor(f)), { refusal: 'host-operator-config-invalid' });
    assert.deepEqual(await loadOperatorProvisioning({ [HOST_OPERATOR_ENV]: configFile(f, { ...f.config, endpoint: 'tcp://0.0.0.0:1' }) }, controlledFor(f)), {
      refusal: 'host-operator-config-invalid',
    });
    assert.equal(f.calls.length, 0);
    assert.equal(existsSync(f.config.authorityRoot), false);

    assert.ok('kind' in (await provisionWorkspace(createControlledWorkspaceProvisioner(f.config, f.transport))));
    const loaded = await loadOperatorProvisioning({ [HOST_OPERATOR_ENV]: path }, controlledFor(f));
    assert.ok(loaded.workspaceProvisioning);
    assert.equal(loaded.refusal, undefined);
    const lines: string[] = [];
    assert.deepEqual(await operatorProvisioningFor({ [HOST_OPERATOR_ENV]: join(f.root, 'missing.json') }, text => void lines.push(text)), {});
    assert.deepEqual(lines, ['HOST_OPERATOR_REFUSED host-operator-config-invalid\n']);
    // The profile channel cannot carry or name the operator config.
    const section = await lifecycleSectionOf(loaded.workspaceProvisioning, f.config);
    assert.ok(section);
    assert.ok(!JSON.stringify(section).includes('operator'));
    for (const injected of [{ hostOperator: path }, { authorityRoot: f.config.authorityRoot }, { operatorConfig: path }]) {
      assert.equal(validateWorkspaceLifecycleHostConfig({ ...section, ...injected }), null);
    }
    assert.deepEqual(await loadOperatorProvisioning({ UC03_REAL_TIER_PROFILE: path }, controlledFor(f)), {});
  } finally {
    f.cleanup();
  }
});

test('host provider: the capability alone yields a host, with or without an observing spawn; absence keeps host-unconfigured', async () => {
  const f = provisioningFixture();
  try {
    const capability = await provisionWorkspace(createControlledWorkspaceProvisioner(f.config, f.transport));
    assert.ok('kind' in capability);
    const store = { baseDir: f.config.selectedStore } as DurableStore;
    const observing = async () => ({ exitCode: 0, stdout: '', stderr: '', timedOut: false });
    const section = await lifecycleSectionOf(capability, f.config);
    assert.ok(section);
    assert.ok(pinnedHostOf(await issueIsolatedDockerHost(section, store, capability)), 'the printed section matches the issued host');
    // The section carries no authority: without the capability it never yields a host.
    assert.equal(pinnedHostOf(await issueIsolatedDockerHost(section, store)), undefined);
    assert.deepEqual(await workspaceHostProvider(undefined, undefined)(store), { status: 'unavailable', reason: 'host-unconfigured' });
    assert.deepEqual(await workspaceHostProvider(observing, undefined)(store), { status: 'refused', reason: 'undeclared-controlled-spawn' });
    assert.ok(pinnedHostOf(await workspaceHostProvider(undefined, undefined, capability)(store)));
    assert.ok(pinnedHostOf(await workspaceHostProvider(observing, undefined, capability)(store)));
    assert.equal(pinnedHostOf(await workspaceHostProvider(observing, undefined, capability)({ baseDir: join(f.root, 'other') } as DurableStore)), undefined);
  } finally {
    f.cleanup();
  }
});

test('campaign composition passes the capability to every assembly and absence passes none', async () => {
  const f = provisioningFixture();
  try {
    const capability = await provisionWorkspace(createControlledWorkspaceProvisioner(f.config, f.transport));
    assert.ok('kind' in capability);
    for (const supplied of [capability, undefined]) {
      const seen: RealTierDependencies[] = [];
      const assemble = (dependencies: RealTierDependencies) => {
        seen.push(dependencies);
        return { status: 'unavailable' as const, reasonCode: 'stub', path: '$' };
      };
      const base = { env: {}, repositoryRoot: f.root, candidateSha: 'a'.repeat(40), assemble, ...(supplied ? { workspaceProvisioning: supplied } : {}) };
      await runCampaign({ ...base, mode: 'campaign', evidenceDir: join(f.root, 'evidence-success') });
      await runSecurityCampaign({ ...base, evidenceDir: join(f.root, 'evidence-security') });
      assert.equal(seen.length, 2);
      for (const dependencies of seen) assert.equal(dependencies.workspaceProvisioning, supplied);
    }
    assert.equal(f.calls.filter(args => args.includes('create')).length, 1, 'composition makes no provisioning effect');
  } finally {
    f.cleanup();
  }
});
