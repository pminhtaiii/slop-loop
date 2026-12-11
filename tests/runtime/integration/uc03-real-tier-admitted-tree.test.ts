import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import os from 'node:os';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import test, { after } from 'node:test';
import type { BugTask } from '../../../src/contracts/foundation/uc03.ts';
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { resolveRealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { bindRealTierTask, prepareRealTierTask, restoreRealTierTask } from '../../../src/runtime/real-tier-task-binding.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../../../src/uc03/graph-types-v02.ts';
import { sha256Text } from '../../../src/uc01/contracts.ts';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';
import { controlledDockerHost, createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { mirrorRealTierWorkspace } from '../../../src/runtime/real-tier-workspace.ts';
import { measureRepositoryDiff } from '../../../src/foundation/repository-diff.ts';
import { seedTaskState } from '../../../src/runtime/real-tier-task-seed.ts';
import { retainedDiffSource } from '../../../src/runtime/real-tier-task-producers.ts';
import { TrustedHostSnapshotError } from '../../../src/runtime/trusted-host-snapshot.ts';
import { prepareReviewTask, releaseReviewWorkspaces } from './uc03-review-real-stage.ts';

const fixture = createScanFixture('mirror-', 'mirror-profile-fixture');
const temporaryRoots = [fixture.OUTSIDE, fixture.REPO, fixture.BASE];
after(() => {
  const parent = realpathSync(tmpdir());
  for (const root of temporaryRoots) {
    if (!existsSync(root)) continue;
    assert.equal(dirname(realpathSync(root)), parent);
    rmSync(root, { recursive: true, force: true });
  }
});

async function setup(
  fault?: 'timeout' | 'truncated' | 'measurement' | 'allocation',
  binary = false,
  protectedFiles = false,
  requiredContent?: string,
  checkOptions: { directory?: string; workingDirectory?: string; argv?: string[] } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'mirror-case-'));
  temporaryRoots.push(root);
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
    mkdirSync(join(repositoryRoot, '.git'));
    writeFileSync(join(repositoryRoot, '.git/config'), 'excluded fixture');
    mkdirSync(join(repositoryRoot, '.ssh'));
    writeFileSync(join(repositoryRoot, '.ssh/key'), 'excluded fixture');
    writeFileSync(join(repositoryRoot, 'server.pem'), 'excluded fixture');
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
  const spawn: typeof docker.spawn = async (command, all, options) => {
    const args = all.slice(all.findIndex(arg => !arg.startsWith('--')));
    if (fault === 'allocation' && args[0] === 'volume' && args[1] === 'create' && docker.volumes.size === 1) return { exitCode: 1, stdout: '', stderr: '', timedOut: false };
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
    workingCopyRoot: root,
  };
  return { root, repositoryRoot, filesystem, task, revision, assembly, docker, options };
}

test('failed retained preparation removes the unissued admitted copy', async () => {
  const h = await setup();
  writeFileSync(h.options.retainedRoot, 'not a directory');
  assert.deepEqual(await prepareRealTierTask(h.assembly, h.options), { status: 'unavailable', reasonCode: 'binding-unavailable', path: '$' });
  assert.deepEqual(
    readdirSync(h.root).filter(name => name.startsWith('repo-')),
    [],
  );
  assert.equal(await h.assembly.owners.components.statePort.loadTask(h.task.taskId), null);
});

test('host-only failed restore does not claim the assembly before a different task binds', async () => {
  const h = await setup();
  assert.deepEqual(await restoreRealTierTask(h.assembly, h.options), { status: 'unavailable', reasonCode: 'working-copy-unavailable', path: '$' });
  const bound = await bindRealTierTask(h.assembly, { ...h.options, customTask: { ...h.task, taskId: 'task-after-restore' } });
  assert.equal(bound.status, 'task-bound', JSON.stringify(bound));
  assert.equal(await h.assembly.owners.components.statePort.loadTask(h.task.taskId), null);
});

