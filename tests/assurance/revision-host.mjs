/** Exercise production issue recovery from a failed check or review with fresh browser approvals. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { credential, model } from './repair-provider.mjs';
import { workspace, compareFiles, verifyDelivery, observeDelivery } from './repair-host.mjs';
import { computeCanonicalSha256 as hash } from '../../src/contracts/foundation/uc03.ts';
import { requiredChecksPassed } from '../../src/uc03/graph-validation.ts';
import { createJournalOperationLookup, JOURNAL_OPERATION_PREFIX } from '../../src/persistence/adapters/state-operations.ts';
import { computeAttemptOutcomeDigest } from '../../src/contracts/foundation/uc03/v02/attempt.ts';
import { startPilotStudio } from '../../scripts/pilot/studio.mjs';
import { createIssueReader } from '../../src/runtime/issue-pilot-import.ts';

export function verifyFailure(scenario, failures, patch, state) {
  assert.equal(failures.length, 1);
  const [row] = failures;
  if (scenario === 'FEEDBACK') {
    assert.equal(row.source, 'reviewer-output');
    assert.equal(row.reviewId, state.latestReviewRef);
    assert.deepEqual(row, state.reviewFindings);
    assert.ok(state.evidenceRefs.includes(row.reviewId));
    return;
  }
  assert.equal(row.repoDigest, patch.revision);
  assert.equal(row.diffDigest, patch.digest);
  assert.equal(row.phase, 'regression');
  assert.equal(row.outcome, 'fail');
  assert.ok(row.diagnosticRefs.length);
  assert.deepEqual(row.testedIds, ['check-regression']);
  assert.ok(state.evidenceRefs.includes(row.actionId));
  assert.ok(state.evidenceRefs.includes(row.evidenceId));
}

function snapshot(initial, current) {
  assert.deepEqual(current.ids, initial.ids);
  assert.equal(current.state.node, 'Verify');
  assert.notEqual(current.revision, initial.revision);
  const lines = path => readFileSync(join(path, 'orders.py'), 'utf8').trimEnd().split('\n');
  const source = lines(initial.original);
  const next = lines(current.path);
  const diff = ['--- a/orders.py', '+++ b/orders.py', '@@ -1,' + source.length + ' +1,' + next.length + ' @@', ...source.map(line => '-' + line), ...next.map(line => '+' + line), ''].join('\n');
  return { revision: current.revision, digest: hash(diff) };
}

async function checkReceipts(current, patch, observed) {
  const lookup = createJournalOperationLookup(current.port);
  const decisions = new Set();
  const ids = [];
  for (const check of current.task.requiredChecks) {
    const claims = [...observed.admissions].filter(([, context]) => context.runnableNode === 'Verify' && context.canonicalRevision === patch.revision && context.checkId === check.checkId);
    assert.equal(claims.length, 1);
    const [[id, context]] = claims;
    const record = await lookup.lookupOperation(JOURNAL_OPERATION_PREFIX + id);
    assert.equal(record.outcome, 'committed');
    const { claim, outcome } = record.commit;
    assert.equal(claim.taskId, current.state.taskId);
    assert.equal(claim.runId, current.state.runId);
    assert.equal(outcome.receiptDigest, computeAttemptOutcomeDigest(outcome));
    assert.equal(outcome.outcome, 'observed');
    assert.equal(outcome.repositoryOperation, 'run-command');
    assert.equal(outcome.actionDigest, context.actionDigest);
    assert.equal(context.canonicalRevision, patch.revision);
    const action = context.action.actionId;
    assert.ok(patch.afterChecks.evidenceRefs.includes(action));
    const ref = 'evidence-verif-' + check.checkId + '-' + hash([current.state.runId, check.checkId, patch.revision, patch.digest]);
    assert.ok(patch.afterChecks.evidenceRefs.includes(ref));
    ids.push(action);
    assert.match(outcome.planDecisionRef, /^dec-verify-/);
    decisions.add(outcome.planDecisionRef);
  }
  assert.equal(decisions.size, 1);
  return { ids, decision: [...decisions][0] };
}

async function rejectReplay(page, token, url, request, host, provider) {
  const before = await workspace(host);
  const counts = { ...provider.calls };
  const response = await page.request.post(url + '/api/conversations/issues', { headers: { 'x-operator-token': token }, data: request, maxRedirects: 0 });
  assert.equal(response.status(), 200);
  assert.equal((await response.json()).result.message, 'Stale repair action. Reload owner state.');
  assert.deepEqual((await workspace(host)).state, before.state);
  assert.deepEqual(provider.calls, counts);
}

export function verifyExhaustion(state, evidence) {
  assert.equal(state.node, 'Repair');
  const ledger = state.budgetLedgers.find(row => row.kind === 'repair' && row.scope === 'task');
  assert.equal(ledger.limit, 2);
  assert.equal(ledger.consumed + ledger.reservations.reduce((n, row) => n + row.amount, 0), ledger.limit);
  // Inspection and the corrected proposal each spend one repair call.
  assert.deepEqual(evidence.repairs, ['inspect', 'propose-patch']);
  assert.equal(evidence.edits.length, 2);
  assert.equal(evidence.failures.length, 1);
}

async function drive({ page, studio, token, host, replay, provider, scenario, stage, reportDigest }) {
  const { evidence, calls } = provider;
  const button = name => page.getByRole('button', { name, exact: true });
  const journey = page.locator('#journey');
  const heading = journey.locator('h2');
  const action = async name => {
    await heading.waitFor();
    assert.ok(await button(name).isVisible());
    assert.doesNotMatch(await journey.innerText(), /Completed|Review accepted/);
  };
  let lastResume;
  page.on('request', request => {
    if (request.url() === studio.url + '/api/conversations/issues' && request.method() === 'POST') {
      const payload = request.postDataJSON();
      if (payload.action?.choice === 'resume') lastResume = payload;
    }
  });
  const approve = async () => {
    await action('Approve');
    await button('Approve').click();
    await action('Resume');
    assert.match(await journey.innerText(), /Resume explicitly/);
  };
  stage('import');
  await page.goto(studio.url + '/conversation/issues');
  await page.fill('#token', token);
  await page.fill('#issue-url', provider.url);
  await button('Open issue').click();
  await action('Start isolated repair');
  assert.ok((await page.locator('#revision').textContent()).includes(reportDigest));
  stage('plan');
  await button('Start isolated repair').click();
  await action('Approve');
  const initial = await workspace(host);
  initial.original = host.repository;
  compareFiles(host, initial.path, false);
  await approve();
  assert.equal((await workspace(host)).revision, initial.revision);
  stage('initial-patch');
  await button('Resume').click();
  await action('Approve');
  const patches = [];
  const decisions = new Set(),
    actions = new Set();
  const total = 2;
  for (let index = 0; index < total; index++) {
    stage(['first-approval', 'second-approval'][index]);
    const before = await workspace(host);
    const patch = snapshot(initial, before);
    assert.ok(!patches.some(old => old.digest === patch.digest || old.revision === patch.revision));
    patches.push(patch);
    assert.equal(evidence.edits.length, index + 1);
    assert.equal(evidence.edits[index].revision, index ? patches[index - 1].revision : initial.revision);
    if (index) {
      assert.ok(decisions.has(evidence.edits[index].approvedPlanRef));
      await rejectReplay(page, token, studio.url, lastResume, host, provider);
    }
    await approve();
    assert.equal((await workspace(host)).revision, patch.revision);
    stage(['first-verification', 'second-verification'][index]);
    // A new patch invalidates the previous evidence. Read the authoritative task while it is still in Repair.
    provider.observeCorrection(async () => {
      patch.afterChecks = await initial.port.loadTask(initial.state.taskId);
    });
    const observed = await observeDelivery(async () => {
      await button('Resume').click();
      await heading.waitFor();
    });
    assert.ok(lastResume);
    const text = await heading.innerText();
    const current = await workspace(host);
    assert.deepEqual(current.ids, initial.ids);
    if (index === total - 1) assert.equal(patch.afterChecks, undefined);
    else assert.equal(patch.afterChecks?.node, 'Repair');
    patch.afterChecks ??= current.state;
    assert.equal(patch.afterChecks.repositoryRevisionDigest, patch.revision);
    stage('checks');
    const { ids, decision } = await checkReceipts(current, patch, observed);
    assert.ok(!decisions.has(decision));
    decisions.add(decision);
    for (const id of ids) {
      assert.ok(!actions.has(id));
      actions.add(id);
    }
    if (index === total - 1 && scenario !== 'EXHAUSTION') {
      stage('delivery');
      assert.equal(text, 'Completed');
      assert.match(await journey.innerText(), /Targeted and required regression checks passed\. Review accepted\./);
      assert.equal(calls.review, scenario === 'FEEDBACK' ? 2 : 1);
      const path = await verifyDelivery(host, initial, evidence.reviews.at(-1), stage, observed);
      const [completion] = observed.accepted;
      assert.equal(completion.diffDigest, patch.digest);
      assert.equal(requiredChecksPassed(current.task, current.state, patches[0].digest, completion.checks), false);
      replay(path, 900);
      await rejectReplay(page, token, studio.url, lastResume, host, provider);
      return;
    }
    stage('failure');
    assert.deepEqual(observed.accepted, []);
    assert.notEqual(current.state.node, 'Deliver');
    assert.doesNotMatch(await journey.innerText(), /Completed|Review accepted/);
    assert.match(text, scenario === 'FEEDBACK' ? /Review not accepted\. Inspect findings\./ : /Checks failed\. Inspect the failing checks\./);
    assert.equal(calls.review, scenario === 'FEEDBACK' ? 1 : 0);
    if (index < total - 1) {
      await action('Approve');
      assert.equal(current.state.latestReviewRef, undefined);
      assert.equal(evidence.failures.length, index + 1);
      verifyFailure(scenario, evidence.failures[index], patch, patch.afterChecks);
    } else {
      stage('exhausted');
      verifyExhaustion(current.state, evidence);
      assert.equal(await journey.getByRole('button').count(), 0);
      await rejectReplay(page, token, studio.url, lastResume, host, provider);
    }
  }
}

export async function revisionJourney(input) {
  const { host, replay, stage, provider, chromium, scenario } = input;
  const { source, url, approved, calls } = provider;
  const issue = await createIssueReader(source)(url, AbortSignal.timeout(10000));
  assert.equal(issue.status, 'ready');
  const reportDigest = issue.report.digest;
  const token = randomUUID();
  const questionModel = 'gemini-2.5-flash';
  const prices = Object.fromEntries([model, questionModel, 'gemini-decision-2'].map(key => [key, { input: 0, output: 0 }]));
  const permitsText = text => !text.includes(credential) && !text.includes(token);
  const events = [];
  const onStage = event => {
    if (['start', 'decision', 'resume'].includes(event)) events.push(event);
    if (['bind-refused', 'start-refused', 'unknown', 'groq-http', 'resume', 'decision'].includes(event)) console.log(scenario, 'owner', event);
  };
  replay(host.repository, 810);
  stage('studio');
  const studio = await startPilotStudio({
    token,
    source,
    approved,
    questionModel,
    investigationModel: model,
    permitsText,
    apiKey: credential,
    storeRoot: join(host.stateRoot, 'assessment'),
    authorization: { released: true, rehearsed: true, credentials: true, models: true, docker: true, freeOnly: true, maxCalls: 16, maxMs: 600000, maxMicroUsd: 0, prices },
    repairRegistration: { ...host.registration, reportDigest, permitsText, onStage },
  });
  let browser;
  try {
    stage('chrome');
    browser = await chromium.launch({ channel: 'chrome', args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
    const page = await browser.newPage({ serviceWorkers: 'block' });
    page.setDefaultTimeout(270000);
    let blocked = 0;
    await page.route('**/*', route => {
      if (new URL(route.request().url()).origin === new URL(studio.url).origin) return route.continue();
      blocked++;
      return route.abort();
    });
    await drive({ ...input, page, studio, token, reportDigest });
    stage('accounting');
    assert.equal(blocked, 0);
    assert.equal(provider.rejected(), 0);
    assert.equal(calls.decision, 1);
    assert.equal(calls.triage, 2);
    assert.deepEqual(events, ['start', 'decision', 'resume', 'decision', 'resume', 'decision', 'resume']);
    const budget = studio.budget.snapshot();
    assert.equal(budget.unknown, false);
    assert.equal(
      budget.calls,
      Object.values(calls).reduce((sum, n) => sum + n, 0),
    );
  } finally {
    await Promise.all([browser?.close(), studio.close()]);
  }
}
