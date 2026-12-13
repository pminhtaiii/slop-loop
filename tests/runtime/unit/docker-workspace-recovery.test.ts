import assert from 'node:assert/strict';
import test from 'node:test';
import { observeHeldDockerWorkspace, recoveryCallAllowed, recoveryCallCurrent, verifyDockerLifecycleAnchor } from '../../../src/foundation/docker-workspace-recovery.ts';
import type { CreateLifecycleOptions } from '../../../src/foundation/docker-workspace-types.ts';
import type { WorkspaceRecoveryObservationHandle } from '../../../src/persistence/adapters/workspace-operation-authority.ts';
import type { PinnedDockerHost } from '../../../src/foundation/docker-workspace-host.ts';
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { computeCanonicalSha256, computeCheckSetDigest } from '../../../src/contracts/foundation/uc03.ts';
import { createDockerOwnedLifecycle, isDockerOwnedLifecycle } from '../../../src/foundation/docker-owned-lifecycle.ts';
import { DockerLifecycleJournal } from '../../../src/foundation/docker-lifecycle-journal.ts';
import { sealLifecycleJournal } from '../../../src/foundation/docker-lifecycle-records.ts';
import { createControlledDockerHost } from '../../../src/foundation/docker-workspace-host.ts';
import type { StructuredSpawn } from '../../../src/foundation/docker-controller.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { DurableStatePortV02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import { DurableApprovalStore } from '../../../src/persistence/adapters/approval-store-adapter.ts';
import { DEFAULT_POLICY_PROFILE } from '../../../src/persistence/adapters/approval-types.ts';
import { FileStateRecordStorage } from '../../../src/persistence/adapters/state-port-v02-file-store.ts';
import {
  beginWorkspaceRecoveryObservation,
  createWorkspaceRecoveryReader,
  freezeWorkspaceAuthority,
  initializeWorkspaceAuthority,
  issueEligibleWorkspaceSuccessor,
  readWorkspaceAuthority,
  readWorkspaceRecoveryEligibility,
} from '../../../src/persistence/adapters/workspace-operation-authority.ts';
import { withWorkingCopyRecord, workingCopyRoot, type WorkingCopyRecord } from '../../../src/runtime/real-tier-working-copy.ts';
import { requireRealTierWorkspaceOwner } from '../../../src/runtime/real-tier-workspace-owner.ts';
import { seedTaskState } from '../../../src/runtime/real-tier-task-seed.ts';
import { computeWorkspaceVolumeIds } from '../../../src/foundation/docker-workspace-policy.ts';
import { createTestBugTask } from '../support/uc03/state-fixtures.ts';
import { FIXTURE_IMAGE } from '../support/uc03/workspace-operation-authority-child.ts';
test('held observation refuses fabricated host/handles before loading A or dispatching', async () => {
  assert.equal(
    (await observeHeldDockerWorkspace({ host: { tier: 'controlled' }, profile: null } as unknown as CreateLifecycleOptions & { observation: WorkspaceRecoveryObservationHandle })).status,
    'refused',
  );
  const host = {} as PinnedDockerHost;
  for (const scope of [undefined, {}, Object.freeze({ kind: 'workspace-effect-scope', operationId: 'op-copied' })]) {
    assert.equal(recoveryCallCurrent(scope, host, ['container', 'create']), false);
    assert.equal(await recoveryCallAllowed(scope, host, ['container', 'create']), false);
  }
});

import type { LifecycleJournal, DockerProfile } from '../../../src/foundation/docker-workspace-types.ts';
test('only initial bootstrap resumes confirmed partial volumes and prior anchor history blocks it', { timeout: 5000 }, async () => {
  const journal: LifecycleJournal = { volumes: { repo: { role: 'repo', state: 'created', operationId: 'op-initial' } }, containers: {}, anchor: null };
  let calls = 0;
  const inspect = async () => {
    calls++;
    return null;
  };
  const profile = {} as DockerProfile;
  await verifyDockerLifecycleAnchor(journal, profile, { repo: 'repo', scratch: 'scratch' }, 'bound', true, inspect);
  await assert.rejects(verifyDockerLifecycleAnchor(journal, profile, { repo: 'repo', scratch: 'scratch' }, 'bound', false, inspect), /ANCHOR_MISSING/u);
  journal.containers['anchor-original'] = { kind: 'anchor', state: 'removed', id: 'a'.repeat(64), intent: `sha256:${'b'.repeat(64)}`, operationId: 'op-initial', exitCode: null };
  await assert.rejects(verifyDockerLifecycleAnchor(journal, profile, { repo: 'repo', scratch: 'scratch' }, 'bound', true, inspect), /ANCHOR_MISSING/u);
  assert.equal(calls, 0);
});

