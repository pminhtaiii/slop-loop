import { realpathSync, mkdtempSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IssuePilotConfig } from '../../../src/runtime/issue-pilot.ts';
export const issueToken = 'controlled-issue-operator';

export function issueFixture(): ReturnType<typeof setup> {
  return setup();
}
function setup() {
  const source = realpathSync.native(mkdtempSync(join(tmpdir(), 'pilot-issue-')));
  for (const file of ['discounts.py', 'orders.py', 'pricing.py', 'test_store.py']) copyFileSync(join('scripts/pilot/target', file), join(source, file));
  const project = 'orchard/store',
    repositoryId = '9451',
    commit = 'a'.repeat(40);
  const url = 'https://github.com/' + project + '/issues/42';
  const issue = { title: 'Checkout pricing', body: 'How is SAVE10 applied?', issueId: '483', url, repositoryId, commit, kind: 'issue', version: 'v1', truncated: false };
  const comments = ['Two items at 500 cents each.', 'Please explain the total.'];
  const calls: string[] = [];
  const options = { reply: (data: unknown, signal: AbortSignal): unknown => (signal.aborted ? undefined : data) };
  const config: IssuePilotConfig = {
    project,
    repositoryId,
    commit,
    source,
    revision: '765e94aaddea6c05ee36dccd34d25a14ad78f2aaea722a0e53c977aac469f444',
    mcp: async (input, signal) => {
      calls.push(input.method);
      if (input.method === 'get') return options.reply({ ...issue, count: comments.length }, signal);
      const page = input.page;
      return options.reply(
        {
          url,
          issueId: issue.issueId,
          version: issue.version,
          page,
          truncated: false,
          comments: [{ id: String(100 + page), body: comments[page - 1] }],
          next: page === comments.length ? null : page + 1,
        },
        signal,
      );
    },
  };
  return { config, source, issue, comments, url, calls, options, close: () => rmSync(source, { recursive: true, force: true }) };
}
