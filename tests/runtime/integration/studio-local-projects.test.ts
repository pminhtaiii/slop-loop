import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { localQuestionOwner } from '../../../src/runtime/studio-local-questions.ts';
import { localProjects } from '../../../src/runtime/studio-local-projects.ts';
import { client, fixture } from './studio-local-projects.fixture.ts';

test('authenticated selection admits only the picker result and persists across restart', async t => {
  const f = fixture();
  let ui = await f.start();
  t.after(async () => {
    await ui.close();
    f.cleanup();
  });
  const request = client(ui.url);
  assert.equal((await request('targets', { root: f.root })).status, 400);
  const selected = await request('targets', {});
  assert.equal(selected.status, 200);
  assert.doesNotMatch(await selected.text(), /studio-|MARKER_SECRET/u);
  await ui.close();
  const profiles = join(f.dir, 'profiles');
  const directory = join(profiles, readdirSync(profiles)[0] ?? '');
  const file = join(directory, readdirSync(directory)[0] ?? '');
  ui = await f.start();
  const raw = await (await client(ui.url)('targets')).text();
  assert.match(raw, /Payments/u);
  assert.doesNotMatch(raw, /studio-|MARKER_SECRET/u);
  writeFileSync(file, '{');
  assert.equal((await client(ui.url)('targets', {})).status, 200);
  assert.match(await (await client(ui.url)('targets')).text(), /Payments/u);
});

test('current source only, no dispatch on invalid handles or stale evidence', async t => {
  const f = fixture();
  const ui = await f.start();
  t.after(async () => {
    await ui.close();
    f.cleanup();
  });
  const request = client(ui.url);
  const index = join(f.root, '.git/index');
  const before = readFileSync(index);
  const hook = join(f.root, 'ran');
  f.git('config', 'core.fsmonitor', 'touch ran');
  writeFileSync(join(f.root, 'hidden.py'), 'MARKER_SECRET_PRIVATE');
  writeFileSync(join(f.root, 'passwords.txt'), 'plain opaque value');
  writeFileSync(join(f.root, 'test_payment.py'), 'assert amount');
  await request('targets', {});
  async function select() {
    const { result } = (await (await request('targets')).json()) as { result: { selection: string }[] };
    assert.ok(result[0]);
    return result[0].selection;
  }
  const selection = await select();
  const ask = (handle: string, caller = 'a') => request('questions', { selection: handle, question: 'How?' }, caller);
  assert.equal((await ask(selection, 'foreign')).status, 400);
  assert.equal((await ask(selection + 'x')).status, 400);
  assert.equal(f.observed.length, 0);
  assert.deepEqual(f.calls, []);
  async function events() {
    const res = await ask(selection);
    assert.equal(res.status, 202);
    const {
      result: { activityId },
    } = (await res.json()) as { result: { activityId: string } };
    return (await fetch(ui.url + '/api/activity/' + activityId, { headers: { 'x-studio-caller': 'a', 'x-operator-token': 'controlled-local-projects' } })).text();
  }
  const first = await events();
  assert.match(first, /completed/u, JSON.stringify([f.calls, f.observed.length]));
  assert.deepEqual(f.observed[0]?.files, { 'payment.py': 'amount = 1', 'test_payment.py': 'assert amount' });
  writeFileSync(join(f.root, 'payment.py'), 'amount = 2');
  assert.match(await events(), /completed/u);
  assert.equal(f.observed[1]?.files['payment.py'], 'amount = 2');
  assert.notEqual(f.observed[0]?.revision, f.observed[1]?.revision);
  const count = f.calls.length;
  assert.ok(count >= 6);
  f.health.stale = true;
  assert.match(await events(), /LOCAL_SOURCE_UNAVAILABLE/u);
  f.health.offline = true;
  assert.match(await events(), /LOCAL_SOURCE_UNAVAILABLE/u);
  assert.equal(f.calls.length, count);
  assert.doesNotMatch(JSON.stringify(f.observed), /MARKER_SECRET|hidden = 123/u);
  assert.deepEqual(readFileSync(index), before);
  assert.equal(existsSync(hook), false);
  f.control.now += 1000000;
  assert.equal((await ask(selection)).status, 400);
  const fresh = await select();
  renameSync(f.root, join(f.dir, 'moved'));
  mkdirSync(f.root);
  assert.equal((await ask(fresh)).status, 400);
  assert.equal(f.calls.length, count);
});

test('reject a relative profile directory before listing', () => {
  assert.throws(() => localProjects({ profileDirectory: 'profiles', pickFolder: async () => undefined, refresh: async () => undefined }, 'operator'), /PROFILE_DIRECTORY/u);
});

test('abort settles uncooperative refresh and prevents late dispatch', { timeout: 20000 }, async t => {
  const f = fixture();
  t.after(f.cleanup);
  const controller = new AbortController();
  const started = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  let calls = 0;
  const owner = localQuestionOwner(
    realpathSync.native(f.root),
    'payments',
    async () => true,
    async input => {
      started.resolve(undefined);
      await release.promise;
      return {
        revision: input.revision,
        fetch: async () => {
          calls++;
          return Response.json({});
        },
      };
    },
  );
  const pending = owner('http://localhost/turns', { method: 'POST', signal: controller.signal });
  await started.promise;
  controller.abort();
  assert.equal((await pending).status, 409);
  release.resolve(undefined);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 0);
});
