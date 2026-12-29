import { checkpointPublication } from './session-checkpoint.mjs';
import { assertTicketReferences } from './managed-references.mjs';
import { randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { assertNoTrackedArtifacts } from '../ci/check-tracked-files.mjs';
import { ACTIVE_POLICY_ID } from '../ci/required-checks.mjs';
import { dataDirectory } from './agent-store.mjs';
import { assertAvailableNumber, assertAvailableBranch, assertNewDescription, assertNewSummary } from './pr-conventions.mjs';
import { githubRepository, withPublicationBody } from './publication-targets.mjs';
import { packageScriptCommand, runGate } from './workflow-gate.mjs';
import { changedLines } from './pr-workflow-status.mjs';
import { selectPublicationPolicy } from './publication-policy.mjs';

export async function publishCommand({ values, record, branch, repo, remote, git, find, inventoryExecute, targets, dependencies, call, save, gh, json }) {
  const { requestedMode, reason } = values.publication;
  const title = `${branch}: ${values.summary}`;
  const bodyPath = resolve(values['body-file']);
  if ((await stat(bodyPath)).size > 65_536) throw new Error('PR body exceeds 65536 bytes.');
  const body = await readFile(bodyPath, 'utf8');
  if (!body.trim() || Buffer.byteLength(body) > 65_536) throw new Error('PR body must contain 1–65536 bytes.');
  assertTicketReferences(title + '\n' + body, remote, number => json('api', 'repos/' + remote + '/issues/' + number));
  if (git('status', '--porcelain', '--untracked-files=all')) throw new Error('Commit the assigned changes before publishing; checkout must be clean.');
  assertNoTrackedArtifacts(git('ls-files', '-z'));
  const initialPr = find();
  if (record.pr && (!initialPr || initialPr.number !== record.pr)) throw new Error('Recorded PR is closed or replaced; start a new feature branch instead of resetting its budget.');
  if (initialPr && !record.pr && !record.publicationStarted) throw new Error('Existing PR has no local accounting; recover its workflow record before publishing.');
  const conventionVersion = record.conventionVersion ?? (!record.pr && !record.publicationStarted ? 2 : undefined);
  if (conventionVersion !== undefined && ![1, 2].includes(conventionVersion)) throw new Error('Unsupported convention version; retain accounting and inspect before publishing.');
  const newConventions = conventionVersion !== undefined;
  if (newConventions) {
    assertNewSummary(values.summary);
    assertNewDescription(body);
    const inventory = conventionVersion === 1 ? assertAvailableNumber : assertAvailableBranch;
    inventory({
      branch,
      targets,
      execute: inventoryExecute,
      root: repo.root,
      fresh: !record.pr && !record.publicationStarted,
      hasPr: Boolean(record.pr),
    });
  }
  git('fetch', '--no-tags', 'origin', 'refs/heads/main:refs/remotes/origin/main');
  const head = git('rev-parse', 'HEAD');
  if (
    dependencies.expectedCandidate &&
    (head !== dependencies.expectedCandidate.head || branch !== dependencies.expectedCandidate.branch || git('branch', '--show-current') !== dependencies.expectedCandidate.branch)
  )
    throw new Error('Checkout changed since job launch; publication refused before gates.');
  const [behind] = git('rev-list', '--left-right', '--count', `origin/main...${head}`).split(/\s+/).map(Number);
  if (behind > 0) throw new Error('Branch is behind main; integrate its changes before publishing.');
  const base = git('rev-parse', 'origin/main');
  const publicationPolicy = await selectPublicationPolicy({ requestedMode, reason, base, head, git });
  const { mode } = publicationPolicy;
  record.publicationMode = mode;
  record.publicationReason = publicationPolicy.reason;
  record.publicationProvenance = publicationPolicy.provenance;
  record.publicationPolicy = publicationPolicy;
  const size = changedLines(git('diff', '--numstat', '--no-renames', `origin/main...${head}`));
  if (!size.reviewable && !size.generated && !size.binaries) throw new Error('No changes against main.');
  if (record.localVerifiedHead === undefined && record.localVerification?.head) record.localVerifiedHead = record.localVerification.head;
  let localVerification;
  if (mode === 'full') {
    const gateLogs = {};
    const gate = async (name, argv, command = process.execPath) => {
      if (dependencies.execute) return call(command, argv, 600_000);
      const directory = await dataDirectory(repo, 'pr-workflow-logs');
      try {
        const result = await runGate({ name, command, args: argv, cwd: repo.root, logPath: resolve(directory, `${Date.now()}-${randomUUID()}-${name}.log`), report: dependencies.report });
        gateLogs[name] = result;
        return result.summary || 'Passed without output.';
      } catch (error) {
        if (error.gate) {
          record.gateLogs = { ...gateLogs, [name]: error.gate };
          await save();
        }
        throw error;
      }
    };
    const contextOutput = await gate('context', [resolve(repo.root, 'scripts/ci/check-context.mjs')]);
    const dependencyChanges = git(
      'diff',
      '--name-only',
      record.localVerifiedHead ?? 'origin/main',
      'HEAD',
      '--',
      'package.json',
      '**/package.json',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      '.npmrc',
      '.pnpmfile.cjs',
      'pnpmfile.cjs',
    );
    const installOutput = dependencyChanges
      ? await gate('dependencies', [resolve(repo.root, 'scripts/ci/check-dependency-install.mjs')])
      : 'Dependency inputs unchanged since the last locally verified head/base.';
    const runtimeOutput = await gate('runtime', [resolve(repo.root, 'scripts/ci/check-runtime.mjs')]);
    const contributorTests = packageScriptCommand('test:contributors');
    const testOutput = await gate('tests', contributorTests.args, contributorTests.command);
    localVerification = {
      head,
      context: contextOutput.slice(-2000),
      runtime: runtimeOutput.slice(-2000),
      dependencies: installOutput.slice(-2000),
      tests: testOutput.split('\n').slice(-10).join('\n'),
    };
    record.gateLogs = gateLogs;
  }
  if (git('status', '--porcelain', '--untracked-files=all') || git('rev-parse', 'HEAD') !== head || git('branch', '--show-current') !== branch)
    throw new Error('Checkout changed before push; inspect before publishing.');
  let pr = find();
  if (record.pr && (!pr || pr.number !== record.pr)) throw new Error('Recorded PR is closed or replaced; start a new feature branch instead of resetting its budget.');
  if (pr?.number !== initialPr?.number || pr?.headRefOid !== initialPr?.headRefOid) throw new Error('PR changed before publishing; inspect its current head.');
  if (localVerification) {
    record.localVerification = localVerification;
    record.localVerifiedHead = head;
  }
  // Git can fan a single push out to multiple URLs even when only origin is named.
  const pushUrls = git('remote', 'get-url', '--push', '--all', 'origin').split(/\r?\n/);
  if (pushUrls.length !== 1 || githubRepository(pushUrls[0]).toLowerCase() !== remote.toLowerCase()) throw new Error('Origin must have exactly one push URL for the public repository.');
  delete record.completion;
  record.publicationStarted = true;
  if (newConventions) record.conventionVersion = conventionVersion;
  await save();
  git('push', '--set-upstream', 'origin', `HEAD:refs/heads/${branch}`);
  record.publishedHead = head;
  record.checkPolicy = ACTIVE_POLICY_ID;
  await save();
  await withPublicationBody(repo, body, async frozenBodyPath => {
    if (pr) gh('pr', 'edit', String(pr.number), '--repo', remote, '--title', title, '--body-file', frozenBodyPath);
    else {
      gh('pr', 'create', '--repo', remote, '--head', branch, '--base', 'main', '--draft', '--title', title, '--body-file', frozenBodyPath);
      pr = find();
      if (!pr) throw new Error('PR created but lookup failed; rerun publish to recover.');
    }
  });
  Object.assign(record, { pr: pr.number, url: pr.url, head, publishedHead: head, size, status: 'PUBLISHED' });
  await save();
  await checkpointPublication(repo, record);
  if (values['request-review'] && record.requestedReviewHead !== head) {
    const request = `@coderabbitai review\n\n<!-- slop-loop-review:${head} -->`;
    const pages = json('api', '--paginate', '--slurp', `repos/${remote}/issues/${pr.number}/comments?per_page=100`);
    if (!pages.flat().some(comment => comment.body === request)) gh('pr', 'comment', String(pr.number), '--repo', remote, '--body', request);
    record.requestedReviewHead = head;
    await save();
  }
  return record;
}
