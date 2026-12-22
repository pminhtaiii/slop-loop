import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { computeWorkspaceVolumeIds } from '../../../src/foundation/docker-workspace-policy.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { StatePortStore } from '../../../src/persistence/adapters/state-port-test-support.ts';
import { WorkspaceOwnerStore, type WorkspaceOwnerExpectation } from '../../../src/persistence/adapters/workspace-owner-store.ts';
import { seedTaskState } from '../../../src/runtime/real-tier-task-seed.ts';
import { createTestBugTask } from '../support/uc03/state-fixtures.ts';

async function fixture(t: test.TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'workspace-owner-store-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new DurableStore(root);
  await store.init();
  const task = createTestBugTask();
  const ids = { taskId: task.taskId, runId: 'run-owner', workspaceId: 'workspace-owner' };
  await new StatePortStore(store).writeTask(task.taskId, seedTaskState(task, ids));
  const digest = computeCanonicalSha256(task);
  const expected: WorkspaceOwnerExpectation = {
    ids,
    repositoryId: task.repositoryId,
    preparation: digest,
    profile: digest,
    hostRevision: 'a'.repeat(40),
    image: { label: 'test', imageId: 'sha256:' + 'a'.repeat(64), base: 'test', platform: 'linux/amd64', user: '1000:1000' },
    volumes: computeWorkspaceVolumeIds(ids.taskId, ids.workspaceId),
    executor: { adapter: 'controlled', incarnation: 'initial', generation: 1, pid: 2147483647 },
  };
  const owners = new WorkspaceOwnerStore(store);
  const recoveryPath = join(root, 'workspace-recoveries', computeCanonicalSha256(task.taskId).slice(7) + '.json');
  const next = (incarnation: string): WorkspaceOwnerExpectation => ({ ...expected, executor: { ...expected.executor, incarnation, pid: process.pid } });
  return { store, expected, owners, digest, recoveryPath, next };
}

test('task-keyed publication preserves missing owners and reopens the validated chain', async t => {
  const h = await fixture(t);
  assert.equal(await h.owners.read(h.expected), null);
  await assert.rejects(h.owners.require(h.expected, h.digest), /WORKSPACE_OWNER_REQUIRED/u);
  assert.equal(await h.owners.publish(h.expected, h.digest), 1);
  assert.equal(await h.owners.require(h.expected, h.digest), 1);
  assert.equal(await h.owners.recover(h.next('successor'), h.digest, () => ({ workspaceGeneration: 1, hasActiveLease: false })), 2);
  const reopened = new WorkspaceOwnerStore(new DurableStore(h.store.baseDir));
  const chain = await reopened.read(h.expected);
  assert.equal(chain?.current.incarnation, 'successor');
  assert.equal(chain?.current.generation, 2);
  assert.equal(chain?.initial.executor.incarnation, 'initial');
  await assert.rejects(reopened.require(h.expected, h.digest), /WORKSPACE_OWNER_REQUIRED/u);
});

test('competing successors cannot overwrite the winner; stale executors and active leases refuse', async t => {
  const h = await fixture(t);
  await h.owners.publish(h.expected, h.digest);
  await assert.rejects(
    h.owners.recover(h.next('leased'), h.digest, () => ({ workspaceGeneration: 1, hasActiveLease: true })),
    /WORKSPACE_OWNER_REQUIRED/u,
  );
  await assert.rejects(
    h.owners.recover({ ...h.next('stale'), executor: { ...h.next('stale').executor, generation: 3 } }, h.digest, () => ({ workspaceGeneration: 1, hasActiveLease: false })),
    /WORKSPACE_OWNER_REQUIRED/u,
  );
  const results = await Promise.allSettled(
    ['a', 'b'].map(id => new WorkspaceOwnerStore(new DurableStore(h.store.baseDir)).recover(h.next(id), h.digest, () => ({ workspaceGeneration: 1, hasActiveLease: false }))),
  );
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  const winner = await h.owners.read(h.expected);
  assert.equal(winner?.current.generation, 2);
  const before = readFileSync(h.recoveryPath, 'utf8');
  const loser = winner?.current.incarnation === 'a' ? 'b' : 'a';
  await assert.rejects(
    h.owners.recover(h.next(loser), h.digest, () => ({ workspaceGeneration: 1, hasActiveLease: false })),
    /WORKSPACE_OWNER_REQUIRED/u,
  );
  assert.equal(readFileSync(h.recoveryPath, 'utf8'), before);
});

