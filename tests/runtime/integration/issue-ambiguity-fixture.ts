import { operationContextDigest } from '../support/uc01/ports.ts';
import type { AssessmentDependencies } from '../../../src/uc01/assess.ts';
import type { Intake } from '../../../src/uc01/contracts.ts';
function dependencies({ context, invocation }: Intake, stats: { searches: number; tasks: string[] }, mode: string): AssessmentDependencies {
  return {
    profileId: 'uc01-fixture-v1',
    now: Date.now,
    ceiling: { inputTokens: 500, outputTokens: 250, totalTokens: 750, costUnits: 750, pricingId: 'uc01-fixture-token-units-v1' },
    excerpts: {
      resolveExcerpt(e) {
        return e.kind === 'answer' ? invocation.answers[0]?.text : e.kind === 'repository' ? 'def checkout(self, items, code=None):' : invocation.issue.originalReport;
      },
    },
    ports: {
      provenance: 'mock',
      async guard(c) {
        return { kind: 'admitted', admissionRef: 'admit', requestId: c.requestId, contextDigest: operationContextDigest(c) };
      },
      async reserve(c) {
        return { kind: 'reserved', requestId: c.requestId, reservationRef: c.requestId };
      },
      async settle() {
        return { kind: 'settled', accountingRef: context.accountingRef };
      },
      async proposeAssessment(c, _a, r) {
        stats.tasks.push(c.taskId);
        const usage = { inputTokens: 20, outputTokens: 10, totalTokens: 30, costUnits: 30, state: 'settled', reservationRef: r.reservationRef };
        if (!context.continuation && (!stats.searches || mode === 'duplicate')) return { kind: 'tool-request', request: { kind: 'search', query: 'checkout' }, usage };
        const unknown = { summary: 'Unknown', known: false, evidenceIds: [] };
        const evidenceIds = r.evidence.map(x => x.evidence.id);
        return {
          kind: 'assessment',
          usage,
          proposal: {
            classification: { value: 'defect', assertionIds: ['claim'] },
            severity: { value: 'undetermined', functionality: unknown, affectedUsers: unknown, workaround: unknown, assertionIds: ['claim'] },
            destination: { value: 'undetermined', assertionIds: ['claim'] },
            assertions: [{ id: 'claim', text: 'Checkout behavior may differ from expectations.', basis: 'inference', evidenceIds }],
            uncertainties: ['Reproduction unverified.'],
            evidenceIds,
            questions: context.continuation
              ? []
              : [{ id: 'behavior', text: 'What did checkout charge compared with the expected total?', reason: 'Determine the pricing discrepancy.', affects: ['scope'] }],
          },
        };
      },
      async searchEvidence(c) {
        stats.searches++;
        if (mode === 'lost') throw Error('tool unavailable');
        return {
          kind: 'search',
          truncated: false,
          findings:
            mode === 'empty'
              ? []
              : [
                  {
                    source: { path: 'orders.py', revisionDigest: c.repositorySnapshotDigest, boundedExcerpt: 'def checkout(self, items, code=None):', resultCount: 1, truncated: false },
                    location: { repositoryId: c.repositoryId, snapshotDigest: c.repositorySnapshotDigest, path: 'orders.py', fileDigest: 'a'.repeat(64), startLine: 9, endLine: 9 },
                    safeExcerptRef: 'checkout',
                    provenance: 'mock',
                  },
                ],
        };
      },
      async readEvidence() {
        throw Error('unexpected');
      },
      async bindContinuation() {
        return { kind: 'bound', continuationRef: 'resume' };
      },
      async resolveContinuation() {
        return { kind: 'resolved', continuation: context.continuation };
      },
      async emitSafeEvent() {
        return { eventRef: 'event' };
      },
    },
  };
}
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { createIssueJourney } from '../../../src/runtime/issue-pilot-routing.ts';
import { computeFileDigest } from '../../../src/foundation/docker-workspace-policy.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { issueFixture, issueToken } from './issue-pilot-fixture.ts';
import type { QuestionService } from '../../../src/runtime/question-service-types.ts';

