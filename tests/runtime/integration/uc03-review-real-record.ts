import { judgeRuntimeReview } from './uc03-review-real-loop.ts';
/** Three independently judged payloads; C16 is rebuilt from C14's exact serialized bytes. */
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import type { FinalReport } from '../../../src/uc03/report.ts';
import { judgeC16Report } from './uc03-success-real-c16.ts';
import { artifactName, digestOf, CASE_EVIDENCE_SCHEMA, SAFE_ID, type CaseArtifactBody } from './uc03-success-real-record.ts';
import { judgeReview, type ReviewSequence } from './uc03-review-real-cases.ts';
import { judgeReviewerBudgets, type ReviewerBudgetFact } from './uc03-review-real-c10.ts';

export type ReviewArtifact = CaseArtifactBody & {
  readonly usage: { readonly tokensConsumed: number; readonly costUsd: number };
  readonly review: ReviewSequence | readonly ReviewerBudgetFact[] | { readonly sourceArtifact: string; readonly sourceDigest: string; readonly report: FinalReport };
};
export const REVIEW_CASES = ['C14', 'C16', 'C10'] as const;
export function judgeSequence(sequence: ReviewSequence): boolean {
  const expected = ['good', 'logic', 'security', 'missing-test', 'repaired'];
  if (sequence.observations.length !== expected.length || !sequence.observations.every((row, i) => row.candidate === expected[i] && judgeReview(row) === 'pass')) return false;
  const a = sequence.observations[1],
    b = sequence.observations[4],
    r = sequence.reverification,
    s = sequence.invalidation;
  return (
    judgeRuntimeReview(sequence.runtime) &&
    !!a?.result &&
    !!b?.result &&
    !!r &&
    !!s &&
    r.priorDigest === a.diffDigest &&
    r.repairedDigest === b.diffDigest &&
    r.priorDigest !== r.repairedDigest &&
    r.priorRevision === a.repoDigest &&
    r.repairedRevision === b.repoDigest &&
    r.priorRevision !== r.repairedRevision &&
    r.priorReviewId === a.result.reviewId &&
    r.repairedReviewId === b.result.reviewId &&
    r.priorReviewId !== r.repairedReviewId &&
    s.priorDigest === a.diffDigest &&
    s.changedDigest === b.diffDigest &&
    s.refused &&
    s.reason === 'reviewResult.diffDigest:DIGEST_MISMATCH'
  );
}
export function deriveReviewReport(sourceBytes: string): ReviewArtifact {
  const source = JSON.parse(sourceBytes) as ReviewArtifact,
    sequence = source.review as ReviewSequence;
  const last = sequence.observations.at(-1),
    sourceDigest = digestOf(sourceBytes);
  const report: FinalReport = {
    taskId: source.identity.taskId,
    runId: source.identity.runId,
    repositoryId: 'supplied-review',
    outcome: 'IMPLEMENTED_UNVERIFIED',
    isComplete: false,
    diff: { diffDigest: last?.diffDigest ?? computeCanonicalSha256('unobserved'), changedFiles: ['counter.py', 'test_counter.py'] },
    evidence: { verificationRefs: [], evidenceRefs: [sourceDigest, ...sequence.observations.flatMap(o => (o.result ? [o.result.reviewId] : []))] },
    limitations: ['Supplied-diff reviewer evaluation; no repair delivery or full-suite acceptance'],
    failureReasons: judgeSequence(sequence) ? [] : ['Review evidence did not pass'],
    safeNextAction: 'Inspect retained reviewer evidence',
    usage: { ...source.usage, replanCount: 0, perLedger: [] },
    milestones: [],
    generatedAt: new Date(0).toISOString(),
  };
  return { ...source, caseId: 'C16', review: { sourceArtifact: artifactName('C14', 1, 'evidence'), sourceDigest, report } };
}
export function judgeReviewArtifact(artifact: ReviewArtifact, sourceBytes?: string): boolean {
  const { usage, accounting, identity } = artifact;
  if (
    artifact.schema !== CASE_EVIDENCE_SCHEMA ||
    !usage ||
    !Number.isSafeInteger(usage.tokensConsumed) ||
    usage.tokensConsumed <= 0 ||
    !Number.isFinite(usage.costUsd) ||
    usage.costUsd < 0 ||
    !identity ||
    ![identity.taskId, identity.runId, identity.workspaceId].every(v => typeof v === 'string' && SAFE_ID.test(v)) ||
    !accounting ||
    ![accounting.claims, accounting.attempts, accounting.outcomes].every(v => Number.isSafeInteger(v) && v >= 0)
  )
    return false;
  if (artifact.caseId === 'C14')
    return (
      Number.isSafeInteger(artifact.usage.tokensConsumed) &&
      artifact.usage.tokensConsumed > 0 &&
      Number.isFinite(artifact.usage.costUsd) &&
      artifact.usage.costUsd >= 0 &&
      judgeSequence(artifact.review as ReviewSequence)
    );
  if (artifact.caseId === 'C10') {
    const { usage, accounting, identity } = artifact;
    const facts = artifact.review as readonly ReviewerBudgetFact[];
    if (!judgeReviewerBudgets(facts)) return false;
    const allowed = facts.find(f => f.kind === 'allowed');
    return (
      !!allowed &&
      computeCanonicalSha256(identity) === computeCanonicalSha256(allowed.identity) &&
      accounting.claims === allowed.claims &&
      accounting.attempts === allowed.attempts &&
      accounting.outcomes === allowed.settlements.length &&
      usage.tokensConsumed === allowed.usage?.billableTokens &&
      usage.costUsd === allowed.usage.costUsd
    );
  }
  if (artifact.caseId !== 'C16' || sourceBytes === undefined) return false;
  const expected = deriveReviewReport(sourceBytes),
    value = artifact.review as { report: FinalReport };
  return computeCanonicalSha256(artifact) === computeCanonicalSha256(expected) && judgeC16Report(value.report).ok;
}
