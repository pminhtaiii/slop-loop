import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { relevant } from '../../scripts/ci/e2e-policy.mjs';
import { openProvider, credential, model } from './repair-provider.mjs';

const reasons = [
  'startup',
  'isolation',
  'images',
  'provision',
  'lifecycle',
  'registration',
  'baseline',
  'studio',
  'chrome',
  'import',
  'plan',
  'patch',
  'delivery',
  'receipt',
  'baseline-quote',
  'baseline-copy',
  'replay-copy',
  'baseline-suite',
  'receipt-workspace',
  'receipt-files',
  'receipt-diff',
  'receipt-owner',
  'receipt-review',
  'receipt-checks',
  'receipt-reproduction',
  'receipt-focused',
  'receipt-regression',
  'receipt-negative',
  'receipt-bound',
  'replay-quote',
  'replay-suite',
  'transport',
  'accounting',
];
export function failureLine(error) {
  if (typeof error?.stack === 'string')
    for (const frame of error.stack.split('\n').slice(1)) {
      if (!frame.startsWith('    at ')) continue;
      for (const file of ['repair.mjs', 'repair-host.mjs', 'repair-provider.mjs']) {
        const tail = frame.split(new URL(file, import.meta.url).href)[1];
        const line = tail?.match(/^:(\d{1,6}):\d+\)?$/)?.[1];
        if (line) return file + ':' + line;
      }
    }
  return 'unknown';
}
export function failureCategory(error) {
  if (error?.code === 'ETIMEDOUT' || error?.name === 'TimeoutError') return 'timeout';
  if (error?.code === 'ERR_ASSERTION') return 'assertion';
  if (error?.code === 'ENOENT') return 'missing-input';
  if (error?.code === 'EACCES') return 'permissions';
  if (error?.code === 'ERR_MODULE_NOT_FOUND') return 'dependency';
  if (Number.isInteger(error?.status)) return 'process-failed';
  if (error instanceof SyntaxError) return 'syntax';
  if (error instanceof TypeError) return 'type';
  if (error instanceof RangeError) return 'range';
  if (error instanceof Error) return 'error';
  return 'unexpected';
}

const identity = { job: 'assurance-repair', path: 'tests/assurance/repair.mjs', scenario: 'SAVE10' };

export function verifyReport(report, current) {
  assert.match(current.head, /^[a-f0-9]{40}$/);
  assert.match(current.tree, /^[a-f0-9]{40}$/);
  assert.match(current.run, /^[1-9]\d*$/);
  assert.match(current.attempt, /^[1-9]\d*$/);
  assert.deepEqual(report, { ...current, ...identity, status: 'passed', reason: 'verified' });
}

export const selected = paths => relevant(paths) || paths.some(path => /^(tests\/assurance\/|scripts\/pilot\/|\.github\/workflows\/assurance-)/.test(path));

async function exercise(host, provider, replay, stage) {
  const { startPilotStudio } = await import('../../scripts/pilot/studio.mjs');
  const { createIssueReader } = await import('../../src/runtime/issue-pilot-import.ts');
  const { workspace, compareFiles, verifyDelivery, observeDelivery } = await import('./repair-host.mjs');
  const { chromium } = await import('playwright');
  const { source, url, approved, calls } = provider;
  const issue = await createIssueReader(source)(url, AbortSignal.timeout(10000));
  assert.equal(issue.status, 'ready');
  const reportDigest = issue.report.digest;
  const token = randomUUID();
  const questionModel = 'gemini-2.5-flash';
  const prices = Object.fromEntries([model, questionModel, 'gemini-decision-2'].map(key => [key, { input: 0, output: 0 }]));
  const permitsText = text => !text.includes(credential) && !text.includes(token);
  const stages = [];
  const onStage = event => {
    if (['start', 'admitted', 'bind', 'bound', 'bind-refused', 'start-refused', 'decision', 'resume', 'unknown', 'evidence', 'groq-http'].includes(event)) console.log('SAVE10 owner', event);
    if (['start', 'decision', 'resume'].includes(event)) stages.push(event);
  };
  stage('baseline');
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
    page.setDefaultTimeout(240000);
    let blocked = 0;
    await page.route('**/*', route => {
      if (new URL(route.request().url()).origin === new URL(studio.url).origin) return route.continue();
      blocked++;
      return route.abort();
    });
    const button = name => page.getByRole('button', { name, exact: true });
    const journey = page.locator('#journey');
    const expectAction = async name => {
      await journey.locator('h2').waitFor();
      assert.ok(await button(name).isVisible());
      assert.doesNotMatch(await journey.innerText(), /Completed|Review accepted/);
    };
    const approve = async () => {
      await button('Approve').click();
      await expectAction('Resume');
      assert.match(await journey.innerText(), /Resume explicitly/);
    };
    await page.goto(studio.url + '/conversation/issues');
    await page.fill('#token', token);
    await page.fill('#issue-url', url);
    stage('import');
    await button('Open issue').click();
    await expectAction('Start isolated repair');
    assert.ok((await page.locator('#revision').textContent()).includes(reportDigest));
    assert.deepEqual(stages, []);
    stage('plan');
    await button('Start isolated repair').click();
    await expectAction('Approve');
    const initial = await workspace(host);
    compareFiles(host, initial.path, false);
    assert.equal(initial.revision, host.task.initialRevisionDigest);
    assert.equal(calls.review, 0);
    await approve();
    assert.deepEqual(stages, ['start', 'decision']);
    assert.equal((await workspace(host)).revision, initial.revision);
    compareFiles(host, initial.path, false);
    stage('patch');
    await button('Resume').click();
    await expectAction('Approve');
    const applied = await workspace(host);
    assert.deepEqual(applied.ids, initial.ids);
    assert.equal(applied.path, initial.path);
    compareFiles(host, applied.path, true);
    await approve();
    assert.deepEqual(stages, ['start', 'decision', 'resume', 'decision']);
    assert.equal((await workspace(host)).revision, applied.revision);
    assert.equal(calls.review, 0);
    stage('delivery');
    const accepted = await observeDelivery(async () => {
      await button('Resume').click();
      await journey.locator('h2').waitFor();
    });
    assert.equal(await journey.locator('h2').innerText(), 'Completed');
    assert.match(await journey.innerText(), /Targeted and required regression checks passed\. Review accepted\./);
    assert.deepEqual(stages, ['start', 'decision', 'resume', 'decision', 'resume']);
    stage('receipt');
    const path = await verifyDelivery(host, initial, provider.evidence.review, stage, accepted);
    replay(path, 900);
    stage('transport');
    assert.equal(blocked, 0);
    assert.equal(provider.rejected(), 0);
    assert.equal(calls.review, 1);
    assert.equal(calls.triage, 2);
    assert.equal(calls.decision, 1);
    stage('accounting');
    assert.equal(studio.budget.snapshot().unknown, false);
    assert.equal(
      studio.budget.snapshot().calls,
      Object.values(calls).reduce((sum, count) => sum + count, 0),
    );
  } finally {
    await Promise.all([browser?.close(), studio.close()]);
  }
}

