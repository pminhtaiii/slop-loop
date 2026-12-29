import { test } from 'node:test';
import assert from 'node:assert/strict';
import { instruction, routingFixture, scores } from './task-routing.fixture.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';

test('Auto asks one combined Decision 2 question set and previews the local source without writes', async t => {
  const f = await routingFixture();
  t.after(f.close);
  const result = await f.route();
  assert.equal(f.calls.length, 1);
  const [body] = f.calls;
  assert.ok(body);
  const request: unknown = JSON.parse(body);
  assert.ok(isObj(request) && Array.isArray(request.questions));
  assert.deepEqual(
    request.questions.map(q => q.id),
    ['choice', 'inScope', 'complete', 'source'],
  );
  assert.equal(request.input, instruction);
  assert.equal(request.model, 'gemini-decision-2');
  assert.ok(!body.includes('branch-specific') && !body.includes(f.selection));
  assert.ok(isObj(result.localStart));
  assert.equal(result.localStart.status, 'preview');
  assert.equal(result.localStart.source, 'main');
  assert.equal(result.localStart.commit, f.git('rev-parse', 'main'));
  assert.equal(f.git('for-each-ref', 'refs/studio', 'refs/heads/studio'), '');
});
test('cancelling an Auto suggestion invalidates its signed preview before setup', async t => {
  const f = await routingFixture();
  t.after(f.close);
  const { localStart } = await f.route();
  assert.ok(isObj(localStart));
  const cancelled = await f.post('intake', { action: 'cancel', idempotencyKey: 'check' });
  assert.equal(cancelled.state, 'cancelled');
  assert.equal(cancelled.localStart, undefined);
  const start = await f.post('projects/task', { selection: f.selection, instruction, requestId: 'check', source: 'main', approval: localStart.approval });
  assert.equal(start.status, 'changed');
  assert.equal(f.git('for-each-ref', 'refs/studio', 'refs/heads/studio'), '');
});

test('one provider reservation overlaps inspection in either completion order', async t => {
  for (const first of ['git', 'decision']) {
    const git = Promise.withResolvers<undefined>(),
      provider = Promise.withResolvers<undefined>(),
      recorded = Promise.withResolvers<undefined>();
    const order: string[] = [];
    const f = await routingFixture(
      {
        async complete() {
          provider.resolve(undefined);
          if (first === 'git') await git.promise;
          return scores('main');
        },
        record() {
          order.push('decision');
          recorded.resolve(undefined);
        },
      },
      async () => {
        if (first === 'decision') await recorded.promise;
        else await provider.promise;
        order.push('git');
        git.resolve(undefined);
      },
    );
    t.after(f.close);
    const response = await f.route();
    assert.ok(isObj(response.localStart) && response.localStart.status === 'preview');
    assert.equal(f.calls.length, 1);
    assert.deepEqual(order, first === 'git' ? ['git', 'decision'] : ['decision', 'git']);
  }
});

test('explicit prompts select the reviewed commit and capture, while an unspecified dirty start always asks', async t => {
  let source = 'unspecified';
  const f = await routingFixture({ complete: async () => scores(source, 1) });
  t.after(f.close);
  f.save('main.py', 'work-in-progress');
  const before = f.state();
  const prompt = 'Fix payment validation. It accepts invalid cards but should reject them.';
  assert.deepEqual((await f.route(prompt)).localStart, { status: 'choose', choices: ['main', 'working'] });
  for (const [choice, phrase, branch, bytes] of [
    ['current', 'from my current branch', 'feature', 'branch-specific'],
    ['working', 'and include my current work', 'feature', 'work-in-progress'],
    ['main', 'from main', 'main', f.git('show', 'main:main.py')],
  ] as const) {
    source = choice;
    const text = prompt + ' ' + phrase;
    const { localStart } = await f.route(text, choice);
    assert.ok(isObj(localStart) && localStart.source === choice);
    const expected = f.git('rev-parse', branch);
    assert.equal(localStart.commit, expected);
    const result = await f.post('projects/task', { selection: f.selection, instruction: text, requestId: choice, source, approval: localStart.approval });
    assert.equal(result.status, 'isolated');
    assert.equal(f.git('rev-parse', String(result.branch)), expected);
    assert.equal(f.git('show', 'refs/studio/' + String(result.taskId) + '/baseline:main.py'), bytes);
  }
  assert.deepEqual(f.state(), before);
});

