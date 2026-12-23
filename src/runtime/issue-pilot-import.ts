/** Read one issue through an operator-supplied, read-only GitHub MCP adapter.
 * The adapter must reject redirects and return the canonical URL, immutable
 * repository ID, pinned commit and a version covering the whole discussion.
 */
import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { matchesStore } from './issue-pilot-checkout.ts';
import { isObj, only } from './workspace-ui-repair-request.ts';

interface Registration {
  readonly project: string;
  readonly repositoryId: string;
  readonly commit: string;
  readonly revision: string;
}
export interface IssueSource extends Registration {
  readonly source: string;
  readonly timeoutMs?: number;
  readonly mcp: (input: { readonly project: string; readonly issue_number: number; readonly method: 'get' | 'get_comments'; readonly page: number }, signal: AbortSignal) => Promise<unknown>;
}
export interface ImportedIssue extends Registration {
  readonly url: string;
  readonly issueId: string;
  readonly title: string;
  readonly body: string;
  readonly comments: readonly string[];
  readonly digest: string;
}
type ImportResult = { readonly status: 'ready'; readonly report: ImportedIssue } | { readonly status: 'blocked' | 'incomplete'; readonly reason: string; readonly readUnavailable?: true };
function text(v: unknown, max: number): v is string {
  return typeof v === 'string' && v.isWellFormed() && Buffer.byteLength(v) <= max;
}
const decimal = (v: unknown): v is string => typeof v === 'string' && /^[1-9]\d{0,19}$/u.test(v);
const incomplete = { status: 'incomplete', reason: 'Discussion incomplete. Refresh the issue.' } as const;
const stale = { status: 'blocked', reason: 'Project or revision mismatch. Check the registration.' } as const;
function header(data: unknown, url: string, registration: Registration) {
  if (
    !isObj(data) ||
    !only(data, ['kind', 'url', 'repositoryId', 'commit', 'version', 'issueId', 'title', 'body', 'count', 'truncated']) ||
    data['kind'] !== 'issue' ||
    data['url'] !== url ||
    data['repositoryId'] !== registration.repositoryId ||
    data['commit'] !== registration.commit ||
    data['truncated'] !== false
  )
    return;
  const { issueId, version, title, body, count } = data;
  if (
    !decimal(issueId) ||
    !text(version, 128) ||
    !version.trim() ||
    !text(title, 512) ||
    !title.trim() ||
    !text(body, 8192) ||
    typeof count !== 'number' ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    count > 20
  )
    return;
  return { issueId, version, title, body, count };
}

/** Returns a fresh snapshot on each read. At most 20 comment pages and two envelope reads share one deadline. */
export function createIssueReader(config: IssueSource): (url: string, signal?: AbortSignal) => Promise<ImportResult> {
  const { source, project, repositoryId, commit, revision, mcp, timeoutMs = 8000 } = config;
  if (
    typeof source !== 'string' ||
    !isAbsolute(source) ||
    typeof project !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_.-]{1,100}$/u.test(project) ||
    /\/\.{1,2}$/u.test(project) ||
    !decimal(repositoryId) ||
    typeof commit !== 'string' ||
    typeof revision !== 'string' ||
    !/^[a-f0-9]{40}$/u.test(commit) ||
    !/^[a-f0-9]{64}$/u.test(revision) ||
    typeof mcp !== 'function' ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > 30000
  )
    throw Error('INVALID_ISSUE_REGISTRATION');
  const registration = { project, repositoryId, commit, revision };
  const prefix = 'https://github.com/' + project + '/issues/';
  return async (url, parent) => {
    const number = url.slice(prefix.length);
    if (!url.startsWith(prefix) || !decimal(number) || !Number.isSafeInteger(Number(number))) return { status: 'blocked', reason: 'Use an exact GitHub issue link for the registered project.' };
    const signal = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(parent ? [parent] : [])]);
    const stop = new Promise<null>(resolve => signal.addEventListener('abort', () => resolve(null), { once: true }));
    const read = async (method: 'get' | 'get_comments', page = 1) => {
      signal.throwIfAborted();
      const data = await Promise.race([stop, mcp({ project, issue_number: Number(number), method, page }, signal)]);
      signal.throwIfAborted();
      return data;
    };
    try {
      if (!matchesStore(source, revision)) return stale;
      const first = header(await read('get'), url, registration);
      if (!first) return incomplete;
      const { title, body, issueId, version, count } = first;
      const comments: string[] = [],
        ids: string[] = [];
      let total = Buffer.byteLength(title) + Buffer.byteLength(body);
      for (let page = 1; comments.length < count; page++) {
        const data = await read('get_comments', page);
        if (
          !isObj(data) ||
          !only(data, ['url', 'issueId', 'version', 'page', 'truncated', 'comments', 'next']) ||
          data['url'] !== url ||
          data['issueId'] !== issueId ||
          data['version'] !== version ||
          data['page'] !== page ||
          data['truncated'] !== false
        )
          return incomplete;
        const rows: unknown = data['comments'];
        if (!Array.isArray(rows) || !rows.length || rows.length > count - comments.length) return incomplete;
        for (const row of rows) {
          if (!isObj(row) || !only(row, ['id', 'body'])) return incomplete;
          const id = row['id'],
            comment = row['body'];
          if (!decimal(id) || BigInt(id) <= BigInt(ids.at(-1) ?? 0) || !text(comment, 4096) || !comment.trim() || (total += Buffer.byteLength(comment)) > 16384) return incomplete;
          ids.push(id);
          comments.push(comment);
        }
        if (data['next'] !== (comments.length === count ? null : page + 1)) return incomplete;
      }
      const last = header(await read('get'), url, registration);
      if (JSON.stringify(first) !== JSON.stringify(last) || !matchesStore(source, revision)) return stale;
      const report = { ...registration, url, issueId, title, body, comments: Object.freeze(comments) };
      const digest = createHash('sha256').update(JSON.stringify({ report, ids, version })).digest('hex');
      return { status: 'ready', report: Object.freeze({ ...report, digest }) };
    } catch {
      return { status: 'blocked', readUnavailable: true, reason: signal.aborted ? 'Read interrupted. Refresh the issue.' : 'Read unavailable. Check repository access and refresh.' };
    }
  };
}
