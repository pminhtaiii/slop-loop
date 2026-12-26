import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readinessFixture } from './project-readiness.fixture.ts';

test('isolated baseline uses the prepared input and current supported check, never a discovery hint', async t => {
  const f = await readinessFixture();
  t.after(f.close);
  const { selection } = f;
  f.doc('pytest');
  assert.match(await (await f.post('/checks', { selection })).text(), /pytest/);
  f.save('saved');
  f.doc('python -m unittest discover');
  assert.equal((await f.post('/prepare', { selection, requestId: 'one' })).status, 200);
  f.save('later');
  const original = f.state();
  assert.deepEqual(await f.check('one'), { ok: true, result: { status: 'passed', recipe: 'unittest', collected: 3 } });
  assert.equal(f.runs[0]?.files['payments.py'], 'saved');
  assert.equal(f.runs[0]?.recipe, 'unittest');
  assert.doesNotMatch(JSON.stringify(f.runs), /EXCLUDED_CANARY|studio-library-/);
  f.control.status = 'assertions-failed';
  assert.deepEqual(await f.check('two'), { ok: true, result: { status: 'assertions-failed', recipe: 'unittest', collected: 3 } });
  assert.equal(f.runs[1]?.files['payments.py'], 'later');
  assert.equal(f.runs.length, 2);
  assert.deepEqual(f.state(), original);
});
test('operation identity binds concurrent and repeated requests, refusals and uncertain dispatch', async t => {
  const f = await readinessFixture();
  t.after(f.close);
  f.doc('pytest');
  const { selection } = f;
  assert.equal((await f.post('/readiness', { selection, requestId: 'one', command: 'pytest' })).status, 400);
  assert.equal((await f.post('/readiness', { selection, requestId: 'one' }, 'other')).status, 409);
  f.control.admission = 'denied';
  assert.deepEqual(await f.check('one'), { ok: true, result: { status: 'denied' } });
  f.control.admission = 'admitted';
  assert.deepEqual(await f.check('one'), { ok: true, result: { status: 'denied' } });
  assert.equal(f.runs.length, 0);
  for (const [status, expected] of [
    ['passed', 'empty'],
    ['startup', 'startup'],
    ['timeout', 'timeout'],

    ['lost', 'unknown'],
  ] as const) {
    f.control.status = status;
    f.control.collected = status === 'passed' ? 0 : 3;
    const before: number = f.runs.length;
    const request = () => f.check(status);
    const [a, b] = await Promise.all([request(), request()]);
    assert.deepEqual(a, { ok: true, result: { status: expected } });
    assert.deepEqual(b, a);
    assert.deepEqual(await request(), a);
    assert.equal(f.runs.length, before + 1);
  }
  assert.equal(new Set(f.runs.map(r => r.operationId)).size, 4);

  assert.deepEqual(await f.check('another'), { ok: true, result: { status: 'unknown' } });
  assert.equal(f.runs.length, 4);
});
test('local deadline aborts dispatch and keeps the project on hold without settlement', async t => {
  const f = await readinessFixture();
  t.after(f.close);
  f.doc('pytest');
  f.control.status = 'hang';
  assert.deepEqual(await f.check('hung'), { ok: true, result: { status: 'timeout' } });
  assert.equal(f.runs[0]?.signal.aborted, true);
  f.control.status = 'passed';
  assert.deepEqual(await f.check('another'), { ok: true, result: { status: 'unknown' } });
  assert.equal(f.runs.length, 1);
});
