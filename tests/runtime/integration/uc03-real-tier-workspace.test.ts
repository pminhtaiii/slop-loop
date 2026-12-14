import { PatchOutcomePendingError } from '../../../src/foundation/repository-outcome.ts';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import type { BugTask } from '../../../src/contracts/foundation/uc03.ts';
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { resolveRealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { prepareRealTierTask, bindRealTierTask } from '../../../src/runtime/real-tier-task-binding.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../../../src/uc03/graph-types-v02.ts';
import { sha256Text } from '../../../src/uc01/contracts.ts';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';
import { controlledDockerHost, createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import type { TrustedDockerHost } from '../../../src/foundation/docker-spawn.ts';
import { bindRealTierWorkspace, mirrorRealTierWorkspace, measureRealTierAdmittedTree, RequiredFileProtectedContentError } from '../../../src/runtime/real-tier-workspace.ts';
import { seedTaskState } from '../../../src/runtime/real-tier-task-seed.ts';
import { StatePortStore } from '../../../src/persistence/adapters/state-port-test-support.ts';
import { ControlledRepositoryTools } from '../../../src/foundation/repository-tools.ts';
import { createRefusingPatchRecoveryHandoff } from '../../../src/foundation/durable-recovery-handoffs.ts';
import { MemoryStatePortV02 } from '../support/uc03/memory-state.ts';
import { createTestAdmissionTaskStateV02, createTestRepositoryAdmissionContextV02 } from '../support/uc03/state-fixtures.ts';

const fixture = createScanFixture('mirror-', 'mirror-profile-fixture');

async function setup(
  fault?: 'timeout' | 'truncated' | 'measurement' | 'allocation',
  binary = false,
  protectedFiles = false,
  requiredContent?: string,
  checkOptions: { directory?: string; workingDirectory?: string; argv?: string[] } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'mirror-case-'));
  const repositoryRoot = join(root, 'repository');
  mkdirSync(join(repositoryRoot, 'src'), { recursive: true });
  writeFileSync(join(repositoryRoot, 'src/calc.py'), 'value = 1\n');
  if (requiredContent !== undefined) {
    const directory = checkOptions.directory ?? 'tests';
    mkdirSync(join(repositoryRoot, directory), { recursive: true });
    writeFileSync(join(repositoryRoot, directory, 'test_calc.py'), requiredContent);
  }
  if (binary) writeFileSync(join(repositoryRoot, 'asset.bin'), Buffer.from([0, 255, 128, 10]));
  if (protectedFiles) {
    writeFileSync(join(repositoryRoot, '.env'), 'excluded fixture');
    writeFileSync(join(repositoryRoot, 'notes.txt'), ['MARKER', 'SECRET'].join('_'));
  }
  const filesystem = new WorkspaceFilesystemPort({ root: repositoryRoot });
  const revision = await filesystem.getCurrentRevisionDigest();
  const task: BugTask = {
    taskId: 'task-mirror',
    repositoryId: 'repo-mirror',
    initialRevisionDigest: revision,
    goal: 'Correct the value',
    observedBehavior: 'one',
    expectedBehavior: 'two',
    reproduction: 'pytest',
    acceptanceCriteria: ['value is two'],
    constraints: [],
    requiredChecks: [
      {
        checkId: 'check-value',
        executable: 'pytest',
        argv: checkOptions.argv ?? ['tests/test_calc.py'],
        purpose: 'reproduction',
        workingDirectory: checkOptions.workingDirectory ?? '/workspace/repo',
        timeoutMs: 1000,
        maxOutputBytes: 4096,
      },
    ],
    limits: { timeoutMs: 1000, maxOutputBytes: 4096, maxCpuCores: 1, maxMemoryBytes: 1048576, maxPids: 16 },
    budgetLimits: { maxReplanCount: 3, maxTokens: 1000, maxCostUsd: 1, maxRepairAttempts: 2, maxReviewIterations: 2 },
    configId: 'config-mirror',
    configVersion: '1.0.0',
  };
  const document = JSON.stringify({ task, repositoryRoot: 'repository' });
  const fixturePath = join(root, 'case.json');
  writeFileSync(fixturePath, document);
  const catalogPath = join(root, 'catalog.json');
  writeFileSync(catalogPath, JSON.stringify({ catalog: [{ caseId: 'C01', fixturePath, fixtureDigest: sha256Text(document), initialRepositoryDigest: revision.slice(7) }] }));
  const docker = createVolumeSpawn();
  const spawn: typeof docker.spawn = async (command, args, options) => {
    if (fault === 'allocation' && args.includes('volume') && args.includes('create') && docker.volumes.size === 1) return { exitCode: 1, stdout: '', stderr: '', timedOut: false };
    const result = await docker.spawn(command, args, options);
    if (options.stdin === undefined) return result;
    if (fault === 'timeout') return { ...result, exitCode: null, timedOut: true };
    if (fault === 'truncated') return { ...result, truncated: true };
    if (fault === 'measurement') return { ...result, stdout: JSON.stringify({ entries: [] }) };
    return result;
  };
  const assembly = resolveRealTierAssembly({
    env: fixture.envOf({ catalog: { path: catalogPath } }),
    stateRoot: join(root, 'state'),
    revision: 'a'.repeat(40),
    spawn,
    host: controlledDockerHost(spawn),
    fetch: async () => {
      throw new Error('unexpected request');
    },
  });
  assert.equal(assembly.status, 'assembly-ready');
  if (assembly.status !== 'assembly-ready') throw new Error('assembly unavailable');
  const options = {
    caseId: 'C01',
    pins: { contractVersion: 'uc03-host-composition/2', revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(component => [component, assembly.revision])) },
    identity: { profileId: 'mirror-profile', profileDigest: assembly.metadata.profileDigest, configDigest: revision, pricingDigest: revision },
    retainedRoot: join(root, 'retained'),
  };
  return { root, repositoryRoot, filesystem, task, revision, assembly, docker, options };
}

