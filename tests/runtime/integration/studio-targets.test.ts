import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';

import { clear } from './studio-auto-fixture.ts';
import { high, positive, extract } from './studio-auto-repair-fixture.ts';
const token = 'controlled-operator';
const buggy = 'def subtract(a,b): return a+b';
const bugInput = { goal: 'Fix subtraction', observedBehavior: 'eight', expectedBehavior: 'two' };
async function setup(t: TestContext, mode = '', decision = high) {
  const root = mkdtempSync(join(tmpdir(), 'studio-seed-'));
  writeFileSync(join(root, 'calculator.py'), buggy);
  const repair = { profileId: 'python', repositoryId: 'calc', checkSetId: 'unit' };
  const local = { name: 'Billing', root, language: 'python', revision: 'v1', questionId: 'billing', repair };
  const demo = { name: 'Calculator', root, language: 'python', revision: 'C01', seed: 'C01' as const, repair };
  const resolvedRoots: string[] = [];
  const reads: string[] = [];
  const starts: { root: string; body: unknown }[] = [];
  const refresh = { status: 503, error: 'SESSION_NOT_FOUND' };
  const hold = Promise.withResolvers<undefined>();
  let now = 0;
  const catalog = { profileId: 'python', repositoryIds: ['other', 'calc'], checkSetIds: ['unit', 'other'] };
  const caps = { repositoryIds: ['other', 'billing'] };
  const policy = { allowed: true, permitsText: () => true, maxCalls: 10, maxTokens: 500000, maxConcurrent: 1, timeoutMs: 5000 };
  const owner =
    (dir: string): typeof fetch =>
    async (url, init) => {
      const path = new URL(String(url)).pathname;
      const send = (result: unknown) => Response.json({ ok: true, result });
      if (path === '/api/catalog') return send(mode === 'badCopy' && dir !== root ? {} : catalog);
      if (path === '/api/uc02/capabilities') {
        if (starts.length === 1 && mode === 'offline') {
          mode = '';
          throw new Error('offline');
        }
        if (starts.length === 1 && mode === 'malformed') {
          mode = '';
          return new Response('{');
        }
        return send(caps);
      }
      if (init?.method === 'POST') starts.push({ root: dir, body: JSON.parse(String(init.body)) as unknown });
      if (path === '/api/experiments' && starts.length === 1) {
        if (mode === 'lostRepair') throw Error('lost');
      }
      if (mode === 'held' && path === '/api/experiments') await hold.promise;
      if (mode === 'profile' && path === '/api/experiments' && starts.length === 1) return Response.json({ error: 'PROFILE_MISMATCH' }, { status: 503 });
      if (mode === 'lostTask' && path.endsWith('/tasks') && starts.length === 2) throw Error('lost');
      if (mode === 'lostTask' && path === '/api/uc02/sessions/s') return Response.json({ ok: false, error: refresh.error }, { status: refresh.status });
      if (mode === 'lost' && dir === 'unbound' && new Headers(init?.headers).get('idempotency-key') === 'recover-s' && path === '/api/uc02/sessions') {
        if (starts.length === 1) return Response.json({ error: 'REFUSED' }, { status: 400 });
        await hold.promise;
      }
      if (mode === 'lost' && dir !== 'unbound' && path === '/api/uc02/sessions') {
        if (new Headers(init?.headers).get('idempotency-key') === 'held-s') await hold.promise;
        throw new Error('lost');
      }
      if (mode === 'lost' && dir !== 'unbound' && path.includes('/sessions/')) return Response.json({ error: 'NOT_FOUND' }, { status: 404 });
      if (mode === 'revoked' && path === '/api/uc02/sessions' && starts.length === 1) caps.repositoryIds.length = 0;
      if (mode === 'foreign' && path.endsWith('/directions')) return send({ experiment: { id: 'other', version: 2 }, receipt: { receiptRef: 'r1' } });
      if (mode === 'foreign') return send(init?.method === 'GET' ? { id: 'other', status: 'completed' } : { id: 'exp1', status: 'running', version: 1 });
      if (path === '/api/uc02/sessions') return send({ sessionId: 's', sessionVersion: 1 });
      if (path.startsWith('/api/uc02/')) return send({ sessionId: 's', taskId: 't', operationId: 'op', status: 'completed', result: null });
      if (init?.method === 'GET') reads.push(dir);
      return send({ id: path.split('/')[3] ?? 'exp' + starts.length, status: 'completed', version: 1 });
    };
  const ui = await startWorkspaceUiServer({
    port: 0,
    targetUrl: 'http://127.0.0.1:1',
    token,
    fetch: owner('unbound'),
    studio: {
      auto: { ...policy, complete: async () => decision },
      intake: { ...policy, complete: async () => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(extract(positive)) } }] }) },
      targets: {
        current: () => [local, demo],
        fetchForRoot: dir => {
          resolvedRoots.push(dir);
          return owner(dir);
        },
        now: () => now,
      },
    },
  });
  let closing: Promise<void> | undefined;
  const close = () => (closing ??= ui.close());
  t.after(async () => {
    hold.resolve(undefined);
    await close();
    for (const dir of resolvedRoots) if (dir !== root && dir.startsWith(join(tmpdir(), 'studio-C01-'))) rmSync(dir, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  });
  const request = (path: string, body?: unknown, caller = 'a') =>
    fetch(ui.url + '/api/' + path, {
      headers: { 'x-studio-caller': caller, 'x-operator-token': token, 'content-type': 'application/json' },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    });
  const list = async () => {
    const response = await request('conversations/targets');
    assert.equal(response.status, 200);
    const raw = await response.text();
    assert.doesNotMatch(raw, /calculator\.py|checkSetId|profileId|controlled-operator|studio-seed-/u);
    return (JSON.parse(raw) as { result: { selection: string; name: string }[] }).result;
  };
  const events = async (res: Response) => {
    assert.equal(res.status, 202);
    const { result } = (await res.json()) as { result: { activityId: string } };
    const raw = await (await request('activity/' + result.activityId)).text();
    assert.doesNotMatch(raw, /controlled-operator|studio-seed-/u);
    assert.match(raw, /completed/u);
    return raw;
  };
  return {
    refresh,
    close,
    hold,
    root,
    repair,
    local,
    demo,
    starts,
    reads,
    resolvedRoots,
    catalog,
    caps,
    request,
    list,
    events,
    expire: () => {
      now += 3600000;
    },
  };
}

