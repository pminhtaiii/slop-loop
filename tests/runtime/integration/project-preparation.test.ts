import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { captureFixture } from './project-capture.fixture.ts';
import { discoverChecks } from '../../../src/runtime/project-checks.ts';

test('CI discovery ignores quoted descriptions and accepts only complete single commands', async t => {
  const f = await captureFixture();
  t.after(f.close);
  const selection = await f.select();
  mkdirSync(join(f.root, '.github/workflows'), { recursive: true });
  const path = '.github/workflows/ci.yml';
  const discover = async (step: string) => {
    f.save(path, 'jobs:\n  test:\n    steps:\n    - ' + step);
    return (await f.post('/checks', { selection })).json();
  };
  for (const step of [
    'name: "checks\n      run: pytest\n      end"\n      run: echo ok',
    "name: 'it''s\n      run: pytest\n      done'",
    'run: |\n        pytest\n        echo unsafe',
    'run: "pytest && echo unsafe"',
    'run: pytest\n        && echo unsafe',
  ]) {
    assert.deepEqual(await discover(step), { ok: true, result: { status: 'missing', candidates: [] } }, step);
  }
  for (const step of ['run: "pytest"', "run: 'python -m pytest -q'", 'run: |\n        pytest']) {
    assert.deepEqual(await discover(step), { ok: true, result: { status: 'preferred', candidates: [{ id: 'pytest', status: 'unvalidated', sources: [path] }] } }, step);
  }
});

test('CI discovery ranks quoted and block commands above a conflicting README', () => {
  const path = '.github/workflows/ci.yml';
  for (const step of ['run: "pytest"', "run: 'python -m pytest -q'", 'run: |\n        pytest', 'run: >-\n        pytest']) {
    assert.deepEqual(
      discoverChecks(
        [
          { path: 'README.md', text: 'python -m unittest discover' },
          { path, text: 'jobs:\n  test:\n    steps:\n    - ' + step },
        ],
        ['pytest', 'unittest'],
      ),
      {
        status: 'preferred',
        candidates: [
          { id: 'pytest', status: 'unvalidated', sources: [path] },
          { id: 'unittest', status: 'unvalidated', sources: ['README.md'] },
        ],
      },
      step,
    );
  }
});

test('materialized skip-worktree entries preserve saved changes and absent sparse paths hold', async t => {
  const f = await captureFixture();
  t.after(f.close);
  const selection = await f.select();
  f.git('update-index', '--skip-worktree', 'main.py');
  f.save('main.py', 'saved');
  const prepare = async (requestId: string) => (await f.post('/prepare', { selection, requestId })).json();
  assert.deepEqual(await prepare('saved'), { ok: true, result: { status: 'prepared' } });
  assert.equal(f.snapshots[0]?.working['main.py'], 'saved');
  unlinkSync(join(f.root, 'main.py'));
  assert.deepEqual(await prepare('absent'), { ok: true, result: { status: 'held' } });
  assert.equal(f.snapshots.length, 1);
});

import { channel } from 'node:diagnostics_channel';
import type { ChildProcess } from 'node:child_process';
test('a listed untracked file disappearing during either read retries once from a fresh inventory', async t => {
  const f = await captureFixture();
  t.after(f.close);
  const selection = await f.select();
  let reads = 0;
  const remove = new Set<number>();
  // Synchronize the external edit with Git reading blobs after enumeration.
  const children = channel('child_process');
  const edit = (message: unknown) => {
    const child = (message as { process: ChildProcess }).process;
    child.once('spawn', () => {
      if (child.spawnargs.includes('--work-tree=' + f.root) && child.spawnargs.includes('cat-file') && remove.has(++reads)) {
        unlinkSync(join(f.root, 'temp.py'));
      }
    });
  };
  children.subscribe(edit);
  t.after(() => {
    children.unsubscribe(edit);
  });
  for (const pass of [1, 2]) {
    reads = 0;
    remove.clear();
    remove.add(pass);
    f.save('temp.py', 'transient');
    assert.deepEqual(await (await f.post('/prepare', { selection, requestId: 'pass' + pass })).json(), { ok: true, result: { status: 'prepared' } });
    assert.equal(reads, pass + 2);
    assert.deepEqual(f.snapshots.at(-1)?.untracked, {});
  }
});

import { startWorkspaceUiServer } from '../../../src/cli/workspace-ui.ts';
import { token } from './project-library.fixture.ts';
import type { BaselineHost } from '../../../src/runtime/project-readiness.ts';
import type { TestContext } from 'node:test';

async function localBaseline(t: TestContext, baseline: BaselineHost) {
  const f = await captureFixture();
  t.after(f.close);
  f.save('README.md', 'pytest');
  const server = await startWorkspaceUiServer({ port: 0, token, standalone: true, studio: { projects: { directory: f.directory, pick: async () => f.root, baseline } } });
  t.after(server.close);
  return async (caller: string) => {
    const post = async (path: string, body: unknown) =>
      (
        await fetch(server.url + '/api/conversations/projects' + path, {
          method: 'POST',
          headers: { 'x-operator-token': token, 'x-studio-caller': caller, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
      ).json();
    const {
      result: { selection },
    } = (await post('', {})) as { result: { selection: string } };
    return (requestId: string) => post('/readiness', { selection, requestId });
  };
}
const receipt = (status: string) => ({ ok: true, result: { status } });
test('late admission refusal releases only the timed out hold and preserves replay', async t => {
  let admits = 0;
  const refusal = Promise.withResolvers<{ status: 'denied' }>();
  const select = await localBaseline(t, { admissionTimeoutMs: 30, admit: async () => (++admits === 1 ? refusal.promise : { status: 'docker' }) });
  const check = await select('first');
  assert.deepEqual(await check('original'), receipt('timeout'));
  assert.deepEqual(await check('blocked'), receipt('unknown'));
  refusal.resolve({ status: 'denied' });
  assert.deepEqual(await check('fresh'), receipt('docker'));
  assert.deepEqual(await check('original'), receipt('timeout'));
  assert.equal(admits, 2);
});
test('unknown operation blocks every caller until trusted settlement matches the held operation', async t => {
  let admits = 0,
    runs = 0,
    operationId = '',
    settled = false;
  const select = await localBaseline(t, {
    admit: async op => {
      if (++admits > 1) return { status: 'docker' };
      operationId = op.operationId;
      return {
        status: 'admitted',
        timeoutMs: 5000,
        run: async () => {
          runs++;
          throw Error('lost');
        },
      };
    },
    reconcile: async op => ({ operationId: settled ? op.operationId : 'different', status: 'settled' }),
  });
  const check = await select('first'),
    other = await select('second');
  assert.deepEqual(await check('lost'), receipt('unknown'));
  assert.ok(operationId);
  assert.deepEqual(await other('blocked'), receipt('unknown'));
  assert.equal(admits, 1);
  settled = true;
  assert.deepEqual(await other('fresh'), receipt('docker'));
  assert.deepEqual(await check('lost'), receipt('unknown'));
  assert.equal(admits, 2);
  assert.equal(runs, 1);
});
