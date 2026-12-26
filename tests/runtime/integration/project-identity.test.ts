import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync, readdirSync, readFileSync, mkdirSync } from 'node:fs';
import { checksFixture } from './project-checks.fixture.ts';
import { join } from 'node:path';
import { projectFixture } from './project-library.fixture.ts';
import { captureFixture } from './project-capture.fixture.ts';

function trackCredentials(root: string) {
  const examples = ['{"Authorization":"Bearer EXCLUDED_CANARY"}', 'Authorization: Basic EXCLUDED_CANARY', 'https://user:EXCLUDED_CANARY@example.org', 'aws_secret_access_key = EXCLUDED_CANARY'];
  const names = examples.map((text, index) => {
    const name = 'settings' + index + '.json';
    writeFileSync(join(root, name), text);
    return name;
  });
  execFileSync('git', ['-c', 'core.fsmonitor=false', 'add', ...names], { cwd: root, windowsHide: true });
}

test('tracked credentials stay out of both question refresh and repair layers', async t => {
  const f = await projectFixture();
  t.after(f.close);
  trackCredentials(f.root);
  f.picks.push(f.root);
  const {
    result: { selection },
  } = (await (await f.request('conversations/projects', {})).json()) as { result: { selection: string } };
  const response = await f.request('conversations/questions', { selection, question: 'Which limit?' });
  const {
    result: { activityId },
  } = (await response.json()) as { result: { activityId: string } };
  await (await f.request('activity/' + activityId)).text();
  assert.match(f.requests.join(''), /payments.py/);
  const capture = await captureFixture();
  t.after(capture.close);
  trackCredentials(capture.root);
  capture.commit();
  const prepared = await capture.post('/prepare', { selection: await capture.select(), requestId: 'private' });
  assert.deepEqual(await prepared.json(), { ok: true, result: { status: 'held' } });
  assert.deepEqual(capture.snapshots, []);
  assert.doesNotMatch(JSON.stringify([f.requests, capture.snapshots]), /EXCLUDED_CANARY/);
});

test('reassigned profile IDs cannot obtain fresh handles to replay a prepared request', async t => {
  const f = await projectFixture();
  t.after(f.close);
  f.picks.push(f.root, f.linked);
  const {
    result: { selection },
  } = (await (await f.request('conversations/projects', {})).json()) as { result: { selection: string } };
  assert.equal((await f.request('conversations/projects', {})).status, 200);
  const request = { selection, requestId: 'same' };
  const prepared = await f.request('conversations/projects/prepare', request);
  assert.deepEqual(await prepared.json(), { ok: true, result: { status: 'prepared' } });
  const path = join(f.directory, readdirSync(f.directory)[0] ?? '');
  const rows = JSON.parse(readFileSync(path, 'utf8')) as { id: string }[];
  const [a, b] = rows;
  assert.ok(a && b);
  [a.id, b.id] = [b.id, a.id];
  writeFileSync(path, JSON.stringify(rows));
  assert.doesNotMatch(await (await f.request('conversations/targets')).text(), /local\./);
  assert.doesNotMatch(await (await f.request('conversations/projects/readiness', request)).text(), /passed|prepared/);
});

test('indentless CI steps outrank documentation while multiline step descriptions remain opaque', async t => {
  const f = await checksFixture();
  t.after(f.close);
  f.picks.push(f.root);
  const {
    result: { selection },
  } = (await (await f.request('conversations/projects', {})).json()) as { result: { selection: string } };
  mkdirSync(join(f.root, '.github/workflows'), { recursive: true });
  writeFileSync(join(f.root, 'README.md'), 'python -m unittest discover');
  const path = '.github/workflows/test.yml';
  writeFileSync(join(f.root, path), 'jobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n    - name: |\n        run: python -m unittest discover\n      run: echo hello\n    - run: pytest');
  const response = await f.request('conversations/projects/checks', { selection });
  assert.deepEqual(await response.json(), {
    ok: true,
    result: {
      status: 'preferred',
      candidates: [
        { id: 'pytest', status: 'unvalidated', sources: [path] },
        { id: 'unittest', status: 'unvalidated', sources: ['README.md'] },
      ],
    },
  });
});
