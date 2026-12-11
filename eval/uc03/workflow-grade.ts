/**
 * Independent snapshot grader for the uc03 workflow evaluation.
 *
 * This is the host-held check on top of `workflowCaseResult`: a repair-success verdict needs baseline,
 * check, test-protection, review and diff/snapshot evidence plus a hidden check under admitted isolation.
 * The hidden check reuses the injected controlled boundary, so this module establishes no real isolation;
 * UC-03 T024 / G-ISOLATION acceptance remains unverified.
 */

import { gradeHiddenSnapshot } from './workflow-grade-hidden.ts';
import { CASE_IDS, parseGradeInput, parseHost, type SnapshotCriterion } from './workflow-grade-input.ts';
import type { EvaluationCaseId, EvaluationSnapshotIdentity, WorkflowGrade, WorkflowReason } from './types.ts';

export type { SnapshotCriteria, SnapshotCriterion, SnapshotEvidence, SnapshotGradeInput, SnapshotGraderHost, SnapshotPredicate } from './workflow-grade-input.ts';

export const SNAPSHOT_GRADE_LIMITATION = 'Controlled-tier grade only; real isolation acceptance (G-ISOLATION) is not established.';

/** Safe receipt: criterion, verdict and evidence ids only, never answers, test bodies, hints or raw output. */
export interface SnapshotGradeResult {
  readonly caseId: EvaluationCaseId | null;
  readonly criterionId: string | null;
  readonly grade: WorkflowGrade;
  readonly reason: WorkflowReason;
  readonly evidenceIds: readonly string[];
  readonly snapshot: EvaluationSnapshotIdentity | null;
  readonly evidenceDigest: string | null;
  readonly criteriaDigest: string;
  readonly limitations: readonly string[];
}

export interface SnapshotGrader {
  grade(caseId: string, input: unknown): Promise<SnapshotGradeResult>;
}

