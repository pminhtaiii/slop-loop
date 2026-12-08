import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, realpathSync, readFileSync, readdirSync, existsSync, renameSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { DurableStatePortV02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import { applyAdmittedPatch } from '../../../src/runtime/real-tier-patch-receiver.ts';
import { seedTaskState } from '../../../src/runtime/real-tier-task-seed.ts';
import type { RealTierEnvironment } from '../../../src/runtime/real-tier-profile.ts';
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { resolveRealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { prepareRealTierTask, restoreRealTierTask, bindRealTierTask } from '../../../src/runtime/real-tier-task-binding.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../../../src/uc03/graph-types-v02.ts';
import { sha256Text } from '../../../src/uc01/contracts.ts';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';
import { createTestBugTask, createTestRepositoryAdmissionContextV02, createTestAdmissionTaskStateV02, createTestExecutorIdentityV02 } from '../support/uc03/state-fixtures.ts';

function open(root: string, env: RealTierEnvironment) {
  const result = resolveRealTierAssembly({
    env,
    stateRoot: join(root, 'state'),
    revision: 'a'.repeat(40),
    spawn: async () => {
      throw new Error('Docker forbidden');
    },
    fetch: async () => {
      throw new Error('provider forbidden');
    },
  });
  assert.equal(result.status, 'assembly-ready');
  if (result.status !== 'assembly-ready') throw new Error('assembly unavailable');
  return result;
}
async function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'uc03-working-copy-')));
  const profile = createScanFixture('uc03-working-profile-', 'working-profile');
  const repositoryRoot = join(root, 'repository');
  mkdirSync(repositoryRoot);
  writeFileSync(join(repositoryRoot, 'calc.py'), 'value = 1\n');
  writeFileSync(join(repositoryRoot, '.env'), 'excluded');
  const revision = await new WorkspaceFilesystemPort({ root: repositoryRoot }).getCurrentRevisionDigest();
  const task = createTestBugTask({
    initialRevisionDigest: revision,
    requiredChecks: [{ checkId: 'repro', executable: 'pytest', argv: ['calc.py'], workingDirectory: '/workspace/repo', purpose: 'reproduction' }],
  });
  const fixturePath = join(root, 'case.json');
  const document = JSON.stringify({ task, repositoryRoot: 'repository' });
  writeFileSync(fixturePath, document);
  const catalogPath = join(root, 'catalog.json');
  writeFileSync(catalogPath, JSON.stringify({ catalog: [{ caseId: 'C01', fixturePath, fixtureDigest: sha256Text(document), initialRepositoryDigest: revision.slice(7) }] }));
  const env = profile.envOf({ catalog: { path: catalogPath } });
  const fresh = () => open(root, env);
  const assembly = fresh();
  const options = {
    caseId: 'C01',
    pins: { contractVersion: 'uc03-host-composition/2', revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(component => [component, assembly.revision])) },
    identity: { profileId: 'copy-profile', profileDigest: assembly.metadata.profileDigest, configDigest: revision, pricingDigest: revision },
    workingCopyRoot: root,
    retainedRoot: join(root, 'retained'),
  };
  const cleanup = () => {
    for (const path of [root, profile.OUTSIDE, profile.REPO, profile.BASE]) {
      assert.equal(dirname(realpathSync(path)), realpathSync(tmpdir()));
      rmSync(path, { recursive: true, force: true });
    }
  };
  return { root, env, task, fresh, assembly, options, cleanup };
}

