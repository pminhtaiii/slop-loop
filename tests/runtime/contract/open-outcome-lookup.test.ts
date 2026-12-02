import assert from 'node:assert/strict';
import test from 'node:test';
import { computeAttemptOutcomeDigest, computeCanonicalSha256, validateOpenOutcomeLookupV02 } from '../../../src/contracts/foundation/uc03.ts';
import { computeAdmissionDigest } from '../../../src/contracts/foundation/uc03/v02/admission.ts';
import {
  createTestAttemptReceiptV02,
  createTestClaimReceiptV02,
  createTestDiagnosticPatchAdmissionContextV02,
  createTestExecutorIdentityV02,
  createTestProviderAdmissionContextV02,
  createTestProviderOutcomeReceiptV02,
  createTestProviderRequest,
  createTestRepositoryAdmissionContextV02,
  createTestRepositoryCommandAdmissionContextV02,
  createTestRepositoryOutcomeReceiptV02,
} from '../support/uc03/state-fixtures.ts';

function withRecomputedOutcomeDigest<T extends Record<string, unknown>>(admission: Record<string, unknown>, outcome: T, overrideAdmissionDigest?: string): T {
  const next = {
    ...outcome,
    admissionDigest: overrideAdmissionDigest ?? computeAdmissionDigest(admission),
    ...(admission['policyAuthorityRef'] !== undefined ? { policyAuthorityRef: admission['policyAuthorityRef'] } : {}),
    receiptDigest: 'sha256:placeholder',
  };
  return { ...next, receiptDigest: computeAttemptOutcomeDigest(next) } as T;
}

