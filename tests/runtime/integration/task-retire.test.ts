import { token } from './project-library.fixture.ts';
import { verificationFixture } from './task-verify.fixture.ts';
import { isObj } from '../../../src/runtime/workspace-ui-repair-request.ts';

for (const kind of ['local', 'pr'])
  test('confirmed ' + kind + ' retires only its candidate and leaves owner evidence and published refs', async t => {
    const f = await verificationFixture(kind === 'pr' ? 'login(user)' : undefined);
    t.after(f.close);
    const key = await f.start();
    const folder = join(f.directory, 'tasks', key.taskId);
    f.git('branch', 'published');
    const before = f.state();
    const destination = { kind, target: 'repo/main' };
    Object.assign(f.host, {
      retirement: {
        released: true,
        requested: () => destination,
        receipt: async () => ({
          taskId: key.taskId,
          commit: f.git('rev-parse', 'refs/studio/' + key.taskId + '/feature'),
          destination,
          status: 'confirmed',
          reference: kind === 'pr' ? 'pull/123' : 'local-id',
        }),
      },
    });
    const result = await f.post('/progress', key);
    assert.ok(isObj(result.verification));
    if (kind === 'pr') {
      assert.equal(result.verification.status, 'approval');
      assert.ok(existsSync(join(folder, 'work')));
      const approved = await f.post('/verify', { ...key, decision: 'approve', binding: result.verification.binding });
      assert.equal(approved.status, 'committed');
      assert.ok(existsSync(join(folder, 'decision.json')));
    } else assert.equal(result.verification.status, 'committed');
    assert.equal(existsSync(join(folder, 'work')), false);
    assert.equal(f.git('for-each-ref', 'refs/studio'), '');
    assert.equal(f.git('rev-parse', 'published'), f.git('rev-parse', 'HEAD'));
    assert.deepEqual(f.state(), before);
    for (const file of ['verified.json', 'review.json', '1.saved.json', 'run.json']) assert.ok(existsSync(join(folder, file)));
    const summary = await f.post('/retire', key);
    assert.equal(summary.status, 'retired');
    assert.equal(summary.outcome, 'delivered');
    assert.equal(summary.reference, kind === 'pr' ? 'pull/123' : 'local-id');
    assert.equal(summary.failed, 1);
    assert.equal(summary.passed, 2);
    assert.equal(typeof summary.commit, 'string');
    assert.deepEqual(summary.destination, destination);
    const fresh = await f.start();
    assert.notEqual(fresh.taskId, key.taskId);
    assert.deepEqual(await f.post('/recover', key), summary);
    assert.equal(existsSync(join(folder, 'work')), false);
  });

test('wrong, forged, missing or stale delivery cannot retire a PR request and a host denial blocks discard', async t => {
  const f = await verificationFixture();
  t.after(f.close);
  const key = await f.start();
  const folder = join(f.directory, 'tasks', key.taskId);
  const destination = { kind: 'pr', target: 'repo/main' };
  let receipt: unknown;
  const host = { released: true, requested: () => destination, receipt: async () => receipt };
  Object.assign(f.host, { retirement: host });
  await f.post('/progress', key);
  const commit = f.git('rev-parse', 'refs/studio/' + key.taskId + '/feature');
  const actual = { taskId: key.taskId, commit, destination, status: 'confirmed', reference: 'pull/123' };
  assert.equal((await f.post('/retire', { ...key, receipt: actual })).status, 'held');
  for (const change of [
    { taskId: 'other' },
    { commit: f.git('rev-parse', 'HEAD') },
    { destination: { kind: 'local', target: 'repo/main' } },
    { destination: { kind: 'pr', target: 'other' } },
    { status: 'pending' },
  ]) {
    receipt = { ...actual, ...change };
    assert.notEqual((await f.post('/retire', key)).status, 'retired');
  }
  receipt = undefined;
  const { revision } = await f.post('/retire', key);
  assert.ok(typeof revision === 'string');
  host.released = false;
  assert.equal((await f.post('/retire', { ...key, discard: revision })).status, 'held');
  receipt = actual;
  assert.equal((await f.post('/retire', key)).status, 'held');
  assert.ok(existsSync(join(folder, 'work', '.git')));
  assert.equal(f.git('rev-parse', 'refs/studio/' + key.taskId + '/feature'), commit);
});
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { initialization } from './task-initialize.fixture.ts';

