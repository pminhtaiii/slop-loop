/** Collect bounded, revision-bound GitHub connections. Never persist raw response bodies. */
import { digest, ensure } from './task-state.ts';
import { isObj } from './workspace-ui-repair-request.ts';
import { containsCredential } from './project-source.ts';
import type { PublicationHost } from './task-publication-cli.ts';
import type { PullIdentity } from './task-pr-github.ts';
import { label } from './task-pr-policy.ts';

export interface Feedback {
  id: string;
  version: string;
  openVersion: string;
  bodyDigest: string;
  author: string;
  human: boolean;
  url: string;
  summary: string;
  kind: string;
  state: string;
  thread?: string;
  resolved: boolean;
  outdated: boolean;
}

export async function feedback(host: PublicationHost, identity: PullIdentity, head: string, baseTip: string): Promise<Feedback[] | undefined> {
  if (!host.reviewPage) return;
  const items = new Map<string, Feedback>();
  let budget = 30;
  async function rows(connection: 'reviewThreads' | 'comments' | 'reviews' | 'replies', thread?: string, first?: unknown) {
    const result: Record<string, unknown>[] = [];
    let cursor: string | null = null;
    const seen = new Set<string>();
    for (;;) {
      let page = first;
      first = undefined;
      if (!page) {
        ensure(budget-- > 0 && host.reviewPage);
        const raw = await host.reviewPage({ repository: identity.target.repository, number: Number(identity.url.split('/').at(-1)), connection, cursor, ...(thread ? { thread } : {}) });
        ensure(isObj(raw) && !raw.errors && isObj(raw.data) && isObj(raw.data.repository) && isObj(raw.data.repository.pullRequest));
        const pr = raw.data.repository.pullRequest;
        ensure(pr.headRefOid === head && pr.baseRefOid === baseTip);
        if (thread) {
          ensure(isObj(raw.data.node) && raw.data.node.id === thread);
          page = raw.data.node.comments;
        } else page = pr[connection];
      }
      ensure(isObj(page) && Array.isArray(page.nodes) && page.nodes.length <= 50 && isObj(page.pageInfo));
      for (const node of page.nodes as unknown[]) {
        ensure(isObj(node));
        result.push(node);
      }
      const { hasNextPage, endCursor } = page.pageInfo;
      if (hasNextPage === false) return result;
      ensure(hasNextPage === true && typeof endCursor === 'string' && endCursor.length > 0 && endCursor.length <= 1024 && !seen.has(endCursor));
      seen.add(endCursor);
      cursor = endCursor;
    }
  }
  function add(node: Record<string, unknown>, kind: string, thread?: string, resolved = false, outdated = false) {
    const { author, url, body, updatedAt } = node;
    ensure(
      isObj(author) &&
        ['User', 'Bot', 'Organization', 'Mannequin'].includes(label(author.__typename)) &&
        typeof body === 'string' &&
        typeof updatedAt === 'string' &&
        Number.isFinite(Date.parse(updatedAt)),
    );
    ensure(typeof url === 'string' && url.startsWith(identity.url) && /^(?:\/files)?#(?:discussion_r|issuecomment-|pullrequestreview-)\d+$/u.test(url.slice(identity.url.length)));
    const id = label(node.id);
    const state = kind === 'reviews' ? label(node.state) : 'COMMENTED';
    const summary = containsCredential(body)
      ? 'Sensitive feedback withheld'
      : body
          .replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ')
          .trim()
          .slice(0, 320);
    const item = { id, author: label(author.login), human: author.__typename !== 'Bot', url, kind, state, ...(thread ? { thread } : {}), resolved, outdated };
    const version = digest([item, updatedAt, body]);
    ensure(!items.has(id) || items.get(id)?.version === version);
    items.set(id, { ...item, version, summary, openVersion: digest([{ ...item, resolved: false }, updatedAt, body]), bodyDigest: digest(body) });
    ensure(items.size <= 400);
  }
  for (const kind of ['reviews', 'comments'] as const) for (const row of await rows(kind)) add(row, kind);
  for (const row of await rows('reviewThreads')) {
    const thread = label(row.id);
    ensure(typeof row.isResolved === 'boolean' && typeof row.isOutdated === 'boolean' && isObj(row.comments));
    const comments = await rows('replies', thread, row.comments);
    ensure(comments.length > 0);
    for (const comment of comments) add(comment, 'inline', thread, row.isResolved, row.isOutdated);
  }
  return [...items.values()].sort((a, b) => Number(b.human) - Number(a.human) || a.id.localeCompare(b.id));
}
