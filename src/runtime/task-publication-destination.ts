/** Resolve a local project remote without accepting URLs or executable Git commands from the browser. */
import { readGit } from './project-source.ts';
import { ensure } from './task-state.ts';
import type { Offer } from './task-local-delivery.ts';
import type { PublicationHost } from './task-publication-cli.ts';
import { isObj } from './workspace-ui-repair-request.ts';

export interface Destination {
  readonly remote?: string;
  readonly base?: string;
  readonly head?: string;
}

function repository(url: string) {
  return /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_-][a-z0-9._-]{0,99}?)(?:\.git)?\/?$/iu.exec(url)?.[1]?.toLowerCase();
}

export function validBranch(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 150 && !value.includes('..') && value.split('/').every(part => /^[a-z0-9_][a-z0-9._-]*$/iu.test(part) && !/(?:\.lock|\.)$/iu.test(part));
}

async function sourceName(root: string, offer: Offer & { sourceBranch?: string }) {
  if (offer.source === 'main') return 'main';
  if (offer.source === 'delivered') return offer.branch.slice(11);
  if (offer.sourceBranch?.startsWith('refs/heads/')) return offer.sourceBranch.slice(11);
  const names = (await readGit(root, ['for-each-ref', '--points-at=' + offer.parent, '--format=%(refname:strip=2)', 'refs/heads/'])).toString().trim().split('\n');
  return names.length === 1 ? names[0] : undefined;
}

export async function localTarget(root: string, offer: Offer, input: Destination): Promise<{ remote: string; repository: string; base: string | undefined; head: string } | undefined> {
  const config = (await readGit(root, ['config', '--local', '--no-includes', '--list', '-z'])).toString().split('\0');
  const values = (key: string) => config.filter(row => row.startsWith(key + '\n')).map(row => row.slice(key.length + 1));
  const remotes = new Set(config.flatMap(row => /^remote\.(.+)\.url\n/u.exec(row)?.[1] ?? []));
  const candidates = [...remotes].filter(name => values('remote.' + name + '.url').some(url => repository(url)));
  const remote = input.remote ?? (candidates.includes('origin') ? 'origin' : candidates.length === 1 ? candidates[0] : undefined);
  if (!remote) return;
  ensure(/^[a-z0-9][a-z0-9._-]{0,99}$/iu.test(remote) && remotes.has(remote));
  const fetch = values('remote.' + remote + '.url'),
    push = values('remote.' + remote + '.pushurl');
  const repo = repository(fetch[0] ?? '');
  ensure(repo && fetch.length === 1 && push.length <= 1 && push.every(url => repository(url) === repo));
  let base = input.base;
  if (base === undefined) {
    const source = await sourceName(root, offer);
    if (!source && config.some(row => /^branch\..+\.gh-merge-base\n/u.test(row))) return;
    const configured = source ? values('branch.' + source + '.gh-merge-base') : [];
    ensure(configured.length <= 1);
    base = configured[0];
  }
  const head = input.head ?? 'repair/' + offer.taskId.slice(0, 12);
  ensure((base === undefined || validBranch(base)) && validBranch(head) && !/^(?:main|master|development|develop|studio(?:\/.*)?)$/iu.test(head));
  return { remote, repository: repo, base, head };
}

export interface GitHubTarget {
  readonly remote: string;
  readonly repository: string;
  readonly head: string;
  readonly base: string;
  readonly baseTip: string;
  readonly account: string;
  readonly accountId: number;
  readonly repositoryId: number;
  readonly visibility: 'public' | 'private' | 'internal';
}
export async function githubTarget(host: PublicationHost, target: NonNullable<Awaited<ReturnType<typeof localTarget>>>, pushed?: string): Promise<GitHubTarget> {
  const { remote, repository, head } = target;
  const prefix = 'repos/' + repository;
  const user = await host.github('user');
  ensure(isObj(user) && typeof user.login === 'string' && /^[a-z0-9_-]{1,100}$/iu.test(user.login) && typeof user.id === 'number' && Number.isSafeInteger(user.id) && user.id > 0);
  const repo = await host.github(prefix);
  ensure(
    isObj(repo) &&
      typeof repo.full_name === 'string' &&
      repo.full_name.toLowerCase() === repository &&
      typeof repo.id === 'number' &&
      Number.isSafeInteger(repo.id) &&
      repo.id > 0 &&
      isObj(repo.permissions) &&
      repo.permissions.push === true &&
      !repo.archived &&
      !repo.disabled,
  );
  const visibility = repo.visibility;
  ensure(visibility === 'public' || visibility === 'private' || visibility === 'internal');
  const base = target.base ?? repo.default_branch;
  ensure(validBranch(base) && head !== base && head !== repo.default_branch);
  const refs = async (name: string) => host.github(prefix + '/git/matching-refs/heads/' + name);
  const bases = await refs(base);
  ensure(Array.isArray(bases));
  const exact = bases.filter((item: unknown) => isObj(item) && item.ref === 'refs/heads/' + base);
  ensure(exact.length === 1);
  const ref: unknown = exact[0];
  ensure(isObj(ref) && ref.ref === 'refs/heads/' + base && isObj(ref.object) && ref.object.type === 'commit' && typeof ref.object.sha === 'string' && /^[a-f0-9]{40}$/u.test(ref.object.sha));
  // Git rejects both an occupied branch and a file/directory ref collision.
  const prefixName = head.split('/')[0];
  ensure(prefixName);
  const heads = await refs(pushed ? head : prefixName);
  const proposed = 'refs/heads/' + head;
  if (pushed) {
    ensure(Array.isArray(heads));
    const exact = heads.filter((row: unknown) => isObj(row) && row.ref === proposed);
    const row: unknown = exact[0];
    ensure(exact.length === 1 && isObj(row) && isObj(row.object) && row.object.type === 'commit' && row.object.sha === pushed);
  } else
    ensure(
      Array.isArray(heads) &&
        heads.every(
          (item: unknown) =>
            isObj(item) &&
            typeof item.ref === 'string' &&
            item.ref.startsWith('refs/heads/' + prefixName) &&
            item.ref !== proposed &&
            !item.ref.startsWith(proposed + '/') &&
            !proposed.startsWith(item.ref + '/'),
        ),
    );
  const rules = await host.github(prefix + '/rules/branches/' + encodeURIComponent(head));
  ensure(Array.isArray(rules) && rules.length === 0);
  return { remote, repository, head, base, baseTip: ref.object.sha, account: user.login, accountId: user.id, repositoryId: repo.id, visibility };
}
