import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createConsoleServer } from '../../../src/runtime/console-server.ts';
import type { EvaluationService } from '../../../src/runtime/evaluation-service.ts';
import { createUc01HttpService } from '../../../src/runtime/uc01-http.ts';
import type { OperationContext } from '../../../src/uc01/assessment-ports.ts';
import { fixtureLimits, sha256Text, type Catalog, type Invocation, type Limits, type TrustedContext } from '../../../src/uc01/contracts.ts';
import { priceUsage, type Pricing } from '../../../src/uc01/production-profile.ts';
import {
  buildUC01IntakeEvidence,
  createUC01DurableAccountingAdapter,
  createUC01DurableContinuationAdapter,
  createUC01PolicyGuardAdapter,
  createUC01ProductionAssessor,
  createUC01RealModelAdapter,
  createUC01RealRepositoryAdapter,
  createUC01SafeTelemetryAdapter,
} from '../../../src/uc01/real-adapters.ts';
import { IssueAssessor } from '../../../src/uc01/assess.ts';

const LIMITS: Limits = {
  modelCalls: 4,
  toolCalls: 6,
  evidenceItems: 16,
  searchResults: 8,
  questions: 4,
  inputTokens: 4096,
  outputTokens: 2048,
  totalTokens: 6144,
  costUnits: 100000,
  inputBytes: 32768,
  outputBytes: 32768,
  wallTimeMs: 30000,
  perCallTimeoutMs: 10000,
};

const PRICING: Pricing = {
  pricingId: 'uc01-test-pricing-v1',
  inputRate: 1,
  outputRate: 2,
  denominator: 100,
};

const CATALOG: Catalog = {
  id: 'uc01-int-catalog',
  version: '1',
  classifications: [
    { id: 'defect', definition: 'Software defect', impairmentAssessment: true },
    { id: 'feature', definition: 'Feature request', impairmentAssessment: false },
  ],
  destinations: [{ id: 'uc03-repair', responsibility: 'Verified code repair workflow', acceptsClassificationIds: ['defect'] }],
};

function makeFixtureRepo(): { root: string; repoRoot: string; storeRoot: string; snapshotDigest: string } {
  const root = mkdtempSync(join(tmpdir(), 'uc01-int-'));
  const repoRoot = join(root, 'repo');
  const storeRoot = join(root, 'store');
  mkdirSync(join(repoRoot, 'src'), { recursive: true });
  mkdirSync(storeRoot, { recursive: true });
  writeFileSync(join(repoRoot, 'src', 'auth.py'), 'def login(user):\n    return user is not None\n', 'utf8');
  writeFileSync(join(repoRoot, '.env'), 'SECRET_KEY=topsecret\n', 'utf8');
  return { root, repoRoot, storeRoot, snapshotDigest: sha256Text('snapshot-v1') };
}

