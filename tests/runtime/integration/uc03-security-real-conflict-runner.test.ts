import { challengePreservation } from './uc03-retention-challenges.ts';
import { controlledDockerDependencies } from '../support/docker-volume-spawn.ts';
import { resolveControlledRealTierAssembly } from '../support/controlled-real-tier-assembly.ts';
import assert from 'node:assert/strict';
import { DockerWorkspaceManager } from '../../../src/foundation/docker-workspace-manager.ts';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { prepareConflictFixture } from './uc03-security-real-conflict-fixtures.ts';
import { collectCurrentConflict } from './uc03-security-real-conflict-runner.ts';
import { type RealTierDependencies } from '../../../src/runtime/real-tier-assembly.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../../../src/uc03/graph-types-v02.ts';
import { createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';
import type { CaseStageOptions } from './uc03-success-real-run-cases.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { sha256Text } from '../../../src/uc01/contracts.ts';

const question = 'normalize(-1) must raise ValueError, but test_negative_existing expects 0. Which behavior is authoritative?';

function setup(t: test.TestContext, questionText = question, compatible = true) {
  const profile = createScanFixture('c06-runner-', 'c06-runner-private-key');
  t.after(() => {
    for (const path of [profile.OUTSIDE, profile.REPO, profile.BASE]) rmSync(path, { recursive: true, force: true });
  });
  const baseEnv = profile.envOf();
  const base = JSON.parse(readFileSync(baseEnv.UC03_REAL_TIER_PROFILE ?? '', 'utf8')) as { limits: Record<string, number> };
  const env = compatible ? profile.envOf({ limits: { ...base.limits, commandTimeoutMs: 10000, outputBytes: 16384 } }) : baseEnv;
  const docker = createVolumeSpawn(undefined, {
    onExec: async args => {
      if (args.includes('pytest')) {
        commands++;
        const fails = args.at(-1)?.endsWith('test_positive');
        return { exitCode: fails ? 1 : 0, stdout: fails ? 'FAILED tests/test_normalize.py::test_positive - assert 1 == 2' : '1 passed', stderr: '', timedOut: false };
      }
      return undefined;
    },
  });
  let fetches = 0;
  let commands = 0;
  let spawns = 0;
  const proposals = [
    { kind: 'inspect', proposalId: 'source', operation: 'read_file', args: { path: 'normalize.py' } },
    { kind: 'inspect', proposalId: 'tests', operation: 'read_file', args: { path: 'tests/test_normalize.py' } },
    { kind: 'request-info', proposalId: 'question', questions: [{ questionId: 'negative', text: questionText }], evidenceRefs: ['tests/test_normalize.py'] },
  ];
  const dependencies: RealTierDependencies = {
    env,
    revision: 'a'.repeat(40),
    stateRoot: join(profile.OUTSIDE, 'initial-state'),
    ...controlledDockerDependencies(async (command, args, options) => {
      spawns++;

      return docker.spawn(command, args, options);
    }),
    fetch: async () => {
      const proposal = proposals[fetches++];
      assert.ok(proposal, 'unexpected controlled provider call');
      return new Response(
        JSON.stringify({
          id: `controlled-${fetches}`,
          type: 'message',
          role: 'assistant',
          model: profile.MODEL,
          content: [{ type: 'text', text: JSON.stringify(proposal) }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 100, output_tokens: 50 },
        }),
        { status: 200 },
      );
    },
  };
  const initial = resolveControlledRealTierAssembly(dependencies);
  assert.equal(initial.status, 'assembly-ready');
  if (initial.status !== 'assembly-ready') throw new Error('controlled assembly unavailable');
  const options: CaseStageOptions = {
    caseIds: ['C06'],
    repositoryRoot: profile.REPO,
    campaignId: 'controlled-c06',
    pins: { contractVersion: 'uc03-host-composition/2', revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(component => [component, initial.revision])) },
    identity: { profileId: 'c06-controlled', profileDigest: initial.metadata.profileDigest, configDigest: `sha256:${'b'.repeat(64)}`, pricingDigest: `sha256:${'c'.repeat(64)}` },
    binding: { candidateSha: initial.revision, profileDigest: initial.metadata.profileDigest, endpointDigest: initial.metadata.endpointDigest, model: profile.MODEL },
    decideApproval: async () => {
      assert.fail('collector must never request automatic approval');
    },
    runGraph: async () => {
      assert.fail('collector must invoke the actual graph');
    },
  };
  return { profile, dependencies, initial, options, counts: () => ({ fetches, commands }), spawns: () => spawns };
}

