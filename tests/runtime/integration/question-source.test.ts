import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { createQuestionSourceRegistry } from '../../../src/runtime/question-source.ts';
import { createQuestionBudgetLedger } from '../../../src/questions/budget.ts';
import { createGuardedReadCapability } from '../../../src/foundation/guarded-read-capability.ts';
import { computeSourceManifestDigest } from '../../../src/foundation/question-repository-primitives.ts';
import type { QuestionIdentityV1, SourceSnapshotV1 } from '../../../src/contracts/questions/contracts.ts';
import type { TrustedFilesystemPort, TrustedQuestionRepositorySnapshotPort } from '../../../src/foundation/repository-types.ts';
import { QUESTION_FIXTURE_PROFILES } from '../../../eval/questions/cases.ts';

const digest = (text: string) => 'sha256:' + createHash('sha256').update(text).digest('hex');
const large = QUESTION_FIXTURE_PROFILES[2];
assert.ok(large);
const profile = large.profile;
const control = () => ({ signal: new AbortController().signal, deadlineEpochMs: Date.now() + 10_000 });

/** Controlled source-owner boundary; all repository consumers and guards are real. */
function fixture(
  texts = new Map([
    ['dirty.py', 'def dirty():\r\n    return 7\r\n'],
    ['untracked.py', 'value = 9\n'],
  ]),
  rejectClose = false,
) {
  const binding = { repositoryId: 'python', workspaceId: 'workspace', revisionDigest: digest('dirty-and-untracked'), policyDigest: digest('policy') };
  const manifest = [...texts].map(([path, text]) => ({ path, originalByteDigest: digest(text) })).sort((a, b) => a.path.localeCompare(b.path));
  const snapshot: SourceSnapshotV1 = {
    snapshotId: 'immutable-1',
    binding,
    manifest,
    manifestDigest: computeSourceManifestDigest(manifest),
    acquisitionId: 'owner-acquisition-1',
    admissionLimits: { maxFiles: 20, maxBytes: 100_000, maxElapsedMs: 5000 },
  };
  const identity: QuestionIdentityV1 = { sessionId: 'session', taskId: 'task', runId: 'run', questionId: 'question', binding, configDigest: digest('config') };
  let revoked = false;
  let reads = 0;
  let acquisitions = 0;
  let closes = 0;
  let liveReads = 0;
  const bindingPort = {
    async checkBinding() {
      return revoked ? { status: 'denied' } : { status: 'ok', binding };
    },
    async checkBindingBounded() {
      return this.checkBinding();
    },
  };
  const acquire = async () => {
    acquisitions++;
    return {
      snapshot,
      async readFile(path: string, maxBytes: number) {
        reads++;
        const text = texts.get(path);
        if (text === undefined) return { status: 'unreadable', scannedBytes: 0 };
        const bytes = Buffer.from(text);
        return bytes.length > maxBytes ? { status: 'oversized', scannedBytes: maxBytes + 1 } : { status: 'ok', bytes, scannedBytes: bytes.length };
      },
      async close() {
        closes++;
        if (rejectClose) throw new Error('cleanup failed');
      },
    };
  };
  const snapshotPort: TrustedQuestionRepositorySnapshotPort = { acquireSnapshot: acquire, acquireSnapshotBounded: acquire };
  const filesystem: TrustedFilesystemPort = {
    provenance: 'mock',
    async stat(path) {
      return { isFile: texts.has(path), isDirectory: !texts.has(path), isSymbolicLink: false, size: Buffer.byteLength(texts.get(path) ?? '') };
    },
    async lstat(path) {
      return this.stat(path);
    },
    async realpath(path) {
      return path;
    },
    async readDir() {
      liveReads++;
      throw new Error('mutable directory forbidden');
    },
    async readTextFile() {
      liveReads++;
      throw new Error('mutable bytes forbidden');
    },
    async getCurrentRevisionDigest() {
      liveReads++;
      throw new Error('mutable revision forbidden');
    },
  };
  const registration = {
    repositoryId: binding.repositoryId,
    binding,
    filesystem,
    bindingPort,
    snapshotPort,
    guardFor(id: QuestionIdentityV1) {
      return createGuardedReadCapability({
        capabilityId: 'source-read',
        taskId: id.taskId,
        workspaceId: binding.workspaceId,
        repositoryId: binding.repositoryId,
        expectedRevisionDigest: binding.revisionDigest,
        policyDigest: binding.policyDigest,
        provenance: 'mock',
        bounds: { maxPathLength: 1024, maxQueryLength: 256 },
        owner: {
          observeReadControl() {
            return { ...binding, taskId: id.taskId, controlVersion: 1, mode: 'runnable' as const, holdRef: null, fencingGeneration: 1, readAllowed: !revoked };
          },
          fenceReadControl(observation) {
            return { ...observation, receiptId: 'fence' };
          },
        },
      });
    },
  };
  const budget = createQuestionBudgetLedger(profile, { pricing: { inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 } });
  assert.ok(budget.ok);
  return {
    registration,
    identity,
    snapshot,
    texts,
    budget: budget.value,
    revoke() {
      revoked = true;
    },
    counts: () => ({ reads, acquisitions, closes, liveReads }),
  };
}

