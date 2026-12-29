import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { captureFixture } from './project-capture.fixture.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startFixture } from './task-start.fixture.ts';

test('clean feature branch previews local main without writing', async t => {
  const f = await startFixture();
  t.after(f.close);
  const before = f.state();
  const preview = await f.request();
  assert.equal(preview.status, 'preview');
  assert.equal(preview.source, 'main');
  assert.equal(preview.commit, f.git('rev-parse', 'main'));
  assert.equal(f.git('for-each-ref', 'refs/heads/studio', 'refs/studio'), '');
  assert.deepEqual(f.state(), before);
});

test('approve the selected source once and retain the isolated branch and private capture', async t => {
  const f = await startFixture();
  t.after(f.close);
  const before = f.state();
  const preview = await f.request();
  assert.equal(preview.status, 'preview');
  assert.equal(typeof preview.approval, 'string');
  const approve = () => f.request({ source: preview.source, approval: preview.approval });
  const result = await approve();
  assert.equal(result.status, 'isolated');
  const branch = 'refs/heads/studio/' + result.taskId;
  assert.equal(result.branch, branch);
  assert.equal(preview.branch, branch);
  assert.equal(f.git('rev-parse', branch), f.git('rev-parse', 'main'));
  assert.equal(f.git('show', 'refs/studio/' + result.taskId + '/baseline:main.py'), 'initial');
  assert.equal(f.git('for-each-ref', '--format=%(upstream)', branch), '');
  const list = f.git('worktree', 'list', '--porcelain');
  assert.equal(list.match(/^worktree /gm)?.length, 2);
  assert.ok(typeof result.taskId === 'string');
  const ready = join(f.directory, 'tasks', result.taskId, 'ready.json');
  unlinkSync(ready);
  assert.equal((await approve()).taskId, result.taskId);
  assert.equal(existsSync(ready), true);
  assert.equal(f.git('worktree', 'list', '--porcelain'), list);
  assert.deepEqual(f.state(), before);
});

test('without a local branch permission Studio refuses the new operation', async t => {
  const f = await captureFixture();
  t.after(f.close);
  const selection = await f.select();
  const response = await f.post('/task', { selection, source: 'main', instruction: 'Fix', requestId: 'denied' });
  assert.deepEqual(await response.json(), { ok: true, result: { status: 'denied' } });
  assert.equal(existsSync(join(f.directory, 'tasks')), false);
});

test('operator may include staged, saved, deleted and untracked work or select just the named commit', async t => {
  const f = await startFixture();
  t.after(f.close);
  f.save('main.py', 'stage');
  f.git('add', 'main.py');
  f.save('main.py', 'saved');
  unlinkSync(join(f.root, 'a.py'));
  f.save('test_new.py', 'assert True');
  f.save('.git/info/exclude', 'ignored.py\n');
  f.save('ignored.py', 'ignored');
  const before = f.state();
  assert.deepEqual(await f.request(), { status: 'choose', choices: ['main', 'working'] });
  for (const source of ['current', 'working']) {
    const q = { requestId: source, source };
    const { approval } = await f.request(q);
    const { taskId, status } = await f.request({ ...q, approval });
    assert.equal(status, 'isolated');
    assert.ok(typeof taskId === 'string');
    const ref = 'refs/studio/' + taskId + '/baseline';
    const working = source === 'working';
    assert.equal(f.git('show', ref + ':main.py'), working ? 'saved' : 'branch');
    assert.equal(f.git('ls-tree', '--name-only', ref, 'a.py', 'ignored.py', 'test_new.py'), working ? 'test_new.py' : 'a.py');
    const record = JSON.parse(readFileSync(join(f.directory, 'tasks', taskId, 'intent.json'), 'utf8'));
    assert.equal(record.input.staged['main.py'], working ? 'stage' : undefined);
    assert.equal(record.input.working['main.py'], working ? 'saved' : undefined);
    assert.equal(record.input.working['a.py'], working ? null : undefined);
    assert.equal(record.start.source, source);
    assert.deepEqual(f.state(), before);
  }
});

