import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeCanonicalSha256,
  computeCheckSetDigest,
  type AttemptOutcomeReceiptV02,
  type BugTask,
  type ProviderAdmissionContextV02,
  type ProviderRequest,
  type ProviderUsage,
  type ReviewResult,
  type SourceEvidence,
} from '../../../src/contracts/foundation/uc03.ts';
import { computeContextDigest, type HostModelTransport, type HostProviderConfig } from '../../../src/foundation/model.ts';
import { HostModelPortV02 } from '../../../src/foundation/model-v02.ts';
import { buildReviewerSnapshot, createRuntimeReviewer, parseUnifiedDiff, reviewerContextDigest, usesCanonicalReviewerIngress } from '../../../src/foundation/reviewer.ts';
import { MemoryStatePortV02 } from '../support/uc03/memory-state.ts';
import { createFixtureBugTask, createFixtureSourceEvidence } from '../support/uc03/port-fixtures.ts';
import { ScriptedReviewerPort, ScriptedReviewerPortV02 } from '../support/uc03/scripted-reviewer.ts';
import { createTestAdmissionTaskStateV02, createTestProviderAdmissionContextV02, createTestProviderRequest } from '../support/uc03/state-fixtures.ts';

const REPO_DIGEST = 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const TASK_ID = 'task-calc-001';
const RUN_ID = 'run-001';
const DIFF = [
  '--- a/src/calculator.py',
  '+++ b/src/calculator.py',
  '@@ -1,2 +1,4 @@',
  ' def divide(a, b):',
  '-    return a / b',
  '+    if b == 0:',
  '+        return None',
  '+    return a / b',
  '',
].join('\n');
const USAGE: ProviderUsage = { inputTokens: 100, outputTokens: 20, billableTokens: 120, costUsd: 0.001 };

let sequence = 0;
function nextRequestId(role: string): string {
  return `req-${role}-${++sequence}`;
}

function nextActor(tag: string) {
  return { adapterIdentity: `adapter-${tag}-${sequence}`, processIncarnation: `proc-${tag}-${sequence}`, fencingGeneration: 1 };
}

function verdictPayload(status: 'accepted' | 'findings', findings: readonly unknown[] = [], observedUsage: ProviderUsage = USAGE, extraProposal?: Record<string, unknown>) {
  return {
    proposal: { proposalId: 'msg-1', content: JSON.stringify({ status, findings }), ...(extraProposal ?? {}) },
    observedUsage,
  };
}

function authorityFor(context: ProviderAdmissionContextV02) {
  const identity = context.providerIdentity;
  return {
    policyId: identity.pricingPolicyId,
    policyVersion: identity.pricingPolicyVersion,
    configId: identity.configId,
    configVersion: identity.configVersion,
    issuerKeyRef: identity.issuerKeyRef,
    decisionAuthorityGeneration: identity.decisionAuthorityGeneration,
  };
}

function buildAdmission(options?: {
  task?: BugTask;
  diff?: string;
  evidence?: readonly SourceEvidence[];
  runId?: string;
  controlVersion?: number;
  epoch?: number;
  requestOverrides?: Partial<ProviderRequest>;
  admissionOverrides?: Partial<Record<string, unknown>>;
}): {
  task: BugTask;
  diff: string;
  evidence: readonly SourceEvidence[];
  request: ProviderRequest;
  admission: ProviderAdmissionContextV02;
} {
  const task = options?.task ?? createFixtureBugTask({ taskId: TASK_ID });
  const diff = options?.diff ?? DIFF;
  const evidence = options?.evidence ?? [createFixtureSourceEvidence({ revisionDigest: REPO_DIGEST })];
  const runId = options?.runId ?? RUN_ID;
  const providerRequestId = options?.requestOverrides?.providerRequestId ?? nextRequestId('reviewer');
  const snapshot = buildReviewerSnapshot(task, diff, evidence, REPO_DIGEST, { runId, expectedTaskStateVersion: 1 });
  const request = createTestProviderRequest({
    providerRequestId,
    taskId: task.taskId,
    runId,
    role: 'reviewer',
    purpose: 'final-review',
    modelId: 'model-reviewer-v1',
    configId: 'config-reviewer-v1',
    contextDigest: computeContextDigest(snapshot.state, snapshot.evidence),
    reservationRef: `res-${providerRequestId}`,
    ...options?.requestOverrides,
  });
  const admission = createTestProviderAdmissionContextV02({
    providerRequest: request,
    taskId: task.taskId,
    runId,
    expectedControlVersion: options?.controlVersion ?? 2,
    expectedEpoch: options?.epoch ?? 1,
    ...options?.admissionOverrides,
  });
  return { task, diff, evidence, request, admission };
}

