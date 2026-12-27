/** Restart Chrome and the production issue backend around a durable, approved SAVE10 repair. */
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failureCategory, failureLine, selected } from './repair.mjs';
import { startRecoveryBackend } from './recovery-http.mjs';

const identity = { job: 'assurance-restart', path: 'tests/assurance/restart.mjs', scenario: 'RESTART' };

export function verifyRestart(row, current) {
  assert.match(current.head, /^[a-f0-9]{40}$/);
  assert.match(current.tree, /^[a-f0-9]{40}$/);
  assert.match(current.run, /^[1-9]\d*$/);
  assert.match(current.attempt, /^[1-9]\d*$/);
  assert.deepEqual(row, { ...current, ...identity, status: 'passed', reason: 'verified' });
}

export function verifyHistory(displayed, milestones) {
  assert.equal(displayed, milestones.map(m => m.kind + ' · ' + m.outcome).join('\n'));
  assert.equal(milestones.filter(m => m.kind === 'patch_applied').length, 1);
  assert.ok(milestones.some(m => m.kind === 'patch_applied' && m.outcome === 'success'));
}

const refused = 'Repair recovery unavailable. Check owner state.';
const approved = 'Approved. Resume explicitly to continue.';
const silent = { decision: 0, triage: 0, coder: 0, review: 0 };

function assertQuiet(snapshot) {
  assert.deepEqual(snapshot.calls, silent);
  assert.deepEqual(snapshot.stages, []);
  assert.deepEqual(snapshot.accepted, []);
  assert.equal(snapshot.rejected, 0);
}

async function visit(backend, token, drive) {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ channel: 'chrome', args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  try {
    const page = await browser.newPage({ serviceWorkers: 'block' });
    page.setDefaultTimeout(240000);
    let blocked = 0;
    await page.route('**/*', route => {
      if (new URL(route.request().url()).origin === backend.url) return route.continue();
      blocked++;
      return route.abort();
    });
    await page.goto(backend.url + '/conversation/issues');
    await page.fill('#token', token);
    await page.fill('#issue-url', backend.issueUrl);
    const journey = page.locator('#journey');
    const api = backend.url + '/api/conversations/issues';
    const click = async name => {
      const [response] = await Promise.all([
        page.waitForResponse(res => res.url() === api && res.request().method() === 'POST' && !!res.request().postDataJSON().action),
        page.getByRole('button', { name, exact: true }).click(),
      ]);
      assert.equal(response.status(), 200);
      const { result, report, status } = await response.json();
      assert.equal(status, 'ready');
      assert.equal(report.digest, backend.digest);
      assert.equal(report.url, backend.issueUrl);
      await journey.locator('h2').filter({ hasText: result.message }).waitFor();
      assert.equal(await journey.locator('h2').textContent(), result.message);
      assert.ok((await page.locator('#revision').textContent()).includes(backend.digest));
      return result;
    };
    await drive({ page, journey, click, api });
    assert.equal(blocked, 0);
  } finally {
    await browser.close();
  }
}

