import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { computeCanonicalSha256 } from '../../../src/contracts/foundation/uc03.ts';
import { DockerLifecycleJournal, LifecycleJournalWriteError, type LockedLifecycleJournal } from '../../../src/foundation/docker-lifecycle-journal.ts';
import { LIFECYCLE_PROTOCOL, sealLifecycleJournal } from '../../../src/foundation/docker-lifecycle-records.ts';
import { createControlledDockerHost, pinnedHostOf } from '../../../src/foundation/docker-workspace-host.ts';
import type { LifecycleJournal } from '../../../src/foundation/docker-workspace-types.ts';
import { FileStateRecordStorage } from '../../../src/persistence/adapters/state-port-v02-file-store.ts';
import type { WorkspaceAuthorityBinding } from '../../../src/persistence/adapters/workspace-operation-authority.ts';
import { DurableStore } from '../../../src/persistence/store.ts';

const evidenceRoot = resolve('.agent-work/review012/run08');
const endpoint = 'unix:///controlled-docker.sock';
const daemonIdentity = 'controlled-daemon';
const digest = `sha256:${'a'.repeat(64)}`;
const key = { kind: 'docker-lifecycle' } as const;

function binding(): WorkspaceAuthorityBinding {
  return {
    taskId: 'task-journal',
    runId: 'run-journal',
    workspaceId: 'workspace-journal',
    repositoryId: 'repository',
    workingRoot: digest,
    image: digest,
    platform: 'linux/amd64',
    w1: digest,
    criteria: digest,
    check: digest,
    config: digest,
    limits: digest,
    profile: digest,
    daemon: { endpoint, identity: daemonIdentity },
    resources: { repoVolumeId: 'repo-original', scratchVolumeId: 'scratch-original' },
  };
}

function controlledHost(namespace = 'journal-test') {
  return createControlledDockerHost({
    endpoint,
    daemonIdentity,
    namespace,
    spawn: async () => {
      throw new Error('NO_DOCKER_CALL_EXPECTED');
    },
  });
}

function settled(): LifecycleJournal {
  return {
    volumes: {
      'repo-original': { role: 'repo', state: 'created', operationId: 'op-original' },
      'scratch-original': { role: 'scratch', state: 'created', operationId: 'op-original' },
    },
    containers: { 'anchor-original': { kind: 'anchor', operationId: 'op-original', intent: digest, id: 'b'.repeat(64), state: 'created', exitCode: null } },
    anchor: 'anchor-original',
  };
}

async function fixture() {
  await mkdir(evidenceRoot, { recursive: true });
  const root = await mkdtemp(join(evidenceRoot, 'store-'));
  const store = new DurableStore(root);
  await store.init();
  const host = controlledHost();
  const workspace = binding();
  const journal = await DockerLifecycleJournal.open(store, host, workspace);
  return { store, host, workspace, journal, records: new FileStateRecordStorage(store) };
}

async function observed(journal: { read(): ReturnType<DockerLifecycleJournal['read']> }): Promise<LifecycleJournal> {
  const read = await journal.read();
  assert.equal(read.status, 'observed');
  assert.ok('journal' in read);
  return read.journal;
}

test('existing seals keep exact layout and digest, round-trip and survive reopening', async () => {
  const { store, host, workspace, records, journal } = await fixture();
  const pinned = pinnedHostOf(host);
  assert.ok(pinned);
  const bound = computeCanonicalSha256({
    protocol: LIFECYCLE_PROTOCOL,
    store: await fs.realpath(store.baseDir),
    binding: workspace,
    host: { endpoint, daemon: daemonIdentity, namespace: pinned.namespace, tier: pinned.tier, lifetime: pinned.lifetime },
  });
  assert.equal(journal.bindingDigest, bound);
  assert.equal(records.recordPath(workspace.taskId, key), join(store.claimDir, workspace.taskId, 'v02', 'docker-lifecycle.json'));
  await records.write(workspace.taskId, key, sealLifecycleJournal(bound, 'controlled', settled()));
  assert.deepEqual(await observed(journal), settled());
  await journal.mutate(value => {
    value.volumes['view-workspace-journal-one'] = { role: 'view', state: 'created', operationId: 'op-view' };
  });
  const reopened = await DockerLifecycleJournal.open(new DurableStore(store.baseDir), host, workspace);
  assert.deepEqual(await observed(reopened), await observed(journal));
});

test('missing provisioning can initialize explicitly; activity and recovery retain unavailable results', async () => {
  const { journal } = await fixture();
  assert.deepEqual(await journal.read(), { status: 'missing' });
  assert.equal(await journal.prepareClosure('op-original'), null);
  await assert.rejects(
    journal.mutate(() => undefined),
    /UNAVAILABLE/u,
  );
  assert.deepEqual(await journal.read(), { status: 'missing' });
  assert.deepEqual(await journal.mutate(() => undefined, { initializeMissing: true }), { volumes: {}, containers: {}, anchor: null });
  assert.deepEqual(await observed(journal), { volumes: {}, containers: {}, anchor: null });
});

