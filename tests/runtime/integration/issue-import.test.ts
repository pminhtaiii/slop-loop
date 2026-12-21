import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { issueFixture, issueToken } from './issue-pilot-fixture.ts';
import type { IssuePilotConfig } from '../../../src/runtime/issue-pilot.ts';

async function open(overrides: Partial<IssuePilotConfig> = {}) {
  const f = issueFixture();
  const writes: string[] = [];
  const ui = await startWorkspaceUiServer({
    port: 0,
    standalone: true,
    token: issueToken,
    studio: { issues: { ...f.config, ...overrides } },
    fetch: async url => {
      writes.push(String(url));
      throw Error('Unexpected request');
    },
  });
  const post = (url = f.url, extra: Record<string, unknown> = {}, token = issueToken) =>
    fetch(ui.url + '/api/conversations/issues', { method: 'POST', headers: { 'content-type': 'application/json', 'x-operator-token': token }, body: JSON.stringify({ url, ...extra }) });
  return {
    ...f,
    writes,
    post,
    close: async () => {
      await ui.close();
      f.close();
    },
  };
}
test('import binds ordered comments and a measured checkout to an issue', async t => {
  const f = await open();
  t.after(f.close);
  const response = await f.post();
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.ok(result && typeof result === 'object' && 'report' in result);
  assert.deepEqual(f.calls, ['get', 'get_comments', 'get_comments', 'get']);
  assert.deepEqual(f.writes, []);
  assert.ok(result.report && typeof result.report === 'object' && 'digest' in result.report);
  assert.match(String(result.report.digest), /^[a-f0-9]{64}$/);
  assert.deepEqual(result, {
    status: 'ready',
    automatic: false,
    report: {
      project: f.config.project,
      repositoryId: f.config.repositoryId,
      url: f.url,
      commit: f.config.commit,
      revision: f.config.revision,
      issueId: f.issue.issueId,
      title: f.issue.title,
      body: f.issue.body,
      comments: f.comments,
      digest: result.report.digest,
    },
  });
  assert.deepEqual(await (await f.post()).json(), result);
});
test('rejects foreign links and operator credentials before GitHub or any workflow', async t => {
  const f = await open();
  t.after(f.close);
  for (const link of [
    f.url + '/',
    f.url + '?a=1',
    f.url + '#comment',
    f.url + '\n',
    f.url.replace('github.com', 'github.com.evil.org'),
    f.url.replace('orchard', 'other'),
    f.url.replace('issues', 'pull'),
    f.url.replace('42', '042'),
    f.url.replace('42', '0'),
    f.url.replace('https', 'http'),
    f.url.replace('42', '9007199254740992'),
    f.url.replace('orchard', '%6Frchard'),
  ]) {
    const result = await (await f.post(link)).json();
    assert.ok(result && typeof result === 'object' && 'status' in result && result.status === 'blocked');
  }
  assert.equal((await f.post(f.url, {}, 'wrong')).status, 401);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.writes, []);
});
test('a follow-up reads again and refuses stale or incomplete evidence before dispatch', async t => {
  const actions: unknown[] = [];
  const f = await open({
    continueIssue: async (report, action) => {
      actions.push(action);
      return { message: report.title };
    },
  });
  t.after(f.close);
  const result = await (await f.post()).json();
  assert.ok(result && typeof result === 'object' && 'report' in result && result.report && typeof result.report === 'object' && 'digest' in result.report);
  const key = { digest: result.report.digest, action: { kind: 'start', key: 'abc' } };
  assert.equal((await f.post(f.url, key)).status, 200);
  assert.deepEqual(actions, [key.action]);
  f.comments[1] = 'New information';
  assert.equal((await f.post(f.url, key)).status, 409);
  for (const override of [
    { truncated: true },
    { kind: 'pull_request' },
    { commit: 'b'.repeat(40) },
    { repositoryId: '9452' },
    { url: f.url + 'redirect' },
    { status: 429 },
    { count: 21 },
    { title: 'a'.repeat(513) },
  ]) {
    f.options.reply = data => (data && typeof data === 'object' ? { ...data, ...override } : data);
    const resp = await (await f.post(f.url, key)).json();
    assert.ok(resp && typeof resp === 'object' && 'status' in resp && resp.status === 'incomplete' && !('report' in resp));
  }
  assert.deepEqual(actions, [key.action]);
});
test('refuses missing pages, malformed order, oversized content and changed snapshots', async t => {
  const f = await open();
  t.after(f.close);
  for (const override of [
    { next: null },
    { page: 2 },
    { comments: [] },
    { comments: [{ id: '8', body: 'duplicate' }] },
    { truncated: true },
    { version: 'v2' },
    { comments: [{ id: '1', body: '🍎'.repeat(1025) }] },
  ]) {
    f.options.reply = data => (data && typeof data === 'object' && 'page' in data ? { ...data, ...override } : data);
    const resp = await (await f.post()).json();
    assert.ok(resp && typeof resp === 'object' && 'status' in resp && resp.status === 'incomplete' && !('report' in resp));
  }
  f.options.reply = data => {
    if (data && typeof data === 'object' && 'page' in data) f.issue.title = 'Changed';
    return data;
  };
  assert.deepEqual(await (await f.post()).json(), { status: 'blocked', reason: 'Project or revision mismatch. Check the registration.' });
});
test('refuses a changed checkout, denial and hung reads without forwarding transport errors', async t => {
  const f = await open({ timeoutMs: 100 });
  t.after(f.close);
  f.options.reply = () => {
    throw Error('token-leak');
  };
  assert.deepEqual(await (await f.post()).json(), { status: 'blocked', reason: 'Read unavailable. Check repository access and refresh.' });
  f.options.reply = () => new Promise(() => undefined);
  assert.deepEqual(await (await f.post()).json(), { status: 'blocked', reason: 'Read interrupted. Refresh the issue.' });
  writeFileSync(join(f.source, 'orders.py'), 'tampered');
  assert.deepEqual(await (await f.post()).json(), { status: 'blocked', reason: 'Project or revision mismatch. Check the registration.' });
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.writes, []);
});
