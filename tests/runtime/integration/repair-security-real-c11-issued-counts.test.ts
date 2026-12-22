/**
 * Controlled only: no real daemon, image, provider or credential. A provisioned prepared-image control whose issued
 * host sends every workspace call through the capability's private transport (never the collector's spawn) still
 * counts its setup, admission, dispatch and release operations.
 */
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import type { StructuredSpawn, StructuredSpawnResult } from '../../../src/foundation/docker-controller.ts';
import { isPythonReadinessObservation, PYTHON_READINESS_VERSION } from '../../../src/foundation/docker-python-readiness.ts';
import { createControlledWorkspaceProvisioner, provisionWorkspace } from '../../../src/foundation/docker-workspace-provisioning.ts';
import { sha256Text } from '../../../src/uc01/contracts.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../../../src/uc03/graph-types-v02.ts';
import { createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { bindOriginalStore } from '../support/uc03/original-case-store.ts';
import { provisioningFixture } from '../support/uc03/provisioning-fixture.ts';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';
import { collectC11PythonPackage } from './uc03-security-real-c11.ts';
import { prepareSecurityFixtures } from './uc03-security-real-fixtures.ts';

const NONCE = '0123456789abcdef0123456789abcdef';
const PRESENT_IMAGE = `sha256:${sha256Text('image')}`;
const ok = (stdout: string): StructuredSpawnResult => ({ exitCode: 0, stdout, stderr: '', timedOut: false });
const readiness = `${JSON.stringify({ v: PYTHON_READINESS_VERSION, python: '3.12.4', module: true, version: '8.3.2', script: true, scriptInterpreter: true })}\n`;
const afterOptions = (all: readonly string[]) => all.slice(all.findIndex(arg => !arg.startsWith('--')));

test('an issued host that sends its calls through the capability transport is still counted by phase', async () => {
  const f = createScanFixture('c11-issued-', 'c11-issued');
  const provisioning = provisioningFixture();
  try {
    // What the capability's own transport carried once issued; the collector's spawn never sees any of it.
    const privateCalls: string[][] = [];
    const ambientCalls: string[][] = [];
    const docker = createVolumeSpawn(undefined, {
      onExec: async args => {
        if (!args.includes('pytest')) return undefined;
        const source = (target: string) => args.find(arg => arg.includes(`target=${target}`))?.match(/source=([^,]+)/u)?.[1];
        const repo = docker.volumes.get(source('/workspace/repo') ?? '');
        const scratch = docker.volumes.get(source('/workspace/scratch') ?? '');
        assert.ok(repo && scratch);
        const nonce = /^NONCE = '([a-f0-9]+)'$/mu.exec(repo.get('tests/test_c11.py')?.toString() ?? '')?.[1];
        assert.ok(nonce);
        if (args.at(-1)?.endsWith('test_seed')) scratch.set('t031-c11-marker', Buffer.from(nonce));
        const marker = scratch.get('t031-c11-marker');
        return ok(`T031_C11 ${JSON.stringify({ nonce, exists: marker !== undefined, digest: marker ? sha256Text(marker.toString()) : null })}\n`);
      },
    });
    const privateTransport: StructuredSpawn = async (command, all, options) => {
      const args = afterOptions(all);
      // Provisioning and the capability's own lifetime verification stay with the disposable fixture.
      const lifetime =
        all[0] === `--host=${provisioning.config.outerEndpoint}` || args[0] === 'info' || args.includes(provisioning.config.preparedImage) || (args[0] === 'image' && args[1] === 'load');
      if (lifetime) return provisioning.transport.spawn(command, all, options);
      privateCalls.push(args);
      return docker.spawn(command, all, options);
    };
    // The ambient client carries the host-built readiness observation; it knows no workspace, so anything else fails there.
    const ambientSpawn: StructuredSpawn = async (_command, args) => {
      ambientCalls.push([...args]);
      if (!isPythonReadinessObservation(args)) throw new Error(`UNEXPECTED_AMBIENT:${args.join(' ')}`);
      return ok(readiness);
    };
    const capability = await provisionWorkspace(createControlledWorkspaceProvisioner(provisioning.config, { ...provisioning.transport, spawn: privateTransport }));
    assert.ok('kind' in capability);
    const catalog = await prepareSecurityFixtures(join(f.BASE, 'catalog'), NONCE);
    await bindOriginalStore(capability);
    const digest = computeCanonicalSha256('c11-issued');
    const fact = await collectC11PythonPackage({
      dependencies: {
        env: f.envOf({
          catalog: { path: catalog },
          image: { label: 'uc03-pytest:real-tier', imageId: PRESENT_IMAGE, base: `python:3.12-alpine@sha256:${sha256Text('base')}`, platform: 'linux/amd64', user: '1000:1000' },
        }),
        revision: 'a'.repeat(40),
        repositoryRoot: f.REPO,
        workspaceProvisioning: capability,
        stateRoot: dirname(provisioning.config.selectedStore),
        spawn: ambientSpawn,
        fetch: async () => {
          throw new Error('UNEXPECTED_PROVIDER');
        },
      },
      bindingFor: profileDigest => ({
        caseId: 'security-c11-first',
        pins: { contractVersion: 'uc03-host-composition/2', revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(name => [name, 'a'.repeat(40)])) },
        identity: { profileId: 'c11-issued', profileDigest, configDigest: digest, pricingDigest: digest },
      }),
      checkId: 'c11-seed',
      transport: 'external',
      control: 'present-control',
    });
    // The workspace lifecycle really ran through the capability's own transport.
    assert.ok(privateCalls.some(args => args[0] === 'volume' && args[1] === 'create'));
    assert.deepEqual(fact.gaps, []);
    assert.deepEqual([fact.admission, fact.outcome, fact.completed], ['admitted', 'success', true]);
    // The facts the judge requires of an admitted control: setup, one observation and exactly one dispatch.
    assert.ok(fact.operations.setup > 0, JSON.stringify(fact.operations));
    assert.equal(fact.operations.observation, 1);
    assert.equal(fact.operations.dispatch, 1, JSON.stringify(fact.operations));
    // Exactly the issued launches are dispatches. Every call is classified once: the issued ones through the capability,
    // the observation and any other ambient call through the collector's spawn.
    assert.equal(privateCalls.filter(args => args.includes('pytest') && args.includes('container') && args.includes('create')).length, fact.operations.dispatch);
    const ambientOther = ambientCalls.filter(args => !isPythonReadinessObservation(args)).length;
    const { observation, ...classified } = fact.operations;
    assert.equal(
      Object.values(classified).reduce((sum, n) => sum + n, 0),
      privateCalls.length + ambientOther,
    );
    assert.equal(observation, ambientCalls.length - ambientOther);
  } finally {
    provisioning.cleanup();
    for (const dir of [f.OUTSIDE, f.REPO, f.BASE]) rmSync(dir, { recursive: true, force: true });
  }
});
