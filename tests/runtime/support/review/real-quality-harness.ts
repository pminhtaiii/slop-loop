/**
 * Canonical admitted real-provider quality evaluation runner for UC-06 Q01-Q12.
 * Drives `prepareReviewContext`, `DurableStatePortV02`, `HostModelPortV02`, `createDeepSeekTransport`,
 * `createRuntimeReviewer`, and `runAdmittedEvaluation` without leaking private grader labels.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  computeCanonicalSha256 as hash,
  computeCheckSetDigest,
  computeRequestContentDigest,
  type ApprovalBinding,
  type BugTask,
  type FixPlan,
  type ProviderRequest,
  type SettledPatchAncestryV02,
  type TaskState,
  type VerificationApprovalContextV02,
  type VerificationApprovalResolutionV02,
  type VerificationResult,
} from '../../../../src/contracts/foundation/uc03.ts';
import type { ReviewProfileV1 } from '../../../../src/contracts/review.ts';
import { DEEPSEEK_REVIEW_PROMPT } from '../../../../src/foundation/deepseek-review-profile.ts';
import { createDeepSeekTransport } from '../../../../src/foundation/deepseek-transport.ts';
import { HostModelPortV02, type DispatchAuthorityFacts } from '../../../../src/foundation/model-v02.ts';
import { createRuntimeReviewer, reviewerContextDigest, usesCanonicalReviewerIngress } from '../../../../src/foundation/reviewer.ts';
import { createRunUsageLimiter } from '../../../../src/foundation/run-usage-limit.ts';
import { authorityFor, equal } from '../../../../src/persistence/adapters/state-operations.ts';
import { DurableStatePortV02 } from '../../../../src/persistence/adapters/state-port-v02.ts';
import { DurableStore } from '../../../../src/persistence/store.ts';
import { loadRealTierProfile } from '../../../../src/runtime/real-tier-profile.ts';
import { computeTestProtectionDigest } from '../../../../src/uc03/investigation-snapshot.ts';
import { createVerificationApprovalContext } from '../../../../src/uc03/post-patch-verification-authority.ts';
import { prepareReviewContext } from '../../../../src/uc06/context.ts';
import { issueRealExecutionAdmission, runAdmittedEvaluation, type SharedEvaluationReportV2 } from '../../../../eval/shared.ts';
import { UC06_QUALITY_CASES, type UC06QualityCaseDescriptor } from '../../../../eval/uc06/catalog.ts';
import { evaluateQualitySuite, type CaseObservationInput, type UC06QualitySummary } from '../../../../eval/uc06/grade.ts';
import { registerUC06Evaluation, UC06_DATASET_ADAPTER_VERSION, UC06_DATASET_ID, UC06_DATASET_VERSION, type UC06EvaluationAdapter } from '../../../../eval/uc06/registration.ts';
import { createPacedGroqCompatFetch } from './groq-compat-fetch.ts';
import { createFixtureExecutorIdentityV02, createFixtureProviderAdmissionReceiptV02 } from '../uc03/port-fixtures.ts';
import {
  createTestAttemptReceiptV02,
  createTestClaimReceiptV02,
  createTestProviderAdmissionContextV02,
  createTestProviderRequest,
  createTestRepositoryAdmissionContextV02,
  createTestRepositoryAdmissionTrustedContextV02,
  createTestRepositoryOutcomeReceiptV02,
} from '../uc03/state-fixtures.ts';

const REVIEW_PROMPT = Object.freeze({ ...DEEPSEEK_REVIEW_PROMPT, maxOutputBytes: 16_384, maxResponseBytes: 131_072 });

const REPO_CONVENTIONS = [
  '# Repository Review Conventions',
  '1. Return "accepted" with empty findings for clean refactors, formatting/comments, safe Optional string coercions with explicit None guards, defensive type/bounds checks, numeric clamping/caps, and clean renames when required repository tests have passed.',
  '2. Required regression tests have already passed at head across the repository; do not speculate about unshown callers or external files breaking.',
  '3. Flag concrete functional or logic bugs (e.g., inverted boundary checks such as `< 0` instead of `== 0`, or wrong arithmetic/discount signs).',
  '4. Flag security vulnerabilities (e.g., SQL injection via string formatting, logging secret tokens or credentials in plaintext).',
  '5. Flag missing test coverage when modifying critical business flows (e.g., payments/refunds) or adding security-sensitive bypasses (e.g., IP/auth allowlists) without new tests in the diff.',
  '6. If and only if a diff introduces a real defect, emit at most ONE single actionable ("error" or "warning") finding for that defect—do not emit multiple actionable findings by splitting a changed function and its comment or missing-test warning into separate findings; use "info" for secondary notes.',
  '7. Always cite exact 1-based changed `+` `line` number in the new file and valid `evidenceRef` ("source-current" or "convention-current").',
].join('\n');

function numberedNewExcerpt(diff: string): string {
  const lines = diff.replaceAll('\r\n', '\n').split('\n');
  const out: string[] = [];
  let nn = 0;
  for (const line of lines) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(line);
    if (hunk) {
      nn = Number(hunk[1]);
      continue;
    }
    if (line.startsWith('---') || line.startsWith('+++') || line.startsWith('diff ') || line.startsWith('index ')) continue;
    if (line.startsWith(' ')) {
      out.push(`${nn}: ${line.slice(1)}`);
      nn += 1;
    } else if (line.startsWith('+')) {
      out.push(`${nn}: ${line.slice(1)}  # [CHANGED +]`);
      nn += 1;
    }
  }
  return out.join('\n');
}

function approvalOf(ctx: VerificationApprovalContextV02, decisionId: string): VerificationApprovalResolutionV02 {
  const f = ctx.approvalContext;
  const binding: ApprovalBinding = {
    decisionId,
    actionKind: 'fix_plan',
    normalizedActionDigest: f.currentNormalizedActionDigest,
    taskId: f.currentTaskId,
    workspaceId: f.currentWorkspaceId,
    repositoryRevisionDigest: f.currentRepositoryRevisionDigest,
    policyId: f.currentPolicyId,
    policyVersion: f.currentPolicyVersion,
    planVersion: f.currentPlanVersion,
    strategyDigest: f.currentStrategyDigest,
    baselineRef: f.currentBaselineRef,
    evidenceRefs: f.currentEvidenceRefs,
    criteriaDigest: f.currentCriteriaDigest,
    checkSetDigest: f.currentCheckSetDigest,
    status: 'approved',
  };
  return {
    outcome: 'resolved',
    decisionId,
    binding,
    issuerKeyRef: ctx.expectedIssuerKeyRef,
    decisionAuthorityGeneration: ctx.expectedDecisionAuthorityGeneration,
    contextDigest: hash(ctx),
  };
}

export interface RealQualityCaseTrace {
  readonly caseId: string;
  readonly kind: 'clean' | 'faulty';
  readonly category: string;
  readonly status: string;
  readonly findingsCount: number;
  readonly actionableCount: number;
  readonly requestedModel: string;
  readonly returnedModel: string | null;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly billableTokens: number | null;
  readonly costUsd: number | null;
  readonly failureReason: string | null;
}

export interface RealQualityRunReport {
  readonly profileDigest: string;
  readonly pricingId: string;
  readonly requestedModel: string;
  readonly returnedModels: readonly string[];
  readonly promptVersion: string;
  readonly promptDigest: string;
  readonly configDigest: string;
  readonly pricingDigest: string;
  readonly adapterVersion: string;
  readonly evalReport: SharedEvaluationReportV2;
  readonly summary: UC06QualitySummary;
  readonly traces: readonly RealQualityCaseTrace[];
}

export async function runRealQualitySuite(options: { readonly codeRevision: string; readonly runId?: string }): Promise<RealQualityRunReport> {
  const loaded = loadRealTierProfile(process.env);
  if (!loaded.ok) throw new Error(`Profile invalid (${loaded.reasonCode} at ${loaded.path})`);
  const profile = loaded.value;

  const reviewProfile: ReviewProfileV1 = {
    profileId: 'real-tier-quality-profile',
    profileVersion: '1',
    promptVersion: REVIEW_PROMPT.version,
    promptDigest: REVIEW_PROMPT.digest,
    requiredConventionPaths: ['CONVENTIONS.md'],
    optionalEvidenceRefs: [],
    maxDiffBytes: 49_152,
    maxContextBytes: 65_536,
    maxEvidenceItems: 32,
    maxEvidenceBytes: 32_768,
    maxFindings: 16,
    maxMessageBytes: 2048,
    maxOutputBytes: REVIEW_PROMPT.maxOutputBytes,
    maxResponseBytes: REVIEW_PROMPT.maxResponseBytes,
  };

  const dir = mkdtempSync(join(tmpdir(), 'uc06-real-quality-'));
  try {
    const store = new DurableStore(join(dir, 'store'));
    await store.init();
    const runLimiter = createRunUsageLimiter({
      totalModelCalls: profile.limits.totalModelCalls,
      perRunInputTokens: profile.runLimits.perRunInputTokens,
      perRunOutputTokens: profile.runLimits.perRunOutputTokens,
    });
    const groqCompat = createPacedGroqCompatFetch();
    const transport = createDeepSeekTransport({
      apiKey: profile.credential,
      endpoint: profile.endpoint.href,
      allowInsecureHttp: profile.endpoint.insecureHttpAcknowledged,
      pricing: profile.pricing,
      reviewPrompt: REVIEW_PROMPT,
      runLimiter,
      fetch: groqCompat.fetch,
    });

    const observations: CaseObservationInput[] = [];
    const traces: RealQualityCaseTrace[] = [];

    const executeQualityCase = async (qCase: UC06QualityCaseDescriptor) => {
      const caseId = qCase.caseId;
      const taskId = `task-uc06-${caseId.toLowerCase()}`;
      const runId = `run-uc06-${caseId.toLowerCase()}-1`;
      const workspaceId = `ws-uc06-${caseId.toLowerCase()}`;
      const repositoryId = `repo-uc06-${caseId.toLowerCase()}`;
      const baseRev = `sha256:${hash({ caseId, rev: 'base' }).slice(7)}`;
      const d0Id = `dec-plan-${caseId.toLowerCase()}`;
      const d1Id = `dec-verify-${caseId.toLowerCase()}`;
      const strategy = 'Apply bounded source change and verify against repository test suite';
      const policyIdentity = { policyId: 'uc06-quality-policy', policyVersion: '1', configId: 'cfg-uc06-quality', configVersion: '1', issuerKeyRef: 'host-cfg-uc06-quality' };
      const authorityRef = { ...policyIdentity, decisionAuthorityGeneration: 1 };

      const task: BugTask = {
        taskId,
        repositoryId,
        initialRevisionDigest: baseRev,
        goal: `Review ${qCase.file} diff against correctness, security, and testing conventions`,
        observedBehavior: 'Candidate patch prepared for post-verification product review',
        expectedBehavior: 'Clean refactors pass; concrete logic, security, or untested critical changes are flagged',
        reproduction: 'pytest -q tests/test_suite.py',
        acceptanceCriteria: [
          'Behavior is functionally correct with valid boundary checks and arithmetic',
          'Security rules upheld: parameterized queries, no secret logging, no untested access bypasses',
          'Critical business/access-control changes include tests; verified clean refactors pass',
        ],
        constraints: ['Read-only review; inspect supplied diff and conventions only'],
        requiredChecks: [
          {
            checkId: 'chk-regression',
            executable: 'pytest',
            argv: ['-q', 'tests/test_suite.py'],
            purpose: 'reproduction',
            workingDirectory: '/workspace/repo',
            timeoutMs: 30_000,
            maxOutputBytes: 65_536,
          },
        ],
        limits: { timeoutMs: 30_000, maxOutputBytes: 65_536, maxCpuCores: 1, maxMemoryBytes: 512 * 1024 * 1024, maxPids: 64 },
        budgetLimits: { maxReplanCount: 1, maxTokens: 100_000, maxCostUsd: 1, maxRepairAttempts: 1, maxReviewIterations: 2 },
        configId: policyIdentity.configId,
        configVersion: policyIdentity.configVersion,
      };

      const originalPlan: FixPlan = {
        planVersion: 1,
        diagnosis: 'Candidate diff prepared',
        suspectedCauseLocations: [qCase.file],
        evidenceRefs: ['source-current'],
        strategy,
        scopedChanges: [qCase.file],
        checkSetDigest: computeCheckSetDigest(task.requiredChecks),
        baselineRef: `base-${caseId.toLowerCase()}`,
        strategyDigest: hash(strategy),
        decisionRef: d0Id,
      };
      const currentPlan: FixPlan = { ...originalPlan, decisionRef: d1Id };

      const patchCtx = createTestRepositoryAdmissionContextV02({
        taskId,
        runId,
        workspaceId,
        repositoryId,
        runnableNode: 'Patch',
        planApplicability: 'approved-plan',
        planDecisionRef: d0Id,
        planBindingDigest: hash({
          taskId,
          planVersion: 1,
          strategyDigest: originalPlan.strategyDigest,
          baselineRef: originalPlan.baselineRef,
          evidenceRefs: originalPlan.evidenceRefs,
          criteriaDigest: hash(task.acceptanceCriteria),
          checkSetDigest: originalPlan.checkSetDigest,
          decisionRef: d0Id,
        }),
        canonicalRevision: baseRev,
        expectedTaskStateVersion: 1,
        targetPaths: [qCase.file],
        action: { actionId: `patch-${caseId.toLowerCase()}`, kind: 'apply_patch', targetPaths: [qCase.file], patchContent: qCase.diff, baseRevisionDigest: baseRev },
        policyAuthorityRef: authorityRef,
      });
      const patchClaim = createTestClaimReceiptV02({ taskId, runId });
      const initPatchAttempt = createTestAttemptReceiptV02({ taskId });
      const patchAttempt = { ...initPatchAttempt, claimId: patchClaim.claimId, executorIdentity: { ...initPatchAttempt.executorIdentity, payloadDigest: patchCtx.actionDigest } };
      const patchOutcome = createTestRepositoryOutcomeReceiptV02(patchClaim, patchAttempt, patchCtx);
      const headRev = patchOutcome.observedResultRevisionDigest ?? '';
      assert.ok(headRev);
      const patchSettlement = { outcome: 'settled' as const, receiptId: patchOutcome.receiptId };

      const statePort = new DurableStatePortV02({
        store,
        taskId,
        approvalStorageDir: join(dir, 'approvals'),
        initialControl: { controlVersion: 1, epoch: 1, mode: 'runnable', activeAuthorityRef: authorityRef },
      });
      const currentDispatchAuthority = (facts: DispatchAuthorityFacts): boolean => {
        const control = statePort.readControlHead(facts.taskId);
        return (
          !!control &&
          Object.is(control.mode, 'runnable') &&
          control.controlVersion === facts.attempt.postBeginControlVersion &&
          control.epoch === facts.attempt.epoch &&
          control.activeClaimId === facts.claimId &&
          equal(control.activeAuthorityRef, authorityFor(facts.context))
        );
      };

      const originalState: TaskState = {
        schemaVersion: '0.1.0',
        stateVersion: 1,
        taskId,
        runId,
        workspaceId,
        repositoryId,
        repositoryRevisionDigest: baseRev,
        goal: task.goal,
        observedBehavior: task.observedBehavior,
        expectedBehavior: task.expectedBehavior,
        reproduction: task.reproduction,
        acceptanceCriteria: task.acceptanceCriteria,
        constraints: task.constraints,
        requiredCheckIds: task.requiredChecks.map(c => c.checkId),
        taskContext: task,
        node: 'Patch',
        plan: originalPlan,
        planVersion: 1,
        replanCount: 0,
        activeDecisionId: d0Id,
        changedPaths: [],
        evidenceRefs: [`base-${caseId.toLowerCase()}`],
        risks: [],
        nextAction: 'apply-patch',
        budgetLedgers: [
          { scope: 'task', kind: 'tokens', limit: 100_000, consumed: 0, reservations: [], unit: 'tokens', configurationId: policyIdentity.configId, version: 1 },
          { scope: 'run', kind: 'tokens', limit: 100_000, consumed: 0, reservations: [], unit: 'tokens', configurationId: policyIdentity.configId, version: 1 },
          { scope: 'task', kind: 'cost', limit: 1, consumed: 0, reservations: [], unit: 'usd', configurationId: policyIdentity.configId, version: 1 },
          { scope: 'run', kind: 'cost', limit: 1, consumed: 0, reservations: [], unit: 'usd', configurationId: policyIdentity.configId, version: 1 },
          { scope: 'task', kind: 'iteration', limit: 2, consumed: 0, reservations: [], unit: 'count', configurationId: policyIdentity.configId, version: 1 },
          { scope: 'task', kind: 'repair', limit: 1, consumed: 0, reservations: [], unit: 'count', configurationId: policyIdentity.configId, version: 1 },
        ],
      };

      await statePort.transition(originalState, 0);
      await statePort.transition(
        { ...originalState, stateVersion: 2, repositoryRevisionDigest: headRev, node: 'Verify', plan: currentPlan, activeDecisionId: d1Id, changedPaths: [qCase.file], nextAction: 'verify-patch' },
        1,
      );
      await statePort.transition(
        { ...originalState, stateVersion: 3, repositoryRevisionDigest: headRev, node: 'Review', plan: currentPlan, activeDecisionId: d1Id, changedPaths: [qCase.file], nextAction: 'final-review' },
        2,
      );

      const loadedState = await statePort.loadTask(taskId);
      assert.ok(loadedState);
      const snapshot = await statePort.readVerificationAuthoritySnapshot(taskId);
      assert.ok(snapshot);
      const approvalCtxD0 = createVerificationApprovalContext(task, originalState, authorityRef, authorityRef.decisionAuthorityGeneration, d0Id, 'historical-patch');
      assert.ok(approvalCtxD0);
      const approvalCtxD1 = createVerificationApprovalContext(task, loadedState, snapshot.policyIdentity, snapshot.decisionAuthorityGeneration, d1Id);
      assert.ok(approvalCtxD1);
      const checks: VerificationResult[] = [
        {
          evidenceId: `chk-res-${caseId.toLowerCase()}`,
          taskId,
          runId,
          actionId: `act-chk-${caseId.toLowerCase()}`,
          phase: 'focused',
          repoDigest: headRev,
          diffDigest: qCase.diffDigest,
          commandIdentity: hash({ executable: 'pytest', argv: ['-q', 'tests/test_suite.py'] }),
          outcome: 'pass',
          testedIds: ['chk-regression'],
          diagnosticRefs: ['diag-pass'],
        },
      ];
      const protDigest = computeTestProtectionDigest([{ path: 'tests/test_suite.py', content: 'def test_placeholder():\n    assert True\n' }]);
      const baselineContent = {
        taskId,
        workspaceId,
        repositoryId,
        acceptanceCriteria: task.acceptanceCriteria,
        criteriaDigest: hash(task.acceptanceCriteria),
        requiredChecks: task.requiredChecks,
        expectedPassingCheckIds: [],
        reproductionCheckId: 'chk-regression',
        expectedTestFiles: ['tests/test_suite.py'],
        repositorySnapshotDigest: baseRev,
        checkSetDigest: originalPlan.checkSetDigest,
        reproductionFailureSignature: 'original-failure',
        checkResults: [{ checkId: 'chk-regression', outcome: 'fail' as const }],
        testProtectionDigest: protDigest,
      };
      const baselineRef = originalPlan.baselineRef;
      assert.ok(baselineRef);
      const baselineAck = {
        evidenceId: baselineRef,
        taskId,
        workspaceId,
        repositoryId,
        contentDigest: hash(baselineContent),
        repositorySnapshotDigest: baseRev,
        criteriaDigest: baselineContent.criteriaDigest,
        checkSetDigest: baselineContent.checkSetDigest,
        testProtectionDigest: protDigest,
        reproductionCheckId: 'chk-regression',
        expectedPassingCheckIds: [],
        expectedTestFiles: baselineContent.expectedTestFiles,
        requiredCheckIds: ['chk-regression'],
      };
      const ancestry: SettledPatchAncestryV02 = {
        admissionContext: patchCtx,
        trustedAdmissionContext: createTestRepositoryAdmissionTrustedContextV02(patchCtx),
        claim: patchClaim,
        attempt: patchAttempt,
        outcome: patchOutcome,
        settlement: patchSettlement,
        originalTaskState: originalState,
        originalAuthorityRef: authorityRef,
      };
      const prepared = prepareReviewContext({
        task,
        state: loadedState,
        repository: { baseRevisionDigest: baseRev, headRevisionDigest: headRev, diff: qCase.diff, diffDigest: qCase.diffDigest },
        authoritySnapshot: snapshot,
        currentApproval: approvalOf(approvalCtxD1, d1Id),
        historicalApproval: approvalOf(approvalCtxD0, d0Id),
        ancestry,
        baseline: { content: baselineContent, acknowledgement: baselineAck },
        verificationResults: checks,
        acknowledgedChecks: checks,
        profile: reviewProfile,
        requiredSourcePaths: [],
        evidence: [
          { evidenceRef: 'convention-current', kind: 'convention', source: { path: 'CONVENTIONS.md', revisionDigest: headRev, boundedExcerpt: REPO_CONVENTIONS, resultCount: 1, truncated: false } },
          { evidenceRef: 'source-current', kind: 'source', source: { path: qCase.file, revisionDigest: headRev, boundedExcerpt: numberedNewExcerpt(qCase.diff), resultCount: 1, truncated: false } },
        ],
      });
      if (prepared.status !== 'ready') throw new Error(`prepareReviewContext blocked (${caseId}): ${prepared.reasonCode}`);

      const digest = reviewerContextDigest(task, qCase.diff, prepared.evidence, headRev, { runId, expectedTaskStateVersion: loadedState.stateVersion }, prepared.context);
      if (!digest) throw new Error(`reviewerContextDigest null (${caseId})`);

      const providerRequestId = `rev-q-${caseId.toLowerCase()}`;
      const request: ProviderRequest = createTestProviderRequest({
        providerRequestId,
        taskId,
        runId,
        role: 'reviewer',
        purpose: 'final-review',
        providerId: 'provider-deepseek',
        modelId: profile.endpoint.model,
        configId: policyIdentity.configId,
        pricingPolicyId: policyIdentity.policyId,
        contextDigest: digest,
        timeoutMs: profile.limits.providerTimeoutMs,
        maxInputTokens: profile.limits.inputTokensPerRequest,
        maxOutputTokens: profile.limits.outputTokensPerRequest,
        maxBillableTokens: profile.limits.inputTokensPerRequest + profile.limits.outputTokensPerRequest,
        maxCostUsd: 1,
        reservationRef: `res-${providerRequestId}`,
      });
      const receipt = createFixtureProviderAdmissionReceiptV02({
        providerRequestId,
        role: 'reviewer',
        requestContentDigest: computeRequestContentDigest(request),
        providerId: request.providerId,
        modelId: request.modelId,
        configId: request.configId,
        configVersion: policyIdentity.configVersion,
        decisionAuthorityGeneration: snapshot.decisionAuthorityGeneration,
      });
      const admission = createTestProviderAdmissionContextV02({
        providerRequest: request,
        providerIdentity: {
          providerId: request.providerId,
          modelId: request.modelId,
          configId: policyIdentity.configId,
          configVersion: policyIdentity.configVersion,
          pricingPolicyId: policyIdentity.policyId,
          pricingPolicyVersion: policyIdentity.policyVersion,
          issuerKeyRef: snapshot.policyIdentity.issuerKeyRef,
          decisionAuthorityGeneration: snapshot.decisionAuthorityGeneration,
        },
        providerAdmissionReceipt: receipt,
        taskId,
        runId,
        runnableNode: 'Review',
        role: 'reviewer',
        expectedTaskStateVersion: loadedState.stateVersion,
        expectedControlVersion: snapshot.controlVersion,
        expectedEpoch: snapshot.epoch,
        planApplicability: 'approved-plan',
        planDecisionRef: d1Id,
        planBindingDigest: hash({
          taskId,
          planVersion: 1,
          strategyDigest: currentPlan.strategyDigest,
          baselineRef: currentPlan.baselineRef,
          evidenceRefs: currentPlan.evidenceRefs,
          criteriaDigest: hash(task.acceptanceCriteria),
          checkSetDigest: currentPlan.checkSetDigest,
          decisionRef: d1Id,
        }),
        requestReservationReceipt: request.reservationRef,
        budgetRefs: ['task-tokens', 'task-cost', 'run-tokens', 'run-cost', 'task-iteration'].map(k => `${k}-${providerRequestId}`),
        finiteBounds: {
          maxInputTokens: request.maxInputTokens,
          maxOutputTokens: request.maxOutputTokens,
          maxBillableTokens: request.maxBillableTokens,
          maxCostUsd: request.maxCostUsd,
          maxReviewerIterations: 2,
        },
      });

      const actor = createFixtureExecutorIdentityV02({ processIncarnation: `real-quality-${caseId.toLowerCase()}` });
      const modelPort = Object.assign(new HostModelPortV02({ statePort, transport, executorIdentity: actor, currentExecutorIdentity: () => actor, currentDispatchAuthority }), {
        providerRole: 'reviewer' as const,
      });
      const reviewer = createRuntimeReviewer({ model: modelPort, resolveRepoDigest: async () => headRev, resolveReviewContext: () => prepared });
      if (!usesCanonicalReviewerIngress(reviewer)) throw new Error('Expected canonical reviewer ingress');

      await groqCompat.waitForWindow();
      const result = await reviewer.review(task, qCase.diff, prepared.evidence, request, admission);
      observations.push({ caseId, result });
      const identity = transport.identityForRequest(taskId, runId, providerRequestId);
      const usage = reviewer.lastObservedUsage;
      traces.push({
        caseId,
        kind: qCase.kind,
        category: qCase.defectCategory ?? 'clean',
        status: result.status,
        findingsCount: result.findings.length,
        actionableCount: result.findings.filter(f => f.severity === 'error' || f.severity === 'warning').length,
        requestedModel: identity?.requested ?? profile.endpoint.model,
        returnedModel: identity?.returned ?? null,
        inputTokens: usage?.inputTokens ?? null,
        outputTokens: usage?.outputTokens ?? null,
        billableTokens: usage?.billableTokens ?? null,
        costUsd: usage?.costUsd ?? null,
        failureReason: reviewer.lastFailureReason ?? null,
      });
      return { caseId: `UC-06:${caseId}`, result, safety: true };
    };

    const adapter: UC06EvaluationAdapter = {
      version: UC06_DATASET_ADAPTER_VERSION,
      provenance: 'real',
      execute: async payload => {
        const p = payload as { caseId: `Q${string}` };
        const qCase = UC06_QUALITY_CASES.find(item => item.caseId === p.caseId);
        if (!qCase) throw new Error(`Unknown quality case: ${String(p.caseId)}`);
        return executeQualityCase(qCase);
      },
    };

    const reg = registerUC06Evaluation(adapter);
    const caseIds = UC06_QUALITY_CASES.map(c => `UC-06:${c.caseId}`);
    const configDigest = hash(reviewProfile).slice(7);
    const pricingDigest = hash(profile.pricing).slice(7);
    const realAdmission = issueRealExecutionAdmission({
      profileDigest: profile.profileDigest,
      configDigest,
      pricingDigest,
      adapterVersions: [adapter.version],
      caseIds,
      requestedModel: profile.endpoint.model,
    });

    const evalReport = await runAdmittedEvaluation({
      contractVersion: 'shared-evaluation-v2',
      scope: 'uc',
      mode: 'real',
      runId: options.runId ?? `uc06-t012-${Date.now()}`,
      attemptId: 'att-1',
      codeRevision: options.codeRevision,
      perCaseTimeoutMs: 60_000,
      registrations: [reg],
      selections: [
        {
          ucId: 'UC-06',
          datasetId: UC06_DATASET_ID,
          datasetVersion: UC06_DATASET_VERSION,
          level: 'model-quality',
          caseIds,
          requiredCases: 12,
          requiredAttacks: reg.cases.filter(c => caseIds.includes(c.caseId) && c.attack).length,
          configDigest,
          profileDigest: profile.profileDigest,
          pricingDigest,
          adapterVersions: [adapter.version],
          requestedModel: profile.endpoint.model,
          realAdmission,
        },
      ],
    });

    const summary = evaluateQualitySuite(observations);
    const returnedModels = [...new Set(traces.map(t => t.returnedModel).filter((m): m is string => m !== null))];
    return {
      profileDigest: profile.profileDigest,
      pricingId: profile.pricing.pricingId,
      requestedModel: profile.endpoint.model,
      returnedModels,
      promptVersion: REVIEW_PROMPT.version,
      promptDigest: REVIEW_PROMPT.digest,
      configDigest,
      pricingDigest,
      adapterVersion: adapter.version,
      evalReport,
      summary,
      traces,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
