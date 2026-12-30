import test from 'node:test';
import assert from 'node:assert/strict';
import { assertTicketReferences } from '../../scripts/agents/managed-references.mjs';

const repo = 'org/app';
const issue = number => ({ number, body: number === 17 ? '<!-- paired-issue:sha256:' + 'a'.repeat(64) + ' -->' : 'ordinary' });
for (const text of ['Closes #17', 'fixed: ORG/App#17', 'Resolve https://github.com/org/app/issues/17', 'Fixes #4, #17', 'CLOSES: #17']) {
  test(text, () => assert.throws(() => assertTicketReferences(text, repo, issue), /Refs #17/));
}
test('preserve ordinary administration and non-closing links without unnecessary lookups', () => {
  const seen = [];
  assertTicketReferences('Refs #17, closes #4. Fixes other/app#17. Resolved #4', repo, n => {
    seen.push(n);
    return issue(n);
  });
  assert.deepEqual(seen, [4]);
});
test('fail closed on unavailable or mismatched identity', () => {
  for (const read of [
    () => undefined,
    () => issue(5),
    () => {
      throw new Error('offline');
    },
  ])
    assert.throws(() => assertTicketReferences('closes #17', repo, read));
});

import { publishCommand } from '../../scripts/agents/pr-workflow-publish.mjs';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('draft, edit and retry reject managed closing text before any write', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'reference-'));
  t.after(() => rm(dir, { recursive: true }));
  const path = join(dir, 'body.md');
  await writeFile(path, 'Resolves #17');
  for (const record of [{}, { pr: 2 }, { publicationStarted: true }]) {
    const calls = [];
    await assert.rejects(
      publishCommand({
        record,
        values: { publication: {}, 'body-file': path },
        remote: repo,
        json: (...args) => {
          calls.push(args);
          return issue(17);
        },
      }),
      /Refs #17/,
    );
    assert.deepEqual(calls, [['api', 'repos/org/app/issues/17']]);
  }
});