test('CR-ADMISSION: validateOpenOutcomeLookupV02 accepts valid repository and provider lookups including historical versions', () => {
  // 1. Repository run-command (uncertain) with historical policy/versions checked against a newer live controlVersion.
  const cmdCtx = createTestRepositoryCommandAdmissionContextV02({
    expectedTaskStateVersion: 1,
    expectedControlVersion: 2,
    expectedEpoch: 1,
    policyAuthorityRef: {
      policyId: 'policy-legacy',
      policyVersion: '0.9.0',
      configId: 'config-legacy',
      configVersion: '0.9.0',
      issuerKeyRef: 'key-legacy-001',
      decisionAuthorityGeneration: 1,
    },
  });
  const cmdClaim = createTestClaimReceiptV02({
    taskId: cmdCtx.taskId,
    runId: cmdCtx.runId,
    subjectKind: cmdCtx.subjectKind,
    planApplicability: cmdCtx.planApplicability,
    preClaimTaskStateVersion: cmdCtx.expectedTaskStateVersion,
    preClaimControlVersion: cmdCtx.expectedControlVersion,
    postClaimControlVersion: cmdCtx.expectedControlVersion + 1,
    epoch: cmdCtx.expectedEpoch,
    reservationRefs: cmdCtx.reservationRefs,
  });
  const cmdAttempt = createTestAttemptReceiptV02({
    attemptId: 'att-hist-cmd-001',
    claimId: cmdClaim.claimId,
    taskId: cmdCtx.taskId,
    executorIdentity: createTestExecutorIdentityV02({ payloadDigest: cmdCtx.actionDigest }),
    preAttemptTaskStateVersion: cmdCtx.expectedTaskStateVersion,
    postBeginTaskStateVersion: cmdCtx.expectedTaskStateVersion,
    preAttemptControlVersion: cmdClaim.postClaimControlVersion,
    postBeginControlVersion: cmdClaim.postClaimControlVersion + 1,
    epoch: cmdCtx.expectedEpoch,
  });
  const cmdOutcome = createTestRepositoryOutcomeReceiptV02(cmdClaim, cmdAttempt, cmdCtx, { outcome: 'uncertain' });
  const cmdLookup = validateOpenOutcomeLookupV02(
    { status: 'uncertain', admission: cmdCtx, claim: cmdClaim, attempt: cmdAttempt, outcome: cmdOutcome },
    {
      expectedAttemptId: cmdAttempt.attemptId,
      expectedSubjectKind: 'repository-action',
      expectedRepositoryOperation: 'run-command',
      currentControlVersion: 42,
    },
  );
  assert.equal(cmdLookup.ok, true, 'historical repository command lookup must validate without live version/authority enforcement');

  // 2. Repository apply-patch (approved-plan observed-unsettled & pre-plan-diagnostic uncertain).
  const patchCtx = createTestRepositoryAdmissionContextV02();
  const patchClaim = createTestClaimReceiptV02({
    claimId: 'claim-patch-001',
    taskId: patchCtx.taskId,
    runId: patchCtx.runId,
    preClaimTaskStateVersion: patchCtx.expectedTaskStateVersion,
    preClaimControlVersion: patchCtx.expectedControlVersion,
    postClaimControlVersion: patchCtx.expectedControlVersion + 1,
    epoch: patchCtx.expectedEpoch,
    reservationRefs: patchCtx.reservationRefs,
  });
  const patchAttempt = createTestAttemptReceiptV02({
    attemptId: 'att-patch-001',
    claimId: patchClaim.claimId,
    taskId: patchCtx.taskId,
    executorIdentity: createTestExecutorIdentityV02({ payloadDigest: patchCtx.actionDigest }),
    preAttemptTaskStateVersion: patchCtx.expectedTaskStateVersion,
    postBeginTaskStateVersion: patchCtx.expectedTaskStateVersion + 1,
    preAttemptControlVersion: patchClaim.postClaimControlVersion,
    postBeginControlVersion: patchClaim.postClaimControlVersion + 1,
    epoch: patchCtx.expectedEpoch,
  });
  const patchOutcome = createTestRepositoryOutcomeReceiptV02(patchClaim, patchAttempt, patchCtx, { outcome: 'observed' });
  assert.equal(
    validateOpenOutcomeLookupV02(
      { status: 'observed-unsettled', admission: patchCtx, claim: patchClaim, attempt: patchAttempt, outcome: patchOutcome },
      { expectedAttemptId: patchAttempt.attemptId, expectedSubjectKind: 'repository-action', expectedRepositoryOperation: 'apply-patch' },
    ).ok,
    true,
  );

  const diagCtx = createTestDiagnosticPatchAdmissionContextV02();
  const diagClaim = createTestClaimReceiptV02({
    claimId: 'claim-diag-001',
    taskId: diagCtx.taskId,
    runId: diagCtx.runId,
    planApplicability: diagCtx.planApplicability,
    preClaimTaskStateVersion: diagCtx.expectedTaskStateVersion,
    preClaimControlVersion: diagCtx.expectedControlVersion,
    postClaimControlVersion: diagCtx.expectedControlVersion + 1,
    epoch: diagCtx.expectedEpoch,
    reservationRefs: diagCtx.reservationRefs,
  });
  const diagAttempt = createTestAttemptReceiptV02({
    attemptId: 'att-diag-001',
    claimId: diagClaim.claimId,
    taskId: diagCtx.taskId,
    executorIdentity: createTestExecutorIdentityV02({ payloadDigest: diagCtx.actionDigest }),
    preAttemptTaskStateVersion: diagCtx.expectedTaskStateVersion,
    postBeginTaskStateVersion: diagCtx.expectedTaskStateVersion,
    preAttemptControlVersion: diagClaim.postClaimControlVersion,
    postBeginControlVersion: diagClaim.postClaimControlVersion + 1,
    epoch: diagCtx.expectedEpoch,
  });
  const diagOutcome = createTestRepositoryOutcomeReceiptV02(diagClaim, diagAttempt, diagCtx, { outcome: 'uncertain' });
  assert.equal(
    validateOpenOutcomeLookupV02(
      { status: 'uncertain', admission: diagCtx, claim: diagClaim, attempt: diagAttempt, outcome: diagOutcome },
      { expectedAttemptId: diagAttempt.attemptId, expectedSubjectKind: 'repository-action', expectedRepositoryOperation: 'apply-patch' },
    ).ok,
    true,
  );

  // 3. Provider-request (reviewer with historical pricing/config)
  const reviewerReq = createTestProviderRequest({ role: 'reviewer', purpose: 'review_repair' });
  const provCtx = createTestProviderAdmissionContextV02({ providerRequest: reviewerReq });
  const provClaim = createTestClaimReceiptV02({
    claimId: 'claim-prov-001',
    taskId: provCtx.taskId,
    runId: provCtx.runId,
    subjectKind: 'provider-request',
    planApplicability: provCtx.planApplicability,
    preClaimTaskStateVersion: provCtx.expectedTaskStateVersion,
    preClaimControlVersion: provCtx.expectedControlVersion,
    postClaimControlVersion: provCtx.expectedControlVersion + 1,
    epoch: provCtx.expectedEpoch,
    reservationRefs: [provCtx.requestReservationReceipt, ...provCtx.budgetRefs],
  });
  const provAttempt = createTestAttemptReceiptV02({
    attemptId: 'att-prov-001',
    claimId: provClaim.claimId,
    taskId: provCtx.taskId,
    executorIdentity: createTestExecutorIdentityV02({
      payloadDigest: computeCanonicalSha256({
        providerRequestId: provCtx.providerRequestId,
        requestContentDigest: provCtx.requestContentDigest,
        role: provCtx.role,
      }),
    }),
    preAttemptTaskStateVersion: provCtx.expectedTaskStateVersion,
    postBeginTaskStateVersion: provCtx.expectedTaskStateVersion,
    preAttemptControlVersion: provClaim.postClaimControlVersion,
    postBeginControlVersion: provClaim.postClaimControlVersion + 1,
    epoch: provCtx.expectedEpoch,
  });
  const provOutcome = createTestProviderOutcomeReceiptV02(provClaim, provAttempt, provCtx, { outcome: 'uncertain' });
  assert.equal(
    validateOpenOutcomeLookupV02(
      { status: 'uncertain', admission: provCtx, claim: provClaim, attempt: provAttempt, outcome: provOutcome },
      { expectedAttemptId: provAttempt.attemptId, expectedSubjectKind: 'provider-request', currentControlVersion: 99 },
    ).ok,
    true,
  );
});

