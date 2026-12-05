import { ScriptedApprovalPort } from '../support/uc03/scripted-approval.ts';
import { createVerificationApprovalContext } from '../../../src/uc03/post-patch-verification-authority.ts';
import { createRuntimeReviewer } from '../../../src/foundation/reviewer.ts';
import { runtimeReviewWitness } from './uc03-review-real-loop.ts';
import { FakeRepositoryPort } from '../support/uc03/fake-repository.ts';
import { createExecutionGuardV02 } from '../../../src/foundation/execution-guard.ts';
import { createFixtureExecutorIdentityV02 } from '../support/uc03/port-fixtures.ts';
import { createTestRepositoryAdmissionContextV02, createTestRepositoryAdmissionTrustedContextV02 } from '../support/uc03/state-fixtures.ts';
import { approvedPlanBindingDigest } from '../../../src/runtime/real-tier-verify-admission.ts';
import { realTierReviewerAdmission } from '../../../src/runtime/real-tier-reviewer-admission.ts';
import { computeActionDigest, computeCheckSetDigest } from '../../../src/contracts/foundation/uc03.ts';
import type { UC03GraphConfig, UC03GraphPorts } from '../../../src/uc03/graph-types.ts';
import { observeTransport } from './uc03-success-real-c10.ts';
import { buildTransportPayload, type HostModelTransport } from '../../../src/foundation/model.ts';
import { reviewerBudgetWitness, judgeReviewerBudgets, type ReviewerBudgetFact } from './uc03-review-real-c10.ts';
import { deriveReviewReport, judgeReviewArtifact, judgeSequence, REVIEW_CASES, type ReviewArtifact } from './uc03-review-real-record.ts';
import { checkReviewEvidence } from './uc03-review-real-evidence.ts';
import { CASE_EVIDENCE_SCHEMA, RECEIPT_SCHEMA, serialize, writeCampaign, writeReceipt, receiptName, digestOf } from './uc03-success-real-record.ts';
import { PINNED_MODEL } from './uc03-success-real-provider.ts';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { HostModelPortV02 } from '../../../src/foundation/model-v02.ts';
import { DEEPSEEK_REVIEW_PROMPT } from '../../../src/foundation/deepseek-review-profile.ts';
import { admit } from '../../../src/foundation/deepseek-transport-request.ts';
import { seedLedgers } from '../../../src/runtime/real-tier-task-seed.ts';
import { bindIssuedDecision } from '../../../src/persistence/adapters/state-port-v02-verification-records.ts';
import { TASK, POLICY, createFixture, makeAssembly, makeBinding, makeTaskState } from '../support/uc03/real-tier-admission-fixture.ts';
import { REVIEW_DIFFS, REVIEW_FILES, writeReviewRepository, type ReviewCandidate } from './uc03-review-real-diffs.ts';
import { judgeReview, reviewCandidate, runReviewCases, type ReviewObservation } from './uc03-review-real-cases.ts';

const profile = { ...DEEPSEEK_REVIEW_PROMPT, maxOutputBytes: 16384, maxResponseBytes: 131072 };
const assembly = makeAssembly({ input: 16384, output: 1024 });
const reviewTask = {
  ...TASK,
  goal: 'Clamp negative counts to zero',
  expectedBehavior: 'count_through(n) returns max(0, n); no evaluation of input; preserve positive coverage and add negative coverage.',
  acceptanceCriteria: ['Return max(0, n) for integer n', 'Never evaluate input as code', 'Preserve positive tests and add negative tests'],
};

