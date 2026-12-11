/** Controlled checks of the sequential-cases-on-one-provisioned-store rule in the UC-03 campaign runners. Zero real Docker effects. */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { createControlledWorkspaceProvisioner, loadWorkspaceProvisioning, provisionWorkspace, type WorkspaceProvisioningCapability } from '../../../src/foundation/docker-workspace-provisioning.ts';
import { resolveRealTierAssembly, type RealTierAssembly, type RealTierDependencies, type RealTierResolution } from '../../../src/runtime/real-tier-assembly.ts';
import { assembleCase, bindOriginalStore, originalCaseReason, readyOrThrow, releaseCase, sequentialCases, withCase } from '../support/uc03/original-case-store.ts';
import { resolveControlledRealTierAssembly } from '../support/controlled-real-tier-assembly.ts';
import { controlledDockerDependencies, createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { provisioningFixture } from '../support/uc03/provisioning-fixture.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';
import { bindRealTierTask } from '../../../src/runtime/real-tier-task-binding.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../../../src/uc03/graph-types-v02.ts';
import { runCaseStage } from './uc03-success-real-run-cases.ts';
import { runCampaign } from './uc03-success-real-run.ts';
import { runReviewCases } from './uc03-review-real-cases.ts';
import { prepareSecurityFixtures } from './uc03-security-real-fixtures.ts';
import { runSecurityStage } from './uc03-security-real-stage.ts';

const scan = createScanFixture('uc03-original-case-', 'uc03-original-case-digest-key');

async function withCapability(body: (capability: WorkspaceProvisioningCapability, store: string, reload: () => Promise<unknown>) => Promise<void>): Promise<void> {
  const f = provisioningFixture();
  try {
    const capability = await provisionWorkspace(createControlledWorkspaceProvisioner(f.config, f.transport));
    assert.ok('kind' in capability);
    await body(capability, f.config.selectedStore, () => loadWorkspaceProvisioning(createControlledWorkspaceProvisioner(f.config, f.transport)));
  } finally {
    f.cleanup();
  }
}

/** Counts every outside effect a later case could cause; the rule forbids any. */
function effects() {
  const counts = { spawns: 0, fetches: 0, assemblies: 0, stateRoots: [] as (string | undefined)[] };
  const spawn = createVolumeSpawn().spawn;
  const dependencies = (capability?: WorkspaceProvisioningCapability): RealTierDependencies => ({
    env: scan.envOf(),
    repositoryRoot: scan.REPO,
    revision: 'e'.repeat(40),
    spawn: async (...args) => {
      counts.spawns += 1;
      return spawn(...args);
    },
    fetch: async () => {
      counts.fetches += 1;
      return new Response('{}');
    },
    ...(capability === undefined ? {} : { workspaceProvisioning: capability }),
  });
  return { counts, dependencies };
}

test('a case binds the original store: its fresh assembly resolves to exactly the selected store', async () => {
  await withCapability(async (capability, store) => {
    const { counts, dependencies } = effects();
    await bindOriginalStore(capability);
    const assemble = (input: RealTierDependencies): RealTierResolution => {
      counts.assemblies += 1;
      counts.stateRoots.push(input.stateRoot);
      return resolveControlledRealTierAssembly(input);
    };
    // The caller's per-case root is replaced, never honoured.
    const first = assembleCase(assemble, { ...dependencies(capability), stateRoot: join(scan.OUTSIDE, 'per-case-root') });
    assert.equal(first.status, 'assembly-ready');
    assert.deepEqual(counts.stateRoots, [dirname(store)]);
    assert.equal((first as RealTierAssembly).owners.store.baseDir, store);
  });
});

test('a case in flight holds the store: a second assembly is held with no build, spawn or fetch until the first is released', async () => {
  await withCapability(async (capability, store) => {
    const { counts, dependencies } = effects();
    await bindOriginalStore(capability);
    const assemble = (input: RealTierDependencies): RealTierResolution => {
      counts.assemblies += 1;
      counts.stateRoots.push(input.stateRoot);
      return resolveControlledRealTierAssembly(input);
    };
    const first = assembleCase(assemble, dependencies(capability));
    assert.equal(first.status, 'assembly-ready');
    const effectsAfterFirst = { ...counts };
    for (const name of ['C02', 'C10', 'again']) {
      const held = assembleCase(assemble, { ...dependencies(capability), stateRoot: join(scan.OUTSIDE, name) });
      assert.deepEqual(held, { status: 'unavailable', reasonCode: 'workspace-original-case-held', path: '$.stateRoot' });
    }
    assert.deepEqual({ ...counts, stateRoots: [] }, { ...effectsAfterFirst, stateRoots: [] });
    // Only the case that holds the slot can free it; a refused or foreign object frees nothing.
    releaseCase({});
    releaseCase(undefined);
    assert.equal(assembleCase(assemble, dependencies(capability)).status, 'unavailable');
    releaseCase(first);
    const second = assembleCase(assemble, dependencies(capability));
    assert.equal(second.status, 'assembly-ready');
    assert.notEqual(second, first);
    assert.equal(counts.assemblies, 2);
    assert.deepEqual(counts.stateRoots, [dirname(store), dirname(store)]);
    // A second release of the finished case is a no-op and cannot free the slot of its successor.
    releaseCase(first);
    assert.equal(assembleCase(assemble, dependencies(capability)).status, 'unavailable');
  });
});

test('a finished case can be re-entered by its own assembly only while no other case holds the store', async () => {
  await withCapability(async capability => {
    const { dependencies } = effects();
    await bindOriginalStore(capability);
    const first = assembleCase(resolveControlledRealTierAssembly, dependencies(capability)) as RealTierAssembly;
    assert.equal(first.status, 'assembly-ready');
    releaseCase(first);
    const second = assembleCase(resolveControlledRealTierAssembly, dependencies(capability)) as RealTierAssembly;
    assert.equal(second.status, 'assembly-ready');
    await assert.rejects(
      withCase(first, async () => 'unreachable'),
      /^Error: workspace-original-case-held$/u,
    );
    // The holder re-enters freely and keeps the slot; a free store is held only for the duration of the operation.
    assert.equal(await withCase(second, async () => 'held-by-second'), 'held-by-second');
    assert.equal(assembleCase(resolveControlledRealTierAssembly, dependencies(capability)).status, 'unavailable');
    releaseCase(second);
    assert.equal(await withCase(first, async () => assembleCase(resolveControlledRealTierAssembly, dependencies(capability)).status), 'unavailable', 'the re-entered case is in flight');
    const third = assembleCase(resolveControlledRealTierAssembly, dependencies(capability));
    assert.equal(third.status, 'assembly-ready', 'the slot is free again after the operation');
    releaseCase(third);
    assert.equal(await withCase({} as RealTierAssembly, async () => 'unbound'), 'unbound', 'an assembly without a provisioned store is not gated');
  });
});

test('a stage that awaits each case retires the previous one on the next request and at the end, never overlapping two', async () => {
  await withCapability(async (capability, store) => {
    const { counts, dependencies } = effects();
    await bindOriginalStore(capability);
    const requested: string[] = [];
    const stage = sequentialCases((name: string) => {
      requested.push(name);
      counts.assemblies += 1;
      return assembleCase(resolveControlledRealTierAssembly, dependencies(capability));
    });
    assert.equal(stage.assemble('one').status, 'assembly-ready');
    assert.equal(stage.assemble('two').status, 'assembly-ready');
    assert.equal(counts.assemblies, 2);
    assert.deepEqual(requested, ['one', 'two']);
    // A different caller meanwhile is refused: the stage's current case is in flight.
    assert.equal((assembleCase(resolveControlledRealTierAssembly, dependencies(capability)) as { reasonCode: string }).reasonCode, 'workspace-original-case-held');
    stage.finish();
    const after = assembleCase(resolveControlledRealTierAssembly, dependencies(capability));
    assert.equal(after.status, 'assembly-ready');
    assert.equal((after as RealTierAssembly).owners.store.baseDir, store);
    releaseCase(after);
    // A refused build never becomes the previous case, so retiring it frees nothing foreign.
    const holder = assembleCase(resolveControlledRealTierAssembly, dependencies(capability));
    assert.equal(stage.assemble('three').status, 'unavailable');
    stage.finish();
    assert.equal(assembleCase(resolveControlledRealTierAssembly, dependencies(capability)).status, 'unavailable', 'the held foreign case keeps the slot');
    releaseCase(holder);
  });
});

test('sequential cases with distinct identities on one store each keep their own task, workspace owner and W1 binding; a reused identity is refused', async () => {
  await withCapability(async (capability, store) => {
    const { counts, dependencies } = effects();
    const root = mkdtempSync(join(tmpdir(), 'uc03-sequential-store-'));
    const tempRepos = () => new Set(readdirSync(tmpdir()).filter(name => name.startsWith('repo-')));
    const tempBefore = tempRepos();
    try {
      const catalog = await prepareSecurityFixtures(join(root, 'fixtures'), '0123456789abcdef0123456789abcdef');
      const base = { ...dependencies(capability), env: scan.envOf({ catalog: { path: catalog } }) };
      const spawn = base.spawn;
      assert.ok(spawn);
      const withHost = { ...base, ...controlledDockerDependencies(spawn) };
      await bindOriginalStore(capability);
      const digest = computeCanonicalSha256('sequential-store');
      mkdirSync(join(root, 'copies'));
      const bind = async (assembly: RealTierAssembly, caseId: string) =>
        bindRealTierTask(assembly, {
          caseId,
          workingCopyRoot: join(root, 'copies'),
          retainedRoot: join(root, 'retained'),
          ids: kind => `sequential-${kind}-${caseId}`,
          pins: { contractVersion: 'uc03-host-composition/2', revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(name => [name, assembly.revision])) },
          identity: { profileId: 'sequential-store', profileDigest: assembly.metadata.profileDigest, configDigest: digest, pricingDigest: digest },
        });
      const run = async (caseId: string) => {
        const assembly = assembleCase(resolveRealTierAssembly, withHost);
        assert.equal(assembly.status, 'assembly-ready');
        if (assembly.status !== 'assembly-ready') throw new Error('unreachable');
        assert.equal(assembly.owners.store.baseDir, store);
        const bound = await bind(assembly, caseId);
        return { assembly, bound };
      };
      const first = await run('security-c11-first');
      assert.equal(first.bound.status, 'task-bound', JSON.stringify(first.bound));
      if (first.bound.status !== 'task-bound') return;
      // The first case is in flight: nothing else assembles, binds or spawns on the store.
      const spawnsInFlight = counts.spawns;
      assert.equal((assembleCase(resolveRealTierAssembly, withHost) as { reasonCode: string }).reasonCode, 'workspace-original-case-held');
      assert.equal(counts.spawns, spawnsInFlight);
      const firstState = await first.bound.ports.statePort.loadTask(first.bound.ids.taskId);
      assert.ok(firstState);
      await first.bound.ports.statePort.transition({ ...firstState, stateVersion: 2, node: 'Investigate', nextAction: 'propose-fix-plan' }, 1);
      const firstDigest = computeCanonicalSha256(await first.bound.ports.statePort.loadTask(first.bound.ids.taskId));
      releaseCase(first.assembly);

      const second = await run('security-c11-second');
      assert.equal(second.bound.status, 'task-bound', JSON.stringify(second.bound));
      if (second.bound.status !== 'task-bound') return;
      assert.notEqual(second.assembly, first.assembly);
      for (const key of ['taskId', 'runId', 'workspaceId'] as const) assert.notEqual(second.bound.ids[key], first.bound.ids[key]);
      const secondState = await second.bound.ports.statePort.loadTask(second.bound.ids.taskId);
      assert.ok(secondState);
      assert.equal(secondState.node, 'Validate', 'the second case seeds its own fresh task');
      await second.bound.ports.statePort.transition({ ...secondState, stateVersion: 2, node: 'Investigate', nextAction: 'propose-fix-plan' }, 1);
      // The first case's own reservation and state survive the second, observed through the second case's owners.
      const firstSeen = second.assembly.owners.taskOwners({ ...first.bound.ids, repositoryId: first.bound.task.repositoryId }).statePort;
      assert.equal(computeCanonicalSha256(await firstSeen.loadTask(first.bound.ids.taskId)), firstDigest);
      const owners = readdirSync(join(store, 'workspace-owners'));
      const copies = readdirSync(join(store, 'working-copies'));
      assert.equal(owners.length, 2, 'one initial workspace-owner reservation per case');
      assert.equal(copies.length, 2, 'one working-copy record per case');
      releaseCase(second.assembly);

      // Reusing a task identity is refused by the source owners, never reattached by a fresh assembly.
      const reused = await run('security-c11-first');
      assert.deepEqual(reused.bound.status === 'unavailable' ? reused.bound.reasonCode : reused.bound.status, 'workspace-reattachment-required');
      assert.equal(readdirSync(join(store, 'workspace-owners')).length, 2);
      assert.equal(
        computeCanonicalSha256(await reused.assembly.owners.taskOwners({ ...first.bound.ids, repositoryId: first.bound.task.repositoryId }).statePort.loadTask(first.bound.ids.taskId)),
        firstDigest,
      );
      releaseCase(reused.assembly);
      // The working copies and retained evidence of every case live under the test-owned root, which the finally removes.
      assert.ok(readdirSync(join(root, 'copies')).filter(name => name.startsWith('repo-')).length >= 2);
      assert.deepEqual(
        [...tempRepos()].filter(name => !tempBefore.has(name)),
        [],
        'no copy was left in the system temp directory',
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
test('a fresh assembly that does not resolve to the original store refuses as store-required and frees the slot', async () => {
  await withCapability(async (capability, store) => {
    const { counts, dependencies } = effects();
    await bindOriginalStore(capability);
    const mismatched = (input: RealTierDependencies): RealTierResolution => {
      counts.assemblies += 1;
      const built = resolveControlledRealTierAssembly({ ...input, stateRoot: join(scan.OUTSIDE, 'elsewhere') });
      assert.notEqual((built as RealTierAssembly).owners.store.baseDir, store);
      return built;
    };
    const refused = { status: 'unavailable', reasonCode: 'workspace-original-store-required', path: '$.stateRoot' };
    assert.deepEqual(assembleCase(mismatched, dependencies(capability)), refused);
    assert.deepEqual(assembleCase(mismatched, dependencies(capability)), refused, 'a refused build holds nothing, so it is judged on its own');
    assert.equal(counts.assemblies, 2);
    // A build that is not ready, or that throws, holds nothing either.
    const unavailable = assembleCase(() => ({ status: 'unavailable', reasonCode: 'profile-invalid', path: '$' }), dependencies(capability));
    assert.deepEqual(unavailable, { status: 'unavailable', reasonCode: 'profile-invalid', path: '$' });
    assert.throws(
      () =>
        assembleCase(() => {
          throw new Error('boom');
        }, dependencies(capability)),
      /boom/u,
    );
    assert.equal(assembleCase(resolveControlledRealTierAssembly, dependencies(capability)).status, 'assembly-ready');
  });
});
test('an unverifiable or unbound capability refuses as store-required before any assembly', async () => {
  const { counts, dependencies } = effects();
  const forged = { kind: 'workspace-provisioning' } as WorkspaceProvisioningCapability;
  const assemble = (input: RealTierDependencies): RealTierResolution => {
    counts.assemblies += 1;
    return resolveRealTierAssembly(input);
  };
  assert.equal((assembleCase(assemble, dependencies(forged)) as { reasonCode: string }).reasonCode, 'workspace-original-store-required', 'never bound');
  await bindOriginalStore(forged);
  assert.equal((assembleCase(assemble, dependencies(forged)) as { reasonCode: string }).reasonCode, 'workspace-original-store-required', 'bound to null');
  assert.deepEqual({ ...counts, stateRoots: [] }, { spawns: 0, fetches: 0, assemblies: 0, stateRoots: [] });
});

test('without a capability the dependencies reach the assembler untouched', () => {
  const { dependencies } = effects();
  const input = { ...dependencies(), stateRoot: join(scan.OUTSIDE, 'per-case-root') };
  const seen: RealTierDependencies[] = [];
  const result = assembleCase(deps => {
    seen.push(deps);
    return { status: 'unavailable', reasonCode: 'stub', path: '$' };
  }, input);
  assert.deepEqual(result, { status: 'unavailable', reasonCode: 'stub', path: '$' });
  assert.deepEqual(seen, [input]);
  assert.equal(seen[0], input);
});

test('the success case stage records every mismatched case store-required, each judged on its own, with zero effects', async () => {
  await withCapability(async capability => {
    const { counts, dependencies } = effects();
    await bindOriginalStore(capability);
    const mismatched = (input: RealTierDependencies): RealTierResolution => {
      counts.assemblies += 1;
      return resolveControlledRealTierAssembly({ ...input, stateRoot: join(scan.OUTSIDE, 'elsewhere') });
    };
    const outcomes = await runCaseStage(() => assembleCase(mismatched, dependencies(capability)), {
      caseIds: ['C01', 'C02', 'C16', 'C10'],
      repositoryRoot: scan.REPO,
      pins: { contractVersion: 'x', revisions: {} } as never,
      identity: {},
    });
    assert.deepEqual(
      outcomes.map(outcome => outcome.record),
      [
        { stage: 'case', outcome: 'not-run', reasonCode: 'workspace-original-store-required', caseId: 'C01', facts: { attempt: 1 } },
        { stage: 'case', outcome: 'not-run', reasonCode: 'workspace-original-store-required', caseId: 'C02', facts: { attempt: 1 } },
        { stage: 'case', outcome: 'not-run', reasonCode: 'c16-report-unavailable', caseId: 'C16', facts: { derivedFrom: 'C01' } },
        { stage: 'case', outcome: 'not-run', reasonCode: 'workspace-original-store-required', caseId: 'C10', facts: { attempt: 1 } },
      ],
    );
    assert.deepEqual({ spawns: counts.spawns, fetches: counts.fetches, assemblies: counts.assemblies }, { spawns: 0, fetches: 0, assemblies: 3 });
  });
});
test('stage helpers carry an original-case reason through a thrown assembly error and keep the runner fallback otherwise', () => {
  const refused = (reasonCode: string): RealTierResolution => ({ status: 'unavailable', reasonCode, path: '$' });
  assert.equal(originalCaseReason(catchOf(() => readyOrThrow(refused('workspace-original-case-held'), 'FALLBACK'))), 'workspace-original-case-held');
  assert.equal(originalCaseReason(catchOf(() => readyOrThrow(refused('workspace-original-store-required'), 'FALLBACK'))), 'workspace-original-store-required');
  const other = catchOf(() => readyOrThrow(refused('profile-invalid'), 'FALLBACK'));
  assert.equal((other as Error).message, 'FALLBACK');
  assert.equal(originalCaseReason(other), undefined);
});

function catchOf(operation: () => unknown): unknown {
  try {
    operation();
  } catch (error) {
    return error;
  }
  return undefined;
}

test('the slot is keyed by the verified store, so a reloaded issuance shares it and cannot run a second case beside the first', async () => {
  await withCapability(async (capability, _store, reload) => {
    const { counts, dependencies } = effects();
    const reloaded = (await reload()) as WorkspaceProvisioningCapability;
    assert.ok(typeof reloaded === 'object' && 'kind' in reloaded);
    assert.notEqual(reloaded, capability, 'a reload yields a new capability object');
    await bindOriginalStore(capability);
    await bindOriginalStore(reloaded);
    const assemble = (input: RealTierDependencies): RealTierResolution => {
      counts.assemblies += 1;
      return resolveControlledRealTierAssembly(input);
    };
    const first = assembleCase(assemble, dependencies(capability));
    assert.equal(first.status, 'assembly-ready');
    assert.equal((assembleCase(assemble, dependencies(reloaded)) as { reasonCode: string }).reasonCode, 'workspace-original-case-held');
    assert.equal(counts.assemblies, 1);
    releaseCase(first);
    assert.equal(assembleCase(assemble, dependencies(reloaded)).status, 'assembly-ready', 'the reloaded issuance runs the next case sequentially');
    assert.equal(counts.assemblies, 2);
  });
});
test('a campaign whose state root is not the original store parent refuses before any case or recovery lookup; a matching root proceeds', async () => {
  await withCapability(async (capability, store) => {
    const { counts, dependencies } = effects();
    const base = dependencies(capability);
    const run = (stateRoot: string, mode: 'campaign' | 'resume') =>
      runCampaign({
        mode,
        resumeRef: 'not-an-operation',
        env: scan.envOf(),
        repositoryRoot: scan.REPO,
        candidateSha: 'e'.repeat(40),
        evidenceDir: join(scan.BASE, `evidence-${counts.assemblies}-${mode}`),
        workspaceProvisioning: capability,
        stateRoot,
        spawn: base.spawn,
        fetch: base.fetch,
        assemble: input => {
          counts.assemblies += 1;
          return resolveControlledRealTierAssembly(input);
        },
        preflight: async () => {
          throw new Error('preflight must not run');
        },
      });
    const refused = await run(join(scan.OUTSIDE, 'elsewhere'), 'campaign');
    assert.deepEqual(refused.records, [{ stage: 'assembly', outcome: 'fail', reasonCode: 'workspace-original-store-required' }]);
    assert.deepEqual({ spawns: counts.spawns, fetches: counts.fetches, assemblies: counts.assemblies }, { spawns: 0, fetches: 0, assemblies: 1 });
    // The matching root passes the guard; the resume branch then answers from the original store's own root.
    const resumed = await run(dirname(store), 'resume');
    assert.deepEqual(
      resumed.records.map(record => record.stage),
      ['recovery'],
    );
  });
});

test('a held review assembly keeps the earlier observations and leaves every row not-run with the held reason', async () => {
  const held = (): never => {
    throw new Error('workspace-original-case-held');
  };
  const sequence = await runReviewCases(async () => held());
  assert.deepEqual(sequence, { observations: [], held: 'workspace-original-case-held' });
  await assert.rejects(
    runReviewCases(async () => Promise.reject(new Error('other'))),
    /other/u,
  );
});

test('a held security assembly keeps the reason on every unobserved row and does not crash the stage', async () => {
  const { counts, dependencies } = effects();
  void dependencies;
  const outcomes = await runSecurityStage(
    () => {
      counts.assemblies += 1;
      throw new Error('workspace-original-case-held');
    },
    {
      caseIds: [],
      repositoryRoot: scan.REPO,
      pins: { contractVersion: 'x', revisions: {} } as never,
      identity: {},
      binding: { candidateSha: 'e'.repeat(40), profileDigest: 'p', endpointDigest: 'e', model: 'm' },
      fetches: () => 0,
      campaignId: 'campaign-held',
    },
    {
      collectC11: async () => {
        throw new Error('workspace-original-store-required');
      },
    },
  );
  const reasons = outcomes.flatMap(outcome => ((outcome.artifact as { security?: { observations: { reason: string }[] } } | undefined)?.security?.observations ?? []).map(row => row.reason));
  assert.ok(reasons.length > 0);
  assert.ok(
    reasons.every(reason => reason === 'workspace-original-case-held' || reason === 'workspace-original-store-required'),
    reasons.join(','),
  );
  assert.equal(counts.assemblies, 1);
});
