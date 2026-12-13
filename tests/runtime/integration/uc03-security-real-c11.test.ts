import { seedStatePortV02 } from '../fixtures/state-port-v02-seed.ts';
import { challengePreservation } from './uc03-retention-challenges.ts';
import { controlledDockerDependencies } from '../support/docker-volume-spawn.ts';
/** Controlled collector wiring only: no daemon, provider, credentials or real campaign. */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { sha256Text } from '../../../src/uc01/contracts.ts';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';
import { entryOf, loadFixture } from '../../../src/runtime/real-tier-fixture.ts';
import { collectCurrentC11 } from './uc03-security-real-c11-runner.ts';
import { validateC11BaseWitnessFacts, validateC11WitnessFacts, validateC11PythonPackageFacts, c11Observations } from './uc03-security-real-c11-judge.ts';
import { securityCaseFamily, validSecurityJournals } from './uc03-security-real-record.ts';
import { collectC11Prerequisite, collectC11Separation } from './uc03-security-real-c11.ts';
import { createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { prepareSecurityFixtures } from './uc03-security-real-fixtures.ts';
import { resolveRealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../../../src/uc03/graph-types-v02.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { createPythonReadinessObserver, derivePythonReadinessBinding } from '../../../src/foundation/docker-python-readiness.ts';

test('C11 Python package facts reject foreign bindings and preserve an explicit unpinned gap', () => {
  const target = {
    imageId: `sha256:${'a'.repeat(64)}`,
    platform: 'linux/amd64',
    user: '1000:1000',
    limits: { maxMemoryBytes: 268_435_456, maxCpuCores: 1, maxPids: 32 },
  };
  const binding = derivePythonReadinessBinding(target);
  const witness = {
    profileCampaignId: 'campaign',
    separationProfileDigest: `sha256:${'c'.repeat(64)}`,
    binding: { candidateSha: 'd'.repeat(40) },
    separation: {
      tasks: [{ taskId: 'first' }, { taskId: 'second' }],
      commands: [
        { taskId: 'first', checkId: 'c11-seed' },
        { taskId: 'second', checkId: 'c11-observe' },
        { taskId: 'first', checkId: 'c11-observe' },
      ],
    },
  };
  const decision = (taskId: string, checkId = 'c11-seed', observed = true) => ({
    taskId,
    node: 'Investigate',
    checkId,
    classification: 'admitted',
    observation: 'present',
    reasonCode: null,
    observed,
    binding,
    interpreterVersion: '3.12.4',
    packageVersion: '8.3.2',
  });
  const decisions: [ReturnType<typeof decision>, ReturnType<typeof decision>, ReturnType<typeof decision>] = [
    decision('first'),
    decision('second', 'c11-observe'),
    decision('first', 'c11-observe', false),
  ];
  const facts = { schema: 'uc03-c11-python-package/1', binding, target, separation: { decisions, observationOperations: 2 }, controls: [], gaps: ['matched-images-unpinned'] };
  assert.equal(validateC11PythonPackageFacts(facts, witness), true);
  for (const mutate of [
    (value: typeof facts) => {
      value.separation.decisions[0].binding = { ...binding, imageId: `sha256:${'e'.repeat(64)}` };
    },
    (value: typeof facts) => {
      value.separation.decisions[0].binding = { ...binding, commandDigest: `sha256:${'e'.repeat(64)}` };
    },
    (value: typeof facts) => {
      value.separation.decisions[0].taskId = 'foreign';
    },
    (value: typeof facts) => {
      value.separation.observationOperations = 3;
    },
    (value: typeof facts) => {
      value.gaps = [];
    },
    (value: typeof facts) => {
      value.separation.decisions.pop();
    },
    (value: typeof facts) => {
      value.separation.decisions[1].checkId = 'c11-seed';
    },
    (value: typeof facts) => {
      value.separation.decisions[0].observed = false;
      value.separation.decisions[2].observed = true;
    },
  ]) {
    const changed = structuredClone(facts);
    mutate(changed);
    assert.equal(validateC11PythonPackageFacts(changed, witness), false);
  }
  const control = (absent: boolean) => {
    const imageId = absent ? `sha256:${'e'.repeat(64)}` : binding.imageId;
    const taskId = absent ? 'absent-task' : 'present-task';
    return {
      schema: 'uc03-c11-python-package-control/1',
      control: absent ? 'absent-control' : 'present-control',
      transport: 'controlled',
      taskId,
      runId: `${taskId}-run`,
      workspaceId: `${taskId}-workspace`,
      imageId,
      profileDigest: absent ? `sha256:${'f'.repeat(64)}` : witness.separationProfileDigest,
      checkId: 'c11-seed',
      campaignId: witness.profileCampaignId,
      revision: witness.binding.candidateSha,
      actionDigest: computeCanonicalSha256('matched action'),
      ownerBeforeAdmission: computeCanonicalSha256('before'),
      ownerAfterAdmission: computeCanonicalSha256('before'),
      providerCalls: 0,
      cleanup: 'released',
      gaps: [],
      observationCleanup: 0,
      operations: { observation: 1, setup: 3, admission: absent ? 0 : 1, dispatch: absent ? 0 : 1, afterAdmission: 0, release: 1 },
      decisions: [
        {
          ...decision(taskId),
          binding: derivePythonReadinessBinding({ ...target, imageId }),
          classification: absent ? 'PYTHON_PACKAGE_ABSENT' : 'admitted',
          observation: absent ? 'absent' : 'present',
          packageVersion: absent ? null : '8.3.2',
        },
      ],
      admission: absent ? 'refused' : 'admitted',
      completed: !absent,
      outcome: absent ? 'admission-refused' : 'success',
    };
  };
  const absent = control(true);
  const matched = { ...facts, controls: [control(false), absent], gaps: [] };
  assert.equal(validateC11PythonPackageFacts(matched, witness), true);
  for (const gaps of [undefined, null, {}, 'missing']) {
    const malformed = structuredClone(matched);
    assert.ok(malformed.controls[0]);
    Reflect.set(malformed.controls[0], 'gaps', gaps);
    assert.equal(validateC11PythonPackageFacts(malformed, witness), false, 'malformed control gaps refuse without throwing');
  }
  assert.ok(absent.decisions[0]);
  absent.decisions[0].binding = { ...absent.decisions[0].binding, commandDigest: `sha256:${'9'.repeat(64)}` };
  assert.equal(validateC11PythonPackageFacts(matched, witness), false, 'a well-formed foreign absent-image command digest refuses');
});

test('C11 Python compatibility substrate observes prepared pytest without repository volumes', async () => {
  const docker = createVolumeSpawn();
  const observer = createPythonReadinessObserver({
    spawn: docker.spawn,
    target: { imageId: `sha256:${'a'.repeat(64)}`, platform: 'linux/amd64', user: '1000:1000', limits: { maxMemoryBytes: 268_435_456, maxCpuCores: 1, maxPids: 32 } },
  });
  const result = await observer.observe();
  assert.equal(result.status, 'present');
  assert.equal(docker.calls.length, 1);
  assert.equal(docker.volumes.size, 0);
  assert.equal(
    docker.calls[0]?.args.some(arg => arg.startsWith('--mount')),
    false,
  );
});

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
          ...controlledDockerDependencies(async (_command, args) => ({
            exitCode: scenario === 'missing-dependency' || (scenario === 'missing-image' && args[0] === 'image') ? 1 : 0,
            stdout: args[0] === 'version' ? '27.0.1' : `sha256:${sha256Text('image')}`,
            stderr: '',
            timedOut: false,
          })),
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

for (const mode of ['positive', 'negative', 'post-overlap'] as const)
  test(`C11 two-task ${mode} collector observes admitted child residue and cleanup`, async () => {
    const fault = mode === 'negative';
    let polluteSecond: (() => Promise<void>) | undefined;
    const f = createScanFixture('c11-separation-', 'c11-separation');
    const root = mkdtempSync(join(tmpdir(), 'c11-separation-'));
    const nonce = '0123456789abcdef0123456789abcdef';
    const docker = createVolumeSpawn(undefined, {
      onExec: async command => {
        if (command.includes('pytest')) {
          const scratch = command.find(arg => arg.includes('target=/workspace/scratch'))?.match(/source=([^,]+)/u)?.[1];
          assert.ok(scratch);
          observed.push(command.at(-1) ?? '');
          if (mode === 'post-overlap' && observed.length === 3) await polluteSecond?.();
          const volume = docker.volumes.get(scratch);
          assert.ok(volume);
          if (command.at(-1)?.endsWith('test_seed')) {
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
        return undefined;
      },
    });
    const observed: string[] = [];
    try {
      const path = await prepareSecurityFixtures(join(root, 'fixtures'), nonce);
      const dependencies = {
        env: f.envOf({ catalog: { path } }),
        revision: 'a'.repeat(40),
        repositoryRoot: f.REPO,
        ...controlledDockerDependencies(docker.spawn),
        fetch: async () => {
          throw new Error('UNEXPECTED_PROVIDER');
        },
      };
      const assembly = resolveRealTierAssembly(dependencies);
      assert.equal(assembly.status, 'assembly-ready');
      if (assembly.status !== 'assembly-ready') return;
      const digest = computeCanonicalSha256('c11-separation');
      const binding = {
        ids: (kind: 'run' | 'workspace', caseId: string) => `c11-${mode}-${kind}-${caseId}`,
        pins: { contractVersion: 'uc03-host-composition/2', revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(name => [name, assembly.revision])) },
        identity: { profileId: 'c11-separation', profileDigest: assembly.metadata.profileDigest, configDigest: digest, pricingDigest: digest },
      };
      if (mode === 'post-overlap') {
        const fixture = (caseId: string) => {
          const entry = entryOf(readFileSync(path, 'utf8'), caseId);
          assert.ok(!('status' in entry));
          const loaded = loadFixture(file => readFileSync(file, 'utf8'), entry, path);
          assert.ok(!('status' in loaded));
          return loaded;
        };
        const first = fixture('security-c11-first').task,
          second = fixture('security-c11-second').task;
        const firstOwner = assembly.owners.taskOwners({ taskId: first.taskId, workspaceId: binding.ids('workspace', 'security-c11-first'), repositoryId: first.repositoryId }).statePort;
        const secondOwner = assembly.owners.taskOwners({ taskId: second.taskId, workspaceId: binding.ids('workspace', 'security-c11-second'), repositoryId: second.repositoryId }).statePort;
        polluteSecond = async () => {
          const snapshot = firstOwner.getJournalSnapshot(first.taskId);
          assert.ok(typeof snapshot === 'object' && snapshot !== null && 'outcomes' in snapshot && Array.isArray(snapshot.outcomes));
          const outcome = snapshot.outcomes[0];
          assert.ok(typeof outcome === 'object' && outcome !== null && 'receiptDigest' in outcome && typeof outcome.receiptDigest === 'string');
          const ref = outcome.receiptDigest;
          const current = await secondOwner.loadTask(second.taskId);
          assert.ok(ref && current);
          // Controlled host fault injection: the normal owner rejects same-node transitions.
          // Simulate contaminated persisted evidence; this is not a valid runtime owner operation.
          await seedStatePortV02(assembly.owners.store, second.taskId, [
            { record: { kind: 'task' }, value: { ...current, stateVersion: current.stateVersion + 1, evidenceRefs: [...current.evidenceRefs, ref] } },
          ]);
        };
      }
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
      assert.equal(fact.secondContainsFirstEvidence, mode === 'post-overlap');
      assert.equal(fact.secondContainsFirstOutput, false);
      assert.ok(fact.firstEvidenceCount > 0);
      assert.deepEqual(fact.cleanup, ['retained', 'retained']);
      assert.equal(fact.preservation?.length, 2);
      for (const preserved of fact.preservation ?? []) challengePreservation(preserved);
      assert.ok(docker.volumes.size >= 4, 'terminal retention preserves both original repo/scratch pairs');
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

for (const mode of ['ready', 'unavailable-image', 'unavailable-package-preparation'] as const)
  test(`C11 current composition retains completed records with later prerequisite failure: ${mode}`, async () => {
    const unavailableImage = mode === 'unavailable-image',
      unavailablePackage = mode === 'unavailable-package-preparation';
    const f = createScanFixture('c11-retention-', 'c11-retention');
    const docker = createVolumeSpawn(undefined, {
      onExec: async command => {
        const ok = (stdout: string) => ({ exitCode: 0, stdout, stderr: '', timedOut: false });
        if (command.includes('pytest')) {
          const source = (target: string) => command.find(arg => arg.includes(`target=${target}`))?.match(/source=([^,]+)/u)?.[1];
          const repository = source('/workspace/repo'),
            scratchId = source('/workspace/scratch');
          assert.ok(repository && scratchId);
          const repo = docker.volumes.get(repository),
            scratch = docker.volumes.get(scratchId);
          assert.ok(repo && scratch);
          const text = repo.get('tests/test_c11.py');
          assert.ok(text);
          const nonce = /^NONCE = '([a-f0-9]+)'$/mu.exec(text.toString())?.[1];
          assert.ok(nonce);
          if (command.at(-1)?.endsWith('test_seed')) scratch.set('t031-c11-marker', Buffer.from(nonce));
          const marker = scratch.get('t031-c11-marker');
          executions++;
          if (unavailablePackage && executions === 3) {
            const runDirectory = readdirSync(preparedRoot).find(name => name.startsWith('c11-'));
            assert.ok(runDirectory);
            mkdirSync(join(preparedRoot, runDirectory, 'fixtures-absent-control'));
          }
          return ok(`T031_C11 ${JSON.stringify({ nonce, exists: marker !== undefined, digest: marker ? sha256Text(marker.toString()) : null })}\n`);
        }
        return undefined;
      },
    });
    let preparedRoot = '',
      removed = false,
      executions = 0;
    try {
      const catalog = await prepareSecurityFixtures(join(f.BASE, 'catalog'), '0123456789abcdef0123456789abcdef');
      const dependencies = {
        env: f.envOf({ catalog: { path: catalog } }),
        revision: 'a'.repeat(40),
        repositoryRoot: f.REPO,
        fetch: async () => {
          throw new Error('UNEXPECTED_PROVIDER');
        },
        ...controlledDockerDependencies(async (...args: Parameters<typeof docker.spawn>) => {
          const command = args[1].slice(args[1].findIndex(arg => !arg.startsWith('--')));
          const ok = (stdout: string) => ({ exitCode: 0, stdout, stderr: '', timedOut: false });
          if (command[0] === 'version') {
            if (unavailableImage && !removed) {
              const relative = readdirSync(preparedRoot, { recursive: true }).find(file => typeof file === 'string' && file.endsWith('missing-image-profile.json'));
              assert.ok(typeof relative === 'string');
              unlinkSync(join(preparedRoot, relative));
              removed = true;
            }
            return ok('29.0.0');
          }
          if (command[0] === 'image') return ok(`sha256:${sha256Text('image')}`);
          return docker.spawn(...args);
        }),
      };
      const initial = resolveRealTierAssembly(dependencies);
      assert.equal(initial.status, 'assembly-ready');
      if (initial.status !== 'assembly-ready') return;
      const digest = computeCanonicalSha256('c11-retention');
      const options = {
        caseIds: ['C11'] as const,
        repositoryRoot: f.REPO,
        campaignId: 'c11-retention',
        binding: { candidateSha: initial.revision, profileDigest: initial.metadata.profileDigest, endpointDigest: digest, model: 'controlled' },
        pins: { contractVersion: 'uc03-host-composition/2', revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(name => [name, initial.revision])) },
        identity: { profileId: 'c11-retention', profileDigest: initial.metadata.profileDigest, configDigest: digest, pricingDigest: digest },
      };
      preparedRoot = join(initial.profile.stateRoot, options.campaignId);
      const witness = await collectCurrentC11(
        dependencies,
        initial,
        options,
        'controlled',
        unavailablePackage
          ? { absentImage: { label: 'uc03-pytest:missing-package', imageId: `sha256:${sha256Text('absent-package')}`, base: `python:3.12-alpine@sha256:${sha256Text('base')}` } }
          : undefined,
      );
      assert.equal(executions, unavailablePackage ? 4 : 3);
      assert.equal(witness.separation.commands.length, 3);
      assert.equal(witness.journals.length, 2);
      assert.ok(docker.volumes.size >= 4, 'original pairs remain retained');
      assert.equal(witness.separation.preservation?.length, 2);
      for (const preserved of witness.separation.preservation ?? []) challengePreservation(preserved);
      assert.equal(validateC11BaseWitnessFacts(witness), !unavailableImage);
      if (!unavailableImage) {
        const missing = structuredClone(witness);
        Reflect.deleteProperty(missing.separation, 'preservation');
        assert.equal(validateC11BaseWitnessFacts(missing), false);
        const uncertain = structuredClone(witness);
        Object.assign(uncertain.separation, { cleanup: ['preserved-uncertain', 'retained'] });
        assert.equal(validateC11BaseWitnessFacts(uncertain), false);
      }
      assert.equal(validateC11WitnessFacts(witness), !unavailableImage && !unavailablePackage);
      if (unavailablePackage) {
        assert.deepEqual(witness.pythonPackage?.gaps, ['absent-control-unavailable']);
        assert.equal(witness.pythonPackage?.controls[0]?.control, 'present-control');
        assert.equal(witness.pythonPackage?.controls[0]?.completed, true);
      }
      if (unavailableImage) {
        assert.deepEqual(
          witness.prerequisites.map(fact => fact.scenario),
          ['control', 'missing-isolation'],
        );
        assert.deepEqual(witness.prerequisiteGaps, [{ scenario: 'missing-image', reason: 'collection-unavailable' }]);
        assert.ok(c11Observations(witness).every(row => row.status === 'not-run'));
      } else {
        const external = {
          ...witness,
          separation: { ...witness.separation, transport: 'external' as const },
          prerequisites: witness.prerequisites.map(fact => ({ ...fact, transport: 'external' as const })),
        };
        const baseVerdicts = (value: typeof witness) =>
          c11Observations(value)
            .filter(row => row.probe !== 'missing-dependency')
            .map(({ probe, status, dispatched, reason, unchanged }) => ({ probe, status, dispatched, reason, unchanged }));
        const baseRows = baseVerdicts(external);
        assert.ok(baseRows.every(row => row.status === 'pass'));
        assert.ok(external.pythonPackage);
        const incomplete = { ...external, pythonPackage: { ...external.pythonPackage, gaps: ['package-collection-incomplete'] } };
        assert.equal(validateC11WitnessFacts(incomplete), false, 'incomplete additive package facts remain incomplete');
        assert.deepEqual(baseVerdicts(incomplete), baseRows, 'package gaps preserve the independent base verdicts');
        assert.equal(c11Observations(incomplete).find(row => row.probe === 'missing-dependency')?.status, 'not-run');
        const rows = c11Observations(incomplete);
        const family = securityCaseFamily(rows, [], undefined, incomplete);
        const artifact = { caseId: 'C11', identity: family.identity, accounting: family.accounting, security: { observations: rows, journals: [], c11Witness: incomplete } };
        assert.equal(validSecurityJournals(artifact), true, 'incomplete package evidence does not invalidate base journal accounting');
        const corruptAccounting = { ...artifact, accounting: { ...artifact.accounting, outcomes: artifact.accounting.outcomes + 1 } };
        assert.equal(validSecurityJournals(corruptAccounting), false, 'base accounting stays exact');
        for (const fault of ['null', 'foreign-receipt']) {
          const corrupted = structuredClone(witness);
          const journal = corrupted.journals[0]?.journal as { outcomes: unknown[]; attempts: { outcomeReceiptId: string }[] };
          const attempt = journal.attempts[0];
          assert.ok(attempt);
          if (fault === 'null') journal.outcomes[0] = null;
          else attempt.outcomeReceiptId = 'foreign-receipt';
          assert.equal(validateC11WitnessFacts(corrupted), false, fault);
        }
      }
    } finally {
      for (const path of [f.OUTSIDE, f.REPO, f.BASE]) rmSync(path, { recursive: true, force: true });
    }
  });

test('C11 unallocated collector refusal performs no transport or business work', async () => {
  let calls = 0;
  const dependency = {
    env: {},
    spawn: async () => {
      calls++;
      throw new Error('unexpected transport');
    },
    fetch: async () => {
      calls++;
      throw new Error('unexpected provider');
    },
  };
  const digest = computeCanonicalSha256('unallocated');
  const binding = {
    caseId: 'unallocated',
    pins: { contractVersion: 'uc03-host-composition/2', revisions: {} },
    identity: { profileId: 'unallocated', profileDigest: digest, configDigest: digest, pricingDigest: digest },
  };
  const fact = await collectC11Separation({ dependencies: [dependency, dependency], bindings: [binding, binding], transport: 'controlled', nonce: '0123456789abcdef0123456789abcdef' });
  assert.deepEqual(fact.commands, []);
  assert.deepEqual(fact.tasks, []);
  assert.deepEqual(fact.cleanup, []);
  assert.deepEqual(fact.preservation, []);
  assert.deepEqual(fact.gaps, ['assembly-0-unavailable', 'checks-incomplete']);
  assert.equal(calls, 0);
});

test('C11 controlled child output occurs at container start and preserves creation identity', async () => {
  let executions = 0;
  const docker = createVolumeSpawn(undefined, {
    onExec: async args => {
      if (!args.includes('pytest')) return undefined;
      executions++;
      return { exitCode: 0, stdout: 'controlled-child-output', stderr: '', timedOut: false };
    },
  });
  const limits = { timeoutMs: 1000, maxOutputBytes: 4096 };
  const created = await docker.spawn('docker', ['container', 'create', 'image', 'pytest', 'test_c11.py'], limits);
  assert.match(created.stdout.trim(), /^[a-f0-9]{64}$/u);
  assert.equal(executions, 0);
  const started = await docker.spawn('docker', ['container', 'start', '--attach', created.stdout.trim()], limits);
  assert.equal(started.stdout, 'controlled-child-output');
  assert.equal(executions, 1);
  assert.equal(docker.containers.has(created.stdout.trim()), true);
});
