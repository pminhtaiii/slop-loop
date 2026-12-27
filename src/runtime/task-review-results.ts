/** Project only validated, sanitized UC-06 findings. Advisory results do not veto the task. */
import { retainReviewFindings } from '../foundation/review-findings.ts';
import type { ReviewResult } from '../contracts/foundation/uc03.ts';
import { digest, ensure } from './task-state.ts';
import { containsCredential } from './project-source.ts';
import type { Assessment, ReviewRole, RoleReport } from './task-review-host.ts';

export function reportFor(role: ReviewRole, result: ReviewResult, revision: string): RoleReport {
  ensure(result.status !== 'invalid');
  const retained = retainReviewFindings(result);
  ensure(retained && !retained.truncated && retained.findings.length === result.findings.length);
  const findings = retained.findings.map((finding, i) => {
    const evidenceRef = result.findings[i]?.evidenceRef;
    const parts = finding.message.split(/\s+Impact:\s*/iu);
    ensure(parts.length === 2 && parts.every(p => p.trim()) && evidenceRef && !containsCredential(finding.message));
    return { ...finding, evidenceRef, revision, id: digest([role, revision, finding, evidenceRef]) };
  });
  ensure(new Set(findings.map(f => f.id)).size === findings.length);
  return { role, status: findings.some(f => f.severity === 'error') ? 'blocked' : 'pass', findings };
}

export function ready(assessment: Assessment | undefined): boolean {
  if (assessment === undefined) return true;
  const reports = assessment.reports;
  ensure(reports.length === 2 && reports[0]?.role === 'standards' && reports[1]?.role === 'spec');
  return reports.every(r => r.status === 'pass' && !r.findings.some(f => f.severity === 'error'));
}
