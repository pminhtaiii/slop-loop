/** Maps persisted UC-03 route state onto the bounded diagnostic vocabulary. */

import type { TaskState } from '../contracts/foundation/uc03.ts';
import { createEvaluationDiagnostic, type DiagnosticComponent, type DiagnosticStage, type EvaluationDiagnostic } from '../runtime/evaluation-diagnostics.ts';
import type { UC03GraphState } from './graph-state.ts';

/** Persisted route node is the only stage evidence the result boundary has; anything else stays unknown. */
const NODE_STAGES: Readonly<Record<string, DiagnosticStage>> = {
  Validate: 'preflight',
  NeedsInfo: 'intake',
  Investigate: 'investigate',
  AwaitPlan: 'approve',
  AwaitFeedback: 'approve',
  Patch: 'patch',
  Repair: 'patch',
  Verify: 'verify',
  Review: 'review',
  Deliver: 'deliver',
};

export function stageForNode(node: TaskState['node'] | undefined): DiagnosticStage {
  return (node ? NODE_STAGES[node] : undefined) ?? 'unknown';
}

const CODER_REFUSAL_PREFIX = 'REAL_PROFILE_GENERATION_INVALID: ';

/** Emitted by `executeReplan` (`replan.ts`) ahead of its opaque owner operationRef; everything after it is uninterpretable text. */
const UNCERTAIN_OWNER_MARKER = 'replan-owner-outcome-uncertain';

/** Exact coder-boundary codes (the agent's own bounded vocabulary, never exception text) and the category each one observes. */
const CODER_REFUSALS: readonly { readonly match: RegExp; readonly component: DiagnosticComponent; readonly attribution: 'model' | 'tool' | 'environment' | 'unknown'; readonly reasonCode: string }[] =
  [
    { match: /^REPAIR_BUDGET_EXHAUSTED$/u, component: 'workflow', attribution: 'unknown', reasonCode: 'repair-budget-exhausted' },
    {
      match: /^(?:PROPOSAL_INVALID:[A-Z_]{1,64}|PLAN_REF_MISMATCH|PATCH_PATH_MISMATCH|PATCH_OUTSIDE_PLAN_SCOPE|MODEL_INVALID)$/u,
      component: 'model-output',
      attribution: 'model',
      reasonCode: 'coder-proposal-invalid',
    },
    { match: /^(?:TOOL_ERROR|CHECK_NOT_CONFIGURED|CHECK_ADMISSION_REQUIRED|CHECK_RESULT_INVALID:[A-Z_]{1,64})$/u, component: 'repository-tool', attribution: 'tool', reasonCode: 'coder-tool-refused' },
    { match: /^(?:MODEL_ERROR|MODEL_UNCERTAIN:[A-Za-z0-9_.-]{1,64})$/u, component: 'provider', attribution: 'environment', reasonCode: 'coder-dispatch-failed' },
  ];

function coderRefusal(reasons: readonly string[]): (typeof CODER_REFUSALS)[number] | undefined {
  // An uncertain owner outcome carries an opaque operationRef; scanning it would attribute an unobserved failure.
  if (reasons.includes(UNCERTAIN_OWNER_MARKER)) return undefined;
  for (const reason of reasons) {
    if (!reason.startsWith(CODER_REFUSAL_PREFIX)) continue;
    const code = reason.slice(CODER_REFUSAL_PREFIX.length);
    const found = CODER_REFUSALS.find(entry => entry.match.test(code));
    if (found) return found;
  }
  return undefined;
}

// Only fixed descriptions cross the milestone boundary. Never copy provider text or opaque owner references.
export function failureSummary(node: TaskState['node'], reasons: readonly string[]): string {
  const stage = stageForNode(node);
  const refusal = coderRefusal(reasons);
  let detail = 'No specific failure reason was recorded.';
  if (stage === 'patch' && !reasons.includes(UNCERTAIN_OWNER_MARKER)) {
    if (reasons.includes('patch-refusal:PATCH_CONTEXT_MISMATCH')) detail = 'The patch did not match the current file. No patch was applied.';
    if (reasons.includes('patch-refusal:revision-drift')) detail = 'The workspace revision changed before the patch could be admitted.';
    if (reasons.includes('patch-refusal:policy-forbidden')) detail = 'The patch was blocked by policy.';
  }
  switch (refusal?.reasonCode) {
    case 'coder-proposal-invalid':
      detail = 'The model returned an invalid proposal.';
      if (reasons.includes(CODER_REFUSAL_PREFIX + 'PLAN_REF_MISMATCH')) detail = 'The patch did not reference the approved plan.';
      if (reasons.includes(CODER_REFUSAL_PREFIX + 'PATCH_PATH_MISMATCH')) detail = 'The files in the diff did not match the proposed targets.';
      if (reasons.includes(CODER_REFUSAL_PREFIX + 'PATCH_OUTSIDE_PLAN_SCOPE')) detail = 'The patch targeted files outside the approved plan.';
      if (reasons.includes(CODER_REFUSAL_PREFIX + 'PROPOSAL_INVALID:DIFF_NOT_UNIFIED')) detail = 'The unified diff needs a numeric hunk header such as @@ -1,2 +1,3 @@.';
      if (reasons.includes(CODER_REFUSAL_PREFIX + 'PROPOSAL_INVALID:DIFF_INVALID_BODY')) detail = 'Check the unified diff file headers, line prefixes and hunk counts.';
      break;
    case 'coder-dispatch-failed':
      detail = 'The model request failed or its outcome is uncertain.';
      break;
    case 'coder-tool-refused':
      detail = 'A repository tool or check was refused.';
      break;
    case 'repair-budget-exhausted':
      detail = 'The repair budget was exhausted.';
  }
  return 'Repair stopped at ' + stage + '. ' + detail;
}

/**
 * The graph state carries no diagnostic annotation, so a non-complete route outcome is reported from
 * the persisted node and milestones, optionally labelled with one recognised bounded coder-boundary
 * refusal code (`REAL_PROFILE_GENERATION_INVALID: ...`) mapped to its observed category. An
 * unrecognised code falls back to the generic `route-incomplete`/`workflow` unknown diagnostic. The
 * failing component is never inferred here, and a recognised category is never claimed as a root cause.
 */
export function diagnosticForOutcome(output: UC03GraphState): { readonly diagnostic?: EvaluationDiagnostic | undefined } {
  const outcome = output.finalReport?.outcome ?? output.terminalOutcome ?? output.state?.outcome ?? 'INCOMPLETE';
  if (outcome === 'COMPLETED' || outcome === 'needs-info' || outcome === 'pending-approval') return {};
  // A recognized coder refusal labels only the observed category; the confidence never claims a root cause.
  const refusal = coderRefusal(output.finalReport?.failureReasons ?? output.reasons ?? []);
  return {
    diagnostic: createEvaluationDiagnostic({
      stage: stageForNode(output.state?.node),
      component: refusal?.component ?? 'workflow',
      attribution: refusal?.attribution ?? 'unknown',
      attributionConfidence: refusal ? 'observed' : 'unknown',
      reasonCode: refusal?.reasonCode ?? 'route-incomplete',
      evidenceRefs: output.state?.evidenceRefs ?? [],
      milestones: (output.milestones ?? []).map(milestone => milestone.kind),
      limitations: [
        refusal
          ? 'Category observed from a bounded coder refusal code; the root cause is not established'
          : 'Route reported a non-complete outcome; the failing component was not observed at the result boundary',
      ],
    }),
  };
}