test('recovery checks a lease acquired while waiting for task serialization', async t => {
  const h = await fixture(t);
  await h.owners.publish(h.expected, h.digest);
  let release = (): void => {
    throw new Error('missing lock barrier');
  };
  let entered = (): void => {
    throw new Error('missing entry barrier');
  };
  const held = new Promise<void>(resolve => {
    entered = resolve;
  });
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  const blocker = new StatePortStore(h.store).locked(h.expected.ids.taskId, async () => {
    entered();
    await gate;
  });
  await held;
  let hasActiveLease = false;
  const recovery = assert.rejects(
    h.owners.recover(h.next('lease-after-wait'), h.digest, () => ({ workspaceGeneration: 1, hasActiveLease })),
    /WORKSPACE_OWNER_REQUIRED/u,
  );
  hasActiveLease = true;
  release();
  await blocker;
  await recovery;
  assert.equal((await h.owners.read(h.expected))?.current.incarnation, 'initial');
});

test('failed publication keeps prior ownership and allows a retry', async t => {
  const h = await fixture(t);
  await h.owners.publish(h.expected, h.digest);
  const fault = t.mock.method(StatePortStore.prototype, 'writeJson', async () => {
    throw new Error('controlled write failure');
  });
  await assert.rejects(
    h.owners.recover(h.next('retry'), h.digest, () => ({ workspaceGeneration: 1, hasActiveLease: false })),
    /WORKSPACE_OWNER_REQUIRED/u,
  );
  assert.equal((await h.owners.read(h.expected))?.current.incarnation, 'initial');
  fault.mock.restore();
  assert.equal(await h.owners.recover(h.next('retry'), h.digest, () => ({ workspaceGeneration: 1, hasActiveLease: false })), 2);
});

for (const mutation of ['broken-link', 'cycle', 'digest'] as const)
  test(`rejects ${mutation} without mutating stored authority`, async t => {
    const h = await fixture(t);
    await h.owners.publish(h.expected, h.digest);
    await h.owners.recover(h.next('next'), h.digest, () => ({ workspaceGeneration: 1, hasActiveLease: false }));
    const stored = JSON.parse(readFileSync(h.recoveryPath, 'utf8')) as {
      content: { initialDigest: string; chain: { predecessorDigest: string; executor: WorkspaceOwnerExpectation['executor'] }[] };
      digest: string;
    };
    const prior = stored.content.chain[0];
    assert.ok(prior);
    if (mutation === 'broken-link') prior.predecessorDigest = h.digest;
    if (mutation === 'cycle') {
      stored.content.chain.push({ predecessorDigest: computeCanonicalSha256({ initialDigest: stored.content.initialDigest, ...prior }), executor: { ...h.expected.executor, generation: 3 } });
    }
    stored.digest = mutation === 'digest' ? h.digest : computeCanonicalSha256(stored.content);
    writeFileSync(h.recoveryPath, JSON.stringify(stored));
    const before = readFileSync(h.recoveryPath, 'utf8');
    await assert.rejects(h.owners.read(h.expected), /WORKSPACE_OWNER_REQUIRED/u);
    await assert.rejects(
      h.owners.recover(h.next('refused'), h.digest, () => ({ workspaceGeneration: 1, hasActiveLease: false })),
      /WORKSPACE_OWNER_REQUIRED/u,
    );
    assert.equal(readFileSync(h.recoveryPath, 'utf8'), before);
  });
