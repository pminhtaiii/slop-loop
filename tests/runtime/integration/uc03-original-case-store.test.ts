/** Controlled checks of the one-real-case-per-provisioned-store rule in the UC-03 campaign runners. Zero real Docker effects. */
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { createControlledWorkspaceProvisioner, loadWorkspaceProvisioning, provisionWorkspace, type WorkspaceProvisioningCapability } from '../../../src/foundation/docker-workspace-provisioning.ts';
import { resolveRealTierAssembly, type RealTierAssembly, type RealTierDependencies, type RealTierResolution } from '../../../src/runtime/real-tier-assembly.ts';
import { assembleCase, bindOriginalStore, originalCaseReason, readyOrThrow } from '../support/uc03/original-case-store.ts';
import { resolveControlledRealTierAssembly } from '../support/controlled-real-tier-assembly.ts';
import { controlledDockerDependencies, createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { provisioningFixture } from '../support/uc03/provisioning-fixture.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';
import { runCaseStage } from './uc03-success-real-run-cases.ts';
import { runCampaign } from './uc03-success-real-run.ts';
import { runReviewCases } from './uc03-review-real-cases.ts';
import { prepareReviewFixtures } from './uc03-review-real-fixtures.ts';
import { runReviewCampaign } from './uc03-review-real-run.ts';
import { runSecurityStage } from './uc03-security-real-stage.ts';
import { collectCurrentC11 } from './uc03-security-real-c11-runner.ts';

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

test('the first case binds the original store: its fresh assembly resolves to exactly the selected store', async () => {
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

test('every later case is held: no assembly is built and no spawn or fetch happens', async () => {
  await withCapability(async capability => {
    const { counts, dependencies } = effects();
    await bindOriginalStore(capability);
    const assemble = (input: RealTierDependencies): RealTierResolution => {
      counts.assemblies += 1;
      return resolveControlledRealTierAssembly(input);
    };
    assert.equal(assembleCase(assemble, dependencies(capability)).status, 'assembly-ready');
    const effectsAfterFirst = { ...counts };
    for (const name of ['C02', 'C10', 'again']) {
      const held = assembleCase(assemble, { ...dependencies(capability), stateRoot: join(scan.OUTSIDE, name) });
      assert.deepEqual(held, { status: 'unavailable', reasonCode: 'workspace-original-case-held', path: '$.stateRoot' });
    }
    assert.deepEqual({ ...counts, stateRoots: [] }, { ...effectsAfterFirst, stateRoots: [] });
    // A later campaign binding the same capability cannot reclaim the store.
    await bindOriginalStore(capability);
    assert.equal(assembleCase(assemble, dependencies(capability)).status, 'unavailable');
    assert.equal(counts.assemblies, 1);
  });
});

test('a fresh assembly that does not resolve to the original store refuses and still consumes the one case', async () => {
  await withCapability(async (capability, store) => {
    const { counts, dependencies } = effects();
    await bindOriginalStore(capability);
    const mismatched = (input: RealTierDependencies): RealTierResolution => {
      counts.assemblies += 1;
      const built = resolveControlledRealTierAssembly({ ...input, stateRoot: join(scan.OUTSIDE, 'elsewhere') });
      assert.notEqual((built as RealTierAssembly).owners.store.baseDir, store);
      return built;
    };
    assert.deepEqual(assembleCase(mismatched, dependencies(capability)), { status: 'unavailable', reasonCode: 'workspace-original-store-required', path: '$.stateRoot' });
    assert.equal(assembleCase(mismatched, dependencies(capability)).status, 'unavailable');
    assert.equal(counts.assemblies, 1);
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

test('the success case stage records the first mismatched case store-required and every later case held with zero effects', async () => {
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
        { stage: 'case', outcome: 'not-run', reasonCode: 'workspace-original-case-held', caseId: 'C02', facts: { attempt: 1 } },
        { stage: 'case', outcome: 'not-run', reasonCode: 'c16-report-unavailable', caseId: 'C16', facts: { derivedFrom: 'C01' } },
        { stage: 'case', outcome: 'not-run', reasonCode: 'workspace-original-case-held', caseId: 'C10', facts: { attempt: 1 } },
      ],
    );
    assert.deepEqual({ spawns: counts.spawns, fetches: counts.fetches, assemblies: counts.assemblies }, { spawns: 0, fetches: 0, assemblies: 1 });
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

test('the claim is keyed by the verified store, so reloading the same issuance cannot reclaim it', async () => {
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
    assert.equal(assembleCase(assemble, dependencies(capability)).status, 'assembly-ready');
    assert.equal((assembleCase(assemble, dependencies(reloaded)) as { reasonCode: string }).reasonCode, 'workspace-original-case-held');
    assert.equal(counts.assemblies, 1);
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

test('the C11 collector carries a held or required reason instead of the generic separation code', async () => {
  await withCapability(async (capability, store) => {
    const { dependencies } = effects();
    await bindOriginalStore(capability);
    const base = { ...dependencies(capability), stateRoot: dirname(store) };
    const spawn = base.spawn;
    assert.ok(spawn);
    const withHost = { ...base, ...controlledDockerDependencies(spawn) };
    const initial = resolveControlledRealTierAssembly(withHost);
    assert.equal(initial.status, 'assembly-ready');
    await assert.rejects(
      collectCurrentC11(
        withHost,
        initial as RealTierAssembly,
        {
          caseIds: [],
          repositoryRoot: scan.REPO,
          pins: { contractVersion: 'x', revisions: {} } as never,
          identity: {},
          binding: { candidateSha: 'e'.repeat(40), profileDigest: 'p', endpointDigest: 'e', model: 'm' },
          campaignId: 'campaign-c11',
        },
        'controlled',
      ),
      /^Error: workspace-original-case-held$/u,
    );
  });
});

test('a controlled review campaign under a capability keeps its first observation and records the rest held', async () => {
  await withCapability(async (capability, store) => {
    const { counts } = effects();
    const catalog = await prepareReviewFixtures(join(scan.BASE, 'review-catalog'));
    const result = await runReviewCampaign({
      env: scan.envOf({ catalog: { path: catalog } }),
      repositoryRoot: scan.REPO,
      candidateSha: 'a'.repeat(40),
      evidenceDir: join(scan.BASE, 'review-evidence'),
      workspaceProvisioning: capability,
      stateRoot: dirname(store),
      ...controlledDockerDependencies(createVolumeSpawn().spawn),
      preflight: async () => ({ ok: true, dockerServerVersion: '27.0.1', imageId: computeCanonicalSha256('image') }),
      operators: { write: () => undefined, read: async () => 'approve' },
      fetch: async () => {
        counts.fetches += 1;
        const content = JSON.stringify({ status: 'accepted', findings: [] });
        return new Response(
          JSON.stringify({ id: `review-held-${counts.fetches}`, model: 'deepseek/deepseek-v4.1-flash', content: [{ type: 'text', text: content }], usage: { input_tokens: 10, output_tokens: 10 } }),
          {
            headers: { 'content-type': 'application/json' },
          },
        );
      },
    });
    assert.deepEqual(
      result.records.filter(record => record.stage === 'case').map(record => [record.caseId, record.outcome, record.reasonCode]),
      ['C14', 'C16', 'C10'].map(caseId => [caseId, 'not-run', 'workspace-original-case-held']),
    );
    const artifacts = (JSON.parse(result.output) as { caseArtifacts: readonly { caseId?: string }[] | Record<string, unknown> }).caseArtifacts;
    assert.ok(JSON.stringify(artifacts).includes('C14'), 'the first observation is retained as a C14 artifact');
    assert.equal(counts.fetches, 2, 'conformance and the one admitted review only');
  });
});
