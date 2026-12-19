import assert from 'node:assert/strict';
import test from 'node:test';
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

test('live source previews are isolated by operation identity and cannot extend the admitted span', () => {
  const digest = 'sha256:' + 'b'.repeat(64);
  const identity = {
    sessionId: 'session',
    taskId: 'task',
    runId: 'run',
    questionId: 'question',
    configDigest: digest,
    binding: { repositoryId: 'workspace', workspaceId: 'local', revisionDigest: digest, policyDigest: digest },
  };
  const cache = createStudioExcerpts();
  cache.observe({ identity, runId: 'run', question: 'test', contexts: [{ evidenceId: 'ev', path: 'src/a.py', startLine: 10, endLine: 12, excerpt: 'one\n  two\nthree' }] });
  const read = (source: unknown, path = 'src/a.py', start = 11) => cache.read(source, 'session', 'task', 'ev', path, start, 11);
  assert.equal(read(identity), '  two');
  assert.equal(read({ ...identity, runId: 'other' }), undefined);
  assert.equal(read({ ...identity, sessionId: 'other' }), undefined);
  assert.equal(read(identity, 'src/b.py'), undefined);
  assert.equal(read(identity, 'src/a.py', 9), undefined);
});
