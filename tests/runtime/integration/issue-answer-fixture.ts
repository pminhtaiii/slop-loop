import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { createIssueJourney } from '../../../src/runtime/issue-pilot-routing.ts';
import { computeFileDigest } from '../../../src/foundation/docker-workspace-policy.ts';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { issueFixture, issueToken } from './issue-pilot-fixture.ts';
import type { QuestionService } from '../../../src/runtime/question-service-types.ts';

export function answerFixture(): ReturnType<typeof open> {
  return open();
}
async function open() {
  const f = issueFixture();
  f.issue.body = 'How does the store calculate an order total with the SAVE10 code?';
  const stats = { starts: 0, repair: 0, init: 0, decisions: 0, reads: 0, cancels: 0 };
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
        return { choice: { answer: 'question', probabilities: { question: 1, repair: 0, other: 0 } }, inScope: { answer: true, probability: 1 }, complete: { answer: true, probability: 1 } };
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
