/**
 * Shared real-owner UC-06 bound-review wiring for T011 real-integration and T013 restart suites.
 * Binds `prepareReviewContext`, `DurableReviewEvidenceStore`, and `DEEPSEEK_REVIEW_PROMPT` onto an
 * already-bound real-tier UC-03 task (`DurableStatePortV02`, `DurableApprovalStore`, `BaselineEvidenceStore`).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { computeCanonicalSha256 as hash, type BugTask, type TaskState, type VerificationResult } from '../../../../src/contracts/foundation/uc03.ts';
import type { ReviewEvidencePortV1, ReviewProfileV1 } from '../../../../src/contracts/review.ts';
import { DEEPSEEK_REVIEW_PROMPT } from '../../../../src/foundation/deepseek-review-profile.ts';
import type { ConsoleApprovalPort } from '../../../../src/runtime/console-server.ts';
import { loadVerifiedPatchAncestry } from '../../../../src/uc03/graph-patch-ancestry.ts';
import { createVerificationApprovalContext } from '../../../../src/uc03/post-patch-verification-authority.ts';
import type { UC03GraphConfigV02 } from '../../../../src/uc03/graph-types-v02.ts';
import { prepareReviewContext } from '../../../../src/uc06/context.ts';
import type { RealTierAssembly } from '../../../../src/runtime/real-tier-assembly.ts';
import type { RealTierBoundOwners } from '../../../../src/runtime/real-tier-owners.ts';
import type { RealTierBoundTask } from '../../../../src/runtime/real-tier-task-binding.ts';

export const BOUND_REVIEW_PROMPT = Object.freeze({ ...DEEPSEEK_REVIEW_PROMPT, maxOutputBytes: 16_384, maxResponseBytes: 131_072 });

export function createBoundReviewProfile(requiredConventionPaths: readonly string[] = ['CONVENTIONS.md'], profileId = 'uc06-real-tier-review-profile'): ReviewProfileV1 {
  return Object.freeze({
    profileId,
    profileVersion: '1',
    promptVersion: BOUND_REVIEW_PROMPT.version,
    promptDigest: BOUND_REVIEW_PROMPT.digest,
    requiredConventionPaths: [...requiredConventionPaths],
    optionalEvidenceRefs: [],
    maxDiffBytes: 49_152,
    maxContextBytes: 65_536,
    maxEvidenceItems: 32,
    maxEvidenceBytes: 32_768,
    maxFindings: 16,
    maxMessageBytes: 2048,
    maxOutputBytes: BOUND_REVIEW_PROMPT.maxOutputBytes,
    maxResponseBytes: BOUND_REVIEW_PROMPT.maxResponseBytes,
  });
}

export async function approveConsole(consolePort: ConsoleApprovalPort, experimentId: string): Promise<string> {
  const shown = await consolePort.presentation(experimentId);
  assert.equal(shown.ok, true, JSON.stringify(shown));
  if (!shown.ok) throw new Error('presentation failed');
  const view = shown.value as { readonly presentation: { readonly presentationDigest: string; readonly requestVersion: number; readonly decisionId: string } };
  const decided = await consolePort.decide({
    experimentId,
    presentationDigest: view.presentation.presentationDigest,
    expectedVersion: view.presentation.requestVersion,
    decision: 'approve',
    idempotencyKey: `key-${view.presentation.decisionId}`,
  });
  assert.equal(decided.ok, true, JSON.stringify(decided));
  return view.presentation.decisionId;
}

/**
 * Reconstructs the deterministic passing `VerificationResult[]` recorded by `executeVerificationChecks`
 * using ONLY durable `TaskState` (`evidenceRefs`, `repositoryRevisionDigest`) and the owner journal.
 */
export function reconstructVerificationResults(task: BugTask, state: TaskState, diffDigest: string, owners: RealTierBoundOwners): readonly VerificationResult[] {
  const rawJournal = owners.statePort.getJournalSnapshot(task.taskId) as {
    readonly claims?: readonly {
      readonly status?: string;
      readonly context?: {
        readonly subjectKind?: string;
        readonly runnableNode?: string;
        readonly canonicalRevision?: string;
        readonly action?: { readonly kind?: string; readonly actionId?: string };
      };
    }[];
  } | null;
  const settledVerifyActionIds = (rawJournal?.claims ?? [])
    .filter(
      c =>
        c.status === 'settled' &&
        c.context?.subjectKind === 'repository-action' &&
        c.context?.runnableNode === 'Verify' &&
        c.context?.action?.kind === 'run_command' &&
        typeof c.context.action.actionId === 'string' &&
        (!c.context.canonicalRevision || c.context.canonicalRevision === state.repositoryRevisionDigest),
    )
    .flatMap(c => (typeof c.context?.action?.actionId === 'string' ? [c.context.action.actionId] : []));

  return task.requiredChecks.map(check => {
    const phase = check.purpose === 'reproduction' ? 'focused' : check.purpose;
    const matchedActionId =
      settledVerifyActionIds.filter(id => id.endsWith(`-${check.checkId}`)).at(-1) ??
      state.evidenceRefs.filter(ref => ref.startsWith('action-verify-') && ref.endsWith(`-${check.checkId}`)).at(-1) ??
      `action-verify-${check.checkId}`;
    const evidenceId = `evidence-verif-${check.checkId}-${hash([state.runId, check.checkId, state.repositoryRevisionDigest, diffDigest])}`;
    return {
      evidenceId,
      taskId: task.taskId,
      runId: state.runId,
      actionId: matchedActionId,
      phase,
      repoDigest: state.repositoryRevisionDigest,
      diffDigest,
      commandIdentity: `${check.executable} ${check.argv.join(' ')}`,
      outcome: 'pass',
      testedIds: [check.checkId],
      diagnosticRefs: ['execution-guard:success'],
    };
  });
}

