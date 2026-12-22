import assert from 'node:assert/strict';
import test from 'node:test';
import { createIssueReader } from '../../../src/runtime/issue-pilot-import.ts';
import { createPilot } from '../../../src/runtime/issue-pilot-live.ts';
import { pilotQuestion } from '../../../src/runtime/issue-pilot-routing.ts';
import { issueFixture } from './issue-pilot-fixture.ts';
import { reply, setup } from './issue-replay-fixture.ts';

test('a resolved discussion requests a cited call trace only after exact question disclosure', async t => {
  const f = issueFixture();
  t.after(f.close);
  f.issue.body = 'Checkout looks off.';
  f.comments.splice(0, f.comments.length, 'Please explain how the store calculates the total with SAVE10.');
  const raw = [f.issue.title, f.issue.body, ...f.comments].join('\n');
  const inspected: string[] = [];
  const requests: string[] = [];
  const pilot = createPilot({
    ...setup(f, async (url, init) => {
      if (String(url).endsWith('/decisions')) return reply('question');
      requests.push(String(init?.body));
      return Response.json({ totalTokens: 100 });
    }),
    permitsText: text => {
      inspected.push(text);
      return text === raw || text.startsWith('{');
    },
  });
  t.after(pilot.close);
  const signal = new AbortController().signal;
  const read = await createIssueReader(pilot.issues)(f.url, signal);
  assert.equal(read.status, 'ready');
  const result = await pilot.issues.continueIssue?.(read.report, { kind: 'start', key: 'resolved' }, signal);
  assert.match(JSON.stringify(result), /Question disclosure denied/);
  assert.ok(inspected.includes(raw));
  const augmented = inspected.find(text => text.startsWith(raw + '\n')) ?? '';
  assert.match(augmented, /execution order/);
  assert.match(augmented, /cite.*definition.*call site/i);
  assert.match(augmented, /\bprice\b/);
  assert.doesNotMatch(augmented, /test_quote|__init__|return |def /);
  assert.doesNotMatch(augmented, /\.py|twice|810|900/);
  assert.equal(requests.length, 0);
});

test('the pinned helper inventory retrieves the nested definition for the real question owner', async t => {
  const f = issueFixture();
  t.after(f.close);
  f.issue.title = 'Order total';
  f.issue.body = 'How does the store calculate an order total with the SAVE10 code?';
  f.comments.length = 0;
  const raw = [f.issue.title, f.issue.body].join('\n');
  assert.equal(pilotQuestion(raw, f.source, '0'.repeat(64)), undefined);
  let generation = '';
  const pilot = createPilot({
    ...setup(f, async (url, init) => {
      if (String(url).endsWith('/decisions')) return reply('question');
      if (String(url).endsWith(':countTokens')) return Response.json({ totalTokens: 100 });
      generation = String(init?.body);
      const decision = generation.includes('Resolve only the current question') ? { kind: 'unchanged' } : { kind: 'insufficient', explanation: 'Controlled retrieval check.' };
      return Response.json({
        modelVersion: 'gemini-3.5-flash-lite',
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 5, totalTokenCount: 105 },
        candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text: JSON.stringify(decision) }] } }],
      });
    }),
  });
  t.after(pilot.close);
  const signal = new AbortController().signal;
  const read = await createIssueReader(pilot.issues)(f.url, signal);
  assert.equal(read.status, 'ready');
  await pilot.issues.continueIssue?.(read.report, { kind: 'start', key: 'pricing' }, signal);
  assert.ok(generation.includes('def price(items, code=None)'), JSON.stringify({ calls: pilot.budget.snapshot().calls, paths: generation.match(/\w+\.py/g) }));
  assert.ok(generation.includes('apply_discount(sum(items), code)'));
  assert.ok(generation.includes('apply_discount(price(items, code), code)'));
  assert.ok(generation.includes('cents * 90 // 100'));
});

test('Decision 2 can use consistent comments to clarify a question without granting repair authority', async t => {
  const f = issueFixture();
  t.after(f.close);
  f.issue.body = 'Checkout looks off.';
  f.comments.splice(0, f.comments.length, 'Please explain how the total is calculated.');
  let decision = '';
  const pilot = createPilot({
    ...setup(f, async (_, init) => {
      decision = String(init?.body);
      return reply('question');
    }),
    permitsText: text => text.startsWith('{'),
  });
  t.after(pilot.close);
  const signal = new AbortController().signal;
  const read = await createIssueReader(pilot.issues)(f.url, signal);
  assert.equal(read.status, 'ready');
  const start = (key: string) => pilot.issues.continueIssue?.(read.report, { kind: 'start', key }, signal);
  assert.match(JSON.stringify(await start('resolved')), /Question disclosure denied/);
  const { input, questions } = JSON.parse(decision);
  assert.deepEqual(JSON.parse(input).comments, f.comments);
  assert.match(questions.choice.instructions, /consistent comments.*clarify/i);
  assert.match(questions.choice.instructions, /repair.*original report/i);
  assert.match(questions.complete.instructions, /comments.*information need/i);
  assert.equal(pilot.budget.snapshot().calls, 1);

  f.issue.body = 'How does the store calculate an order total with the SAVE10 code?';
  f.comments.length = 0;
  const pricing = await createIssueReader(pilot.issues)(f.url, signal);
  assert.equal(pricing.status, 'ready');
  await pilot.issues.continueIssue?.(pricing.report, { kind: 'start', key: 'pricing' }, signal);
  const plain = JSON.parse(decision);
  assert.deepEqual(JSON.parse(plain.input).comments, []);
  assert.doesNotMatch(plain.questions.choice.instructions, /consistent comments/i);
  assert.doesNotMatch(plain.questions.inScope.instructions, /comments/i);
  assert.doesNotMatch(plain.questions.complete.instructions, /comments/i);
  assert.equal(pilot.budget.snapshot().calls, 2);
});
