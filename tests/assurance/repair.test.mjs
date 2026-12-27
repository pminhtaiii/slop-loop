import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyReport } from './repair.mjs';

test('CI refuses missing, stale or unsuccessful SAVE10 runs', () => {
  const current = { head: 'a'.repeat(40), tree: 'b'.repeat(40), run: '123', attempt: '2' };
  const report = { ...current, job: 'assurance-repair', path: 'tests/assurance/repair.mjs', scenario: 'SAVE10', status: 'passed', reason: 'verified' };
  verifyReport(report, current);
  assert.throws(() => verifyReport(undefined, current));
  for (const key of Object.keys(report)) assert.throws(() => verifyReport({ ...report, [key]: 'other' }, current));
  assert.throws(() => verifyReport({ ...report, raw: 'unsafe' }, current));
});
test('the GitHub reader stays on loopback and unexpected model URLs fail the run', async t => {
  const { openProvider } = await import('./repair-provider.mjs');
  const { createIssueReader } = await import('../../src/runtime/issue-pilot-import.ts');
  const provider = await openProvider('scripts/pilot/target');
  t.after(provider.close);
  const { source, url } = provider;
  const reply = await createIssueReader(source)(url, AbortSignal.timeout(5000));
  assert.equal(reply.status, 'ready');
  assert.match(reply.report.body, /810 cents instead of 900/);
  await assert.rejects(provider.transport('https://unexpected.invalid/'), /unexpected/i);
  assert.equal(provider.rejected(), 1);
});
test('production triage admits the imported repair from the loopback-only transport', async t => {
  const { openProvider, model, credential } = await import('./repair-provider.mjs');
  const { createIssueReader } = await import('../../src/runtime/issue-pilot-import.ts');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const provider = await openProvider('scripts/pilot/target');
  t.after(provider.close);
  const signal = AbortSignal.timeout(60000);
  const { report } = await createIssueReader(provider.source)(provider.url, signal);
  const storeRoot = mkdtempSync(join(tmpdir(), 'assurance-assess-'));
  t.after(() => rmSync(storeRoot, { recursive: true, force: true }));
  const native = globalThis.fetch;
  globalThis.fetch = provider.transport;
  t.after(() => {
    globalThis.fetch = native;
  });
  const { createLiveInvestigation } = await import('../../src/runtime/issue-pilot-live-investigation.ts');
  const { assessed } = await import('../../src/runtime/issue-pilot-admission.ts');
  const { createPilotBudget } = await import('../../src/runtime/issue-pilot-budget.ts');
  const budget = createPilotBudget({
    released: true,
    rehearsed: true,
    credentials: true,
    models: true,
    docker: true,
    maxMs: 60000,
    maxCalls: 3,
    maxMicroUsd: 0,
    freeOnly: true,
    prices: { [model]: { input: 0, output: 0 } },
  });
  const { assess } = createLiveInvestigation({ ...provider.source, storeRoot, apiKey: credential, budget, model, permitsText: text => !text.includes(credential) });
  assert.equal(await assessed(assess, report, 'task-assurance', 'real', signal), true);
  assert.equal(provider.calls.triage, 2);
  assert.equal(provider.rejected(), 0);
});
test('the production console admits the pinned seed and both required checks without opening Docker', async t => {
  const { prepare, exportReplay, names } = await import('./repair-host.mjs');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'repair-template-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const host = await prepare(dir, { base: 'python:3.12-alpine@sha256:' + 'a'.repeat(64), imageId: 'sha256:' + 'b'.repeat(64) });
  assert.deepEqual(
    host.task.requiredChecks.map(c => c.purpose),
    ['reproduction', 'focused', 'regression'],
  );
  assert.equal(host.task.budgetLimits.maxCostUsd, 0);
  const { readFileSync, statSync, writeFileSync } = await import('node:fs');
  const copy = join(dir, 'copy');
  const originalMode = statSync(host.repository).mode;
  exportReplay(host.repository, copy);
  assert.equal(statSync(host.repository).mode, originalMode);
  for (const file of [...names, 'tests/test_checkout.py']) {
    assert.deepEqual(readFileSync(join(host.repository, file)), readFileSync(join(copy, file)));
    if (process.platform !== 'win32') assert.equal(statSync(join(copy, file)).mode & 0o777, 0o444);
  }
  writeFileSync(join(host.repository, 'other.txt'), 'unexpected');
  assert.throws(() => exportReplay(host.repository, join(dir, 'unexpected')));
});