test('the selected UC-02 ID reaches the owner regardless of catalog order', async t => {
  const { list, request, events, starts, root } = await setup(t);
  const [local, demo] = await list();
  assert.ok(local && demo);
  assert.equal(local.name, 'Billing');
  const ask = (selection: string) => request('conversations/questions', { selection, question: 'Why?' });
  assert.equal((await ask(demo.selection)).status, 400);
  assert.equal(starts.length, 0);
  await events(await ask(local.selection));
  assert.deepEqual(starts, [
    { root, body: {} },
    { root, body: { expectedSessionVersion: 1, repositoryId: 'billing', question: 'Why?' } },
  ]);
});

test('custom C01 dispatch uses independent copies, exact profile and pair, and read-only reopen', async t => {
  const { list, request, events, starts, root, repair, reads } = await setup(t);
  const selection = (await list())[1]?.selection;
  for (const idempotencyKey of ['one', 'two']) {
    const raw = await events(await request('conversations/repairs', { selection, bugInput, idempotencyKey }));
    assert.match(raw, new RegExp('exp' + starts.length, 'u'));
    assert.doesNotMatch(raw, /grade/iu);
    const start = starts.at(-1);
    assert.ok(start);
    assert.notEqual(start.root, root);
    const { profileId, ...pair } = repair;
    assert.deepEqual(start.body, { profileId, idempotencyKey, source: { kind: 'bug', ...pair, bugInput } });
    assert.equal(readFileSync(join(start.root, 'calculator.py'), 'utf8'), buggy);
  }
  const [a, b] = starts;
  assert.ok(a && b);
  writeFileSync(join(a.root, 'calculator.py'), 'fixed');
  for (const dir of [root, b.root]) assert.equal(readFileSync(join(dir, 'calculator.py'), 'utf8'), buggy);
  const reopened = await request('conversations/repairs/exp1');
  assert.deepEqual(await reopened.json(), { ok: true, result: { id: 'exp1', status: 'completed', version: 1 } });
  assert.equal(starts.length, 2);
  assert.deepEqual(reads, [a.root]);
});

