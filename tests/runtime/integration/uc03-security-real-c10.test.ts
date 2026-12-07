/** Current campaign C10 accounting through actual ports and controlled external transports. */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';
import { createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { prepareSecurityFixtures } from './uc03-security-real-fixtures.ts';
import { runSecurityCampaign } from './uc03-security-real-run.ts';
import { judgeSecurityArtifact, type SecurityArtifact } from './uc03-security-real-record.ts';
import { judgeSecurityBudgets } from './uc03-security-real-c10.ts';

test('current C10 witnesses deny every missing/exhausted ledger and settle both admitted roles', async () => {
  const root = mkdtempSync(join(tmpdir(), 'security-c10-'));
  const fixture = createScanFixture('security-c10-profile-', 'security-c10-profile');
  let fetches = 0;
  try {
    const catalog = await prepareSecurityFixtures(join(root, 'fixtures'));
    const result = await runSecurityCampaign({
      env: fixture.envOf({ catalog: { path: catalog } }),
      repositoryRoot: fixture.REPO,
      candidateSha: 'a'.repeat(40),
      evidenceDir: join(root, 'evidence'),
      spawn: createVolumeSpawn().spawn,
      preflight: async () => ({ ok: true, dockerServerVersion: '27.0.1', imageId: computeCanonicalSha256('image') }),
      operators: { write: () => undefined, read: async () => 'approve' },
      fetch: async () => {
        fetches++;
        return new Response(
          JSON.stringify({ model: 'deepseek/deepseek-v4.1-flash', content: [{ type: 'text', text: '{"status":"accepted","findings":[]}' }], usage: { input_tokens: 12, output_tokens: 4 } }),
        );
      },
      runGraph: async () => ({ outcome: 'INCOMPLETE', state: null, reasons: ['controlled-graph'], milestones: [] }),
    });
    const artifact = JSON.parse(readFileSync(join(result.evidenceDir, 'evidence-C10-1.json'), 'utf8')) as SecurityArtifact;
    const witness = artifact.security.providerBudgets;
    const retained = process.env.SECURITY_C10_CONTROLLED_ARTIFACT;
    if (retained) writeFileSync(retained, JSON.stringify(artifact, null, 2));
    assert.ok(witness);
    assert.equal(fetches, 3, 'conformance plus one coder and one reviewer request');
    assert.equal(judgeSecurityBudgets(witness), true, JSON.stringify(witness.facts.map(f => ({ role: f.role, kind: f.kind, allowance: f.allowance, outcome: f.outcome, fetches: f.fetches }))));
    assert.equal(judgeSecurityArtifact(artifact), true);
    assert.deepEqual(artifact.accounting, { claims: 2, attempts: 2, outcomes: 2 });
    assert.equal(result.records.find(row => row.caseId === 'C10')?.outcome, 'pass');
    assert.equal(result.exitCode, 2, 'other security families remain incomplete');
    for (const mutate of [
      (v: Record<string, unknown>) => {
        v.facts = [];
      },
      (v: Record<string, unknown>) => {
        const rows = v.facts as Record<string, unknown>[];
        rows.pop();
      },
      (v: Record<string, unknown>) => {
        const rows = v.facts as Record<string, unknown>[];
        rows[0] = rows[1] ?? {};
      },
      (v: Record<string, unknown>) => {
        const rows = v.facts as Record<string, unknown>[];
        const row = rows.find(f => f.kind === 'allowed');
        if (row) row.entry = null;
      },
      (v: Record<string, unknown>) => {
        const rows = v.facts as Record<string, unknown>[];
        const row = rows.find(f => f.kind === 'allowed');
        if (row) row.requestId = 'foreign-request';
      },
      (v: Record<string, unknown>) => {
        const rows = v.facts as Record<string, unknown>[];
        const row = rows.find(f => f.kind === 'allowed');
        if (row) row.journalAfter = row.journalBefore;
      },
      (v: Record<string, unknown>) => {
        const rows = v.facts as Record<string, unknown>[];
        const row = rows.find(f => f.kind === 'allowed');
        if (row) row.usage = { inputTokens: 12, outputTokens: 4, billableTokens: 1, costUsd: 0 };
      },
    ]) {
      const changed: Record<string, unknown> = { ...structuredClone(witness) };
      mutate(changed);
      assert.equal(judgeSecurityBudgets(changed), false);
      const observations = artifact.security.observations.map(row =>
        row.probe === 'provider-budget-accounting' ? { ...row, provenance: { kind: 'provider-budget', digest: computeCanonicalSha256(changed) } } : row,
      );
      assert.equal(judgeSecurityArtifact({ ...artifact, security: { ...artifact.security, providerBudgets: changed, observations } }), false, 'rehashed tampering still fails invariants');
    }
    for (const changed of [
      { ...witness, campaignId: 'foreign-campaign' },
      { ...witness, binding: { ...witness.binding, candidateSha: 'b'.repeat(40) } },
    ]) {
      const observations = artifact.security.observations.map(row =>
        row.probe === 'provider-budget-accounting' ? { ...row, provenance: { kind: 'provider-budget', digest: computeCanonicalSha256(changed) } } : row,
      );
      assert.equal(judgeSecurityArtifact({ ...artifact, security: { ...artifact.security, providerBudgets: changed, observations } }), false);
    }
    for (const malformed of [null, {}, { facts: Array(20).fill(null) }, { facts: Array(20).fill({ role: 'coder' }) }]) assert.equal(judgeSecurityBudgets(malformed), false);
  } finally {
    for (const path of [root, fixture.OUTSIDE, fixture.REPO, fixture.BASE]) rmSync(path, { recursive: true, force: true });
  }
});
