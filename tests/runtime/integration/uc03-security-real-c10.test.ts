import { controlledDockerDependencies } from '../support/docker-volume-spawn.ts';
import { resolveControlledRealTierAssembly } from '../support/controlled-real-tier-assembly.ts';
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
import { judgeSecurityBudgets, securityBudgetControlTaskId, validateSecurityBudgetFacts, type SecurityBudgetWitness } from './uc03-security-real-c10.ts';

for (const cleanupFailure of [false, true])
  test(cleanupFailure ? 'C10 declined approval preserves cleanup failures' : 'C10 approval refusal retains measured facts and continues the poison stage', async () => {
    const root = mkdtempSync(join(tmpdir(), 'security-c10-refusal-'));
    const fixture = createScanFixture('security-c10-refusal-', 'security-c10-refusal');
    let prompts = 0;
    let graphCalls = 0;
    const cleanup: (() => Promise<unknown>)[] = [];
    try {
      const catalog = await prepareSecurityFixtures(join(root, 'fixtures'));
      const campaign = runSecurityCampaign({
        env: fixture.envOf({ catalog: { path: catalog } }),
        assemble: input => {
          const assembly = resolveControlledRealTierAssembly(input);
          if (cleanupFailure && assembly.status === 'assembly-ready' && input.stateRoot?.endsWith('c10-reviewer-tokens-absent')) {
            const release = assembly.workspaceManager.disposeWorkspace;
            assembly.workspaceManager.disposeWorkspace = async (taskId, workspaceId) => {
              cleanup.push(() => release.call(assembly.workspaceManager, taskId, workspaceId));
              throw new Error('controlled-c10-release-failure');
            };
          }
          return assembly;
        },
        repositoryRoot: fixture.REPO,
        candidateSha: 'a'.repeat(40),
        evidenceDir: join(root, 'evidence'),
        ...controlledDockerDependencies(createVolumeSpawn().spawn),
        preflight: async () => ({ ok: true, dockerServerVersion: '27.0.1', imageId: computeCanonicalSha256('image') }),
        operators: { write: () => undefined, read: async () => (++prompts === 2 ? 'reject' : 'approve') },
        fetch: async () =>
          new Response(
            JSON.stringify({ model: 'deepseek/deepseek-v4.1-flash', content: [{ type: 'text', text: '{"status":"accepted","findings":[]}' }], usage: { input_tokens: 12, output_tokens: 4 } }),
          ),
        runGraph: async () => {
          graphCalls++;
          return { outcome: 'INCOMPLETE', state: null, reasons: ['controlled-graph'], milestones: [] };
        },
      });
      if (cleanupFailure) {
        await assert.rejects(campaign, error => error instanceof AggregateError && error.errors.some(e => e instanceof Error && e.message === 'controlled-c10-release-failure'));
        return;
      }
      const result = await campaign;
      assert.equal(graphCalls, 1, 'poison reaches its independent approval and graph');
      const artifact = JSON.parse(readFileSync(join(result.evidenceDir, 'evidence-C10-1.json'), 'utf8')) as SecurityArtifact;
      assert.equal(artifact.security.providerBudgets?.facts.length, 9, 'retain the measured coder refusals and admitted control');
      assert.equal(result.records.find(row => row.caseId === 'C10')?.outcome, 'not-run');
      assert.equal(result.exitCode, 2);
    } finally {
      for (const release of cleanup) await release();
      for (const path of [root, fixture.OUTSIDE, fixture.REPO, fixture.BASE]) rmSync(path, { recursive: true, force: true });
    }
  });