test('registered dirty and untracked immutable source composes guarded current-run reads and chunk sources', async () => {
  const f = fixture();
  const registry = createQuestionSourceRegistry({ repositories: [f.registration] });
  assert.deepEqual(registry.binding('python'), f.identity.binding);
  const admitted = await registry.admit({ repositoryId: 'python', identity: f.identity, profile, budget: f.budget }, control());
  assert.equal(admitted.status, 'ok');
  if (admitted.status !== 'ok') return;
  try {
    assert.deepEqual(
      admitted.source.sources.map(source => [source.file.path, source.file.lineCount]),
      [
        ['dirty.py', 2],
        ['untracked.py', 1],
      ],
    );
    const result = await admitted.source.repository.readSpan({ path: 'dirty.py', startLine: 1, endLine: 2 }, control());
    assert.equal(result.status, 'ok');
    if (result.status === 'ok') {
      assert.equal(result.span.excerpt, 'def dirty():\n    return 7');
      assert.deepEqual(result.span.identity, f.identity);
      assert.equal(result.span.originalByteDigest, digest('def dirty():\r\n    return 7\r\n'));
    }
    assert.equal(await admitted.source.authorize(f.snapshot, control()), true);
    assert.equal(f.counts().acquisitions, 1);
    assert.equal(f.counts().liveReads, 0);
    assert.ok(f.budget.snapshot().consumed.scannedBytes > 0);
  } finally {
    await admitted.source.close();
  }
  await admitted.source.close();
  assert.equal(f.counts().closes, 1);
  assert.equal(await admitted.source.authorize(f.snapshot, control()), false);
});

test('index chunk reads have a separate bounded output allowance from question evidence reads', async () => {
  const f = fixture(new Map([['large.py', 'value = 42\n'.repeat(60)]]));
  const taskProfile = { ...profile, runtime: { ...profile.runtime, maxReturnedBytes: 2000 } };
  const registry = createQuestionSourceRegistry({ repositories: [f.registration] });
  const admitted = await registry.admit({ repositoryId: 'python', identity: f.identity, profile: taskProfile, budget: f.budget }, control());
  assert.equal(admitted.status, 'ok');
  if (admitted.status !== 'ok') return;
  try {
    const chunks = admitted.source.sources[0];
    assert.ok(chunks);
    for (let i = 0; i < 4; i++) assert.equal((await chunks.repository.readSpan({ path: 'large.py', startLine: 1, endLine: 60 }, control())).status, 'ok');
    assert.equal((await admitted.source.repository.readSpan({ path: 'large.py', startLine: 1, endLine: 60 }, control())).status, 'ok');
    assert.equal((await admitted.source.repository.readSpan({ path: 'large.py', startLine: 1, endLine: 60 }, control())).status, 'ok');
    assert.equal((await admitted.source.repository.readSpan({ path: 'large.py', startLine: 1, endLine: 60 }, control())).status, 'exhausted');
    f.revoke();
    const before = f.counts().reads;
    assert.notEqual((await chunks.repository.readSpan({ path: 'large.py', startLine: 1, endLine: 60 }, control())).status, 'ok');
    assert.equal(f.counts().reads, before);
  } finally {
    await admitted.source.close();
  }
});

