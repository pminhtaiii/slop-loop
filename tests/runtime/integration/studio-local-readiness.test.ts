import test from 'node:test';
import assert from 'node:assert/strict';
import { readinessFixture } from './studio-local-readiness.fixture.ts';

test('baseline uses the captured recipe and input, distinguishes assertion failures and replays once', async t => {
  const f = await readinessFixture();
  t.after(f.close);
  f.write('README.md', 'pytest');
  assert.match(await (await f.request('targets', { action: 'discover', selection: f.selection })).text(), /pytest/u);
  f.write('README.md', 'python -m unittest discover');
  const expected = { status: 'runnable', outcome: 'passed', recipe: 'unittest' };
  assert.deepEqual(await Promise.all([f.check('first'), f.check('first')]), [expected, expected]);
  assert.equal(f.starts.length, 1);
  assert.equal(f.starts[0]?.recipe, 'unittest');
  assert.equal(f.starts[0]?.input.files['README.md'], 'python -m unittest discover');
  assert.doesNotMatch(JSON.stringify(f.starts), /MARKER_SECRET/u);
  f.write('README.md', 'pytest');
  f.control.result = { status: 'assertions-failed', collected: 1 };
  assert.deepEqual(await f.check('first'), expected);
  assert.deepEqual(await f.check('second'), { status: 'runnable', outcome: 'assertions-failed', recipe: 'pytest' });
  assert.equal(f.starts.length, 2);
});

test('inconclusive checks never signal readiness or restart an unsettled operation', async t => {
  const f = await readinessFixture();
  t.after(f.close);
  f.write('README.md', 'pytest');
  for (const reason of ['held', 'denied'] as const) {
    f.control.gate = reason;
    assert.deepEqual(await f.check(reason), { status: 'held', reason });
  }
  assert.equal(f.starts.length, 0);
  f.control.gate = 'approved';
  f.control.result = { status: 'passed', collected: 0 };
  assert.deepEqual(await f.check('zero'), { status: 'held', reason: 'empty' });
  f.control.result = { status: 'startup' };
  assert.deepEqual(await f.check('startup'), { status: 'held', reason: 'startup' });
  f.control.result = { status: 'unknown' };
  assert.deepEqual(await f.check('unknown'), { status: 'held', reason: 'unknown' });
  assert.deepEqual(await f.check('unknown'), { status: 'held', reason: 'unknown' });
  assert.deepEqual(await f.check('new'), { status: 'held', reason: 'held' });
  assert.equal(f.starts.length, 3);
});

for (const stalled of ['admit', 'run']) {
  test('bound a stalled ' + stalled + ' and retain the hold', { timeout: 120000 }, async t => {
    const f = await readinessFixture();
    t.after(f.close);
    f.write('README.md', 'pytest');
    if (stalled === 'admit') f.control.gate = 'timeout';
    else f.control.result = 'timeout';
    assert.deepEqual(await f.check('timeout'), { status: 'held', reason: 'unknown' });
    assert.deepEqual(await f.check('timeout'), { status: 'held', reason: 'unknown' });
    assert.deepEqual(await f.check('other'), { status: 'held', reason: 'held' });
    assert.equal(f.starts.length, stalled === 'run' ? 1 : 0);
  });
}