test('C01 binding fills the canonical repository, admits a measured view and resumes without a second fill', async () => {
  const h = await setup();
  const bound = await bindRealTierTask(h.assembly, h.options);
  assert.equal(bound.status, 'task-bound', JSON.stringify(bound));
  if (bound.status !== 'task-bound') return;
  const { workspace, canonicalRevision } = await h.assembly.workspaceManager.within(bound.ids.workspaceId, 'repository-read', undefined, async () => ({
    workspace: h.assembly.workspaceManager.getWorkspace(bound.ids.workspaceId),
    canonicalRevision: h.assembly.workspaceManager.getCanonicalRevision(bound.ids.workspaceId),
  }));
  assert.ok(workspace);
  assert.deepEqual([...(h.docker.volumes.get(workspace.repoVolumeId) ?? [])], [['src/calc.py', Buffer.from('value = 1\n')]]);
  assert.equal(canonicalRevision, h.revision);
  const issued = await h.assembly.workspaceManager.admitMeasuredCommandView({
    workspaceId: bound.ids.workspaceId,
    expectedRevisionDigest: h.revision,
    ownerView: {
      canonicalRevision: h.revision,
      exclusionsPolicyVersion: '0.1.0',
      scratchIdentity: workspace.scratchVolumeId,
      admittedFiles: [{ path: 'src/calc.py', digest: `sha256:${sha256Text('value = 1\n')}` }],
      mountedReadOnly: true,
      isolationProfileRef: h.assembly.profile.image.label,
    },
    trustedIsolationProfileRef: h.assembly.profile.image.label,
  });
  assert.ok(issued.measured);
  const fills = h.docker.calls.filter(call => call.options.stdin !== undefined).length;
  const allocations = h.docker.calls.filter(call => call.args.includes('volume') && call.args.includes('create')).length;
  assert.equal((await bindRealTierTask(h.assembly, h.options)).status, 'task-bound');
  assert.equal(h.docker.calls.filter(call => call.options.stdin !== undefined).length, fills);
  assert.equal(h.docker.calls.filter(call => call.args.includes('volume') && call.args.includes('create')).length, allocations);
  const helperCreate = h.docker.calls.find(call => call.args.includes('container') && call.args.includes('create') && call.args.some(a => a.includes('json.load')));
  const helperStart = h.docker.calls.find(call => call.options.stdin !== undefined);
  assert.ok(helperCreate);
  assert.ok(helperStart);
  for (const flag of [
    '--network=none',
    '--read-only',
    `--user=${h.assembly.profile.image.user}`,
    `--memory=${h.assembly.profile.limits.memoryBytes}`,
    `--cpus=${h.assembly.profile.limits.cpus}`,
    `--pids-limit=${h.assembly.profile.limits.processes}`,
    h.assembly.profile.image.imageId,
  ])
    assert.ok(helperCreate.args.includes(flag));
  assert.equal(helperStart.options.timeoutMs, h.assembly.profile.limits.commandTimeoutMs);
  assert.equal(helperStart.options.maxOutputBytes, h.assembly.profile.limits.outputBytes);
});