test('unregistered identity, unstable source and cancelled admission have no source effects', async () => {
  const f = fixture();
  const registry = createQuestionSourceRegistry({ repositories: [f.registration] });
  assert.equal((await registry.admit({ repositoryId: '../../other', identity: f.identity, profile, budget: f.budget }, control())).status, 'denied');
  assert.equal(
    (await registry.admit({ repositoryId: 'python', identity: { ...f.identity, binding: { ...f.identity.binding, workspaceId: 'other' } }, profile, budget: f.budget }, control())).status,
    'invalid',
  );
  const controller = new AbortController();
  controller.abort();
  assert.equal((await registry.admit({ repositoryId: 'python', identity: f.identity, profile, budget: f.budget }, { ...control(), signal: controller.signal })).status, 'cancelled');
  const { snapshotPort: _owner, ...unstable } = f.registration;
  assert.ok(_owner);
  registry.replace(unstable);
  assert.deepEqual(await registry.admit({ repositoryId: 'python', identity: f.identity, profile, budget: f.budget }, control()), { status: 'unavailable', reasonCode: 'snapshot-unavailable' });
  assert.deepEqual(f.counts(), { reads: 0, acquisitions: 0, closes: 0, liveReads: 0 });
  assert.equal(f.budget.snapshot().consumed.snapshotAdmissions, 0);
});

test('manifest tampering, mismatched bytes, protected content and binary source fail before issuing evidence', async t => {
  for (const kind of ['manifest', 'bytes', 'protected', 'binary'] as const)
    await t.test(kind, async () => {
      const f =
        kind === 'protected' ? fixture(new Map([['source.py', 'password = "my-production-secret"\n']])) : kind === 'binary' ? fixture(new Map([['source.py', 'source\u0000binary']]), true) : fixture();
      if (kind === 'manifest') Object.assign(f.snapshot, { manifestDigest: digest('wrong-manifest') });
      if (kind === 'bytes') f.texts.set('dirty.py', 'def dirty():\n    return 999\n');
      const registry = createQuestionSourceRegistry({ repositories: [f.registration] });
      const result = await registry.admit({ repositoryId: 'python', identity: f.identity, profile, budget: f.budget }, control());
      assert.notEqual(result.status, 'ok');
      if (kind === 'binary') {
        assert.ok(result.status === 'unavailable');
        assert.equal(result.reasonCode, 'binary');
        assert.equal(result.cleanupFailure?.reasonCode, 'cleanup-unconfirmed');
      }
      assert.equal(f.counts().closes, 1);
      assert.equal(f.counts().liveReads, 0);
      assert.ok(f.budget.snapshot().consumed.scannedBytes > 0);
    });
});

test('owner revocation and registry replacement invalidate existing reads and index authorization', async () => {
  const f = fixture();
  const registry = createQuestionSourceRegistry({ repositories: [f.registration] });
  const admitted = await registry.admit({ repositoryId: 'python', identity: f.identity, profile, budget: f.budget }, control());
  assert.equal(admitted.status, 'ok');
  if (admitted.status !== 'ok') return;
  const second = fixture();
  const replacementRegistry = createQuestionSourceRegistry({ repositories: [second.registration] });
  const replacementAdmitted = await replacementRegistry.admit({ repositoryId: 'python', identity: second.identity, profile, budget: second.budget }, control());
  assert.equal(replacementAdmitted.status, 'ok');
  if (replacementAdmitted.status !== 'ok') return;
  try {
    const reads = f.counts().reads;
    const escaped = await admitted.source.repository.readSpan({ path: '../secret.py', startLine: 1, endLine: 1 }, control());
    assert.equal(escaped.status, 'invalid');
    assert.equal(f.counts().reads, reads);
    f.revoke();
    assert.equal(await admitted.source.authorize(f.snapshot, control()), false);
    assert.notEqual((await admitted.source.repository.readSpan({ path: 'dirty.py', startLine: 1, endLine: 1 }, control())).status, 'ok');
    assert.equal(f.counts().reads, reads);
    assert.equal(await replacementAdmitted.source.authorize(second.snapshot, control()), true);
    const secondReads = second.counts().reads;
    replacementRegistry.replace(second.registration);
    assert.equal(await replacementAdmitted.source.authorize(second.snapshot, control()), false);
    assert.notEqual((await replacementAdmitted.source.repository.readSpan({ path: 'dirty.py', startLine: 1, endLine: 1 }, control())).status, 'ok');
    assert.equal(second.counts().reads, secondReads);
    registry.revoke('python');
    assert.equal(registry.binding('python'), undefined);
  } finally {
    await admitted.source.close();
    await replacementAdmitted.source.close();
  }
});