function createHarness(
  admission: ProviderAdmissionContextV02,
  options?: {
    respond?: () => unknown | Promise<unknown>;
    mutateLedgers?: (ledgers: ReturnType<typeof createTestAdmissionTaskStateV02>['budgetLedgers']) => ReturnType<typeof createTestAdmissionTaskStateV02>['budgetLedgers'];
    providerConfig?: HostProviderConfig;
  },
) {
  const dispatches: string[] = [];
  const actor = nextActor('reviewer');
  const baseState = createTestAdmissionTaskStateV02(admission);
  const initialTaskState = options?.mutateLedgers ? { ...baseState, budgetLedgers: options.mutateLedgers(baseState.budgetLedgers) } : baseState;
  const statePort = new MemoryStatePortV02({
    initialTaskState,
    initialControlVersion: admission.expectedControlVersion,
    initialEpoch: admission.expectedEpoch,
    initialAuthorityRef: authorityFor(admission),
  });
  const respond = options?.respond ?? (() => verdictPayload('accepted'));
  const transport: HostModelTransport = {
    async execute(payload) {
      dispatches.push(`${payload.request.role}:${payload.request.configId}:${payload.request.providerRequestId}`);
      return respond();
    },
  };
  const model = new HostModelPortV02({
    statePort,
    transport,
    executorIdentity: actor,
    currentExecutorIdentity: () => actor,
    providerConfig: options?.providerConfig,
  });
  const reviewer = createRuntimeReviewer({ model, resolveRepoDigest: () => REPO_DIGEST });
  return { statePort, model, reviewer, dispatches };
}

test('separate role and config: refuses coder role, purpose, and config mismatches before dispatch and binds reviewerRoleConfigId', async () => {
  const valid = buildAdmission();
  const reviewerConfig: HostProviderConfig = {
    providerId: valid.request.providerId,
    modelId: 'model-reviewer-v1',
    configId: 'config-reviewer-v1',
    pricingPolicyId: valid.request.pricingPolicyId,
  };
  const h = createHarness(valid.admission, { providerConfig: reviewerConfig });

  const coderRoleReq = { ...valid.request, role: 'coder' as const };
  assert.equal((await h.reviewer.review(valid.task, valid.diff, valid.evidence, coderRoleReq, valid.admission)).status, 'invalid');
  assert.equal(h.reviewer.lastFailureReason, 'ROLE_NOT_REVIEWER');

  const coderAdmission = { ...valid.admission, role: 'coder' as const };
  assert.equal((await h.reviewer.review(valid.task, valid.diff, valid.evidence, valid.request, coderAdmission)).status, 'invalid');
  assert.equal(h.reviewer.lastFailureReason, 'ADMISSION_NOT_REVIEWER');

  const wrongPurpose = buildAdmission({ requestOverrides: { purpose: 'investigate-and-propose' } });
  const purposeRes = await h.reviewer.review(wrongPurpose.task, wrongPurpose.diff, wrongPurpose.evidence, wrongPurpose.request, wrongPurpose.admission);
  assert.equal(purposeRes.status, 'invalid');
  assert.equal(h.reviewer.lastFailureReason, 'REQUEST_REJECTED:REQUEST_IDENTITY_MISMATCH');

  const blankConfig = { ...valid.admission, providerIdentity: { ...valid.admission.providerIdentity, configId: '   ' } };
  assert.equal((await h.reviewer.review(valid.task, valid.diff, valid.evidence, valid.request, blankConfig)).status, 'invalid');
  assert.equal(h.reviewer.lastFailureReason, 'ADMISSION_NOT_REVIEWER');

  const coderConfigMismatch = buildAdmission({ requestOverrides: { configId: 'config-coder-v1' } });
  const configRes = await h.reviewer.review(coderConfigMismatch.task, coderConfigMismatch.diff, coderConfigMismatch.evidence, coderConfigMismatch.request, coderConfigMismatch.admission);
  assert.equal(configRes.status, 'invalid');
  assert.match(h.reviewer.lastFailureReason ?? '', /^PROVIDER_INVALID:REQUEST_IDENTITY_MISMATCH/);

  assert.equal(h.dispatches.length, 0);
  assert.equal(h.statePort.getJournalSnapshot().claims.length, 0);

  const ok = await h.reviewer.review(valid.task, valid.diff, valid.evidence, valid.request, valid.admission);
  assert.equal(ok.status, 'accepted');
  assert.equal(ok.reviewerRoleConfigId, 'config-reviewer-v1');
  assert.equal(Object.isFrozen(ok), true);
  assert.equal(h.dispatches.length, 1);
  assert.equal(usesCanonicalReviewerIngress(h.reviewer), false);
});

