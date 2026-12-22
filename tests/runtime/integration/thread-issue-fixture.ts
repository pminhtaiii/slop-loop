import { createIssueReader } from '../../../src/runtime/issue-pilot-import.ts';
import { createRepairLane } from '../../../src/runtime/issue-pilot-repair.ts';
import { createIssueJourney } from '../../../src/runtime/issue-pilot-routing.ts';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { issueFixture, issueToken } from './issue-pilot-fixture.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03/identity.ts';

export function threadRepair(mode = 'authorized'): ReturnType<typeof open> {
  return open(mode);
}
async function open(mode: string) {
  const f = issueFixture();
  f.issue.body = 'Fix checkout applying SAVE10 twice. Two 500-cent items cost 810 cents instead of 900.';
  f.comments.length = 0;
  const read = createIssueReader(f.config);
  const initial = await read(f.url);
  if (initial.status !== 'ready') throw Error('No fixture');
  const { digest, issueId } = initial.report;
  const effects: string[] = [];
  const repair = createRepairLane({
    ...f.config,
    checkSetId: 'pytest',
    provenance: 'mock',
    ...(mode === 'manual' ? {} : { preauthorized: { issueId: mode === 'foreign' ? '999' : issueId, reportDigest: digest, read } }),
    assess: async (invocation, context) => {
      effects.push('assess');
      if (mode === 'changed') f.comments.push('Changed after assessment.');
      if (mode === 'denied') return { status: 'denied', reasonCode: 'missing', safeMessage: 'Missing', nextAction: 'Stop', eventRef: 'event' };
      const decision = { assertionIds: ['d'] },
        unknown = { known: false, summary: 'Unknown', evidenceIds: [] };
      return {
        status: 'assessed',
        eventRef: 'event',
        assessment: {
          assessmentId: 'assessment',
          issueId,
          reportDigest: invocation.issue.reportDigest,
          repositoryId: context.repositoryId,
          repositorySnapshotDigest: context.repositorySnapshotDigest,
          catalogId: context.catalog.id,
          catalogVersion: context.catalog.version,
          provenance: 'mock',
          classification: { ...decision, value: 'defect' },
          destination: { ...decision, value: 'repair' },
          severity: { ...decision, value: 'undetermined', functionality: unknown, workaround: unknown, affectedUsers: unknown },
          assertions: [{ id: 'd', basis: 'fact', text: 'Reporter describes a double discount.', evidenceIds: ['report'] }],
          evidenceIds: ['report'],
          questions: [],
          uncertainties: [],
        },
      };
    },
    admit: async (report, taskId) => {
      effects.push('admit');
      return {
        ...report,
        taskId,
        checkSetId: 'pytest',
        request: { source: { kind: 'bug', repositoryId: report.repositoryId, checkSetId: 'pytest', bugInput: { goal: 'Apply SAVE10 once', observedBehavior: '810', expectedBehavior: '900' } } },
      };
    },
    execute: async c => {
      effects.push(c.kind);
      const experiment = {
        id: 'experiment',
        taskId: 'task',
        runId: 'run',
        version: 1,
        status: 'waiting-approval',
        submission: { repositoryId: f.config.repositoryId, checkSetId: 'pytest' },
        milestones: [
          { kind: 'investigation_completed', summary: 'Baseline reproduced and test protection digest computed', outcome: 'success' },
          { kind: 'plan_proposed', summary: 'Apply SAVE10 once', outcome: 'success' },
        ],
        diff: { patch: '' },
      };
      return {
        experiment,
        approval: { text: 'Plan: apply SAVE10 once in orders.py and run pytest.', presentationDigest: 'sha256:' + computeCanonicalSha256(experiment).replace(/^sha256:/u, ''), expectedVersion: 1 },
      };
    },
    lookupStart: async idempotencyKey => ({ reportDigest: digest, taskId: 'task', runId: 'run', experimentId: 'experiment', idempotencyKey }),
    receipt: () => undefined,
  });
  const continueIssue = createIssueJourney({
    source: f.config,
    repair,
    questions: async () => {
      throw Error('Unexpected question');
    },
    provider: {
      allowed: true,
      permitsText: () => true,
      maxCalls: 4,
      maxConcurrent: 1,
      maxTokens: 100000,
      timeoutMs: mode === 'timeout' ? 50 : 5000,
      complete: async () => {
        effects.push('classify');
        if (mode === 'timeout') await new Promise(resolve => setTimeout(resolve, 300));
        return { choice: { answer: 'repair', probabilities: { repair: 1, question: 0, other: 0 } }, inScope: { answer: true, probability: 1 }, complete: { answer: true, probability: 1 } };
      },
    },
  });
  const ui = await startWorkspaceUiServer({ port: 0, standalone: true, token: issueToken, studio: { issues: { ...f.config, continueIssue } } });
  return {
    ...f,
    ui,
    effects,
    digest,
    token: issueToken,
    close: async () => {
      await ui.close();
      f.close();
    },
  };
}