export function ambiguityFixture(mode = 'normal'): ReturnType<typeof open> {
  return open(mode);
}
async function open(mode: string) {
  const f = issueFixture();
  f.issue.body = 'Checkout looks off.';
  f.comments.length = 0;
  const stats = { tasks: new Array<string>(), searches: 0, starts: 0, repair: 0, init: 0, decisions: 0, reads: 0, cancels: 0 };
  const options = { stale: false, unsupported: false, missing: false, lost: false, lostStart: false, wait: async (): Promise<void> => undefined, deciding: async (): Promise<void> => undefined };
  const files = ['discounts.py', 'orders.py', 'pricing.py', 'test_store.py'];
  const digest = (name: string) => computeFileDigest(readFileSync(join(f.source, name)));
  const revisionDigest = computeCanonicalSha256(files.map(name => name + '\0' + digest(name) + '\n').join(''));
  const configDigest = computeCanonicalSha256('config');
  const binding = { repositoryId: 'store', workspaceId: 'ws', revisionDigest, policyDigest: configDigest };
  const citations = files
    .slice(0, 3)
    .map((path, i) => ({ path, evidenceId: 'ref' + i, originalByteDigest: digest(path), excerptDigest: configDigest, range: { startLine: 1, endLine: [2, 10, 5][i] } }));
  const service: Pick<QuestionService, 'command' | 'operation'> = {
    async command(c) {
      if (c.kind === 'create-session') return { ok: true, value: { sessionId: 'session', sessionVersion: 1, status: 'created' } };
      if (c.kind === 'cancel') {
        stats.cancels++;
        return { ok: true, value: {} };
      }
      if (c.kind !== 'start-task') throw Error('unexpected');
      stats.starts++;
      if (options.lostStart) throw Error('lost');
      return { ok: true, value: { sessionId: 'session', taskId: 'task', operationId: 'operation', sessionVersion: 2, status: 'accepted' } };
    },
    async operation() {
      stats.reads++;
      await options.wait();
      if (options.lost) {
        options.lost = false;
        throw Error('lost');
      }
      return {
        ok: true,
        value: {
          operationId: 'operation',
          sessionId: 'session',
          taskId: 'task',
          status: 'completed',
          examinedBinding: binding,
          configDigest,
          result: {
            schemaVersion: 'repository-question/1',
            identity: { sessionId: 'session', taskId: 'task', runId: 'run', questionId: 'question', binding, configDigest },
            usage: { status: 'missing' },
            kind: 'answered',
            claims: [
              {
                claimId: 'total',
                text: 'Checkout applies SAVE10 twice, during pricing and again in checkout.',
                kind: 'observation',
                evidence: options.unsupported ? [] : citations.map(({ evidenceId, range }) => ({ evidenceId, range })),
              },
            ],
            citations: options.missing ? [] : citations,
            limitations: [],
          },
        },
      };
    },
  };
  const continueIssue = createIssueJourney({
    source: f.config,
    investigation: { provenance: 'mock', open: (input: Intake) => dependencies(input, stats, mode) },
    provider: {
      allowed: true,
      permitsText: () => true,
      maxTokens: 500000,
      maxConcurrent: 2,
      maxCalls: 60,
      timeoutMs: 5000,
      complete: async () => {
        stats.decisions++;
        await options.deciding();
        return {
          choice: { answer: 'question', probabilities: { question: 1, repair: 0, other: 0 } },
          inScope: { answer: true, probability: 1 },
          complete: { answer: Boolean(f.comments.length), probability: 1 },
        };
      },
    },
    questions: async () => {
      stats.init++;
      return { binding: options.stale ? { ...binding, revisionDigest: configDigest } : binding, service, profileId: 'default', configDigest };
    },
    repair: async () => {
      stats.repair++;
    },
  });
  const ui = await startWorkspaceUiServer({ port: 0, standalone: true, token: issueToken, studio: { issues: { ...f.config, continueIssue } } });
  const post = (extra: Record<string, unknown> = {}, token = issueToken) =>
    fetch(ui.url + '/api/conversations/issues', { method: 'POST', headers: { 'x-operator-token': token, 'content-type': 'application/json' }, body: JSON.stringify({ url: f.url, ...extra }) });
  const first = (await (await post()).json()) as { report: { digest: string } };
  const send = async (key: string, kind = 'start', digest = first.report.digest) => {
    const body = (await (await post({ digest, action: { kind, key } })).json()) as { result?: { message: string; details: string; sources: { excerpt: string }[]; activityId: string } };
    if (!body.result) throw Error('No result');
    return body.result;
  };
  return {
    ...f,
    stats,
    options,
    ui,
    send,
    post,
    token: issueToken,
    digest: first.report.digest,
    close: async () => {
      await ui.close();
      f.close();
    },
  };
}