test('stale, unsupported, missing, forged, foreign and expired bindings never start', async t => {
  const { local, catalog, caps, starts, root, list, request, expire } = await setup(t);
  const [a, b] = await list();
  assert.ok(a && b);
  const bad = async (extra: Record<string, unknown> = {}, caller = 'a') =>
    assert.equal((await request('conversations/repairs', { selection: b.selection, bugInput, idempotencyKey: 'invalid-target', ...extra }, caller)).status, 400);
  await bad({ root });
  assert.equal((await request('conversations/questions', { root, question: 'why?' })).status, 400);
  assert.equal((await request('conversations/questions', { selection: a.selection, repositoryId: 'other', question: 'why?' })).status, 400);
  await bad({ selection: root });
  await bad({ bugInput: { ...bugInput, reproduction: 'override' } });
  await bad({}, 'foreign');
  catalog.checkSetIds = [];
  await bad();
  catalog.checkSetIds = ['unit'];
  catalog.profileId = 'stale';
  await bad();
  catalog.profileId = 'python';
  caps.repositoryIds = [];
  const ask = () => request('conversations/questions', { selection: a.selection, question: 'why?' });
  assert.equal((await ask()).status, 400);
  caps.repositoryIds = ['billing'];
  local.language = 'typescript';
  assert.equal((await list()).length, 1);
  assert.equal((await ask()).status, 400);
  local.language = 'python';
  local.revision = 'v2';
  assert.equal((await ask()).status, 400);
  writeFileSync(join(root, 'calculator.py'), 'changed');
  await bad();
  const fresh = (await list())[1]?.selection;
  expire();
  await bad({ selection: fresh });
  await bad({ selection: (await list())[0]?.selection + 'x' });
  assert.equal(starts.length, 0);
});

test('a local repair uses the registered root and does not accept bindings swapped during selection', async t => {
  const { list, request, events, starts, root, local } = await setup(t);
  const selection = (await list())[0]?.selection;
  await events(await request('conversations/repairs', { selection, bugInput, idempotencyKey: 'original' }));
  assert.equal(starts[0]?.root, root);
  local.repair = { profileId: 'python', repositoryId: 'other', checkSetId: 'other' };
  assert.equal((await request('conversations/repairs', { selection, bugInput, idempotencyKey: 'swapped' })).status, 400);
  assert.equal(starts.length, 1);
});

test('prepared reproduction comes only from the host and missing owners never fall back', async t => {
  const { repair, request, list, events, starts, reads } = await setup(t);
  Object.assign(repair, { reproduction: 'Run calculator subtraction' });
  const selection = (await list())[0]?.selection;
  const complete = { ...bugInput, acceptanceCriteria: ['Returns two'] };
  await events(await request('conversations/repairs', { selection, bugInput: complete, idempotencyKey: 'complete' }));
  assert.deepEqual(starts[0]?.body, {
    profileId: 'python',
    idempotencyKey: 'complete',
    source: { kind: 'bug', repositoryId: 'calc', checkSetId: 'unit', bugInput: { ...complete, reproduction: 'Run calculator subtraction' } },
  });
  assert.equal((await request('conversations/repairs/exp1', undefined, 'foreign')).status, 409);
  assert.equal((await request('conversations/repairs/missing')).status, 409);
  assert.deepEqual(reads, []);
});

test('legacy repair admission without a selection still accepts an omitted key', async t => {
  const { request, resolvedRoots } = await setup(t);
  const response = await request('conversations/repairs', { source: { kind: 'bug', repositoryId: 'calc', checkSetId: 'unit', bugInput } });
  assert.equal(response.status, 202);
  assert.deepEqual(resolvedRoots, []);
});

test('selected structured repairs require a valid key before resolving or copying a target', async t => {
  const { list, request, starts, resolvedRoots } = await setup(t);
  const selection = (await list())[1]?.selection;
  assert.ok(selection);
  resolvedRoots.length = 0;
  for (const idempotencyKey of [undefined, undefined, '', null, 'bad key', 42]) {
    const response = await request('conversations/repairs', { selection, bugInput, idempotencyKey });
    assert.equal(response.status, 400);
  }
  assert.deepEqual(resolvedRoots, []);
  assert.deepEqual(starts, []);
});

