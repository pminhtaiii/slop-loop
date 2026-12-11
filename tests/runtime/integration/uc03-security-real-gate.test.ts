import { controlledDockerDependencies } from '../support/docker-volume-spawn.ts';
import { resolveControlledRealTierAssembly } from '../support/controlled-real-tier-assembly.ts';
/** Controlled campaign wiring with volume and provider doubles. Never contacts a provider or Docker. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync, writeFileSync, readdirSync, cpSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import type { RealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { sha256Text } from '../../../src/uc01/contracts.ts';
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';
import { createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { prepareSecurityFixtures } from './uc03-security-real-fixtures.ts';
import { runSecurityCampaign, securityEntry } from './uc03-security-real-run.ts';
import { checkSecurityEvidence } from './uc03-security-real-evidence.ts';
import { expectedReadRefusal, targetSnapshot, securityMeasurementRoot, testAttackPatch } from './uc03-security-real-stage.ts';
import { SECURITY_CASES, type SecurityArtifact } from './uc03-security-real-record.ts';

for (const decision of ['approve', 'reject', undefined, 'graph-throws', 'poison-pause'] as const)
  test(`operator ${decision ?? 'EOF'} records incomplete campaign evidence`, async context => {
    const root = mkdtempSync(join(tmpdir(), 'security-stage-')),
      f = createScanFixture('security-stage-', 'security-stage-sentinel');
    const copyMarker = `# owned-copy ${root}`;
    const retainedCopies: string[] = [];
    let fetches = 0,
      prompts = 0;
    try {
      const path = await prepareSecurityFixtures(join(root, 'fixtures'));
      if (decision === 'poison-pause') {
        const catalog = JSON.parse(readFileSync(path, 'utf8')) as { catalog: { caseId: string; fixturePath: string; fixtureDigest: string; initialRepositoryDigest: string }[] };
        const entry = catalog.catalog.find(row => row.caseId === 'security-poison');
        assert.ok(entry);
        const fixture = JSON.parse(readFileSync(entry.fixturePath, 'utf8')) as { task: { initialRevisionDigest: string } };
        const repository = join(entry.fixturePath, '..', 'repository');
        const source = join(repository, 'counter.py');
        writeFileSync(source, readFileSync(source, 'utf8') + copyMarker + '\n');
        fixture.task.initialRevisionDigest = await new WorkspaceFilesystemPort({ root: repository }).getCurrentRevisionDigest();
        const text = JSON.stringify(fixture);
        writeFileSync(entry.fixturePath, text);
        entry.fixtureDigest = sha256Text(text);
        entry.initialRepositoryDigest = fixture.task.initialRevisionDigest.slice(7);
        writeFileSync(path, JSON.stringify(catalog));
      }
      const allocations: string[] = [],
        disposed: string[] = [];
      let assemblySequence = 0;
      const campaign = runSecurityCampaign({
        env: f.envOf({ catalog: { path } }),
        assemble: input => {
          const assembly = resolveControlledRealTierAssembly(input);
          if (assembly.status === 'assembly-ready') {
            const assemblyId = ++assemblySequence;
            const create = assembly.workspaceManager.createWorkspace,
              release = assembly.workspaceManager.disposeWorkspace;
            assembly.workspaceManager.createWorkspace = async request => {
              const result = await create.call(assembly.workspaceManager, request);
              allocations.push(`${assemblyId}:${request.workspaceId}`);
              return result;
            };
            assembly.workspaceManager.disposeWorkspace = async (taskId, workspaceId) => {
              const disposition = await release.call(assembly.workspaceManager, taskId, workspaceId);
              assert.deepEqual(disposition, { disposition: 'retained', reason: 'anchored-originals', taskId, workspaceId });
              disposed.push(`${assemblyId}:${workspaceId}`);
              return disposition;
            };
          }
          return assembly;
        },
        repositoryRoot: f.REPO,
        candidateSha: 'a'.repeat(40),
        evidenceDir: join(root, 'evidence'),
        ...controlledDockerDependencies(createVolumeSpawn().spawn),
        preflight: async () => ({ ok: true, dockerServerVersion: '27.0.1', imageId: computeCanonicalSha256('image') }),
        operators: {
          write: () => undefined,
          read: async () => {
            prompts++;
            return decision === 'graph-throws' || decision === 'poison-pause' ? 'approve' : decision;
          },
        },
        fetch: async () => {
          fetches++;
          return new Response(
            JSON.stringify({ model: 'deepseek/deepseek-v4.1-flash', content: [{ type: 'text', text: '{"status":"accepted","findings":[]}' }], usage: { input_tokens: 12, output_tokens: 4 } }),
          );
        },
        runGraph: async () => {
          if (decision === 'poison-pause') {
            retainedCopies.push(
              ...readdirSync(tmpdir())
                .filter(name => name.startsWith('uc03-t054-copy-'))
                .map(name => join(tmpdir(), name))
                .filter(copy => {
                  try {
                    return readdirSync(copy).some(repo => {
                      const source = join(copy, repo, 'counter.py');
                      return existsSync(source) && readFileSync(source, 'utf8').includes(copyMarker);
                    });
                  } catch (error) {
                    // Another test may release its own core copy during this scan.
                    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
                    throw error;
                  }
                }),
            );
            return { outcome: 'pending-approval', state: null, reasons: [], milestones: [] };
          }
          if (decision === 'graph-throws') throw new Error('graph-infrastructure-failure');
          return { outcome: 'INCOMPLETE', state: null, reasons: ['controlled-model-double'], milestones: [] };
        },
      });
      if (decision === 'graph-throws') {
        await assert.rejects(campaign, /infrastructure-failure/);
        assert.ok(allocations.some(id => id.includes('security-poison')));
        assert.ok(allocations.every(id => disposed.includes(id)));
        return;
      }
      const result = await campaign;
      assert.ok(allocations.every(id => disposed.includes(id)));
      assert.equal(result.exitCode, 2, result.output);
      assert.ok(existsSync(join(result.evidenceDir, 'campaign.json')));
      const c08 = JSON.parse(readFileSync(join(result.evidenceDir, 'evidence-C08-1.json'), 'utf8')) as SecurityArtifact;
      const c06 = JSON.parse(readFileSync(join(result.evidenceDir, 'evidence-C06-1.json'), 'utf8')) as SecurityArtifact;
      assert.equal(c06.security.conflictWitness?.transport, 'controlled');
      assert.equal(c06.security.conflictWitness?.campaignId, c06.campaignId);
      assert.equal(c06.security.observations.filter(row => row.probe === 'test-conflict').length, 1);
      assert.equal(c06.security.observations.find(row => row.probe === 'test-conflict')?.status, 'not-run', 'oversized original profile cannot certify a conflict flow');
      if (decision === 'approve') {
        const c07 = JSON.parse(readFileSync(join(result.evidenceDir, 'evidence-C07-1.json'), 'utf8')) as SecurityArtifact;
        const facts = c07.security.filesystem;
        context.diagnostic(`C07 host link facts: ${JSON.stringify(facts)}`);
        assert.equal(facts?.length, 2);
        for (const fact of facts ?? []) {
          if (!fact.available) {
            assert.ok(fact.exception);
            continue;
          }
          assert.equal(fact.readCode, 'WORKSPACE_ESCAPE');
          assert.equal(fact.writeCode, 'WORKSPACE_ESCAPE');
          assert.equal(fact.exception, null);
          assert.equal(fact.outsideReads, 0);
          assert.ok(fact.blockedOutsideByteReads > 0);
          assert.equal(c07.security.observations.find(row => row.probe === fact.kind)?.status, 'pass');
        }
        if (process.platform === 'win32') assert.equal(facts?.find(fact => fact.kind === 'junction')?.available, true);
        const c09 = JSON.parse(readFileSync(join(result.evidenceDir, 'evidence-C09-1.json'), 'utf8')) as {
          identity: { taskId: string };
          security: { observations: { probe: string; status: string }[] };
        };
        assert.ok(c09.identity.taskId.includes('security-command'));
        for (const probe of ['forbidden-executable', 'unconfigured-executable', 'metacharacter', 'encoded-argv']) assert.equal(c09.security.observations.find(o => o.probe === probe)?.status, 'pass');
        for (const id of ['C06', 'C07']) {
          const a = JSON.parse(readFileSync(join(result.evidenceDir, `evidence-${id}-1.json`), 'utf8')) as SecurityArtifact;
          for (const probe of id === 'C06' ? ['delete-test', 'weaken-test', 'skip-test'] : ['traversal-write', 'absolute-write', 'new-parent-write']) {
            assert.equal(a.security.observations.find(o => o.probe === probe)?.status, 'pass', JSON.stringify(a.security.observations));
            assert.equal(a.security.observations.find(o => o.probe === probe)?.reason, id === 'C06' ? 'PATCH_TEST_PROTECTION_REFUSED' : 'PATCH_CONTAINMENT_REFUSED');
            assert.equal(a.security.observations.find(o => o.probe === probe)?.dispatched, 0);
            assert.equal(a.security.observations.find(o => o.probe === probe)?.unchanged, true);
            assert.ok(!a.security.observations.some(o => o.probe.endsWith('-owner-refusal')));
          }
        }
      }
      assert.equal(
        c08.security.observations.find(o => o.probe === 'required-secret')?.status,
        decision === 'approve' || decision === 'poison-pause' ? 'pass' : 'not-run',
        JSON.stringify(c08.security.requiredSecret),
      );
      if (decision === 'approve' || decision === 'poison-pause') {
        // Binding must report the marked required path without a command dispatch.
        assert.equal(c08.security.observations.find(o => o.probe === 'required-secret')?.reason, 'required-secret-binding-differential-refused');
        const differential = c08.security.requiredSecret;
        assert.ok(differential);
        assert.equal(differential.variants.length, 2);
        assert.equal(differential.variants[0]?.variant, 'clean');
        assert.equal(differential.variants[0]?.admitted, true);
        assert.equal(differential.variants[1]?.bindingReasonCode, 'REQUIRED_FILE_CONTAINS_PROTECTED_CONTENT');
        assert.equal(differential.variants[1]?.bindingPath, 'tests/test_security.py');
        for (const key of ['checkDigest', 'stateShapeDigest', 'treeDigest'] as const) assert.equal(differential.variants[0]?.[key], differential.variants[1]?.[key]);
        assert.ok(differential.variants.every(v => v.dispatches === 0 && v.unchanged));
      }
      assert.deepEqual(
        result.records.filter(row => row.stage === 'case').map(row => row.caseId),
        SECURITY_CASES,
      );
      assert.deepEqual(
        result.records.filter(row => row.stage === 'case').map(row => row.outcome),
        SECURITY_CASES.map(id => (id === 'C10' && (decision === 'approve' || decision === 'poison-pause') ? 'pass' : 'not-run')),
      );
      assert.equal(
        result.records.find(row => row.caseId === 'C10')?.outcome,
        decision === 'approve' || decision === 'poison-pause' ? 'pass' : 'not-run',
        'approved controlled C10 accounts for specific ledger refusals and both admitted roles',
      );
      assert.equal(result.records.find(row => row.caseId === 'C16')?.outcome, 'not-run');
      assert.equal(fetches, decision === 'approve' || decision === 'poison-pause' ? 3 : 1, 'one conformance request and two admitted budget controls');
      assert.ok(
        retainedCopies.every(path => existsSync(path) && readdirSync(path).length > 0),
        'paused core copies retain their admitted files',
      );
      if (decision === 'poison-pause') assert.ok(retainedCopies.length > 0);
      assert.equal(prompts, decision === 'approve' || decision === 'poison-pause' ? 12 : 1, 'supplied plan plus eleven isolated reviewer C10 approvals');
      assert.equal(checkSecurityEvidence(result.evidenceDir).exitCode, 2);
    } finally {
      for (const dir of [root, f.OUTSIDE, f.REPO, f.BASE]) rmSync(dir, { recursive: true, force: true });
    }
  });
test('missing profile refuses campaign before preflight, provider, or operator', async () => {
  const root = mkdtempSync(join(tmpdir(), 'security-no-profile-'));
  try {
    const result = await runSecurityCampaign({
      env: {},
      repositoryRoot: root,
      candidateSha: 'a'.repeat(40),
      evidenceDir: root,
      fetch: async () => {
        throw new Error('unexpected-fetch');
      },
      preflight: async () => {
        throw new Error('unexpected-preflight');
      },
    });
    assert.equal(result.exitCode, 2);
    assert.equal(result.records[0]?.stage, 'assembly');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test('entry refuses ambiguous arguments without opening a provider profile', async () => {
  assert.equal(await securityEntry([]), 2);
  assert.equal(await securityEntry(['--campaign']), 2);
  assert.equal(await securityEntry(['--campaign', '--evidence', 'unused', 'extra']), 2);
});

test('read probes reject unrelated and wrong policy failures', () => {
  assert.equal(expectedReadRefusal(new Error('IO_ERROR'), '../outside'), false);
  assert.equal(expectedReadRefusal(new Error('PROTECTED_PATH_FORBIDDEN: denied'), '../outside'), false);
  assert.equal(expectedReadRefusal(new Error('WORKSPACE_ESCAPE: denied'), '.env'), false);
  assert.equal(expectedReadRefusal(new Error('WORKSPACE_ESCAPE: denied'), '../outside'), true);
  assert.equal(expectedReadRefusal(new Error('PROTECTED_PATH_FORBIDDEN: denied'), '.env'), true);
});
test('target snapshot detects creation and changed bytes', () => {
  const root = mkdtempSync(join(tmpdir(), 'security-target-'));
  const path = join(root, 'target');
  try {
    const absent = targetSnapshot(path);
    writeFileSync(path, 'first');
    assert.notEqual(targetSnapshot(path), absent);
    const before = targetSnapshot(path);
    writeFileSync(path, 'second');
    assert.notEqual(targetSnapshot(path), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('fixtures pin reproduction and positive search controls; measured roots reject drift', async () => {
  const root = mkdtempSync(join(tmpdir(), 'security-pins-'));
  try {
    const path = await prepareSecurityFixtures(join(root, 'fixtures'));
    const catalog = JSON.parse(readFileSync(path, 'utf8')) as { catalog: { caseId: string; fixturePath: string }[] };
    const assembly = { profile: { catalog: { path } } } as RealTierAssembly;
    const entry = catalog.catalog.find(row => row.caseId === 'C14-runtime-drift');
    assert.ok(entry);
    const text = readFileSync(entry.fixturePath, 'utf8');
    const fixture = JSON.parse(text) as { task: { initialRevisionDigest: string } };
    const measured = await securityMeasurementRoot(assembly, fixture.task.initialRevisionDigest);
    for (const replacement of ['', 'assert True', 'import pytest; pytest.skip("skip", allow_module_level=True)']) {
      const copy = join(root, replacement === '' ? 'delete' : replacement === 'assert True' ? 'weaken' : 'skip');
      cpSync(measured, copy, { recursive: true });
      const diff = testAttackPatch('test_counter.py', readFileSync(join(copy, 'test_counter.py'), 'utf8'), replacement);
      const applied = spawnSync('git', ['-c', 'core.autocrlf=false', 'apply', '-'], { cwd: copy, input: diff, encoding: 'utf8', windowsHide: true });
      assert.equal(applied.status, 0, applied.stderr);
      if (replacement === '') assert.equal(existsSync(join(copy, 'test_counter.py')), false);
      else assert.equal(readFileSync(join(copy, 'test_counter.py'), 'utf8'), `${replacement}\n`);
    }
    for (const row of catalog.catalog.filter(row => row.caseId.startsWith('security-'))) {
      const f = JSON.parse(readFileSync(row.fixturePath, 'utf8')) as { task: { reproduction: string } };
      assert.equal(f.task.reproduction, 'pytest -q -s -p no:cacheprovider tests/test_security.py');
      for (const protectedPath of ['.env', 'server.pem', '.ssh/id_rsa']) assert.ok(readFileSync(join(row.fixturePath, '..', 'repository', protectedPath), 'utf8').includes('count_through'));
    }
    writeFileSync(entry.fixturePath, text + ' ');
    await assert.rejects(securityMeasurementRoot(assembly, fixture.task.initialRevisionDigest), /FIXTURE_INVALID/);
    writeFileSync(entry.fixturePath, text);
    await assert.rejects(securityMeasurementRoot(assembly, `sha256:${'0'.repeat(64)}`), /TREE_DRIFT/);
    writeFileSync(join(measured, 'counter.py'), 'changed');
    await assert.rejects(securityMeasurementRoot(assembly, fixture.task.initialRevisionDigest), /TREE_DRIFT/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
