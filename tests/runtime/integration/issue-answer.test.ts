import assert from 'node:assert/strict';
import test from 'node:test';
import { answerFixture } from './issue-answer-fixture.ts';
test('pricing discussion returns a single cited UC-02 answer on the pinned source', async t => {
  const f = await answerFixture();
  t.after(f.close);
  const r = await f.send('one');
  assert.equal(r.message, 'Repository answer');
  assert.match(r.details, /SAVE10/);
  const stream = await fetch(f.ui.url + '/api/activity/' + r.streamId, { headers: { 'x-operator-token': f.token, accept: 'text/event-stream' } });
  assert.equal(stream.status, 200);
  const events = await stream.text();
  assert.match(events, /completed/);
  assert.doesNotMatch(events, /SAVE10/);
  assert.equal(r.sources.length, 3);
  assert.match(r.sources[0]?.excerpt ?? '', /apply_discount/);
  assert.equal(f.stats.starts, 1);
  assert.equal(f.stats.repair, 0);
});
test('a matching replay shares a receipt, reconciles the owner and reuses only the same index', async t => {
  const f = await answerFixture();
  t.after(f.close);
  f.options.lost = true;
  const [a, b] = await Promise.all([f.send('same'), f.send('same')]);
  assert.deepEqual(a, b);
  assert.equal(a.message, 'Repository answer');
  assert.equal(f.stats.starts, 1);
  assert.equal(f.stats.reads, 2);
  assert.equal(f.stats.decisions, 1);
  assert.equal((await f.post({ digest: f.digest, action: { kind: 'start', key: 'same' } }, 'foreign')).ok, false);
  f.comments.push('Update');
  assert.equal((await f.post({ digest: f.digest, action: { kind: 'start', key: 'same' } })).status, 409);
  const fresh = (await (await f.post()).json()) as { report: { digest: string } };
  assert.match((await f.send('same', 'start', fresh.report.digest)).message, /Conflicting/);
  assert.equal((await f.send('fresh', 'start', fresh.report.digest)).message, 'Repository answer');
  assert.equal(f.stats.starts, 2);
  assert.equal(f.stats.init, 1);
});
test('unknown generation, ungrounded claims and lost citations fail closed', async t => {
  for (const option of ['stale', 'unsupported', 'missing'] as const) {
    const f = await answerFixture();
    t.after(f.close);
    f.options[option] = true;
    const r = await f.send('one');
    assert.match(r.message, /mismatch|insufficient/);
    assert.equal(r.sources, undefined);
    assert.equal(f.stats.starts, option === 'stale' ? 0 : 1);
  }
});
test('cancel while deciding keeps one cancelled receipt and never starts the owner', async t => {
  const f = await answerFixture();
  t.after(f.close);
  const started = Promise.withResolvers<undefined>();
  f.options.deciding = async () => {
    started.resolve(undefined);
    return new Promise(() => undefined);
  };
  const request = f.send('stop');
  await started.promise;
  const stopped = await f.send('stop', 'cancel');
  assert.equal(stopped.message, 'Cancelled.');
  assert.deepEqual(stopped, await request);
  assert.deepEqual(stopped, await f.send('stop'));
  assert.equal(f.stats.starts, 0);
});
test('unknown dispatch blocks new submissions until the owner reconciles', async t => {
  const f = await answerFixture();
  t.after(f.close);
  f.options.lostStart = true;
  const unknown = await f.send('lost');
  assert.match(unknown.message, /Inspect owner state/);
  assert.deepEqual(await f.send('lost'), unknown);
  assert.match((await f.send('different')).message, /Conflicting/);
  assert.equal(f.stats.starts, 1);
});

test('a cancellation question does not withdraw the request', async t => {
  const f = await answerFixture();
  t.after(f.close);
  f.issue.body = 'How do I cancel an order?';
  f.comments.length = 0;
  const { report } = (await (await f.post()).json()) as { report: { digest: string } };
  assert.equal((await f.send('cancel-order', 'start', report.digest)).message, 'Repository answer');
});

test('fresh key retries failed owner initialization, identical key keeps failure', async t => {
  const f = await answerFixture(true);
  t.after(f.close);
  const failed = await f.send('init');
  assert.notEqual(failed.message, 'Repository answer');
  assert.deepEqual(await f.send('init'), failed);
  assert.equal(f.stats.init, 1);
  assert.equal((await f.send('retry')).message, 'Repository answer');
  assert.equal(f.stats.starts, 1);
  assert.equal(f.stats.init, 2);
});
test('only the original pending request can cancel after a comment changes', async t => {
  const f = await answerFixture();
  t.after(f.close);
  const ready = Promise.withResolvers<undefined>(),
    release = Promise.withResolvers<undefined>();
  f.options.wait = async () => {
    ready.resolve(undefined);
    await release.promise;
  };
  const pending = f.send('waiting');
  await ready.promise;
  try {
    f.comments.push('A later comment.');
    const action = { kind: 'cancel', key: 'waiting' };
    const post = (digest: string, key = 'waiting') => f.post({ digest, action: { ...action, key } });
    assert.equal((await post(f.digest, 'another')).status, 409);
    assert.equal((await post('b'.repeat(64))).status, 409);
    assert.equal((await f.post({ digest: f.digest, action }, 'foreign')).ok, false);
    const id = f.issue.issueId;
    f.issue.issueId = '484';
    assert.equal((await post(f.digest)).status, 409);
    f.issue.issueId = id;
    assert.equal(f.stats.cancels, 0);
    assert.equal((await f.send('waiting', 'cancel')).message, 'Cancelled.');
    assert.equal((await pending).message, 'Cancelled.');
    assert.equal(f.stats.cancels, 1);
    assert.equal((await post(f.digest)).status, 409);
  } finally {
    release.resolve(undefined);
    await pending;
  }
});