test('provisioning terminal closure can settle an untouched missing journal without granting recovery evidence', async () => {
  const { journal } = await fixture();
  const closure = journal.createClosure('op-original', { initializeMissing: true });
  assert.ok(await closure.close());
  assert.deepEqual(await journal.read(), { status: 'missing' });
  assert.equal(await journal.prepareClosure('op-original'), null);
  await closure.prune();
  assert.deepEqual(await journal.read(), { status: 'missing' });
});

test('host, store and workspace binding differences refuse existing evidence without replacing it', async () => {
  const { store, host, workspace, journal, records } = await fixture();
  await journal.mutate(value => Object.assign(value, settled()), { initializeMissing: true });
  const before = await records.read(workspace.taskId, key);
  for (const changed of [
    await DockerLifecycleJournal.open(store, controlledHost('other-namespace'), workspace),
    await DockerLifecycleJournal.open(store, host, { ...workspace, runId: 'run-other' }),
    await DockerLifecycleJournal.open(store, host, { ...workspace, resources: { repoVolumeId: 'repo-other', scratchVolumeId: 'scratch-original' } }),
  ]) {
    assert.deepEqual(await changed.read(), { status: 'invalid' });
    assert.equal(await changed.prepareClosure('op-original'), null);
    await assert.rejects(
      changed.mutate(() => undefined, { initializeMissing: true }),
      /INVALID/u,
    );
  }
  await assert.rejects(DockerLifecycleJournal.open(store, host, { ...workspace, daemon: { endpoint, identity: 'foreign-daemon' } }), /HOST_MISMATCH/u);
  await assert.rejects(DockerLifecycleJournal.open(store, { tier: 'controlled' }, workspace), /INVALID_BINDING/u);
  const other = await fixture();
  await other.records.write(workspace.taskId, key, before?.value);
  assert.deepEqual(await other.journal.read(), { status: 'invalid' });
  assert.deepEqual(await records.read(workspace.taskId, key), before);
});

test('altered digests, malformed seals and resource substitution never initialize over a present record', async () => {
  const { journal, records, workspace } = await fixture();
  const valid = sealLifecycleJournal(journal.bindingDigest, 'controlled', settled());
  const wrongResources = settled();
  const original = wrongResources.volumes['repo-original'];
  assert.ok(original);
  wrongResources.volumes['repo-foreign'] = original;
  delete wrongResources.volumes['repo-original'];
  for (const invalid of [
    null,
    {},
    { ...valid, checksum: digest },
    { ...valid, tier: 'isolated' },
    { ...valid, protocol: 'other' },
    sealLifecycleJournal(journal.bindingDigest, 'controlled', { ...settled(), anchor: 'missing' }),
    sealLifecycleJournal(journal.bindingDigest, 'controlled', wrongResources),
  ]) {
    await records.write(workspace.taskId, key, invalid);
    assert.deepEqual(await journal.read(), { status: 'invalid' });
    assert.equal(await journal.prepareClosure('op-original'), null);
    let called = false;
    await assert.rejects(
      journal.mutate(
        () => {
          called = true;
        },
        { initializeMissing: true },
      ),
      /INVALID/u,
    );
    assert.equal(called, false);
    assert.deepEqual(await records.read(workspace.taskId, key), { value: invalid });
  }
  await writeFile(records.recordPath(workspace.taskId, key), '{torn');
  assert.deepEqual(await journal.read(), { status: 'invalid' });
  await assert.rejects(
    journal.mutate(() => undefined, { initializeMissing: true }),
    /INVALID/u,
  );
  assert.equal(await readFile(records.recordPath(workspace.taskId, key), 'utf8'), '{torn');
});

test('invalid proposed content and drift refuse without changing the last valid state', async () => {
  const { journal } = await fixture();
  await journal.mutate(value => Object.assign(value, settled()), { initializeMissing: true });
  await assert.rejects(
    journal.mutate(value => {
      value.anchor = 'missing';
    }),
    /INVALID/u,
  );
  assert.deepEqual(await observed(journal), settled());
  let called = false;
  await assert.rejects(
    journal.mutate(
      () => {
        called = true;
      },
      { expectedDigest: digest },
    ),
    /DRIFT/u,
  );
  assert.equal(called, false);
  await assert.rejects(
    journal.mutate(() => {
      throw new Error('CALLBACK_REFUSAL');
    }),
    /CALLBACK_REFUSAL/u,
  );
  assert.deepEqual(await observed(journal), settled());
});