test('explicit discard on a newly initialized project preserves the unborn checkout and reopens only the summary', async t => {
  const f = await initialization();
  t.after(f.close);
  f.save('main.py', 'print(42)');
  const { selection } = await f.post('', {});
  const { taskId } = await f.post('/task', { selection, requestId: 'discard-start' });
  assert.ok(typeof taskId === 'string');
  const folder = join(f.directory, 'tasks', taskId);
  const before = f.git('symbolic-ref', 'HEAD');
  const { revision } = await f.post('/retire', { selection, taskId });
  assert.ok(typeof revision === 'string');
  assert.equal((await f.post('/retire', { selection, taskId, discard: 'invalid' })).status, 'held');
  assert.ok(existsSync(join(folder, 'work', '.git')));
  writeFileSync(join(folder, 'owner-evidence'), 'retain');
  const result = await f.post('/retire', { selection, taskId, discard: revision });
  assert.equal(result.status, 'retired');
  assert.equal(result.outcome, 'discarded');
  assert.equal(existsSync(join(folder, 'work')), false);
  assert.equal(readFileSync(join(folder, 'owner-evidence'), 'utf8'), 'retain');
  assert.ok(existsSync(join(folder, 'intent.json')));
  assert.equal(f.git('for-each-ref'), '');
  assert.equal(f.git('symbolic-ref', 'HEAD'), before);
  assert.equal(f.git('ls-files'), '');
  assert.equal(readFileSync(join(f.root, 'main.py'), 'utf8'), 'print(42)');
  assert.deepEqual(await f.post('/retire', { selection: await f.reload(), taskId }), result);
});
import { mkdirSync, renameSync } from 'node:fs';
import { checkpointFixture } from './task-checkpoint.fixture.ts';

test('interrupted cleanup retries only exact pending effects and refuses replacement bytes, directories and refs', async t => {
  const f = await checkpointFixture(async () => undefined);
  t.after(f.close);
  const key = await f.start();
  const work = join(f.directory, 'tasks', key.taskId, 'work');
  const { revision } = await f.post('/retire', key);
  assert.ok(typeof revision === 'string');
  const baseline = 'refs/studio/' + key.taskId + '/baseline';
  const original = f.git('rev-parse', baseline);
  let released = false;
  Object.assign(f.host, { retirement: { released: false, approved: (id: string, digest: string) => id === key.taskId && digest === revision && (existsSync(work) || released) } });
  assert.equal((await f.post('/retire', { ...key, discard: revision })).status, 'held');
  assert.equal(existsSync(work), false);
  assert.equal(f.git('rev-parse', baseline), original);
  released = true;
  mkdirSync(work);
  writeFileSync(join(work, 'new'), 'keep');
  assert.equal((await f.post('/retire', key)).status, 'held');
  assert.equal(readFileSync(join(work, 'new'), 'utf8'), 'keep');
  renameSync(work, work + '-replacement');
  f.git('update-ref', baseline, 'HEAD');
  assert.equal((await f.post('/retire', key)).status, 'held');
  assert.equal(f.git('rev-parse', baseline), f.git('rev-parse', 'HEAD'));
  f.git('update-ref', baseline, original);
  const foreign = 'refs/studio/' + key.taskId + '/other';
  f.git('update-ref', foreign, 'HEAD');
  assert.equal((await f.post('/retire', key)).status, 'retired');
  assert.equal(f.git('rev-parse', foreign), f.git('rev-parse', 'HEAD'));
  assert.equal(f.git('for-each-ref', baseline), '');
  assert.equal(readFileSync(join(work + '-replacement', 'new'), 'utf8'), 'keep');
});

test('busy writers, newer edits, symbolic refs, foreign admin resources and another caller cannot authorize removal', async t => {
  const started = Promise.withResolvers<boolean>(),
    finish = Promise.withResolvers<boolean>();
  const f = await checkpointFixture(async ({ events }) => {
    started.resolve(true);
    await finish.promise;
    await events.batch({ 'main.py': 'new' });
  });
  t.after(f.close);
  const key = await f.start();
  const { revision } = await f.post('/retire', key);
  const run = f.post('/progress', key);
  await started.promise;
  try {
    assert.equal((await f.post('/retire', { ...key, discard: revision })).status, 'held');
  } finally {
    finish.resolve(true);
  }
  assert.equal((await run).status, 'saved');
  assert.equal((await f.post('/retire', { ...key, discard: revision })).status, 'held');
  const current = await f.post('/retire', key);
  const discard = { ...key, discard: current.revision };
  const foreign = await fetch(f.url + '/api/conversations/projects/retire', {
    method: 'POST',
    headers: { 'x-studio-caller': 'other', 'x-operator-token': token, 'content-type': 'application/json' },
    body: JSON.stringify(discard),
  });
  assert.ok(!foreign.ok || (await foreign.text()).includes('"held"'));
  const folder = join(f.directory, 'tasks', key.taskId);
  const path = join(folder, 'work', 'main.py');
  writeFileSync(path, 'newer');
  assert.equal((await f.post('/retire', discard)).status, 'held');
  assert.equal(readFileSync(path, 'utf8'), 'newer');
  writeFileSync(path, 'new');
  const extra = join(f.root, '.git', 'worktrees', 'work', 'external-owner');
  writeFileSync(extra, 'retain');
  assert.equal((await f.post('/retire', discard)).status, 'held');
  assert.equal(readFileSync(extra, 'utf8'), 'retain');
  renameSync(extra, join(folder, 'external-owner'));
  const ref = 'refs/studio/' + key.taskId + '/checkpoint';
  const prior = f.git('rev-parse', ref);
  f.git('symbolic-ref', ref, 'refs/heads/foreign');
  assert.equal((await f.post('/retire', discard)).status, 'held');
  f.git('update-ref', '--no-deref', ref, prior);
  assert.equal((await f.post('/retire', discard)).status, 'retired');
  assert.equal(readFileSync(join(folder, 'external-owner'), 'utf8'), 'retain');
});
