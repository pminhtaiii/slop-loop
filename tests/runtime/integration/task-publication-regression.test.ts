import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';
import { createHead } from '../../../src/runtime/task-publication-push.ts';
import { token } from './project-library.fixture.ts';
import { isolated } from './task-isolation.fixture.ts';
import { previewFixture } from './task-preview.fixture.ts';
import { execFileSync } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { githubEnvironment } from '../../../src/runtime/task-publication-environment.ts';

test('the GitHub subprocess receives no provider, operator or ambient token settings', () => {
  const code = "import { githubEnvironment } from './src/runtime/task-publication-environment.ts'; process.stdout.write(JSON.stringify(Object.keys(githubEnvironment())))";
  const source = { ...githubEnvironment(), GROQ_API_KEY: 'sample', GITHUB_TOKEN: 'sample', GH_TOKEN: 'sample', STUDIO_OPERATOR_TOKEN: 'sample' };
  const keys: unknown = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], { env: source, encoding: 'utf8' }));
  assert.ok(Array.isArray(keys) && keys.includes('GH_HOST'));
  for (const key of ['GROQ_API_KEY', 'GITHUB_TOKEN', 'GH_TOKEN', 'STUDIO_OPERATOR_TOKEN']) assert.ok(!keys.includes(key));
});

test('a reconstructed draft must retain verification and review authority at each write', async t => {
  const f = await isolated();
  t.after(f.close);
  const resolve = f.repairOwners.resolve;
  let released = true,
    reviewAllowed = true;
  f.repairOwners.resolve = id => {
    const owner = resolve(id);
    assert.ok(owner?.review);
    return { ...owner, released, review: { ...owner.review, permitted: () => reviewAllowed } };
  };
  const pushes: string[] = [],
    drafts: string[] = [];
  const server = await startWorkspaceUiServer({
    port: 0,
    token,
    standalone: true,
    uc02TargetUrl: 'http://127.0.0.1:1',
    studio: {
      projects: {
        directory: f.directory,
        pick: async () => f.root,
        repairOwners: f.repairOwners,
        localDelivery: f.policy,
        publication: {
          async github(path) {
            if (path === 'user') return { login: 'ada', id: 101 };
            if (path === 'repos/team/demo') return { full_name: 'team/demo', id: 42, visibility: 'private', permissions: { push: true }, default_branch: 'main' };
            if (path.includes('/rules/')) return [];
            return f
              .bare('for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads/')
              .split('\n')
              .filter(row => row.startsWith('refs/heads/' + path.split('/heads/')[1] + ' '))
              .map(row => {
                const [ref, sha] = row.split(' ');
                return { ref, object: { type: 'commit', sha } };
              });
          },
          async push(input) {
            pushes.push(input.head);
            const outcome = await createHead(input, () => f.remote);
            reviewAllowed = false;
            return outcome;
          },
          async draft(repo) {
            drafts.push(repo);
            return { status: 'rejected' };
          },
        },
      },
    },
  });
  t.after(() => server.close());
  const post = async (path: string, body: unknown) => {
    const response = await fetch(server.url + '/api/conversations/projects' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-operator-token': token, 'x-studio-caller': 'test', connection: 'close' },
      body: JSON.stringify(body),
    });
    const data: unknown = await response.json();
    assert.ok(isObj(data) && isObj(data.result));
    return data.result;
  };
  const { selection } = await post('', {});
  const action = (fields: Record<string, unknown>) => post('/publication', { selection, taskId: f.taskId, ...fields });
  async function preview(head: string) {
    const target = await action({ intent: 'draft', head });
    assert.equal(target.status, 'preview');
    return () => action({ intent: 'approve', binding: target.binding });
  }
  const first = await preview('fix/one');
  released = false;
  assert.equal((await first()).status, 'held');
  released = true;
  const second = await preview('fix/two');
  reviewAllowed = false;
  assert.equal((await second()).status, 'held');
  reviewAllowed = true;
  assert.deepEqual(pushes, []);
  const third = await preview('fix/three');
  assert.equal((await third()).status, 'pushed');
  assert.deepEqual(pushes, ['fix/three']);
  assert.deepEqual(drafts, []);
  assert.equal(f.bare('rev-parse', 'refs/heads/fix/three^'), f.tip);
});

test('a local origin leaves the sole GitHub project remote eligible and conflicting push identities still hold', async t => {
  const f = await previewFixture();
  t.after(f.close);
  f.git('remote', 'rename', 'origin', 'work');
  f.git('remote', 'add', 'origin', f.remote);
  const target = await f.preview();
  assert.equal(target.status, 'preview');
  assert.equal(target.remote, 'work');
  f.git('remote', 'set-url', '--push', 'work', 'git@github.com:team/other.git');
  assert.equal((await f.preview()).status, 'held');
});

test('a disposal error cannot erase a confirmed bare push', async t => {
  const f = await previewFixture();
  t.after(f.close);
  let disposed = false;
  const outcome = await createHead(
    { common: join(f.root, '.git'), head: 'fix/cleanup', repository: 'team/demo', commit: f.commit },
    () => f.remote,
    async (folder: string) => {
      await rm(folder, { recursive: true, force: true });
      disposed = true;
      throw Error('disposal failed');
    },
  );
  assert.equal(f.bare('rev-parse', 'refs/heads/fix/cleanup'), f.commit);
  assert.equal(disposed, true);
  assert.equal(outcome, 'created');
});
