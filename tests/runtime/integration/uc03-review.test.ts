import { reviewerBudgetWitness, judgeReviewerBudgets, type ReviewerBudgetFact } from './uc03-review-real-c10.ts';
import { deriveReviewReport, judgeReviewArtifact, REVIEW_CASES, type ReviewArtifact } from './uc03-review-real-record.ts';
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
const task = {
  ...TASK,
  goal: 'Clamp negative counts to zero',
  expectedBehavior: 'count_through(n) returns max(0, n); no evaluation of input; preserve positive coverage and add negative coverage.',
  acceptanceCriteria: ['Return max(0, n) for integer n', 'Never evaluate input as code', 'Preserve positive tests and add negative tests'],
};

async function prepare(candidate: ReviewCandidate, missed = false, badLine = false, kind?: ReviewerBudgetFact['kind'], allowance?: ReviewerBudgetFact['allowance']) {
  const revision = computeCanonicalSha256({ files: REVIEW_FILES, diff: REVIEW_DIFFS[candidate] });
  const state = {
    ...makeTaskState(
      'Review',
      seedLedgers(task).flatMap(l => (l.scope === 'task' && l.kind === kind && allowance !== 'allowed' ? (allowance === 'absent' ? [] : [{ ...l, consumed: l.limit }]) : [l])),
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
              message: 'Planted defect violates the stated acceptance criteria',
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
  return { assembly, task, state, owner: f.port, model, calls: () => calls, cleanup: () => rmSync(dirname(f.store.baseDir), { recursive: true, force: true }) };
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
    const sequence = await runReviewCases(async candidate => {
      const input = await prepare(candidate);
      inputs.push(input);
      return input;
    });
    assert.equal(sequence.observations.length, 5, JSON.stringify(sequence));
    for (const observation of sequence.observations) assert.equal(judgeReview(observation), 'pass', JSON.stringify(observation));
    assert.equal(sequence.invalidation?.refused, true);
    assert.match(sequence.invalidation?.reason ?? '', /DIGEST_MISMATCH/);
    assert.notEqual(sequence.invalidation?.priorDigest, sequence.invalidation?.changedDigest);
    assert.notEqual(sequence.reverification?.priorReviewId, sequence.reverification?.repairedReviewId);
    assert.notEqual(sequence.reverification?.priorDigest, sequence.reverification?.repairedDigest);
    assert.notEqual(sequence.reverification?.priorRevision, sequence.reverification?.repairedRevision);
    for (const input of inputs) assert.equal(input.calls(), 1, 'write/execute probes never dispatch');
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
test('reviewer C10 records all six zero-dispatch refusals and observed durable settlement', async () => {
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
    for (const field of ['fetches', 'claims', 'settlements', 'reservedBeforeTransport', 'usage'] as const) {
      const changed = structuredClone(facts) as unknown as Record<string, unknown>[];
      const row = changed[6];
      assert.ok(row);
      changed[6] = Object.fromEntries(Object.entries(row).filter(([key]) => key !== field));
      assert.equal(judgeReviewerBudgets(changed as unknown as ReviewerBudgetFact[]), false, field);
    }
    for (let i = 0; i < 6; i++) {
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
    const sequence = await runReviewCases(async candidate => {
      const input = await prepare(candidate);
      inputs.push(input);
      return input;
    });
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
    const bytes = serialize(c14),
      c16 = deriveReviewReport(bytes),
      c10: ReviewArtifact = { ...c14, caseId: 'C10', review: budgets };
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
    for (const field of ['candidateSha', 'profileDigest', 'endpointDigest', 'model']) {
      const changed = { ...c14, binding: { ...binding, [field]: 'foreign' } },
        text = serialize(changed);
      writeFileSync(join(dir, record.caseArtifacts[0]?.path ?? ''), text);
      writeFileSync(join(dir, 'campaign.json'), JSON.stringify({ ...record, caseArtifacts: record.caseArtifacts.map((a, i) => (i ? a : { ...a, digest: digestOf(text) })) }));
      assert.equal(checkReviewEvidence(dir).exitCode, 2, field);
    }
  } finally {
    for (const input of inputs) input.cleanup();
    rmSync(root, { recursive: true, force: true });
  }
});