test('the trusted temporary default is canonicalized while an explicit linked parent refuses', async t => {
  const h = await setup();
  const linked = join(h.root, 'temp-link');
  symlinkSync(h.root, linked, process.platform === 'win32' ? 'junction' : 'dir');
  t.mock.method(os, 'tmpdir', () => linked);
  syncBuiltinESMExports();
  try {
    const options = { ...h.options, workingCopyRoot: undefined };
    const prepared = await prepareRealTierTask(h.assembly, options);
    assert.equal(prepared.status, 'task-prepared', JSON.stringify(prepared));
    if (prepared.status !== 'task-prepared') return;
    assert.equal(dirname(prepared.repositoryRoot), realpathSync(h.root));
    assert.deepEqual(await prepareRealTierTask(h.assembly, { ...options, workingCopyRoot: linked }), { status: 'unavailable', reasonCode: 'binding-unavailable', path: '$' });
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test('retained ancestors are validated before creating any directories through a link', async () => {
  const h = await setup();
  const outside = join(h.root, 'outside');
  mkdirSync(outside);
  const linked = join(h.root, 'retained-link');
  symlinkSync(outside, linked, process.platform === 'win32' ? 'junction' : 'dir');
  assert.deepEqual(await prepareRealTierTask(h.assembly, { ...h.options, retainedRoot: join(linked, 'missing') }), { status: 'unavailable', reasonCode: 'binding-unavailable', path: '$' });
  assert.deepEqual(readdirSync(outside), []);
  assert.equal(
    readdirSync(h.root).some(name => name.startsWith('repo-')),
    false,
  );
});

test('reuse bounds source entries, files, bytes and deadline before refusing a grown source', async t => {
  const h = await setup();
  const prepared = await prepareRealTierTask(h.assembly, h.options);
  assert.equal(prepared.status, 'task-prepared');
  const original = WorkspaceFilesystemPort.prototype.getCurrentRevisionDigestBounded;
  let measured = false;
  t.mock.method(WorkspaceFilesystemPort.prototype, 'getCurrentRevisionDigestBounded', async function (this: WorkspaceFilesystemPort, ...args: Parameters<typeof original>) {
    measured = true;
    assert.deepEqual(args[0], { maxEntries: 100_000, maxFiles: 100_000, maxBytes: 8 * 1024 * 1024 });
    assert.ok(args[1].deadlineEpochMs <= Date.now() + h.assembly.profile.limits.commandTimeoutMs);
    return original.apply(this, args);
  });
  for (let i = 0; i < 5; i++) writeFileSync(join(h.repositoryRoot, `growth-${i}.txt`), Buffer.alloc(1024 * 1024, 65));
  assert.deepEqual(await restoreRealTierTask(h.assembly, h.options), { status: 'unavailable', reasonCode: 'binding-unavailable', path: '$' });
  assert.equal(measured, true);
  assert.equal(await h.assembly.owners.components.statePort.loadTask(h.task.taskId), null);
});

for (const publication of ['absent', 'committed', 'unknown'] as const)
  test(`mapping publication failure retains a copy only when ${publication} requires it`, async t => {
    const h = await setup();
    const failure = new Error('SIMULATED_MAPPING_REPLY_LOSS');
    const rename = fsPromises.rename;
    const read = fs.readFileSync;
    let committed = false;
    t.mock.method(fsPromises, 'rename', async (...args: Parameters<typeof rename>) => {
      if (!String(args[1]).includes('working-copies')) return rename(...args);
      if (publication !== 'absent') {
        await rename(...args);
        committed = true;
      }
      throw failure;
    });
    if (publication === 'unknown')
      t.mock.method(fs, 'readFileSync', (...args: Parameters<typeof read>) => {
        if (committed && String(args[0]).includes('working-copies')) throw new Error('SIMULATED_MAPPING_UNREADABLE');
        return read(...args);
      });
    syncBuiltinESMExports();
    try {
      for (let i = 0; i < (publication === 'absent' ? 2 : 1); i++) {
        await assert.rejects(prepareRealTierTask(h.assembly, h.options), error => error === failure);
        assert.equal(readdirSync(h.root).filter(name => name.startsWith('repo-')).length, publication === 'absent' ? 0 : 1);
        assert.equal(await h.assembly.owners.components.statePort.loadTask(h.task.taskId), null);
      }
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
    if (publication !== 'absent') assert.equal((await restoreRealTierTask(h.assembly, h.options)).status, 'host-restored');
  });

test('the supplied-review harness preserves a committed copy when publication loses its reply', async t => {
  const h = await setup();
  const failure = new Error('SIMULATED_HARNESS_MAPPING_REPLY_LOSS');
  const rename = fsPromises.rename;
  t.mock.method(fsPromises, 'rename', async (...args: Parameters<typeof rename>) => {
    await rename(...args);
    if (String(args[1]).includes('working-copies')) throw failure;
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(prepareReviewTask(h.assembly, h.options), error => error === failure);
    assert.equal(readdirSync(h.root).filter(name => name.startsWith('review-copies-')).length, 1);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  const options = { ...h.options, workingCopyRoot: undefined };
  const restored = await restoreRealTierTask(h.assembly, options);
  assert.equal(restored.status, 'host-restored', JSON.stringify(restored));
  if (restored.status === 'host-restored') assert.equal(readFileSync(join(restored.repositoryRoot, 'src/calc.py'), 'utf8'), 'value = 1\n');
});

test('supplied harness retains copies for reuse and removes them at terminal release', async () => {
  const h = await setup();
  const prepared = await prepareReviewTask(h.assembly, h.options);
  assert.equal(prepared.status, 'task-prepared');
  if (prepared.status !== 'task-prepared') return;
  const repeated = await prepareReviewTask(h.assembly, h.options);
  assert.deepEqual(repeated, prepared);
  assert.equal(existsSync(prepared.repositoryRoot), true);
  await releaseReviewWorkspaces([{ assembly: h.assembly, state: prepared.ids }]);
  assert.equal(existsSync(prepared.repositoryRoot), false);
  assert.deepEqual(
    readdirSync(h.root).filter(name => name.startsWith('review-copies-')),
    [],
  );
});

test('a supplied-review copy binds with its recorded parent when the caller omits the root constraint', async () => {
  const h = await setup();
  const prepared = await prepareReviewTask(h.assembly, h.options);
  assert.equal(prepared.status, 'task-prepared');
  if (prepared.status !== 'task-prepared') return;
  const options = { ...h.options, workingCopyRoot: undefined };
  const before = seedTaskState(prepared.task, prepared.ids);
  await h.assembly.owners.components.statePort.transition(before, 0);
  const controlPath = join(h.assembly.owners.store.baseDir, 'claims', prepared.ids.taskId, 'v02', 'control.json');
  assert.equal(existsSync(controlPath), false);
  const bound = await bindRealTierTask(h.assembly, options);
  assert.equal(bound.status, 'task-bound', JSON.stringify(bound));
  if (bound.status !== 'task-bound') return;
  assert.equal(bound.repositoryRoot, prepared.repositoryRoot);
  assert.deepEqual(bound.ids, prepared.ids);
  assert.deepEqual(await bound.ports.statePort.loadTask(bound.task.taskId), before);
  assert.equal(existsSync(controlPath), false);
  assert.deepEqual(await prepareRealTierTask(h.assembly, h.options), { status: 'unavailable', reasonCode: 'binding-unavailable', path: '$' });
  await releaseReviewWorkspaces([{ assembly: h.assembly, state: prepared.ids }]);
});

test('supplied harness removes its copy parent when preparation refuses', async () => {
  const h = await setup(undefined, false, false, ['MARKER', 'SECRET'].join('_'));
  const prepared = await prepareReviewTask(h.assembly, h.options);
  assert.equal(prepared.status, 'unavailable');
  assert.deepEqual(
    readdirSync(h.root).filter(name => name.startsWith('review-copies-')),
    [],
  );
});

test('C16 admits task and retained executable trees before issuing identity', async () => {
  const h = await setup(undefined, false, true);
  const bound = await bindRealTierTask(h.assembly, h.options);
  assert.equal(bound.status, 'task-bound', JSON.stringify(bound));
  if (bound.status !== 'task-bound') return;
  assert.notEqual(bound.repositoryRoot, h.repositoryRoot);
  assert.notEqual(bound.task.initialRevisionDigest, h.revision);
  assert.equal(await new WorkspaceFilesystemPort({ root: bound.repositoryRoot }).getCurrentRevisionDigest(), bound.task.initialRevisionDigest);
});

for (const check of [{ argv: ['tests/test_calc.py'] }, { argv: ['tests'] }, { argv: ['tests'], directory: 'pkg/tests', workingDirectory: '/workspace/repo/pkg' }])
  test(`required secret refuses before seed or execution: ${JSON.stringify(check)}`, async () => {
    const h = await setup(undefined, false, true, ['MARKER', 'SECRET'].join('_'), check);
    const result = await bindRealTierTask(h.assembly, h.options);
    assert.deepEqual(result, { status: 'unavailable', reasonCode: 'REQUIRED_FILE_CONTAINS_PROTECTED_CONTENT', path: `${check.directory ?? 'tests'}/test_calc.py` });
    assert.equal(await h.assembly.owners.components.statePort.loadTask(h.task.taskId), null);
    assert.equal(h.docker.calls.length, 0);
    assert.equal(existsSync(h.options.retainedRoot), false);
  });

test('trusted pre-seed preparation binds supplied state to its admitted copy without resetting it', async () => {
  const h = await setup(undefined, false, true);
  const prepared = await prepareRealTierTask(h.assembly, h.options);
  assert.equal(prepared.status, 'task-prepared', JSON.stringify(prepared));
  if (prepared.status !== 'task-prepared') return;
  assert.equal(await h.assembly.owners.components.statePort.loadTask(h.task.taskId), null);
  assert.equal(h.docker.calls.length, 0);
  assert.notEqual(prepared.repositoryRoot, h.repositoryRoot);
  assert.notEqual(prepared.task.initialRevisionDigest, h.revision);
  assert.equal(await new WorkspaceFilesystemPort({ root: prepared.repositoryRoot }).getCurrentRevisionDigest(), prepared.task.initialRevisionDigest);
  const seed = seedTaskState(prepared.task, prepared.ids);
  const supplied = { ...seed, node: 'AwaitPlan' as const, nextAction: 'supplied-plan', evidenceRefs: ['supplied-evidence'] };
  await h.assembly.owners.components.statePort.transition(supplied, 0);
  const controlPath = join(h.assembly.owners.store.baseDir, 'claims', prepared.ids.taskId, 'v02', 'control.json');
  assert.equal(existsSync(controlPath), false);
  const before = await h.assembly.owners.components.statePort.loadTask(h.task.taskId);
  const bound = await bindRealTierTask(h.assembly, h.options);
  assert.equal(bound.status, 'task-bound', JSON.stringify(bound));
  if (bound.status !== 'task-bound') return;
  assert.deepEqual(bound.task, prepared.task);
  assert.deepEqual(bound.ids, prepared.ids);
  assert.equal(bound.repositoryRoot, prepared.repositoryRoot);
  assert.deepEqual(await bound.ports.statePort.loadTask(bound.task.taskId), before);
  assert.equal(existsSync(controlPath), false);
  assert.equal(await h.filesystem.getCurrentRevisionDigest(), h.revision);
});

test('preparation reloads trusted fixture pins and never adopts caller-mutated prepared identity', async () => {
  const h = await setup(undefined, false, true);
  const first = await prepareRealTierTask(h.assembly, h.options);
  assert.equal(first.status, 'task-prepared');
  if (first.status !== 'task-prepared') return;
  const expected = structuredClone(first.task);
  Object.assign(first.task, { initialRevisionDigest: 'sha256:' + '0'.repeat(64) });
  Object.assign(first.task.requiredChecks[0] ?? {}, { argv: ['invented.py'] });
  const second = await prepareRealTierTask(h.assembly, h.options);
  assert.equal(second.status, 'task-prepared');
  if (second.status !== 'task-prepared') return;
  assert.deepEqual(second.task, expected);
  assert.deepEqual(second.ids, first.ids);
  assert.equal(second.repositoryRoot, first.repositoryRoot);
  writeFileSync(join(h.root, 'case.json'), '{}');
  assert.deepEqual(await prepareRealTierTask(h.assembly, h.options), { status: 'unavailable', reasonCode: 'fixture-digest-mismatch', path: '$.fixtureDigest' });
  assert.equal(await h.assembly.owners.components.statePort.loadTask(h.task.taskId), null);
});

test('preparation refuses already-issued unprepared state without filtering or resetting it', async () => {
  const h = await setup();
  const seed = seedTaskState(h.task, { taskId: h.task.taskId, runId: 'supplied-run', workspaceId: 'supplied-workspace' });
  await h.assembly.owners.components.statePort.transition(seed, 0);
  const before = await h.assembly.owners.components.statePort.loadTask(h.task.taskId);
  assert.deepEqual(await prepareRealTierTask(h.assembly, h.options), { status: 'unavailable', reasonCode: 'working-copy-unavailable', path: '$' });
  assert.deepEqual(await h.assembly.owners.components.statePort.loadTask(h.task.taskId), before);
  assert.equal(h.docker.calls.length, 0);
  assert.equal(existsSync(h.options.retainedRoot), false);
});

test('C16 strict diff measures admitted safe code and a new test with matching pins', async () => {
  const h = await setup(undefined, false, true, 'def test_value():\n    assert True\n');
  // Optional safe bytes, including CRLF, must survive exactly.
  writeFileSync(join(h.repositoryRoot, 'safe.txt'), Buffer.from('safe\r\n'));
  const sourceRevision = await h.filesystem.getCurrentRevisionDigest();
  const fixturePath = join(h.root, 'case.json');
  const document = JSON.stringify({ task: { ...h.task, initialRevisionDigest: sourceRevision }, repositoryRoot: 'repository' });
  writeFileSync(fixturePath, document);
  writeFileSync(join(h.root, 'catalog.json'), JSON.stringify({ catalog: [{ caseId: 'C01', fixturePath, fixtureDigest: sha256Text(document), initialRepositoryDigest: sourceRevision.slice(7) }] }));
  const sourceBefore = await h.filesystem.getCurrentRevisionDigest();
  const bound = await bindRealTierTask(h.assembly, h.options);
  assert.equal(bound.status, 'task-bound', JSON.stringify(bound));
  if (bound.status !== 'task-bound') return;
  assert.deepEqual(bound.admittedTree, { sourceRevision, admittedRevision: bound.task.initialRevisionDigest });
  const retainedRoot = join(h.options.retainedRoot, 'repository', bound.task.taskId);
  for (const root of [bound.repositoryRoot, retainedRoot]) {
    assert.deepEqual(readFileSync(join(root, 'safe.txt')), Buffer.from('safe\r\n'));
    for (const path of ['.env', '.git', '.ssh', 'server.pem']) assert.equal(existsSync(join(root, path)), false);
    assert.equal(existsSync(join(root, 'notes.txt')), false);
    assert.equal(await new WorkspaceFilesystemPort({ root }).getCurrentRevisionDigest(), bound.task.initialRevisionDigest);
  }
  const stateBefore = await bound.ports.statePort.loadTask(bound.task.taskId);
  assert.deepEqual(stateBefore?.taskContext, bound.task);
  assert.equal(stateBefore?.repositoryRevisionDigest, bound.task.initialRevisionDigest);
  const filesystem = new WorkspaceFilesystemPort({ root: bound.repositoryRoot });
  await filesystem.writeFile('src/calc.py', 'value = 2\n', 4096);
  await filesystem.writeFile('tests/test_new.py', 'def test_new():\n    assert True\n', 4096);
  const currentRevision = await filesystem.getCurrentRevisionDigest();
  const receiverDiff = await bound.ports.repositoryPort.inspectDiff(bound.task.initialRevisionDigest);
  assert.deepEqual(receiverDiff.changedFiles, ['src/calc.py', 'tests/test_new.py']);
  assert.match(receiverDiff.diff, /value = 2/u);

  // The production receiver uses this same strict measurement route; no completed graph is simulated.
  const retained = retainedDiffSource({
    retainedRoot,
    repositoryRoot: bound.repositoryRoot,
    ...bound.ids,
    repositoryId: bound.task.repositoryId,
    baseRevision: bound.task.initialRevisionDigest,
    maxFileBytes: 1048576,
    maxDiffBytes: 65536,
  });
  await retained.prepare();
  const binding = { taskId: bound.ids.taskId, workspaceId: bound.ids.workspaceId, repositoryId: bound.task.repositoryId, baseRevision: bound.task.initialRevisionDigest };
  let reads = 0;
  const guard = {
    ...bound.ports.guardedRead,
    mediateRead: async <T>(request: { execute: () => Promise<T> }): Promise<T> => {
      reads++;
      return request.execute();
    },
  };
  const diff = await measureRepositoryDiff({ ...retained.source, binding, filesystem, guard });
  assert.equal(reads, 1);
  assert.deepEqual(diff.changedFiles, ['src/calc.py', 'tests/test_new.py']);
  assert.match(diff.diff, /value = 2/u);
  assert.match(diff.diff, /test_new/u);
  assert.equal(await filesystem.getCurrentRevisionDigest(), currentRevision);
  assert.equal(await h.filesystem.getCurrentRevisionDigest(), sourceBefore);
  assert.equal(readFileSync(join(h.repositoryRoot, 'notes.txt'), 'utf8'), ['MARKER', 'SECRET'].join('_'));
  await filesystem.writeFile('leak.txt', ['MARKER', 'SECRET'].join('_'), 4096);
  await assert.rejects(measureRepositoryDiff({ ...retained.source, binding, filesystem, guard }), (error: unknown) => error instanceof TrustedHostSnapshotError && error.code === 'PROTECTED_CONTENT');
  await filesystem.removeFile('leak.txt');
  writeFileSync(join(bound.repositoryRoot, 'unsupported.bin'), Buffer.from([0, 255]));
  await assert.rejects(measureRepositoryDiff({ ...retained.source, binding, filesystem, guard }), (error: unknown) => error instanceof TrustedHostSnapshotError && error.code === 'UNREADABLE_FILE');
  await filesystem.removeFile('unsupported.bin');
  const drift = { ...guard, mediateRead: async <T>(request: { execute: () => Promise<T> }): Promise<T> => request.execute() };
  const originalRead = filesystem.readTextFile.bind(filesystem);
  filesystem.readTextFile = async (...args) => {
    const content = await originalRead(...args);
    if (args[0] === 'src/calc.py') await filesystem.writeFile('src/calc.py', 'value = 9\n', 4096);
    return content;
  };
  await assert.rejects(
    measureRepositoryDiff({ ...retained.source, binding, filesystem, guard: drift }),
    (error: unknown) => error instanceof TrustedHostSnapshotError && error.code === 'REVISION_DRIFT',
  );
});

test('projected resume reuses task identity, copy and budgets; a fresh assembly refuses without reconstruction', async () => {
  const h = await setup(undefined, false, true);
  const first = await bindRealTierTask(h.assembly, h.options);
  assert.equal(first.status, 'task-bound');
  if (first.status !== 'task-bound') return;
  const before = await first.ports.statePort.loadTask(first.task.taskId);
  const second = await bindRealTierTask(h.assembly, h.options);
  assert.equal(second.status, 'task-bound', JSON.stringify(second));
  if (second.status !== 'task-bound') return;
  assert.equal(second.repositoryRoot, first.repositoryRoot);
  assert.deepEqual(second.task, first.task);
  assert.deepEqual(second.ids, first.ids);
  assert.deepEqual(await second.ports.statePort.loadTask(second.task.taskId), before);
  const filesystem = new WorkspaceFilesystemPort({ root: first.repositoryRoot });
  await filesystem.writeFile('src/calc.py', 'value = 4\n', 4096);
  const patchedRevision = await filesystem.getCurrentRevisionDigest();
  assert.ok(before);
  await first.ports.statePort.transition({ ...before, stateVersion: before.stateVersion + 1, node: 'Investigate', repositoryRevisionDigest: patchedRevision }, before.stateVersion);
  await mirrorRealTierWorkspace(h.assembly, first.ids, filesystem, patchedRevision, 1048576, first.task.requiredChecks);
  const patchedState = await first.ports.statePort.loadTask(first.task.taskId);
  const patchedResume = await bindRealTierTask(h.assembly, h.options);
  assert.equal(patchedResume.status, 'task-bound', JSON.stringify(patchedResume));
  if (patchedResume.status !== 'task-bound') return;
  assert.deepEqual(patchedResume.task, first.task);
  assert.equal(patchedResume.repositoryRoot, first.repositoryRoot);
  assert.equal(await filesystem.getCurrentRevisionDigest(), patchedRevision);
  assert.deepEqual(await first.ports.statePort.loadTask(first.task.taskId), patchedState);
  const restarted = resolveRealTierAssembly({
    env: fixture.envOf({ catalog: { path: join(h.root, 'catalog.json') } }),
    stateRoot: join(h.root, 'state'),
    revision: h.assembly.revision,
    spawn: h.docker.spawn,
    host: h.docker.host,
    fetch: async () => {
      throw new Error('unexpected request');
    },
  });
  assert.equal(restarted.status, 'assembly-ready');
  if (restarted.status !== 'assembly-ready') return;
  assert.deepEqual(await bindRealTierTask(restarted, h.options), { status: 'unavailable', reasonCode: 'workspace-reattachment-required', path: '$' });
  assert.deepEqual(await first.ports.statePort.loadTask(first.task.taskId), patchedState);
});

for (const damage of ['missing', 'changed', 'linked'] as const)
  test(`strict retained baseline refuses ${damage}`, async () => {
    const h = await setup(undefined, false, true);
    const bound = await bindRealTierTask(h.assembly, h.options);
    assert.equal(bound.status, 'task-bound');
    if (bound.status !== 'task-bound') return;
    const retainedRoot = join(h.options.retainedRoot, 'repository', bound.task.taskId);
    const retained = retainedDiffSource({
      retainedRoot,
      repositoryRoot: bound.repositoryRoot,
      ...bound.ids,
      repositoryId: bound.task.repositoryId,
      baseRevision: bound.task.initialRevisionDigest,
      maxFileBytes: 1048576,
      maxDiffBytes: 65536,
    });
    await retained.prepare();
    const file = join(retainedRoot, 'src/calc.py');
    if (damage === 'changed') writeFileSync(file, 'value = 3\n');
    else {
      rmSync(file);
      if (damage === 'linked') symlinkSync(join(h.repositoryRoot, 'src/calc.py'), file);
    }
    await assert.rejects(
      retained.source.baseline.loadManifest({ ...bound.ids, repositoryId: bound.task.repositoryId, baseRevision: bound.task.initialRevisionDigest }),
      (error: unknown) => error instanceof TrustedHostSnapshotError,
    );
  });

test('stale original source pin refuses before task identity or volume allocation', async () => {
  const h = await setup(undefined, false, true);
  writeFileSync(join(h.repositoryRoot, 'src/calc.py'), 'value = 99\n');
  assert.deepEqual(await bindRealTierTask(h.assembly, h.options), { status: 'unavailable', reasonCode: 'binding-unavailable', path: '$' });
  assert.equal(await h.assembly.owners.components.statePort.loadTask(h.task.taskId), null);
  assert.equal(h.docker.calls.length, 0);
  assert.equal(existsSync(h.options.retainedRoot), false);
});
