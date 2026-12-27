import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { relevant } from '../../scripts/ci/e2e-policy.mjs';
import { openProvider, credential, model } from './repair-provider.mjs';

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
  const { workspace, compareFiles, verifyDelivery } = await import('./repair-host.mjs');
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
    await button('Resume').click();
    await journey.locator('h2').waitFor();
    assert.equal(await journey.locator('h2').innerText(), 'Completed');
    assert.match(await journey.innerText(), /Targeted and required regression checks passed\. Review accepted\./);
    assert.deepEqual(stages, ['start', 'decision', 'resume', 'decision', 'resume']);
    stage('receipt');
    const path = await verifyDelivery(host, initial, provider.evidence.review);
    replay(path, 900);
    assert.equal(blocked, 0);
    assert.equal(provider.rejected(), 0);
    assert.equal(calls.review, 1);
    assert.equal(calls.triage, 2);
    assert.equal(calls.decision, 1);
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
    await isolatedHost(root, (host, replay) => exercise(host, provider, replay, stage));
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
        reason = value;
      });
      writeFileSync(file, JSON.stringify(report('passed', 'verified')), { flag: 'wx' });
    } catch {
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
      if (['startup', 'isolation', 'baseline', 'studio', 'import', 'plan', 'patch', 'delivery', 'receipt'].includes(row.reason)) failure = row.reason;
      verifyReport(row, current);
      publish(report('passed', 'verified'));
      return;
    }
  } catch {
    // Only fixed diagnostic categories cross the CI boundary.
  }
  publish(report('failed', failure));
  process.exitCode = 1;
}

if (import.meta.main) await main(process.argv[2]);