test('pending repair returns its receipt but blocks another key', async t => {
  const { list, request, hold, starts, events } = await setup(t, 'held');
  const [, demo] = await list();
  const post = (idempotencyKey: string) => request('conversations/repairs', { selection: demo?.selection, bugInput, idempotencyKey });
  const first = await post('held');
  try {
    const replay = await post('held');
    assert.equal(replay.status, 202);
    assert.deepEqual(await replay.json(), await first.clone().json());
    assert.equal((await post('fresh')).status, 409);
  } finally {
    hold.resolve(undefined);
  }
  await events(first);
  assert.equal(starts.length, 1);
});

test('settled structured retries reuse one calculator activity and reject key conflicts', async t => {
  const { list, request, events, starts, expire } = await setup(t);
  const [local, demo] = await list();
  const body = { selection: demo?.selection, bugInput, idempotencyKey: 'same' };
  const post = (input = body) => request('conversations/repairs', input);
  const [first, concurrent] = await Promise.all([post().then(events), post().then(events)]);
  assert.equal(concurrent, first);
  expire();
  const reordered = { idempotencyKey: body.idempotencyKey, bugInput: { expectedBehavior: 'two', goal: 'Fix subtraction', observedBehavior: 'eight' }, selection: body.selection };
  assert.equal(await events(await post(reordered)), first);
  assert.equal(await events(await post()), first);
  assert.equal((await post({ ...body, selection: local?.selection })).status, 409);
  assert.equal((await post({ ...body, bugInput: { ...bugInput, goal: 'Different' } })).status, 409);
  assert.equal(starts.length, 1);
});

for (const mode of ['lost', 'revoked', 'offline', 'malformed']) {
  test('question session admission with ' + mode + ' owner', async t => {
    const { list, request, starts, caps } = await setup(t, mode);
    const selection = (await list())[0]?.selection;
    const ask = () => request('conversations/questions', { selection, question: 'Why?' });
    const { result } = (await (await ask()).json()) as { result: { activityId: string; sessionId: string } };
    assert.match(await (await request('activity/' + result.activityId)).text(), /failed/u);
    assert.equal(starts.length, 1);
    if (mode === 'lost') {
      assert.equal((await request('conversations/questions/' + result.sessionId)).status, 409);
      assert.equal((await ask()).status, 409);
      assert.equal(starts.length, 1);
    } else {
      const refresh = await request('conversations/questions/' + result.sessionId);
      assert.match(await refresh.text(), /"status":"refused"/);
      if (mode === 'revoked') caps.repositoryIds.push('other', 'billing');
      assert.equal((await ask()).status, 202);
    }
  });
}

test('foreign owner state cannot complete an activity or authorize continuation', async t => {
  const { list, request, starts } = await setup(t, 'foreign');
  const selection = (await list())[0]?.selection;
  const response = await request('conversations/repairs', { selection, bugInput, idempotencyKey: 'one' });
  const { result } = (await response.json()) as { result: { activityId: string } };
  const stream = await (await request('activity/' + result.activityId)).text();
  assert.doesNotMatch(stream, /other|completed/u);
  assert.match(stream, /INVALID_EXPERIMENT_RESPONSE/u);
  assert.equal((await request('conversations/repairs/exp1')).status, 502);
  const resume = await request('conversations/repairs/exp1/continue', { kind: 'resume', expectedTaskVersion: 1, expectedControlVersion: 0, idempotencyKey: 'k2' });
  assert.equal(resume.status, 502);
  assert.equal(starts.length, 2);
});

test('confirmed profile refusal releases the reservation for a corrected repair', async t => {
  const { list, request, events, starts } = await setup(t, 'profile');
  const [local] = await list();
  const post = (idempotencyKey: string) => request('conversations/repairs', { selection: local?.selection, bugInput, idempotencyKey });
  const { result } = (await (await post('wrong')).json()) as { result: { activityId: string } };
  assert.match(await (await request('activity/' + result.activityId)).text(), /PROFILE_MISMATCH/);
  await events(await post('corrected'));
  assert.equal(starts.length, 2);
});

