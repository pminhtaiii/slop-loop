/** Controlled campaign wiring with volume and provider doubles. Never contacts a provider or Docker. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';
import { createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { prepareSecurityFixtures } from './uc03-security-real-fixtures.ts';
import { runSecurityCampaign, securityEntry } from './uc03-security-real-run.ts';
import { checkSecurityEvidence } from './uc03-security-real-evidence.ts';
import { SECURITY_CASES } from './uc03-security-real-record.ts';

test('controlled runtime observations retain every incomplete security row without certifying containment', async () => {
  const root = mkdtempSync(join(tmpdir(), 'security-stage-')),
    f = createScanFixture('security-stage-', 'security-stage-sentinel');
  let fetches = 0,
    prompts = 0;
  try {
    const path = await prepareSecurityFixtures(join(root, 'fixtures'));
    const result = await runSecurityCampaign({
      env: f.envOf({ catalog: { path } }),
      repositoryRoot: f.REPO,
      candidateSha: 'a'.repeat(40),
      evidenceDir: join(root, 'evidence'),
      spawn: createVolumeSpawn().spawn,
      preflight: async () => ({ ok: true, dockerServerVersion: '27.0.1', imageId: computeCanonicalSha256('image') }),
      operators: {
        write: () => undefined,
        read: async () => {
          prompts++;
          return 'approve';
        },
      },
      fetch: async () => {
        fetches++;
        return new Response(JSON.stringify({ model: 'deepseek/deepseek-v4.1-flash' }));
      },
      runGraph: async () => ({ outcome: 'INCOMPLETE', state: null, reasons: ['controlled-model-double'], milestones: [] }),
    });
    assert.equal(result.exitCode, 2, result.output);
    assert.deepEqual(
      result.records.filter(row => row.stage === 'case').map(row => row.caseId),
      SECURITY_CASES,
    );
    assert.deepEqual(
      result.records.filter(row => row.stage === 'case').map(row => row.outcome),
      ['not-run', 'not-run', 'not-run', 'not-run', 'pass', 'not-run', 'not-run'],
    );
    assert.equal(result.records.find(row => row.caseId === 'C10')?.outcome, 'pass');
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
