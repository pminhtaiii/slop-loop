import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
/** Shared staged and CI change policy. CI runs the copy from the PR base. */
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';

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
const protectedPath = path => guarded.test(path) || enforcement.has(path);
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
      c.user?.type === 'User' &&
      c.user.login?.toLowerCase() === author.toLowerCase() &&
      ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(c.author_association) &&
      [`/approve-e2e ${head}`, `/revoke-e2e ${head}`].includes(c.body?.trim()),
  );
  return decision?.body.trim() === `/approve-e2e ${head}`;
}
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
function changes(...args) {
  const out = git('diff', '--no-renames', '--name-status', '-z', ...args, '--');
  return out ? out.slice(0, -1).split('\0') : [];
}
function version() {
  const head = spawnSync('git', ['rev-parse', '--verify', 'HEAD'], { encoding: 'utf8' });
  return (head.stdout.trim() || 'initial') + ' ' + git('write-tree').trim();
}
async function staged(confirm) {
  const key = version();
  const files = protectedChanges(changes('--cached'));
  if (!files.length) return;
  const receipt = git('rev-parse', '--git-path', 'e2e-approval').trim();
  if (!confirm) {
    if (existsSync(receipt) && readFileSync(receipt, 'utf8') === key) return;
    throw Error('Obtain explicit permission for protected E2E changes. A human must inspect git diff --cached and run node scripts/ci/e2e-policy.mjs approve. ' + JSON.stringify(files));
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error('Interactive human confirmation required');
  const input = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await input.question('Protected changes ' + JSON.stringify(files) + '\nType APPROVE after reviewing this staged diff: ');
    if (answer !== 'APPROVE' || key !== version()) throw Error('Approval declined or staged diff changed');
    writeFileSync(receipt, key);
  } finally {
    input.close();
  }
}
function ci() {
  const pr = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')).pull_request;
  if (!pr || !Number.isSafeInteger(pr.number) || !pr.user?.login || ![pr.head.sha, pr.base.sha].every(s => /^[a-f0-9]{40}$/.test(s)) || git('rev-parse', 'HEAD').trim() !== pr.head.sha)
    throw Error('Invalid pull request candidate');
  const fields = changes(pr.base.sha + '...' + pr.head.sha);
  const files = protectedChanges(fields, git('merge-base', pr.base.sha, pr.head.sha).trim(), pr.head.sha);
  if (files.length) {
    const pages = execFileSync('gh', ['api', '--paginate', '--slurp', 'repos/' + process.env.GITHUB_REPOSITORY + '/issues/' + pr.number + '/comments?per_page=100'], {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    });
    if (!approved(JSON.parse(pages).flat(), pr.head.sha, pr.user.login))
      throw Error(`The PR author must review protected E2E changes and comment /approve-e2e ${pr.head.sha} before rerunning this job.`);
  }
  appendFileSync(process.env.GITHUB_OUTPUT, 'relevant=' + relevant(fields.filter((_, i) => i % 2)) + '\n');
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2];
  if (mode === 'ci') ci();
  else if (mode === 'approve' || mode === 'staged') await staged(mode === 'approve');
  else throw Error('Expected staged, approve or ci');
}
