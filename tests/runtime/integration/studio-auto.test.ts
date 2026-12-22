import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { autoFixture, question, clear, token } from './studio-auto-fixture.ts';
async function setup(t: TestContext) {
  const f = await autoFixture();
  t.after(() => f.ui.close());
  return f;
}
async function read(response: Response) {
  assert.equal(response.status, 202);
  return ((await response.json()) as { result: { activityId: string; state: string; sessionId?: string } }).result;
}
test('one Decision 2 request starts the original question on the selected repository and replays citations', async t => {
  const { submit, request, calls, posts, options, records } = await setup(t);
  const a = await read(await submit());
  assert.equal(a.state, 'started');
  const events = () => request('activity/' + a.activityId).then(r => r.text());
  const stream = await events();
  assert.match(stream, /answered/u);
  assert.equal(await events(), stream);
  assert.ok(a.sessionId && stream.includes(a.sessionId));
  assert.equal((await request('conversations/questions/s1')).status, 403);
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0] ?? ''), {
    model: 'gemini-decision-2',
    input: question,
    questions: [
      {
        id: 'choice',
        question:
          'Which single workflow is requested? Requests for explanation, location or diagnosis are questions even when describing a bug. Repair requires an explicit instruction to fix a bug. Choose other for mixed, withdrawn, ambiguous or unrelated requests.',
        choices: ['question', 'repair', 'other'],
      },
      {
        id: 'inScope',
        question:
          'The user is in a coding workspace with a repository selected. Treat questions about functions, errors, behavior, architecture, configuration, tests and tooling as referring to this repository by default, even without a file or project name. Is this solely a request to understand that code or explicitly repair a bug in it? Exclude unrelated, mixed, negated and withdrawn requests.',
      },
      {
        id: 'complete',
        question:
          'For a question, can investigation BEGIN in the selected repository? A clear topic and information need suffice. Repository-wide overviews count. Do not require filenames, code snippets, a known answer or reproduction steps. Unresolved references without a subject are incomplete. For repair require a goal, observed behavior and expected behavior.',
      },
    ],
  });
  assert.deepEqual(records, [
    { correlation: a.activityId, calls: 1, tokens: Buffer.byteLength(calls[0] ?? '') + 1536, durationMs: (records[0] as { durationMs: number }).durationMs, outcome: 'received' },
  ]);
  assert.equal(options.groq, 0);
  assert.deepEqual(
    posts.map(p => p.body),
    [{}, { expectedSessionVersion: 1, repositoryId: 'billing', question }],
  );
  assert.equal(posts[1]?.key, 'auto-' + a.activityId + '-t');
  const snap = await request('conversations/questions/' + a.sessionId);
  assert.match(await snap.text(), /calculator.py/u);
});

for (const text of ['Which files change the order status?', 'Does the API use Redis or an in-memory cache?']) {
  test('Auto accepts a read-only question at 70% completeness: ' + text, async t => {
    const { input, submit, options, posts, request } = await setup(t);
    options.decide = async () => ({ ...clear, complete: { answer: true, probability: 0.7 } });
    const result = await read(await submit({ ...input, text }));
    assert.equal(result.state, 'started');
    assert.match(await (await request('activity/' + result.activityId)).text(), /answered/u);
    assert.deepEqual(posts[1]?.body, { expectedSessionVersion: 1, repositoryId: 'billing', question: text });
    assert.equal(options.groq, 0);
  });
}

test('telemetry failure preserves a valid provider decision', async t => {
  const { provider, submit, request } = await setup(t);
  Object.assign(provider, {
    record: () => {
      throw new Error('telemetry unavailable');
    },
  });
  const a = await read(await submit());
  assert.match(await (await request('activity/' + a.activityId)).text(), /answered/u);
});