test('a slow docker mirror does not exhaust the post-mirror host revision deadline', async () => {
  const h = await setup();
  const original = h.assembly.controller.mirrorRepository.bind(h.assembly.controller);
  const realNow = Date.now;
  h.assembly.controller.mirrorRepository = async (...args) => {
    const measured = await original(...args);
    // The real mirror verifies the issued host before each Docker call and can use the whole command window.
    const window = h.assembly.profile.limits.commandTimeoutMs + 1;
    Date.now = () => realNow() + window;
    return measured;
  };
  try {
    const bound = await bindRealTierTask(h.assembly, h.options);
    assert.equal(bound.status, 'task-bound', JSON.stringify(bound));
  } finally {
    Date.now = realNow;
    h.assembly.controller.mirrorRepository = original;
  }
});

test('source drift refuses before seed or volume allocation', async () => {
  const h = await setup();
  writeFileSync(join(h.repositoryRoot, 'src/calc.py'), 'value = 7\n');
  const result = await bindRealTierTask(h.assembly, h.options);
  assert.deepEqual(result, { status: 'unavailable', reasonCode: 'binding-unavailable', path: '$' });
  assert.equal(h.docker.volumes.size, 0);
  assert.equal(h.docker.calls.length, 0);
});

test('a protected required check refuses before seed or workspace allocation', async () => {
  const marker = ['MARKER', 'SECRET', 'required-check-canary'].join('_');
  const h = await setup(undefined, false, true, `# ${marker}\ndef test_value():\n    assert True\n`);
  const result = await bindRealTierTask(h.assembly, h.options);
  assert.equal(result.status, 'unavailable');
  assert.deepEqual(result, { status: 'unavailable', reasonCode: 'REQUIRED_FILE_CONTAINS_PROTECTED_CONTENT', path: 'tests/test_calc.py' });
  assert.equal(JSON.stringify(result).includes(marker), false);
  assert.equal(h.docker.calls.filter(call => call.args[0] === 'run' || (call.args[0] === 'container' && call.args[1] === 'start')).length, 0);
  assert.equal(h.docker.volumes.size, 0);
  const state = await h.assembly.owners.components.statePort.loadTask(h.task.taskId);
  assert.equal(state, null);
});

test('a protected required check resolves against its subdirectory working directory', async () => {
  const h = await setup(undefined, false, false, ['MARKER', 'SECRET'].join('_'), { directory: 'pkg/tests', workingDirectory: '/workspace/repo/pkg' });
  assert.deepEqual(await bindRealTierTask(h.assembly, h.options), { status: 'unavailable', reasonCode: 'REQUIRED_FILE_CONTAINS_PROTECTED_CONTENT', path: 'pkg/tests/test_calc.py' });
  assert.equal(h.docker.calls.filter(call => call.args[0] === 'run' || (call.args[0] === 'container' && call.args[1] === 'start')).length, 0);
  assert.equal(h.docker.volumes.size, 0);
});

test('required-content admission precedes cleanup and preserves the exact refusal', async () => {
  const h = await setup(undefined, false, false, ['MARKER', 'SECRET'].join('_'));
  const release = h.assembly.workspaceManager.releaseWorkspace.bind(h.assembly.workspaceManager);
  let releases = 0;
  h.assembly.workspaceManager.releaseWorkspace = async (...args) => {
    releases++;
    await release(...args);
    throw new Error('controlled cleanup failure');
  };
  assert.deepEqual(await bindRealTierTask(h.assembly, h.options), { status: 'unavailable', reasonCode: 'REQUIRED_FILE_CONTAINS_PROTECTED_CONTENT', path: 'tests/test_calc.py' });
  assert.equal(releases, 0);
  assert.equal(h.docker.volumes.size, 0);
  assert.equal(h.docker.calls.filter(call => call.args[0] === 'run' || (call.args[0] === 'container' && call.args[1] === 'start')).length, 0);
});

