import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { withWriterLock } from '../../../src/runtime/task-lock.ts';
import { fresh, restore, transition, watchName } from '../../../src/runtime/task-pr-store.ts';
import type { PullIdentity } from '../../../src/runtime/task-pr-github.ts';
import { recoverFixture } from './task-pr-recover.fixture.ts';
import { investigationFixture } from './task-pr-investigate.fixture.ts';

test('later rule pages can require missing checks and partial inventories never clear the watch', async t => {
  const f = await investigationFixture();
  t.after(f.close);
  const read = await f.publish();
  await read();
  f.state.pending = false;
  const full = Array.from({ length: 100 }, () => ({ type: 'update' }));
  f.state.branchRules = path =>
    path.endsWith('?per_page=100&page=1')
      ? full
      : path.endsWith('?per_page=100&page=2')
        ? [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'late', integration_id: 15 }] } }]
        : [];
  await f.advance();
  const report = await read();
  assert.ok(Array.isArray(report.checks) && report.checks.some(check => check.name === 'late' && check.outcome === 'missing'));
  f.state.branchRules = () => full;
  const before = f.state.reads.length;
  await f.advance();
  assert.equal((await read()).status, 'held');
  assert.equal(f.state.reads.slice(before).filter(path => path.includes('/rules/branches/')).length, 10);
  f.state.branchRules = () => ({});
  await f.advance();
  assert.equal((await read()).status, 'held');
  assert.equal(f.state.writes, 2);
});

test('a decline survives CI changes and a temporary read failure only for the original request', async t => {
  const f = await investigationFixture();
  t.after(f.close);
  f.state.extra = true;
  const read = await f.publish();
  const first = await read();
  assert.equal(first.status, 'pending');
  assert.ok(Array.isArray(first.findings));
  const command = { binding: first.findings[0].binding, resolution: 'decline' };
  const current = await read(command);
  assert.ok(Array.isArray(current.findings));
  assert.equal(current.findings[0].disposition, 'decline');
  f.state.pending = false;
  await f.advance();
  const green = await read();
  assert.equal(green.status, 'checks-passed');
  assert.ok(Array.isArray(green.findings));
  assert.equal(green.findings[0].disposition, 'decline');
  f.state.unavailable = true;
  await f.advance();
  const held = await read();
  assert.equal(held.status, 'held');
  assert.equal(held.findings, undefined);
  assert.equal(held.proposal, undefined);
  f.state.unavailable = false;
  await f.advance();
  const restored = await read();
  assert.ok(Array.isArray(restored.findings));
  assert.equal(restored.findings[0].disposition, 'decline');
  f.state.sha = 'c'.repeat(40);
  await f.advance();
  const changed = await read();
  assert.ok(Array.isArray(changed.findings));
  assert.equal(changed.findings[0].disposition, undefined);
  assert.equal(f.state.writes, 2);
});

test('journal contention allows polling and explicit resume, and one unreadable project does not block another', async t => {
  const f = await recoverFixture();
  t.after(f.close);
  const call = await f.publish();
  const initial = await call('watch');
  const identities: PullIdentity[] = [];
  await restore(
    f.directory,
    async () => true,
    value => identities.push(value),
  );
  assert.equal(identities.length, 1);
  const identity = identities[0];
  assert.ok(identity);
  const lock = join(f.directory, watchName(identity) + '.writer');
  const stopped = await call('watch-stop', initial.binding);
  assert.equal(stopped.status, 'stopped');
  const pulls = f.state.pulls;
  await withWriterLock(lock, async () => {
    await f.restart();
    assert.equal((await call('watch')).status, 'held');
  });
  const current = await call('watch');
  assert.equal(current.status, 'stopped');
  assert.equal(f.state.pulls, pulls);
  await withWriterLock(lock, async () => {
    assert.equal((await call('watch-resume', current.binding)).status, 'held');
  });
  assert.equal((await call('watch-resume', current.binding)).status, 'unknown-ci');
  await withWriterLock(lock, async () => f.advance());
  const before = f.state.pulls;
  await f.advance();
  assert.equal(f.state.pulls, before + 2);
  assert.equal((await call('watch')).status, 'unknown-ci');
  assert.equal(f.state.writes, 2);
  const second = { ...identity, url: 'https://github.com/team/demo/pull/18' };
  await transition(f.directory, second, async () => fresh(second, 10, 2000));
  let visited = 0;
  const attached: PullIdentity[] = [];
  await restore(
    f.directory,
    async () => {
      if (++visited === 1) throw new Error('unreadable attestation');
      return true;
    },
    value => attached.push(value),
  );
  assert.equal(visited, 2);
  assert.equal(attached.length, 1);
});