if (!process.argv.includes('--working-copy-child')) {
  test('a fresh assembly reuses the committed pre-seed copy and issued identities without allocation', async () => {
    const h = await setup();
    try {
      const first = await prepareRealTierTask(h.assembly, h.options);
      assert.equal(first.status, 'task-prepared');
      const second = await prepareRealTierTask(h.fresh(), {
        ...h.options,
        ids: () => {
          throw new Error('replacement allocation forbidden');
        },
      });
      assert.deepEqual(second, first);
      assert.equal(await h.assembly.owners.components.statePort.loadTask(h.task.taskId), null);
    } finally {
      h.cleanup();
    }
  });

  test('settled patched bytes restore with the original baseline, counters and detached task context', async () => {
    const h = await setup();
    try {
      const prepared = await prepareRealTierTask(h.assembly, h.options);
      assert.equal(prepared.status, 'task-prepared');
      if (prepared.status !== 'task-prepared') return;
      const port = h.assembly.owners.components.statePort;
      const initial = await port.transition(seedTaskState(prepared.task, prepared.ids), 0);
      const baseline = join(h.options.retainedRoot, 'repository', prepared.ids.taskId);
      const originalBaseline = hashes(baseline);
      const fs = new WorkspaceFilesystemPort({ root: prepared.repositoryRoot });
      await fs.writeFile('calc.py', 'value = 2\n', 4096);
      const currentRevision = await fs.getCurrentRevisionDigest();
      await port.transition({ ...initial, stateVersion: 2, node: 'Investigate', repositoryRevisionDigest: currentRevision }, 1);
      const before = hashes(h.root);
      const restored = await restoreRealTierTask(h.fresh(), h.options);
      assert.equal(restored.status, 'host-restored', JSON.stringify(restored));
      if (restored.status !== 'host-restored') return;
      assert.equal(restored.repositoryRoot, prepared.repositoryRoot);
      assert.deepEqual(restored.ids, prepared.ids);
      assert.deepEqual(restored.task, prepared.task);
      assert.equal(restored.state?.repositoryRevisionDigest, currentRevision);
      assert.deepEqual(restored.state?.budgetLedgers, initial.budgetLedgers);
      Object.assign(restored.task, { goal: 'caller mutation' });
      const again = await restoreRealTierTask(h.fresh(), h.options);
      assert.equal(again.status, 'host-restored');
      if (again.status !== 'host-restored') return;
      assert.deepEqual(again.task, prepared.task);
      assert.deepEqual(hashes(baseline), originalBaseline);
      assert.deepEqual(hashes(h.root), before);
      assert.equal(readFileSync(join(prepared.repositoryRoot, 'calc.py'), 'utf8'), 'value = 2\n');
    } finally {
      h.cleanup();
    }
  });

  for (const damage of [
    'missing-mapping',
    'corrupt-mapping',
    'foreign-mapping',
    'stale-task-context',
    'missing-copy',
    'missing-baseline',
    'changed-baseline',
    'copy-drift',
    'source-drift',
    'catalog-drift',
    'profile-drift',
    'pins-drift',
    'parent-replacement',
    'copy-replacement',
    'copy-link',
    'baseline-link',
    'linked-file',
    'caller-root',
  ] as const)
    test(`restoration refuses ${damage} without task writes or rebuilt retention`, async () => {
      const h = await setup();
      try {
        const prepared = await prepareRealTierTask(h.assembly, h.options);
        assert.equal(prepared.status, 'task-prepared');
        if (prepared.status !== 'task-prepared') return;
        const task = damage === 'stale-task-context' ? { ...prepared.task, goal: 'foreign context' } : prepared.task;
        await h.assembly.owners.components.statePort.transition(seedTaskState(task, prepared.ids), 0);
        const baseline = join(h.options.retainedRoot, 'repository', prepared.ids.taskId);
        const mapDir = join(h.assembly.owners.store.baseDir, 'working-copies');
        const mapping = join(mapDir, readdirSync(mapDir)[0] ?? 'missing');
        let options = h.options;
        let assembly = h.fresh();
        if (damage === 'missing-mapping') rmSync(mapping);
        if (damage === 'corrupt-mapping') writeFileSync(mapping, '{');
        if (damage === 'foreign-mapping') {
          const value = JSON.parse(readFileSync(mapping, 'utf8')) as { content: { task: { goal: string }; taskDigest: string }; digest: string };
          value.content.task.goal = 'forged admitted goal';
          value.content.taskDigest = computeCanonicalSha256(value.content.task);
          value.digest = computeCanonicalSha256(value.content);
          writeFileSync(mapping, JSON.stringify(value));
        }
        if (damage === 'missing-copy') rmSync(prepared.repositoryRoot, { recursive: true });
        if (damage === 'missing-baseline') rmSync(baseline, { recursive: true });
        if (damage === 'changed-baseline') writeFileSync(join(baseline, 'calc.py'), 'value = 9\n');
        if (damage === 'copy-drift') writeFileSync(join(prepared.repositoryRoot, 'calc.py'), 'value = 9\n');
        if (damage === 'source-drift') writeFileSync(join(h.root, 'repository', 'calc.py'), 'value = 9\n');
        if (damage === 'catalog-drift') writeFileSync(join(h.root, 'catalog.json'), readFileSync(join(h.root, 'catalog.json'), 'utf8') + ' ');
        if (damage === 'pins-drift') options = { ...options, pins: { ...options.pins, revisions: { ...options.pins.revisions, statePort: 'b'.repeat(40) } } };
        if (damage === 'profile-drift') {
          const profile = JSON.parse(readFileSync(h.env.UC03_REAL_TIER_PROFILE ?? '', 'utf8')) as Record<string, unknown>;
          profile['approvalPolicy'] = { profileVersion: 'changed' };
          writeFileSync(h.env.UC03_REAL_TIER_PROFILE ?? '', JSON.stringify(profile));
          assembly = h.fresh();
        }
        if (damage === 'caller-root') options = { ...options, workingCopyRoot: join(h.root, 'repository') };
        if (damage === 'copy-replacement') {
          renameSync(prepared.repositoryRoot, prepared.repositoryRoot + '-old');
          mkdirSync(prepared.repositoryRoot);
          writeFileSync(join(prepared.repositoryRoot, 'calc.py'), 'value = 1\n');
        }
        if (damage === 'parent-replacement') {
          renameSync(h.options.retainedRoot, h.options.retainedRoot + '-old');
          mkdirSync(baseline, { recursive: true });
          writeFileSync(join(baseline, 'calc.py'), 'value = 1\n');
        }
        if (damage === 'copy-link' || damage === 'baseline-link') {
          const target = damage === 'copy-link' ? prepared.repositoryRoot : baseline;
          renameSync(target, target + '-old');
          symlinkSync(target + '-old', target, process.platform === 'win32' ? 'junction' : 'dir');
        }
        if (damage === 'linked-file') {
          rmSync(join(prepared.repositoryRoot, 'calc.py'));
          symlinkSync(join(h.root, 'repository', 'calc.py'), join(prepared.repositoryRoot, 'calc.py'));
        }
        const before = hashes(h.root);
        const result = await restoreRealTierTask(assembly, options);
        assert.equal(result.status, 'unavailable', JSON.stringify(result));
        assert.deepEqual(hashes(h.root), before);
        if (damage === 'missing-baseline') assert.equal(existsSync(baseline), false);
        if (damage === 'missing-mapping') {
          assert.equal((await prepareRealTierTask(assembly, options)).status, 'unavailable');
          assert.deepEqual(hashes(h.root), before);
        }
      } finally {
        h.cleanup();
      }
    });

  test('concurrent conflicting publications cannot replace the winning mapping or allocate two copies', async () => {
    const h = await setup();
    try {
      const results = await Promise.all([
        prepareRealTierTask(h.assembly, h.options),
        prepareRealTierTask(h.fresh(), { ...h.options, identity: { ...h.options.identity, configDigest: 'sha256:' + 'b'.repeat(64) } }),
      ]);
      assert.equal(results.filter(result => result.status === 'task-prepared').length, 1);
      assert.equal(results.filter(result => result.status === 'unavailable').length, 1);
      assert.equal(readdirSync(h.root).filter(name => name.startsWith('repo-')).length, 1);
      assert.equal(await h.assembly.owners.components.statePort.loadTask(h.task.taskId), null);
      const winner = results.find(result => result.status === 'task-prepared');
      assert.ok(winner);
      const acceptedOptions = results[0]?.status === 'task-prepared' ? h.options : { ...h.options, identity: { ...h.options.identity, configDigest: 'sha256:' + 'b'.repeat(64) } };
      assert.deepEqual(await prepareRealTierTask(h.fresh(), acceptedOptions), winner);
    } finally {
      h.cleanup();
    }
  });

  for (const window of ['mapping-before-seed', 'seed-before-reply', 'effect-before-outcome'])
    test(`parent kill and fresh PID restore ${window}`, async t => {
      const h = await setup();
      const children: ChildProcess[] = [];
      try {
        const a = fork(fileURLToPath(import.meta.url), ['--working-copy-child', window, h.root, JSON.stringify(h.env), JSON.stringify(h.options)], {
          execArgv: [],
          stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        });
        children.push(a);
        const closedA = once(a, 'close');
        const barrier = (await message(a)) as { pid: number; prepared: unknown };
        assert.equal(barrier.pid, a.pid);
        assert.equal(a.exitCode, null);
        const state = await h.assembly.owners.components.statePort.loadTask(h.task.taskId);
        assert.equal(state === null, window === 'mapping-before-seed');
        const before = hashes(h.root);
        assert.equal(a.kill('SIGKILL'), true);
        const [code, signal] = await closedA;
        assert.ok(signal === 'SIGKILL' || (process.platform === 'win32' && typeof code === 'number' && code !== 0));
        const b = fork(fileURLToPath(import.meta.url), ['--working-copy-child', 'restore', h.root, JSON.stringify(h.env), JSON.stringify(h.options)], {
          execArgv: [],
          stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        });
        children.push(b);
        const closedB = once(b, 'close');
        const restored = (await message(b)) as { pid: number; result: Awaited<ReturnType<typeof restoreRealTierTask>>; second: unknown; bind: unknown };
        assert.notEqual(restored.pid, barrier.pid);
        assert.equal(restored.result.status, window === 'effect-before-outcome' ? 'recovery-required' : 'host-restored', JSON.stringify(restored));
        if (restored.result.status === 'unavailable') return;
        assert.equal('ports' in restored.result, false);
        assert.equal('readiness' in restored.result, false);
        const { state: restoredState, status, ...facts } = restored.result;
        assert.equal(status, window === 'effect-before-outcome' ? 'recovery-required' : 'host-restored');
        assert.deepEqual({ ...facts, status: 'task-prepared' }, barrier.prepared);
        assert.notEqual(facts.admittedTree.sourceRevision, facts.admittedTree.admittedRevision);
        assert.deepEqual(restoredState, state);
        assert.deepEqual(restored.second, restored.result);
        assert.deepEqual(restored.bind, { status: 'unavailable', reasonCode: window === 'effect-before-outcome' ? 'working-copy-recovery-required' : 'workspace-reattachment-required', path: '$' });
        if (window === 'effect-before-outcome') {
          assert.equal(readFileSync(join(facts.repositoryRoot, 'calc.py'), 'utf8'), 'value = 2\n');
          assert.equal(readFileSync(join(h.options.retainedRoot, 'repository', facts.ids.taskId, 'calc.py'), 'utf8'), 'value = 1\n');
          const journal = new DurableStatePortV02({ store: h.assembly.owners.store, taskId: facts.ids.taskId });
          const control = journal.readControlHead(facts.ids.taskId);
          assert.ok(control?.activeClaimId);
          const claim = await journal.readClaimState(control.activeClaimId);
          assert.ok(claim?.attempt);
          const interrupted = await journal.readInterruptedAttempt({ ...facts.ids, claimId: control.activeClaimId, attemptId: claim.attempt.attemptId });
          assert.equal(interrupted?.outcome.status, 'no-outcome');
          assert.deepEqual(interrupted?.task.budgetLedgers, state?.budgetLedgers);
          assert.ok(state?.budgetLedgers?.some(ledger => ledger.consumed > 0 || ledger.reservations.length > 0));
        }
        assert.deepEqual(await closedB, [0, null]);
        assert.deepEqual(hashes(h.root), before);
        t.diagnostic(JSON.stringify({ window, pidA: barrier.pid, pidB: restored.pid, code, signal, before, after: hashes(h.root) }));
      } finally {
        for (const child of children)
          if (child.exitCode === null && child.signalCode === null) {
            const closed = once(child, 'close');
            child.kill('SIGKILL');
            await closed;
          }
        h.cleanup();
      }
    });
}