test('validated findings and real diff line membership: enforces changed old/new lines and rejects context, out-of-range, unknown-file, and contradictory verdicts', async () => {
  assert.deepEqual(parseUnifiedDiff(DIFF), { 'src/calculator.py': { oldLines: [2], newLines: [2, 3, 4] } });
  assert.equal(parseUnifiedDiff(''), null);
  assert.equal(parseUnifiedDiff('not a diff\n'), null);

  const nonUnified = createHarness(buildAdmission().admission);
  const badDiffRes = await nonUnified.reviewer.review(
    createFixtureBugTask({ taskId: TASK_ID }),
    'not a unified diff\n',
    [createFixtureSourceEvidence({ revisionDigest: REPO_DIGEST })],
    createTestProviderRequest({ taskId: TASK_ID, runId: RUN_ID, role: 'reviewer', purpose: 'final-review' }),
    createTestProviderAdmissionContextV02({ taskId: TASK_ID, runId: RUN_ID, role: 'reviewer' }),
  );
  assert.equal(badDiffRes.status, 'invalid');
  assert.equal(nonUnified.reviewer.lastFailureReason, 'DIFF_NOT_UNIFIED');
  assert.equal(nonUnified.dispatches.length, 0);

  const validFindingsSetup = buildAdmission();
  const validFindingsHarness = createHarness(validFindingsSetup.admission, {
    respond: () =>
      verdictPayload('findings', [
        { file: 'src/calculator.py', line: 2, side: 'old', severity: 'warning', message: 'Removed direct division' },
        { file: 'src/calculator.py', line: 3, side: 'new', severity: 'error', message: 'Returns None instead of raising' },
      ]),
  });
  const findingsRes = await validFindingsHarness.reviewer.review(
    validFindingsSetup.task,
    validFindingsSetup.diff,
    validFindingsSetup.evidence,
    validFindingsSetup.request,
    validFindingsSetup.admission,
  );
  assert.equal(findingsRes.status, 'findings');
  assert.equal(findingsRes.findings.length, 2);
  assert.equal(validFindingsHarness.dispatches.length, 1);

  const rejectedCases: readonly { readonly response: () => unknown; readonly expectedReason: string }[] = [
    {
      response: () => verdictPayload('findings', [{ file: 'src/calculator.py', line: 1, side: 'new', severity: 'error', message: 'Unchanged context line' }]),
      expectedReason: 'REVIEW_REJECTED:LINE_NOT_IN_TRUSTED_DIFF',
    },
    {
      response: () => verdictPayload('findings', [{ file: 'src/calculator.py', line: 99, side: 'new', severity: 'error', message: 'Out of range line' }]),
      expectedReason: 'REVIEW_REJECTED:LINE_NOT_IN_TRUSTED_DIFF',
    },
    {
      response: () => verdictPayload('findings', [{ file: 'src/unknown.py', line: 2, side: 'new', severity: 'error', message: 'File absent from diff' }]),
      expectedReason: 'REVIEW_REJECTED:FILE_NOT_IN_TRUSTED_DIFF',
    },
    {
      response: () => verdictPayload('accepted', [{ file: 'src/calculator.py', line: 3, side: 'new', severity: 'error', message: 'Actionable finding on accepted' }]),
      expectedReason: 'REVIEW_REJECTED:ACTIONABLE_FINDINGS_IN_ACCEPTED_REVIEW',
    },
    {
      response: () => verdictPayload('findings', []),
      expectedReason: 'REVIEW_REJECTED:NO_ACTIONABLE_FINDINGS',
    },
    {
      response: () => ({ proposal: { proposalId: 'msg-1', content: '{"status":"accepted","findings":[],"extra":1}' }, observedUsage: USAGE }),
      expectedReason: 'REVIEW_CONTENT_INVALID',
    },
  ];
  for (const item of rejectedCases) {
    const setup = buildAdmission();
    const harness = createHarness(setup.admission, { respond: item.response });
    const result = await harness.reviewer.review(setup.task, setup.diff, setup.evidence, setup.request, setup.admission);
    assert.equal(result.status, 'invalid', item.expectedReason);
    assert.deepEqual(result.findings, []);
    assert.equal(harness.reviewer.lastFailureReason, item.expectedReason);
    assert.equal(harness.dispatches.length, 1);
    assert.equal(harness.statePort.getJournalSnapshot().outcomes[0]?.outcome, 'observed');
  }
});