test('scoped operations reuse a held task lock, serialize siblings, and expire after the callback', { timeout: 5000 }, async () => {
  const { journal, store, host, workspace } = await fixture();
  let borrowed: LockedLifecycleJournal | undefined;
  await journal.locked(async locked => {
    borrowed = locked;
    await locked.mutate(() => undefined, { initializeMissing: true });
    await Promise.all(
      ['one', 'two'].map(name =>
        locked.mutate(value => {
          value.volumes[`view-workspace-journal-${name}`] = { role: 'view', operationId: 'op-view', state: 'created' };
        }),
      ),
    );
  });
  const expired = borrowed;
  assert.ok(expired);
  assert.throws(() => expired.read(), /LOCK_CLOSED/u);
  const other = await DockerLifecycleJournal.open(new DurableStore(store.baseDir), host, workspace);
  await Promise.all(
    [journal, other].map((writer, i) =>
      writer.mutate(value => {
        value.volumes[`view-workspace-journal-extra${i}`] = { role: 'view', operationId: 'op-view', state: 'created' };
      }),
    ),
  );
  assert.equal(Object.keys((await observed(journal)).volumes).length, 4);
});

test('closure retains terminal evidence, prunes once and refuses intervening drift', async () => {
  const { journal } = await fixture();
  await journal.mutate(
    value => {
      Object.assign(value, settled());
      value.containers['closed-helper'] = { kind: 'helper', operationId: 'op-helper', intent: digest, id: 'c'.repeat(64), state: 'removed', exitCode: 0 };
      value.volumes['view-workspace-journal-other'] = { role: 'view', operationId: 'op-other', state: 'removed' };
    },
    { initializeMissing: true },
  );
  const closure = journal.createClosure('op-helper');
  await assert.rejects(closure.prune(), /UNPREPARED/u);
  const original = await closure.close();
  assert.ok(original);
  assert.ok((await observed(journal)).containers['closed-helper']);
  await closure.prune();
  assert.equal((await observed(journal)).containers['closed-helper'], undefined);
  assert.deepEqual((await observed(journal)).volumes['view-workspace-journal-other'], { role: 'view', operationId: 'op-other', state: 'removed' });
  assert.equal(await closure.close(), original);
  await closure.prune();
  const prepared = await journal.prepareClosure('op-original');
  assert.ok(prepared);
  await journal.mutate(value => {
    value.volumes['view-workspace-journal-drift'] = { role: 'view', operationId: 'op-drift', state: 'created' };
  });
  const before = await observed(journal);
  await assert.rejects(journal.commitClosure(prepared), /DRIFT/u);
  assert.deepEqual(await observed(journal), before);
});

test('interrupted publication exposes only the last complete record and remains readable after reopen', async t => {
  const { store, journal, host, workspace, records } = await fixture();
  await journal.mutate(value => Object.assign(value, settled()), { initializeMissing: true });
  const path = records.recordPath(workspace.taskId, key);
  const before = await readFile(path, 'utf8');
  let staged = '';
  const rename = t.mock.method(fs, 'rename', async (from: string, to: string) => {
    assert.equal(to, path);
    staged = await readFile(from, 'utf8');
    assert.equal(await readFile(path, 'utf8'), before);
    assert.deepEqual(await observed(journal), settled());
    throw Object.assign(new Error('INTERRUPTED_BEFORE_RENAME'), { code: 'EIO' });
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(
      journal.mutate(value => {
        value.volumes['view-workspace-journal-new'] = { role: 'view', operationId: 'op-new', state: 'created' };
      }),
      error => {
        assert.ok(error instanceof LifecycleJournalWriteError);
        assert.match(String(error.cause), /INTERRUPTED_BEFORE_RENAME/u);
        return true;
      },
    );
  } finally {
    rename.mock.restore();
    syncBuiltinESMExports();
  }
  assert.ok(staged.includes('view-workspace-journal-new'));
  assert.equal(await readFile(path, 'utf8'), before);
  assert.equal(
    (await readdir(join(store.claimDir, workspace.taskId, 'v02'))).some(name => name.startsWith('.tmp-')),
    false,
  );
  // A process interruption can leave staging bytes behind; only the logical record is visible.
  await writeFile(join(store.claimDir, workspace.taskId, 'v02', '.tmp-interrupted'), staged.slice(0, 30));
  assert.deepEqual(await observed(await DockerLifecycleJournal.open(store, host, workspace)), settled());
  await journal.mutate(value => {
    value.volumes['view-workspace-journal-final'] = { role: 'view', operationId: 'op-final', state: 'created' };
  });
  assert.ok((await observed(journal)).volumes['view-workspace-journal-final']);
});
