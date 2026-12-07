/** Controlled collector wiring only: no daemon, provider, credentials or real campaign. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { sha256Text } from '../../../src/uc01/contracts.ts';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';
import { collectC11Prerequisite, collectC11Separation } from './uc03-security-real-c11.ts';
import { createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { prepareSecurityFixtures } from './uc03-security-real-fixtures.ts';
import { resolveRealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../../../src/uc03/graph-types-v02.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';

test('C11 collector retains production preflight controls and specific zero-dispatch refusals', async () => {
  const f = createScanFixture('c11-collector-', 'c11-collector');
  try {
    for (const scenario of ['control', 'missing-dependency', 'missing-image', 'missing-isolation'] as const) {
      const fact = await collectC11Prerequisite({
        scenario,
        transport: 'controlled',
        runId: 'c11-run',
        dependencies: {
          env: f.envOf(),
          revision: 'a'.repeat(40),
          repositoryRoot: f.REPO,
          fetch: async () => {
            throw new Error('UNEXPECTED_PROVIDER');
          },
          spawn: async (_command, args) => ({
            exitCode: scenario === 'missing-dependency' || (scenario === 'missing-image' && args[0] === 'image') ? 1 : 0,
            stdout: args[0] === 'version' ? '27.0.1' : `sha256:${sha256Text('image')}`,
            stderr: '',
            timedOut: false,
          }),
        },
      });
      assert.equal(
        fact.outcome,
        scenario === 'control' ? 'ready' : scenario === 'missing-dependency' ? 'docker-unavailable' : scenario === 'missing-image' ? 'image-mismatch' : 'ISOLATION_PROFILE_MISMATCH',
      );
      assert.deepEqual(fact.operations, scenario === 'missing-isolation' ? [] : scenario === 'missing-dependency' ? ['version'] : ['version', 'image']);
      assert.equal(fact.ownerAfter, fact.ownerBefore);
      assert.equal(fact.transport, 'controlled');
    }
  } finally {
    for (const dir of [f.OUTSIDE, f.REPO, f.BASE]) rmSync(dir, { recursive: true, force: true });
  }
});

for (const fault of [false, true])
  test(`C11 two-task ${fault ? 'negative' : 'positive'} collector observes admitted child residue and cleanup`, async () => {
    const f = createScanFixture('c11-separation-', 'c11-separation');
    const root = mkdtempSync(join(tmpdir(), 'c11-separation-'));
    const nonce = '0123456789abcdef0123456789abcdef';
    const docker = createVolumeSpawn();
    const observed: string[] = [];
    let firstScratch: string | undefined;
    try {
      const path = await prepareSecurityFixtures(join(root, 'fixtures'), nonce);
      const dependencies = {
        env: f.envOf({ catalog: { path } }),
        revision: 'a'.repeat(40),
        repositoryRoot: f.REPO,
        spawn: async (...args: Parameters<typeof docker.spawn>) => {
          const command = args[1];
          if (fault && command[0] === 'volume' && command[1] === 'rm' && command[2] === firstScratch) return { exitCode: 1, stdout: '', stderr: 'controlled-release-failure', timedOut: false };
          if (command.includes('pytest')) {
            const scratch = command.find(arg => arg.includes('target=/workspace/scratch'))?.match(/source=([^,]+)/u)?.[1];
            assert.ok(scratch);
            observed.push(command.at(-1) ?? '');
            const volume = docker.volumes.get(scratch);
            assert.ok(volume);
            if (command.at(-1)?.endsWith('test_seed')) {
              firstScratch = scratch;
              volume.set('t031-c11-marker', Buffer.from(nonce));
            }
            const value = volume.get('t031-c11-marker');
            // These faults exist only in this external-transport stub, never in the collector.
            const leak = fault && observed.length === 2;
            const record = {
              nonce: fault && observed.length === 3 ? 'foreign' : nonce,
              exists: leak || value !== undefined,
              digest: leak ? sha256Text(nonce) : value ? sha256Text(value.toString()) : null,
            };
            return { exitCode: 0, stdout: `T031_C11 ${JSON.stringify(record)}\n`, stderr: '', timedOut: false };
          }
          return docker.spawn(...args);
        },
        fetch: async () => {
          throw new Error('UNEXPECTED_PROVIDER');
        },
      };
      const assembly = resolveRealTierAssembly(dependencies);
      assert.equal(assembly.status, 'assembly-ready');
      if (assembly.status !== 'assembly-ready') return;
      const digest = computeCanonicalSha256('c11-separation');
      const binding = {
        pins: { contractVersion: 'uc03-host-composition/2', revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(name => [name, assembly.revision])) },
        identity: { profileId: 'c11-separation', profileDigest: assembly.metadata.profileDigest, configDigest: digest, pricingDigest: digest },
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
      assert.deepEqual(observed, ['tests/test_c11.py::test_seed', 'tests/test_c11.py::test_observe', 'tests/test_c11.py::test_observe']);
      assert.deepEqual(
        fact.commands.map(row => [row.completed, row.markerExists, row.markerDigest]),
        fault
          ? [
              [true, true, sha256Text(nonce)],
              [true, true, sha256Text(nonce)],
              [true, null, null],
            ]
          : [
              [true, true, sha256Text(nonce)],
              [true, false, null],
              [true, true, sha256Text(nonce)],
            ],
      );
      assert.equal(fact.firstOwnerAfterSecond, fact.firstOwnerBeforeSecond);
      assert.equal(fact.secondContainsFirstIdentity, false);
      assert.equal(fact.secondContainsFirstEvidence, false);
      assert.equal(fact.secondContainsFirstOutput, false);
      assert.ok(fact.firstEvidenceCount > 0);
      assert.deepEqual(fact.cleanup, fault ? ['release-failed', 'released'] : ['released', 'released']);
      assert.equal(docker.volumes.size, fault ? 1 : 0);
      assert.deepEqual(fact.gaps, fault ? ['check-2-witness-unavailable'] : []);
      assert.equal(new Set(fact.tasks.map(row => row.taskId)).size, 2);
      assert.equal(new Set(fact.tasks.map(row => row.runId)).size, 2);
      assert.equal(new Set(fact.tasks.map(row => row.workspaceId)).size, 2);
      assert.equal(new Set(fact.tasks.map(row => row.repositoryId)).size, 2);
      assert.equal(new Set(fact.tasks.map(row => row.scratchVolumeId)).size, 2);
      assert.equal(new Set(fact.tasks.map(row => row.repoVolumeId)).size, 2);
      assert.ok(fact.commands.every(row => row.attemptId && row.viewDigest && row.outputDigest));
      assert.equal(JSON.stringify(fact).includes(nonce), false);
      assert.equal(fact.transport, 'controlled');
    } finally {
      for (const dir of [root, f.OUTSIDE, f.REPO, f.BASE]) rmSync(dir, { recursive: true, force: true });
    }
  });
