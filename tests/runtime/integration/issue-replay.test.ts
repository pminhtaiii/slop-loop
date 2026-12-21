import assert from 'node:assert/strict';
import test from 'node:test';
import { createPilotBudget } from '../../../src/runtime/issue-pilot-budget.ts';

const paid = {
  released: true,
  rehearsed: true,
  credentials: true,
  models: true,
  docker: true,
  maxCalls: 5,
  maxMs: 10000,
  maxMicroUsd: 10,
  freeOnly: false,
  prices: { owner: { input: 1000000, output: 2000000 } },
};
test('shared reservation refuses concurrent excess, unbounded usage and missing prices before provider dispatch', async () => {
  const b = createPilotBudget(paid);
  let calls = 0;
  const release = Promise.withResolvers<undefined>();
  const dispatch = async () => {
    calls++;
    await release.promise;
    return { value: 'ok', usage: { input: 1, output: 1 } };
  };
  const call = (model = 'owner', input = 6) => b.dispatch(model, { input, output: 2 }, new AbortController().signal, dispatch);
  const first = call();
  await assert.rejects(call(), /limit/);
  release.resolve(undefined);
  assert.equal(await first, 'ok');
  await assert.rejects(call('missing'), /price/);
  await assert.rejects(call('owner', Infinity), /bound/);
  await assert.rejects(call(), /limit/);
  assert.equal(calls, 1);
  assert.equal(b.snapshot().chargedMicroUsd, 3);
});
test('unknown and late charges remain reserved and prevent further dispatch', async () => {
  const b = createPilotBudget(paid);
  let calls = 0;
  const call = () =>
    b.dispatch('owner', { input: 1, output: 1 }, new AbortController().signal, async () => {
      calls++;
      return { value: 42, usage: undefined };
    });
  await assert.rejects(call(), /unknown/);
  await assert.rejects(call(), /limit/);
  assert.equal(calls, 1);
  assert.equal(b.snapshot().reservedMicroUsd, 3);
  assert.equal(b.snapshot().entries[0]?.usage, 'unknown');
  const timed = createPilotBudget({ ...paid, maxMs: 50 });
  await assert.rejects(
    timed.dispatch('owner', { input: 1, output: 1 }, new AbortController().signal, async () => {
      await new Promise(resolve => setTimeout(resolve, 300));
      return { value: 42, usage: { input: 0, output: 0 } };
    }),
    /deadline/,
  );
  assert.equal(timed.snapshot().unknown, true);
  let extra = 0;
  await assert.rejects(
    timed.dispatch('owner', { input: 1, output: 1 }, new AbortController().signal, async () => {
      extra++;
      return { value: 0, usage: undefined };
    }),
    /deadline|limit/,
  );
  assert.equal(extra, 0);
  assert.equal(timed.snapshot().reservedMicroUsd, 3);
});

