import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyRevisions } from './revision.mjs';

const current = { head: 'a'.repeat(40), tree: 'b'.repeat(40), run: '123', attempt: '2' };
const reports = ['REGRESSION', 'FEEDBACK', 'EXHAUSTION'].map(scenario => ({
  ...current,
  scenario,
  path: 'tests/assurance/revision.mjs',
  job: 'assurance-revision',
  status: 'passed',
  reason: 'verified',
}));

test('all three revision journeys must pass on the same run and tree', () => {
  verifyRevisions(reports, current);
  assert.throws(() => verifyRevisions(reports.slice(1), current));
  assert.throws(() => verifyRevisions([reports[0], reports[0], reports[2]], current));
  for (const changed of [{ head: 'c'.repeat(40) }, { tree: 'c'.repeat(40) }, { run: '124' }, { attempt: '1' }, { status: 'failed' }, { reason: 'startup' }])
    assert.throws(() => verifyRevisions([{ ...reports[0], ...changed }, ...reports.slice(1)], current));
});
import { openRevisionProvider } from './revision-provider.mjs';
import { credential, model } from './repair-provider.mjs';
import { GROQ_ENDPOINT } from '../../src/foundation/groq.ts';

test('the reviewer requests a specific correction and refuses to accept the same diff', async t => {
  const provider = await openRevisionProvider('.', 'FEEDBACK');
  t.after(() => provider.close());
  const review = async (id, diff) => {
    const request = { purpose: 'final-review', providerRequestId: id };
    const prompt = { request, untrustedEvidence: [{ path: 'review/diff.patch', content: diff }] };
    const body = { model, stream: false, response_format: { type: 'json_object' }, messages: [{ content: JSON.stringify(prompt) }] };
    const response = await provider.transport(GROQ_ENDPOINT, { method: 'POST', headers: { authorization: 'Bearer ' + credential }, body: JSON.stringify(body) });
    if (!response.ok) return response.status;
    return JSON.parse((await response.json()).choices[0].message.content);
  };
  const rejection = await review('one', '--- a/orders.py\n+        total = price(items, code if code == "SAVE10" else None)');
  assert.equal(rejection.status, 'findings');
  assert.equal(rejection.findings[0].file, 'orders.py');
  assert.equal(await review('two', '--- a/orders.py\n+        total = price(items, code if code == "SAVE10" else None)'), 400);
  assert.equal(provider.rejected(), 1);
});
import { verifyExhaustion, verifyFailure } from './revision-host.mjs';

test('exhaustion requires both repair calls, a full ledger and no further edit', () => {
  const ledger = { scope: 'task', kind: 'repair', limit: 2, consumed: 2, reservations: [] };
  const state = { node: 'Repair', budgetLedgers: [ledger] };
  const evidence = { repairs: ['inspect', 'propose-patch'], edits: [{}, {}], failures: [{}] };
  verifyExhaustion(state, evidence);
  for (const change of [{ consumed: 1 }, { limit: 3 }, { scope: 'run' }])
    assert.throws(() => verifyExhaustion({ ...state, budgetLedgers: [{ ...ledger, ...change }] }, evidence));
  for (const change of [{ repairs: ['inspect'] }, { repairs: [...evidence.repairs, 'inspect'] }, { edits: [{}, {}, {}] }, { failures: [] }])
    assert.throws(() => verifyExhaustion(state, { ...evidence, ...change }));
});

test('only a measured regression on the rejected revision is an actionable failure', () => {
  const row = {
    repoDigest: 'first',
    diffDigest: 'first-diff',
    phase: 'regression',
    testedIds: ['check-regression'],
    outcome: 'fail',
    diagnosticRefs: ['d1'],
    actionId: 'check',
    evidenceId: 'failure',
  };
  const patch = { revision: 'first', digest: 'first-diff' };
  const state = { evidenceRefs: ['check', 'failure'] };
  verifyFailure('REGRESSION', [row], patch, state);
  for (const change of [{ outcome: 'pass' }, { repoDigest: 'other' }, { diffDigest: 'stale' }, { diagnosticRefs: [] }, { actionId: 'wrong' }, { testedIds: ['check-reproduction'] }]) {
    assert.throws(() => verifyFailure('REGRESSION', [{ ...row, ...change }], patch, state));
  }
});