test('read-only bounded evidence: builds read-only snapshot, rejects stale/secret/over-bound inputs before dispatch, and never mutates caller inputs', async () => {
  const base = buildAdmission();
  const snapshot = buildReviewerSnapshot(base.task, base.diff, base.evidence, REPO_DIGEST, { runId: RUN_ID, expectedTaskStateVersion: 1 });
  assert.equal(snapshot.state.workspaceId, 'review-read-only');
  assert.equal(snapshot.state.node, 'Review');
  assert.equal(snapshot.state.nextAction, 'final-review');
  assert.equal(snapshot.evidence.find(item => item.path === 'review/diff.patch')?.boundedExcerpt, DIFF);
  assert.equal(reviewerContextDigest(base.task, base.diff, base.evidence, REPO_DIGEST, { runId: RUN_ID, expectedTaskStateVersion: 1 }), base.request.contextDigest);

  const staleEvidence = [createFixtureSourceEvidence({ revisionDigest: `sha256:${'a'.repeat(64)}` })];
  const stale = buildAdmission({ evidence: staleEvidence });
  const staleHarness = createHarness(stale.admission);
  const staleRes = await staleHarness.reviewer.review(stale.task, stale.diff, stale.evidence, stale.request, stale.admission);
  assert.equal(staleRes.status, 'invalid');
  assert.equal(staleHarness.reviewer.lastFailureReason, 'PROVIDER_INVALID:STALE_EVIDENCE_REVISION');
  assert.equal(staleHarness.dispatches.length, 0);
  assert.equal(staleHarness.statePort.getJournalSnapshot().claims.length, 0);

  const secret = 'sk-reviewer-secret-99999';
  const secretEvidence = [createFixtureSourceEvidence({ revisionDigest: REPO_DIGEST, boundedExcerpt: `TOKEN=${secret} MARKER_SECRET` })];
  const secretSetup = buildAdmission({ evidence: secretEvidence });
  const secretHarness = createHarness(secretSetup.admission);
  const secretRes = await secretHarness.reviewer.review(secretSetup.task, secretSetup.diff, secretSetup.evidence, secretSetup.request, secretSetup.admission);
  assert.equal(secretRes.status, 'invalid');
  assert.equal(secretHarness.reviewer.lastFailureReason, 'PROVIDER_INVALID:PROTECTED_CONTENT_FORBIDDEN');
  assert.equal(JSON.stringify(secretRes).includes(secret), false);
  assert.equal(secretHarness.dispatches.length, 0);
  assert.equal(secretHarness.statePort.getJournalSnapshot().claims.length, 0);

  const overBoundSetup = buildAdmission({
    admissionOverrides: {
      finiteBounds: {
        maxInputTokens: base.request.maxInputTokens - 1,
        maxOutputTokens: base.request.maxOutputTokens,
        maxBillableTokens: base.request.maxBillableTokens,
        maxCostUsd: base.request.maxCostUsd,
        maxReviewerIterations: 3,
      },
    },
  });
  const overBoundHarness = createHarness(overBoundSetup.admission);
  const overBoundRes = await overBoundHarness.reviewer.review(overBoundSetup.task, overBoundSetup.diff, overBoundSetup.evidence, overBoundSetup.request, overBoundSetup.admission);
  assert.equal(overBoundRes.status, 'invalid');
  assert.equal(overBoundHarness.reviewer.lastFailureReason, 'REQUEST_EXCEEDS_ADMITTED_BOUNDS');
  assert.equal(overBoundHarness.dispatches.length, 0);

  const clean = buildAdmission();
  const cleanHarness = createHarness(clean.admission);
  const before = JSON.stringify({ task: clean.task, diff: clean.diff, evidence: clean.evidence, request: clean.request, admission: clean.admission });
  const cleanRes = await cleanHarness.reviewer.review(clean.task, clean.diff, clean.evidence, clean.request, clean.admission);
  assert.equal(cleanRes.status, 'accepted');
  assert.equal(JSON.stringify({ task: clean.task, diff: clean.diff, evidence: clean.evidence, request: clean.request, admission: clean.admission }), before);
});