test('manual confirmation is required for uncertain sources and unsafe or contradictory instructions', async t => {
  let response: unknown;
  const f = await routingFixture({ complete: async () => response });
  t.after(f.close);
  let n = 0;
  async function manual(answer: unknown, prompt = instruction) {
    response = answer;
    const result = await f.route(prompt, 'manual-' + n++);
    assert.deepEqual(result.localStart, { status: 'manual' }, prompt);
  }
  for (const distribution of [
    { main: 0.9, current: 0.5, working: 0, unspecified: 0 },
    { main: 0.5, current: 0.5, working: 0, unspecified: 0 },
    { main: 0.1, current: 0.9, working: 0, unspecified: 0 },
    { main: Infinity, current: 0, working: 0, unspecified: 0 },
    { main: NaN, current: 0, working: 0, unspecified: 0 },
    { main: 0.9, current: 0.1, working: 0 },
  ])
    await manual({ ...scores('main'), source: { answer: 'main', probabilities: distribution } });
  await manual(scores('main', 0.8999));
  await manual({ ...scores('main'), complete: { answer: false, probability: 1 } });
  await manual({ ...scores('main'), inScope: { answer: false, probability: 1 } });
  await manual({ ...scores('main'), choice: { answer: 'other', probabilities: { other: 1, repair: 0, question: 0 } } });
  await manual(scores('main'), 'Fix payment validation but do not use main');
  await manual(scores('main'), 'Fix payment validation from main and include my current work');
  await manual(scores('main'), 'Fix payment validation from main.py');
  await manual(scores('unspecified'), 'Fix the payment failure from my release branch');
  await manual(scores('working'), 'Fix payment validation from main');
  assert.equal(f.git('for-each-ref', 'refs/studio', 'refs/heads/studio'), '');
});

test('Auto shares admission and reservations with questions and never treats refusal as a source choice', async t => {
  const events: number[] = [];
  const f = await routingFixture({
    permitsText: text => !text.includes('private'),
    timeoutMs: 20,
    maxCalls: 1,
    complete: async (_body, signal) => new Promise(resolve => signal.addEventListener('abort', () => resolve(scores('main')), { once: true })),
    record: event => events.push(event.calls),
  });
  t.after(f.close);
  assert.deepEqual((await f.route(instruction + ' private')).localStart, { status: 'manual' });
  assert.equal(f.calls.length, 0);
  assert.deepEqual((await f.route(instruction, 'timeout')).localStart, { status: 'manual' });
  assert.deepEqual((await f.route(instruction, 'budget')).localStart, { status: 'manual' });
  assert.equal((await f.route('What causes this issue?', 'question')).state, 'manual');
  assert.equal(f.calls.length, 1);
  assert.deepEqual(events, [1]);
  assert.equal(f.git('for-each-ref', 'refs/studio', 'refs/heads/studio'), '');
});

test('cancelling or superseding a pending prompt discards late decisions and file drift invalidates approval', async t => {
  let started = Promise.withResolvers<undefined>();
  const f = await routingFixture({
    complete: async (body, signal) => {
      if (body.includes('Fix pending charges')) {
        started.resolve(undefined);
        await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
      }
      return scores('main');
    },
  });
  t.after(f.close);
  const first = f.route('Fix pending charges from main', 'old');
  await started.promise;
  await f.post('intake', { action: 'cancel', idempotencyKey: 'old' });
  assert.equal((await first).state, 'cancelled');
  started = Promise.withResolvers<undefined>();
  const second = f.route('Fix pending charges from main', 'replace');
  await started.promise;
  const { localStart } = await f.route();
  assert.ok(isObj(localStart) && localStart.status === 'preview' && typeof localStart.approval === 'string');
  const stale = await second;
  assert.equal(stale.state, 'cancelled');
  assert.equal(stale.localStart, undefined);
  f.save('main.py', 'changed after preview');
  const response = await f.post('projects/task', { selection: f.selection, instruction, requestId: 'check', source: 'main', approval: localStart.approval });
  assert.equal(response.status, 'changed');
  assert.equal(f.git('for-each-ref', 'refs/studio', 'refs/heads/studio'), '');
});
test('replacing a manually confirmed Auto selection revokes the previous source approval', async t => {
  const f = await routingFixture({ complete: async () => scores('main', 0.5) });
  t.after(f.close);
  assert.deepEqual((await f.route()).localStart, { status: 'manual' });
  const fields = { selection: f.selection, instruction, requestId: 'check', source: 'main' };
  const preview = await f.post('projects/task', fields);
  assert.equal(preview.status, 'preview');
  assert.deepEqual((await f.route(instruction, 'new-request')).localStart, { status: 'manual' });
  const stale = await f.post('projects/task', { ...fields, approval: preview.approval });
  assert.equal(stale.status, 'changed');
  assert.equal(f.git('for-each-ref', 'refs/studio', 'refs/heads/studio'), '');
});

test('Auto requires an exact source phrase and refuses revision suffixes even at full confidence', async t => {
  let answer = 'main';
  const f = await routingFixture({ complete: async () => scores(answer, 1) });
  t.after(f.close);
  let request = 0;
  const propose = async (phrase: string) => (await f.route('Fix payment validation ' + phrase + ' It accepts invalid cards but should reject them.', 'revision-' + request++)).localStart;
  for (const phrase of [
    'from main~2',
    'from main^',
    'from main@{yesterday}',
    'from main:topic',
    'using main.py',
    'from main,topic',
    'not from main',
    'never use main',
    'no changes from main',
    'do not start from main',
  ]) {
    assert.deepEqual(await propose(phrase), { status: 'manual' }, phrase);
  }
  for (const [source, phrase] of [
    ['main', 'from main'],
    ['current', 'from my current branch'],
    ['working', 'and include my current work'],
  ] as const) {
    answer = source;
    assert.deepEqual(await propose(phrase + '~2'), { status: 'manual' });
    const result = await propose(phrase + ',');
    assert.ok(isObj(result) && result.status === 'preview' && result.source === source);
  }
  assert.equal(f.git('for-each-ref', 'refs/studio', 'refs/heads/studio'), '');
});
