import assert from 'node:assert/strict';
import test from 'node:test';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { issueFixture, issueToken } from './issue-pilot-fixture.ts';
import { free, setup } from './issue-replay-fixture.ts';
import { createIssueReader, type IssueSource } from '../../../src/runtime/issue-pilot-import.ts';

const script = (name: string) => pathToFileURL(resolve('scripts/pilot', name + '.mjs')).href;
const { startPilotStudio } = await import(script('studio'));
const { createGithubReader } = await import(script('github'));

test('Studio requires an approved digest for unattended start and keeps manual imports read only', async t => {
  const f = issueFixture();
  t.after(f.close);
  let closed = 0;
  const reportDigest = 'a'.repeat(64);
  const config = {
    ...setup(f, async () => assert.fail('unexpected model request')),
    token: issueToken,
    storeRoot: resolve('tests'),
    repairRegistration: {
      reportDigest,
      repositoryRoot: resolve('.'),
      hostPath: resolve('package.json'),
      checkSetId: 'checks-configured',
      env: { GROQ_API_KEY: 'controlled-groq' },
      bugInput: {},
      permitsText: () => false,
    },
    close: () => closed++,
  };
  await assert.rejects(startPilotStudio({ ...config, authorization: { ...free, released: false } }), /authorization/);
  for (const authorizedStart of [
    { issueId: '484', reportDigest },
    { issueId: '483', reportDigest: 'b'.repeat(64) },
  ])
    await assert.rejects(startPilotStudio({ ...config, authorizedStart }), /grant/);
  await assert.rejects(startPilotStudio({ ...config, repairRegistration: { ...config.repairRegistration, preauthorized: {} } }), /grant/);
  assert.equal(f.calls.length, 0);
  const studio = await startPilotStudio(config);
  t.after(studio.close);
  assert.equal((await fetch(studio.url + '/conversation/issues')).status, 200);
  const post = (url: string) =>
    fetch(studio.url + '/api/conversations/issues', {
      method: 'POST',
      headers: { 'x-operator-token': issueToken, 'content-type': 'application/json' },
      body: JSON.stringify({ url }),
    });
  await post(f.url + '1');
  assert.equal(f.calls.length, 0);
  const result = (await (await post(f.url)).json()) as { status: string; report: { digest: string } };
  assert.equal(result.status, 'ready');
  assert.equal(studio.budget.snapshot().calls, 0);
  await Promise.all([studio.close(), studio.close()]);
  assert.equal(closed, 1);
  const investigationModel = 'openai/gpt-oss-120b';
  const granted = await startPilotStudio({
    ...config,
    investigationModel,
    authorization: { ...free, prices: { ...free.prices, [investigationModel]: { input: 0, output: 0 } } },
    repairRegistration: { ...config.repairRegistration, reportDigest: result.report.digest },
    authorizedStart: { issueId: f.issue.issueId, reportDigest: result.report.digest },
  });
  t.after(granted.close);
  assert.equal(granted.budget.snapshot().calls, 0);
  assert.deepEqual(f.calls, ['get', 'get_comments', 'get_comments', 'get']);
});

test('read-only GitHub transport checks independent identity, current head and complete comments', async t => {
  const f = issueFixture();
  t.after(f.close);
  const { title, body, url, commit } = f.issue;
  const meta = { id: 483, number: 42, title, body, html_url: url, comments: 1, updated_at: '2026-12-01T00:00:00Z' };
  const repo = { id: 9451, full_name: f.config.project, private: true };
  let head = commit;
  const comment = { id: 101, body: 'Please explain.', html_url: url + '#issuecomment-101' };
  const calls: string[] = [];
  const mcp: IssueSource['mcp'] = createGithubReader({
    source: f.config,
    approved: { 42: '483' },
    api: async (path: string) => (path === '' ? repo : meta),
    get: async (tool: string, args: { method: string }) => {
      calls.push(tool);
      return tool === 'get_commit' ? { sha: head } : args.method === 'get' ? meta : [comment];
    },
  });
  const read = createIssueReader({ ...f.config, mcp });
  assert.equal((await read(url + '1')).status, 'blocked');
  assert.deepEqual(calls, []);
  assert.equal((await read(url)).status, 'ready');
  assert.deepEqual(calls, ['issue_read', 'get_commit', 'issue_read', 'issue_read', 'get_commit']);
  head = 'b'.repeat(40);
  assert.equal((await read(url)).status, 'blocked');
  head = commit;
  comment.html_url = url + '#issuecomment-102';
  assert.equal((await read(url)).status, 'blocked');
  comment.html_url = url + '#issuecomment-101';
  repo.id++;
  assert.equal((await read(url)).status, 'blocked');
});
