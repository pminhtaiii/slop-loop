/** Keep the existing UC-01 assessor responsible for admission, accounting and evidence validation. */
import { IssueAssessor, type AssessmentDependencies } from '../uc01/assess.ts';
import { stop } from '../uc01/assessment-protocol.ts';
import { isObj } from './workspace-ui-repair-request.ts';
import { randomUUID } from 'node:crypto';
import { sha256Text, type Evidence, type Intake, type Assessment } from '../uc01/contracts.ts';
import { repairInput, mayDisclose } from './issue-pilot-admission.ts';
import type { ImportedIssue } from './issue-pilot.ts';
import type { createQuestions } from './issue-pilot-answer.ts';

export interface Investigation {
  readonly provenance: 'mock' | 'real';
  open(input: Intake, signal: AbortSignal): AssessmentDependencies;
}
function bounded(deps: AssessmentDependencies, signal: AbortSignal, seen: Set<string>, locations: Set<string>) {
  const p = deps.ports;
  function check(key: string) {
    signal.throwIfAborted();
    if (seen.has(key)) stop('exhausted', 'no-new-evidence');
    seen.add(key);
  }
  function observe(items: unknown[]) {
    let added = false;
    for (const item of items) {
      if (!isObj(item) || !isObj(item['location'])) continue;
      const l = item['location'];
      const key = JSON.stringify([l['path'], l['fileDigest'], l['startLine'], l['endLine']]);
      if (!seen.has(key)) {
        seen.add(key);
        added = true;
      }
    }
    if (!added) stop('exhausted', 'no-new-evidence');
  }
  return new IssueAssessor({
    ...deps,
    ports: {
      provenance: p.provenance,
      guard(...args) {
        signal.throwIfAborted();
        return p.guard(...args);
      },
      reserve: (...a) => p.reserve(...a),
      settle: (...a) => p.settle(...a),
      proposeAssessment(...a) {
        signal.throwIfAborted();
        for (const { evidence } of a[2].evidence) {
          const l = evidence.repository;
          if (l) locations.add(l.path + ':' + l.startLine + '–' + l.endLine);
        }
        return p.proposeAssessment(...a);
      },
      bindContinuation: (...a) => p.bindContinuation(...a),
      resolveContinuation: (...a) => p.resolveContinuation(...a),
      emitSafeEvent: (...a) => p.emitSafeEvent(...a),
      async searchEvidence(c, a, q) {
        check('search ' + q.trim().toLowerCase());
        const reply = await p.searchEvidence(c, a, q);
        if (isObj(reply) && Array.isArray(reply['findings'])) observe(reply['findings']);
        return reply;
      },
      async readEvidence(c, a, path) {
        check('read ' + path);
        const reply = await p.readEvidence(c, a, path);
        if (isObj(reply) && reply['finding']) observe([reply['finding']]);
        return reply;
      },
    },
  });
}
export interface Pending {
  resume?: (text: string, signal: AbortSignal) => Promise<unknown>;
}
function findings(a: Assessment): string[] {
  return [
    ...new Set([...a.assertions.map(x => ({ unknown: 'Unknown', fact: 'Reported observation', inference: 'Inference' })[x.basis] + ': ' + x.text), ...a.uncertainties.map(u => 'Unknown: ' + u)]),
  ];
}
export async function investigate(
  host: Investigation,
  report: ImportedIssue,
  id: string,
  signal: AbortSignal,
  answer: ReturnType<typeof createQuestions>,
  allow: (text: string) => boolean,
  pending: Pending,
  triageOnly = false,
): Promise<unknown> {
  const input = repairInput(report, id, host.provenance);
  const seen = new Set<string>(),
    locations = new Set<string>();
  const blocked = (reason: string) => ({
    message: 'Assessment stopped',
    details: (locations.size ? 'Admitted locations: ' + [...locations].join(', ') + '. ' : '') + reason + ' · Unknown: actual behavior. Use manual intake with reproduction details.',
  });
  if (!mayDisclose(report, input.invocation, input.context) || !allow(input.invocation.issue.originalReport)) return blocked('Disclosure denied');

  let cited: readonly Evidence[] = [];
  const result = await bounded(host.open(structuredClone(input), signal), signal, seen, locations).assessIssue(input.invocation, input.context, entries => {
    cited = entries;
  });
  if (result.status !== 'needs-info' && result.status !== 'assessed')
    return blocked(result.reasonCode === 'no-new-evidence' ? 'No new evidence. Empty results cannot establish absence.' : result.status + ' during investigation: ' + result.reasonCode);
  const facts = findings(result.assessment);
  const subquestion = 'How is the checkout total calculated in this store?';
  const partial =
    !triageOnly && /\bcheckout\b/iu.test(report.body) && allow(subquestion)
      ? await answer(report, subquestion, id, signal).catch((): Awaited<ReturnType<typeof answer>> => ({
          message: 'Partial answer interrupted. Inspect owner state before retrying.',
          uncertain: true,
        }))
      : undefined;
  signal.throwIfAborted();
  const details = triageOnly
    ? [...facts, 'Classification: ' + result.assessment.classification.value, 'Destination: ' + result.assessment.destination.value].join('\n')
    : [...facts, partial?.sources ? 'Verified source excerpts below. Cited answer: ' + partial.details : (partial?.message ?? 'Unknown: no verified source.')].join('\n');
  const question = result.assessment.questions[0];
  if (result.status !== 'needs-info' || !question || partial?.uncertain) return { ...partial, outcome: 'partial', message: 'Partial findings', details: details + '\nContinue in manual intake.' };
  pending.resume = async (text, nextSignal) => {
    const runId = randomUUID(),
      { invocation, context } = input;
    const next: Intake = {
      invocation: { ...invocation, invocationId: runId, runId, continuationRef: result.continuationRef, answers: [{ questionId: question.id, text }] },
      context: {
        ...context,
        runId,
        continuation: {
          taskId: id,
          issueId: report.issueId,
          reportDigest: invocation.issue.reportDigest,
          repositoryId: context.repositoryId,
          repositorySnapshotDigest: context.repositorySnapshotDigest,
          configId: context.configId,
          configVersion: context.configVersion,
          priorAssessmentId: result.assessment.assessmentId,
          questions: result.assessment.questions,
        },
        evidenceRegistry: [
          ...context.evidenceRegistry,
          ...cited.filter(e => e.kind === 'repository'),
          { id: 'response', kind: 'answer', questionId: question.id, sourceRef: runId, safeExcerptRef: runId, contentDigest: sha256Text(text), provenance: host.provenance, repository: undefined },
        ],
      },
    };
    const resumed = await bounded(host.open(structuredClone(next), nextSignal), nextSignal, seen, locations).assessIssue(next.invocation, next.context);
    const notes = resumed.status === 'assessed' || resumed.status === 'needs-info' ? findings(resumed.assessment) : ['Assessment stopped: ' + resumed.status];
    return {
      ...partial,
      outcome: 'clarified',
      message: resumed.status === 'assessed' ? 'Clarification received' : 'Assessment stopped',
      details: [details, ...notes, 'Continue in manual intake for further investigation.'].join('\n'),
    };
  };
  return { ...partial, outcome: 'partial', message: 'Partial findings', details, question: question.text };
}