test('mixed commands stay manual even with a confident question decision', async t => {
  const { input, submit, options, posts } = await setup(t);
  const mixed = [
    'Does it retry or delete the order?',
    'Which files change the status? Change them back.',
    'Explain authentication or deploy it',
    'Do a rollback or deploy it?',
    'Does billing use cents or please update the rounding logic?',
    'Does billing use cents or update the currency?',
  ];
  for (const [index, text] of mixed.entries()) {
    const result = await read(await submit({ ...input, text, idempotencyKey: 'mixed' + index }));
    assert.equal(result.state, 'manual', text);
  }
  assert.deepEqual(posts, []);
  assert.equal(options.groq, 0);
});

test('uncertain, incomplete, mixed, negated and invalid decisions never start an owner', async t => {
  const { input, submit, options, calls, posts } = await setup(t);
  const choice = (question: unknown, repair: number, other: number, answer = 'question') => ({ ...clear, choice: { answer, probabilities: { question, repair, other } } });
  const examples: [string, unknown][] = [
    ['Why?', choice(0.899, 0.101, 0)],
    ['Where?', { ...clear, inScope: { answer: true, probability: 0.899 } }],
    ['What?', { ...clear, complete: { answer: true, probability: 0.699 } }],
    ['Tie', choice(0.5, 0.5, 0)],
    ['Deploy', choice(0, 0, 1, 'other')],
    ['Repair it', choice(0, 1, 0, 'repair')],
    ['Mixed', choice(0, 1, 0)],
    ['Wrong scope', { ...clear, inScope: { answer: false, probability: 1 } }],
    ['Missing', { ...clear, complete: { answer: false, probability: 1 } }],
    ['Not a number', choice('1', 0, 0)],
    ['Infinity', choice(Infinity, 0, 0)],
    ['Extra', { ...clear, extra: true }],
    ['Negative', choice(1, -1, 1)],
    ['Bad sum', choice(0.95, 0.15, 0)],
    ['Bad type', { ...clear, complete: { answer: 'true', probability: 1 } }],
    ['Bad scope', { ...clear, inScope: { answer: true, probability: 1.01 } }],
    ['Why is it wrong and also fix it?', clear],
    ['Do not repair it', clear],
    ['Fix subtraction', clear],
    ['Please explain then change subtraction', clear],
    ['Invalid', null],
  ];
  for (const [text, decision] of examples) {
    options.decide = async () => decision;
    assert.equal((await read(await submit({ ...input, text, idempotencyKey: 'case' + calls.length }))).state, 'manual', text);
  }
  assert.equal(calls.length, examples.length);
  assert.deepEqual(posts, []);
  assert.equal(options.groq, 0);
});
test('rejects protected text and unauthorized requests before metering, retains charges after timeout', async t => {
  const { submit, input, calls, records, options, provider, posts } = await setup(t);
  for (const text of [token, '', 'secret=sentinel', 'C:/private', 'å'.repeat(2049), 'Bearer sentinel', 'api_key=sentinel', 'stderr: sentinel'])
    assert.equal((await submit({ ...input, text })).status, 400);
  for (const h of ['origin', 'x-operator-token']) assert.ok((await submit(input, { [h]: 'https://foreign.invalid' })).status >= 400);
  assert.equal((await read(await submit(input, { 'x-studio-caller': 'foreign' }))).state, 'manual');
  assert.equal(calls.length, 0);
  provider.allowed = false;
  const send = async (idempotencyKey: string) => assert.equal((await read(await submit({ ...input, idempotencyKey }))).state, 'manual');
  await send('disabled');
  provider.allowed = true;
  provider.maxTokens = 1;
  await send('tokens');
  assert.equal(records.length, 0);
  provider.maxTokens = 10000;
  provider.timeoutMs = 15;
  provider.maxCalls = 1;
  options.decide = signal => new Promise(resolve => signal.addEventListener('abort', () => resolve(clear)));
  await send('timeout');
  await send('quota');
  assert.equal(calls.length, 1);
  assert.deepEqual(posts, []);
  assert.equal(records.length, 1);
  assert.ok(JSON.stringify(records).includes('aborted'));
  assert.doesNotMatch(JSON.stringify([...records, ...calls]), /sentinel|controlled-operator|billing|Billing|revision|selection/u);
});
test('a held decision reserves capacity, fences stale targets, cancel and mode conflicts', async t => {
  const { submit, options, input, target, calls, posts } = await setup(t);
  for (const action of ['cancel', 'change']) {
    const entered = Promise.withResolvers<undefined>(),
      release = Promise.withResolvers<undefined>();
    options.decide = async () => {
      entered.resolve(undefined);
      await release.promise;
      return clear;
    };
    const body = { ...input, idempotencyKey: action };
    const pending = submit(body);
    await entered.promise;
    const same = await read(await submit(body));
    assert.equal(same.state, 'extracting');
    for (const change of [{ text: 'Why?' }, { mode: 'repair' }, { selection: 'foreign' }]) assert.equal((await submit({ ...body, ...change })).status, 409);
    assert.equal((await read(await submit({ ...body, idempotencyKey: action + 'other' }))).state, 'manual');
    if (action === 'cancel') await submit({ idempotencyKey: action, action });
    else target.revision = 'two';
    release.resolve(undefined);
    const result = await read(await pending);
    assert.equal(result.activityId, same.activityId);
    assert.equal(result.state, action === 'cancel' ? 'cancelled' : 'manual');
  }
  assert.equal(calls.length, 2);
  assert.equal(posts.length, 0);
});