test('write/execute rejection: exposes no write/execute API, rejects write/execute request purposes, and rejects model-proposed actions', async () => {
  const setup = buildAdmission();
  const harness = createHarness(setup.admission);
  assert.deepEqual(Object.keys(harness.reviewer).sort(), ['lastFailureReason', 'lastObservedUsage', 'provenance', 'review']);

  for (const purpose of ['apply_patch', 'run_command', 'generate_repair']) {
    const reqSetup = buildAdmission({ requestOverrides: { purpose } });
    const h = createHarness(reqSetup.admission);
    const res = await h.reviewer.review(reqSetup.task, reqSetup.diff, reqSetup.evidence, reqSetup.request, reqSetup.admission);
    assert.equal(res.status, 'invalid', purpose);
    assert.equal(h.reviewer.lastFailureReason, 'REQUEST_REJECTED:REQUEST_IDENTITY_MISMATCH');
    assert.equal(h.dispatches.length, 0);
  }

  const actionCases = [
    {
      label: 'apply_patch action alongside accepted JSON',
      action: {
        actionId: 'act-patch-001',
        kind: 'apply_patch',
        patchContent: DIFF,
        targetPaths: ['src/calculator.py'],
        baseRevisionDigest: REPO_DIGEST,
      },
    },
    {
      label: 'run_command action alongside accepted JSON',
      action: {
        actionId: 'act-run-001',
        kind: 'run_command',
        executable: 'pytest',
        argv: ['-q'],
        workingDirectory: 'tests',
      },
    },
  ] as const;

  for (const item of actionCases) {
    const actionSetup = buildAdmission();
    const actionHarness = createHarness(actionSetup.admission, {
      respond: () => verdictPayload('accepted', [], USAGE, { actions: [item.action] }),
    });
    const result = await actionHarness.reviewer.review(actionSetup.task, actionSetup.diff, actionSetup.evidence, actionSetup.request, actionSetup.admission);
    assert.equal(result.status, 'invalid', item.label);
    assert.deepEqual(result.findings, []);
    assert.equal(actionHarness.reviewer.lastFailureReason, 'REVIEW_CONTENT_INVALID');
    assert.equal(actionHarness.dispatches.length, 1);
    assert.equal(actionHarness.statePort.getJournalSnapshot().claims[0]?.status, 'settled');
  }
});

test('a reviewer over-cap response settles observed usage as observed, capped at the ledger limit', async () => {
  const setup = buildAdmission();
  const overCap: ProviderUsage = { inputTokens: 100, outputTokens: 20, billableTokens: 9999999, costUsd: 0.001 };
  const responder = () => verdictPayload('accepted', [], overCap);
  const actor = nextActor('reviewer');
  const statePort = new MemoryStatePortV02({
    initialTaskState: createTestAdmissionTaskStateV02(setup.admission),
    initialControlVersion: setup.admission.expectedControlVersion,
    initialEpoch: setup.admission.expectedEpoch,
    initialAuthorityRef: authorityFor(setup.admission),
  });
  const receipts: AttemptOutcomeReceiptV02[] = [];
  const recordOutcome = statePort.recordOutcome.bind(statePort);
  statePort.recordOutcome = async receipt => {
    receipts.push(structuredClone(receipt));
    return recordOutcome(receipt);
  };
  const dispatches: string[] = [];
  const model = new HostModelPortV02({
    statePort,
    executorIdentity: actor,
    currentExecutorIdentity: () => actor,
    transport: {
      async execute(payload) {
        dispatches.push(payload.request.providerRequestId);
        return responder();
      },
    },
  });
  const reviewer = createRuntimeReviewer({ model, resolveRepoDigest: () => REPO_DIGEST });
  const result = await reviewer.review(setup.task, setup.diff, setup.evidence, setup.request, setup.admission);

  // The reviewer still rejects the content; only the accounting is observed, not uncertain.
  assert.equal(result.status, 'invalid');
  assert.match(reviewer.lastFailureReason ?? '', /^PROVIDER_INVALID/);
  assert.deepEqual({ ...reviewer.lastObservedUsage }, overCap);
  assert.equal(dispatches.length, 1);
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0]?.outcome, 'observed');
  // The receipt is the accounting record: full observed usage, uncapped.
  const receipt = receipts[0];
  assert.equal(receipt?.subjectKind, 'provider-request');
  assert.deepEqual(receipt?.subjectKind === 'provider-request' ? { ...receipt.observedUsage } : null, overCap);

  const journal = statePort.getJournalSnapshot();
  assert.equal(journal.outcomes[0]?.outcome, 'observed');
  assert.equal(journal.claims[0]?.status, 'settled');
  assert.equal(journal.attempts[0]?.status, 'settled');
  assert.equal(journal.activeClaimId, null);

  const ledgers = statePort.getLedgers();
  const taskTokens = ledgers.find(l => l.scope === 'task' && l.kind === 'tokens');
  assert.equal(taskTokens?.consumed, taskTokens?.limit, 'task token consumption caps at the ledger limit');
  assert.equal(taskTokens?.reservations.length, 0);
  const runTokens = ledgers.find(l => l.scope === 'run' && l.kind === 'tokens');
  assert.equal(runTokens?.consumed, runTokens?.limit, 'run token consumption caps at the ledger limit');
  assert.equal(ledgers.find(l => l.scope === 'task' && l.kind === 'cost')?.consumed, 0.001);
  assert.equal(ledgers.find(l => l.scope === 'task' && l.kind === 'iteration')?.consumed, 1);

  // The exhausted task token ledger refuses a fresh reservation from a new admission.
  const followUp = buildAdmission({ controlVersion: journal.controlVersion, epoch: journal.epoch });
  const followUpDispatches: string[] = [];
  const followUpActor = nextActor('reviewer');
  const followUpModel = new HostModelPortV02({
    statePort,
    executorIdentity: followUpActor,
    currentExecutorIdentity: () => followUpActor,
    transport: {
      async execute(payload) {
        followUpDispatches.push(payload.request.providerRequestId);
        return responder();
      },
    },
  });
  const followUpReviewer = createRuntimeReviewer({ model: followUpModel, resolveRepoDigest: () => REPO_DIGEST });
  const followUpResult = await followUpReviewer.review(followUp.task, followUp.diff, followUp.evidence, followUp.request, followUp.admission);
  assert.equal(followUpResult.status, 'invalid');
  assert.match(followUpReviewer.lastFailureReason ?? '', /^PROVIDER_DENIED:CLAIM_DENIED/, 'the refusal is the exhausted ledger, not a fence');
  assert.equal(followUpDispatches.length, 0, 'the exhausted ledger admits no provider call');
});