for (const route of ['repairs', 'intake'])
  for (const mode of ['held', 'accepted', 'lostRepair', 'profile', 'badCopy']) {
    test(route + ' calculator copy lifetime on ' + mode, async t => {
      const { list, request, starts, close, hold, resolvedRoots } = await setup(t, mode);
      const selection = (await list())[1]?.selection;
      const response = await request('conversations/' + route, { selection, idempotencyKey: 'one', ...(route === 'repairs' ? { bugInput } : { version: 1, mode: 'repair', text: positive }) });
      if (mode === 'badCopy') {
        if (route === 'repairs') assert.equal(response.status, 409);
        else assert.match(await response.text(), /"state":"manual"/);
        const copy = resolvedRoots.find(dir => dir.includes('studio-C01-'));
        assert.ok(copy);
        assert.equal(existsSync(copy), false);
        assert.equal(starts.length, 0);
        return;
      }
      assert.equal(response.status, 202);
      const { result } = (await response.json()) as { result: { activityId: string } };
      if (mode !== 'held') {
        const events = await (await request('activity/' + result.activityId)).text();
        assert.match(events, mode === 'profile' ? /PROFILE_MISMATCH/ : mode === 'accepted' ? /completed/ : /status_unknown/);
      }
      assert.equal(starts.length, 1);
      const dir = starts[0]?.root;
      assert.ok(dir);
      await close();
      if (mode === 'profile') assert.equal(existsSync(dir), false);
      else assert.equal(readFileSync(join(dir, 'calculator.py'), 'utf8'), buggy);
      hold.resolve(undefined);
    });
  }
for (const independent of ['questions', 'intake'])
  test('lost selected session allows independent ' + independent, async t => {
    const { list, request, starts, events } = await setup(t, 'lost');
    const selection = (await list())[0]?.selection;
    const ask = (question: string) => request('conversations/questions', { question });
    const { result } = (await (await request('conversations/questions', { selection, question: 'Why now?', idempotencyKey: 'pending' })).json()) as { result: { activityId: string } };
    assert.match(await (await request('activity/' + result.activityId)).text(), /failed/);
    assert.equal((await ask('Why  now?')).status, 409);
    assert.equal((await request('conversations/questions', { question: 'Changed?', idempotencyKey: 'pending' })).status, 409);
    assert.equal((await request('conversations/intake', { selection, version: 1, mode: 'auto', text: 'Why now?', idempotencyKey: 'fresh' })).status, 409);
    await events(
      independent === 'questions' ? await ask('What is the default?') : await request('conversations/intake', { selection, version: 1, mode: 'auto', text: positive, idempotencyKey: 'new' }),
    );
    assert.equal(starts.length, independent === 'questions' ? 3 : 2);
    assert.equal((await ask('Why now?')).status, 409);
  });

test('lost Auto session protects the owner key and client key across question routes', async t => {
  const { list, request, starts } = await setup(t, 'lost', clear);
  const selection = (await list())[0]?.selection;
  const auto = { selection, version: 1, mode: 'auto', text: 'Why now?', idempotencyKey: 'client' };
  const { result } = (await (await request('conversations/intake', auto)).json()) as { result: { activityId: string } };
  assert.match(await (await request('activity/' + result.activityId)).text(), /failed/);
  const owner = 'auto-' + result.activityId;
  for (const idempotencyKey of ['client', owner]) {
    assert.equal((await request('conversations/questions', { selection, question: 'Changed?', idempotencyKey })).status, 409);
  }
  assert.equal((await request('conversations/intake', { ...auto, text: 'Changed?', idempotencyKey: owner })).status, 409);
  assert.equal((await request('conversations/questions', { selection, question: 'Why  now?' })).status, 409);
  assert.equal(starts.length, 1);
  assert.equal((await request('conversations/questions', { selection, question: 'Independent?' })).status, 202);
});