test('an ignored protected file is excluded without refusing the selected clean check', async () => {
  const h = await setup(undefined, false, false, 'def test_value():\n    assert True\n', { argv: ['tests/test_calc.py', '--ignore', 'tests/test_unused.py'] });
  writeFileSync(join(h.repositoryRoot, 'tests/test_unused.py'), ['MARKER', 'SECRET'].join('_'));
  const revision = await h.filesystem.getCurrentRevisionDigest();
  const admitted = await measureRealTierAdmittedTree(h.filesystem, revision, 1_048_576, h.task.requiredChecks, { signal: new AbortController().signal, deadlineEpochMs: Date.now() + 10000 });
  assert.equal('tests/test_unused.py' in admitted.files, false);
});

for (const workingDirectory of ['/workspace/repo-other', '/workspace/repo/../../outside', 'pkg'])
  test(`required selectors outside the repository are ignored: ${workingDirectory}`, async () => {
    const h = await setup(undefined, false, false, ['MARKER', 'SECRET'].join('_'));
    const checks = h.task.requiredChecks.map(check => ({ ...check, workingDirectory }));
    const admitted = await measureRealTierAdmittedTree(h.filesystem, h.revision, 1_048_576, checks, { signal: new AbortController().signal, deadlineEpochMs: Date.now() + 10000 });
    assert.equal('tests/test_calc.py' in admitted.files, false);
  });

test('a clean required check is admitted while a non-required protected file stays excluded', async () => {
  const content = 'def test_value():\n    assert True\n';
  const h = await setup(undefined, false, true, content);
  const bound = await bindRealTierTask(h.assembly, h.options);
  assert.equal(bound.status, 'task-bound');
  if (bound.status !== 'task-bound') return;
  const { view } = await h.assembly.workspaceManager.admitMeasuredCommandView({
    workspaceId: bound.ids.workspaceId,
    expectedRevisionDigest: bound.task.initialRevisionDigest,
    requiredFiles: ['tests/test_calc.py'],
  });
  assert.deepEqual(
    view.admittedFiles.map(file => file.path),
    ['src/calc.py', 'tests/test_calc.py'],
  );
  const workspace = await h.assembly.workspaceManager.within(bound.ids.workspaceId, 'repository-read', undefined, async () => h.assembly.workspaceManager.getWorkspace(bound.ids.workspaceId));
  assert.ok(workspace);
  assert.deepEqual(h.docker.volumes.get(workspace.repoVolumeId)?.get('tests/test_calc.py'), Buffer.from(content));
});

test('a later mirror refuses protected required node selectors without leaking content or replacing the volume', async () => {
  const h = await setup(undefined, false, false, 'def test_value():\n    assert True\n');
  const bound = await bindRealTierTask(h.assembly, h.options);
  assert.equal(bound.status, 'task-bound');
  if (bound.status !== 'task-bound') return;
  const marker = ['MARKER', 'SECRET', 'later-check-canary'].join('_');
  writeFileSync(join(bound.repositoryRoot, 'tests/test_calc.py'), `# ${marker}\n`);
  const revision = await new WorkspaceFilesystemPort({ root: bound.repositoryRoot }).getCurrentRevisionDigest();
  const calls = h.docker.calls.length;
  const checks = h.task.requiredChecks.map(check => ({ ...check, argv: ['tests/test_calc.py::test_value'] }));
  await assert.rejects(mirrorRealTierWorkspace(h.assembly, bound.ids, new WorkspaceFilesystemPort({ root: bound.repositoryRoot }), revision, 1_048_576, checks), (error: unknown) => {
    assert.ok(error instanceof RequiredFileProtectedContentError);
    assert.equal(error.reasonCode, 'REQUIRED_FILE_CONTAINS_PROTECTED_CONTENT');
    assert.equal(error.path, 'tests/test_calc.py');
    assert.equal(error.message.includes(marker), false);
    return true;
  });
  const observed = h.docker.calls.slice(calls);
  assert.ok(
    observed.every(call => (call.args.includes('info') && call.args.at(-1) === '{{.ID}}') || (call.args.includes('container') && call.args.includes('inspect'))),
    'a protected mirror may only verify its existing host and anchor identity',
  );
  assert.equal(
    await h.assembly.workspaceManager.within(bound.ids.workspaceId, 'repository-read', undefined, async () => h.assembly.workspaceManager.getCanonicalRevision(bound.ids.workspaceId)),
    h.revision,
  );
});

