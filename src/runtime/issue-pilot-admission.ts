/** Bind the immutable report to a full UC-01 assessment, separate from intent. */
import { fixtureLimits, validateIntake, sha256Text, validateOutcome, type Evidence, type Invocation, type TrustedContext, type Outcome } from '../uc01/contracts.ts';
import type { ImportedIssue } from './issue-pilot.ts';
import { permitted } from './studio-extraction.ts';
export type Assess = (invocation: Invocation, context: TrustedContext, signal: AbortSignal, onCitations?: (entries: readonly Evidence[]) => void) => Promise<Outcome>;
export function repairInput(report: ImportedIssue, taskId: string, provenance: 'real' | 'mock'): { invocation: Invocation; context: TrustedContext } {
  const originalReport = JSON.stringify({ body: report.body, comments: report.comments });
  const reportDigest = sha256Text(originalReport),
    common = { taskId, runId: taskId, repositoryId: report.repositoryId };
  const checked = validateIntake(
    { ...common, schemaVersion: 'uc01-draft-v1', invocationId: taskId, issue: { id: report.issueId, title: report.title, originalReport, reportDigest }, suppliedEvidence: [], answers: [] },
    {
      ...common,
      workspaceId: report.commit,
      repositorySnapshotDigest: report.revision,
      configId: 'store',
      configVersion: '1',
      policyId: 'issue',
      policyVersion: '1',
      accountingRef: taskId,
      limits:
        provenance === 'real'
          ? {
              ...fixtureLimits,
              wallTimeMs: 90000,
              perCallTimeoutMs: 25000,
              inputBytes: 262144,
              outputBytes: 131072,
              inputTokens: 131072,
              outputTokens: 16384,
              totalTokens: 147456,
              costUnits: 147456,
            }
          : fixtureLimits,
      catalog: {
        id: 'pilot',
        version: '1',
        classifications: [{ id: 'defect', definition: 'Existing behavior contradicts requirements', impairmentAssessment: true }],
        destinations: [{ id: 'repair', responsibility: 'Fix a confirmed defect', acceptsClassificationIds: ['defect'] }],
      },
      evidenceRegistry: [{ id: 'report', kind: 'reporter', sourceRef: report.issueId, contentDigest: reportDigest, safeExcerptRef: 'original', provenance }],
    },
  );
  if (!checked.ok) throw Error('Invalid repair intake');
  return checked.value;
}
/** Inspect original fields for sensitive content. Escaping the payload changes its byte count only. */
export function mayDisclose(report: ImportedIssue, invocation: Invocation, context: TrustedContext): boolean {
  return [report.title, report.body, ...report.comments].every(permitted) && Buffer.byteLength(JSON.stringify(invocation)) <= context.limits.inputBytes;
}
export async function assessed(assess: Assess, report: ImportedIssue, taskId: string, provenance: 'real' | 'mock', signal: AbortSignal): Promise<boolean> {
  const { invocation, context } = repairInput(report, taskId, provenance);
  if (!mayDisclose(report, invocation, context)) return false;
  // Accept citations only through the trusted assessor callback, never from a proposal.
  let citations: readonly Evidence[] = [];
  const outcome = await assess(
    structuredClone(invocation),
    structuredClone(context),
    signal,
    provenance === 'real'
      ? entries => {
          citations = structuredClone(entries.filter(entry => entry.kind === 'repository' && entry.provenance === 'real'));
        }
      : undefined,
  );
  const checked = validateOutcome(outcome, invocation, { ...context, evidenceRegistry: [...context.evidenceRegistry, ...citations] });
  if (!checked.ok || checked.value.status !== 'assessed') return false;
  const a = checked.value.assessment;
  return (
    a.provenance === provenance &&
    a.classification.value === 'defect' &&
    a.destination.value === 'repair' &&
    [a.destination, a.classification].every(d => d.assertionIds.some(id => a.assertions.some(x => x.id === id && x.evidenceIds.includes('report'))))
  );
}
