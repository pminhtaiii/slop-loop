import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captureQuestionSession } from '../../../src/questions/session-recovery.ts';
import { openSession } from '../../../src/questions/session.ts';
import { createControlledQuestionHostFixture } from '../support/questions/host-fixture.ts';

const control = () => ({ signal: new AbortController().signal, deadlineEpochMs: Date.now() + 30000 });
test('controlled session resolves each original question once before retrieval', async () => {
  const wires: Record<string, unknown>[] = [];
  const queries: string[] = [];
  const f = await createControlledQuestionHostFixture({ onQuery: q => queries.push(q), onWire: wire => wires.push(wire) });
  try {
    const made = openSession({ sessionId: 'memory', pricing: f.host.pricing, run: f.host.run });
    assert.ok(made.ok);
    const session = made.value;
    const question = 'Explain recover';
    const next = 'Explain architecture';
    const first = await session.startTask({ taskId: 'task', binding: f.binding, profile: f.profile, configDigest: f.host.configurationDigest(f.profile), question, constraints: [] }, control());
    assert.ok(first.status === 'completed' && first.result.kind === 'answered', JSON.stringify(first));
    const second = await session.continueTask({ taskId: 'task', turnId: first.turnId, question: next }, control());
    assert.ok(second.status === 'completed' && second.result.kind === 'answered', JSON.stringify(second));
    const trace = wires.map(w => ({
      phase: w['phase'] ?? 'answer',
      question: w['question'],
      conversation: w['conversation'],
      spans: (w['evidence'] as { spans: { path: string }[] } | undefined)?.spans.map(s => s.path),
    }));
    assert.equal(session.snapshot().budget?.consumed.modelCalls, 4);
    assert.equal(session.snapshot().budget?.consumed.billableTokens, 400);
    assert.equal(session.snapshot().budget?.reserved.modelCalls, 0);
    assert.deepEqual(queries, [question, next]);
    assert.deepEqual(
      trace.map(row => row.phase),
      ['rewrite', 'answer', 'rewrite', 'answer'],
    );
    assert.deepEqual(
      trace.map(row => row.question),
      [question, question, next, next],
    );
    assert.deepEqual(trace[3]?.conversation, [
      { role: 'user', text: question },
      { role: 'assistant', outcome: 'answered', text: 'recover returns ready.' },
    ]);
  } finally {
    await f.dispose();
  }
});

test('semantic follow-ups, topic return and clarification use only current evidence after durable recovery', async () => {
  const wires: Record<string, unknown>[] = [];
  const queries: string[] = [];
  const standalone = 'Hàm recover trả về gì?';
  const dependent = 'Hàm đó nhận tham số nào?';
  const topic = 'Mô tả kiến trúc tổng thể';
  const back = 'Quay lại cơ chế đó, khi nào nó chạy?';
  const ambiguous = 'Nó là gì?';
  const clarify = 'Bạn muốn hỏi hàm nào?';
  const response = 'recover';
  const decisions = new Map<string, unknown>([
    [dependent, { kind: 'rewritten', query: 'Hàm recover nhận tham số nào?' }],
    [back, { kind: 'rewritten', query: 'Khi nào recover chạy?' }],
    [ambiguous, { kind: 'clarification', question: clarify, explanation: 'Có nhiều hàm.', unresolvedReferents: ['Nó'] }],
    [response, { kind: 'rewritten', query: 'Hàm recover là gì?' }],
  ]);
  const f = await createControlledQuestionHostFixture({
    onWire: wire => wires.push(wire),
    onQuery: q => queries.push(q),
    rewrite: wire => decisions.get(String(wire['question'])) ?? { kind: 'unchanged' },
  });
  try {
    const options = { sessionId: 'semantic', pricing: f.host.pricing, run: f.host.run };
    const made = openSession(options);
    assert.ok(made.ok);
    const first = await made.value.startTask(
      { taskId: 'task', binding: f.binding, profile: f.profile, configDigest: f.host.configurationDigest(f.profile), question: standalone, constraints: ['Vietnamese'] },
      control(),
    );
    assert.ok(first.status === 'completed' && first.result.kind === 'answered');
    const restored = openSession({ ...options, durability: { restore: captureQuestionSession(made.value), persist: async () => undefined } });
    assert.ok(restored.ok);
    assert.equal(wires.length, 2);
    const session = restored.value;
    let turnId = first.turnId;
    for (const question of [dependent, topic, back]) {
      const result = await session.continueTask({ taskId: 'task', turnId, question }, control());
      assert.ok(result.status === 'completed' && result.result.kind === 'answered', JSON.stringify(result));
      turnId = result.turnId;
      const request = wires.at(-1);
      assert.equal(request?.['question'], question);
      assert.deepEqual(request?.['constraints'], ['Vietnamese']);
      assert.equal(JSON.stringify(request).split(question).length, 2);
      assert.equal(request?.['resolvedQuery'], question === topic ? undefined : queries.at(-1));
    }
    const pending = await session.continueTask({ taskId: 'task', turnId, question: ambiguous }, control());
    assert.ok(pending.status === 'completed' && pending.result.kind === 'awaiting-clarification');
    assert.equal(pending.result.clarification.explanation, 'Có nhiều hàm.');
    assert.deepEqual(pending.result.clarification.unresolvedReferents, ['Nó']);
    assert.equal(pending.retrieval, null);
    assert.equal(queries.length, 4);
    assert.equal(wires.length, 9);
    assert.equal(session.snapshot().budget?.consumed.clarificationRounds, 1);
    const final = await session.continueTask({ taskId: 'task', turnId: pending.turnId, clarificationId: pending.result.clarification.clarificationId, question: response }, control());
    assert.ok(final.status === 'completed' && final.result.kind === 'answered', JSON.stringify(final));
    assert.deepEqual(queries, [standalone, 'Hàm recover nhận tham số nào?', topic, 'Khi nào recover chạy?', 'Hàm recover là gì?']);
    assert.deepEqual((wires.at(-2)?.['conversation'] as unknown[]).at(-1), { role: 'assistant', outcome: 'awaiting-clarification', text: clarify });
    for (const wire of wires.filter(w => w['phase'] === 'rewrite')) {
      for (const field of ['tools', 'observations', 'evidence']) assert.equal(Object.hasOwn(wire, field), false);
      assert.doesNotMatch(JSON.stringify(wire['conversation']), /evidenceId|excerptDigest|def recover/);
    }
    assert.equal(session.snapshot().budget?.consumed.modelCalls, 11);
    assert.equal(session.snapshot().budget?.consumed.billableTokens, 1100);
  } finally {
    await f.dispose();
  }
});