function hashes(root: string): Record<string, string> {
  const result: Record<string, string> = {};
  const visit = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'locks') continue;
      const path = join(dir, e.name);
      if (e.isDirectory()) visit(path);
      else if (e.isFile()) result[path.slice(root.length)] = createHash('sha256').update(readFileSync(path)).digest('hex');
    }
  };
  visit(root);
  return result;
}
function message(child: ChildProcess): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-4000);
    });
    const timer = setTimeout(() => {
      finish();
      reject(new Error(`Child barrier infrastructure watchdog: ${stderr}`));
    }, 15000);
    const exited = (code: number | null): void => {
      finish();
      reject(new Error(`Child exited ${code}: ${stderr}`));
    };
    const received = (value: unknown): void => {
      finish();
      resolve(value);
    };
    const finish = (): void => {
      clearTimeout(timer);
      child.off('exit', exited);
      child.off('message', received);
    };
    child.once('exit', exited);
    child.once('message', received);
  });
}
if (process.argv.includes('--working-copy-child')) {
  const [mode, root, envText, optionsText] = process.argv.slice(3);
  if (!mode || !root || !envText || !optionsText) throw new Error('child arguments');
  const assembly = open(root, JSON.parse(envText) as RealTierEnvironment);
  const options = JSON.parse(optionsText) as Parameters<typeof prepareRealTierTask>[1];
  if (mode === 'restore') {
    const guarded = {
      ...options,
      ids: (): never => {
        throw new Error('replacement allocation');
      },
    };
    const result = await restoreRealTierTask(assembly, guarded);
    const second = await restoreRealTierTask(assembly, guarded);
    const bind = await bindRealTierTask(assembly, guarded);
    process.send?.({ pid: process.pid, result, second, bind });
    process.disconnect();
  } else {
    const prepared = await prepareRealTierTask(assembly, options);
    assert.equal(prepared.status, 'task-prepared');
    if (prepared.status !== 'task-prepared') throw new Error('preparation refused');
    if (mode === 'seed-before-reply') await assembly.owners.components.statePort.transition(seedTaskState(prepared.task, prepared.ids), 0);
    if (mode === 'effect-before-outcome') {
      const patch = {
        actionId: 'actual-patch',
        kind: 'apply_patch' as const,
        targetPaths: ['calc.py'],
        baseRevisionDigest: prepared.task.initialRevisionDigest,
        patchContent: '--- a/calc.py\n+++ b/calc.py\n@@ -1 +1 @@\n-value = 1\n+value = 2\n',
      };
      const admission = createTestRepositoryAdmissionContextV02({
        ...prepared.ids,
        repositoryId: prepared.task.repositoryId,
        canonicalRevision: prepared.task.initialRevisionDigest,
        action: patch,
        baseRevision: prepared.task.initialRevisionDigest,
        targetPaths: patch.targetPaths,
        patchDigest: computeCanonicalSha256(patch.patchContent),
      });
      // Controlled admission; actual selected durable owner and production filesystem patch.
      const port = new DurableStatePortV02({
        store: assembly.owners.store,
        taskId: prepared.ids.taskId,
        initialControl: { controlVersion: admission.expectedControlVersion, epoch: admission.expectedEpoch, activeAuthorityRef: admission.policyAuthorityRef },
      });
      await port.transition({ ...createTestAdmissionTaskStateV02(admission), taskContext: prepared.task }, 0);
      const claim = await port.claim(admission);
      assert.ok(claim.claimId);
      const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: admission.actionDigest }));
      assert.ok(attempt.attemptId);
      await applyAdmittedPatch(new WorkspaceFilesystemPort({ root: prepared.repositoryRoot }), patch, 4096);
      assert.equal((await port.readInterruptedAttempt({ ...prepared.ids, claimId: claim.claimId, attemptId: attempt.attemptId }))?.outcome.status, 'no-outcome');
    }
    process.send?.({ pid: process.pid, prepared });
    await new Promise<void>(() => {
      setInterval(() => undefined, 1000); // Parent owns termination at this committed barrier.
    });
  }
}
