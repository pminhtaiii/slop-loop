// Executes the explicitly authorized public-first PR pair merge procedure.
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, withLock } from './agent-store.mjs';
import { execute } from './pr-workflow.mjs';
import { publicationTargets, withPublicationBody } from './publication-targets.mjs';
import { featureBranch, validSummary } from './pr-conventions.mjs';

const usage = 'Usage: node scripts/agents/merge-pair.mjs --pr <number> --authorized-pr <same number> [--root <checkout>]';
const fullSha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;

/** Requires matching --pr/--authorized-pr and retained local PR identity before any remote IO.
 * The repeated flag guards against typos; authority comes from the coordinator's explicit
 * per-PR merge instruction plus the retained pr-workflow record.
 * All subprocesses (including workflow status/publication) use the injected executor in tests.
 */
export async function runMergePair(args, dependencies = {}) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) return { usage };
  const values = {};
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index]?.slice(2);
    const value = args[index + 1];
    if (!args[index].startsWith('--') || !['pr', 'authorized-pr', 'root'].includes(name) || values[name] !== undefined || !value || value.startsWith('--')) throw new Error(usage);
    values[name] = value;
  }
  if (!/^[1-9]\d*$/.test(values.pr ?? '') || values.pr !== values['authorized-pr']) throw new Error(`Per-PR authorization must name the requested public PR. ${usage}`);
  const root = resolve(values.root ?? resolve(dirname(fileURLToPath(import.meta.url)), '../..'));
  const call = (binary, argv) => (dependencies.execute ?? execute)(binary, argv, root, binary === process.execPath ? 900_000 : 120_000);
  const git = (...argv) => call('git', argv);
  const gh = (...argv) => call('gh', argv);
  const json = (...argv) => JSON.parse(gh(...argv));
  if (resolve(git('rev-parse', '--show-toplevel')) !== root) throw new Error('Root must be the Git checkout root.');
  const primary = git('worktree', 'list', '--porcelain', '-z').split('\0')[0];
  if (!primary.startsWith('worktree ')) throw new Error('A primary checkout is required.');
  const repo = { root, primary: primary.slice(9) };
  const branch = git('symbolic-ref', '--quiet', '--short', 'HEAD');
  if (!featureBranch.test(branch)) throw new Error('A feature branch is required.');
  const path = resolve(repo.primary, '.agent-work/pr-workflow', `${branch.slice(5)}.json`);
  const checkRecord = record => {
    if (record.schemaVersion !== 1 || record.branch !== branch || record.base !== 'development' || String(record.pr) !== values.pr)
      throw new Error('Per-PR authorization does not match the retained public PR identity.');
  };
  const initial = await readJson(path);
  checkRecord(initial);
  const targets = await publicationTargets(repo, (binary, argv) => call(binary, argv));
  if (!targets || targets.primary.repository !== initial.repository) throw new Error('Configured pair does not match the retained public repository.');
  return withLock(`${path}.merge-pair.lock`, async () => {
    const record = await readJson(path);
    checkRecord(record);
    if (record.repository !== targets.primary.repository) throw new Error('Per-PR authorization repository changed.');
    const workflow = (...argv) => JSON.parse(call(process.execPath, [resolve(root, 'scripts/agents/pr-workflow.mjs'), ...argv, '--root', root]));
    const view = (number, repository) =>
      json('pr', 'view', String(number), '--repo', repository, '--json', 'number,state,headRefName,headRefOid,baseRefName,isDraft,mergeable,mergeStateStatus,title,body,mergeCommit');
    if (git('status', '--porcelain', '--untracked-files=all')) throw new Error('merge-pair requires a clean checkout.');
    git('fetch', '--no-tags', 'origin', 'refs/heads/development:refs/remotes/origin/development');
    const [behind] = git('rev-list', '--left-right', '--count', 'origin/development...HEAD').split(/\s+/).map(Number);
    if (!Number.isSafeInteger(behind) || behind < 0) throw new Error('Could not determine development freshness.');
    if (behind > 0) {
      const pr = view(record.pr, record.repository);
      const summary = pr.title?.startsWith(`${branch}: `) ? pr.title.slice(branch.length + 2) : '';
      if (pr.state !== 'OPEN' || pr.number !== record.pr || pr.headRefName !== branch || pr.baseRefName !== 'development' || pr.headRefOid !== git('rev-parse', 'HEAD') || !validSummary(summary))
        throw new Error('Public PR identity or summary changed before refresh.');
      git('merge', '--no-edit', 'origin/development');
      await withPublicationBody(repo, pr.body, body => workflow('publish', '--body-file', body, '--summary', summary, '--mode', 'push-only', '--reason', 'Authorized merge-pair development refresh'));
    }
    let status = workflow('status');
    const head = git('rev-parse', 'HEAD');
    const mirror = status.submission;
    const validateStatus = current => {
      if (
        current.pr !== record.pr ||
        current.head !== head ||
        !fullSha.test(head) ||
        current.submission?.repository !== targets.submission.repository ||
        current.submission.sourceHead !== head ||
        !Number.isSafeInteger(mirror?.number) ||
        mirror.number < 1 ||
        !fullSha.test(mirror?.head ?? '') ||
        current.submission.head !== mirror.head ||
        current.submission.number !== mirror.number
      )
        throw new Error('Workflow status does not identify the current published pair.');
      if (current.failedChecks?.length) throw new Error(`Failed required checks: ${current.failedChecks.map(check => `${check.name} (${check.conclusion})`).join(', ')}`);
      if (!['READY_FOR_HUMAN', 'AWAITING_HUMAN_MERGE', 'WAITING_CI'].includes(current.status)) throw new Error(`${current.status}: ${current.reason ?? 'Public required checks are not ready.'}`);
      if (!['MERGE_AFTER_FIXES', 'MERGE_WITHOUT_REVIEW'].includes(current.reviewPolicy?.decision))
        throw new Error(`${current.reviewPolicy?.decision ?? 'MISSING_REVIEW_POLICY'}: ${current.reviewPolicy?.reason ?? 'Review policy unavailable.'}`);
    };
    validateStatus(status);
    const checkRuns = (repository, sha) => json('api', '--paginate', '--slurp', `repos/${repository}/commits/${sha}/check-runs?per_page=100`).flatMap(page => page.check_runs);
    const metadata = () =>
      checkRuns(record.repository, head)
        .filter(check => check.name === 'pr-metadata' && check.head_sha === head && check.app?.slug === 'github-actions')
        .sort((left, right) => right.id - left.id)[0];
    const beforeReady = metadata();
    let publicReadied = false;
    const pair = [
      [record.pr, record.repository, head, targets.primary.base],
      [mirror.number, mirror.repository, mirror.head, targets.submission.base],
    ];
    const inspect = ([number, repository, sha, base], final = false) => {
      const pr = view(number, repository);
      if (
        pr.number !== number ||
        pr.state !== 'OPEN' ||
        pr.headRefName !== branch ||
        pr.baseRefName !== base ||
        pr.headRefOid !== sha ||
        pr.mergeable === 'CONFLICTING' ||
        pr.mergeStateStatus === 'BEHIND' ||
        (final && (pr.isDraft || pr.mergeable !== 'MERGEABLE'))
      )
        throw new Error(`PR ${number} identity, head or merge readiness changed.`);
      return pr;
    };
    for (const entry of pair) {
      const [number, repository] = entry;
      if (inspect(entry).isDraft) {
        gh('pr', 'ready', String(number), '--repo', repository);
        if (number === record.pr && repository === record.repository) publicReadied = true;
      }
    }
    const now = dependencies.now ?? (() => performance.now());
    const deadline = now() + 2_700_000; // runtime-tests CI regularly exceeds 10 minutes
    while (true) {
      status = workflow('status');
      validateStatus(status);
      const latest = metadata();
      if (latest?.status === 'completed' && latest.conclusion !== 'success') throw new Error(`Failed required checks: pr-metadata (${latest.conclusion})`);
      const restarted = !publicReadied || (latest && latest.id > (beforeReady?.id ?? 0));
      if (restarted && latest?.status === 'completed' && latest.conclusion === 'success' && ['READY_FOR_HUMAN', 'AWAITING_HUMAN_MERGE'].includes(status.status)) break;
      if (now() >= deadline) throw new Error('Timed out waiting for final-head required checks, including pr-metadata after ready.');
      await (dependencies.sleep ?? (ms => new Promise(done => setTimeout(done, ms))))(Math.min(15_000, deadline - now()));
    }
    const ci = checkRuns(mirror.repository, mirror.head).map(check => {
      const failed = check.conclusion && !['success', 'neutral', 'skipped'].includes(check.conclusion);
      const annotations =
        failed && check.output?.annotations_count > 0 ? json('api', '--paginate', '--slurp', `repos/${mirror.repository}/check-runs/${check.id}/annotations?per_page=100`).flat() : [];
      const reason = [check.output?.summary, check.output?.text, check.output?.title, ...annotations.flatMap(item => [item.message, item.title, item.raw_details])].filter(Boolean).join('\n');
      return {
        name: check.name,
        status: check.status,
        conclusion: check.conclusion,
        url: check.details_url,
        reason: reason.slice(0, 2000),
        billingFailure: Boolean(failed && /billing|spending limit|account locked/iu.test(reason)),
      };
    });
    const failures = ci.filter(check => check.conclusion && !['success', 'neutral', 'skipped'].includes(check.conclusion) && !check.billingFailure);
    if (failures.length) throw new Error(`Failed mirror checks: ${failures.map(check => `${check.name} (${check.conclusion})`).join(', ')}`);
    if (git('rev-parse', 'HEAD') !== head || git('symbolic-ref', '--quiet', '--short', 'HEAD') !== branch || git('status', '--porcelain', '--untracked-files=all'))
      throw new Error('Checkout changed before merge.');
    for (const entry of pair) inspect(entry, true);
    const merged = [];
    for (const [number, repository, sha] of pair) {
      try {
        gh('pr', 'merge', String(number), '--repo', repository, '--merge', '--match-head-commit', sha);
        const pr = view(number, repository);
        if (pr.state !== 'MERGED' || pr.headRefOid !== sha || !fullSha.test(pr.mergeCommit?.oid ?? '')) throw new Error(`PR ${number} merge commit could not be confirmed.`);
        merged.push({ number, head: sha, mergeCommit: pr.mergeCommit.oid });
      } catch (error) {
        const context = merged.length ? `Public PR ${merged[0].number} merged as ${merged[0].mergeCommit}; mirror merge failed` : `Public PR ${number} merge failed or could not be confirmed`;
        throw new Error(`${context}: ${error.message}`, { cause: error });
      }
    }
    return { status: 'MERGED', public: merged[0], mirror: { ...merged[1], ciInformational: true, ci } };
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runMergePair(process.argv.slice(2))
    .then(result => console.log(JSON.stringify(result, null, 2)))
    .catch(error => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
