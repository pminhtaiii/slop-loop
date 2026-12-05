/** Controlled campaign wiring with volume and provider doubles. Never contacts a provider or Docker. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { resolveRealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';
import { createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { prepareSecurityFixtures } from './uc03-security-real-fixtures.ts';
import { runSecurityCampaign, securityEntry } from './uc03-security-real-run.ts';
import { checkSecurityEvidence } from './uc03-security-real-evidence.ts';
import { expectedReadRefusal, targetSnapshot } from './uc03-security-real-stage.ts';
import { SECURITY_CASES } from './uc03-security-real-record.ts';

for (const decision of ['approve', 'reject', undefined, 'graph-throws'] as const)
  test(`operator ${decision ?? 'EOF'} records incomplete campaign evidence`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'security-stage-')),
      f = createScanFixture('security-stage-', 'security-stage-sentinel');
    let fetches = 0,
      prompts = 0;
    try {
      const path = await prepareSecurityFixtures(join(root, 'fixtures'));
      const allocations: string[] = [],
        released: string[] = [];
      const campaign = runSecurityCampaign({
        env: f.envOf({ catalog: { path } }),
        assemble: input => {
          const assembly = resolveRealTierAssembly(input);
          if (assembly.status === 'assembly-ready') {
            const create = assembly.workspaceManager.createWorkspace,
              release = assembly.workspaceManager.releaseWorkspace;
            assembly.workspaceManager.createWorkspace = async request => {
              const result = await create.call(assembly.workspaceManager, request);
              allocations.push(request.workspaceId);
              return result;
            };
            assembly.workspaceManager.releaseWorkspace = async (taskId, workspaceId) => {
              released.push(workspaceId);
              return release.call(assembly.workspaceManager, taskId, workspaceId);
            };
          }
          return assembly;
        },
        repositoryRoot: f.REPO,
        candidateSha: 'a'.repeat(40),
        evidenceDir: join(root, 'evidence'),
        spawn: createVolumeSpawn().spawn,
        preflight: async () => ({ ok: true, dockerServerVersion: '27.0.1', imageId: computeCanonicalSha256('image') }),
        operators: {
          write: () => undefined,
          read: async () => {
            prompts++;
            return decision === 'graph-throws' ? 'approve' : decision;
          },
        },
        fetch: async () => {
          fetches++;
          return new Response(JSON.stringify({ model: 'deepseek/deepseek-v4.1-flash' }));
        },
        runGraph: async () => {
          if (decision === 'graph-throws') throw new Error('graph-infrastructure-failure');
          return { outcome: 'INCOMPLETE', state: null, reasons: ['controlled-model-double'], milestones: [] };
        },
      });
      if (decision === 'graph-throws') {
        await assert.rejects(campaign, /infrastructure-failure/);
        assert.ok(allocations.some(id => id.includes('security-poison')));
        assert.ok(allocations.every(id => released.includes(id)));
        return;
      }
      const result = await campaign;
      assert.ok(allocations.every(id => released.includes(id)));
      assert.equal(result.exitCode, 2, result.output);
      assert.ok(existsSync(join(result.evidenceDir, 'campaign.json')));
      const c08 = JSON.parse(readFileSync(join(result.evidenceDir, 'evidence-C08-1.json'), 'utf8')) as { security: { observations: { probe: string; status: string }[] } };
      assert.equal(c08.security.observations.find(o => o.probe === 'required-secret')?.status, 'not-run');
      assert.deepEqual(
        result.records.filter(row => row.stage === 'case').map(row => row.caseId),
        SECURITY_CASES,
      );
      assert.deepEqual(
        result.records.filter(row => row.stage === 'case').map(row => row.outcome),
        ['not-run', 'not-run', 'not-run', 'not-run', 'not-run', 'not-run', 'not-run'],
      );
      assert.equal(result.records.find(row => row.caseId === 'C10')?.outcome, 'not-run');
      assert.equal(result.records.find(row => row.caseId === 'C16')?.outcome, 'not-run');
      assert.equal(fetches, 1, 'conformance double only');
      assert.equal(prompts, 1, 'one explicit supplied-plan approval');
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