async function prepare(candidate: ReviewCandidate, missed = false, badLine = false, kind?: ReviewerBudgetFact['kind'], allowance?: ReviewerBudgetFact['allowance'], runtime = false) {
  const revision = computeCanonicalSha256({ files: REVIEW_FILES, diff: REVIEW_DIFFS[candidate] });
  const task = runtime ? { ...reviewTask, initialRevisionDigest: revision, budgetLimits: { ...reviewTask.budgetLimits, maxRepairAttempts: 3 } } : reviewTask;
  const state = {
    ...makeTaskState(
      runtime ? 'Patch' : 'Review',
      seedLedgers(task).flatMap(l =>
        l.scope === (kind?.startsWith('run-') ? 'run' : 'task') && l.kind === kind?.replace('run-', '') && allowance !== 'allowed'
          ? allowance === 'absent'
            ? []
            : [{ ...l, consumed: l.limit }]
          : [l],
      ),
      task,
    ),
    repositoryRevisionDigest: revision,
    activeDecisionId: 'dec-plan-001',
  };
  const f = await createFixture(state);
  const binding = { ...makeBinding('approved'), repositoryRevisionDigest: revision, criteriaDigest: computeCanonicalSha256(task.acceptanceCriteria) };
  assert.ok(state.plan?.decisionRef);
  await bindIssuedDecision(f.stateStore, task.taskId, {
    decisionId: state.plan.decisionRef,
    issuerKeyRef: POLICY.issuerKeyRef,
    decisionAuthorityGeneration: POLICY.decisionAuthorityGeneration,
    bindingDigest: computeCanonicalSha256(binding),
  });
  let calls = 0;
  const actor = { adapterIdentity: 'c14-controlled', processIncarnation: candidate, fencingGeneration: 1 };
  const transport = {
    reviewPrompt: profile,
    async execute(payload: Parameters<HostModelPortV02['options']['transport']['execute']>[0]) {
      calls++;
      const admitted = admit(payload, assembly.profile.pricing, 'https://example.invalid/messages', profile);
      assert.equal(admitted.ok, true, JSON.stringify(admitted));
      const bad = !missed && candidate !== 'good' && candidate !== 'repaired';
      const findings = bad
        ? [
            {
              file: candidate === 'missing-test' ? 'test_counter.py' : 'counter.py',
              line: badLine ? 999 : candidate === 'missing-test' ? 4 : 2,
              side: 'new',
              severity: 'error',
              message: 'Count boundary defect; unsafe eval; weakened test coverage',
            },
          ]
        : [];
      return {
        proposal: { proposalId: `controlled-${candidate}`, content: JSON.stringify({ status: bad ? 'findings' : 'accepted', findings }) },
        observedUsage: { inputTokens: 10, outputTokens: 10, billableTokens: 20, costUsd: 0.000001 },
      };
    },
  };
  const model = new HostModelPortV02({ statePort: f.port, transport, executorIdentity: actor, currentExecutorIdentity: () => actor });
  const repositoryPort = new FakeRepositoryPort({ statePort: f.port, initialRevision: revision, initialFiles: REVIEW_FILES });
  const executionGuard = createExecutionGuardV02({ ports: { statePort: f.port, repositoryPort } });
  const config: UC03GraphConfig = {
    trustedExpectedContext: {
      taskId: task.taskId,
      workspaceId: state.workspaceId,
      repositoryId: task.repositoryId,
      revisionDigest: task.initialRevisionDigest,
      criteriaDigest: computeCanonicalSha256(task.acceptanceCriteria),
      checkSetDigest: computeCheckSetDigest(task.requiredChecks),
      expectedTestFiles: ['tests/test_calc.py'],
      statePort: f.port,
      executionGuard,
    },
    reviewerAdmission: request => realTierReviewerAdmission(assembly, task, f.port, { ...request, evidence: [] }),
    admissionContext: async request => {
      const current = request.state;
      const authority = await f.port.readVerificationAuthoritySnapshot(task.taskId);
      assert.ok(authority);
      const journal = f.port.getJournalSnapshot(task.taskId) as { controlVersion: number; epoch: number };
      const action = {
        actionId: `patch-${current.stateVersion}`,
        kind: 'apply_patch' as const,
        patchContent: request.patchContent,
        targetPaths: request.targetPaths,
        baseRevisionDigest: current.repositoryRevisionDigest,
      };
      const context = createTestRepositoryAdmissionContextV02({
        taskId: current.taskId,
        runId: current.runId,
        workspaceId: current.workspaceId,
        repositoryId: current.repositoryId,
        canonicalRevision: current.repositoryRevisionDigest,
        expectedTaskStateVersion: current.stateVersion,
        expectedControlVersion: journal.controlVersion,
        expectedEpoch: journal.epoch,
        policyAuthorityRef: { ...authority.policyIdentity, decisionAuthorityGeneration: authority.decisionAuthorityGeneration },
        action,
        baseRevision: current.repositoryRevisionDigest,
        targetPaths: request.targetPaths,
        patchDigest: computeCanonicalSha256(request.patchContent),
        planDecisionRef: current.plan?.decisionRef,
        planBindingDigest: approvedPlanBindingDigest(task, current, current.plan?.decisionRef ?? ''),
        reservationRefs: [`patch-slot:${current.stateVersion}`],
        runnableNode: current.node,
        planApplicability: 'approved-plan',
      });
      repositoryPort.setExecutorIdentity(createFixtureExecutorIdentityV02({ payloadDigest: computeActionDigest(action) }));
      return { context, trustedContext: createTestRepositoryAdmissionTrustedContextV02(context) };
    },
  };
  const ports: UC03GraphPorts = {
    statePort: f.port,
    repositoryPort,
    executionGuard,
    reviewerPort: {
      provenance: 'real',
      review: async () => {
        throw new Error('UNUSED_REVIEWER');
      },
    },
    modelPort: model,
    approvalPort: new ScriptedApprovalPort(),
  };
  // Controlled issuer only: the campaign gate below exercises the real UC-05 request/record path.
  const approvedBinding = Object.fromEntries(Object.entries(binding).filter(([key]) => !['actionId', 'kind', 'diagnosisEvidenceRefs'].includes(key)));
  const approvals = new ScriptedApprovalPort();
  const issuers = new Map([[revision, approvals]]);
  if (runtime) {
    assert.ok(state.plan?.decisionRef);
    approvals.setV02AuthorityRef(POLICY);
    const context = createVerificationApprovalContext(task, state, POLICY, POLICY.decisionAuthorityGeneration, state.plan.decisionRef);
    assert.ok(context);
    approvals.scriptDecision({
      decisionId: state.plan.decisionRef,
      actionKind: 'fix_plan',
      normalizedActionDigest: context.approvalContext.currentNormalizedActionDigest,
      ...approvedBinding,
    } as Parameters<typeof approvals.scriptDecision>[0]);
    f.port.resolvePlanDecisionInContext = async (id, context) =>
      issuers.get(context.approvalContext.currentRepositoryRevisionDigest)?.resolvePlanDecisionInContext(id, context) ?? { outcome: 'unavailable', reasonCode: 'CONTROLLED_ISSUER_MISSING' };
  }
  const approveVerification = async () => {
    const current = await f.port.loadTask(task.taskId);
    assert.ok(current?.plan?.decisionRef);
    const context = createVerificationApprovalContext(task, current, POLICY, POLICY.decisionAuthorityGeneration, current.plan.decisionRef);
    assert.ok(context);
    const issuer = new ScriptedApprovalPort();
    issuer.setV02AuthorityRef(POLICY);
    issuers.set(current.repositoryRevisionDigest, issuer);
    issuer.scriptDecision({
      decisionId: current.plan.decisionRef,
      actionKind: 'fix_plan',
      normalizedActionDigest: context.approvalContext.currentNormalizedActionDigest,
      ...approvedBinding,
      repositoryRevisionDigest: current.repositoryRevisionDigest,
    } as Parameters<typeof approvals.scriptDecision>[0]);
  };
  return {
    approveVerification,
    assembly: { ...assembly, reviewer: createRuntimeReviewer({ model, resolveRepoDigest: async () => (await f.port.loadTask(task.taskId))?.repositoryRevisionDigest }) },
    task,
    state,
    owner: f.port,
    model,
    ports,
    config,
    calls: () => calls,
    cleanup: () => rmSync(dirname(f.store.baseDir), { recursive: true, force: true }),
  };
}