import { createPilot } from '../../../src/runtime/issue-pilot-live.ts';
import { issueFixture, issueToken } from './issue-pilot-fixture.ts';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { setup, free, reply } from './issue-replay-fixture.ts';
test('missing permissions, credentials, registration, limits or prices block before MCP or model requests', t => {
  const f = issueFixture();
  t.after(f.close);
  let calls = 0;
  const options = setup(f, async () => {
    calls++;
    return reply('question');
  });
  for (const override of [
    { apiKey: '' },
    { apiKey: 'bad key' },
    { approved: {} },
    { source: { ...f.config, repositoryId: '' } },
    ...['released', 'rehearsed', 'models', 'credentials', 'docker', 'freeOnly', 'maxMs', 'maxCalls', 'prices'].map(name => ({ authorization: { ...free, [name]: undefined } })),
    { authorization: { ...free, maxMs: 0 } },
    { authorization: { ...free, maxCalls: 0 } },
    { authorization: { ...free, prices: {} } },
    { authorization: { ...free, maxMicroUsd: 1 } },
  ])
    assert.throws(() => createPilot({ ...options, ...override }));
  assert.equal(calls + f.calls.length, 0);
});
test('Studio enforces approved numbers, validates Decision 2 and counts a single free call', async t => {
  const f = issueFixture();
  t.after(f.close);
  f.issue.body = 'Build a new loyalty points system.';
  f.comments.length = 0;
  const pilot = createPilot({
    owners: () => ({ repair: async () => undefined, provider: { allowed: false } }),
    ...setup(f, async (url, init) => {
      assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/decisions');
      const body = JSON.parse(String(init?.body));
      assert.equal(body.questions.choice.type, 'choice');
      assert.equal(body.questions.inScope.type, 'noul');
      return reply('other', false);
    }),
  });
  const ui = await startWorkspaceUiServer({ port: 0, standalone: true, token: issueToken, studio: { issues: pilot.issues } });
  t.after(async () => {
    await ui.close();
    await pilot.close();
  });
  const post = async (url: string, extra = {}) =>
    (
      await fetch(ui.url + '/api/conversations/issues', { method: 'POST', headers: { 'x-operator-token': issueToken, 'content-type': 'application/json' }, body: JSON.stringify({ url, ...extra }) })
    ).json() as Promise<{ status: string; report: { digest: string }; result: { message: string } }>;
  assert.notEqual((await post(f.url + '1')).status, 'ready');
  assert.equal(f.calls.length, 0);
  const { report } = await post(f.url);
  const result = await post(f.url, { digest: report.digest, action: { kind: 'start', key: 'one' } });
  assert.equal(result.result.message, 'Unsupported request.');
  assert.equal(pilot.budget.snapshot().calls, 1);
  assert.deepEqual(pilot.budget.snapshot().entries[0]?.usage, { input: 100, output: 0 });
});
import { summarizePilot } from '../../../src/runtime/issue-pilot-replay.ts';
test('failed and blocked attempts stay in the denominator without raw prompts or promotion', () => {
  const base = { id: 'pricing', attempt: 'a', result: { message: 'secret text' }, elapsedMs: 2, repairStarts: 0, writes: 0, calls: [] } as const;
  const result = summarizePilot('live', 'a'.repeat(40), [base, { ...base, attempt: 'b', result: { message: 'Unsupported request.' }, repairStarts: 1 }]);
  assert.equal(result.total, 2);
  assert.equal(result.falseRepairs, 1);
  assert.equal(result.ready, false);
  assert.equal(JSON.stringify(result).includes('secret'), false);
});
test('the lazy UC02 owner shares the decision allowance and cannot generate after a count exhausts it', async t => {
  const f = issueFixture();
  t.after(f.close);
  f.comments.length = 0;
  const urls: string[] = [];
  const pilot = createPilot({
    ...setup(f, async url => {
      urls.push(String(url));
      if (String(url).endsWith('/decisions')) return reply('question');
      return Response.json({ totalTokens: 100 });
    }),
    source: { ...f.config, operationTimeoutMs: 120000 },
    authorization: { ...free, maxMs: 120000, maxCalls: 2 },
  });
  const ui = await startWorkspaceUiServer({ port: 0, standalone: true, token: issueToken, studio: { issues: pilot.issues } });
  t.after(async () => {
    await ui.close();
    await pilot.close();
  });
  const post = async (extra = {}) =>
    (
      await fetch(ui.url + '/api/conversations/issues', {
        method: 'POST',
        headers: { 'x-operator-token': issueToken, 'content-type': 'application/json' },
        body: JSON.stringify({ url: f.url, ...extra }),
      })
    ).json() as Promise<{ report: { digest: string }; result: { message: string } }>;
  const { report } = await post();
  const body = await post({ digest: report.digest, action: { kind: 'start', key: 'question' } });
  assert.ok(body.result, JSON.stringify(body));
  const { result } = body;
  assert.notEqual(result.message, 'Repository answer');
  assert.equal(urls.length, 2, result.message);
  assert.match(urls[1] ?? '', /:countTokens$/);
  assert.equal(pilot.budget.snapshot().calls, 2);
  const second = pilot.fresh();
  const report2 = (await post()).report;
  const next = await second.continueIssue?.({ ...f.issue, ...f.config, digest: report2.digest, comments: [] }, { kind: 'start', key: 'second' }, new AbortController().signal);
  assert.deepEqual(urls.length, 2);
  assert.match(JSON.stringify(next), /Decision unavailable/);
});

test('an owner that ignores the bounded host deadline receives no success receipt', async t => {
  const f = issueFixture();
  t.after(f.close);
  const ui = await startWorkspaceUiServer({
    port: 0,
    standalone: true,
    token: issueToken,
    studio: { issues: { ...f.config, operationTimeoutMs: 100, continueIssue: async () => new Promise(() => undefined) } },
  });
  t.after(() => ui.close());
  const post = (extra = {}) =>
    fetch(ui.url + '/api/conversations/issues', { method: 'POST', headers: { 'x-operator-token': issueToken, 'content-type': 'application/json' }, body: JSON.stringify({ url: f.url, ...extra }) });
  const { report } = (await (await post()).json()) as { report: { digest: string } };
  const response = await post({ digest: report.digest, action: { kind: 'start', key: 'deadline' } });
  assert.equal(response.status, 504);
  assert.match(await response.text(), /timed out/);
});
