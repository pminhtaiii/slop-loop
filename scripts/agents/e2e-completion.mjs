/** Require the public GitHub workflow at contributor completion for relevant changes. */
import { execFileSync } from 'node:child_process';
import { relevant } from '../ci/e2e-policy.mjs';

const workflow = '.github/workflows/end-to-end.yml';
export function assertEndToEnd(head, run, jobs) {
  if (!run || run.head_sha !== head || run.event !== 'pull_request' || run.status !== 'completed' || run.conclusion !== 'success' || run.path !== workflow)
    throw Error('End-to-end run missing, stale or unsuccessful for ' + head);
  for (const name of ['e2e-policy', 'e2e-core', 'e2e-integration']) {
    const matching = jobs.filter(job => job.name === name);
    if (matching.length !== 1 || matching[0].head_sha !== head || matching[0].status !== 'completed' || matching[0].conclusion !== 'success')
      throw Error(name + ' requires a current passing check for ' + head);
  }
}
export function requireEndToEnd(root, git, head) {
  // Unconfigured repositories have neither the workflow nor a development base containing it.
  const base = git('for-each-ref', '--format=%(objectname)', 'refs/remotes/origin/development');
  const configured = git('ls-files', '--', workflow);
  if (!configured && (!base || !git('ls-tree', '--name-only', base, '--', workflow))) return;
  if (!base || !configured) throw Error('End-to-end workflow or development base missing');
  const diff = git('diff', '--name-only', '--no-renames', '-z', base + '...' + head, '--');
  if (!relevant(diff.split('\0'))) return;
  const remote = git('remote', 'get-url', 'origin').match(/^(?:https:\/\/github\.com\/|git@github\.com:)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/)?.[1];
  if (!remote) throw Error('End-to-end run requires a GitHub origin');
  const api = path => JSON.parse(execFileSync('gh', ['api', 'repos/' + remote + '/actions/' + path], { cwd: root, timeout: 30000, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }));
  const run = api('runs?event=pull_request&head_sha=' + head + '&per_page=100').workflow_runs.find(r => r.path === workflow);
  const jobs = run ? api('runs/' + run.id + '/jobs?filter=latest&per_page=100').jobs : [];
  assertEndToEnd(head, run, jobs);
}
