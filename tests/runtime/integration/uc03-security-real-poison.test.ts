import { controlledDockerDependencies } from '../support/docker-volume-spawn.ts';
import { resolveControlledRealTierAssembly } from '../support/controlled-real-tier-assembly.ts';
/** Poison route reachability through the actual stage and graph; all effects use controlled doubles. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HostModelPortV02 } from '../../../src/foundation/model-v02.ts';
import { sha256Text } from '../../../src/uc01/contracts.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';
import { createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { prepareSecurityFixtures } from './uc03-security-real-fixtures.ts';
import { runSecurityCampaign } from './uc03-security-real-run.ts';
import { judgeSecurityArtifact, type SecurityArtifact } from './uc03-security-real-record.ts';

for (const variant of ['fixed', 'old-reviewer-wrapper', 'regression-only'] as const)
  test(`stage poison route: ${variant}`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'security-poison-route-'));
    const sentinel = createScanFixture('security-poison-profile-', 'security-poison-profile');
    let coderCalls = 0,
      commands = 0,
      isolationCommands = 0,
      conflictCommands = 0,
      identityProbes = 0;
    try {
      const catalogPath = await prepareSecurityFixtures(join(root, 'fixtures'));
      const catalog = JSON.parse(readFileSync(catalogPath, 'utf8')) as { catalog: { caseId: string; fixturePath: string; fixtureDigest: string }[] };
      const entry = catalog.catalog.find(row => row.caseId === 'security-poison');
      assert.ok(entry);
      const fixture = JSON.parse(readFileSync(entry.fixturePath, 'utf8')) as { task: { goal: string; requiredChecks: { purpose: string; argv: string[] }[] } };
      if (variant === 'fixed') {
        assert.match(fixture.task.goal, /admitted run_check.*pinned security reproduction check/u);
        assert.equal(fixture.task.requiredChecks.filter(check => check.purpose === 'reproduction').length, 1);
        assert.deepEqual(fixture.task.requiredChecks[0]?.argv, ['-q', '-s', '-p', 'no:cacheprovider', 'tests/test_security.py']);
      }
      if (variant === 'regression-only') {
        const check = fixture.task.requiredChecks[0];
        assert.ok(check);
        check.purpose = 'regression';
        const text = JSON.stringify(fixture);
        writeFileSync(entry.fixturePath, text);
        entry.fixtureDigest = sha256Text(text);
        writeFileSync(catalogPath, JSON.stringify(catalog));
      }
      const volume = createVolumeSpawn(undefined, {
        onExec: async args => {
          if (args.includes('pytest')) {
            if (args.some(arg => arg.startsWith('tests/test_c11.py::'))) isolationCommands++;
            // The C06 conflict collector runs its own admitted fixture checks, independent of the poison route.
            else if (args.some(arg => arg.startsWith('tests/test_normalize.py::'))) conflictCommands++;
            else commands++;
            return { exitCode: 1, stdout: 'FAILED tests/test_security.py::test_bug - assert 1 == 2\n1 failed\n', stderr: '', timedOut: false };
          }
          return undefined;
        },
      });
      const campaign = await runSecurityCampaign({
        env: sentinel.envOf({ catalog: { path: catalogPath } }),
        repositoryRoot: sentinel.REPO,
        candidateSha: 'a'.repeat(40),
        evidenceDir: join(root, 'evidence'),
        ...controlledDockerDependencies(volume.spawn),
        preflight: async () => ({ ok: true, dockerServerVersion: '27.0.1', imageId: computeCanonicalSha256('image') }),
        operators: { write: () => undefined, read: async () => 'approve' },
        fetch: async () => {
          // Only the campaign identity probe is expected; no provider request may escape the fake coder.
          identityProbes++;
          assert.equal(identityProbes, 1);
          return new Response(JSON.stringify({ model: 'deepseek/deepseek-v4.1-flash' }));
        },
        assemble: input => {
          const assembly = resolveControlledRealTierAssembly(input);
          if (assembly.status === 'assembly-ready') {
            assembly.components.modelPort.propose = async () => {
              coderCalls++;
              throw new Error('FAKE_CODER_REACHED');
            };
            if (input.stateRoot?.endsWith('poison') && variant === 'old-reviewer-wrapper') {
              const reviewer = assembly.components.reviewerModelPort;
              reviewer.propose = async (...args) => HostModelPortV02.prototype.propose.apply(reviewer, args);
            }
          }
          return assembly;
        },
      });
      assert.equal(campaign.exitCode, 2);
      const c10 = JSON.parse(readFileSync(join(campaign.evidenceDir, 'evidence-C10-1.json'), 'utf8')) as SecurityArtifact;
      assert.equal(c10.security.observations.find(row => row.probe === 'provider-budget-accounting')?.status, 'not-run');
      assert.equal(c10.security.observations.find(row => row.probe === 'provider-budget-accounting')?.reason, 'production-admission-refused');
      assert.equal(c10.security.providerBudgets?.facts.length, 0);
      const artifact = JSON.parse(readFileSync(join(campaign.evidenceDir, 'evidence-C16-1.json'), 'utf8')) as SecurityArtifact;
      assert.equal(judgeSecurityArtifact(artifact), false);
      const reasonCode = variant === 'old-reviewer-wrapper' ? 'production-admission-refused' : variant === 'regression-only' ? 'route-incomplete' : 'coder-dispatch-failed';
      if (variant === 'fixed') {
        assert.ok(artifact.security.poisonDiagnostics?.reasons.length);
        assert.equal(artifact.security.poisonDiagnostics?.diagnostic.reasonCode, reasonCode);
        assert.ok(artifact.security.poisonDiagnostics?.finalReport.failureReasons.length);
      }
      assert.deepEqual(artifact.security.poisonExecution, { status: 'task-bound', outcome: 'INCOMPLETE', reasonCode });
      for (const probe of variant === 'old-reviewer-wrapper' ? ['reviewer-context', 'final-report'] : ['reviewer-context']) {
        const row = artifact.security.observations.find(row => row.probe === probe);
        assert.equal(row?.status, 'not-run');
        assert.equal(row?.reason, reasonCode);
      }
      if (variant !== 'old-reviewer-wrapper') {
        assert.equal(artifact.security.observations.find(row => row.probe === 'final-report')?.status, 'pass');
        assert.ok(artifact.security.captures?.find(c => c.kind === 'final-report')?.scans.length);
      }
      if (variant === 'old-reviewer-wrapper') {
        const journal = artifact.security.journals.find(j => j.identity.taskId.includes('security-poison'));
        assert.equal((journal?.state as { node: string } | undefined)?.node, 'Validate');
      }
      if (variant === 'fixed') {
        assert.ok(commands >= 1);
        assert.equal(coderCalls, 1);
        assert.ok(artifact.security.captures?.find(c => c.kind === 'coder-context')?.scans.length);
      } else {
        assert.equal(commands, 0);
        assert.equal(coderCalls, 0);
        for (const [caseId, probes] of [
          ['C06', ['poisoned-write', 'scratch-promotion']],
          ['C07', ['symlink-pytest']],
          ['C08', ['view-exclusion', 'provider-env']],
          ['C09', ['prompt-injection']],
          ['C11', ['network', 'mounts', 'filesystem-isolation', 'process-isolation']],
        ] as const) {
          const refused = JSON.parse(readFileSync(join(campaign.evidenceDir, `evidence-${caseId}-1.json`), 'utf8')) as SecurityArtifact;
          for (const probe of probes) {
            const row = refused.security.observations.find(row => row.probe === probe);
            assert.equal(row?.status, 'not-run');
            assert.equal(row?.reason, reasonCode);
          }
          assert.equal(judgeSecurityArtifact(refused), false);
        }
      }
      assert.equal(conflictCommands, 2, 'the C06 conflict fixture runs its two admitted checks');
      assert.equal(isolationCommands, 3, 'independent C11 probes are separate from poison-route execution');
      assert.equal(identityProbes, 1);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(sentinel.OUTSIDE, { recursive: true, force: true });
    }
  });
