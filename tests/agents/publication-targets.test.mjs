import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { githubRepository, publicationTargets } from '../../scripts/agents/publication-targets.mjs';

test('publication always selects origin/main even with a stale target configuration', async t => {
  const root = await mkdtemp(join(tmpdir(), 'publication-targets-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const execute = (binary, args) => {
    assert.equal(binary, 'git');
    assert.deepEqual(args, ['remote', 'get-url', 'origin']);
    return 'https://github.com/example/public.git';
  };
  const expected = { primary: { remote: 'origin', base: 'main', repository: 'example/public' } };
  assert.deepEqual(await publicationTargets({ root }, execute), expected);
  await writeFile(join(root, 'publication-targets.json'), JSON.stringify({ schemaVersion: 1, submission: { remote: 'submission', base: 'development' } }));
  assert.deepEqual(await publicationTargets({ root }, execute), expected);
  assert.equal(githubRepository('git@github.com:example/project.git'), 'example/project');
  assert.throws(() => githubRepository('https://other.example/private.git'), /GitHub/);
});