/** Real authority/state stores; only the external Docker transport is controlled. */
async function workspaceFixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'lifecycle-callers-')));
  const store = new DurableStore(join(root, 'store'));
  await store.init();
  const authority = { ...DEFAULT_POLICY_PROFILE.policyIdentity, issuerKeyRef: 'issuer', decisionAuthorityGeneration: 1 };
  const task = createTestBugTask({ configId: authority.configId, configVersion: authority.configVersion });
  const ids = { taskId: task.taskId, runId: 'run-journal', workspaceId: 'workspace-journal' };
  for (const dir of ['copy-parent/copy', 'retained/repository/' + ids.taskId]) mkdirSync(join(root, dir), { recursive: true });
  const profile = { image: FIXTURE_IMAGE };
  const metadata = { profileDigest: computeCanonicalSha256(profile) };
  const revision = 'a'.repeat(40);
  const mappingBinding = { profile: metadata, revision };
  const mapping: WorkingCopyRecord = {
    schemaVersion: 1,
    bindingDigest: computeCanonicalSha256(mappingBinding),
    binding: mappingBinding,
    sourceTaskDigest: computeCanonicalSha256(task),
    sourceRevision: task.initialRevisionDigest,
    task,
    taskDigest: computeCanonicalSha256(task),
    ids,
    copy: workingCopyRoot(join(root, 'copy-parent/copy')),
    copyParent: workingCopyRoot(join(root, 'copy-parent')),
    baseline: workingCopyRoot(join(root, 'retained/repository', ids.taskId)),
    retainedParent: workingCopyRoot(join(root, 'retained')),
  };
  await withWorkingCopyRecord(store, ids.taskId, async (_, publish) => publish(mapping));
  const port = new DurableStatePortV02({ store, taskId: ids.taskId, initialControl: { controlVersion: 1, epoch: 1, mode: 'runnable' } });
  await port.transition(seedTaskState(task, ids), 0);
  assert.equal((await port.publishAuthority({ authorityRef: authority })).status, 'published');
  const approvalStorageDir = join(root, 'approvals');
  const approvals = new DurableApprovalStore({ storageDir: approvalStorageDir, durableStore: store, profile: DEFAULT_POLICY_PROFILE, provenance: 'real' });
  assert.equal(approvals.loadTaskControl(ids.taskId).safe.outcome, 'ok');
  const executor = { adapter: 'adapter', incarnation: 'incarnation', generation: 1, pid: process.pid };
  const ownerContext = {
    owners: { store },
    profile,
    metadata,
    revision,
    executor: { getAdapterIdentity: () => executor.adapter, getProcessIncarnation: () => executor.incarnation, getFencingGeneration: () => executor.generation },
  };
  await requireRealTierWorkspaceOwner(ownerContext as unknown as Parameters<typeof requireRealTierWorkspaceOwner>[0], ids, true);
  const endpoint = 'unix:///controlled-journal.sock';
  const daemon = 'controlled-journal-daemon';
  const volumes = computeWorkspaceVolumeIds(ids.taskId, ids.workspaceId);
  const owner = {
    schemaVersion: 1 as const,
    store: workingCopyRoot(store.baseDir),
    ids,
    repositoryId: task.repositoryId,
    preparation: computeCanonicalSha256(mapping),
    profile: computeCanonicalSha256(profile),
    hostRevision: revision,
    image: FIXTURE_IMAGE,
    volumes,
    executor,
  };
  const binding = {
    ...ids,
    repositoryId: task.repositoryId,
    workingRoot: mapping.copy.path,
    w1: computeCanonicalSha256(mapping),
    profile: computeCanonicalSha256(profile),
    criteria: computeCanonicalSha256(task.acceptanceCriteria),
    check: computeCheckSetDigest(task.requiredChecks),
    config: computeCanonicalSha256({ configId: task.configId, configVersion: task.configVersion }),
    limits: computeCanonicalSha256({ execution: task.limits, budget: task.budgetLimits }),
    image: computeCanonicalSha256(FIXTURE_IMAGE),
    platform: FIXTURE_IMAGE.platform,
    daemon: { endpoint, identity: daemon },
    resources: volumes,
  };
  const dockerProfile: DockerProfile = {
    profileId: FIXTURE_IMAGE.label,
    image: FIXTURE_IMAGE.base,
    imageDigest: FIXTURE_IMAGE.imageId,
    user: FIXTURE_IMAGE.user,
    readOnlyRootFilesystem: true,
    network: 'none',
    limits: { timeoutMs: 5000, maxMemoryBytes: 536870912, maxCpuCores: 1, maxPids: 64, maxOutputBytes: 65536 },
    mounts: [
      { source: volumes.repoVolumeId, target: '/workspace/repo', readOnly: true },
      { source: volumes.scratchVolumeId, target: '/workspace/scratch', readOnly: false },
    ],
  };
  const calls: string[][] = [];
  const allocated = new Set<string>();
  const containers = new Map<string, unknown>();
  const ok = (stdout = '') => ({ exitCode: 0, stdout, stderr: '', timedOut: false });
  const spawn: StructuredSpawn = async (_command, all) => {
    const args = all.slice(1);
    calls.push(args);
    if (args[0] === 'info') return ok(daemon);
    const id = args.at(-1) ?? '';
    if (args[0] === 'volume') {
      if (args[1] === 'create') {
        allocated.add(id);
        return ok(id);
      }
      if (allocated.has(id)) return ok(JSON.stringify([{ Name: id }]));
      return { ...ok(), exitCode: 1, stderr: `Error response from daemon: get ${id}: no such volume` };
    }
    if (args[1] === 'create') {
      const created = randomBytes(32).toString('hex');
      const labels = Object.fromEntries(
        args
          .filter(arg => arg.startsWith('--label='))
          .map(arg => {
            const pair = arg.slice(8);
            const i = pair.indexOf('=');
            return [pair.slice(0, i), pair.slice(i + 1)];
          }),
      );
      const mounts = args
        .filter(arg => arg.startsWith('--mount='))
        .map(arg => {
          const parts = arg.slice(8).split(',');
          const field = (name: string) => parts.find(part => part.startsWith(name + '='))?.slice(name.length + 1);
          return {
            Type: 'volume',
            Source: field('source'),
            Target: field('target'),
            ReadOnly: parts.includes('readonly'),
            ...(parts.includes('volume-nocopy') ? { VolumeOptions: { NoCopy: true } } : {}),
          };
        });
      containers.set(created, {
        Id: created,
        Name: '/' + args.find(arg => arg.startsWith('--name='))?.slice(7),
        Image: FIXTURE_IMAGE.imageId,
        Config: { Labels: labels },
        HostConfig: { AutoRemove: false, RestartPolicy: { Name: 'no' }, Mounts: mounts },
        State: { Status: 'created', StartedAt: '0001-01-01T00:00:00Z' },
      });
      return ok(created);
    }
    if (args[1] === 'inspect') return containers.has(id) ? ok(JSON.stringify([containers.get(id)])) : { ...ok(), exitCode: 1, stderr: `Error: No such object: ${id}` };
    if (args[1] === 'start') return ok(JSON.stringify({ version: 1, complete: true, entries: [] }));
    if (args[1] === 'wait') return ok('0');
    if (args[1] === 'rm') {
      containers.delete(id);
      return ok(id);
    }
    throw new Error('UNEXPECTED_CONTROLLED_CALL');
  };
  const host = createControlledDockerHost({ endpoint, daemonIdentity: daemon, namespace: 'journal-callers', spawn });
  const initialized = await initializeWorkspaceAuthority(store, binding);
  assert.equal(initialized.status, 'committed');
  if (initialized.status !== 'committed') throw new Error('fixture initialization refused');
  const options = { store, binding, host, recipient: initialized.handle, profile: dockerProfile };
  const lifecycle = await createDockerOwnedLifecycle(options);
  assert.ok(isDockerOwnedLifecycle(lifecycle));
  const journal = await DockerLifecycleJournal.open(store, host, binding);
  const hold = async () => {
    assert.equal((await freezeWorkspaceAuthority(store, binding)).status, 'committed');
    const reader = createWorkspaceRecoveryReader(store, binding, {
      owner,
      approvalStorageDir,
      operator: { actorId: 'operator', channelRef: 'channel', provenance: 'real' },
      profile: DEFAULT_POLICY_PROFILE,
    });
    const eligible = await readWorkspaceRecoveryEligibility(reader);
    assert.equal(eligible.status, 'observed', JSON.stringify(eligible));
    if (eligible.status !== 'observed') throw new Error('fixture ineligible');
    const next = await issueEligibleWorkspaceSuccessor(reader, {
      expectedGeneration: eligible.generation,
      expectedHeadChecksum: eligible.headChecksum,
      expectedEligibilityDigest: eligible.eligibilityDigest,
      evidenceDigest: computeCanonicalSha256('recovery'),
    });
    assert.equal(next.status, 'committed');
    if (next.status !== 'committed') throw new Error('fixture successor refused');
    const begun = await beginWorkspaceRecoveryObservation(next.handle);
    assert.equal(begun.status, 'committed');
    if (begun.status !== 'committed') throw new Error('fixture observation refused');
    return { ...options, recipient: next.handle, observation: begun.observation };
  };
  const provision = () =>
    lifecycle.withOperation('workspace-create', async scope => {
      await lifecycle.createVolume(scope, volumes.repoVolumeId);
      await lifecycle.createVolume(scope, volumes.scratchVolumeId);
      await lifecycle.createAnchor(scope);
    });
  return { root, options, lifecycle, journal, calls, hold, provision, store, binding };
}