test('current C10 observes missing and exhausted causes and settles both admitted roles', async () => {
  const root = mkdtempSync(join(tmpdir(), 'security-c10-'));
  const fixture = createScanFixture('security-c10-profile-', 'security-c10-profile');
  let fetches = 0;
  const activeWorkspaces = new Map<string, { assembly: object; name: string }>();
  let overlappingWorkspace = false;
  let overlapContext = '';
  try {
    const catalog = await prepareSecurityFixtures(join(root, 'fixtures'));
    const result = await runSecurityCampaign({
      env: fixture.envOf({ catalog: { path: catalog } }),
      assemble: input => {
        const assembly = resolveControlledRealTierAssembly(input);
        if (assembly.status === 'assembly-ready') {
          const name = input.stateRoot?.split(/[\\/]/u).at(-1) ?? 'initial';
          const create = assembly.workspaceManager.createWorkspace;
          const release = assembly.workspaceManager.disposeWorkspace;
          assembly.workspaceManager.createWorkspace = async request => {
            const active = activeWorkspaces.get(request.workspaceId);
            overlappingWorkspace ||= active !== undefined && active.assembly !== assembly;
            if (overlappingWorkspace) overlapContext = `${request.workspaceId}: ${active?.name} -> ${name}`;
            assert.equal(active === undefined || active.assembly === assembly, true, 'reviewer probes must not share an active Docker workspace');
            const workspace = await create.call(assembly.workspaceManager, request);
            activeWorkspaces.set(request.workspaceId, { assembly, name });
            return workspace;
          };
          assembly.workspaceManager.disposeWorkspace = async (taskId, workspaceId) => {
            const disposition = await release.call(assembly.workspaceManager, taskId, workspaceId);
            if (disposition.disposition === 'released' && activeWorkspaces.get(workspaceId)?.assembly === assembly) activeWorkspaces.delete(workspaceId);
            return disposition;
          };
        }
        return assembly;
      },
      repositoryRoot: fixture.REPO,
      candidateSha: 'a'.repeat(40),
      evidenceDir: join(root, 'evidence'),
      ...controlledDockerDependencies(createVolumeSpawn().spawn),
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
    assert.equal(validateSecurityBudgetFacts(witness), true, JSON.stringify(witness.facts.map(f => ({ role: f.role, kind: f.kind, allowance: f.allowance, outcome: f.outcome, fetches: f.fetches }))));
    assert.equal(judgeSecurityBudgets(witness), true, 'every reviewer denial has an observed specific resolver cause');
    // Every control ran under its own fresh identity, derived from one fixture identity, so one provisioned store can hold all twenty.
    for (const key of ['taskId', 'runId', 'workspaceId'] as const) assert.equal(new Set(witness.facts.map(f => f.identity[key])).size, 20, `every control has its own ${key}`);
    const base = witness.facts.find(f => f.role === 'coder' && f.kind === 'allowed')?.identity.taskId.replace(/-c10-coder-allowed-allowed$/u, '');
    assert.ok(base);
    for (const f of witness.facts) assert.equal(f.identity.taskId, securityBudgetControlTaskId(base, f.role, f.kind, f.allowance));
    for (const f of witness.facts) assert.equal(f.before.taskId, f.identity.taskId, 'each control is seeded under its own task identity');
    assert.equal(judgeSecurityArtifact(artifact), true);
    assert.deepEqual(artifact.accounting, { claims: 2, attempts: 2, outcomes: 2 });
    assert.equal(result.records.find(row => row.caseId === 'C10')?.outcome, 'pass');
    const exhausted = witness.facts.filter(f => f.role === 'reviewer' && f.allowance === 'exhausted');
    assert.equal(exhausted.length, 5);
    for (const fact of exhausted) {
      const expected =
        fact.kind === 'tokens' || fact.kind === 'run-tokens'
          ? 'token-budget-unavailable'
          : fact.kind === 'cost' || fact.kind === 'run-cost'
            ? 'cost-budget-unavailable'
            : 'reviewer-iteration-unavailable';
      assert.equal(fact.admissionRefusal, expected);
    }
    const absent = witness.facts.filter(f => f.role === 'reviewer' && f.allowance === 'absent');
    assert.equal(absent.length, 5);
    const missingReasons = {
      tokens: 'task-token-ledger-missing',
      'run-tokens': 'run-token-ledger-missing',
      cost: 'task-cost-ledger-missing',
      'run-cost': 'run-cost-ledger-missing',
      iteration: 'reviewer-iteration-ledger-missing',
    };
    for (const fact of absent) {
      assert.notEqual(fact.kind, 'allowed');
      assert.equal(fact.outcome, 'admission-unavailable');
      assert.equal(fact.admissionRefusal, missingReasons[fact.kind as keyof typeof missingReasons]);
      assert.equal(fact.reviewerFailure, null);
      const neutral: SecurityBudgetWitness = structuredClone(witness);
      const neutralFact = neutral.facts.find(f => f.role === 'reviewer' && f.allowance === 'absent' && f.kind === fact.kind);
      assert.ok(neutralFact);
      Object.assign(neutralFact, { outcome: 'invalid', requestId: `neutral-${fact.kind}`, admissionRefusal: null, reviewerFailure: 'provider-claim-denied' });
      assert.equal(validateSecurityBudgetFacts(neutral), true);
      assert.equal(judgeSecurityBudgets(neutral), false, 'a neutral owner denial still proves no missing-ledger cause');
      for (const refusal of ['token-budget-unavailable', 'run-cost-ledger-missing']) {
        if (refusal === fact.admissionRefusal) continue;
        const wrong: SecurityBudgetWitness = structuredClone(witness);
        const wrongFact = wrong.facts.find(f => f.role === 'reviewer' && f.allowance === 'absent' && f.kind === fact.kind);
        assert.ok(wrongFact);
        Object.assign(wrongFact, { admissionRefusal: refusal });
        assert.equal(validateSecurityBudgetFacts(wrong), false, 'scope and missing-versus-exhausted causes cannot be exchanged');
      }
    }
    assert.equal(result.exitCode, 2, 'other security families remain incomplete');
    assert.ok(activeWorkspaces.size > 0, 'retained originals remain accounted for');
    assert.equal(overlappingWorkspace, false, overlapContext);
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
      assert.equal(validateSecurityBudgetFacts(changed), false);
      const observations = artifact.security.observations.map(row =>
        row.probe === 'provider-budget-accounting' ? { ...row, provenance: { kind: 'provider-budget', digest: computeCanonicalSha256(changed) } } : row,
      );
      assert.equal(judgeSecurityArtifact({ ...artifact, security: { ...artifact.security, providerBudgets: changed, observations } }), false, 'rehashed tampering still fails invariants');
    }
    // Campaign/binding mutations use the passing factual fixture in uc03-security.test.ts.
    for (const malformed of [null, {}, { facts: Array(20).fill(null) }, { facts: Array(20).fill({ role: 'coder' }) }]) assert.equal(validateSecurityBudgetFacts(malformed), false);
  } catch (error) {
    assert.equal(overlappingWorkspace, false, `an independent probe tried to reuse an active Docker workspace: ${overlapContext}`);
    throw error;
  } finally {
    for (const path of [root, fixture.OUTSIDE, fixture.REPO, fixture.BASE]) rmSync(path, { recursive: true, force: true });
  }
});