test('protected paths and protected content never enter a helper payload', async () => {
  const h = await setup(undefined, false, true);
  assert.equal((await bindRealTierTask(h.assembly, h.options)).status, 'task-bound');
  const payloads = h.docker.calls.flatMap(call => (call.options.stdin === undefined ? [] : [JSON.parse(call.options.stdin) as { files: { path: string }[] }]));
  assert.deepEqual(
    payloads.flatMap(payload => payload.files.map(file => file.path)),
    ['src/calc.py'],
  );
});

test('a bind during a failed initial fill shares the failure and retains the held allocation without replay', async () => {
  const h = await setup();
  const prepared = await prepareRealTierTask(h.assembly, h.options);
  assert.equal(prepared.status, 'task-prepared');
  if (prepared.status !== 'task-prepared') return;
  const ids = prepared.ids;
  await h.assembly.owners
    .taskOwners({
      ...ids,
      repositoryId: prepared.task.repositoryId,
      authorityRef: {
        policyId: prepared.task.configId,
        policyVersion: prepared.task.configVersion,
        configId: prepared.task.configId,
        configVersion: prepared.task.configVersion,
        issuerKeyRef: 'controlled-host',
        decisionAuthorityGeneration: 1,
      },
    })
    .statePort.transition(seedTaskState(prepared.task, ids), 0);
  const filesystem = new WorkspaceFilesystemPort({ root: prepared.repositoryRoot });
  const entered = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const original = h.assembly.controller.mirrorRepository.bind(h.assembly.controller);
  h.assembly.controller.mirrorRepository = async () => {
    entered.resolve(undefined);
    await release.promise;
    throw new Error('controlled failure');
  };
  const bind = () => bindRealTierWorkspace(h.assembly, ids, filesystem, h.revision, 1_048_576);
  const first = bind();
  await entered.promise;
  const second = bind();
  const results = Promise.all([assert.rejects(first, /controlled failure/), assert.rejects(second, /WORKSPACE_LIFECYCLE_HELD: unresolved-effects/u)]);
  release.resolve(undefined);
  await results;
  const bytes = [...h.docker.volumes].map(([id, files]) => [id, [...files].map(([path, b]) => [path, b.toString('hex')])]);
  const effects = h.docker.calls.length;
  assert.ok(bytes.length >= 2);
  h.assembly.controller.mirrorRepository = original;
  await assert.rejects(bind(), /WORKSPACE_(?:LIFECYCLE_HELD|EFFECT_UNRESOLVED)/u);
  assert.deepEqual(
    [...h.docker.volumes].map(([id, files]) => [id, [...files].map(([path, b]) => [path, b.toString('hex')])]),
    bytes,
  );
  assert.equal(h.docker.calls.length, effects, 'held allocation cannot be refilled');
});

test('rebound repository reads use the persisted revision after a patch', async () => {
  const h = await setup();
  const first = await bindRealTierTask(h.assembly, h.options);
  assert.equal(first.status, 'task-bound');
  if (first.status !== 'task-bound') return;
  writeFileSync(join(first.repositoryRoot, 'src/calc.py'), 'value = 3\n');
  const revision = await new WorkspaceFilesystemPort({ root: first.repositoryRoot }).getCurrentRevisionDigest();
  const statePort = h.assembly.owners.components.statePort;
  const state = await statePort.loadTask(first.ids.taskId);
  assert.ok(state);
  await statePort.transition({ ...state, stateVersion: state.stateVersion + 1, node: 'Investigate', repositoryRevisionDigest: revision }, state.stateVersion);
  await mirrorRealTierWorkspace(h.assembly, first.ids, new WorkspaceFilesystemPort({ root: first.repositoryRoot }), revision, 1_048_576);
  const rebound = await bindRealTierTask(h.assembly, h.options);
  assert.equal(rebound.status, 'task-bound');
  if (rebound.status !== 'task-bound') return;
  assert.match((await rebound.ports.repositoryPort.readFile('src/calc.py')).boundedExcerpt, /value = 3/);
});

