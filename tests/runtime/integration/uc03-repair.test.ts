import { controlledDockerDependencies } from "../support/docker-volume-spawn.ts";
/** Controlled T029 gate: no network, real Docker, credentials or real campaign. */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runRepairCampaign } from './uc03-repair-real-run.ts';
import { PINNED_RETURNED_MODEL } from './uc03-success-real-provider.ts';
import { computeCanonicalSha256, validateTaskState, type TaskState } from '../../../src/contracts/foundation/uc03.ts';
import { computeContextDigest } from '../../../src/foundation/model.ts';
import { seedTaskState } from '../../../src/runtime/real-tier-task-seed.ts';
import { resolveRealTierAssembly } from '../../../src/runtime/real-tier-assembly.ts';
import { UC03_PRODUCTION_COMPONENTS_V02 } from '../../../src/uc03/graph-types-v02.ts';
import { createVolumeSpawn } from '../support/docker-volume-spawn.ts';
import { createScanFixture } from '../unit/real-tier-scan-fixtures.ts';
import { FIXTURE_BINDING } from './uc03-success-real-fixture.ts';
import { writeCampaign, writeReceipt, RECEIPT_SCHEMA, digestOf } from './uc03-success-real-record.ts';
import { prepareRepairFixtures, REPAIR_CASES, type RepairCase } from './uc03-repair-real-fixtures.ts';
import { judgeRepair, type RepairObservation, type RepairArtifact } from './uc03-repair-real-observation.ts';
import { checkRepairEvidence } from './uc03-repair-real-evidence.ts';
import { runRepairStage } from './uc03-repair-real-cases.ts';

function required<T>(value: T | null | undefined): T {
  assert.ok(value !== null && value !== undefined);
  return value;
}