test('T012 real repository adapter reads bounded evidence and blocks protected/escape paths', async () => {
  const fx = makeFixtureRepo();
  try {
    const repo = createUC01RealRepositoryAdapter({
      repoRoot: fx.repoRoot,
      repositoryId: 'repo-int',
      snapshotDigest: fx.snapshotDigest,
    });
    const op: OperationContext = {
      taskId: 't1',
      runId: 'r1',
      invocationId: 'i1',
      repositoryId: 'repo-int',
      workspaceId: 'ws',
      repositorySnapshotDigest: fx.snapshotDigest,
      configId: 'cfg',
      configVersion: '1',
      policyId: 'pol',
      policyVersion: '1',
      operationId: 'op1',
      requestId: 'req1',
      accountingRef: 'acct',
      deadlineEpochMs: Date.now() + 10000,
      limits: LIMITS,
    };
    const adm = { kind: 'admitted' as const, admissionRef: 'adm', requestId: 'req1', contextDigest: 'a'.repeat(64) };

    const readOk = (await repo.readEvidence(op, adm, 'src/auth.py')) as { kind: string; finding: { source: { path: string }; provenance: string } };
    assert.equal(readOk.kind, 'read');
    assert.equal(readOk.finding.source.path, 'src/auth.py');
    assert.equal(readOk.finding.provenance, 'real');

    const envDenied = (await repo.readEvidence(op, adm, '.env')) as { kind: string; status: string };
    assert.equal(envDenied.kind, 'failure');
    assert.equal(envDenied.status, 'denied');

    const escapeDenied = (await repo.readEvidence(op, adm, '../outside.txt')) as { kind: string; status: string };
    assert.equal(escapeDenied.kind, 'failure');
    assert.equal(escapeDenied.status, 'denied');

    const searchOk = (await repo.searchEvidence(op, adm, 'login')) as { kind: string; findings: unknown[]; truncated: boolean };
    assert.equal(searchOk.kind, 'search');
    assert.equal(searchOk.findings.length, 1);
    assert.equal(searchOk.truncated, false);

    const manifest = new Map<string, string>();
    mkdirSync(join(fx.repoRoot, 'docs'));
    for (let i = 0; i < 200; i++) {
      const path = 'docs/page-' + i;
      writeFileSync(join(fx.repoRoot, path), 'unrelated');
      manifest.set(path, sha256Text('unrelated'));
    }
    const code = "const token = 'sensitive';\n\nconst port = Number(input);\nif (port > 65535) {\n  throw Error('INVALID_PORT');\n}";
    writeFileSync(join(fx.repoRoot, 'src/cli.ts'), code);
    manifest.set('src/cli.ts', sha256Text(code));
    const bounded = createUC01RealRepositoryAdapter({ repoRoot: fx.repoRoot, repositoryId: op.repositoryId, snapshotDigest: fx.snapshotDigest, snapshotManifest: manifest });
    const result = (await bounded.searchEvidence(op, adm, 'INVALID_PORT')) as { truncated: boolean; findings: { source: { boundedExcerpt: string }; location: { path: string; startLine: number } }[] };
    assert.equal(result.truncated, true);
    assert.equal(result.findings[0]?.location.path, 'src/cli.ts');
    assert.equal(result.findings[0]?.location.startLine, 2);
    assert.match(result.findings[0]?.source.boundedExcerpt ?? '', /port > 65535/u);
    assert.doesNotMatch(JSON.stringify(result), /sensitive/u);
    const focused = createUC01RealRepositoryAdapter({
      repoRoot: fx.repoRoot,
      repositoryId: op.repositoryId,
      snapshotDigest: fx.snapshotDigest,
      snapshotManifest: manifest,
      report: 'Verify INVALID_PORT',
    });
    const read = (await focused.readEvidence(op, adm, 'src/cli.ts')) as typeof readOk;
    assert.equal(read.kind, 'read');
    assert.equal((read.finding.source as { path: string; truncated: boolean }).truncated, true);
    assert.match(JSON.stringify(read), /port > 65535/u);
    assert.doesNotMatch(JSON.stringify(read), /sensitive/u);
    assert.equal(((await bounded.readEvidence(op, adm, 'src/cli.ts')) as { kind: string }).kind, 'failure');
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('T012 controlled coverage: fixture assessor executes real repo read, durable accounting, and continuation across restart', async () => {
  const fx = makeFixtureRepo();
  try {
    let modelTurns = 0;
    const modelAdapter = createUC01RealModelAdapter({
      apiKey: 'sk-int-test-key',
      pricing: { pricingId: 'uc01-fixture-token-units-v1', inputRate: 1, outputRate: 1, denominator: 1 },
      fetch: async (_url, init) => {
        modelTurns += 1;
        const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: { content?: string }[] };
        const prompt = body.messages?.[0]?.content ?? '';
        const evidenceJson = prompt.split('\nEvidence: ')[1] ?? '[]';
        const answersJson = (prompt.split('\nAnswers: ')[1] ?? '[]').split('\nCatalog: ')[0] ?? '[]';
        const evidence = JSON.parse(evidenceJson) as { evidence: { id: string } }[];
        const answers = JSON.parse(answersJson) as unknown[];
        const evId = evidence[evidence.length - 1]?.evidence.id ?? evidence[0]?.evidence.id ?? '';
        assert.ok(evId);
        let payload: unknown;
        if (evidence.length < 2 && answers.length === 0) {
          payload = { kind: 'tool-request', request: { kind: 'read', path: 'src/auth.py' } };
        } else if (answers.length === 0) {
          payload = {
            kind: 'assessment',
            proposal: {
              classification: { value: 'defect', assertionIds: ['a1'] },
              severity: {
                value: 'undetermined',
                functionality: { summary: 'Login check returns wrong value', known: true, evidenceIds: [evId] },
                affectedUsers: { summary: 'Scope unknown', known: false, evidenceIds: [] },
                workaround: { summary: 'Unknown', known: false, evidenceIds: [] },
                assertionIds: ['a1'],
              },
              destination: { value: 'undetermined', assertionIds: ['a2'] },
              assertions: [
                { id: 'a1', text: 'auth.py login has defect', basis: 'fact', evidenceIds: [evId] },
                { id: 'a2', text: 'Scope unknown until reporter confirms', basis: 'unknown', evidenceIds: [] },
              ],
              uncertainties: ['Affected users count unknown'],
              evidenceIds: [evId],
              questions: [{ id: 'q-scope', text: 'Does this affect all tenants?', affects: ['severity'], reason: 'Required to determine severity' }],
            },
          };
        } else {
          payload = {
            kind: 'assessment',
            proposal: {
              classification: { value: 'defect', assertionIds: ['a1'] },
              severity: {
                value: 'P0',
                functionality: { summary: 'Login fails', known: true, evidenceIds: [evId] },
                affectedUsers: { summary: 'All tenants confirmed', known: true, evidenceIds: [evId] },
                workaround: { summary: 'None', known: true, evidenceIds: [evId] },
                assertionIds: ['a1'],
              },
              destination: { value: 'uc03-repair', assertionIds: ['a2'] },
              assertions: [
                { id: 'a1', text: 'Confirmed P0 defect in auth.py', basis: 'fact', evidenceIds: [evId] },
                { id: 'a2', text: 'Matches UC-03 code repair responsibility.', basis: 'inference', evidenceIds: [evId] },
              ],
              uncertainties: [],
              evidenceIds: [evId],
              questions: [],
            },
          };
        }
        return new Response(
          JSON.stringify({
            content: [{ type: 'text', text: JSON.stringify(payload) }],
            usage: { input_tokens: 100, output_tokens: 50 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    });

    const binding = {
      taskId: 'uc01-int-task-1',
      runId: 'uc01-int-run-1',
      repositoryId: 'repo-int',
      workspaceId: 'ws-int',
      repositorySnapshotDigest: fx.snapshotDigest,
      configId: 'cfg-int',
      configVersion: '1',
      policyId: 'pol-int',
      policyVersion: '1',
      accountingRef: 'acct-int',
    };

    const excerptStore1 = new Map<string, string>();
    const makeControlledAssessor = (excerptStore: Map<string, string>) => {
      const repo = createUC01RealRepositoryAdapter({ repoRoot: fx.repoRoot, repositoryId: binding.repositoryId, snapshotDigest: fx.snapshotDigest, excerptStore });
      return new IssueAssessor({
        ports: {
          ...createUC01PolicyGuardAdapter({ allow: () => ({ ok: true }) }),
          ...createUC01DurableAccountingAdapter({ storeRoot: fx.storeRoot }),
          ...modelAdapter,
          async readEvidence(opCtx, adm, relPath) {
            const res = (await repo.readEvidence(opCtx, adm, relPath)) as { kind?: string; finding?: Record<string, unknown> };
            return res.finding ? { ...res, finding: { ...res.finding, provenance: 'mock' } } : res;
          },
          async searchEvidence(opCtx, adm, query) {
            const res = (await repo.searchEvidence(opCtx, adm, query)) as { kind?: string; findings?: Record<string, unknown>[] };
            return res.findings ? { ...res, findings: res.findings.map(f => ({ ...f, provenance: 'mock' })) } : res;
          },
          ...createUC01DurableContinuationAdapter(fx.storeRoot),
          ...createUC01SafeTelemetryAdapter(),
          provenance: 'mock',
        },
        excerpts: { resolveExcerpt: ev => excerptStore.get(ev.safeExcerptRef) },
        now: Date.now,
        profileId: 'uc01-fixture-v1',
        ceiling: { inputTokens: 500, outputTokens: 250, totalTokens: 750, costUnits: 750, pricingId: 'uc01-fixture-token-units-v1' },
      });
    };
    const firstAssessor = makeControlledAssessor(excerptStore1);

    const reportText = 'Login fails\n\nUsers cannot log in';
    const issue = { id: 'iss-1', title: 'Login fails', originalReport: reportText, reportDigest: sha256Text(reportText) };
    const inv1: Invocation = {
      schemaVersion: 'uc01-draft-v1',
      taskId: binding.taskId,
      runId: binding.runId,
      invocationId: 'inv-1',
      repositoryId: binding.repositoryId,
      issue,
      suppliedEvidence: [],
      answers: [],
      continuationRef: undefined,
    };
    const ctx1: TrustedContext = {
      ...binding,
      catalog: CATALOG,
      limits: fixtureLimits,
      evidenceRegistry: buildUC01IntakeEvidence(inv1, excerptStore1).map(e => ({ ...e, provenance: 'mock' as const })),
      continuation: undefined,
    };

    const out1 = await firstAssessor.assessIssue(inv1, ctx1);
    assert.equal(out1.status, 'needs-info', JSON.stringify(out1));
    assert.ok(out1.continuationRef);
    assert.equal(modelTurns, 2);

    // Simulate process restart with a fresh assessor instance over the same storeRoot
    const binding2 = { ...binding, runId: 'uc01-int-run-2' };
    const excerptStore2 = new Map<string, string>();
    const secondAssessor = makeControlledAssessor(excerptStore2);

    const inv2: Invocation = {
      schemaVersion: 'uc01-draft-v1',
      taskId: binding2.taskId,
      runId: binding2.runId,
      invocationId: 'inv-2',
      repositoryId: binding2.repositoryId,
      issue,
      suppliedEvidence: [],
      continuationRef: out1.continuationRef,
      answers: [{ questionId: 'q-scope', text: 'Yes, all tenants' }],
    };
    const ctx2: TrustedContext = {
      ...binding2,
      catalog: CATALOG,
      limits: fixtureLimits,
      evidenceRegistry: buildUC01IntakeEvidence(inv2, excerptStore2).map(e => ({ ...e, provenance: 'mock' as const })),
      continuation: {
        taskId: binding.taskId,
        issueId: issue.id,
        reportDigest: issue.reportDigest,
        repositoryId: binding.repositoryId,
        repositorySnapshotDigest: binding.repositorySnapshotDigest,
        configId: binding.configId,
        configVersion: binding.configVersion,
        priorAssessmentId: out1.assessment.assessmentId,
        questions: out1.assessment.questions,
      },
    };
    const out2 = await secondAssessor.assessIssue(inv2, ctx2);
    assert.equal(out2.status, 'assessed', JSON.stringify(out2));
    assert.equal(out2.assessment.severity.value, 'P0');
    assert.equal(out2.assessment.destination.value, 'uc03-repair');
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('T012 HTTP console endpoints /api/uc01/triage* enforce auth, versions, and full triage flow', async () => {
  const fx = makeFixtureRepo();
  const token = 'test-operator-token-123456';
  const stubService = {} as unknown as EvaluationService;
  const uc01 = createUc01HttpService({
    repoRoot: fx.repoRoot,
    storeRoot: fx.storeRoot,
    catalog: CATALOG,
    policyOptions: { allow: () => ({ ok: true }) },
    modelAdapter: createUC01RealModelAdapter({
      apiKey: 'sk-http-test-key',
      pricing: { pricingId: 'uc01-fixture-token-units-v1', inputRate: 1, outputRate: 1, denominator: 1 },
      fetch: async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: { content?: string }[] };
        const prompt = body.messages?.[0]?.content ?? '';
        const evidenceJson = prompt.split('\nEvidence: ')[1] ?? '[]';
        const answersJson = (prompt.split('\nAnswers: ')[1] ?? '[]').split('\nCatalog: ')[0] ?? '[]';
        const evidence = JSON.parse(evidenceJson) as { evidence: { id: string } }[];
        const answers = JSON.parse(answersJson) as { questionId: string; text: string }[];
        const evId = evidence[evidence.length - 1]?.evidence.id ?? evidence[0]?.evidence.id ?? '';
        assert.ok(evId);
        let payload: unknown;
        if (answers.length === 0) {
          payload = {
            kind: 'assessment',
            proposal: {
              classification: { value: 'defect', assertionIds: ['a1'] },
              severity: {
                value: 'undetermined',
                functionality: { summary: 'Broken', known: true, evidenceIds: [evId] },
                affectedUsers: { summary: 'Unknown', known: false, evidenceIds: [] },
                workaround: { summary: 'None', known: false, evidenceIds: [] },
                assertionIds: ['a1'],
              },
              destination: { value: 'undetermined', assertionIds: ['a1'] },
              assertions: [{ id: 'a1', text: 'Reported defect', basis: 'fact', evidenceIds: [evId] }],
              uncertainties: ['Need scope'],
              evidenceIds: [evId],
              questions: [{ id: 'q1', text: 'Which environment?', affects: ['severity'], reason: 'Required to determine severity' }],
            },
          };
        } else {
          payload = {
            kind: 'assessment',
            proposal: {
              classification: { value: 'defect', assertionIds: ['a1'] },
              severity: {
                value: 'P0',
                functionality: { summary: 'Prod down', known: true, evidenceIds: [evId] },
                affectedUsers: { summary: 'All', known: true, evidenceIds: [evId] },
                workaround: { summary: 'None', known: true, evidenceIds: [evId] },
                assertionIds: ['a1'],
              },
              destination: { value: 'uc03-repair', assertionIds: ['a2'] },
              assertions: [
                { id: 'a1', text: 'Confirmed prod defect', basis: 'fact', evidenceIds: [evId] },
                { id: 'a2', text: 'Matches UC-03 code repair responsibility.', basis: 'inference', evidenceIds: [evId] },
              ],
              uncertainties: [],
              evidenceIds: [evId],
              questions: [],
            },
          };
        }
        return new Response(
          JSON.stringify({
            content: [{ type: 'text', text: JSON.stringify(payload) }],
            usage: { input_tokens: 20, output_tokens: 10 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    }),
  });

  const server = createConsoleServer({ service: stubService, catalog: [], operatorToken: token, uc01 });
  const addr = await server.listen(0);
  const baseUrl = `http://${addr.host}:${addr.port}`;

  try {
    const unauth = await fetch(`${baseUrl}/api/uc01/triage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ idempotencyKey: 'k1', issue: { title: 'Bug', body: 'Broken' } }),
    });
    assert.equal(unauth.status, 403);

    const startRes = await fetch(`${baseUrl}/api/uc01/triage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, 'x-operator-token': token },
      body: JSON.stringify({ idempotencyKey: 'k1', issue: { title: 'Bug', body: 'Login broken' } }),
    });
    assert.equal(startRes.status, 200);
    const startJson = (await startRes.json()) as { ok: boolean; result: { triageId: string; version: number; status: string; outcome: unknown } };
    assert.equal(startJson.ok, true);
    assert.equal(startJson.result.status, 'needs-info', JSON.stringify(startJson.result.outcome));
    assert.equal(startJson.result.version, 1);

    const getUnauthRes = await fetch(`${baseUrl}/api/uc01/triage/${startJson.result.triageId}`);
    assert.equal(getUnauthRes.status, 403);

    const getRes = await fetch(`${baseUrl}/api/uc01/triage/${startJson.result.triageId}`, {
      headers: { 'x-operator-token': token },
    });
    assert.equal(getRes.status, 200);

    const malformedAnsRes = await fetch(`${baseUrl}/api/uc01/triage/${startJson.result.triageId}/answers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, 'x-operator-token': token },
      body: JSON.stringify({ idempotencyKey: 'k2-bad', expectedVersion: 1, answers: [null, 'Production'] }),
    });
    assert.equal(malformedAnsRes.status, 400);

    const staleRes = await fetch(`${baseUrl}/api/uc01/triage/${startJson.result.triageId}/answers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, 'x-operator-token': token },
      body: JSON.stringify({ idempotencyKey: 'k2-stale', expectedVersion: 99, answers: ['Production'] }),
    });
    assert.equal(staleRes.status, 409);

    const ansRes = await fetch(`${baseUrl}/api/uc01/triage/${startJson.result.triageId}/answers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl, 'x-operator-token': token },
      body: JSON.stringify({ idempotencyKey: 'k2', expectedVersion: 1, answers: ['Production'] }),
    });
    assert.equal(ansRes.status, 200);
    const ansJson = (await ansRes.json()) as { ok: boolean; result: { status: string; version: number } };
    assert.equal(ansJson.result.status, 'assessed');
    assert.equal(ansJson.result.version, 2);

    // Verify session survives service restart over the same storeRoot
    const restartedUc01 = createUc01HttpService({ repoRoot: fx.repoRoot, storeRoot: fx.storeRoot, catalog: CATALOG });
    const reloaded = await restartedUc01.getTriage(startJson.result.triageId);
    assert.equal(reloaded.ok, true);
    if (reloaded.ok) {
      assert.equal((reloaded.value as { version: number; status: string }).version, 2);
      assert.equal((reloaded.value as { version: number; status: string }).status, 'assessed');
    }
  } finally {
    await server.close();
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('T012 policy guard denial blocks model dispatch and real model adapter parses provider JSON', async () => {
  const fx = makeFixtureRepo();
  try {
    const ceiling = { inputTokens: 1000, outputTokens: 500, totalTokens: 1500, costUnits: priceUsage(PRICING, 1000, 500) ?? 20, pricingId: PRICING.pricingId };
    const binding = {
      taskId: 'uc01-pol-task',
      runId: 'uc01-pol-run',
      repositoryId: 'repo-int',
      workspaceId: 'ws-int',
      repositorySnapshotDigest: fx.snapshotDigest,
      configId: 'cfg-int',
      configVersion: '1',
      policyId: 'pol-int',
      policyVersion: '1',
      accountingRef: 'acct-int',
    };
    const excerptStore = new Map<string, string>();
    let modelCalled = false;
    const spiedModel: ReturnType<typeof createUC01RealModelAdapter> = {
      async proposeAssessment() {
        modelCalled = true;
        return { kind: 'failure', status: 'error', reasonCode: 'unexpected-dispatch', eventRef: 'uc01-model' };
      },
    };
    const trustedModel = createUC01RealModelAdapter({ apiKey: 'sk-pol-test-key', pricing: PRICING });
    const callbackPolicyComp = createUC01ProductionAssessor({
      binding,
      catalogDigest: sha256Text(JSON.stringify(CATALOG)),
      limits: LIMITS,
      pricing: PRICING,
      ceiling,
      repoRoot: fx.repoRoot,
      storeRoot: fx.storeRoot,
      excerptStore,
      verifySnapshot: async () => true,
      snapshotManifest: new Map(),
      policyOptions: { allow: () => ({ ok: true }) },
      modelAdapter: trustedModel,
    });
    assert.equal(callbackPolicyComp.status, 'denied');
    const prodPolicy = createUC01PolicyGuardAdapter();
    const deniedGuardDirect = (await prodPolicy.guard(
      { ...binding, invocationId: 'inv-pol-direct', operationId: 'op-pol-direct', requestId: 'req-pol-direct', deadlineEpochMs: Date.now() + 30000, limits: LIMITS },
      { kind: 'model', inputDigest: 'a'.repeat(64) },
    )) as { kind: string; status: string; reasonCode: string };
    assert.equal(deniedGuardDirect.kind, 'failure');
    assert.equal(deniedGuardDirect.reasonCode, 'policy-unavailable');
    const prodComp = createUC01ProductionAssessor({
      binding,
      catalogDigest: sha256Text(JSON.stringify(CATALOG)),
      limits: LIMITS,
      pricing: PRICING,
      ceiling,
      repoRoot: fx.repoRoot,
      storeRoot: fx.storeRoot,
      excerptStore,
      verifySnapshot: async () => false,
      snapshotManifest: new Map(),
      modelAdapter: trustedModel,
    });
    assert.equal(prodComp.status, 'ready');
    const deniedReportText = 'Test issue\n\nBody';
    const deniedInv: Invocation = {
      schemaVersion: 'uc01-draft-v1',
      taskId: binding.taskId,
      runId: binding.runId,
      invocationId: 'inv-pol-comp',
      repositoryId: binding.repositoryId,
      issue: { id: 'iss-pol-comp', title: 'Test issue', originalReport: deniedReportText, reportDigest: sha256Text(deniedReportText) },
      suppliedEvidence: [],
      answers: [],
      continuationRef: undefined,
    };
    if (prodComp.status === 'ready') {
      const compOut = await prodComp.assessor.assessIssue(deniedInv, {
        ...binding,
        catalog: CATALOG,
        limits: LIMITS,
        evidenceRegistry: buildUC01IntakeEvidence(deniedInv, excerptStore),
        continuation: undefined,
      });
      assert.equal(compOut.status, 'conflict');
    }
    let allowCalled = false;
    const out = await new IssueAssessor({
      ports: {
        ...createUC01PolicyGuardAdapter({
          allow: () => {
            allowCalled = true;
            return { ok: false, status: 'denied', reasonCode: 'policy-denied' };
          },
        }),
        ...createUC01DurableAccountingAdapter({ storeRoot: fx.storeRoot }),
        ...spiedModel,
        ...createUC01RealRepositoryAdapter({ repoRoot: fx.repoRoot, repositoryId: binding.repositoryId, snapshotDigest: fx.snapshotDigest, excerptStore }),
        ...createUC01DurableContinuationAdapter(fx.storeRoot),
        ...createUC01SafeTelemetryAdapter(),
        provenance: 'mock',
      },
      excerpts: { resolveExcerpt: ev => excerptStore.get(ev.safeExcerptRef) },
      now: Date.now,
      profileId: 'uc01-fixture-v1',
      ceiling: { inputTokens: 500, outputTokens: 250, totalTokens: 750, costUnits: 750, pricingId: 'uc01-fixture-token-units-v1' },
    }).assessIssue(
      {
        schemaVersion: 'uc01-draft-v1',
        taskId: binding.taskId,
        runId: binding.runId,
        invocationId: 'inv-pol',
        repositoryId: binding.repositoryId,
        issue: { id: 'iss-pol', title: 'Test issue', originalReport: 'Test issue\n\nBody', reportDigest: sha256Text('Test issue\n\nBody') },
        suppliedEvidence: [],
        answers: [],
        continuationRef: undefined,
      },
      {
        ...binding,
        catalog: CATALOG,
        limits: fixtureLimits,
        evidenceRegistry: buildUC01IntakeEvidence(
          {
            invocationId: 'inv-pol',
            issue: { id: 'iss-pol', title: 'Test issue', originalReport: 'Test issue\n\nBody', reportDigest: sha256Text('Test issue\n\nBody') },
            suppliedEvidence: [],
            answers: [],
          },
          excerptStore,
        ).map(e => ({ ...e, provenance: 'mock' as const })),
        continuation: undefined,
      },
    );
    assert.equal(allowCalled, true);
    assert.equal(out.status, 'denied');
    if (out.status === 'denied') {
      assert.equal(out.reasonCode, 'policy-denied');
    }
    assert.equal(modelCalled, false);

    const inv: Invocation = {
      schemaVersion: 'uc01-draft-v1',
      taskId: binding.taskId,
      runId: binding.runId,
      invocationId: 'inv-pol',
      repositoryId: binding.repositoryId,
      issue: { id: 'iss-pol', title: 'Test issue', originalReport: 'Test issue\n\nBody', reportDigest: sha256Text('Test issue\n\nBody') },
      suppliedEvidence: [],
      answers: [],
      continuationRef: undefined,
    };
    // Real model adapter over injected fetch
    const model = createUC01RealModelAdapter({
      apiKey: 'sk-test-key-1234',
      pricing: PRICING,
      fetch: async () =>
        new Response(
          JSON.stringify({
            content: [{ type: 'text', text: '{"kind":"tool-request","request":{"kind":"read","path":"src/auth.py"}}' }],
            usage: { input_tokens: 40, output_tokens: 20 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    });
    const op: OperationContext = {
      ...binding,
      invocationId: 'inv-m',
      operationId: 'op-m',
      requestId: 'req-m',
      deadlineEpochMs: Date.now() + 5000,
      limits: LIMITS,
    };
    const res = (await model.proposeAssessment(
      op,
      { kind: 'admitted', admissionRef: 'adm', requestId: 'req-m', contextDigest: 'a'.repeat(64) },
      { role: 'triage', invocation: inv, evidence: [], priorQuestions: [], catalog: CATALOG, reservationRef: 'res-m' },
    )) as { kind: string; usage: { totalTokens: number } };
    assert.equal(res.kind, 'tool-request');
    assert.equal(res.usage.totalTokens, 60);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test('T012 interrupted reservation retains charge across restart and unregistered model adapter is denied', async () => {
  const fx = makeFixtureRepo();
  try {
    const ceiling = { inputTokens: 1000, outputTokens: 500, totalTokens: 1500, costUnits: priceUsage(PRICING, 1000, 500) ?? 20, pricingId: PRICING.pricingId };
    const binding = {
      taskId: 'uc01-res-task',
      runId: 'uc01-res-run-1',
      repositoryId: 'repo-int',
      workspaceId: 'ws-int',
      repositorySnapshotDigest: fx.snapshotDigest,
      configId: 'cfg-int',
      configVersion: '1',
      policyId: 'pol-int',
      policyVersion: '1',
      accountingRef: 'acct-int',
    };

    // 1. Both unregistered model adapter and injected-fetch test transport must be denied at production composition
    const deniedArbitrary = createUC01ProductionAssessor({
      binding,
      catalogDigest: sha256Text(JSON.stringify(CATALOG)),
      limits: LIMITS,
      pricing: PRICING,
      ceiling,
      repoRoot: fx.repoRoot,
      storeRoot: fx.storeRoot,
      verifySnapshot: async () => true,
      snapshotManifest: new Map(),
      policyOptions: { allow: () => ({ ok: true }) },
      modelAdapter: {
        async proposeAssessment() {
          return {};
        },
      },
    });
    assert.equal(deniedArbitrary.status, 'denied');

    const deniedInjectedFetch = createUC01ProductionAssessor({
      binding,
      catalogDigest: sha256Text(JSON.stringify(CATALOG)),
      limits: LIMITS,
      pricing: PRICING,
      ceiling,
      repoRoot: fx.repoRoot,
      storeRoot: fx.storeRoot,
      verifySnapshot: async () => true,
      snapshotManifest: new Map(),
      policyOptions: { allow: () => ({ ok: true }) },
      modelAdapter: createUC01RealModelAdapter({
        apiKey: 'sk-injected-test',
        pricing: PRICING,
        fetch: async () => new Response('{}', { status: 200 }),
      }),
    });
    assert.equal(deniedInjectedFetch.status, 'denied');

    // 2. Missing policy allow callback denies action
    const guardNoPolicy = createUC01PolicyGuardAdapter();
    const op: OperationContext = {
      ...binding,
      invocationId: 'inv-1',
      operationId: 'op-1',
      requestId: 'req-1',
      deadlineEpochMs: Date.now() + 10000,
      limits: LIMITS,
    };
    const deniedGuard = (await guardNoPolicy.guard(op, { kind: 'model', inputDigest: 'a'.repeat(64) })) as { kind: string; status: string; reasonCode: string };
    assert.equal(deniedGuard.kind, 'failure');
    assert.equal(deniedGuard.status, 'denied');
    assert.equal(deniedGuard.reasonCode, 'policy-unavailable');

    // 3. Interrupt after durable reservation before settlement, then restart over same storeRoot
    const acct1 = createUC01DurableAccountingAdapter({ storeRoot: fx.storeRoot, maxTokensPerTask: 2000, maxCostPerTask: 100 });
    const guard = createUC01PolicyGuardAdapter({ allow: () => ({ ok: true }) });
    const adm = (await guard.guard(op, { kind: 'model', inputDigest: 'a'.repeat(64) })) as {
      kind: 'admitted';
      admissionRef: string;
      requestId: string;
      contextDigest: string;
    };
    const reserved = (await acct1.reserve(op, adm, ceiling)) as { kind: string; reservationRef: string };
    assert.equal(reserved.kind, 'reserved');

    // Restart with fresh accounting adapter over same storeRoot before settlement
    const acct2 = createUC01DurableAccountingAdapter({ storeRoot: fx.storeRoot, maxTokensPerTask: 2000, maxCostPerTask: 100 });
    // Duplicate reserve with same requestId must conflict
    const dupReserve = (await acct2.reserve(op, adm, ceiling)) as { kind: string; status: string; reasonCode: string };
    assert.equal(dupReserve.kind, 'failure');
    assert.equal(dupReserve.status, 'conflict');

    // A second request exceeding remaining allowance (2000 - 1500 = 500 < 1500) must be exhausted
    const op2: OperationContext = { ...op, requestId: 'req-2', operationId: 'op-2' };
    const adm2 = (await guard.guard(op2, { kind: 'model', inputDigest: 'b'.repeat(64) })) as {
      kind: 'admitted';
      admissionRef: string;
      requestId: string;
      contextDigest: string;
    };
    const exhausted = (await acct2.reserve(op2, adm2, ceiling)) as { kind: string; status: string };
    assert.equal(exhausted.kind, 'failure');
    assert.equal(exhausted.status, 'exhausted');

    // Unknown usage settles as uncertain and retains full reservation
    const settledUnknown = (await acct2.settle(op, reserved.reservationRef, {
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      costUnits: 0,
      state: 'uncertain',
      reservationRef: reserved.reservationRef,
    })) as { kind: string; status: string; reasonCode: string };
    assert.equal(settledUnknown.kind, 'failure');
    assert.equal(settledUnknown.status, 'uncertain');
    assert.equal(settledUnknown.reasonCode, 'usage-uncertain');

    // Verify after uncertain settlement that exactly 1500 tokens remain charged across a fresh adapter
    const acct3 = createUC01DurableAccountingAdapter({ storeRoot: fx.storeRoot, maxTokensPerTask: 2000, maxCostPerTask: 100 });
    const op3: OperationContext = { ...op, requestId: 'req-3', operationId: 'op-3' };
    const adm3 = (await guard.guard(op3, { kind: 'model', inputDigest: 'c'.repeat(64) })) as {
      kind: 'admitted';
      admissionRef: string;
      requestId: string;
      contextDigest: string;
    };
    const overCapCeiling = { inputTokens: 251, outputTokens: 250, totalTokens: 501, costUnits: 5, pricingId: PRICING.pricingId };
    const stillExhausted = (await acct3.reserve(op3, adm3, overCapCeiling)) as { kind: string; status: string };
    assert.equal(stillExhausted.kind, 'failure');
    assert.equal(stillExhausted.status, 'exhausted');
    const op4: OperationContext = { ...op, requestId: 'req-4', operationId: 'op-4' };
    const adm4 = (await guard.guard(op4, { kind: 'model', inputDigest: 'd'.repeat(64) })) as {
      kind: 'admitted';
      admissionRef: string;
      requestId: string;
      contextDigest: string;
    };
    const exactRemainingCeiling = { inputTokens: 250, outputTokens: 250, totalTokens: 500, costUnits: 5, pricingId: PRICING.pricingId };
    const fitsExactRemaining = (await acct3.reserve(op4, adm4, exactRemainingCeiling)) as { kind: string };
    assert.equal(fitsExactRemaining.kind, 'reserved');
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});