export interface BoundReviewConfigOptions {
  readonly assembly: RealTierAssembly;
  readonly bound: RealTierBoundTask;
  readonly owners: RealTierBoundOwners;
  readonly reviewEvidence: ReviewEvidencePortV1;
  readonly conventionsPath?: string | undefined;
  readonly sourcePaths: readonly string[];
  readonly profile?: ReviewProfileV1 | undefined;
  readonly baseConfig?: Partial<UC03GraphConfigV02> | undefined;
  readonly numberSourceLines?: boolean | undefined;
}

function formatSourceExcerpt(content: string, numberLines: boolean): string {
  if (!numberLines) return content;
  return content
    .replaceAll('\r\n', '\n')
    .split('\n')
    .map((line, index) => `${index + 1}: ${line}`)
    .join('\n');
}

export function attachRealBoundReviewConfig(options: BoundReviewConfigOptions): UC03GraphConfigV02 {
  const { assembly, bound, owners, reviewEvidence, sourcePaths } = options;
  const conventionsRelPath = options.conventionsPath ?? 'CONVENTIONS.md';
  const profile = options.profile ?? createBoundReviewProfile([conventionsRelPath]);
  const baseConfig = options.baseConfig ?? bound.config;

  return {
    ...baseConfig,
    trustedExpectedContext: baseConfig.trustedExpectedContext ?? bound.config.trustedExpectedContext,
    reviewEvidence,
    reviewPrompt: BOUND_REVIEW_PROMPT,
    reviewContext: async ({ task, diff, phase }) => {
      const current = await owners.statePort.loadTask(task.taskId);
      const snapshot = await owners.statePort.readVerificationAuthoritySnapshot(task.taskId);
      const ancestry = current ? await loadVerifiedPatchAncestry(task, current, owners.statePort) : undefined;
      if (!current || !snapshot || !ancestry || !current.plan?.decisionRef || !current.plan.baselineRef) return undefined;

      const currentDecision = current.plan.decisionRef;
      const originalState = ancestry.originalTaskState;
      const originalDecision = ancestry.originalDecisionId;
      if (!originalDecision) return undefined;

      const originalAuth = ancestry.admission.context.policyAuthorityRef;
      const { outcome: _omitted, ...withoutOutcome } = current;
      void _omitted;
      const reviewState: TaskState = phase === 'completion' && current.node === 'Deliver' ? { ...withoutOutcome, node: 'Review', activeDecisionId: current.plan.decisionRef } : current;
      const cc = createVerificationApprovalContext(task, reviewState, snapshot.policyIdentity, snapshot.decisionAuthorityGeneration, currentDecision);
      const hc = createVerificationApprovalContext(task, originalState, originalAuth, originalAuth.decisionAuthorityGeneration, originalDecision, 'historical-patch');
      if (!cc || !hc) return undefined;

      const [currentApproval, historicalApproval, baseline] = await Promise.all([
        owners.statePort.resolvePlanDecisionInContext(currentDecision, cc),
        owners.statePort.resolvePlanDecisionInContext(originalDecision, hc),
        assembly.components.baselineEvidence.loadBaselineEvidence(task.taskId, current.workspaceId, task.repositoryId, current.plan.baselineRef),
      ]);
      if (!baseline) return undefined;

      const checks = reconstructVerificationResults(task, reviewState, diff.diffDigest, owners);
      const conventionsContent = readFileSync(join(bound.repositoryRoot, conventionsRelPath), 'utf8');
      const evidence = [
        {
          evidenceRef: 'convention-current',
          kind: 'convention' as const,
          source: { path: conventionsRelPath, revisionDigest: current.repositoryRevisionDigest, boundedExcerpt: conventionsContent, resultCount: 1, truncated: false },
        },
        ...sourcePaths.map((relPath, idx) => ({
          evidenceRef: idx === 0 ? 'source-current' : `source-current-${idx + 1}`,
          kind: 'source' as const,
          source: {
            path: relPath,
            revisionDigest: current.repositoryRevisionDigest,
            boundedExcerpt: formatSourceExcerpt(readFileSync(join(bound.repositoryRoot, relPath), 'utf8'), options.numberSourceLines === true),
            resultCount: 1,
            truncated: false,
          },
        })),
      ];

      const prepared = prepareReviewContext({
        task,
        state: reviewState,
        repository: { baseRevisionDigest: task.initialRevisionDigest, headRevisionDigest: current.repositoryRevisionDigest, diff: diff.diff, diffDigest: diff.diffDigest },
        authoritySnapshot: snapshot,
        currentApproval,
        historicalApproval,
        ancestry: {
          admissionContext: ancestry.admission.context,
          trustedAdmissionContext: ancestry.admission.trustedContext,
          claim: ancestry.receipt.claim,
          attempt: ancestry.receipt.attempt,
          outcome: ancestry.receipt.outcome,
          settlement: ancestry.receipt.settlement,
          originalTaskState: ancestry.originalTaskState,
          originalAuthorityRef: originalAuth,
        },
        baseline: { content: baseline.content, acknowledgement: baseline.acknowledgement },
        verificationResults: checks,
        acknowledgedChecks: checks,
        profile,
        requiredSourcePaths: [],
        evidence,
      });
      return prepared.status === 'ready' ? prepared : undefined;
    },
  };
}
