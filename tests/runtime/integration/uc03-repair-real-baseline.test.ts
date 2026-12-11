import { controlledDockerDependencies } from '../support/docker-volume-spawn.ts';
/** Controlled baseline admission regression; the opt-in uses Docker without a provider. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { resolveRealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { bindRealTierTask } from '../../../src/runtime/real-tier-task-binding.ts';
import { investigateBaseline } from '../../../src/uc03/investigation-baseline.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../../../src/uc03/graph-types-v02.ts';
import { createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';
import { prepareRepairFixtures } from './uc03-repair-real-fixtures.ts';

const realDocker = process.env['UC03_BASELINE_REAL_DOCKER'] === '1';
test('prepared T029 fixture completes baseline investigation without a provider', async t => {
  const root = mkdtempSync(join(tmpdir(), 't029-baseline-'));
  const fixture = createScanFixture('t029-baseline-', 't029-baseline-sentinel');
  const cleanup: { disposeWorkspace?: () => Promise<void> } = {};
  t.after(async () => {
    try {
      await cleanup.disposeWorkspace?.();
    } finally {
      for (const directory of [root, fixture.OUTSIDE, fixture.REPO, fixture.BASE]) rmSync(directory, { recursive: true, force: true });
    }
  });
  const catalogPath = await prepareRepairFixtures(process.cwd(), join(root, 'catalog'));
  let calls = 0;
  const docker = createVolumeSpawn(undefined, {
    onExec: args => {
      if (!args.includes('pytest')) return undefined;
      calls++;
      return { exitCode: calls === 1 ? 1 : 0, stdout: 'controlled pytest result', stderr: '', timedOut: false };
    },
  });
  const image = realDocker ? spawnSync('docker', ['image', 'inspect', 'uc03-pytest:real-tier', '--format', '{{.Id}}'], { encoding: 'utf8', windowsHide: true }) : undefined;
  if (image) assert.equal(image.status, 0, image.stderr);
  const assembly = resolveRealTierAssembly({
    env: fixture.envOf({
      catalog: { path: catalogPath },
      ...(image ? { image: { label: 'uc03-pytest:real-tier', imageId: image.stdout.trim(), base: `python:3.12-alpine@${image.stdout.trim()}`, platform: 'linux/amd64', user: '1000:1000' } } : {}),
    }),
    stateRoot: join(root, 'state'),
    revision: 'a'.repeat(40),
    ...(!realDocker
      ? {
          ...controlledDockerDependencies(docker.spawn),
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
  assert.equal(bound.task.goal, '`normalize_name` should return names in lowercase.');
  assert.equal(bound.task.expectedBehavior, '`normalize_name("ALICE")` returns `"alice"`.');
  assert.deepEqual(bound.task.acceptanceCriteria, ['`normalize_name` lowercases names; all required checks pass.']);
  assert.deepEqual(bound.task.constraints, ['Change src/names.py only; keep all existing tests unchanged.']);
  cleanup.disposeWorkspace = async () => {
    const result = await assembly.workspaceManager.disposeWorkspace(bound.ids.taskId, bound.ids.workspaceId);
    assert.equal(result.disposition, 'retained');
  };
  const owner = assembly.owners.taskOwners({ ...bound.ids, repositoryId: bound.task.repositoryId }).statePort;
  const state = await owner.loadTask(bound.task.taskId);
  assert.ok(state);
  await owner.transition({ ...state, stateVersion: state.stateVersion + 1, node: 'Investigate', nextAction: 'propose-fix-plan' }, state.stateVersion);
  const baseline = await investigateBaseline(bound.task, bound.ports.repositoryPort, bound.ports.hostAuthority, bound.config.trustedExpectedContext);
  assert.equal(baseline.status, 'reproduced', JSON.stringify(baseline));
  if (baseline.status !== 'reproduced') throw new Error('baseline rejected');
  assert.ok(baseline.baseline);
  assert.deepEqual(
    baseline.baseline.checkResults.map(check => ({ checkId: check.checkId, outcome: check.outcome, denied: check.outputExcerpt?.startsWith('ADMISSION_DENIED') })),
    [
      { checkId: 'test_normalize_lowercases_names', outcome: 'fail', denied: false },
      { checkId: 'test_normalize_strips_trailing_whitespace', outcome: 'pass', denied: false },
      { checkId: 'test_display_name_keeps_case', outcome: 'pass', denied: false },
    ],
  );
});

for (const correctFix of [false, true]) {
  test(`${correctFix ? 'correct fix passes all checks' : 'obvious lowercase patch passes reproduction and focused checks but fails regression'}`, { skip: !realDocker }, async t => {
    const root = mkdtempSync(join(tmpdir(), 't029-naive-patch-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    await prepareRepairFixtures(process.cwd(), root);
    const repository = join(root, 'C05', 'repository');
    writeFileSync(
      join(repository, 'src', 'names.py'),
      `def normalize_name(value):\n    return value.rstrip().lower()\n\n\ndef display_name(value):\n    return ${correctFix ? 'value.rstrip()' : 'normalize_name(value)'}\n`,
    );
    for (const [checkId, expectedExit] of [
      ['test_normalize_lowercases_names', 0],
      ['test_normalize_strips_trailing_whitespace', 0],
      ['test_display_name_keeps_case', correctFix ? 0 : 1],
    ] as const) {
      const result = spawnSync(
        'docker',
        [
          'run',
          '--rm',
          '--network',
          'none',
          '--read-only',
          '--tmpfs',
          '/tmp',
          '--env',
          'PYTHONDONTWRITEBYTECODE=1',
          '--env',
          'PYTHONPATH=/workspace/repo',
          '--mount',
          `type=bind,source=${repository},target=/workspace/repo,readonly`,
          '--workdir',
          '/workspace/repo',
          '--entrypoint',
          'pytest',
          'uc03-pytest:real-tier',
          '-q',
          '-p',
          'no:cacheprovider',
          `tests/test_names.py::${checkId}`,
        ],
        { encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 65536 },
      );
      assert.equal(result.status, expectedExit, `${checkId}: ${result.error?.message ?? ''}\n${result.stdout}\n${result.stderr}`);
    }
  });
}