test('CR-ADMISSION: corrupted repository admissions fail closed even when outcome admissionDigest is recomputed', () => {
  const basePatch = createTestRepositoryAdmissionContextV02();
  const baseCmd = createTestRepositoryCommandAdmissionContextV02();

  const makeBundle = (admissionRecord: Record<string, unknown>, baseKind: 'patch' | 'command') => {
    const template = baseKind === 'patch' ? basePatch : baseCmd;
    const claim = createTestClaimReceiptV02({
      claimId: `claim-corrupt-${baseKind}`,
      taskId: template.taskId,
      runId: template.runId,
      preClaimTaskStateVersion: template.expectedTaskStateVersion,
      preClaimControlVersion: template.expectedControlVersion,
      postClaimControlVersion: template.expectedControlVersion + 1,
      epoch: template.expectedEpoch,
      reservationRefs: template.reservationRefs,
    });
    const attempt = createTestAttemptReceiptV02({
      attemptId: `att-corrupt-${baseKind}`,
      claimId: claim.claimId,
      taskId: template.taskId,
      executorIdentity: createTestExecutorIdentityV02({ payloadDigest: template.actionDigest }),
      preAttemptTaskStateVersion: template.expectedTaskStateVersion,
      postBeginTaskStateVersion: baseKind === 'patch' ? template.expectedTaskStateVersion + 1 : template.expectedTaskStateVersion,
      preAttemptControlVersion: claim.postClaimControlVersion,
      postBeginControlVersion: claim.postClaimControlVersion + 1,
      epoch: template.expectedEpoch,
    });
    const outcome = withRecomputedOutcomeDigest(admissionRecord, createTestRepositoryOutcomeReceiptV02(claim, attempt, template, { outcome: 'uncertain' }) as unknown as Record<string, unknown>);
    return { status: 'uncertain' as const, admission: admissionRecord, claim, attempt, outcome };
  };

  // Missing policyAuthorityRef with recomputed admissionDigest (exact CodeRabbit 4764973799 attack).
  const missingAuth = { ...(basePatch as unknown as Record<string, unknown>) };
  delete missingAuth['policyAuthorityRef'];
  assert.equal(validateOpenOutcomeLookupV02(makeBundle(missingAuth, 'patch')).ok, false, 'missing policyAuthorityRef must fail even with recomputed admissionDigest');

  // Malformed policyAuthorityRef generation.
  const badAuthGen = {
    ...(basePatch as unknown as Record<string, unknown>),
    policyAuthorityRef: { ...basePatch.policyAuthorityRef, decisionAuthorityGeneration: 0 },
  };
  assert.equal(validateOpenOutcomeLookupV02(makeBundle(badAuthGen, 'patch')).ok, false, 'non-positive decisionAuthorityGeneration must fail');

  // Missing policyEvaluationReceipt.
  const missingPe = { ...(basePatch as unknown as Record<string, unknown>) };
  delete missingPe['policyEvaluationReceipt'];
  assert.equal(validateOpenOutcomeLookupV02(makeBundle(missingPe, 'patch')).ok, false, 'missing policyEvaluationReceipt must fail');

  // FORBIDDEN evaluation receipt.
  const forbiddenPe = {
    ...(basePatch as unknown as Record<string, unknown>),
    policyEvaluationReceipt: { ...basePatch.policyEvaluationReceipt, result: 'FORBIDDEN' },
  };
  assert.equal(validateOpenOutcomeLookupV02(makeBundle(forbiddenPe, 'patch')).ok, false, 'FORBIDDEN policyEvaluationReceipt must never pass');

  // APPROVAL_REQUIRED without actionDecisionReceipt.
  const missingAd = {
    ...(basePatch as unknown as Record<string, unknown>),
    policyEvaluationReceipt: { ...basePatch.policyEvaluationReceipt, result: 'APPROVAL_REQUIRED' },
  };
  assert.equal(validateOpenOutcomeLookupV02(makeBundle(missingAd, 'patch')).ok, false, 'APPROVAL_REQUIRED without actionDecisionReceipt must fail');

  // Mismatched patchDigest.
  const badPatchDigest = {
    ...(basePatch as unknown as Record<string, unknown>),
    patchDigest: computeCanonicalSha256('tampered patch content'),
  };
  assert.equal(validateOpenOutcomeLookupV02(makeBundle(badPatchDigest, 'patch')).ok, false, 'mismatched patchDigest must fail');

  // Missing commandView / non-readonly commandView.
  const missingView = { ...(baseCmd as unknown as Record<string, unknown>) };
  delete missingView['commandView'];
  assert.equal(validateOpenOutcomeLookupV02(makeBundle(missingView, 'command')).ok, false, 'missing commandView must fail');

  const writableView = {
    ...(baseCmd as unknown as Record<string, unknown>),
    commandView: { ...baseCmd.commandView, mountedReadOnly: false },
  };
  assert.equal(validateOpenOutcomeLookupV02(makeBundle(writableView, 'command')).ok, false, 'commandView.mountedReadOnly=false must fail');

  // Missing finiteBounds and empty reservationRefs.
  const missingBounds = { ...(baseCmd as unknown as Record<string, unknown>) };
  delete missingBounds['finiteBounds'];
  assert.equal(validateOpenOutcomeLookupV02(makeBundle(missingBounds, 'command')).ok, false, 'missing finiteBounds must fail');

  const emptyRes = { ...(basePatch as unknown as Record<string, unknown>), reservationRefs: [] };
  assert.equal(validateOpenOutcomeLookupV02(makeBundle(emptyRes, 'patch')).ok, false, 'empty reservationRefs must fail');

  // Corrupted declared admissionDigest field on admission itself.
  const badDeclaredDigest = {
    ...(basePatch as unknown as Record<string, unknown>),
    admissionDigest: computeCanonicalSha256('wrong-admission-digest'),
  };
  assert.equal(validateOpenOutcomeLookupV02(makeBundle(badDeclaredDigest, 'patch')).ok, false, 'tampered admission.admissionDigest must fail');

  // Protected testPath optional field on diagnostic context.
  const protectedTestPath = {
    ...(baseCmd as unknown as Record<string, unknown>),
    testPath: '.git/hooks/pre-commit',
  };
  assert.equal(validateOpenOutcomeLookupV02(makeBundle(protectedTestPath, 'command')).ok, false, 'protected testPath must fail');
});