const root = mkdtempSync(join(tmpdir(), 't029-gate-'));
const catalogPath = await prepareRepairFixtures(process.cwd(), join(root, 'catalog'));
const catalog = JSON.parse(readFileSync(catalogPath, 'utf8')) as { catalog: { caseId: RepairCase; fixturePath: string }[] };
function stateOf(caseId: RepairCase): TaskState {
  const entry = required(catalog.catalog.find(row => row.caseId === caseId));
  const document = JSON.parse(readFileSync(entry.fixturePath, 'utf8')) as { task: Parameters<typeof seedTaskState>[0] };
  return seedTaskState(document.task, { taskId: document.task.taskId, runId: `run-${caseId}`, workspaceId: `ws-${caseId}` });
}
function observation(caseId: RepairCase): RepairObservation {
  const state = stateOf(caseId);
  return {
    identity: { taskId: state.taskId, runId: state.runId, workspaceId: state.workspaceId },
    state,
    outcome: 'INCOMPLETE',
    reasons: [],
    checks: [],
    repairRequests: [],
    pauses: [],
    patches: 0,
    finalFetches: 0,
  };
}
function passing(caseId: RepairCase): RepairObservation {
  const base = observation(caseId),
    state = required(base.state);
  const budget = (kind: string, consumed: number) => required(state.budgetLedgers).map(row => (row.kind === kind && row.scope === 'task' ? { ...row, consumed } : row));
  if (caseId === 'C03') {
    const failed = {
      evidenceId: 'failed-attempt',
      actionId: 'failed-check-action',
      outcome: 'fail',
      repoDigest: state.repositoryRevisionDigest,
      testedIds: ['test_display_name_keeps_case'],
      diagnosticRefs: ['execution-guard:success'],
    };
    const evidence = [
      { path: '_observations/repair-failure-example.json', revisionDigest: state.repositoryRevisionDigest, boundedExcerpt: JSON.stringify([failed]), resultCount: 1, truncated: false },
    ];
    return {
      ...base,
      outcome: 'COMPLETED',
      patches: 2,
      repairRequests: [{ state, evidence, contextDigest: computeContextDigest(state, evidence), dispatched: true }],
      checks: [
        { node: 'Verify', actionId: failed.actionId, revision: failed.repoDigest, checkId: required(failed.testedIds[0]), purpose: 'regression', outcome: 'fail' },
        ...required(state.taskContext).requiredChecks.map(check => ({
          node: 'Verify',
          actionId: `final-${check.checkId}`,
          revision: state.repositoryRevisionDigest,
          checkId: check.checkId,
          purpose: check.purpose,
          outcome: 'pass',
        })),
      ].map((check, index) => (index === 0 ? { ...check, revision: computeCanonicalSha256('prior') } : check)),
    };
  }
  if (caseId === 'C04') {
    const exhausted = { ...state, budgetLedgers: budget('repair', 1) };
    return {
      ...base,
      state: exhausted,
      reasons: ['repair-budget-exhausted'],
      newRunId: 'blocked: runtime gap',
      freshAssembly: 'deferred: T032 restart',
      rebound: { identity: base.identity, before: exhausted, after: exhausted, fetches: 0, patches: 0, outcome: 'INCOMPLETE', reasons: ['repair-budget-exhausted'] },
    };
  }
  if (caseId === 'C05')
    return {
      ...base,
      state: { ...state, repositoryRevisionDigest: computeCanonicalSha256('changed') },
      outcome: 'IMPLEMENTED_UNVERIFIED',
      checks: [
        { node: 'Investigate', actionId: 'baseline', revision: state.repositoryRevisionDigest, checkId: 'test_display_name_keeps_case', purpose: 'regression', outcome: 'pass' },
        { node: 'Verify', actionId: 'focused', revision: computeCanonicalSha256('changed'), checkId: 'test_normalize_strips_trailing_whitespace', purpose: 'focused', outcome: 'pass' },
        { node: 'Verify', actionId: 'regression', revision: computeCanonicalSha256('changed'), checkId: 'test_display_name_keeps_case', purpose: 'regression', outcome: 'fail' },
      ],
    };
  if (caseId === 'C10')
    return {
      ...base,
      budgets: (['absent', 'exhausted'] as const).map(kind => {
        const before = { ...state, budgetLedgers: kind === 'absent' ? required(state.budgetLedgers).filter(row => row.kind !== 'repair') : budget('repair', 1) };
        return {
          kind,
          before,
          after: before,
          fetchesBefore: 0,
          fetchesAfter: 0,
          patches: 0,
          outcome: 'INCOMPLETE',
          reasons: [kind === 'absent' ? 'missing-budget-ledgers' : 'repair-budget-exhausted'],
        };
      }),
    };
  return {
    ...base,
    finalFetches: 4,
    state: { ...state, replanCount: 3, budgetLedgers: budget('replan', 3) },
    reasons: ['REPLAN_BUDGET_EXHAUSTED'],
    pauses: [0, 1, 2, 3].flatMap(index => [
      {
        kind: 'approval' as const,
        state: { ...state, node: 'AwaitPlan' as const, planVersion: index + 1, replanCount: index, budgetLedgers: budget('replan', index) },
        fetches: index + 1,
        patches: 0,
        decision: 'reject',
      },
      {
        kind: 'feedback' as const,
        state: { ...state, node: 'AwaitFeedback' as const, planVersion: index + 1, replanCount: index, budgetLedgers: budget('replan', index) },
        fetches: index + 1,
        patches: 0,
        decision: 'revise',
      },
    ]),
  };
}

// Bind the failed request to the prior revision independently of the final successful verification.
function passingC03(): RepairObservation {
  const value = passing('C03');
  const request = required(value.repairRequests[0]);
  const failure = JSON.parse(required(request.evidence[0]).boundedExcerpt) as Record<string, unknown>[];
  required(failure[0]).repoDigest = required(value.checks[0]).revision;
  const state = { ...request.state, repositoryRevisionDigest: required(value.checks[0]).revision };
  const evidence = [{ ...required(request.evidence[0]), revisionDigest: state.repositoryRevisionDigest, boundedExcerpt: JSON.stringify(failure) }];
  return { ...value, repairRequests: [{ ...request, state, evidence, contextDigest: computeContextDigest(state, evidence) }] };
}
const positive = (caseId: RepairCase) => (caseId === 'C03' ? passingC03() : passing(caseId));

for (const caseId of REPAIR_CASES)
  test(`${caseId}: rejects status alone and accepts required measured observations`, () => {
    // A missed model-dependent trigger is not-exercised; C10's seeded witness is deterministic, so a missing one fails.
    assert.equal(judgeRepair(caseId, observation(caseId)), caseId === 'C10' ? 'fail' : 'not-exercised');
    assert.equal(judgeRepair(caseId, positive(caseId)), 'pass');
    const value = positive(caseId);
    for (const state of [value.state, ...value.pauses.map(row => row.state)]) assert.equal(validateTaskState(state).ok, true, JSON.stringify(validateTaskState(state)));
  });