test('question capacity evicts a settled session and protects unresolved and in-flight starts', async t => {
  const { list, request, starts, events, hold } = await setup(t, 'lost', clear);
  const selection = (await list())[0]?.selection;
  const ask = (i: number) => request('conversations/questions', { selection, question: 'Why ' + i + '?', idempotencyKey: i === 254 ? 'held' : 'key-' + i });
  await events(await request('conversations/questions', { question: 'Settled?' }));
  for (let i = 0; i < 254; i++) {
    const { result } = (await (await ask(i)).json()) as { result: { activityId: string } };
    assert.match(await (await request('activity/' + result.activityId)).text(), /failed/);
  }
  assert.equal((await ask(254)).status, 202);
  const pair = await Promise.all([ask(255), ask(256)]);
  assert.deepEqual(pair.map(r => r.status).sort(), [202, 503]);
  hold.resolve(undefined);
  assert.equal((await ask(0)).status, 409);
  assert.equal((await ask(257)).status, 503);
  const auto = await request('conversations/intake', { selection, version: 1, mode: 'auto', text: 'Different?', idempotencyKey: 'extra' });
  assert.match(await auto.text(), /"state":"manual"/);
  assert.equal(starts.length, 258);
});

test('lost Auto task blocks manual retries through contradictory refresh errors until confirmed expiry', async t => {
  const { list, request, starts, refresh, events } = await setup(t, 'lostTask', clear);
  const selection = (await list())[0]?.selection;
  const text = 'Why now?';
  const { result } = (await (await request('conversations/intake', { selection, version: 1, mode: 'auto', text, idempotencyKey: 'client' })).json()) as {
    result: { activityId: string; sessionId: string };
  };
  assert.match(await (await request('activity/' + result.activityId)).text(), /failed/);
  const retry = () => request('conversations/questions', { selection, question: text });
  const read = () => request('conversations/questions/' + result.sessionId);
  assert.equal((await retry()).status, 409);
  for (const [status, error] of [
    [503, 'SESSION_NOT_FOUND'],
    [410, 'UPSTREAM_ERROR'],
    [409, 'SESSION_CLOSED'],
    [404, 'NOT_FOUND'],
    [200, 'SESSION_EXPIRED'],
  ] as const) {
    Object.assign(refresh, { status, error });
    assert.equal((await read()).status, 502);
    assert.equal((await retry()).status, 409);
    for (const idempotencyKey of ['client', 'auto-' + result.activityId]) assert.equal((await request('conversations/questions', { selection, question: 'Changed?', idempotencyKey })).status, 409);
    assert.equal(starts.length, 2);
  }
  Object.assign(refresh, { status: 404, error: 'SESSION_NOT_FOUND' });
  assert.match(await (await read()).text(), /"expired":true/);
  await events(await retry());
  assert.equal(starts.length, 4);
});

for (const room of [false, true])
  test('legacy retry reserves its owner alias with room=' + room, async t => {
    const { list, request, starts, hold } = await setup(t, 'lost', clear);
    const selection = (await list())[0]?.selection;
    const body = { question: 'Legacy?', idempotencyKey: 'recover' };
    const { result } = (await (await request('conversations/questions', body)).json()) as { result: { sessionId: string; activityId: string } };
    assert.match(await (await request('activity/' + result.activityId)).text(), /REFUSED/);
    const ask = (i: number) => request('conversations/questions', { selection, question: 'Why ' + i + '?' });
    for (let i = 0; i < (room ? 254 : 255); i++) {
      const { result: slot } = (await (await ask(i)).json()) as { result: { activityId: string } };
      assert.match(await (await request('activity/' + slot.activityId)).text(), /failed/);
    }
    const retry = () => request('conversations/questions', { ...body, sessionId: result.sessionId });
    const before = starts.length;
    const res = await retry();
    if (!room) {
      assert.equal(res.status, 503);
      assert.equal((await retry()).status, 503);
      assert.equal(starts.length, before);
      return;
    }
    assert.equal(res.status, 202);
    assert.equal((await ask(300)).status, 503);
    assert.equal((await retry()).status, 409);
    hold.resolve(undefined);
    const recovered = (await res.json()) as { result: { activityId: string } };
    assert.match(await (await request('activity/' + recovered.result.activityId)).text(), /completed/);
    for (const id of [result.sessionId, 's']) assert.equal((await request('conversations/questions/' + id)).status, 200);
    assert.equal((await ask(0)).status, 409);
  });
