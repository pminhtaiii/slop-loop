import { computeCanonicalSha256, type SourceEvidence, type BugTask } from '../contracts/foundation/uc03.ts';
import { sanitizeDiagnostic } from '../foundation/telemetry.ts';
import { retainReviewFindings } from '../foundation/review-findings.ts';
import type { UC03GraphState } from './graph-state.ts';

/** Forward failure metadata, never raw command streams or protected test bodies. */
export function repairFailureEvidence(task: BugTask, failures: UC03GraphState['failureEvidence'], revisionDigest: string): readonly SourceEvidence[] {
  if (!failures.length) return [];
  const records = failures.slice(0, 32).map(failure =>
    'evidenceId' in failure
      ? {
          evidenceId: failure.evidenceId,
          actionId: failure.actionId,
          repoDigest: failure.repoDigest,
          diffDigest: failure.diffDigest,
          phase: failure.phase,
          commandIdentity: failure.commandIdentity,
          outcome: failure.outcome,
          testedIds: failure.testedIds,
          diagnosticRefs: failure.diagnosticRefs,
        }
      : retainReviewFindings(failure),
  );
  const diagnostic = sanitizeDiagnostic(JSON.stringify(records), { maxBytes: Math.min(task.limits.maxOutputBytes, 65_536) });
  return [
    {
      path: `_observations/repair-failure-${computeCanonicalSha256(diagnostic.sanitizedContent).slice(7)}.json`,
      revisionDigest,
      boundedExcerpt: diagnostic.sanitizedContent,
      resultCount: records.length,
      truncated: diagnostic.truncated || failures.length > records.length,
    },
  ];
}