test('permission-only guard pause denies index authorization without binding drift', async () => {
  const f = fixture();
  let readAllowed = true;
  const registry = createQuestionSourceRegistry({
    repositories: [
      {
        ...f.registration,
        guardFor(id) {
          return createGuardedReadCapability({
            capabilityId: 'cap-perm',
            taskId: id.taskId,
            repositoryId: f.identity.binding.repositoryId,
            workspaceId: f.identity.binding.workspaceId,
            expectedRevisionDigest: f.identity.binding.revisionDigest,
            policyDigest: f.identity.binding.policyDigest,
            provenance: 'mock',
            bounds: { maxPathLength: 1024, maxQueryLength: 256 },
            owner: {
              observeReadControl() {
                return {
                  ...f.identity.binding,
                  taskId: id.taskId,
                  controlVersion: 1,
                  mode: readAllowed ? ('runnable' as const) : ('paused' as const),
                  holdRef: null,
                  fencingGeneration: 1,
                  readAllowed,
                };
              },
              fenceReadControl(observation) {
                return { ...observation, receiptId: 'fence-perm' };
              },
            },
          });
        },
      },
    ],
  });
  const admitted = await registry.admit({ repositoryId: 'python', identity: f.identity, profile, budget: f.budget }, control());
  assert.equal(admitted.status, 'ok');
  if (admitted.status !== 'ok') return;
  try {
    assert.equal(await admitted.source.authorize(f.snapshot, control()), true);
    readAllowed = false;
    assert.equal(await admitted.source.authorize(f.snapshot, control()), false);
  } finally {
    await admitted.source.close();
  }
});

test('current binding drift and manifest path escapes fail closed without reading source bytes', async t => {
  await t.test('owner current revision differs', async () => {
    const f = fixture();
    const drift = {
      ...f.registration,
      bindingPort: {
        async checkBinding() {
          return { status: 'stale' };
        },
        async checkBindingBounded() {
          return { status: 'stale' };
        },
      },
    };
    const registry = createQuestionSourceRegistry({ repositories: [drift] });
    assert.equal((await registry.admit({ repositoryId: 'python', identity: f.identity, profile, budget: f.budget }, control())).status, 'stale');
    assert.equal(f.counts().reads, 0);
    assert.equal(f.counts().acquisitions, 0);
  });
  await t.test('manifest escape', async () => {
    const f = fixture(new Map([['../secret.py', 'secret = 1']]));
    const registry = createQuestionSourceRegistry({ repositories: [f.registration] });
    assert.notEqual((await registry.admit({ repositoryId: 'python', identity: f.identity, profile, budget: f.budget }, control())).status, 'ok');
    assert.equal(f.counts().reads, 0);
    assert.equal(f.counts().closes, 1);
  });
});

