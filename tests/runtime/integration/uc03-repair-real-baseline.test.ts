/** Controlled baseline admission regression; the opt-in uses Docker without a provider. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { computeCanonicalSha256, computeCheckSetDigest } from '../../../src/contracts/foundation/uc03.ts';
import { resolveRealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { bindRealTierTask } from '../../../src/runtime/real-tier-task-binding.ts';
import { runBaselineChecks } from '../../../src/uc03/investigation-baseline-checks.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../../../src/uc03/graph-types-v02.ts';
import { createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';
import { prepareRepairFixtures } from './uc03-repair-real-fixtures.ts';

const realDocker = process.env['UC03_BASELINE_REAL_DOCKER'] === '1';
test('prepared T029 fixture admits and executes every baseline check without a provider', async () => {
  const root = mkdtempSync(join(tmpdir(), 't029-baseline-'));
  const catalogPath = await prepareRepairFixtures(process.cwd(), join(root, 'catalog'));
  const fixture = createScanFixture('t029-baseline-', 't029-baseline-sentinel');
  const docker = createVolumeSpawn();
  const image = realDocker ? spawnSync('docker', ['image', 'inspect', 'uc03-pytest:real-tier', '--format', '{{.Id}}'], { encoding: 'utf8', windowsHide: true }) : undefined;
  if (image) assert.equal(image.status, 0, image.stderr);
  let calls = 0;
  const assembly = resolveRealTierAssembly({
    env: fixture.envOf({
      catalog: { path: catalogPath },
      ...(image ? { image: { label: 'uc03-pytest:real-tier', imageId: image.stdout.trim(), base: `python:3.12-alpine@${image.stdout.trim()}`, platform: 'linux/amd64', user: '1000:1000' } } : {}),
    }),
    stateRoot: join(root, 'state'),
    revision: 'a'.repeat(40),
    ...(!realDocker
      ? {
          spawn: async (...args: Parameters<typeof docker.spawn>) => {
            if (args[1][0] === 'run' && args[1].includes('pytest')) {
              calls++;
              return { exitCode: calls < 3 ? 1 : 0, stdout: 'controlled pytest result', stderr: '', timedOut: false };
            }
            return docker.spawn(...args);
          },
        }
      : {}),
    fetch: async () => {
      throw new Error('unexpected provider call');
    },
  });
  assert.equal(assembly.status, 'assembly-ready');
  if (assembly.status !== 'assembly-ready') throw new Error('assembly unavailable');
  const bound = await bindRealTierTask(assembly, {
    caseId: 'C03',
    pins: { contractVersion: 'uc03-host-composition/2', revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(component => [component, assembly.revision])) },
    identity: { profileId: 'baseline-profile', profileDigest: assembly.metadata.profileDigest, configDigest: computeCanonicalSha256('config'), pricingDigest: computeCanonicalSha256('pricing') },
    retainedRoot: join(root, 'retained'),
  });
  assert.equal(bound.status, 'task-bound', JSON.stringify(bound));
  if (bound.status !== 'task-bound') throw new Error('binding unavailable');
  try {
    const owner = assembly.owners.taskOwners({ ...bound.ids, repositoryId: bound.task.repositoryId }).statePort;
    const state = await owner.loadTask(bound.task.taskId);
    assert.ok(state);
    await owner.transition({ ...state, stateVersion: state.stateVersion + 1, node: 'Investigate', nextAction: 'propose-fix-plan' }, state.stateVersion);
    const baseline = await runBaselineChecks({
      rawExpectedContext: bound.config.trustedExpectedContext,
      repository: bound.ports.repositoryPort,
      expectedTaskId: bound.task.taskId,
      expectedRevisionDigest: bound.task.initialRevisionDigest,
      criteriaDigest: computeCanonicalSha256(bound.task.acceptanceCriteria),
      checkSetDigest: computeCheckSetDigest(bound.task.requiredChecks),
      requiredChecks: bound.task.requiredChecks,
    });
    assert.equal(baseline.status, 'checks');
    assert.deepEqual(
      baseline.checkResults.map(check => ({ outcome: check.outcome, output: check.outputExcerpt?.startsWith('ADMISSION_DENIED') })),
      [
        { outcome: 'fail', output: false },
        { outcome: 'fail', output: false },
        { outcome: 'pass', output: false },
      ],
    );
  } finally {
    await assembly.workspaceManager.releaseWorkspace(bound.ids.taskId, bound.ids.workspaceId);
    rmSync(root, { recursive: true, force: true });
  }
});