async function exercise(host, replay, config, stage) {
  const { workspace, compareFiles, verifyDelivery } = await import('./repair-host.mjs');
  const { openIssueCheckpoints } = await import('../../src/runtime/issue-pilot-checkpoint.ts');
  const token = randomUUID();
  let initial, applied, stale, prior;
  stage('original');
  const original = await startRecoveryBackend(host, config, token, 'record');
  const record = () => {
    const db = openIssueCheckpoints(config.selectedStore, 'read');
    try {
      return db.read(original.digest);
    } finally {
      db.close();
    }
  };
  try {
    await visit(original, token, async ({ click, journey }) => {
      stage('plan');
      await click('Open issue');
      await click('Start isolated repair');
      initial = await workspace(host);
      compareFiles(host, initial.path, false);
      assert.equal((await click('Approve')).message, approved);
      stage('apply');
      await click('Resume');
      applied = await workspace(host);
      assert.deepEqual(applied.ids, initial.ids);
      assert.equal(applied.path, initial.path);
      assert.notEqual(applied.revision, initial.revision);
      compareFiles(host, applied.path, true);
      stage('checkpoint');
      const decision = await click('Approve');
      assert.equal(decision.message, approved);
      assert.ok(await journey.getByRole('button', { name: 'Resume' }).isVisible());
      stale = decision.actions.find(item => item.label === 'Resume').action;
      assert.ok(stale.token);
      prior = await original.snapshot();
    });
  } finally {
    await original.kill();
  }

  const paused = record();
  assert.equal(paused.status, 'paused');
  const saved = JSON.parse(paused.facts);
  const frozen = await workspace(host);
  for (const id of ['taskId', 'workspaceId', 'runId']) assert.equal(saved[id], initial.ids[id]);
  const unchanged = async () => {
    assert.deepEqual(record(), paused);
    const current = await workspace(host);
    assert.deepEqual(current.ids, initial.ids);
    assert.deepEqual(current.state, frozen.state);
    assert.equal(current.revision, applied.revision);
    compareFiles(host, current.path, true);
  };
  await unchanged();

  const reopen = async (operator, drive) => {
    const backend = await startRecoveryBackend(host, config, operator, 'reopen');
    try {
      assert.notEqual(backend.pid, original.pid);
      assert.equal(backend.issueUrl, original.issueUrl);
      assert.equal(backend.digest, original.digest);
      await visit(backend, operator, drive);
      return await backend.snapshot();
    } finally {
      await backend.kill();
    }
  };
  stage('foreign');
  const foreign = await reopen(randomUUID(), async ({ click, journey }) => {
    assert.equal((await click('Open issue')).message, refused);
    assert.equal(await journey.locator('button,pre').count(), 0);
  });
  assertQuiet(foreign);
  await unchanged();

  let completed;
  stage('replacement');
  const after = await reopen(token, async ({ page, api, click, journey }) => {
    stage('stale');
    const response = await page.request.post(api, {
      headers: { 'x-operator-token': token },
      data: { url: original.issueUrl, digest: original.digest, action: stale },
      maxRedirects: 0,
    });
    assert.equal(response.status(), 200);
    assert.equal((await response.json()).result.message, refused);
    await unchanged();
    stage('pending');
    const pending = await click('Open issue');
    assert.equal(pending.message, approved);
    verifyHistory(await journey.locator('pre').textContent(), saved.milestones);
    assert.deepEqual(await journey.locator('button').allTextContents(), ['Resume']);
    assert.ok(pending.actions[0].action.token);
    assert.notEqual(pending.actions[0].action.token, stale.token);
    await unchanged();
    stage('resume');
    completed = await click('Resume');
    assert.equal(completed.message, 'Completed');
    assert.equal(completed.outcome, 'delivered');
    assert.equal(await journey.locator('pre').textContent(), completed.details);
  });

  stage('accounting');
  assert.equal(after.rejected, 0);
  assert.deepEqual(after.stages, ['resume']);
  assert.deepEqual(after.calls, { ...silent, review: 1 });
  assert.equal(after.budget.unknown, false);
  assert.equal(after.budget.calls, prior.budget.calls + 1);
  assert.deepEqual(after.budget.entries.slice(0, prior.budget.calls), prior.budget.entries);
  const path = await verifyDelivery(host, initial, after.review, stage, after);
  replay(path, 900);
  stage('delivery');
  const delivered = record();
  assert.equal(delivered.status, 'delivered');
  const receipt = JSON.parse(delivered.facts);
  for (const id of ['taskId', 'workspaceId', 'runId', 'experimentId']) assert.equal(receipt[id], saved[id]);
  assert.equal(receipt.patch, after.review.untrustedEvidence.find(item => item.path === 'review/diff.patch').content);
  assert.equal(completed.details, 'Targeted and required regression checks passed. Review accepted.\n' + receipt.patch);
  const before = await workspace(host);
  stage('receipt-reopen');
  const final = await reopen(token, async ({ click, journey }) => {
    assert.deepEqual(await click('Open issue'), completed);
    assert.equal(await journey.locator('pre').textContent(), completed.details);
    assert.equal(await journey.locator('button').count(), 0);
  });
  assertQuiet(final);
  assert.deepEqual(record(), delivered);
  const settled = await workspace(host);
  assert.deepEqual(settled.ids, initial.ids);
  assert.equal(settled.revision, applied.revision);
  assert.deepEqual(settled.state, before.state);
  assert.equal(settled.state.node, 'Deliver');
}

async function run(stage) {
  assert.equal(process.env.CI, 'true');
  assert.equal(process.platform, 'linux');
  assert.equal(process.env.HOME, process.env.TMPDIR);
  assert.ok(!Object.keys(process.env).some(key => /TOKEN|SECRET|API_KEY|AUTH|PROXY|CREDENTIAL/.test(key)));
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'studio-browser-restart-')));
  const native = globalThis.fetch;
  try {
    globalThis.fetch = (url, init) => {
      const target = new URL(url);
      assert.equal(target.protocol, 'http:');
      assert.equal(target.hostname, '127.0.0.1');
      return native(target, { ...init, redirect: 'error' });
    };
    const { isolatedHost } = await import('./repair-host.mjs');
    await isolatedHost(root, stage, (host, replay, config) => exercise(host, replay, config, stage));
  } finally {
    globalThis.fetch = native;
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
  const file = join(temp, 'restart-' + runId + '-' + attempt + '.json');
  if (mode === 'run') {
    let stage = 'startup';
    try {
      await run(value => {
        assert.match(value, /^[a-z-]{1,32}$/);
        stage = value;
        console.log('RESTART stage', stage);
      });
      writeFileSync(file, JSON.stringify(report('passed', 'verified')), { flag: 'wx' });
    } catch (error) {
      const line = error.stack?.split(import.meta.url)[1]?.match(/^:(\d{1,6}):/)?.[1];
      console.error('RESTART failure', stage, failureCategory(error), line ?? failureLine(error));
      writeFileSync(file, JSON.stringify(report('failed', stage)), { flag: 'wx' });
      process.exitCode = 1;
    }
    return;
  }
  assert.equal(mode, 'verify');
  try {
    verifyRestart(JSON.parse(readFileSync(file, 'utf8')), current);
  } catch {
    publish(report('failed', 'missing-or-invalid'));
    process.exitCode = 1;
    return;
  }
  publish(report('passed', 'verified'));
}
if (import.meta.main) await main(process.argv[2]);
