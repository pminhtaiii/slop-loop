import assert from 'node:assert/strict';
import { test } from 'node:test';
import { verify, selected } from './answers.mjs';

const identity = { head: 'a'.repeat(40), tree: 'b'.repeat(40), run: '341', attempt: '2' };
const rows = ['answer-reopen', 'answer-revoked'].map(id => ({
  ...identity,
  job: 'assurance-answers',
  path: 'tests/assurance/answers.mjs',
  id,
  status: 'passed',
  reason: 'verified',
}));

test('only complete current answers and revocation evidence can satisfy the PR', () => {
  verify(rows, identity);
  for (const bad of [[], rows.slice(1), [rows[0], rows[0]], [...rows, rows[0]]]) assert.throws(() => verify(bad, identity));
  for (const [key, value] of Object.entries({ status: 'skipped', attempt: '1', tree: 'a'.repeat(40), head: 'x', run: '340', extra: 'unsafe' })) {
    assert.throws(() => verify([{ ...rows[0], [key]: value }, rows[1]], identity));
  }
});

test('the Studio question route retrieves three indexed sources, persists references and denies a revoked operator', { timeout: 120_000 }, async t => {
  const { openStudio, initialQuestion, verifyAnswer } = await import('./answer-host.mjs');
  const studio = await openStudio();
  t.after(() => studio.close());
  const path = '/api/conversations/questions';
  const request = async (url, question) => {
    const response = await fetch(studio.url + url, {
      method: question ? 'POST' : 'GET',
      headers: { origin: studio.url, 'content-type': 'application/json', 'x-operator-token': studio.token },
      ...(question ? { body: JSON.stringify({ question }) } : {}),
      signal: AbortSignal.timeout(10_000),
    });
    assert.ok(response.ok, 'HTTP ' + response.status);
    return (await response.json()).result;
  };
  const start = await request(path, initialQuestion);
  const end = Date.now() + 90_000;
  for (;;) {
    const snapshot = await request(path + '/' + start.sessionId);
    if (snapshot.status !== 'running') {
      verifyAnswer(studio, snapshot, 1);
      break;
    }
    assert.ok(Date.now() < end, 'answer deadline');
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  const old = studio.token;
  await studio.revoke();
  const count = studio.calls.length;
  const res = await fetch(studio.url + path + '/' + start.sessionId, { headers: { origin: studio.url, 'x-operator-token': old } });
  assert.equal(res.status, 401);
  assert.equal(studio.calls.length, count);
});

test('the answer job selects the application, seed and tests, keeping unrelated prose exempt', () => {
  const relevant = paths => paths.includes('src/app.ts');
  for (const path of ['src/app.ts', 'tests/assurance/answer-host.mjs', 'scripts/pilot/target/orders.py', '.github/workflows/assurance-answers.yml']) {
    assert.equal(selected([path], relevant), true);
  }
  assert.equal(selected(['docs/readme.md'], relevant), false);
});