for (const failMirror of [false, true])
  test(`a settled patch mirrors before lease release (retry: ${failMirror})`, async () => {
    const h = await setup();
    const bound = await bindRealTierTask(h.assembly, h.options);
    assert.equal(bound.status, 'task-bound');
    if (bound.status !== 'task-bound') return;
    const allocated = await h.assembly.workspaceManager.within(bound.ids.workspaceId, 'repository-read', undefined, async () => h.assembly.workspaceManager.getWorkspace(bound.ids.workspaceId));
    assert.ok(allocated);
    const volume = h.docker.volumes.get(allocated.repoVolumeId);
    assert.ok(volume);
    volume.set('stale.py', Buffer.from('old volume file'));
    const patch = {
      actionId: 'patch-mirror',
      kind: 'apply_patch' as const,
      patchContent: '--- a/src/calc.py\n+++ b/src/calc.py\n@@ -1 +1 @@\n-value = 1\n+value = 2\n',
      targetPaths: ['src/calc.py'],
      baseRevisionDigest: h.revision,
    };
    const context = createTestRepositoryAdmissionContextV02({ ...bound.ids, repositoryId: h.task.repositoryId, canonicalRevision: h.revision, action: patch, targetPaths: patch.targetPaths });
    const journal = new MemoryStatePortV02({
      initialTaskState: createTestAdmissionTaskStateV02(context),
      initialAuthorityRef: context.policyAuthorityRef,
      initialControlVersion: context.expectedControlVersion,
      initialEpoch: context.expectedEpoch,
    });
    let mirrored = false;
    let failOnce = failMirror;
    const tools = new ControlledRepositoryTools({
      guardCapability: { provenance: 'mock', capabilityId: 'mirror-read', taskId: bound.ids.taskId, workspaceId: bound.ids.workspaceId, mediateRead: async operation => operation.execute() },
      fsPort: new WorkspaceFilesystemPort({ root: bound.repositoryRoot }),
      limits: { maxExcerptBytes: 4096, maxResultCount: 16 },
      statePort: journal,
      workspaceManager: h.assembly.workspaceManager,
      adapterIdentity: 'mirror-test',
      processIncarnation: 'mirror-incarnation',
      fencingGeneration: 1,
      patchRecoveryHandoff: createRefusingPatchRecoveryHandoff(),
      unattemptedClaimClosureHandoff: {
        closeUnattemptedClaim: async () => {
          throw new Error('unexpected closure');
        },
      },
      attemptStartRecoveryHandoff: {
        queryAttemptStart: async () => {
          throw new Error('unexpected recovery');
        },
      },
      patchReceiver: async () => {
        writeFileSync(join(bound.repositoryRoot, 'src/calc.py'), 'value = 2\n');
        const revision = await new WorkspaceFilesystemPort({ root: bound.repositoryRoot }).getCurrentRevisionDigest();
        h.assembly.workspaceManager.setCanonicalRevision(bound.ids.workspaceId, revision);
        return { applied: true, newRevisionDigest: revision };
      },
      onSettledPatch: async revision => {
        assert.equal(journal.getJournalSnapshot().activeClaimId, null);
        assert.equal(h.assembly.workspaceManager.hasActiveWriterLease(bound.ids.workspaceId), true);
        assert.equal(h.assembly.workspaceManager.getCanonicalRevision(bound.ids.workspaceId), revision);
        if (failOnce) {
          failOnce = false;
          throw new Error('controlled mirror failure');
        }
        await mirrorRealTierWorkspace(h.assembly, bound.ids, new WorkspaceFilesystemPort({ root: bound.repositoryRoot }), revision, 1_048_576);
        mirrored = true;
      },
    });
    await h.assembly.workspaceManager.within(bound.ids.workspaceId, 'test-patch-mirror', undefined, async () => {
      if (failMirror) {
        const error = await tools.applyPatch(patch, context).catch((error: unknown) => error);
        assert.ok(error instanceof PatchOutcomePendingError);
        // The receiver has advanced the host revision; the writer lease fences the stale volume.
        const hostRevision = await new WorkspaceFilesystemPort({ root: bound.repositoryRoot }).getCurrentRevisionDigest();
        assert.notEqual(hostRevision, h.revision);
        const held = await h.assembly.workspaceManager.observeApprovalActivity(bound.ids.workspaceId, facts => facts);
        assert.equal(held?.workspace.expectedRepoState, hostRevision);
        assert.equal(held?.writer, true);
        assert.deepEqual((await tools.recoverPatchOutcome(error.attemptId)).outcome, 'settled');
        assert.equal(journal.getJournalSnapshot().outcomes.length, 1);
      } else {
        const result = await tools.applyPatch(patch, context);
        assert.equal(result.executionReceipt.settlement.outcome, 'settled');
      }
      assert.equal(mirrored, true);
      const { workspace, canonicalRevision, writer } = await h.assembly.workspaceManager.within(bound.ids.workspaceId, 'repository-read', undefined, async () => ({
        workspace: h.assembly.workspaceManager.getWorkspace(bound.ids.workspaceId),
        canonicalRevision: h.assembly.workspaceManager.getCanonicalRevision(bound.ids.workspaceId),
        writer: h.assembly.workspaceManager.hasActiveWriterLease(bound.ids.workspaceId),
      }));
      assert.ok(workspace);
      assert.deepEqual([...(h.docker.volumes.get(workspace.repoVolumeId) ?? [])], [['src/calc.py', Buffer.from('value = 2\n')]]);
      assert.equal(canonicalRevision, await new WorkspaceFilesystemPort({ root: bound.repositoryRoot }).getCurrentRevisionDigest());
      assert.equal(workspace.expectedRepoState, await new WorkspaceFilesystemPort({ root: bound.repositoryRoot }).getCurrentRevisionDigest());
      assert.equal(writer, false);
    });
  });