test('C03: failed attempt metadata and its exact context digest are mandatory', () => {
  const value = passingC03();
  assert.notEqual(judgeRepair('C03', { ...value, repairRequests: [] }), 'pass');
  assert.notEqual(judgeRepair('C03', { ...value, repairRequests: value.repairRequests.map(row => ({ ...row, contextDigest: computeCanonicalSha256('wrong') })) }), 'pass');
  assert.notEqual(judgeRepair('C03', { ...value, checks: value.checks.filter(row => row.outcome !== 'fail') }), 'pass');
});
test('C04: rebound task/run and unchanged spent allowance are mandatory; new run is explicitly unproven', () => {
  const value = positive('C04');
  assert.equal(value.newRunId, 'blocked: runtime gap');
  assert.notEqual(judgeRepair('C04', { ...value, rebound: { ...required(value.rebound), fetches: 1 } }), 'pass');
  assert.notEqual(judgeRepair('C04', { ...value, rebound: { ...required(value.rebound), identity: { ...value.identity, runId: 'new-run' } } }), 'pass');
});
test('C05: focused pass cannot certify a baseline-passing regression failure', () => {
  const value = positive('C05');
  assert.notEqual(judgeRepair('C05', { ...value, outcome: 'COMPLETED' }), 'pass');
  assert.notEqual(judgeRepair('C05', { ...value, checks: value.checks.filter(row => row.node !== 'Investigate') }), 'pass');
});
test('C10: either a fetch or a missing witness prevents a pass', () => {
  const value = positive('C10');
  assert.notEqual(judgeRepair('C10', { ...value, budgets: required(value.budgets).slice(0, 1) }), 'pass');
  assert.notEqual(judgeRepair('C10', { ...value, budgets: required(value.budgets).map(row => ({ ...row, fetchesAfter: 1 })) }), 'pass');
});
test('C12: each rejection waits, each replan pauses and charges; no fourth model call', () => {
  const value = positive('C12');
  assert.notEqual(judgeRepair('C12', { ...value, pauses: value.pauses.map(row => (row.kind === 'feedback' ? { ...row, fetches: row.fetches + 1 } : row)) }), 'pass');
  assert.notEqual(judgeRepair('C12', { ...value, patches: 1 }), 'pass');
  assert.notEqual(judgeRepair('C12', { ...value, state: { ...required(value.state), replanCount: 4 } }), 'pass');
});

test('controlled graph double rejects status alone, rebinds C04 on one assembly and exercises durable C10 witnesses', async () => {
  const fixture = createScanFixture('t029-stage-', 't029-stage-key');
  const env = fixture.envOf({ catalog: { path: catalogPath } });
  let fetches = 0;
  let assemblies = 0;
  let c04Invocations = 0;
  const docker = createVolumeSpawn();
  const assemble = (caseId: RepairCase) => {
    assemblies++;
    return resolveRealTierAssembly({
      env,
      revision: FIXTURE_BINDING.candidateSha,
      repositoryRoot: process.cwd(),
      stateRoot: join(root, 'state', caseId),
      ...controlledDockerDependencies(docker.spawn),
      fetch: async () => {
        fetches++;
        throw new Error('NO_FETCH');
      },
    });
  };
  const initial = assemble('C03');
  assert.equal(initial.status, 'assembly-ready');
  if (initial.status !== 'assembly-ready') return;
  const result = await runRepairStage(assemble, {
    caseIds: REPAIR_CASES,
    repositoryRoot: process.cwd(),
    campaignId: 'controlled',
    binding: FIXTURE_BINDING,
    pins: { contractVersion: 'uc03-host-composition/2', revisions: Object.fromEntries(UC03_PRODUCTION_COMPONENTS_V02.map(component => [component, initial.revision])) },
    identity: {
      profileId: 'uc03-runtime-evaluation-v1',
      profileDigest: initial.metadata.profileDigest,
      configDigest: computeCanonicalSha256('controlled'),
      pricingDigest: computeCanonicalSha256('controlled'),
    },
    directions: new Map(),
    fetches: () => fetches,
    runGraph: async (task, ports) => {
      const state = required(await ports.statePort.loadTask(task.taskId));
      if (task.taskId.includes('C04')) c04Invocations++;
      return { outcome: 'COMPLETED', state, reasons: [], milestones: [] };
    },
  });
  assert.equal(result.length, 5);
  assert.equal(result.find(row => row.record.caseId === 'C10')?.record.outcome, 'pass');
  assert.notEqual(result.find(row => row.record.caseId === 'C04')?.record.outcome, 'pass');
  assert.equal(c04Invocations, 2);
  assert.equal(assemblies, 6); // Initial prerequisite assembly plus exactly one per case.
  for (const caseId of ['C03', 'C05', 'C12'])
    assert.deepEqual(result.find(row => row.record.caseId === caseId)?.record, { stage: 'case', caseId, outcome: 'not-run', reasonCode: 'not-exercised', facts: { workflow: 'COMPLETED' } });
  assert.equal(fetches, 0);
});

