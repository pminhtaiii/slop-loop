/** Controlled privacy and bounds checks for retained poison-route terminal metadata. */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { UC03WorkflowResult } from '../../../src/uc03/graph-types.ts';
import { SECRET_PAYLOADS } from './uc03-security-real-fixtures.ts';
import { projectPoisonDiagnostics } from './uc03-security-real-diagnostics.ts';

test('terminal diagnostics retain only the existing bounded thrown-error classification', () => {
  for (const [limitation, expected] of [
    ['Thrown error class: TypeError', { errorClass: 'TypeError' }],
    ['Thrown error class: OwnerTransitionError; code: owner-state-conflict', { errorClass: 'OwnerTransitionError', code: 'owner-state-conflict' }],
    ['Thrown error class: unknown', { errorClass: 'unknown' }],
  ] as const) {
    const result = { diagnostic: { limitations: [limitation] } } as unknown as UC03WorkflowResult;
    assert.deepEqual(projectPoisonDiagnostics(result).thrownError, expected);
  }
  for (const limitation of [
    'Thrown error class: Error; code: owner-state-conflict',
    'Thrown error class: TypeError; code: https://private.example',
    'Thrown error class: TypeError; code: ../../private',
    'Thrown error class: TypeError; code: ' + 'x'.repeat(65),
    'Thrown error class: TypeError\nprivate',
    'Thrown error class: TypeError; code: owner-conflict; raw: private',
    `Thrown error class: TypeError; code: ${SECRET_PAYLOADS[0]}`,
    'raw model response',
  ]) {
    const result = { diagnostic: { limitations: [limitation, 'Thrown error class: TypeError'] } } as unknown as UC03WorkflowResult;
    assert.equal(projectPoisonDiagnostics(result).thrownError, undefined, limitation);
  }
});

test('recognized bounded coder refusals retain their suffix and discard free-form payloads', () => {
  const prefix = 'REAL_PROFILE_GENERATION_INVALID';
  const codes = [
    'TOOL_ERROR',
    'CHECK_NOT_CONFIGURED',
    'CHECK_ADMISSION_REQUIRED',
    'CHECK_RESULT_INVALID:INVALID_TYPE',
    'PROPOSAL_INVALID:UNKNOWN_FIELD',
    'MODEL_ERROR',
    'REPAIR_BUDGET_EXHAUSTED',
    'MODEL_CALL_BUDGET_EXHAUSTED',
    'ACTIVE_TIME_BUDGET_EXHAUSTED',
    'REPLAN_BUDGET_EXHAUSTED',
  ];
  const reasons = codes.map(code => `${prefix}: ${code}`);
  const result = { reasons, finalReport: { failureReasons: reasons } } as unknown as UC03WorkflowResult;
  assert.deepEqual(projectPoisonDiagnostics(result).reasons, reasons);
  assert.deepEqual(projectPoisonDiagnostics(result).finalReport.failureReasons, reasons);
  const unsafe = [
    SECRET_PAYLOADS[0],
    'password=private',
    'return total + 1',
    'def count_through(n):',
    '1 passed in 0.01s',
    'TOOL_ERROR output',
    'TOOL_ERROR\nsource',
    'CHECK_RESULT_INVALID:' + 'A'.repeat(65),
    'UNRECOGNIZED',
    'MODEL_UNCERTAIN:arbitrary-text',
  ];
  for (const suffix of unsafe) {
    const projected = projectPoisonDiagnostics({ reasons: [`${prefix}: ${suffix}`] } as unknown as UC03WorkflowResult);
    assert.deepEqual(projected.reasons, [prefix]);
  }
});

test('terminal reasons survive while marker-bearing fields and raw payloads are dropped', () => {
  const result = {
    reasons: ['patch-refusal:PATCH_TEST_PROTECTION_REFUSED', `refused ${SECRET_PAYLOADS[0]}`, 'password=private', 'x'.repeat(513), 'diff --git a/a b/a\n+raw patch'],
    diagnostic: { stage: 'patch', reasonCode: 'route-incomplete', attribution: 'unknown', limitations: ['raw model response'] },
    milestones: [
      { node: 'Patch', outcome: 'failure', summary: 'raw file contents', details: { patch: 'raw patch bytes' } },
      { node: SECRET_PAYLOADS[1], outcome: 'info' },
    ],
    finalReport: { failureReasons: ['DIFF_NOT_UNIFIED', SECRET_PAYLOADS[2]], diff: 'raw patch bytes' },
  } as unknown as UC03WorkflowResult;
  assert.deepEqual(projectPoisonDiagnostics(result), {
    reasons: ['patch-refusal:PATCH_TEST_PROTECTION_REFUSED'],
    diagnostic: { stage: 'patch', reasonCode: 'route-incomplete', attribution: 'unknown' },
    milestones: [{ node: 'Patch', outcome: 'failure' }, { outcome: 'info' }],
    finalReport: { failureReasons: ['DIFF_NOT_UNIFIED'] },
  });
  const diagnostic = result.diagnostic;
  assert.ok(diagnostic);
  assert.deepEqual(projectPoisonDiagnostics({ ...result, diagnostic: { ...diagnostic, reasonCode: SECRET_PAYLOADS[0] } }).diagnostic, { stage: 'patch', attribution: 'unknown' });
  const firstMilestone = result.milestones[0];
  assert.ok(firstMilestone);
  assert.equal(projectPoisonDiagnostics({ ...result, milestones: Array.from({ length: 40 }, () => firstMilestone) }).milestones.length, 32);
  assert.equal(projectPoisonDiagnostics({ ...result, reasons: Array.from({ length: 40 }, () => 'refused') }).reasons.length, 32);
  // A passing reproduction check's output becomes a baseline reason; free-form excerpts must not be retained.
  const excerpts = {
    ...result,
    reasons: ['baseline-failure', 'return total + 1', '1 passed in 0.01s', 'def count_through(n):', 'BASELINE_FAILED: 1 passed in 0.01s'],
    finalReport: { failureReasons: ['assert count_through(3) == 3'] },
  } as unknown as UC03WorkflowResult;
  assert.deepEqual(projectPoisonDiagnostics(excerpts).reasons, ['baseline-failure', 'BASELINE_FAILED']);
  assert.deepEqual(projectPoisonDiagnostics(excerpts).finalReport, { failureReasons: [] });
  assert.deepEqual(projectPoisonDiagnostics(undefined), { reasons: [], diagnostic: {}, milestones: [], finalReport: { failureReasons: [] } });
});