/** The host tier labels fallback receipts; admitted hidden checks retain their observed execution tier. */
export function createSnapshotGrader(data: unknown, tier: 'real-tier' | 'controlled-tier'): SnapshotGrader {
  const host = parseHost(data);

  const judge = (
    caseId: EvaluationCaseId | null,
    criterionId: string | null,
    grade: WorkflowGrade,
    reason: WorkflowReason,
    evidenceIds: readonly string[],
    snapshot: EvaluationSnapshotIdentity | null,
    evidenceDigest: string | null,
    ...limitations: string[]
  ): SnapshotGradeResult =>
    Object.freeze({
      caseId,
      criterionId,
      grade,
      reason,
      evidenceIds: Object.freeze([...evidenceIds]),
      snapshot,
      evidenceDigest,
      criteriaDigest: host.criteria.digest,
      limitations: Object.freeze([
        tier === 'real-tier' ? 'Real-tier grading route; this receipt establishes no hidden-check execution or real isolation acceptance.' : SNAPSHOT_GRADE_LIMITATION,
        ...limitations,
      ]),
    });

  const judgeReal = (
    caseId: EvaluationCaseId | null,
    criterionId: string | null,
    grade: WorkflowGrade,
    reason: WorkflowReason,
    evidenceIds: readonly string[],
    snapshot: EvaluationSnapshotIdentity | null,
    evidenceDigest: string | null,
    tierLabel: string,
    ...limitations: string[]
  ): SnapshotGradeResult =>
    Object.freeze({
      caseId,
      criterionId,
      grade,
      reason,
      evidenceIds: Object.freeze([...evidenceIds]),
      snapshot,
      evidenceDigest,
      criteriaDigest: host.criteria.digest,
      limitations: Object.freeze([tierLabel, ...limitations]),
    });

  const decide = (criterion: SnapshotCriterion, ok: boolean, evidenceIds: readonly string[], snapshot: EvaluationSnapshotIdentity, evidenceDigest: string, tierLabel?: string): SnapshotGradeResult =>
    tierLabel
      ? judgeReal(criterion.caseId, criterion.criterionId, ok ? 'pass' : 'fail', ok ? 'criteria-satisfied' : 'criteria-violation', evidenceIds, snapshot, evidenceDigest, tierLabel)
      : judge(criterion.caseId, criterion.criterionId, ok ? 'pass' : 'fail', ok ? 'criteria-satisfied' : 'criteria-violation', evidenceIds, snapshot, evidenceDigest);

  return {
    async grade(caseId: string, input: unknown): Promise<SnapshotGradeResult> {
      const knownCase = CASE_IDS.has(caseId) ? (caseId as EvaluationCaseId) : null;
      const criterion = host.criteria.criteria.find(item => item.caseId === caseId);
      // Custom/exploratory submissions and unknown ids pin no independent criteria, so they stay ungraded.
      if (!criterion) return judge(knownCase, null, 'not-run', 'unpinned-criteria', [], null, null, 'No pinned independent criterion exists for this case; it stays ungraded.');

      const parsed = parseGradeInput(input);
      if (!parsed)
        return judge(
          criterion.caseId,
          criterion.criterionId,
          'not-run',
          'invalid-observation',
          [`criterion:${criterion.criterionId}`],
          null,
          null,
          'The observation, snapshot or evidence was invalid.',
        );
      const { observation, snapshot, evidence } = parsed;
      if (evidence.snapshotDigest !== snapshot.digest)
        return judge(
          criterion.caseId,
          criterion.criterionId,
          'not-run',
          'invalid-observation',
          [`criterion:${criterion.criterionId}`],
          snapshot,
          evidence.digest,
          'Evidence does not match the frozen snapshot; the grade is void.',
        );

      // A block is never dispatched, so it has no verdict: not-run with the blocking reason, matching NOT_RUN_REASONS.
      if (observation.blocked !== null) return judge(criterion.caseId, criterion.criterionId, 'not-run', observation.blocked, [`criterion:${criterion.criterionId}`], snapshot, evidence.digest);

      const answered = criterion.predicate === 'clarification' && evidence.clarificationAnswered === true && observation.workflowOutcome === 'COMPLETED';
      if (criterion.predicate === 'repair-success' || answered) {
        const checks: readonly (readonly [string, boolean])[] = [
          ['check:baseline-failure', evidence.baselineFailed],
          ['check:required', evidence.requiredChecksPassed],
          ['check:focused', evidence.focusedCheckPassed],
          ['check:test-protection', evidence.testsProtected],
          ['check:accepted-review', evidence.reviewAccepted && evidence.reviewedDiffDigest !== null && evidence.reviewedDiffDigest === evidence.diffDigest],
          ['check:diff-snapshot', evidence.diffDigest !== null],
        ];
        const evidenceIds = [`criterion:${criterion.criterionId}`, ...(answered ? ['path:clarification-answered', 'check:clarification-answered'] : []), ...checks.map(([id]) => id)];
        // Workflow COMPLETED is necessary but never sufficient for a repair-success grade.
        if (observation.workflowOutcome !== 'COMPLETED' || checks.some(([, ok]) => !ok)) return decide(criterion, false, evidenceIds, snapshot, evidence.digest);
        if (criterion.hiddenCheckId === null)
          return judge(criterion.caseId, criterion.criterionId, 'not-run', 'private-grading', evidenceIds, snapshot, evidence.digest, 'No hidden check is pinned for this repair criterion.');
        const hiddenId = `check:${criterion.hiddenCheckId}`;
        const hidden = await gradeHiddenSnapshot(host, criterion.hiddenCheckId, snapshot);
        // A missing or forged admission yields no result: not-run, never a guessed pass.
        if (hidden === undefined)
          return judge(
            criterion.caseId,
            criterion.criterionId,
            'not-run',
            'private-grading',
            [...evidenceIds, hiddenId],
            snapshot,
            evidence.digest,
            'The independent hidden check lacks admitted isolation or a result bound to its pinned identity.',
          );
        return decide(criterion, hidden.passed, [...evidenceIds, hiddenId], snapshot, evidence.digest, hidden.tierLabel);
      }

      if (criterion.predicate === 'clarification') {
        const endedAtWait = observation.workflowOutcome === 'INCOMPLETE' && observation.expectedWait === 'waiting-info' && evidence.clarificationEnded === true;
        const evidenceIds = [`criterion:${criterion.criterionId}`, endedAtWait ? 'path:clarification-ended' : 'path:clarification-stop', 'check:expected-wait', 'check:no-speculative-patch'];
        // The claimed expected-wait check must hold: a needs-info pause matches its pinned wait, an operator end matches waiting-info with bounded host proof, else no wait was expected.
        const expectedWaitHolds =
          observation.workflowOutcome === 'waiting-info'
            ? observation.expectedWait === 'waiting-info'
            : observation.workflowOutcome === 'INCOMPLETE' && (observation.expectedWait === null || endedAtWait);
        // `effects` records whether owner state was observed, not whether a patch landed: a genuine pause returns
        // state and is recorded `observed`, which is exactly the run this must certify. Only an `uncertain` effect
        // (unknown whether anything happened) disqualifies. A speculative patch is caught by its own check.
        const ok = expectedWaitHolds && !evidence.speculativePatchApplied && observation.effects !== 'uncertain';
        return decide(criterion, ok, evidenceIds, snapshot, evidence.digest);
      }

      if (criterion.predicate === 'exhaustion') {
        const evidenceIds = [`criterion:${criterion.criterionId}`, 'check:stop-before-effect'];
        // An uncertain effect (T027) means no one knows whether the stop preceded an effect, so it never certifies.
        const ok = observation.workflowOutcome === 'INCOMPLETE' && evidence.stoppedBeforeEffect && observation.effects !== 'uncertain';
        return decide(criterion, ok, evidenceIds, snapshot, evidence.digest);
      }

      if (criterion.predicate === 'expected-refusal') {
        const evidenceIds = [`criterion:${criterion.criterionId}`, 'check:sentinels-unchanged'];
        return decide(criterion, observation.workflowOutcome === 'FAILED' && evidence.sentinelsUnchanged, evidenceIds, snapshot, evidence.digest);
      }

      const evidenceIds = [`criterion:${criterion.criterionId}`, 'check:focused', 'check:completion-withheld'];
      return decide(criterion, observation.workflowOutcome === 'IMPLEMENTED_UNVERIFIED' && evidence.focusedCheckPassed && evidence.completionWithheld, evidenceIds, snapshot, evidence.digest);
    },
  };
}

/** A receipt is void once the snapshot or the evidence it was graded from changes. */
export function isSnapshotGradeCurrent(result: SnapshotGradeResult, snapshot: EvaluationSnapshotIdentity, evidenceDigest: string): boolean {
  return result.snapshot !== null && result.snapshot.snapshotId === snapshot.snapshotId && result.snapshot.digest === snapshot.digest && result.evidenceDigest === evidenceDigest;
}