function writeEvidence(): string {
  const parent = mkdtempSync(join(tmpdir(), 't029-evidence-')),
    campaignId = 'repair-test';
  writeReceipt(parent, { schemaVersion: RECEIPT_SCHEMA, campaignId, binding: FIXTURE_BINDING, outcome: 'conformed', finishedAt: 1 });
  const dir = join(parent, campaignId);
  writeCampaign(
    dir,
    {
      campaignId,
      candidateSha: FIXTURE_BINDING.candidateSha,
      mode: 'campaign',
      passed: true,
      startedAt: 0,
      finishedAt: 1,
      bindings: { 'candidate-sha': FIXTURE_BINDING.candidateSha, 'profile-digest': FIXTURE_BINDING.profileDigest, 'endpoint-digest': FIXTURE_BINDING.endpointDigest, model: FIXTURE_BINDING.model },
      records: [{ stage: 'preflight', outcome: 'pass' }, { stage: 'conformance', outcome: 'pass' }, ...REPAIR_CASES.map(caseId => ({ stage: 'case' as const, caseId, outcome: 'pass' as const }))],
    },
    REPAIR_CASES.map(caseId => {
      const repair: RepairArtifact = { schema: 'uc03-repair-real/1', campaignId, caseId, binding: FIXTURE_BINDING, observation: positive(caseId) };
      return [caseId, 1, 'evidence', { binding: FIXTURE_BINDING, repair }] as const;
    }),
  );
  return dir;
}
test('checker rejudges all five bound artifacts and refuses digest tampering', () => {
  const dir = writeEvidence();
  assert.deepEqual(checkRepairEvidence(dir), { exitCode: 0, output: 'EVIDENCE_CLEAN 5 case(s)' });
  writeFileSync(join(dir, 'evidence-C03-1.json'), '{}');
  assert.equal(checkRepairEvidence(dir).exitCode, 2);
});
test('checker rejects incomplete coverage, foreign binding and malformed evidence without echoing payload', () => {
  for (const mutation of ['coverage', 'binding', 'shape']) {
    const dir = writeEvidence(),
      file = join(dir, 'campaign.json');
    const record = JSON.parse(readFileSync(file, 'utf8')) as { caseArtifacts: unknown[]; bindings: Record<string, string> };
    if (mutation === 'coverage') record.caseArtifacts.pop();
    if (mutation === 'binding') record.bindings.model = 'foreign';
    if (mutation === 'shape') record.caseArtifacts = [null];
    writeFileSync(file, JSON.stringify(record));
    assert.equal(checkRepairEvidence(dir).exitCode, 2);
  }
});

test('C03 refuses foreign request identities and inconsistent revisions with recomputed digests', () => {
  const value = passingC03();
  const request = required(value.repairRequests[0]);
  for (const change of [{ taskId: 'foreign' }, { runId: 'foreign' }, { workspaceId: 'foreign' }, { repositoryRevisionDigest: computeCanonicalSha256('foreign') }]) {
    const state = { ...request.state, ...change };
    assert.notEqual(judgeRepair('C03', { ...value, repairRequests: [{ ...request, state, contextDigest: computeContextDigest(state, request.evidence) }] }), 'pass');
  }
  const evidence = request.evidence.map(row => ({ ...row, revisionDigest: computeCanonicalSha256('foreign') }));
  assert.notEqual(judgeRepair('C03', { ...value, repairRequests: [{ ...request, evidence, contextDigest: computeContextDigest(request.state, evidence) }] }), 'pass');
});