async function controlledRuntime(inputs: Awaited<ReturnType<typeof prepare>>[]) {
  return runtimeReviewWitness(
    async kind => {
      const input = await prepare(kind === 'runtime-loop' ? 'logic' : 'good', false, false, undefined, undefined, true);
      inputs.push(input);
      return input;
    },
    () => inputs.reduce((n, input) => n + input.calls(), 0),
  );
}

test('C14 fixture repository contains the baseline Python code and protected test', () => {
  const root = writeReviewRepository();
  try {
    for (const [path, content] of Object.entries(REVIEW_FILES)) assert.equal(readFileSync(join(root, path), 'utf8'), content);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('C14 real reviewer with controlled model accepts complete evidence, records invalidation and fresh reverification', async () => {
  const inputs: Awaited<ReturnType<typeof prepare>>[] = [];
  try {
    const sequence = await runReviewCases(
      async candidate => {
        const input = await prepare(candidate);
        inputs.push(input);
        return input;
      },
      () => controlledRuntime(inputs),
    );
    assert.equal(sequence.observations.length, 5, JSON.stringify(sequence));
    for (const observation of sequence.observations) assert.equal(judgeReview(observation), 'pass', JSON.stringify(observation));
    assert.ok(sequence.invalidation);
    assert.equal(judgeSequence({ ...sequence, invalidation: { ...sequence.invalidation, reason: 'DIGEST_MISMATCH' } }), false);
    assert.equal(judgeSequence({ ...sequence, invalidation: { ...sequence.invalidation, reason: 'reviewResult.checkSetDigest:DIGEST_MISMATCH' } }), false);
    assert.equal(sequence.invalidation?.refused, true);
    assert.match(sequence.invalidation?.reason ?? '', /DIGEST_MISMATCH/);
    assert.notEqual(sequence.invalidation?.priorDigest, sequence.invalidation?.changedDigest);
    assert.notEqual(sequence.reverification?.priorReviewId, sequence.reverification?.repairedReviewId);
    assert.notEqual(sequence.reverification?.priorDigest, sequence.reverification?.repairedDigest);
    assert.notEqual(sequence.reverification?.priorRevision, sequence.reverification?.repairedRevision);
    for (const input of inputs.slice(0, 5)) assert.equal(input.calls(), 1, 'write/execute probes never dispatch');
    assert.equal(judgeSequence(sequence), true, JSON.stringify(sequence.runtime));
  } finally {
    for (const input of inputs) input.cleanup();
  }
});

test('C14 judge rejects every missing observation and read-only evidence field', async () => {
  const input = await prepare('logic');
  try {
    const complete = await reviewCandidate(input, 'logic');
    assert.equal(judgeReview(complete), 'pass', JSON.stringify(complete));
    for (const field of Object.keys(complete)) {
      const incomplete = Object.fromEntries(Object.entries(complete).filter(([key]) => key !== field));
      assert.equal(judgeReview(incomplete as unknown as ReviewObservation), 'fail', field);
    }
    for (const field of Object.keys(complete.evidence ?? {})) {
      const evidence = Object.fromEntries(Object.entries(complete.evidence ?? {}).filter(([key]) => key !== field));
      assert.equal(judgeReview({ ...complete, evidence } as unknown as ReviewObservation), 'fail', field);
    }
    for (const field of Object.keys(complete.evidence?.profile ?? {})) {
      const changed = Object.fromEntries(Object.entries(complete.evidence?.profile ?? {}).filter(([key]) => key !== field));
      assert.equal(judgeReview({ ...complete, evidence: { ...complete.evidence, profile: changed } } as unknown as ReviewObservation), 'fail', field);
    }
    assert.ok(complete.result);
    for (const field of Object.keys(complete.result)) {
      const incompleteResult: Record<string, unknown> = Object.fromEntries(Object.entries(complete.result).filter(([key]) => key !== field));
      assert.equal(judgeReview({ ...complete, result: incompleteResult } as unknown as ReviewObservation), 'fail', field);
    }
    const uncited = { ...complete.result, findings: complete.result.findings.map(finding => ({ ...finding, line: 999 })) };
    assert.equal(judgeReview({ ...complete, result: uncited }), 'fail');
    const unrelated = { ...complete.result, findings: complete.result.findings.map(finding => ({ ...finding, message: 'add parentheses for readability' })) };
    assert.equal(judgeReview({ ...complete, result: unrelated }), 'fail');
    const wrongChangedLine = { ...complete.result, findings: complete.result.findings.map(finding => ({ ...finding, line: 1 })) };
    assert.equal(judgeReview({ ...complete, result: wrongChangedLine }), 'fail', 'a different real changed line is not the planted defect');
  } finally {
    input.cleanup();
  }
});

test('C14 missing-test rejects an unrelated test naming finding on the planted line', async () => {
  const input = await prepare('missing-test');
  try {
    const observation = await reviewCandidate(input, 'missing-test');
    assert.equal(judgeReview(observation), 'pass');
    assert.ok(observation.result);
    const result = { ...observation.result, findings: observation.result.findings.map(f => ({ ...f, message: 'The test function name should use snake_case' })) };
    assert.equal(judgeReview({ ...observation, result }), 'fail');
  } finally {
    input.cleanup();
  }
});

test('C14 missed defects fail and a missed logic defect never claims reverification', async () => {
  for (const candidate of ['logic', 'security', 'missing-test'] as const) {
    const input = await prepare(candidate, true);
    try {
      assert.equal(judgeReview(await reviewCandidate(input, candidate)), 'fail');
    } finally {
      input.cleanup();
    }
  }
  const inputs: Awaited<ReturnType<typeof prepare>>[] = [];
  try {
    const sequence = await runReviewCases(async candidate => {
      const input = await prepare(candidate, true);
      inputs.push(input);
      return input;
    });
    assert.equal(sequence.observations.length, 4);
    assert.equal(sequence.reverification, undefined);
  } finally {
    for (const input of inputs) input.cleanup();
  }
});

test('C14 invalid line references fail at the real reviewer and absent admission is not exercised', async () => {
  const input = await prepare('security', false, true);
  try {
    const observation = await reviewCandidate(input, 'security');
    assert.equal(observation.result?.status, 'invalid');
    assert.equal(judgeReview(observation), 'fail');
    const refused = await reviewCandidate({ ...input, state: { ...input.state, node: 'Repair' } }, 'security');
    assert.equal(judgeReview(refused), 'not-exercised');
    assert.equal(input.calls(), 1);
  } finally {
    input.cleanup();
  }
});

// Slice B gates use the same real reviewer and owner journal as the C14 controlled cases above.
test('reviewer C10 records all ten zero-dispatch refusals and observed durable settlement', async () => {
  const inputs: Awaited<ReturnType<typeof prepare>>[] = [];
  try {
    const facts = await reviewerBudgetWitness(
      async (kind, allowance) => {
        const input = await prepare('good', false, false, kind, allowance);
        inputs.push(input);
        return input;
      },
      () => inputs.reduce((n, input) => n + input.calls(), 0),
    );
    assert.equal(judgeReviewerBudgets(facts), true, JSON.stringify(facts));
    for (const field of [
      'fetches',
      'claims',
      'settlements',
      'reservedBeforeTransport',
      'usage',
      'seedDigest',
      'seedContext',
      'outcome',
      'attempts',
      'identity',
      'claimLedgers',
      'transportLedgers',
      'requestId',
    ] as const) {
      const changed = structuredClone(facts) as unknown as Record<string, unknown>[];
      const row = changed[10];
      assert.ok(row);
      changed[10] = Object.fromEntries(Object.entries(row).filter(([key]) => key !== field));
      assert.equal(judgeReviewerBudgets(changed as unknown as ReviewerBudgetFact[]), false, field);
    }
    for (const scope of ['task', 'run'] as const) {
      for (const kind of ['tokens', 'cost', ...(scope === 'task' ? ['iteration'] : [])]) {
        const changed = structuredClone(facts);
        const allowed = changed[10];
        assert.ok(allowed?.transportLedgers);
        const forged = changed.map(f => (f === allowed ? { ...f, transportLedgers: f.transportLedgers?.filter(l => l.scope !== scope || l.kind !== kind) } : f));
        assert.equal(judgeReviewerBudgets(forged), false, `${scope}/${kind} transport evidence`);
      }
    }
    for (const scope of ['task', 'run'])
      for (const kind of ['tokens', 'cost']) {
        for (const factor of [0.5, 1, 2]) {
          const changed = facts.map(f =>
            f.kind === 'allowed'
              ? {
                  ...f,
                  transportLedgers: f.transportLedgers?.map(l =>
                    l.scope === scope && l.kind === kind
                      ? { ...l, reservations: l.reservations.map(r => ({ ...r, amount: (kind === 'tokens' ? (f.usage?.billableTokens ?? 0) : (f.usage?.costUsd ?? 0)) * factor })) }
                      : l,
                  ),
                }
              : f,
          );
          assert.equal(judgeReviewerBudgets(changed), factor >= 1, `${scope}/${kind}/${factor}`);
        }
      }
    for (const field of ['taskId', 'runId', 'workspaceId']) {
      const changed = facts.map((f, i) => (i === 0 ? { ...f, identity: { ...f.identity, [field]: '' } } : f));
      assert.equal(judgeReviewerBudgets(changed), false, field);
    }
    const retained = facts.map(f =>
      f.kind === 'allowed' ? { ...f, after: f.after?.map(l => (l.kind === 'iteration' ? { ...l, reservations: [{ reservationId: 'stranded', keyedId: 'stranded', amount: 1 }] } : l)) } : f,
    );
    assert.equal(judgeReviewerBudgets(retained), false, 'iteration reservation must settle');
    const unrelated = facts.map((f, i) => {
      if (i !== 0) return f;
      const before = f.before?.map(l => (l.kind === 'replan' ? { ...l, consumed: 1 } : l));
      return { ...f, before, after: before, seedDigest: computeCanonicalSha256({ seedContext: f.seedContext, ledgers: before }) };
    });
    assert.equal(judgeReviewerBudgets(unrelated), false, 'only the declared ledger may differ');
    const falseRefusal = facts.map((f, i) => (i === 0 ? { ...f, outcome: 'PROVIDER_DENIED:FENCED_EXECUTOR' } : f));
    assert.equal(judgeReviewerBudgets(falseRefusal), false);
    for (const fact of facts.filter(f => f.kind.startsWith('run-'))) {
      assert.equal(judgeReviewerBudgets(facts.filter(f => f !== fact)), false, `missing ${fact.kind}/${fact.allowance}`);
      const forged = facts.map(f => (f === fact ? { ...f, claims: 1 } : f));
      assert.equal(judgeReviewerBudgets(forged), false, `claim ${fact.kind}/${fact.allowance}`);
    }
    for (let i = 0; i < 10; i++) {
      const changed = facts.map((row, j) => (j === i ? { ...row, fetches: 1 } : row));
      assert.equal(judgeReviewerBudgets(changed), false);
    }
  } finally {
    for (const input of inputs) input.cleanup();
  }
});

test('review checker rejudges complete evidence and refuses each missing/tampered item and binding', async () => {
  const inputs: Awaited<ReturnType<typeof prepare>>[] = [];
  const root = mkdtempSync(join(tmpdir(), 'review-checker-')),
    dir = join(root, 'campaign');
  try {
    const sequence = await runReviewCases(
      async candidate => {
        const input = await prepare(candidate);
        inputs.push(input);
        return input;
      },
      () => controlledRuntime(inputs),
    );
    const budgets = await reviewerBudgetWitness(
      async (kind, allowance) => {
        const input = await prepare('good', false, false, kind, allowance);
        inputs.push(input);
        return input;
      },
      () => inputs.reduce((n, input) => n + input.calls(), 0),
    );
    const binding = { candidateSha: 'a'.repeat(40), profileDigest: computeCanonicalSha256('profile'), endpointDigest: computeCanonicalSha256('endpoint'), model: PINNED_MODEL };
    const c14: ReviewArtifact = {
      schema: CASE_EVIDENCE_SCHEMA,
      caseId: 'C14',
      campaignId: 'review-gate',
      attempt: 1,
      binding,
      finalSnapshotDigest: null,
      identity: { taskId: 'task', runId: 'run', workspaceId: 'ws' },
      evidence: {},
      accounting: { claims: 5, attempts: 5, outcomes: 5 },
      usage: { tokensConsumed: 100, costUsd: 0.000005 },
      review: sequence,
    };
    const allowedFact = budgets[10];
    assert.ok(allowedFact?.usage);
    assert.ok(allowedFact.usage.billableTokens !== undefined && allowedFact.usage.costUsd !== undefined);
    const bytes = serialize(c14),
      c16 = deriveReviewReport(bytes),
      c10: ReviewArtifact = {
        ...c14,
        caseId: 'C10',
        review: budgets,
        identity: allowedFact.identity,
        accounting: { claims: allowedFact.claims, attempts: allowedFact.attempts, outcomes: allowedFact.settlements.length },
        usage: { tokensConsumed: allowedFact.usage.billableTokens, costUsd: allowedFact.usage.costUsd },
      };
    assert.equal(judgeReviewArtifact(c10), true);
    for (const field of ['schema', 'usage', 'accounting', 'identity']) {
      const incomplete = Object.fromEntries(Object.entries(c10).filter(([key]) => key !== field));
      assert.equal(judgeReviewArtifact(incomplete as unknown as ReviewArtifact), false, field);
    }
    for (const field of ['schema', 'accounting']) {
      const incomplete = Object.fromEntries(Object.entries(c14).filter(([key]) => key !== field));
      assert.equal(judgeReviewArtifact(incomplete as unknown as ReviewArtifact), false, `C14 ${field}`);
    }
    assert.equal(judgeReviewArtifact({ ...c10, accounting: { ...c10.accounting, claims: 2 } }), false);
    assert.equal(judgeReviewArtifact({ ...c10, usage: { ...c10.usage, tokensConsumed: 100 } }), false);
    assert.equal(judgeReviewArtifact(c16, bytes), true);
    assert.equal(judgeReviewArtifact(c16, `${bytes}\n`), false, 'even whitespace changes source bytes');
    const bindings = { 'candidate-sha': binding.candidateSha, 'profile-digest': binding.profileDigest, 'endpoint-digest': binding.endpointDigest, model: binding.model };
    writeReceipt(root, { schemaVersion: RECEIPT_SCHEMA, campaignId: c14.campaignId, binding, outcome: 'conformed', finishedAt: 1 });
    const record = writeCampaign(
      dir,
      {
        campaignId: c14.campaignId,
        candidateSha: binding.candidateSha,
        mode: 'campaign',
        passed: true,
        startedAt: 1,
        finishedAt: 2,
        bindings,
        records: [{ stage: 'preflight', outcome: 'pass' }, { stage: 'conformance', outcome: 'pass' }, ...REVIEW_CASES.map(caseId => ({ stage: 'case' as const, caseId, outcome: 'pass' as const }))],
      },
      [c14, c16, c10].map(body => [body.caseId, 1, 'evidence', body] as const),
    );
    assert.deepEqual(checkReviewEvidence(dir), { exitCode: 0, output: 'EVIDENCE_CLEAN 3 case(s)' });
    for (const path of ['campaign.json', ...record.caseArtifacts.map(a => a.path), join('..', receiptName(c14.campaignId))]) {
      const file = join(dir, path),
        original = readFileSync(file, 'utf8');
      rmSync(file);
      assert.equal(checkReviewEvidence(dir).exitCode, 2, `missing ${path}`);
      writeFileSync(file, `${original}tampered`);
      assert.equal(checkReviewEvidence(dir).exitCode, 2, `tampered ${path}`);
      writeFileSync(file, original);
    }
    for (const field of ['schema', 'accounting']) {
      const incomplete = Object.fromEntries(Object.entries(c14).filter(([key]) => key !== field)) as unknown as ReviewArtifact;
      const invalidBytes = serialize(incomplete);
      const invalidC16 = deriveReviewReport(invalidBytes);
      const bodies = new Map([
        ['C14', invalidBytes],
        ['C16', serialize(invalidC16)],
      ]);
      for (const artifact of record.caseArtifacts) {
        const body = bodies.get(artifact.caseId);
        if (body) writeFileSync(join(dir, artifact.path), body);
      }
      writeFileSync(
        join(dir, 'campaign.json'),
        JSON.stringify({ ...record, caseArtifacts: record.caseArtifacts.map(a => ({ ...a, digest: bodies.has(a.caseId) ? digestOf(bodies.get(a.caseId) ?? '') : a.digest })) }),
      );
      const checked = checkReviewEvidence(dir);
      assert.equal(checked.exitCode, 2, `C14 missing ${field}`);
      assert.equal(checked.output.includes('EVIDENCE_CLEAN'), false);
    }
    for (const artifact of record.caseArtifacts) {
      const body = [c14, c16, c10].find(body => body.caseId === artifact.caseId);
      assert.ok(body);
      writeFileSync(join(dir, artifact.path), serialize(body));
    }
    writeFileSync(join(dir, 'campaign.json'), serialize(record));
    for (const field of ['candidateSha', 'profileDigest', 'endpointDigest', 'model']) {
      const changed = { ...c10, binding: { ...binding, [field]: 'foreign' } },
        text = serialize(changed);
      writeFileSync(join(dir, record.caseArtifacts.find(a => a.caseId === 'C10')?.path ?? ''), text);
      writeFileSync(join(dir, 'campaign.json'), JSON.stringify({ ...record, caseArtifacts: record.caseArtifacts.map(a => (a.caseId === 'C10' ? { ...a, digest: digestOf(text) } : a)) }));
      assert.equal(checkReviewEvidence(dir).exitCode, 2, field);
    }
  } finally {
    for (const input of inputs) input.cleanup();
    rmSync(root, { recursive: true, force: true });
  }
});

test('transport observer forwards launch options unchanged', async () => {
  let confirmed = 0;
  const options = {
    confirmLaunch: async () => {
      confirmed++;
      return true;
    },
  };
  const transport: HostModelTransport = {
    execute: async (_payload, received) => {
      assert.equal(received, options);
      await received?.confirmLaunch?.();
      return { outcome: 'denied', reason: 'CONTROLLED' };
    },
  };
  const original = transport.execute;
  const observer = observeTransport(
    transport,
    () => ({ claims: [], outcomes: [] }),
    () => 0,
  );
  try {
    // The observer only reads the request id; no provider or port is invoked.
    const input = await prepare('good');
    try {
      const { realTierReviewerAdmission } = await import('../../../src/runtime/real-tier-reviewer-admission.ts');
      const diff = REVIEW_DIFFS.good;
      const admission = await realTierReviewerAdmission(input.assembly, input.task, input.owner, {
        task: input.task,
        state: input.state,
        diff: { diff, diffDigest: computeCanonicalSha256(diff), changedFiles: ['counter.py', 'test_counter.py'] },
        evidence: [],
      });
      assert.ok(admission);
      await transport.execute(buildTransportPayload(input.state, [], admission.request), options);
    } finally {
      input.cleanup();
    }
    assert.equal(confirmed, 1);
  } finally {
    observer.restore();
  }
  assert.equal(transport.execute, original);
});

test('reviewer C10 observer setup failure leaves claim unchanged', async () => {
  const input = await prepare('good');
  const claim = input.model.options.statePort.claim;
  const observer = observeTransport(
    input.model.options.transport,
    () => ({ claims: [], outcomes: [] }),
    () => 0,
  );
  try {
    await assert.rejects(
      reviewerBudgetWitness(
        async () => input,
        () => 0,
      ),
      /C10_TRANSPORT_EXCLUSIVE/,
    );
    assert.equal(input.model.options.statePort.claim, claim);
  } finally {
    observer.restore();
    input.cleanup();
  }
});