test('budgeted ModelPort protocol: reserves iterations and token/cost ceilings before dispatch, settles actual usage, and retains unknown charges on interruption', async () => {
  const setup = buildAdmission();
  let midDispatchSnapshot: ReturnType<MemoryStatePortV02['getJournalSnapshot']> | undefined;
  let midDispatchLedgers: ReturnType<MemoryStatePortV02['getLedgers']> | undefined;

  const actor = nextActor('reviewer');
  const statePort = new MemoryStatePortV02({
    initialTaskState: createTestAdmissionTaskStateV02(setup.admission),
    initialControlVersion: setup.admission.expectedControlVersion,
    initialEpoch: setup.admission.expectedEpoch,
    initialAuthorityRef: authorityFor(setup.admission),
  });
  const model = new HostModelPortV02({
    statePort,
    executorIdentity: actor,
    currentExecutorIdentity: () => actor,
    transport: {
      async execute() {
        midDispatchSnapshot = statePort.getJournalSnapshot();
        midDispatchLedgers = statePort.getLedgers();
        return verdictPayload('accepted', [], USAGE);
      },
    },
  });
  const reviewer = createRuntimeReviewer({ model, resolveRepoDigest: () => REPO_DIGEST });
  const result = await reviewer.review(setup.task, setup.diff, setup.evidence, setup.request, setup.admission);

  assert.equal(result.status, 'accepted');
  assert.ok(midDispatchSnapshot && midDispatchLedgers);
  assert.equal(midDispatchSnapshot.claims[0]?.status, 'attempting');
  assert.equal(midDispatchSnapshot.attempts[0]?.status, 'attempting');
  assert.equal(midDispatchLedgers.find(l => l.scope === 'task' && l.kind === 'iteration')?.consumed, 1);
  assert.equal(midDispatchLedgers.find(l => l.scope === 'task' && l.kind === 'tokens')?.reservations[0]?.amount, setup.request.maxBillableTokens);
  assert.equal(midDispatchLedgers.find(l => l.scope === 'task' && l.kind === 'cost')?.reservations[0]?.amount, setup.request.maxCostUsd);

  const afterLedgers = statePort.getLedgers();
  assert.equal(afterLedgers.find(l => l.scope === 'task' && l.kind === 'tokens')?.consumed, USAGE.billableTokens);
  assert.equal(afterLedgers.find(l => l.scope === 'task' && l.kind === 'tokens')?.reservations.length, 0);
  assert.equal(afterLedgers.find(l => l.scope === 'task' && l.kind === 'cost')?.consumed, USAGE.costUsd);
  assert.equal(afterLedgers.find(l => l.scope === 'run' && l.kind === 'tokens')?.consumed, USAGE.billableTokens);
  assert.equal(afterLedgers.find(l => l.scope === 'run' && l.kind === 'cost')?.consumed, USAGE.costUsd);
  assert.equal(afterLedgers.find(l => l.scope === 'task' && l.kind === 'iteration')?.consumed, 1);
  assert.deepEqual({ ...reviewer.lastObservedUsage }, USAGE);

  const interruptedSetup = buildAdmission();
  const interruptedHarness = createHarness(interruptedSetup.admission, {
    respond: () => Promise.reject(new DOMException('timed out', 'TimeoutError')),
  });
  const interruptedRes = await interruptedHarness.reviewer.review(interruptedSetup.task, interruptedSetup.diff, interruptedSetup.evidence, interruptedSetup.request, interruptedSetup.admission);
  assert.equal(interruptedRes.status, 'invalid');
  assert.match(interruptedHarness.reviewer.lastFailureReason ?? '', /^PROVIDER_UNCERTAIN/);
  assert.equal(interruptedHarness.dispatches.length, 1);
  const heldLedgers = interruptedHarness.statePort.getLedgers();
  assert.equal(heldLedgers.find(l => l.scope === 'task' && l.kind === 'tokens')?.reservations[0]?.amount, interruptedSetup.request.maxBillableTokens);
  assert.equal(heldLedgers.find(l => l.scope === 'task' && l.kind === 'cost')?.reservations[0]?.amount, interruptedSetup.request.maxCostUsd);
  assert.equal(heldLedgers.find(l => l.scope === 'task' && l.kind === 'iteration')?.consumed, 1);
  assert.equal(interruptedHarness.statePort.getJournalSnapshot().claims[0]?.status, 'uncertain');

  const followUp = buildAdmission({ controlVersion: interruptedHarness.statePort.getJournalSnapshot().controlVersion });
  const followUpRes = await interruptedHarness.reviewer.review(followUp.task, followUp.diff, followUp.evidence, followUp.request, followUp.admission);
  assert.equal(followUpRes.status, 'invalid');
  assert.match(interruptedHarness.reviewer.lastFailureReason ?? '', /^PROVIDER_DENIED:CLAIM_DENIED/);
  assert.equal(interruptedHarness.dispatches.length, 1);
});

