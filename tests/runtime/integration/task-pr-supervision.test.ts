import assert from 'node:assert/strict';
import test from 'node:test';
import { feedbackFixture } from './task-pr-feedback.fixture.ts';

test('a monitor-only watch cannot gain repair authority by changing settings and resuming', async t => {
  const f = await feedbackFixture();
  t.after(f.close);
  f.state.monitor = true;
  const act = await f.publish();
  assert.equal((await act('watch')).monitorOnly, true);
  f.state.monitor = false;
  await f.restart();
  const previous = await act('watch');
  const resumed = await act('watch-resume', previous.binding);
  assert.equal(resumed.monitorOnly, true);
  assert.equal(resumed.canRepair, false);
  assert.equal((await act('repair-preview', resumed.binding)).status, 'stale');
  assert.equal(f.state.writes, 2);
});
import { handoffFixture } from './task-pr-handoff.fixture.ts';
import { reopen } from './task-pr-supervision.fixture.ts';
import { investigationFixture } from './task-pr-investigate.fixture.ts';
import { digest } from '../../../src/runtime/task-state.ts';
import { advanceHead } from '../../../src/runtime/task-publication-push.ts';
import { join } from 'node:path';

function declaration(baseTip: string) {
  return { owner: 'ada', version: 1, repositoryId: 42, base: 'main', baseTip, noCI: true };
}

test('an external revision waits for explicit supervision even with fresh internal proof', async t => {
  const f = await handoffFixture();
  t.after(f.close);
  const read = await f.publish();
  await read();
  const remote = await reopen(f, { ownerPolicy: () => declaration(f.baseTip) });
  t.after(remote.close);
  const restarted = await remote.call();
  const resumed = await remote.call('watch-resume', restarted.binding);
  assert.equal(resumed.status, 'local-only');
  f.state.sha = f.baseTip;
  await remote.poll();
  const moved = await remote.call();
  assert.equal(remote.ready, 0);
  assert.equal(moved.head, f.baseTip);
  assert.equal(moved.automaticHandoff, false);
  await remote.call('watch-resume', moved.binding);
  await remote.poll();
  assert.equal(remote.ready, 1);
});

test('an owner adapter cannot make stale evidence current by rewriting the target', async t => {
  const f = await handoffFixture();
  t.after(f.close);
  const read = await f.publish();
  await read();
  const remote = await reopen(f, {
    ownerPolicy: (_, target) => {
      Object.assign(target, { baseTip: 'b'.repeat(40) });
      return declaration('b'.repeat(40));
    },
  });
  t.after(remote.close);
  const restarted = await remote.call();
  assert.equal(restarted.status, 'unknown-ci');
  assert.equal(restarted.eligible, undefined);
});

test('the last in-flight poll drops a superseded observation on expiry', async t => {
  const f = await handoffFixture();
  t.after(f.close);
  const read = await f.publish();
  const previous = await read();
  f.state.barrier = () => {
    f.state.sha = f.baseTip;
    void f.advance(120000);
    return Promise.resolve();
  };
  await f.advance();
  const expired = await read();
  assert.equal(expired.status, 'expired');
  assert.equal(expired.head, undefined);
  assert.notEqual(previous.head, undefined);
  assert.equal(f.state.ready, 0);
});

test('accepting a dispute without a file holds the proposal for scope clarification', async t => {
  const f = await investigationFixture();
  t.after(f.close);
  f.state.extra = true;
  f.state.pending = false;
  const read = await f.publish();
  const result = await read();
  assert.ok(Array.isArray(result.findings));
  let accepted = result;
  for (const row of result.findings.filter(row => row.category === 'disputed')) accepted = await read({ binding: row.binding, resolution: 'accept' });
  assert.ok(Array.isArray(accepted.findings));
  assert.ok(accepted.findings.some(row => row.disposition === 'accept' && row.scopeRequired === true));
  assert.equal(accepted.investigation, 'uncertain');
  assert.equal(f.state.writes, 2);
});

test('fresh correction permission on a ready PR delivers the newly approved reply once', async t => {
  const f = await feedbackFixture();
  t.after(f.close);
  const act = await f.publish();
  await act('watch');
  const delta = { 'main.py': 'corrected\n' };
  const remote = await reopen(
    f,
    {
      ownerPolicy: () => declaration(f.baseTip),
      diagnose: ({ findings }) =>
        findings.map(row => ({ id: row.id, category: row.author === 'ada' ? 'information' : 'correction', reason: row.author === 'ada' ? 'Verification report' : row.summary, file: 'main.py' })),
      repair: {
        correction: () => digest(delta),
        async apply(scope) {
          f.state.attempts++;
          return { ...scope, delta };
        },
        async push(input) {
          const result = await advanceHead(input, () => join(f.base, 'origin.git'));
          f.state.sha = f.bare('rev-parse', 'refs/heads/' + f.state.head);
          return result;
        },
      },
      async reconcile(_, operation) {
        return operation.head === f.state.sha ? 'confirmed' : 'ambiguous';
      },
    },
    false,
  );
  t.after(remote.close);
  let result = await remote.call();
  assert.equal(result.status, 'handoff');
  for (const intent of ['watch-follow-up', 'repair-preview', 'repair-approve', 'repair-commit', 'repair-push']) result = await remote.call(intent, result.binding);
  assert.equal(result.operation, 'confirmed', JSON.stringify(result));
  await remote.poll();
  assert.equal(remote.messages.length, 2);
  assert.equal((await remote.call()).conversationStatus, 'settled');
  assert.equal(remote.ready, 0);
});
import { restore, transition } from '../../../src/runtime/task-pr-store.ts';
import type { PullIdentity } from '../../../src/runtime/task-pr-github.ts';
import { projectLibrary } from '../../../src/runtime/project-library.ts';

test('a reconciliation callback cannot change the recorded expected head', async t => {
  const f = await handoffFixture();
  t.after(f.close);
  const read = await f.publish();
  await read();
  const identities: PullIdentity[] = [];
  await restore(
    f.directory,
    async () => true,
    id => identities.push(id),
  );
  const identity = identities[0];
  assert.ok(identity);
  await transition(f.directory, identity, async record => {
    assert.ok(record);
    record.operation = { kind: 'push', id: 'pending', head: 'f'.repeat(40), status: 'pending' };
    return record;
  });
  const remote = await reopen(f, {
    async reconcile(_, op) {
      Object.assign(op, { head: f.state.sha });
      return 'confirmed';
    },
  });
  t.after(remote.close);
  assert.equal((await remote.call()).operation, 'ambiguous');
});

test('invalid monitor mode and non-string receipt states fail closed', async t => {
  const f = await handoffFixture();
  t.after(f.close);
  assert.throws(() => projectLibrary({ directory: f.directory, watch: { monitorOnly: JSON.parse('0') } }, 'test'));
  const read = await f.publish();
  await read();
  const identities: PullIdentity[] = [];
  await restore(
    f.directory,
    async () => true,
    id => identities.push(id),
  );
  const identity = identities[0];
  assert.ok(identity);
  await transition(f.directory, identity, async record => {
    assert.ok(record);
    record.ready = { id: 'a'.repeat(64), head: f.state.sha, baseTip: f.baseTip, status: JSON.parse('["pending"]'), localOnly: false };
    return record;
  });
  await f.restart();
  assert.equal((await read()).status, 'unavailable');
  assert.equal(f.state.ready, 0);
});
