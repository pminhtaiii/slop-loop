import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { trackerFor } from '../../../src/runtime/studio-question-sessions.ts';
import { createWorkspaceActivityRegistry } from '../../../src/runtime/workspace-ui-activity.ts';
import { handleConversationQuestionsRoute } from '../../../src/runtime/workspace-ui-activity-questions.ts';
import { createStudioExcerpts } from '../../../src/runtime/studio-question-excerpts.ts';
import { buildSnap } from '../../../src/runtime/workspace-ui-question-snapshot.ts';
import { renderConversationUiHtml } from '../../../src/runtime/workspace-ui-conversation-html.ts';

test('Studio includes the chat history and accessible evidence pane', () => {
  const page = renderConversationUiHtml();
  assert.match(page, /id="rag-history"/);
  assert.match(page, /id="rag-panel"/);
});
test('claim sources match both the issued ID and the exact cited range', () => {
  const ref = { evidenceId: 'e1', range: { startLine: 4, endLine: 5 } };
  const data = {
    kind: 'answered',
    claims: [{ text: 'Example', evidence: [ref] }],
    citations: [
      { ...ref, path: 'a.py', range: { startLine: 3, endLine: 4 } },
      { ...ref, path: 'a.py', excerpt: '    a()\n    secret=hidden' },
    ],
  };
  const snap = buildSnap('session', 1, false, 'task', 'turn', 'completed', data, 'operator-token');
  assert.deepEqual(snap.claims, [{ claimId: 'c-1', text: 'Example', kind: 'observation', sources: [1] }]);
  assert.match(JSON.stringify(snap), /    a\(\)/);
  assert.doesNotMatch(JSON.stringify(snap), /hidden/);
});

test('live source previews are isolated by operation identity and cannot extend the admitted span', async () => {
  const digest = 'sha256:' + 'b'.repeat(64);
  const identity = {
    sessionId: 'session',
    taskId: 'task',
    runId: 'run',
    questionId: 'question',
    configDigest: digest,
    binding: { repositoryId: 'workspace', workspaceId: 'local', revisionDigest: digest, policyDigest: digest },
  };
  const cache = createStudioExcerpts({ root: '/store', owner: fetch });
  cache.observe({ identity, runId: 'run', question: 'test', contexts: [{ evidenceId: 'ev', path: 'src/a.py', startLine: 10, endLine: 12, excerpt: 'one\n  two\nthree' }] });
  const read = (source: unknown, path = 'src/a.py', start = 11) => cache.read(source, 'session', 'task', 'ev', path, start, 11);
  assert.equal(read(identity), '  two');
  assert.equal(read({ ...identity, runId: 'other' }), undefined);
  assert.equal(read({ ...identity, sessionId: 'other' }), undefined);
  assert.equal(read(identity, 'src/b.py'), undefined);
  assert.equal(read(identity, 'src/a.py', 9), undefined);

  const activity = createWorkspaceActivityRegistry();
  trackerFor(activity).set('session', { ownerScope: 'owner', uc02Id: 'session', ver: 1, taskId: 'task', turnId: 'turn', opId: 'op', expired: false, clarId: null });
  const op = {
    sessionId: 'session',
    taskId: 'task',
    operationId: 'op',
    status: 'completed',
    result: { identity, kind: 'answered', citations: [{ evidenceId: 'ev', path: 'src/a.py', range: { startLine: 11, endLine: 11 } }] },
  };
  const route = '/api/conversations/questions/session';
  const server = createServer((req, res) => {
    void handleConversationQuestionsRoute(req, res, route, 'owner', {
      activity,
      operatorToken: 'controlled-operator',
      excerpts: cache,
      getUc02TargetUrl: () => 'http://127.0.0.1',
      fetch: async url => Response.json({ ok: true, result: String(url).endsWith('/op') ? op : { sessionId: 'session' } }),
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const response = await fetch('http://127.0.0.1:' + addr.port + route);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /"excerpt":"  two"/u);
    const tracked = trackerFor(activity).get('session');
    assert.ok(tracked);
    const local: typeof fetch = async url => Response.json({ ok: true, result: String(url).endsWith('/op') ? op : { sessionId: 'session' } });
    for (const [root, owner, expected] of [
      ['/other', fetch, false],
      ['/store', local, false],
      ['/store', fetch, true],
    ] as const) {
      const selected: typeof fetch = (url, init) => local(url, init);
      cache.bindTarget(root, owner, selected);
      trackerFor(activity).set('session', { ...tracked, studioId: 'public', selectedFetch: selected });
      const reply = await fetch('http://127.0.0.1:' + addr.port + route);
      assert.equal(reply.status, 200);
      const body = (await reply.json()) as { result: { sessionId: string; citations: [{ excerpt?: string }] } };
      assert.equal(body.result.sessionId, 'public');
      assert.equal(body.result.citations[0].excerpt, expected ? '  two' : undefined);
    }
  } finally {
    activity.closeAll();
    server.close();
  }
});
