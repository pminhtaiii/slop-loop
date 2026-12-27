import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
/** Protected E2E changes require sign-off on GitHub. CI runs the copy from the PR base. */
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';

const guarded =
  /^(?:tests\/e2e\/|scripts\/(?:pilot|e2e)\/|tests\/runtime\/(?:support\/|integration\/(?:.*\.browser\.mjs|(?:issue-|studio-|question-conversation|interrupted-provider-recovery-restart).*)|unit\/uc03-(?:repair|graph)\.test\.ts)|scripts\/(?:ci\/e2e-policy|agents\/e2e-completion)\.mjs$|tests\/ci\/e2e-policy\.test\.mjs$|\.github\/workflows\/end-to-end\.yml$)/i;
const enforcement = new Set([
  '.githooks/pre-commit',
  'scripts/ci/e2e-evidence.mjs',
  'tests/ci/e2e-evidence.test.mjs',
  'tests/ci/studio-guards.test.mjs',
  'scripts/agents/verification-receipt.mjs',
  'scripts/agents/pr-workflow-status.mjs',
  'scripts/agents/pr-workflow.mjs',
  'scripts/agents/merge-pr.mjs',
]);
const assurance =
  /^(?:config\/assurance-inventory\.json$|scripts\/ci\/assurance-|tests\/(?:assurance\/|ci\/assurance-)|\.github\/workflows\/(?:assurance-|studio-(?:intake|review)\.yml$)|.*browser(?:[-._][\w.-]+)?\.[cm]?[jt]sx?$)/i;
const protectedPath = path => guarded.test(path) || enforcement.has(path) || assurance.test(path);
export function relevant(paths) {
  return paths.some(
    path =>
      protectedPath(path) ||
      /^(?:src\/|tests\/runtime\/|config\/|docker\/|package\.json$|pnpm-(?:lock|workspace)\.yaml$|tsconfig.*\.json$|\.githooks\/|scripts\/agents\/verification-receipt\.mjs$)/i.test(path),
  );
}
// Git --no-renames represents a move as deletion plus addition.
export function protectedChanges(fields, base = 'HEAD', head = '') {
  const changed = [];
  if (fields.length % 2) throw Error('Malformed staged diff');
  for (let i = 0; i < fields.length; i += 2) {
    if (fields[i] === 'A') continue;
    const path = fields[i + 1];
    if (protectedPath(path)) changed.push(path);
    if (path === 'package.json') {
      const scripts = ref => JSON.parse(git('show', ref + ':package.json')).scripts ?? {};
      const before = scripts(base);
      const after = fields[i] === 'D' ? {} : scripts(head);
      if (Object.keys(before).some(key => key.startsWith('test:e2e') && before[key] !== after[key])) changed.push(path);
    }
  }
  return changed;
}
// GitHub disallows approving your own review. The PR author signs off in a
// standalone PR conversation comment, explicitly naming the reviewed commit.
export function approved(comments, head, author) {
  if (!author || !/^[a-f0-9]{40}$/.test(head)) return false;
  const decision = comments.findLast(
    c =>
      c.author?.__typename === 'User' &&
      c.author.login?.toLowerCase() === author.toLowerCase() &&
      ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(c.authorAssociation) &&
      [`/approve-e2e ${head}`, `/revoke-e2e ${head}`].includes(c.body?.trim()),
  );
  return decision?.lastEditedAt === null && decision.body.trim() === `/approve-e2e ${head}`;
}
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
function changes(...args) {
  const out = git('diff', '--no-renames', '--name-status', '-z', ...args, '--');
  return out ? out.slice(0, -1).split('\0') : [];
}
// lastEditedAt records edits even when a comment was changed within the same second.
export function reviewComments(repository, number, run = execFileSync) {
  const [owner, name] = repository.split('/');
  const query = `query($owner:String!, $name:String!, $number:Int!, $endCursor:String) {
    repository(owner:$owner, name:$name) {
      pullRequest(number:$number) {
        comments(first:100, after:$endCursor) {
          nodes { author { __typename login } authorAssociation lastEditedAt body }
          pageInfo { hasNextPage endCursor }
        }
      }
    }
  }`;
  const pages = JSON.parse(
    run('gh', ['api', 'graphql', '--paginate', '--slurp', '-f', 'query=' + query, '-f', 'owner=' + owner, '-f', 'name=' + name, '-F', 'number=' + number], {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    }),
  );
  return pages.flatMap((page, index) => {
    const comments = page.data?.repository?.pullRequest?.comments;
    if (page.errors?.length || !Array.isArray(comments?.nodes) || comments.pageInfo?.hasNextPage !== index < pages.length - 1) throw Error('Incomplete GitHub PR comment history');
    return comments.nodes;
  });
}
function ci() {
  const pr = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')).pull_request;
  if (!pr || !Number.isSafeInteger(pr.number) || !pr.user?.login || ![pr.head.sha, pr.base.sha].every(s => /^[a-f0-9]{40}$/.test(s)) || git('rev-parse', 'HEAD').trim() !== pr.head.sha)
    throw Error('Invalid pull request candidate');
  const fields = changes(pr.base.sha + '...' + pr.head.sha);
  const files = protectedChanges(fields, git('merge-base', pr.base.sha, pr.head.sha).trim(), pr.head.sha);
  if (files.length) {
    if (!approved(reviewComments(process.env.GITHUB_REPOSITORY, pr.number), pr.head.sha, pr.user.login))
      throw Error(`The PR author must review protected E2E changes and comment /approve-e2e ${pr.head.sha} before rerunning this job.`);
  }
  appendFileSync(process.env.GITHUB_OUTPUT, 'relevant=' + relevant(fields.filter((_, i) => i % 2)) + '\n');
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2];
  if (mode === 'ci') ci();
  else throw Error('Expected ci. Review protected changes on GitHub.');
}
