import { appendFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { failureCategory, failureLine, selected } from './repair.mjs';
import { openRevisionProvider } from './revision-provider.mjs';
import assert from 'node:assert/strict';
const scenarios = ['REGRESSION', 'FEEDBACK', 'EXHAUSTION'];
const report = (current, scenario, status, reason) => ({ ...current, scenario, path: 'tests/assurance/revision.mjs', job: 'assurance-revision', status, reason });
export function verifyRevisions(rows, current) {
  for (const value of [current.head, current.tree]) assert.match(value, /^[a-f0-9]{40}$/);
  for (const value of [current.run, current.attempt]) assert.match(value, /^[1-9]\d*$/);
  assert.deepEqual(
    rows,
    scenarios.map(scenario => report(current, scenario, 'passed', 'verified')),
  );
}

async function exercise(scenario, stage) {
  assert.equal(process.env.CI, 'true');
  assert.equal(process.platform, 'linux');
  assert.equal(process.env.HOME, process.env.TMPDIR);
  assert.ok(!Object.keys(process.env).some(key => /TOKEN|SECRET|API_KEY|AUTH|PROXY|CREDENTIAL/.test(key)));
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'studio-revision-')));
  const native = globalThis.fetch;
  let provider;
  try {
    provider = await openRevisionProvider(join(root, 'source'), scenario);
    globalThis.fetch = provider.transport;
    const { isolatedHost } = await import('./repair-host.mjs');
    const { revisionJourney } = await import('./revision-host.mjs');
    const { chromium } = await import('playwright');
    await isolatedHost(root, stage, (host, replay) => revisionJourney({ scenario, host, replay, stage, provider, chromium }));
  } finally {
    globalThis.fetch = native;
    await provider?.close();
    rmSync(root, { recursive: true, force: true });
  }
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16000000 }).trim();
async function main(mode, scenario) {
  const {
    ASSURANCE_HEAD: head,
    ASSURANCE_BASE: base,
    GITHUB_SHA: merge,
    GITHUB_RUN_ID: run,
    GITHUB_RUN_ATTEMPT: attempt,
    GITHUB_OUTPUT: output,
    GITHUB_STEP_SUMMARY: summary,
    RUNNER_TEMP: temp,
  } = process.env;
  assert.match(head, /^[a-f0-9]{40}$/);
  assert.equal(git('rev-parse', 'HEAD'), merge);
  assert.equal(git('rev-parse', 'HEAD^2'), head);
  const current = { head, tree: git('rev-parse', 'HEAD^{tree}'), run, attempt };
  const publish = row => appendFileSync(summary, JSON.stringify(row) + '\n');
  if (mode === 'select') {
    assert.equal(git('rev-parse', 'HEAD^1'), base);
    const required = selected(
      git('diff', '--name-only', '--no-renames', '-z', base + '...' + head, '--')
        .split('\0')
        .filter(Boolean),
    );
    appendFileSync(output, 'required=' + required + '\n');
    if (!required) for (const id of scenarios) publish(report(current, id, 'excluded', 'unrelated'));
    return;
  }
  const file = id => join(temp, 'revision-' + id + '-' + run + '-' + attempt + '.json');
  if (mode === 'run') {
    assert.ok(scenarios.includes(scenario));
    let stage = 'startup';
    try {
      await exercise(scenario, value => {
        assert.match(value, /^[a-z-]{1,32}$/);
        stage = value;
        console.log(scenario, 'stage', value);
      });
      writeFileSync(file(scenario), JSON.stringify(report(current, scenario, 'passed', 'verified')), { flag: 'wx' });
    } catch (error) {
      const line = error.stack?.split(/\/revision(?:-host|-provider)?\.mjs:/)[1]?.match(/^\d{1,6}/)?.[0];
      const reason = stage + '-' + failureCategory(error);
      console.error(scenario, reason, line ?? failureLine(error));
      writeFileSync(file(scenario), JSON.stringify(report(current, scenario, 'failed', reason)), { flag: 'wx' });
      process.exitCode = 1;
    }
    return;
  }
  assert.equal(mode, 'verify');
  const rows = scenarios.map(id => {
    try {
      const row = JSON.parse(readFileSync(file(id), 'utf8'));
      assert.deepEqual(row, report(current, id, 'passed', 'verified'));
      return row;
    } catch {
      return report(current, id, 'failed', 'missing-or-invalid');
    }
  });
  rows.forEach(publish);
  verifyRevisions(rows, current);
}
if (import.meta.main) await main(process.argv[2], process.argv[3]);