test('invalid verification cannot authorize the same delivery', async () => {
  const { verifyChecks } = await import('./repair-host.mjs');
  const { computeCanonicalSha256: hash } = await import('../../src/contracts/foundation/uc03.ts');
  const checks = ['reproduction', 'focused', 'regression'].map(purpose => ({ checkId: 'check-' + purpose, purpose }));
  const results = checks.map(({ checkId, purpose }) => ({
    checkId,
    phase: purpose === 'regression' ? purpose : 'focused',
    outcome: 'pass',
    repoDigest: hash('current'),
    diffDigest: hash('diff'),
  }));
  const verification = { baselineRef: 'base', results };
  const binding = { headRevisionDigest: hash('current'), diffDigest: hash('diff'), verificationDigest: hash(verification) };
  verifyChecks(checks, binding, verification);
  assert.throws(() => verifyChecks(checks, { ...binding, diffDigest: hash('stale') }, verification));
  const partial = { ...verification, results: results.slice(1) };
  assert.throws(() => verifyChecks(checks, { ...binding, verificationDigest: hash(partial) }, partial));
});
test('save10 follows PR relevance and covers changes to its own inputs', async () => {
  const { selected } = await import('./repair.mjs');
  for (const file of ['src/runtime/issue-pilot.ts', 'scripts/pilot/store.py', 'tests/assurance/repair-host.mjs', '.github/workflows/assurance-repair.yml']) assert.equal(selected([file]), true);
  assert.equal(selected(['docs/studio-e2e.md']), false);
});

test('SAVE10 failure diagnostics suppress raw strings and unknown values', async () => {
  const { failureCategory } = await import('./repair.mjs');
  assert.equal(failureCategory({ code: 'ETIMEDOUT', message: 'private' }), 'timeout');
  assert.equal(failureCategory({ code: 'ERR_ASSERTION', actual: 'private' }), 'assertion');
  assert.equal(failureCategory({ name: 'TimeoutError' }), 'timeout');
  assert.equal(failureCategory({ code: 'private', message: 'private' }), 'unexpected');
  assert.equal(failureCategory('private'), 'unexpected');
});

test('SAVE10 emits only a known failure class and a harness line', async () => {
  const { failureCategory, failureLine } = await import('./repair.mjs');
  assert.equal(failureCategory(new TypeError('private')), 'type');
  assert.equal(failureCategory(new SyntaxError('private')), 'syntax');
  const stack = 'Error: private\n    at caller (file:///private/input:1:2)\n    at check (' + new URL('./repair-host.mjs', import.meta.url).href + ':314:9)';
  assert.equal(failureLine({ stack }), 'repair-host.mjs:314');
  assert.equal(failureLine({ stack: 'Error: private\n    at caller (file:///private/repair-host.mjs:1:2)' }), 'unknown');
});

test('pilot completion checks reject stale verification, missing checks and a different run', async () => {
  const { verifyRequired, observeDelivery } = await import('./repair-host.mjs');
  const { DurableStatePortV02 } = await import('../../src/persistence/adapters/state-port-v02.ts');
  const task = { taskId: 'task', requiredChecks: ['reproduction', 'focused', 'regression'].map(purpose => ({ purpose, checkId: purpose })) };
  const state = { runId: 'run', repositoryRevisionDigest: 'current' };
  const checks = task.requiredChecks.map(({ purpose, checkId }) => ({
    taskId: task.taskId,
    runId: state.runId,
    repoDigest: 'current',
    diffDigest: 'patch',
    testedIds: [checkId],
    outcome: 'pass',
    phase: purpose === 'reproduction' ? 'focused' : purpose,
  }));
  verifyRequired(task, state, 'patch', checks);
  assert.throws(() => verifyRequired(task, state, 'other', checks));
  assert.throws(() => verifyRequired(task, state, 'patch', checks.slice(1)));
  assert.throws(() => verifyRequired(task, { ...state, runId: 'other' }, 'patch', checks));
  const original = DurableStatePortV02.prototype.stageCompletionReceipt;
  const claim = DurableStatePortV02.prototype.claim;
  await assert.rejects(
    observeDelivery(async () => {
      throw Error('aborted');
    }),
    /aborted/,
  );
  assert.equal(DurableStatePortV02.prototype.stageCompletionReceipt, original);
  assert.equal(DurableStatePortV02.prototype.claim, claim);
});
