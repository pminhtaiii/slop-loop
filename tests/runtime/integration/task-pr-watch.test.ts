import assert from 'node:assert/strict';
import test from 'node:test';
import { publicationFixture } from './task-publication.fixture.ts';
import { watchFixture } from './task-pr-watch.fixture.ts';

test('a confirmed draft starts a single bounded watch without further approval', async t => {
  const f = await publicationFixture();
  t.after(f.close);
  const { preview, act } = await f.repair();
  f.control.loseDraft = true;
  const uncertain = await preview('repair/uncertain');
  assert.equal((await act({ intent: 'approve', binding: uncertain.binding })).status, 'draft-unknown');
  assert.equal((await act({ intent: 'watch' })).status, 'unavailable');
  f.control.loseDraft = false;
  const { binding } = await preview('repair/observe');
  const published = await act({ intent: 'approve', binding });
  assert.equal(published.status, 'published');
  const current = await act({ intent: 'watch' });
  assert.equal(current.intervalMs, 15000);
  assert.equal(current.windowMs, 600000);
  assert.equal(f.drafts.length, 2);
});

test('a complete empty inventory needs an authenticated declaration for this base', async t => {
  const f = await watchFixture();
  t.after(f.close);
  const read = await f.publish();
  assert.equal((await read()).status, 'unknown-ci');
  const before = f.charged();
  f.state.policy = { version: 1, repositoryId: 42, base: 'main', baseTip: f.baseTip, owner: 'ada', noCI: true };
  await f.advance();
  assert.equal((await read()).status, 'local-only');
  f.state.workflows = [3];
  await f.advance();
  assert.equal((await read()).status, 'unknown-ci');
  f.state.workflows = [];
  f.state.policy = { ...f.state.policy, baseTip: 'a'.repeat(40) };
  await f.advance();
  assert.equal((await read()).status, 'unknown-ci');
  f.state.policy = {
    version: 2,
    repositoryId: 42,
    base: 'main',
    baseTip: f.baseTip,
    owner: 'ada',
    checks: [
      { name: 'CodeRabbit', producer: 'app:2', kind: 'unrequested-review' },
      { name: 'npm', producer: 'app:2', kind: 'human' },
    ],
  };
  const run = (name: string, id: number, conclusion: string) => ({ name, id, head_sha: f.state.sha, status: 'completed', conclusion, app: { id: 2 } });
  f.state.required = ['build'];
  f.state.checks = [run('CodeRabbit', 2, 'skipped'), run('npm', 3, 'failure'), run('lint', 4, 'failure')];
  await f.advance();
  const report = await read();
  assert.equal(report.status, 'human');
  assert.deepEqual(report.checks, [
    { name: 'build', required: true, state: 'missing', outcome: 'missing' },
    { name: 'CodeRabbit', required: false, state: 'skipped', outcome: 'optional-review', producer: 'app:2', id: 2 },
    { name: 'npm', required: false, state: 'failure', outcome: 'human', producer: 'app:2', id: 3 },
    { name: 'lint', required: false, state: 'failure', outcome: 'blocked', producer: 'app:2', id: 4 },
  ]);
  f.state.checks = [run('CodeRabbit', 2, 'skipped'), run('npm', 5, 'success')];
  await f.advance();
  assert.equal((await read()).status, 'blocked');
  f.state.statuses = [
    { context: 'build', state: 'failure', creator: { id: 8 }, id: 7 },
    { context: 'build', state: 'success', creator: { id: 8 }, id: 6 },
  ];
  await f.advance();
  assert.equal((await read()).status, 'blocked');
  f.state.statuses.unshift({ context: 'build', state: 'success', creator: { id: 8 }, id: 8 });
  await f.advance();
  assert.equal((await read()).status, 'checks-passed');
  f.state.incomplete = true;
  await f.advance();
  assert.equal((await read()).status, 'held');
  f.state.incomplete = false;
  f.state.checks.push({ ...run('npm', 9, 'success'), app: { id: 19 } });
  await f.advance();
  assert.equal((await read()).status, 'held');
  f.state.checks.pop();
  const old = f.state.sha;
  const started = Promise.withResolvers<undefined>(),
    release = Promise.withResolvers<undefined>();
  f.state.barrier = async () => {
    started.resolve(undefined);
    await release.promise;
  };
  const polls = f.state.pulls;
  const first = f.advance();
  await started.promise;
  const second = f.advance();
  f.state.sha = 'c'.repeat(40);
  release.resolve(undefined);
  await Promise.all([first, second]);
  assert.equal(f.state.pulls, polls + 2);
  assert.equal((await read()).status, 'superseded');
  f.state.barrier = undefined;
  await f.advance();
  assert.equal((await read()).status, 'held');
  f.state.checks = [run('CodeRabbit', 10, 'skipped'), run('npm', 11, 'success'), run('lint', 12, 'failure')];
  await f.advance();
  const moved = await read();
  assert.equal(moved.status, 'blocked');
  assert.equal(moved.head, f.state.sha);
  assert.equal(JSON.stringify(moved).includes(old), false);
  f.state.login = 'bob';
  await f.advance();
  assert.equal((await read()).status, 'held');
  const count = f.state.reads.length;
  await f.advance(120000);
  assert.equal((await read()).status, 'expired');
  assert.equal(f.state.reads.length, count);
  assert.equal(f.bare('rev-parse', 'refs/heads/repair/watch'), old);
  assert.equal(f.charged(), before);
  assert.equal(f.state.writes, 2);
});
