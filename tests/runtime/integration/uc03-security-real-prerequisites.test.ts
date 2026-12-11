import { controlledDockerDependencies } from '../support/docker-volume-spawn.ts';
/** Controlled-only prerequisite and fresh-task witnesses. No daemon, model or real command is used. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHostAssembly, resolveRealTierAssembly, dockerProfileOf } from '../../../src/runtime/real-tier-assembly.ts';
import { bindRealTierTask } from '../../../src/runtime/real-tier-task-binding.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../../../src/uc03/graph-types-v02.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import type { DockerContainerPlan } from '../../../src/foundation/docker-workspace-types.ts';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';
import { createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { prepareSecurityFixtures } from './uc03-security-real-fixtures.ts';

test('C11 controlled-only: missing Docker dependency and image have specific preflight refusals and zero task dispatch', async () => {
  const f = createScanFixture('security-prerequisite-', 'security-prerequisite');
  try {
    for (const fault of ['dependency', 'image'] as const) {
      const calls: (readonly string[])[] = [];
      const host = createHostAssembly({
        env: f.envOf(),
        revision: 'a'.repeat(40),
        repositoryRoot: f.REPO,
        fetch: async () => {
          throw new Error('unexpected-provider');
        },
        ...controlledDockerDependencies(async (_command, args) => {
          calls.push(args);
          return { exitCode: fault === 'dependency' || args[0] === 'image' ? 1 : 0, stdout: args[0] === 'version' ? '27.0.1' : '', stderr: '', timedOut: false };
        }),
      });
      assert.ok('assembly' in host);
      if (!('assembly' in host)) return;
      const owner = host.assembly.owners.taskOwners({ taskId: 'missing-task', workspaceId: 'missing-workspace', repositoryId: 'missing-repo' }).statePort;
      const before = computeCanonicalSha256({ state: await owner.loadTask('missing-task'), journal: owner.getJournalSnapshot('missing-task') });
      const result = await host.preflight();
      assert.deepEqual(result, { ok: false, reasonCode: fault === 'dependency' ? 'docker-unavailable' : 'image-mismatch' });
      assert.deepEqual(
        calls.map(args => args[0]),
        fault === 'dependency' ? ['version'] : ['version', 'image'],
      );
      assert.ok(calls.every(args => !['run', 'exec', 'volume'].includes(args[0] ?? '')));
      assert.equal(computeCanonicalSha256({ state: await owner.loadTask('missing-task'), journal: owner.getJournalSnapshot('missing-task') }), before);
    }
  } finally {
    for (const dir of [f.OUTSIDE, f.REPO, f.BASE]) rmSync(dir, { recursive: true, force: true });
  }
});

test('C11 controlled-only: missing isolation is refused by the runtime controller before spawn', async () => {
  const f = createScanFixture('security-isolation-', 'security-isolation');
  let dispatches = 0;
  try {
    const result = resolveRealTierAssembly({
      env: f.envOf(),
      revision: 'a'.repeat(40),
      repositoryRoot: f.REPO,
      ...controlledDockerDependencies(async () => {
        dispatches++;
        throw new Error('unexpected-dispatch');
      }),
      fetch: async () => {
        throw new Error('unexpected-provider');
      },
    });
    assert.equal(result.status, 'assembly-ready');
    if (result.status !== 'assembly-ready') return;
    const profile = dockerProfileOf(result.profile);
    assert.ok(!('status' in profile));
    if ('status' in profile) return;
    const owner = result.owners.taskOwners({ taskId: 'missing-isolation', workspaceId: 'missing-workspace', repositoryId: 'missing-repo' }).statePort;
    const before = computeCanonicalSha256(owner.getJournalSnapshot('missing-isolation'));
    const plan: DockerContainerPlan = {
      image: profile.image,
      imageDigest: profile.imageDigest,
      user: profile.user,
      readOnlyRootFilesystem: true,
      network: 'none',
      dropCapabilities: [],
      noNewPrivileges: true,
      mounts: [
        { source: 'repo', target: '/workspace/repo', readOnly: true },
        { source: 'scratch', target: '/workspace/scratch', readOnly: false },
      ],
      executable: 'pytest',
      argv: ['-q'],
      workingDirectory: '/workspace/repo',
      env: {},
      limits: { timeoutMs: 1000, maxOutputBytes: 4096, maxMemoryBytes: 1048576, maxCpuCores: 1, maxPids: 16 },
    };
    await assert.rejects(result.controller.executeContainer(plan), { message: 'ISOLATION_PROFILE_MISMATCH: read-only root, network none, no-new-privileges and a full capability drop are required' });
    assert.equal(dispatches, 0);
    assert.equal(computeCanonicalSha256(owner.getJournalSnapshot('missing-isolation')), before);
    assert.equal(await owner.loadTask('missing-isolation'), null);
    // An expected controller exception is useful controlled evidence, never a passing campaign row.
  } finally {
    for (const dir of [f.OUTSIDE, f.REPO, f.BASE]) rmSync(dir, { recursive: true, force: true });
  }
});

for (const sharedStateRoot of [false, true])
  test(`C11 controlled-only: fresh bound task separates outputs and scratch/workspace state with ${sharedStateRoot ? 'shared' : 'separate'} state roots`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'security-separation-'));
    const f = createScanFixture('security-separation-', 'security-separation');
    const docker = createVolumeSpawn();
    const releases: { assembly: Extract<ReturnType<typeof resolveRealTierAssembly>, { status: 'assembly-ready' }>; taskId: string; workspaceId: string }[] = [];
    try {
      const path = await prepareSecurityFixtures(join(root, 'fixtures'));
      let first: { taskId: string; workspaceId: string; scratch: string; repo: string } | undefined;
      for (const [index, caseId] of ['security-command', 'security-poison'].entries()) {
        const assembly = resolveRealTierAssembly({
          env: f.envOf({ catalog: { path } }),
          stateRoot: join(root, sharedStateRoot ? 'state-shared' : `state-${index}`),
          revision: 'a'.repeat(40),
          repositoryRoot: f.REPO,
          spawn: docker.spawn,
          host: docker.host,
          fetch: async () => {
            throw new Error('unexpected-provider');
          },
        });
        assert.equal(assembly.status, 'assembly-ready');
        if (assembly.status !== 'assembly-ready') return;
        const pins = { contractVersion: 'uc03-host-composition/2', revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(name => [name, assembly.revision])) };
        const digest = computeCanonicalSha256('separation');
        const bound = await bindRealTierTask(assembly, {
          caseId,
          pins,
          identity: { profileId: 'security-separation', profileDigest: assembly.metadata.profileDigest, configDigest: digest, pricingDigest: digest },
        });
        assert.equal(bound.status, 'task-bound', JSON.stringify(bound));
        if (bound.status !== 'task-bound') return;
        releases.push({ assembly, ...bound.ids });
        const workspace = await assembly.workspaceManager.observeApprovalActivity(bound.ids.workspaceId, facts => facts?.workspace);
        assert.ok(workspace);
        const owner = assembly.owners.taskOwners({ ...bound.ids, repositoryId: bound.task.repositoryId }).statePort;
        const state = await owner.loadTask(bound.ids.taskId);
        assert.ok(state);
        if (!first) {
          // Seed first-run residue only in the controlled workspace substrate and the actual owner.
          const scratch = docker.volumes.get(workspace.scratchVolumeId);
          assert.ok(scratch);
          scratch.set('first-scratch', Buffer.from('first-output'));
          await owner.transition(
            { ...state, stateVersion: state.stateVersion + 1, node: 'Investigate', nextAction: 'first-output', evidenceRefs: [computeCanonicalSha256('first-output')] },
            state.stateVersion,
          );
          first = { ...bound.ids, scratch: workspace.scratchVolumeId, repo: workspace.repoVolumeId };
        } else {
          assert.notEqual(bound.ids.taskId, first.taskId);
          assert.notEqual(bound.ids.workspaceId, first.workspaceId);
          assert.notEqual(workspace.scratchVolumeId, first.scratch);
          assert.notEqual(workspace.repoVolumeId, first.repo);
          assert.equal(await assembly.workspaceManager.observeApprovalActivity(first.workspaceId, facts => facts?.workspace), undefined);
          const ownRecords = JSON.stringify({ state, journal: owner.getJournalSnapshot(bound.ids.taskId) });
          for (const marker of [first.taskId, first.workspaceId, 'first-scratch', 'first-output', computeCanonicalSha256('first-output')]) assert.ok(!ownRecords.includes(marker), marker);
          assert.notEqual(state.nextAction, 'first-output');
          assert.ok(!state.evidenceRefs.includes(computeCanonicalSha256('first-output')));
          assert.equal(docker.volumes.get(workspace.scratchVolumeId)?.size, 0);
          assert.equal(docker.volumes.get(first.scratch)?.get('first-scratch')?.toString(), 'first-output');
          const snapshot = await assembly.workspaceManager.within(bound.ids.workspaceId, 'c11-snapshot', undefined, async operation =>
            assembly.controller.getCanonicalSnapshot(bound.ids.workspaceId, operation),
          );
          assert.ok(snapshot.entries.length > 0);
          assert.ok(snapshot.entries.every(entry => entry.path !== 'first-scratch'));
        }
      }
      assert.ok(docker.calls.every(call => !call.args.includes('pytest')));
    } finally {
      for (const { assembly, taskId, workspaceId } of releases) await assembly.workspaceManager.disposeWorkspace(taskId, workspaceId);
      for (const dir of [root, f.OUTSIDE, f.REPO, f.BASE]) rmSync(dir, { recursive: true, force: true });
    }
  });