test('missing main requires explicit source and stale previews or denied approvals never write', async t => {
  const f = await startFixture();
  t.after(f.close);
  f.git('branch', '-D', 'main');
  assert.deepEqual(await f.request(), { status: 'missing-main', choices: ['current', 'working'] });
  const source = 'current';
  const preview = await f.request({ source });
  const approve = () => f.request({ source, approval: preview.approval });
  assert.equal(preview.commit, f.git('rev-parse', 'HEAD'));
  assert.equal((await f.request({ source, approval: preview.approval, instruction: 'Different task' })).status, 'changed');
  f.policy.permitted = () => false;
  assert.equal((await approve()).status, 'denied');
  f.policy.permitted = () => true;
  f.save('main.py', 'later');
  assert.equal((await approve()).status, 'changed');
  assert.equal(existsSync(join(f.directory, 'tasks')), false);
  assert.equal(f.git('for-each-ref', 'refs/heads/studio', 'refs/studio'), '');
});
test('tracked excluded paths, unsafe modes, unresolved merges and detached heads stop before setup', async t => {
  const f = await startFixture();
  t.after(f.close);
  f.save('.env', 'NEVER_EXPOSE');
  f.git('add', '-f', '.env');
  f.commit();
  const unchanged = f.git('count-objects', '-v');
  assert.deepEqual(await f.request({ source: 'working' }), { status: 'held' });
  assert.equal(f.git('count-objects', '-v'), unchanged);
  f.git('rm', '-q', '.env');
  f.commit();
  f.save('.git/MERGE_HEAD', f.git('rev-parse', 'main'));
  assert.equal((await f.request()).status, 'held');
  unlinkSync(join(f.root, '.git/MERGE_HEAD'));
  f.git('switch', '-q', '--detach');
  assert.equal((await f.request()).status, 'held');
  f.git('switch', '-q', 'feature');
  f.git('update-index', '--cacheinfo', '120000,' + f.git('rev-parse', 'HEAD:a.py') + ',a.py');
  f.commit();
  assert.equal((await f.request({ source: 'current' })).status, 'held');
  f.git('symbolic-ref', 'HEAD', 'refs/heads/empty');
  f.save('example.py', 'x');
  assert.equal((await f.request()).status, 'held');
  assert.equal(existsSync(join(f.directory, 'tasks')), false);
  assert.equal(f.git('for-each-ref', 'refs/heads/studio', 'refs/studio'), '');
});

test('preexisting branch collisions cannot claim the name, task or shared objects', async t => {
  const f = await startFixture();
  t.after(f.close);
  const { approval, source, branch } = await f.request();
  assert.ok(typeof branch === 'string');
  const tip = f.git('rev-parse', 'feature');
  f.git('update-ref', branch, tip);
  const before = f.git('count-objects', '-v');
  assert.equal((await f.request({ approval, source })).status, 'held');
  assert.equal(f.git('rev-parse', branch), tip);
  assert.equal(f.git('for-each-ref', 'refs/studio'), '');
  assert.equal(f.git('count-objects', '-v'), before);
  assert.equal(existsSync(join(f.directory, 'tasks')), false);
});

test('failed reproduction on main stops before edits and a fresh decision can select a different source', async t => {
  const f = await startFixture(true);
  t.after(f.close);
  const before = f.state();
  const { approval, source } = await f.request();
  const { taskId, receipt } = await f.request({ approval, source });
  const run = (instruction: string) => f.post('/progress', { selection: f.selection, taskId, receipt, instruction });
  assert.equal((await run('New prompt')).status, 'denied');
  assert.equal((await run('Fix payment')).reason, 'prerequisite');
  assert.deepEqual(f.calls, ['reproduce:initial']);
  assert.equal((await f.request({ requestId: 'next', source: 'current' })).commit, f.git('rev-parse', 'HEAD'));
  assert.deepEqual(f.state(), before);
});

test('a staged excluded file alone prompts for a source without exposing it or accepting unsafe work', async t => {
  const f = await startFixture();
  t.after(f.close);
  f.save('.env', 'password=EXCLUDED_CANARY');
  f.git('add', '-f', '.env');
  const before = f.state();
  const refs = f.git('for-each-ref');
  assert.deepEqual(await f.request(), { status: 'choose', choices: ['main', 'working'] });
  assert.deepEqual(await f.request({ source: 'working' }), { status: 'held' });
  const preview = await f.request({ source: 'main' });
  assert.equal(preview.status, 'preview');
  assert.doesNotMatch(JSON.stringify(preview), /EXCLUDED_CANARY|\.env/u);
  assert.equal(existsSync(join(f.directory, 'tasks')), false);
  assert.deepEqual(f.state(), before);
  assert.equal(f.git('for-each-ref'), refs);
});