test('an uncooperative source owner cannot keep admission open beyond its deadline or retain a late lease', async t => {
  const f = fixture();
  const pending = Promise.withResolvers<unknown>();
  const entered = Promise.withResolvers<undefined>();
  const registry = createQuestionSourceRegistry({
    repositories: [
      {
        ...f.registration,
        snapshotPort: {
          async acquireSnapshot() {
            entered.resolve(undefined);
            return pending.promise;
          },
          async acquireSnapshotBounded() {
            entered.resolve(undefined);
            return pending.promise;
          },
        },
      },
    ],
  });
  let closes = 0;
  const failures: string[] = [];
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const admission = registry.admit({ repositoryId: 'python', identity: f.identity, profile, budget: f.budget }, { ...control(), deadlineEpochMs: Date.now() + 20 }, outcome =>
    failures.push(outcome.reasonCode),
  );
  try {
    await entered.promise;
    t.mock.timers.tick(25);
    const result = await admission;
    assert.equal(result.status, 'exhausted');
  } finally {
    t.mock.timers.reset();
    pending.resolve({
      snapshot: f.snapshot,
      async readFile() {
        throw new Error('late source read forbidden');
      },
      async close() {
        closes++;
        throw new Error('late cleanup failed');
      },
    });
    await admission;
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  assert.equal(closes, 1);
  assert.deepEqual(failures, ['cleanup-unconfirmed']);
  assert.equal(f.counts().reads, 0);
});

test('unconfirmed owner cleanup is bounded and immediately revokes the admitted source', async () => {
  const f = fixture();
  const cleanup = Promise.withResolvers<undefined>();
  let closeCalls = 0;
  const acquire = async () => {
    const lease = await f.registration.snapshotPort.acquireSnapshot({ binding: f.identity.binding, admissionLimits: f.snapshot.admissionLimits, control: control() });
    assert.ok(typeof lease === 'object' && lease !== null);
    return {
      ...lease,
      close: () => {
        closeCalls++;
        return cleanup.promise;
      },
    };
  };
  const registry = createQuestionSourceRegistry({ repositories: [{ ...f.registration, snapshotPort: { acquireSnapshot: acquire, acquireSnapshotBounded: acquire } }] });
  const result = await registry.admit({ repositoryId: 'python', identity: f.identity, profile, budget: f.budget }, control());
  assert.equal(result.status, 'ok');
  if (result.status !== 'ok') return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const closing = result.source.close();
    const secondClosing = result.source.close();
    assert.equal(await result.source.authorize(f.snapshot, control()), false);
    const race = (p: Promise<void>) =>
      Promise.race([
        p,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('unbounded source cleanup')), 2000);
        }),
      ]);
    await assert.rejects(race(closing), /QUESTION_SOURCE_CLEANUP_UNCONFIRMED/u);
    await assert.rejects(secondClosing, /QUESTION_SOURCE_CLEANUP_UNCONFIRMED/u);
    assert.equal(closeCalls, 1);
    const reads = f.counts().reads;
    assert.notEqual((await result.source.repository.readSpan({ path: 'dirty.py', startLine: 1, endLine: 1 }, control())).status, 'ok');
    assert.equal(f.counts().reads, reads);
  } finally {
    clearTimeout(timer);
    cleanup.resolve(undefined);
    await assert.rejects(result.source.close(), /QUESTION_SOURCE_CLEANUP_UNCONFIRMED/u);
  }
});

test('in-flight revocation during snapshot acquisition retains frozen cleanupFailure and ignores rejecting async observers', async () => {
  const f = fixture();
  const rejection = Promise.withResolvers<undefined>();
  let unhandled = 0;
  const onUnhandled = () => {
    unhandled++;
  };
  process.on('unhandledRejection', onUnhandled);
  const registry = createQuestionSourceRegistry({
    repositories: [
      {
        ...f.registration,
        snapshotPort: {
          async acquireSnapshot(request) {
            const lease = await f.registration.snapshotPort.acquireSnapshot(request);
            assert.ok(typeof lease === 'object' && lease !== null);
            registry.revoke('python');
            return {
              ...lease,
              async close() {
                throw new Error('acquire cleanup failed');
              },
            };
          },
          async acquireSnapshotBounded(request) {
            return this.acquireSnapshot(request);
          },
        },
      },
    ],
  });
  try {
    const refused = await registry.admit({ repositoryId: 'python', identity: f.identity, profile, budget: f.budget }, control(), async () => {
      await rejection.promise;
      throw new Error('async observer failure');
    });
    assert.notEqual(refused.status, 'ok');
    if (refused.status === 'ok') return;
    assert.equal(refused.cleanupFailure?.reasonCode, 'cleanup-unconfirmed');
    assert.equal(Object.isFrozen(refused.cleanupFailure), true);
    assert.equal(Object.isFrozen(refused.cleanupFailure?.errors), true);
    rejection.resolve(undefined);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(unhandled, 0);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});