async function run(stage) {
  assert.equal(process.env.CI, 'true');
  assert.equal(process.platform, 'linux');
  assert.equal(process.env.HOME, process.env.TMPDIR);
  assert.ok(!Object.keys(process.env).some(key => /TOKEN|SECRET|API_KEY|AUTH|PROXY|CREDENTIAL/.test(key)));
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'studio-save10-')));
  const native = globalThis.fetch;
  let provider;
  try {
    provider = await openProvider(join(root, 'source'));
    globalThis.fetch = provider.transport;
    const { isolatedHost } = await import('./repair-host.mjs');
    stage('isolation');
    await isolatedHost(root, stage, (host, replay) => exercise(host, provider, replay, stage));
  } finally {
    globalThis.fetch = native;
    await provider?.close();
    rmSync(root, { recursive: true, force: true });
  }
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16000000 }).trim();
async function main(mode) {
  const {
    ASSURANCE_HEAD: head,
    ASSURANCE_BASE: base,
    GITHUB_SHA: merge,
    GITHUB_RUN_ID: runId,
    GITHUB_RUN_ATTEMPT: attempt,
    GITHUB_OUTPUT: output,
    GITHUB_STEP_SUMMARY: summary,
    RUNNER_TEMP: temp,
  } = process.env;
  assert.match(head, /^[a-f0-9]{40}$/);
  assert.equal(git('rev-parse', 'HEAD'), merge);
  assert.equal(git('rev-parse', 'HEAD^2'), head);
  const current = { head, tree: git('rev-parse', 'HEAD^{tree}'), run: runId, attempt };
  const report = (status, reason) => ({ ...current, ...identity, status, reason });
  const publish = row => appendFileSync(summary, JSON.stringify(row) + '\n');
  if (mode === 'select') {
    assert.equal(git('rev-parse', 'HEAD^1'), base);
    const required = selected(
      git('diff', '--name-only', '--no-renames', '-z', base + '...' + head, '--')
        .split('\0')
        .filter(Boolean),
    );
    appendFileSync(output, 'required=' + required + '\n');
    if (!required) publish(report('excluded', 'unrelated'));
    return;
  }
  const file = join(temp, 'save10-' + runId + '-' + attempt + '.json');
  if (mode === 'run') {
    let reason = 'startup';
    try {
      await run(value => {
        assert.ok(reasons.includes(value));
        reason = value;
        console.log('SAVE10 stage', reason);
      });
      writeFileSync(file, JSON.stringify(report('passed', 'verified')), { flag: 'wx' });
    } catch (error) {
      console.error('SAVE10 failure', reason, failureCategory(error), failureLine(error));
      writeFileSync(file, JSON.stringify(report('failed', reason)), { flag: 'wx' });
      process.exitCode = 1;
    }
    return;
  }
  assert.equal(mode, 'verify');
  let failure = 'missing';
  try {
    if (existsSync(file)) {
      failure = 'invalid';
      const row = JSON.parse(readFileSync(file, 'utf8'));
      if (reasons.includes(row.reason)) failure = row.reason;
      verifyReport(row, current);
      publish(report('passed', 'verified'));
      return;
    }
  } catch {
    // Only fixed diagnostic categories cross the CI boundary.
  }
  console.error('SAVE10 report rejected', failure);
  publish(report('failed', failure));
  process.exitCode = 1;
}

if (import.meta.main) await main(process.argv[2]);