test('CR-ADMISSION: corrupted provider admissions fail closed even when outcome admissionDigest is recomputed', () => {
  const baseProv = createTestProviderAdmissionContextV02();

  const makeBundle = (admissionRecord: Record<string, unknown>, base = baseProv) => {
    const claim = createTestClaimReceiptV02({
      claimId: `claim-prov-corrupt-${base.role}`,
      taskId: base.taskId,
      runId: base.runId,
      subjectKind: 'provider-request',
      planApplicability: base.planApplicability,
      preClaimTaskStateVersion: base.expectedTaskStateVersion,
      preClaimControlVersion: base.expectedControlVersion,
      postClaimControlVersion: base.expectedControlVersion + 1,
      epoch: base.expectedEpoch,
      reservationRefs: [base.requestReservationReceipt, ...base.budgetRefs],
    });
    const attempt = createTestAttemptReceiptV02({
      attemptId: `att-prov-corrupt-${base.role}`,
      claimId: claim.claimId,
      taskId: base.taskId,
      executorIdentity: createTestExecutorIdentityV02({
        payloadDigest: computeCanonicalSha256({
          providerRequestId: base.providerRequestId,
          requestContentDigest: base.requestContentDigest,
          role: base.role,
        }),
      }),
      preAttemptTaskStateVersion: base.expectedTaskStateVersion,
      postBeginTaskStateVersion: base.expectedTaskStateVersion,
      preAttemptControlVersion: claim.postClaimControlVersion,
      postBeginControlVersion: claim.postClaimControlVersion + 1,
      epoch: base.expectedEpoch,
    });
    const outcome = withRecomputedOutcomeDigest(admissionRecord, createTestProviderOutcomeReceiptV02(claim, attempt, base, { outcome: 'uncertain' }) as unknown as Record<string, unknown>);
    return { status: 'uncertain' as const, admission: admissionRecord, claim, attempt, outcome };
  };

  const missingIdentity = { ...(baseProv as unknown as Record<string, unknown>) };
  delete missingIdentity['providerIdentity'];
  assert.equal(validateOpenOutcomeLookupV02(makeBundle(missingIdentity)).ok, false, 'missing providerIdentity must fail');

  const missingReceipt = { ...(baseProv as unknown as Record<string, unknown>) };
  delete missingReceipt['providerAdmissionReceipt'];
  assert.equal(validateOpenOutcomeLookupV02(makeBundle(missingReceipt)).ok, false, 'missing providerAdmissionReceipt must fail');

  const missingBounds = { ...(baseProv as unknown as Record<string, unknown>) };
  delete missingBounds['finiteBounds'];
  assert.equal(validateOpenOutcomeLookupV02(makeBundle(missingBounds)).ok, false, 'missing finiteBounds must fail');

  const emptyBudgets = { ...(baseProv as unknown as Record<string, unknown>), budgetRefs: [] };
  assert.equal(validateOpenOutcomeLookupV02(makeBundle(emptyBudgets)).ok, false, 'empty budgetRefs must fail');

  // R2-REVIEWER-TEST: verify valid reviewer bundle passes first, then drop ONLY maxReviewerIterations.
  const validReviewer = createTestProviderAdmissionContextV02({
    providerRequest: createTestProviderRequest({ role: 'reviewer', purpose: 'review_repair' }),
  });
  assert.equal(
    validateOpenOutcomeLookupV02(makeBundle(validReviewer as unknown as Record<string, unknown>, validReviewer)).ok,
    true,
    'valid reviewer bundle must pass before removing maxReviewerIterations',
  );
  const { maxReviewerIterations: _dropped, ...coderShapeBounds } = validReviewer.finiteBounds;
  void _dropped;
  const reviewerNoLimit: Record<string, unknown> = {
    ...(validReviewer as unknown as Record<string, unknown>),
    finiteBounds: coderShapeBounds,
  };
  if (Object.hasOwn(reviewerNoLimit, 'admissionDigest')) {
    reviewerNoLimit['admissionDigest'] = computeAdmissionDigest(reviewerNoLimit);
  }
  const reviewerNoLimitResult = validateOpenOutcomeLookupV02(makeBundle(reviewerNoLimit, validReviewer));
  assert.equal(reviewerNoLimitResult.ok, false, 'reviewer without maxReviewerIterations must fail');
  assert.equal(
    reviewerNoLimitResult.errors.some(err => err.path === 'admission.finiteBounds.maxReviewerIterations'),
    true,
    'missing maxReviewerIterations must report admission.finiteBounds.maxReviewerIterations',
  );

  // R2-BOUNDS: reject providerRequest[field] > finiteBounds[field] across all four finite bounds even with recomputed digests.
  assert.equal(validateOpenOutcomeLookupV02(makeBundle(baseProv as unknown as Record<string, unknown>, baseProv)).ok, true, 'exact request-to-bound equality must pass');
  for (const field of ['maxInputTokens', 'maxOutputTokens', 'maxBillableTokens', 'maxCostUsd'] as const) {
    const exceededAdm: Record<string, unknown> = {
      ...(baseProv as unknown as Record<string, unknown>),
      finiteBounds: {
        ...baseProv.finiteBounds,
        [field]: Math.max(1, baseProv.providerRequest[field] - 1),
      },
    };
    if (field === 'maxCostUsd') {
      exceededAdm['finiteBounds'] = {
        ...baseProv.finiteBounds,
        maxCostUsd: baseProv.providerRequest.maxCostUsd * 0.5,
      };
    }
    exceededAdm['admissionDigest'] = computeAdmissionDigest(exceededAdm);
    const result = validateOpenOutcomeLookupV02(makeBundle(exceededAdm, baseProv));
    assert.equal(result.ok, false, `providerRequest.${field} exceeding finiteBounds.${field} must fail even with recomputed admissionDigest`);
    assert.equal(
      result.errors.some(err => err.path === `admission.finiteBounds.${field}` && err.code === 'PROVIDER_BOUND_EXCEEDED'),
      true,
      `exceeded ${field} must report PROVIDER_BOUND_EXCEEDED at admission.finiteBounds.${field}`,
    );
  }

  const throwingInput = {
    get status() {
      throw new Error('getter bomb');
    },
  };
  assert.equal(validateOpenOutcomeLookupV02(throwingInput).ok, false, 'hostile getter input must fail closed without throwing');
});