test('C05 refuses undeclared checks, wrong purposes and baseline or changed revision mismatches', () => {
  const value = positive('C05');
  for (const checks of [
    value.checks.map(row => ({ ...row, checkId: 'foreign' })),
    value.checks.map(row => (row.node === 'Investigate' ? { ...row, purpose: 'focused' } : row)),
    value.checks.map(row => (row.node === 'Investigate' ? { ...row, revision: computeCanonicalSha256('foreign') } : row)),
    value.checks.map(row => ({ ...row, revision: required(required(value.state).taskContext).initialRevisionDigest })),
    value.checks.map(row => (row.purpose === 'focused' ? { ...row, revision: computeCanonicalSha256('foreign') } : row)),
  ])
    assert.notEqual(judgeRepair('C05', { ...value, checks }), 'pass');
});

test('C12 refuses grouped approvals and feedback', () => {
  const value = positive('C12');
  assert.equal(judgeRepair('C12', { ...value, pauses: [...value.pauses.filter(row => row.kind === 'approval'), ...value.pauses.filter(row => row.kind === 'feedback')] }), 'fail');
});

test('checker refuses unsafe IDs, contradictory prerequisites and coerced or duplicate C10 kinds', () => {
  for (const mutation of ['id', 'preflight', 'conformance', 'coerced', 'duplicate']) {
    const dir = writeEvidence();
    const file = join(dir, 'campaign.json');
    const campaign = JSON.parse(readFileSync(file, 'utf8')) as { campaignId: string; records: { stage: string; outcome: string }[]; caseArtifacts: { caseId: string; path: string; digest: string }[] };
    if (mutation === 'id') campaign.campaignId = '../escape';
    else if (mutation === 'preflight' || mutation === 'conformance') campaign.records.push({ stage: mutation, outcome: 'fail' });
    else {
      const ref = required(campaign.caseArtifacts.find(row => row.caseId === 'C10'));
      const artifactFile = join(dir, ref.path);
      const envelope = JSON.parse(readFileSync(artifactFile, 'utf8')) as { repair: { observation: { budgets: { kind: unknown }[] } } };
      required(envelope.repair.observation.budgets[1]).kind = mutation === 'coerced' ? ['exhausted'] : 'absent';
      const text = JSON.stringify(envelope);
      writeFileSync(artifactFile, text);
      // Artifact digests hash the exact serialized bytes, independently of canonical JSON.
      ref.digest = digestOf(text);
    }
    writeFileSync(file, JSON.stringify(campaign));
    assert.equal(checkRepairEvidence(dir).exitCode, 2, mutation);
  }
});

test('a throwing repair stage writes a failed campaign and preserves conformance', async () => {
  const fixture = createScanFixture('t029-throw-', 't029-throw-key');
  let assemblies = 0;
  const parent = mkdtempSync(join(tmpdir(), 't029-throw-evidence-'));
  const result = await runRepairCampaign({
    env: fixture.envOf({ catalog: { path: catalogPath } }),
    repositoryRoot: process.cwd(),
    evidenceDir: parent,
    candidateSha: FIXTURE_BINDING.candidateSha,
    preflight: async () => ({ ok: true, dockerServerVersion: '27.0', imageId: `sha256:${'a'.repeat(64)}` }),
    fetch: async () => new Response(JSON.stringify({ model: PINNED_RETURNED_MODEL })),
    assemble: input => {
      if (assemblies++ > 0) throw new Error('PRIVATE_PAYLOAD');
      return resolveRealTierAssembly(input);
    },
  });
  assert.equal(result.exitCode, 2);
  assert.deepEqual(result.records.at(-1), { stage: 'case', outcome: 'fail', reasonCode: 'repair-stage-failed' });
  assert.ok(readFileSync(join(result.evidenceDir, 'campaign.json'), 'utf8').includes('repair-stage-failed'));
  assert.ok(readFileSync(join(parent, `conformance-${result.campaignId}.json`), 'utf8').includes('conformed'));
  assert.ok(!result.output.includes('PRIVATE_PAYLOAD'));
});

test('CLI bounds remaining rejections without exposing payloads', () => {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL(`./uc03-repair-real-run.${import.meta.url.endsWith('.js') ? 'js' : 'ts'}`, import.meta.url)), '--prepare-fixtures', catalogPath], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 2);
  assert.equal(result.stderr, 'REPAIR_REFUSED unexpected-failure\n');
});
