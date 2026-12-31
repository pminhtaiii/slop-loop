/** Authenticated GitHub.com operations run on the trusted host, outside the project. */
import { githubEnvironment } from './task-publication-environment.ts';
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import { createHead, type Push, type PushOutcome } from './task-publication-push.ts';

const run = promisify(execFile);
export interface Draft {
  readonly title: string;
  readonly body: string;
  readonly base: string;
  readonly head: string;
  readonly draft: true;
}
export type DraftOutcome = { status: 'created'; pull: unknown } | { status: 'rejected' | 'unknown' };
export interface PublicationHost {
  reviewPage?(input: { repository: string; number: number; connection: 'reviewThreads' | 'reviews' | 'comments' | 'replies'; cursor: string | null; thread?: string }): Promise<unknown>;
  github(path: string): Promise<unknown>;
  push?(input: Push): Promise<PushOutcome>;
  draft?(repository: string, input: Draft): Promise<DraftOutcome>;
}

function options() {
  return {
    cwd: homedir(),
    timeout: 12000,
    maxBuffer: 512 * 1024,
    windowsHide: true,
    env: githubEnvironment(),
  };
}
const api = ['api', '--hostname', 'github.com', '--method'];
export const githubHost: PublicationHost = {
  async reviewPage({ repository, number, connection, cursor, thread }) {
    const [owner, name] = repository.split('/');
    const fields = 'id author { login __typename } body updatedAt url';
    const page = 'pageInfo { hasNextPage endCursor }';
    const replies = connection === 'replies';
    const nodes = connection === 'reviewThreads' ? 'id isResolved isOutdated comments(first:50) { nodes { ' + fields + ' } ' + page + ' }' : fields + (connection === 'reviews' ? ' state' : '');
    const rows = (replies ? 'comments' : connection) + '(first:50, after:$cursor) { nodes { ' + nodes + ' } ' + page + ' }';
    const query =
      'query($owner:String!, $name:String!, $number:Int!, $cursor:String' +
      (replies ? ', $thread:ID!' : '') +
      ') { repository(owner:$owner, name:$name) { pullRequest(number:$number) { headRefOid baseRefOid ' +
      (replies ? '' : rows) +
      ' } } ' +
      (replies ? 'node(id:$thread) { ... on PullRequestReviewThread { id ' + rows + ' } }' : '') +
      ' }';
    const pending = run('gh', [...api, 'POST', 'graphql', '--input', '-'], options());
    pending.child.stdin?.on('error', () => {
      /* handled by the process result */
    });
    pending.child.stdin?.end(JSON.stringify({ query, variables: { owner, name, number, cursor, thread } }));
    return JSON.parse((await pending).stdout) as unknown;
  },
  async github(path) {
    const { stdout } = await run('gh', [...api, 'GET', path], options());
    return JSON.parse(stdout) as unknown;
  },
  push: input => createHead(input),
  async draft(repository, input) {
    const pending = run('gh', [...api, 'POST', 'repos/' + repository + '/pulls', '--input', '-', '--include'], options());
    pending.child.stdin?.on('error', () => {
      /* the process result determines the outcome */
    });
    pending.child.stdin?.end(JSON.stringify(input));
    const result = await pending.catch((error: unknown) => {
      if (error instanceof Error && 'stdout' in error && typeof error.stdout === 'string' && /^HTTP\/\S+ (?:400|401|403|404|409|422)\b/u.test(error.stdout)) return 'rejected';
      return 'unknown';
    });
    if (typeof result === 'string') return { status: result };
    const match = /^HTTP\/\S+ 201\b[\s\S]*?\r?\n\r?\n([\s\S]+)$/u.exec(result.stdout);
    return match?.[1] ? { status: 'created', pull: JSON.parse(match[1]) as unknown } : { status: 'unknown' };
  },
};