test('mixed repairs offer only explicit Fix bug, even with both owners configured', async t => {
  const { submit, input, posts, calls, options } = await setup(t);
  options.decide = async () => ({ ...clear, choice: { answer: 'repair', probabilities: { question: 0, repair: 1, other: 0 } } });
  const response = await submit({ ...input, text: 'Fix subtraction then review it' });
  assert.match(await response.text(), /"suggestion":"repair"/u);
  assert.equal(calls.length, 1);
  assert.equal(options.groq, 0);
  assert.equal(posts.length, 0);
});
test('ambiguous owner receipts stay locked, scoped and replayable without repeating submission', async t => {
  const { submit, request, input, options, posts, calls } = await setup(t);
  options.lose = true;
  const start = await read(await submit());
  const status = { action: 'status', idempotencyKey: input.idempotencyKey };
  const stream = await (await request('activity/' + start.activityId)).text();
  assert.match(stream, /failed/u);
  assert.doesNotMatch(stream, /controlled-operator|Why does|sentinel/u);
  assert.deepEqual(await read(await submit(status)), start);
  assert.deepEqual(await read(await submit()), start);
  assert.equal((await submit(status, { 'x-studio-caller': 'foreign' })).status, 404);
  const busy = await submit({ ...input, idempotencyKey: 'fresh' });
  assert.equal(busy.status, 409);
  assert.match(await busy.text(), /INTAKE_BUSY/);
  assert.equal((await request('conversations/questions', { selection: input.selection, question })).status, 409);
  const session = 'conversations/questions/' + start.sessionId;
  assert.equal((await request(session, undefined, { 'x-studio-caller': 'foreign' })).status, 403);
  assert.equal((await request(session)).status, 409);
  assert.equal((await request(session + '/tasks/t/turns', { question: 'Again?' })).status, 409);
  assert.equal(posts.length, 2);
  assert.equal(calls.length, 1);
});

test('Auto rechecks its owner key after a concurrent manual admission', async t => {
  const { submit, options, request, input, posts } = await setup(t);
  const entered = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  options.decide = async () => {
    entered.resolve(undefined);
    await release.promise;
    return clear;
  };
  options.lose = true;
  const pending = submit();
  await entered.promise;
  const { activityId } = await read(await submit());
  const manual = await read(await request('conversations/questions', { selection: input.selection, question: 'Different?', idempotencyKey: 'auto-' + activityId }));
  assert.match(await (await request('activity/' + manual.activityId)).text(), /failed/);
  release.resolve(undefined);
  assert.equal((await read(await pending)).state, 'manual');
  assert.equal(posts.length, 2);
});
