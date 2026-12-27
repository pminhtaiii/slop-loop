/** Require the public GitHub workflow at contributor completion for relevant changes. */
import { applies, matchesTrigger } from '../ci/assurance-inventory.mjs';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workflow = '.github/workflows/end-to-end.yml';
const names = ['e2e-policy', 'e2e-core', 'e2e-integration'];
export function currentRun(runs, pr) {
  return runs.find(
    run => run.path === workflow && run.pull_requests?.some(link => link.number === pr.number && link.base?.ref === pr.base.ref && link.head?.ref === pr.head.ref && link.head?.sha === pr.head.sha),
  );
}
export function assertEndToEnd(head, run, jobs) {
  if (!run || run.head_sha !== head || run.event !== 'pull_request' || run.status !== 'completed' || run.conclusion !== 'success' || run.path !== workflow)
    throw Error('End-to-end run missing, stale or unsuccessful for ' + head);
  for (const name of names) {
    const matching = jobs.filter(job => job.name === name);
    if (matching.length !== 1 || matching[0].head_sha !== head || matching[0].status !== 'completed' || matching[0].conclusion !== 'success')
      throw Error(name + ' requires a current passing check for ' + head);
  }
}
// Run the trusted standalone policy independently of any instructions in the PR workflow.
export function baseScope(root, git, remote, pr) {
  const dir = mkdtempSync(join(tmpdir(), 'studio-policy-'));
  try {
    const policy = join(dir, 'base.mjs'),
      event = join(dir, 'event.json'),
      output = join(dir, 'result');
    writeFileSync(policy, git('show', pr.base.sha + ':scripts/ci/e2e-policy.mjs'));
    writeFileSync(event, JSON.stringify({ pull_request: pr }));
    execFileSync(process.execPath, [policy, 'ci'], { stdio: 'pipe', cwd: root, timeout: 30000, env: { ...process.env, GITHUB_REPOSITORY: remote, GITHUB_EVENT_PATH: event, GITHUB_OUTPUT: output } });
    const scope = readFileSync(output, 'utf8').trim();
    if (!['relevant=true', 'relevant=false'].includes(scope)) throw Error('Missing trusted E2E scope');
    return scope === 'relevant=true';
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function scopedChecks(api, pr) {
  const head = pr.head.sha;
  const runs = api('actions/runs?event=pull_request&head_sha=' + head + '&per_page=100').workflow_runs;
  const run = currentRun(
    runs.filter(r => r.event === 'pull_request' && r.head_sha === head),
    pr,
  );
  if (!run) return [undefined];
  const jobs = api('actions/runs/' + run.id + '/jobs?filter=latest&per_page=100').jobs;
  const result = names.map(name => {
    const matches = jobs.filter(job => job.name === name && job.head_sha === head && job.run_id === run.id);
    if (matches.length !== 1) return undefined;
    return { ...matches[0], details_url: matches[0].html_url };
  });
  if (run.status !== 'completed') return [undefined];
  if (result.includes(undefined) || run.conclusion !== 'success') {
    result.push({ name: 'End-to-end run', status: 'completed', conclusion: run.conclusion === 'success' ? 'incomplete' : run.conclusion, details_url: run.html_url });
  }
  return result;
}

export function studioChecks(root, git, head, number) {
  // Unconfigured repositories have neither the workflow nor a main base containing it.
  const base = git('for-each-ref', '--format=%(objectname)', 'refs/remotes/origin/main');
  const configured = git('ls-tree', '--name-only', head, '--', workflow);
  const adopted = base && git('ls-tree', '--name-only', base, '--', workflow);
  if (!configured && !adopted) return [];
  if (!base || !configured) throw Error('End-to-end workflow or main base missing');
  const remote = git('remote', 'get-url', 'origin').match(/^(?:https:\/\/github\.com\/|git@github\.com:)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/)?.[1];
  if (!remote) throw Error('End-to-end run requires a GitHub origin');
  const api = path => JSON.parse(execFileSync('gh', ['api', 'repos/' + remote + '/' + path], { cwd: root, timeout: 30000, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }));
  const branch = git('branch', '--show-current');
  const prs = api('pulls?state=open&base=main&head=' + encodeURIComponent(remote.split('/')[0] + ':' + branch));
  const pr = prs[0];
  if (prs.length !== 1 || !Number.isSafeInteger(pr.number) || pr.head.ref !== branch || pr.head.sha !== head || pr.base.ref !== 'main') throw Error('End-to-end run requires the current open main PR');
  if ((number !== undefined && number !== pr.number) || pr.base.sha !== base) throw Error('Studio PR identity or main base changed. Refresh main.');
  if (adopted) return policyChecks(root, git, remote, pr, api);
  return scopedChecks(api, pr);
}

// A rejected base policy blocks readiness, but must leave status and repair usable.
export function policyChecks(root, git, remote, pr, api) {
  try {
    if (!baseScope(root, git, remote, pr)) return [];
  } catch {
    return [{ name: 'E2E base policy', status: 'completed', conclusion: 'failure', details_url: pr.html_url + '/checks' }];
  }
  const config = 'config/assurance-inventory.json';
  if (!git('ls-tree', '--name-only', pr.head.sha, '--', config) && !git('ls-tree', '--name-only', pr.base.sha, '--', config)) return scopedChecks(api, pr);
  const rows = JSON.parse(git('show', pr.head.sha + ':' + config));
  const changes = git('diff', '--name-only', '--no-renames', '-z', pr.base.sha + '...' + pr.head.sha, '--').split('\0');
  const recovery = '.github/workflows/assurance-recovery.yml';
  const adopted = [pr.base.sha, pr.head.sha].some(ref => git('ls-tree', '--name-only', ref, '--', recovery));
  const jobs = adopted ? [['assurance-recovery', 'Kill and reopen the authenticated backend']] : [];
  return assuranceChecks(api, pr, rows, changes, jobs);
}

/** Check the latest PR runs, including conditionally triggered workflows. */
export function assuranceChecks(api, pr, rows, changes = [], additionalJobs = []) {
  const head = pr.head.sha;
  const runs = api('actions/runs?event=pull_request&head_sha=' + head + '&per_page=100').workflow_runs;
  const expected = new Map([['end-to-end', [...names, 'e2e-additional', 'e2e-skips'].map(name => [name, name === 'e2e-policy' ? null : 'Verify coverage'])]]);
  for (const row of rows) {
    if (!applies(row, changes)) continue;
    if (row.job.startsWith('assurance-')) expected.set(row.job, [[row.job, 'Verify ' + row.ids.join(' ')]]);
    if (row.when === 'intake' && matchesTrigger('intake', changes)) expected.set('studio-intake', [['studio-auto-repair', null]]);
    if (row.when === 'review' && matchesTrigger('review', changes)) expected.set('studio-review', [['checked-review', null]]);
  }
  for (const [job, step] of additionalJobs) expected.set(job, [[job, step]]);
  const checks = [];
  for (const [file, required] of expected) {
    const run = runs.find(
      r =>
        r.path === '.github/workflows/' + file + '.yml' &&
        r.event === 'pull_request' &&
        r.head_sha === head &&
        r.pull_requests?.some(link => link.number === pr.number && link.head?.sha === head && link.head?.ref === pr.head.ref && link.base?.sha === pr.base.sha && link.base?.ref === pr.base.ref),
    );
    if (!run || !Number.isSafeInteger(run.run_attempt) || run.status !== 'completed') {
      checks.push(undefined);
      continue;
    }
    if (run.conclusion !== 'success') {
      checks.push({ name: file, status: 'completed', conclusion: run.conclusion, details_url: run.html_url });
      continue;
    }
    const jobs = api('actions/runs/' + run.id + '/jobs?filter=latest&per_page=100').jobs;
    for (const [name, step] of required) {
      const matches = jobs.filter(job => job.name === name);
      const job = matches[0];
      if (
        matches.length !== 1 ||
        job.head_sha !== head ||
        job.run_id !== run.id ||
        job.run_attempt !== run.run_attempt ||
        (step && !job.steps?.some(s => s.name === step && s.conclusion === 'success'))
      ) {
        checks.push({ name, status: 'completed', conclusion: 'incomplete', details_url: run.html_url });
      } else checks.push({ ...job, details_url: job.html_url });
    }
  }
  return checks;
}

export function requireEndToEnd(root, git, head) {
  const checks = studioChecks(root, git, head);
  if (checks.some(job => job?.status !== 'completed' || job.conclusion !== 'success')) throw Error('End-to-end evidence missing, stale or unsuccessful for ' + head);
}