for (const fault of ['timeout', 'truncated', 'measurement', 'allocation'] as const) {
  test(`failed setup retains held original evidence (${fault})`, async () => {
    const h = await setup(fault);
    assert.equal((await bindRealTierTask(h.assembly, h.options)).status, 'unavailable');
    const volumes = [...h.docker.volumes].map(([id, files]) => [id, [...files].map(([path, bytes]) => [path, bytes.toString('hex')])]);
    const effects = h.docker.calls.filter(call => ['create', 'start', 'rm'].some(action => call.args.includes(action))).length;
    assert.ok(volumes.length > 0, 'allocated prefix is held for recovery');
    assert.equal((await bindRealTierTask(h.assembly, h.options)).status, 'unavailable');
    assert.deepEqual(
      [...h.docker.volumes].map(([id, files]) => [id, [...files].map(([path, bytes]) => [path, bytes.toString('hex')])]),
      volumes,
    );
    assert.equal(h.docker.calls.filter(call => ['create', 'start', 'rm'].some(action => call.args.includes(action))).length, effects, 'failed fill must not replay effects');
    if (fault === 'timeout')
      assert.ok(h.docker.calls.some(call => call.args.includes('container') && call.args.includes('rm') && call.args.includes('--force') && /^[a-f0-9]{64}$/u.test(call.args.at(-1) ?? '')));
  });
}

test('binding preserves raw binary file bytes', async () => {
  const h = await setup(undefined, true);
  const bound = await bindRealTierTask(h.assembly, h.options);
  assert.equal(bound.status, 'task-bound');
  if (bound.status !== 'task-bound') return;
  const workspace = await h.assembly.workspaceManager.within(bound.ids.workspaceId, 'repository-read', undefined, async () => h.assembly.workspaceManager.getWorkspace(bound.ids.workspaceId));
  assert.ok(workspace);
  assert.deepEqual(h.docker.volumes.get(workspace.repoVolumeId)?.get('asset.bin'), Buffer.from([0, 255, 128, 10]));
});