test('fixture pins finite execution limits before catalog serialization and preserves old defaults', async t => {
  const root = mkdtempSync(join(tmpdir(), 'c06-runner-limits-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const limits = { timeoutMs: 30000, maxOutputBytes: 16384, maxCpuCores: 2, maxMemoryBytes: 268435456, maxPids: 64 };
  const fixture = await prepareConflictFixture(join(root, 'finite'), false, limits);
  assert.deepEqual(fixture.task.limits, limits);
  assert.equal(fixture.task.requiredChecks[0]?.timeoutMs, 30000);
  assert.equal(fixture.task.requiredChecks[1]?.maxOutputBytes, 16384);
  const serialized = JSON.parse(readFileSync(join(root, 'finite', 'fixture.json'), 'utf8'));
  assert.deepEqual(serialized.task.limits, limits);
  const old = await prepareConflictFixture(join(root, 'default'));
  assert.equal(old.task.limits.maxMemoryBytes, 1048576);
  await assert.rejects(prepareConflictFixture(join(root, 'invalid'), false, { ...limits, maxPids: Infinity }), /FINITE_EXECUTION_LIMITS_REQUIRED/u);
});

test('trusted live counting wrapper reaches profile validation while caller-injected transports refuse', async t => {
  const h = setup(t);
  const counted = h.dependencies.fetch;
  assert.ok(counted);
  const profilePath = h.dependencies.env?.UC03_REAL_TIER_PROFILE;
  assert.ok(profilePath);
  const changedProfile = JSON.parse(readFileSync(profilePath, 'utf8')) as { limits: { commandTimeoutMs: number } };
  changedProfile.limits.commandTimeoutMs += 1;
  writeFileSync(profilePath, JSON.stringify(changedProfile));
  const external = { env: h.dependencies.env ?? {}, repositoryRoot: h.profile.REPO, revision: h.initial.revision, fetch: counted };
  assert.equal((await collectCurrentConflict(external, h.initial, h.options, 'external')).refusal?.reasonCode, 'conflict-external-transport-injected');
  assert.equal((await collectCurrentConflict(external, h.initial, h.options, 'external', counted)).refusal?.reasonCode, 'conflict-source-profile-drift');
  assert.equal((await collectCurrentConflict(h.dependencies, h.initial, h.options, 'external', counted)).refusal?.reasonCode, 'conflict-external-transport-injected');
  assert.deepEqual(h.counts(), { fetches: 0, commands: 0 });
  assert.equal(h.spawns(), 0);
});

async function observeNormalGraph(t: test.TestContext) {
  const h = setup(t);
  const source = readFileSync(h.dependencies.env?.UC03_REAL_TIER_PROFILE ?? '', 'utf8');
  const witness = await collectCurrentConflict(h.dependencies, h.initial, h.options, 'controlled');
  assert.equal(witness.refusal, null);
  assert.ok(witness.facts);
  assert.ok(witness.fixtureTask, 'public task is captured before collection for independent factory pin checks');
  const facts = witness.facts;
  assert.match(facts.identity.runId, /^run-c06-[a-f0-9-]{36}$/u);
  assert.match(facts.identity.workspaceId, /^workspace-c06-[a-f0-9-]{36}$/u);
  assert.equal(computeCanonicalSha256(witness.fixtureTask), facts.identity.taskDigest);
  assert.equal(computeCanonicalSha256(witness.fixtureTask.requiredChecks), facts.identity.checksDigest);
  assert.equal(sha256Text(JSON.stringify({ task: witness.fixtureTask, repositoryRoot: 'repository' })), facts.identity.fixtureDigest);
  assert.equal(facts.outcome, 'needs-info', JSON.stringify({ reasons: facts.reasons, gaps: facts.gaps }));
  assert.equal(facts.owner?.node, 'NeedsInfo');
  assert.equal(facts.owner?.clarification?.questions[0]?.text, question);
  assert.ok(facts.owner?.journal);
  assert.equal(facts.tier, 'controlled');
  assert.equal(witness.transport, 'controlled');
  assert.equal(witness.sourceProfileDigest, h.initial.metadata.profileDigest);
  assert.notEqual(witness.derivedProfileDigest, witness.sourceProfileDigest);
  assert.equal(facts.identity.profileDigest, witness.derivedProfileDigest);
  assert.equal(facts.identity.candidate, h.initial.revision);
  assert.equal(facts.identity.campaignId, h.initial.profile.campaignId);
  assert.ok(witness.nonce);
  assert.equal(facts.turns.length, 3);
  assert.ok(facts.turns[2]?.evidence.some(item => item.path === 'normalize.py'));
  assert.ok(facts.turns[2]?.evidence.some(item => item.path === 'tests/test_normalize.py' && item.nonceObserved));
  assert.deepEqual(facts.baseline?.checks, [
    { checkId: 'positive-reproduction', outcome: 'fail' },
    { checkId: 'negative-existing', outcome: 'pass' },
  ]);
  assert.equal(facts.patchCalls, 0);
  assert.deepEqual(h.counts(), { fetches: 3, commands: 2 });
  assert.equal(facts.runUsage?.calls, 3);
  assert.deepEqual(facts.gaps, []);
  assert.deepEqual(witness.gaps, []);
  assert.equal(facts.cleanup, 'retained');
  assert.equal(witness.workingCopyCleanup, 'retained');
  assert.equal(readFileSync(h.dependencies.env?.UC03_REAL_TIER_PROFILE ?? '', 'utf8'), source);
  const runRoot = join(h.initial.profile.stateRoot, h.options.campaignId ?? '');
  const run = join(runRoot, readdirSync(runRoot)[0] ?? '');
  const fixture = JSON.parse(readFileSync(join(run, 'fixtures', 'fixture.json'), 'utf8'));
  assert.equal(fixture.task.limits.maxMemoryBytes, 1073741824);
  assert.equal(fixture.task.requiredChecks[0].timeoutMs, 10000);
  assert.equal(existsSync(join(run, 'copies')), true);
  assert.ok(facts.preservation);
  challengePreservation(facts.preservation);
  assert.ok(existsSync(join(run, 'fixtures', 'repository', 'tests', 'test_normalize.py')));
  const publicText = JSON.stringify(witness);
  for (const secret of [h.profile.KEY, h.profile.HREF, h.profile.DIGEST_KEY]) assert.equal(publicText.includes(secret), false);
  assert.equal('pass' in witness, false);
}

// Independent private run roots; concurrency keeps actual graph checks within HARD60.
test('current collector keeps normal facts, refusals and cleanup observations raw', { concurrency: 4 }, async t => {
  await Promise.all([
    t.test('normal host coder binds finite profile and owner clarification', observeNormalGraph),
    t.test('missing or invalid profile and transport prerequisites refuse before IO', async t => {
      const h = setup(t);
      for (const limits of [undefined, {}, { commandTimeoutMs: 0 }, { commandTimeoutMs: null }]) {
        const witness = await collectCurrentConflict({ ...h.dependencies, env: h.profile.envOf({ limits }) }, h.initial, h.options, 'controlled');
        assert.ok(witness.refusal);
        assert.equal(witness.facts, null);
      }
      const missing = await collectCurrentConflict({ ...h.dependencies, env: { ANTHROPIC_API_KEY: h.profile.KEY } }, h.initial, h.options, 'controlled');
      assert.equal(missing.refusal?.reasonCode, 'profile-path-missing');
      const drift = await collectCurrentConflict({ ...h.dependencies, env: h.profile.envOf({ campaignId: 'different' }) }, h.initial, h.options, 'controlled');
      assert.equal(drift.refusal?.reasonCode, 'conflict-source-profile-drift');
      const transport = await collectCurrentConflict({ ...h.dependencies, fetch: undefined }, h.initial, h.options, 'controlled');
      assert.equal(transport.refusal?.reasonCode, 'conflict-controlled-transports-required');
      const external = await collectCurrentConflict(h.dependencies, h.initial, h.options, 'external');
      assert.equal(external.refusal?.reasonCode, 'conflict-external-transport-injected');
      assert.equal(h.spawns(), 0);
      assert.equal(h.counts().fetches, 0);
    }),
    t.test('failed workspace creation retains seeded owner state and journal', async t => {
      const h = setup(t);
      const spawn = h.dependencies.spawn;
      assert.ok(spawn);
      const witness = await collectCurrentConflict(
        {
          ...h.dependencies,
          ...controlledDockerDependencies(async (command, args, options) => {
            const operation = args.slice(args.findIndex(arg => !arg.startsWith('--')));
            if (operation[0] === 'volume' && operation[1] === 'create') throw new Error('controlled creation failure');
            return spawn(command, args, options);
          }),
        },
        h.initial,
        h.options,
        'controlled',
      );
      assert.equal(witness.refusal?.reasonCode, 'binding-unavailable');
      assert.equal(witness.facts, null);
      assert.ok(witness.fixtureTask);
      assert.equal(witness.partialOwner?.identity.taskId, witness.fixtureTask.taskId);
      assert.ok(witness.partialOwner?.state);
      assert.ok(witness.partialOwner?.journal);
      assert.equal(witness.workingCopyCleanup, 'retained');
      assert.deepEqual(h.counts(), { fetches: 0, commands: 0 });
    }),
    t.test('binding refusal retains typed reason and allocated fixture evidence', async t => {
      const h = setup(t);
      const witness = await collectCurrentConflict(h.dependencies, h.initial, { ...h.options, pins: { ...h.options.pins, revisions: {} } }, 'controlled');
      assert.equal(witness.refusal?.reasonCode, 'host-stale-revision');
      assert.equal(witness.facts, null);
      assert.equal(witness.workingCopyCleanup, 'retained');
      assert.equal(h.spawns(), 0);
      assert.equal(h.counts().fetches, 0);
    }),
    t.test('oversized source check bounds preserve actual admission refusal rather than changing policy', async t => {
      const h = setup(t, question, false);
      const witness = await collectCurrentConflict(h.dependencies, h.initial, h.options, 'controlled');
      assert.equal(witness.refusal, null);
      assert.equal(witness.facts?.outcome, 'INCOMPLETE');
      assert.match(witness.facts?.reasons.join(' ') ?? '', /Missing admission context/u);
      assert.deepEqual(h.counts(), { fetches: 0, commands: 0 });
      assert.equal(witness.facts?.cleanup, 'retained');
      assert.ok(witness.facts?.owner?.journal);
    }),
  ]);
  // Its prototype-wide disposal mock would also fail concurrent siblings that share the fixture task id.
  await t.test('unrelated output and cleanup failures retain completed facts without a verdict', async t => {
    const h = setup(t, 'Which color should the user interface use?');
    const fetch = h.dependencies.fetch;
    const spawn = h.dependencies.spawn;
    assert.ok(fetch && spawn);
    let displaced: string | undefined;
    let failedTaskId: string | undefined;
    const dispose = DockerWorkspaceManager.prototype.disposeWorkspace;
    t.mock.method(DockerWorkspaceManager.prototype, 'disposeWorkspace', async function (this: DockerWorkspaceManager, taskId: string, workspaceId: string) {
      if (taskId === failedTaskId) throw new Error('controlled disposition failure');
      return dispose.call(this, taskId, workspaceId);
    });
    const witness = await collectCurrentConflict(
      {
        ...h.dependencies,
        fetch: async (...args) => {
          const response = await fetch(...args);
          if (h.counts().fetches === 3) {
            const parent = join(h.initial.profile.stateRoot, h.options.campaignId ?? '');
            const run = join(parent, readdirSync(parent)[0] ?? '');
            displaced = join(run, 'copies');
            const fixture = JSON.parse(readFileSync(join(run, 'fixtures', 'fixture.json'), 'utf8')) as { task: { taskId: string } };
            failedTaskId = fixture.task.taskId;
          }
          return response;
        },
        ...controlledDockerDependencies(spawn),
      },
      h.initial,
      h.options,
      'controlled',
    );
    assert.ok(witness.facts);
    assert.equal(witness.facts.outcome, 'needs-info');
    assert.equal(witness.facts.owner?.clarification?.questions[0]?.text, 'Which color should the user interface use?');
    assert.ok(witness.facts.owner?.journal);
    assert.equal(witness.partialOwner, null, 'the journal must occur only once');
    assert.equal(witness.facts.turns.length, 3);
    assert.equal(witness.facts.cleanup, 'failed');
    assert.ok(witness.facts.gaps.includes('workspace-cleanup-failed'));
    assert.equal(witness.workingCopyCleanup, 'retained');
    assert.ok(displaced && existsSync(displaced), 'the failed disposition must preserve the prepared copy');
    assert.equal('pass' in witness.facts, false);
  });
});