test('provisioning, activity and held recovery round-trip one compatible journal across reopen', async () => {
  const f = await workspaceFixture();
  try {
    assert.deepEqual(await f.journal.read(), { status: 'missing' });
    assert.equal(await f.lifecycle.settled(), false);
    await f.provision();
    const before = await f.journal.read();
    assert.equal(before.status, 'observed');
    const reopened = await createDockerOwnedLifecycle(f.options);
    assert.ok(isDockerOwnedLifecycle(reopened));
    await reopened.withOperation('approval-activity', async () => assert.equal(await reopened.hasAnchor(), true));
    assert.deepEqual(await f.journal.read(), before);
    const held = await f.hold();
    const result = await observeHeldDockerWorkspace(held);
    assert.equal(result.status, 'observed', JSON.stringify(result));
    if (result.status === 'observed') assert.deepEqual(result.snapshot.entries, []);
    assert.deepEqual(await (await DockerLifecycleJournal.open(new DurableStore(f.store.baseDir), held.host, f.binding)).read(), before);
    const authority = await readWorkspaceAuthority(f.store, f.binding);
    assert.equal(authority.status, 'observed');
    if (authority.status === 'observed') {
      assert.equal(authority.view.pending, null);
      assert.equal(authority.view.mode, 'attached-held');
    }
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('held recovery refuses missing, malformed and sealed foreign records before transport effects', async () => {
  const f = await workspaceFixture();
  try {
    await f.provision();
    const held = await f.hold();
    const read = await f.journal.read();
    assert.equal(read.status, 'observed');
    if (read.status !== 'observed') throw new Error('fixture journal unavailable');
    const valid = sealLifecycleJournal(f.journal.bindingDigest, 'controlled', structuredClone(read.journal));
    read.journal.volumes['view-foreign-workspace-one'] = { role: 'view', state: 'created', operationId: 'op-foreign' };
    const foreign = sealLifecycleJournal(f.journal.bindingDigest, 'controlled', read.journal);
    const records = new FileStateRecordStorage(f.store);
    rmSync(records.recordPath(f.binding.taskId, { kind: 'docker-lifecycle' }));
    for (const invalid of [undefined, null, {}, { ...valid, checksum: `sha256:${'0'.repeat(64)}` }, { ...valid, tier: 'isolated' }, foreign]) {
      if (invalid !== undefined) await records.write(f.binding.taskId, { kind: 'docker-lifecycle' }, invalid);
      const before = f.calls.length;
      assert.deepEqual(await observeHeldDockerWorkspace(held), { status: 'refused', reason: 'observation-journal-unsettled' });
      assert.equal(
        f.calls.slice(before).some(args => args[0] !== 'info'),
        false,
      );
      assert.deepEqual(await records.read(f.binding.taskId, { kind: 'docker-lifecycle' }), invalid === undefined ? null : { value: invalid });
    }
    const authority = await readWorkspaceAuthority(f.store, f.binding);
    assert.equal(authority.status, 'observed');
    if (authority.status === 'observed') assert.equal(authority.view.pending?.operationId, held.observation.operationId);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('held recovery returns a refusal for a mismatched daemon binding without changing journal or authority', async () => {
  const f = await workspaceFixture();
  try {
    await f.provision();
    const held = await f.hold();
    const records = new FileStateRecordStorage(f.store);
    const before = await records.read(f.binding.taskId, { kind: 'docker-lifecycle' });
    const calls = f.calls.length;
    assert.deepEqual(
      await observeHeldDockerWorkspace({
        ...held,
        binding: { ...held.binding, daemon: { ...held.binding.daemon, identity: 'foreign-daemon' } },
      }),
      { status: 'refused', reason: 'observation-authority-unavailable' },
    );
    assert.equal(f.calls.length, calls);
    assert.deepEqual(await records.read(f.binding.taskId, { kind: 'docker-lifecycle' }), before);
    const authority = await readWorkspaceAuthority(f.store, f.binding);
    assert.equal(authority.status, 'observed');
    if (authority.status === 'observed') assert.equal(authority.view.pending?.operationId, held.observation.operationId);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});
