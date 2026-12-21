import { questionOwner } from './issue-question-owner.ts';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { createIssueJourney } from '../../../src/runtime/issue-pilot-routing.ts';
import { issueFixture, issueToken } from './issue-pilot-fixture.ts';

export function answerFixture(failFirst = false): ReturnType<typeof open> {
  return open(failFirst);
}
async function open(failFirst: boolean) {
  const f = issueFixture();
  f.issue.body = 'How does the store calculate an order total with the SAVE10 code?';
  const stats = { starts: 0, repair: 0, init: 0, decisions: 0, reads: 0, cancels: 0 };
  const { options, binding, configDigest, service } = questionOwner(f.source, stats);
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
      if (failFirst && stats.init === 1) throw Error('init failed');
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
    const body = (await (await post({ digest, action: { kind, key } })).json()) as {
      result?: { message: string; details: string; sources: { excerpt: string }[]; streamId: string; activityId: string };
    };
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