test('invalid, ungrounded and scope-changing decisions settle usage without retrieval or a successful history entry', async () => {
  let decision: unknown = { kind: 'unchanged' };
  const f = await createControlledQuestionHostFixture({ rewrite: () => decision });
  try {
    const made = openSession({ sessionId: 'invalid', pricing: f.host.pricing, run: f.host.run });
    assert.ok(made.ok);
    const first = await made.value.startTask(
      { taskId: 'task', binding: f.binding, profile: f.profile, configDigest: f.host.configurationDigest(f.profile), question: 'Explain recover', constraints: [] },
      control(),
    );
    assert.ok(first.status === 'completed' && first.result.kind === 'answered');
    let turnId = first.turnId;
    const invalid = [
      null,
      { kind: 'answer' },
      { kind: 'unchanged', query: 'ignored' },
      { kind: 'clarification', question: ' ' },
      { kind: 'rewritten', query: ' ' },
      { kind: 'rewritten', query: 'recover with INVENTED_KEY' },
      { kind: 'rewritten', query: 'recover with OTHER_ID' },
      { kind: 'rewritten', query: 'recover without checks' },
      { kind: 'rewritten', query: 'Explain NEW_ID and OTHER_ID without recover' },
      { kind: 'rewritten', query: 'Explain OTHER_ID without recover MARKER_SECRET_LEAK' },
    ];
    const drift = [
      ['Explain helper() in this file', 'Explain recover() in this file'],
      ['Does recover() call it?', 'Does erase() call recover?'],
      ['What does it do?', 'What does recover not do?'],
      ['What does it do?', 'What does recover do with BankAccount?'],
      ['Explain \x60helper\x60 and it', 'Explain recover and it'],
      ['What does it do?', 'What does recover do without tests?'],
    ];
    for (const [question, query] of drift) {
      decision = { kind: 'rewritten', query };
      const next = await made.value.continueTask({ taskId: 'task', turnId, question }, control());
      assert.ok(next.status === 'completed' && next.result.kind === 'failed', JSON.stringify(next));
      turnId = next.turnId;
      assert.equal(next.retrieval, null);
    }
    for (decision of invalid) {
      const next = await made.value.continueTask({ taskId: 'task', turnId, question: 'Explain OTHER_ID without retries' }, control());
      assert.ok(next.status === 'completed' && next.result.kind === 'failed', JSON.stringify(next));
      turnId = next.turnId;
      assert.equal(next.retrieval, null);
      assert.equal(made.value.snapshot().projection?.conversation.length, 2);
    }
    assert.equal(f.counts().queryEmbeds, 1);
    assert.equal(f.counts().fetchCalls, 2 + invalid.length + drift.length);
    assert.equal(made.value.snapshot().budget?.consumed.billableTokens, (2 + invalid.length + drift.length) * 100);
  } finally {
    await f.dispose();
  }
});