test('a fresh executor in the same PID cannot allocate or clean up an already owned workspace', async () => {
  const h = await setup();
  const bound = await bindRealTierTask(h.assembly, h.options);
  assert.equal(bound.status, 'task-bound');
  if (bound.status !== 'task-bound') return;
  const other = resolveRealTierAssembly({
    env: fixture.envOf({ catalog: { path: join(h.root, 'catalog.json') } }),
    stateRoot: join(h.root, 'state'),
    revision: h.assembly.revision,
    spawn: h.docker.spawn,
    host: h.docker.host,
    fetch: async () => {
      throw new Error('provider forbidden');
    },
  });
  assert.equal(other.status, 'assembly-ready');
  if (other.status !== 'assembly-ready') return;
  const before = h.docker.calls.length;
  const state = await h.assembly.owners.components.statePort.loadTask(bound.ids.taskId);
  await assert.rejects(bindRealTierWorkspace(other, bound.ids, new WorkspaceFilesystemPort({ root: bound.repositoryRoot }), h.revision, 1048576), /WORKSPACE_OWNER_REQUIRED/u);
  assert.equal(h.docker.calls.length, before);
  assert.deepEqual(await h.assembly.owners.components.statePort.loadTask(bound.ids.taskId), state);
  const storage = new StatePortStore(h.assembly.owners.store, bound.ids.taskId);
  const authorityPath = storage.statePath(bound.ids.taskId, 'workspace-authority.json');
  const authority = readFileSync(authorityPath);
  assert.equal((await bindRealTierTask(other, h.options)).status, 'unavailable');
  assert.equal(h.docker.calls.length, before, 'a live foreign recipient refuses before host observation');
  assert.deepEqual(readFileSync(authorityPath), authority, 'a foreign recipient cannot freeze the issuing owner');
  assert.deepEqual(await h.assembly.owners.components.statePort.loadTask(bound.ids.taskId), state);
});

test('untrusted custom spawn or shape-only host refuses initial workspace binding with zero Slice A or Docker writes', async () => {
  const h = await setup();
  const prepared = await prepareRealTierTask(h.assembly, h.options);
  assert.equal(prepared.status, 'task-prepared');
  if (prepared.status !== 'task-prepared') return;
  await h.assembly.owners.taskOwners({ ...prepared.ids, repositoryId: prepared.task.repositoryId }).statePort.transition(seedTaskState(prepared.task, prepared.ids), 0);

  const withoutHost = resolveRealTierAssembly({
    env: fixture.envOf({ catalog: { path: join(h.root, 'catalog.json') } }),
    stateRoot: join(h.root, 'state'),
    revision: h.assembly.revision,
    spawn: (command, args, options) => h.docker.spawn(command, args, options),
    fetch: async () => {
      throw new Error('provider forbidden');
    },
  });
  assert.equal(withoutHost.status, 'assembly-ready');
  if (withoutHost.status !== 'assembly-ready') return;
  const callsBefore = h.docker.calls.length;
  const stateBefore = await h.assembly.owners.components.statePort.loadTask(prepared.ids.taskId);
  await assert.rejects(bindRealTierWorkspace(withoutHost, prepared.ids, new WorkspaceFilesystemPort({ root: prepared.repositoryRoot }), h.revision, 1_048_576), /WORKSPACE_HOST_UNAVAILABLE/u);
  assert.equal(h.docker.calls.length, callsBefore);
  assert.equal(h.docker.volumes.size, 0);
  assert.deepEqual(await h.assembly.owners.components.statePort.loadTask(prepared.ids.taskId), stateBefore);

  for (const invalidHost of [{ tier: 'controlled' }, structuredClone(h.docker.host)] as unknown as TrustedDockerHost[]) {
    const refused = resolveRealTierAssembly({
      env: fixture.envOf({ catalog: { path: join(h.root, 'catalog.json') } }),
      stateRoot: join(h.root, 'state'),
      revision: h.assembly.revision,
      spawn: h.docker.spawn,
      host: invalidHost,
      fetch: async () => {
        throw new Error('provider forbidden');
      },
    });
    assert.deepEqual(refused, { status: 'unavailable', reasonCode: 'docker-host-invalid', path: '$.host' });
  }
});
