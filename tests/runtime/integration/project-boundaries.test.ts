import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, readFileSync, writeFileSync, readdirSync, renameSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { projectFixture, token } from './project-library.fixture.ts';
import { liveProjectQuestions } from '../../../src/runtime/project-questions.ts';
import { checksFixture } from './project-checks.fixture.ts';
import { readinessFixture } from './project-readiness.fixture.ts';
import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
type Fixture = Awaited<ReturnType<typeof projectFixture>>;
async function pick(f: Fixture, root = f.root) {
  f.picks.push(root);
  const response = await f.request('conversations/projects', {});
  assert.equal(response.status, 200);
  return ((await response.json()) as { result: { selection: string } }).result.selection;
}
test('question refresh and discovery exclude tracked JSON and plain YAML credentials', async t => {
  const f = await projectFixture();
  t.after(f.close);
  writeFileSync(join(f.root, 'settings.json'), '{"password":"EXCLUDED_CANARY"}');
  writeFileSync(join(f.root, 'README.md'), 'api_key: EXCLUDED_CANARY\npytest');
  execFileSync('git', ['-c', 'core.fsmonitor=false', 'add', 'settings.json', 'README.md'], { cwd: f.root, windowsHide: true });
  const selection = await pick(f);
  const response = await f.request('conversations/questions', { selection, question: 'Which limit?' });
  const {
    result: { activityId },
  } = (await response.json()) as { result: { activityId: string } };
  await (await f.request('activity/' + activityId)).text();
  assert.match(f.requests.join(''), /payments.py/);
  assert.doesNotMatch(f.requests.join(''), /EXCLUDED_CANARY/);
  assert.deepEqual(await (await f.request('conversations/projects/checks', { selection })).json(), { ok: true, result: { status: 'missing', candidates: [] } });
});
test('duplicate profile ids fail closed after restart', async t => {
  const f = await projectFixture();
  t.after(f.close);
  await pick(f);
  await pick(f, f.linked);
  const path = join(f.directory, readdirSync(f.directory)[0] ?? '');
  const rows = JSON.parse(readFileSync(path, 'utf8')) as { id: string }[];
  const [first, second] = rows;
  assert.ok(first && second);
  second.id = first.id;
  writeFileSync(path, JSON.stringify(rows));
  await f.restart();
  const response = await f.request('conversations/targets');
  assert.doesNotMatch(await response.text(), /local\./);
  assert.deepEqual(f.requests, []);
});
test('linked selection expires when its admin directory is replaced with a valid copy', async t => {
  const f = await projectFixture();
  t.after(f.close);
  const selection = await pick(f, f.linked);
  const admin = readFileSync(join(f.linked, '.git'), 'utf8').trim().slice(8);
  renameSync(admin, admin + '.old');
  cpSync(admin + '.old', admin, { recursive: true });
  const response = await f.request('conversations/questions', { selection, question: 'Which limit?' });
  assert.equal(response.status, 400);
  assert.deepEqual(f.requests, []);
  await pick(f, f.linked);
});
test('retry after transient startup rebuilds identical source', async t => {
  const paths: string[] = [];
  const hosts = liveProjectQuestions({ operatorToken: token, env: {} }, async ({ repoRoot }) => {
    paths.push(repoRoot);
    if (paths.length === 1) throw Error('offline');
    return { openOwner: async () => undefined, close: async () => undefined, url: 'http://127.0.0.1:1' };
  });
  t.after(() => hosts.close());
  const refresh = hosts.session();
  const source = { projectId: 'repo', revision: 'same', files: [{ path: 'main.py', text: 'x=7' }] };
  assert.equal(await refresh(source), undefined);
  assert.equal((await refresh(source))?.revision, 'same');
  assert.equal(paths.length, 2);
  assert.notEqual(paths[0], paths[1]);
  assert.equal(readFileSync(join(paths[1] ?? '', 'main.py'), 'utf8'), 'x=7');
});
test('CI step descriptions cannot promote commands above documented checks', async t => {
  const f = await checksFixture();
  t.after(f.close);
  const selection = await pick(f);
  mkdirSync(join(f.root, '.github/workflows'), { recursive: true });
  writeFileSync(join(f.root, 'README.md'), 'python -m unittest discover');
  writeFileSync(join(f.root, '.github/workflows/test.yml'), 'jobs:\n  test:\n    steps:\n      - name: |\n          run: pytest\n        run: echo hello');
  assert.deepEqual(await (await f.request('conversations/projects/checks', { selection })).json(), {
    ok: true,
    result: { status: 'preferred', candidates: [{ id: 'unittest', status: 'unvalidated', sources: ['README.md'] }] },
  });
});
test('restoring prerequisites after sixteen blocked checks permits a fresh run and preserves replay', async t => {
  const f = await readinessFixture();
  t.after(f.close);
  f.doc('pytest');
  f.control.admission = 'docker';
  const blocked = { ok: true, result: { status: 'docker' } };
  for (let i = 0; i < 16; i++) assert.deepEqual(await f.check('blocked' + i), blocked);
  f.control.admission = 'admitted';
  f.save('new input');
  const success = { ok: true, result: { status: 'passed', recipe: 'pytest', collected: 3 } };
  assert.deepEqual(await f.check('ready'), success);
  assert.deepEqual(await f.check('blocked0'), blocked);
  assert.deepEqual(await f.check('ready'), success);
  assert.equal(f.runs.length, 1);
  assert.equal(f.runs[0]?.files['payments.py'], 'new input');
});
test('stalled admission times out and remains uncertain across retries', async t => {
  const f = await projectFixture();
  t.after(f.close);
  writeFileSync(join(f.root, 'README.md'), 'pytest');
  let admits = 0,
    runs = 0;
  const server = await startWorkspaceUiServer({
    port: 0,
    token,
    standalone: true,
    studio: {
      projects: {
        directory: f.directory,
        pick: async () => f.root,
        baseline: {
          admissionTimeoutMs: 20,
          admit: async () => {
            admits++;
            await new Promise(resolve => setTimeout(resolve, 500));
            return {
              status: 'admitted',
              timeoutMs: 500,
              run: async () => {
                runs++;
                return undefined;
              },
            };
          },
        },
      },
    },
  });
  t.after(server.close);
  const post = async (path: string, body: unknown) =>
    (
      await fetch(server.url + '/api/conversations/projects' + path, {
        method: 'POST',
        headers: { 'x-operator-token': token, 'x-studio-caller': 'test', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    ).json();
  const {
    result: { selection },
  } = (await post('', {})) as { result: { selection: string } };
  const check = (requestId: string) => post('/readiness', { selection, requestId });
  const timeout = { ok: true, result: { status: 'timeout' } };
  assert.deepEqual(await check('one'), timeout);
  assert.deepEqual(await check('one'), timeout);
  assert.deepEqual(await check('two'), { ok: true, result: { status: 'unknown' } });
  assert.equal(admits, 1);
  assert.equal(runs, 0);
});
test('inactive preparations and abandoned choices free capacity without replaying old requests', async t => {
  const f = await readinessFixture();
  t.after(f.close);
  const { selection } = f;
  f.doc('pytest\npython -m unittest discover');
  assert.match(JSON.stringify(await f.check('choice')), /conflict/);
  f.doc('pytest');
  const prepare = async (requestId: string) => (await f.post('/prepare', { selection, requestId })).json();
  for (let i = 0; i < 16; i++) assert.deepEqual(await prepare('p' + i), { ok: true, result: { status: 'prepared' } });
  assert.deepEqual(await f.check('fresh'), { ok: true, result: { status: 'passed', recipe: 'pytest', collected: 3 } });
  const expired = { ok: true, result: { status: 'expired' } };
  assert.deepEqual(await (await f.post('/readiness', { selection, requestId: 'choice', choice: 'pytest' })).json(), expired);
  assert.deepEqual(await prepare('p0'), expired);
  assert.deepEqual(await f.check('p0'), expired);
  assert.equal(f.runs.length, 1);
});
