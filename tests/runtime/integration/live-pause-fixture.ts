import { createIssueReader } from '../../../src/runtime/issue-pilot-import.ts';
import { createRepairLane } from '../../../src/runtime/issue-pilot-repair.ts';
import { createIssueJourney } from '../../../src/runtime/issue-pilot-routing.ts';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { issueFixture, issueToken } from './issue-pilot-fixture.ts';

import { journeyOwner } from './thread-journey-owner.ts';
export function livePause(timeoutMs = 20000): ReturnType<typeof open> {
  return open(timeoutMs);
}
async function open(timeoutMs: number) {
  const waiting = Promise.withResolvers<undefined>();
  const started = Promise.withResolvers<undefined>();
  const mode = 'buffered';
  const f = issueFixture();
  f.issue.body = 'Fix checkout applying SAVE10 twice. Two 500-cent items cost 810 cents instead of 900.';
  f.comments.length = 0;
  const read = createIssueReader(f.config);
  const initial = await read(f.url);
  if (initial.status !== 'ready') throw Error('No fixture');
  const { digest, issueId } = initial.report;
  const effects: string[] = [];
  const owner = journeyOwner(mode, effects);
  const repair = createRepairLane({
    ...f.config,
    checkSetId: 'pytest',
    provenance: 'mock',
    timeoutMs,
    preauthorized: { issueId, reportDigest: digest, read },
    assess: async (invocation, context) => {
      effects.push('assess');
      started.resolve(undefined);
      await waiting.promise;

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
    ...owner.config,
    lookupStart: async idempotencyKey => ({ reportDigest: digest, taskId: 'task', runId: 'run', experimentId: 'experiment', idempotencyKey }),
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
      timeoutMs: 5000,
      complete: async () => {
        effects.push('classify');

        return { choice: { answer: 'repair', probabilities: { repair: 1, question: 0, other: 0 } }, inScope: { answer: true, probability: 1 }, complete: { answer: true, probability: 1 } };
      },
    },
  });
  const ui = await startWorkspaceUiServer({ port: 0, standalone: true, token: issueToken, studio: { issues: { ...f.config, continueIssue } } });
  return {
    ...f,
    release: () => waiting.resolve(undefined),
    started: started.promise,
    finish: owner.finish,
    decisions: owner.decisions,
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