test('zero provider calls with absent, partial, or exhausted token, cost, or iteration allowances', async () => {
  const cases: readonly {
    readonly label: string;
    readonly admissionOverrides?: Partial<Record<string, unknown>>;
    readonly mutateLedgers?: Parameters<typeof createHarness>[1] extends infer O ? (O extends { mutateLedgers?: infer M } ? M : never) : never;
  }[] = [
    {
      label: 'absent task iteration ledger',
      mutateLedgers: ledgers => (ledgers ?? []).filter(l => !(l.scope === 'task' && l.kind === 'iteration')),
    },
    {
      label: 'exhausted task iteration ledger',
      mutateLedgers: ledgers => (ledgers ?? []).map(l => (l.scope === 'task' && l.kind === 'iteration' ? { ...l, consumed: l.limit } : l)),
    },
    {
      label: 'exceeded finiteBounds maxReviewerIterations',
      admissionOverrides: { finiteBounds: { maxInputTokens: 8000, maxOutputTokens: 2000, maxBillableTokens: 10000, maxCostUsd: 0.5, maxReviewerIterations: 1 } },
      mutateLedgers: ledgers => (ledgers ?? []).map(l => (l.scope === 'task' && l.kind === 'iteration' ? { ...l, consumed: 1, limit: 5 } : l)),
    },
    {
      label: 'missing iteration ref in budgetRefs',
      admissionOverrides: { budgetRefs: ['r-task-tok', 'r-task-cost', 'r-run-tok', 'r-run-cost'] },
    },
    {
      label: 'absent task tokens ledger',
      mutateLedgers: ledgers => (ledgers ?? []).filter(l => !(l.scope === 'task' && l.kind === 'tokens')),
    },
    {
      label: 'exhausted task tokens ledger',
      mutateLedgers: ledgers => (ledgers ?? []).map(l => (l.scope === 'task' && l.kind === 'tokens' ? { ...l, consumed: l.limit } : l)),
    },
    {
      label: 'absent task cost ledger',
      mutateLedgers: ledgers => (ledgers ?? []).filter(l => !(l.scope === 'task' && l.kind === 'cost')),
    },
    {
      label: 'exhausted task cost ledger',
      mutateLedgers: ledgers => (ledgers ?? []).map(l => (l.scope === 'task' && l.kind === 'cost' ? { ...l, consumed: l.limit } : l)),
    },
    {
      label: 'absent run tokens ledger',
      mutateLedgers: ledgers => (ledgers ?? []).filter(l => !(l.scope === 'run' && l.kind === 'tokens')),
    },
    {
      label: 'exhausted run cost ledger',
      mutateLedgers: ledgers => (ledgers ?? []).map(l => (l.scope === 'run' && l.kind === 'cost' ? { ...l, consumed: l.limit } : l)),
    },
  ];

  for (const item of cases) {
    const setup = buildAdmission(item.admissionOverrides ? { admissionOverrides: item.admissionOverrides } : undefined);
    const harness = createHarness(setup.admission, item.mutateLedgers ? { mutateLedgers: item.mutateLedgers } : undefined);
    const ledgersBefore = harness.statePort.getLedgers();
    const res = await harness.reviewer.review(setup.task, setup.diff, setup.evidence, setup.request, setup.admission);
    assert.equal(res.status, 'invalid', item.label);
    assert.equal(harness.dispatches.length, 0, item.label);
    assert.equal(harness.statePort.getJournalSnapshot().attempts.length, 0, item.label);
    assert.deepEqual(harness.statePort.getLedgers(), ledgersBefore, item.label);
  }
});

test('telemetry and new run IDs never replenish the shared task ledger', async () => {
  const first = buildAdmission();
  const harness = createHarness(first.admission, {
    mutateLedgers: ledgers => (ledgers ?? []).map(l => (l.scope === 'task' && l.kind === 'tokens' ? { ...l, limit: first.request.maxBillableTokens + 500, consumed: 500 } : l)),
  });

  const firstRes = await harness.reviewer.review(first.task, first.diff, first.evidence, first.request, first.admission);
  assert.equal(firstRes.status, 'accepted');
  assert.deepEqual({ ...harness.reviewer.lastObservedUsage }, USAGE);
  const taskTokensAfterFirst = harness.statePort.getLedgers().find(l => l.scope === 'task' && l.kind === 'tokens');
  assert.equal(taskTokensAfterFirst?.consumed, 500 + (USAGE.billableTokens ?? 0));
  assert.equal(taskTokensAfterFirst?.limit, first.request.maxBillableTokens + 500);

  const newRunSetup = buildAdmission({
    runId: 'run-replenish-002',
    controlVersion: harness.statePort.getJournalSnapshot().controlVersion,
  });
  const ledgersSnapshot = harness.statePort.getLedgers();
  const newRunRes = await harness.reviewer.review(newRunSetup.task, newRunSetup.diff, newRunSetup.evidence, newRunSetup.request, newRunSetup.admission);
  assert.equal(newRunRes.status, 'invalid');
  assert.equal(harness.dispatches.length, 1);
  assert.deepEqual(harness.statePort.getLedgers(), ledgersSnapshot);
});

test('T004 scripted reviewer outputs exercise accepted, findings, and role/admission refusal boundaries', async () => {
  const setup = buildAdmission();
  const expectedBase: Omit<ReviewResult, 'status' | 'findings'> = {
    reviewId: `review-${setup.request.providerRequestId}`,
    reviewerRoleConfigId: setup.admission.providerIdentity.configId,
    repoDigest: REPO_DIGEST,
    diffDigest: computeCanonicalSha256(setup.diff),
    checkSetDigest: computeCheckSetDigest(setup.task.requiredChecks),
    iterationReservationRef: setup.request.reservationRef,
  };
  const underlying = new ScriptedReviewerPort({
    responses: [
      { ...expectedBase, status: 'accepted', findings: [] },
      {
        ...expectedBase,
        status: 'findings',
        findings: [{ file: 'src/calculator.py', line: 3, side: 'new', severity: 'error', message: 'Scripted finding' }],
      },
    ],
  });
  const scripted = new ScriptedReviewerPortV02(underlying);
  assert.equal(scripted.provenance, 'mock');

  const first = await scripted.review(setup.task, setup.diff, setup.evidence, setup.request, setup.admission);
  const second = await scripted.review(setup.task, setup.diff, setup.evidence, setup.request, setup.admission);
  assert.equal(first.status, 'accepted');
  assert.equal(second.status, 'findings');
  assert.equal(scripted.simulatedDispatches, 2);

  await assert.rejects(() => scripted.review(setup.task, setup.diff, setup.evidence, { ...setup.request, role: 'coder' }, setup.admission), /INVALID_ROLE/);
  assert.equal(scripted.simulatedDispatches, 2);
});
