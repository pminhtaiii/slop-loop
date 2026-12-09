import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createGuardedReadCapability } from '../../../src/foundation/guarded-read-capability.ts';
import { WorkspaceFilesystemPort } from '../../../src/foundation/host-filesystem-port.ts';
import { createQuestionBudgetLedger } from '../../../src/questions/budget.ts';
import { QUESTION_DEFAULT_PROFILE_ID, selectQuestionProductProfile } from '../../../src/questions/config.ts';
import { createControlledQuestionEmbedding } from '../../../src/questions/embedding.ts';
import { createQuestionIndex } from '../../../src/questions/index.ts';
import type { QuestionIdentityV1 } from '../../../src/contracts/questions/contracts.ts';
import { createQuestionSourceRegistry } from '../../../src/runtime/question-source.ts';
import { createQuestionWorkspaceSnapshotOwner } from '../../../src/runtime/question-workspace-snapshot.ts';

const POLICY_DIGEST = 'sha256:' + createHash('sha256').update('read-only-workspace-policy/1').digest('hex');
const CONFIG_DIGEST = 'sha256:' + createHash('sha256').update('config/1').digest('hex');
const PRICING = Object.freeze({ inputMicrosPerMillionTokens: 0, outputMicrosPerMillionTokens: 0 });
const control = (ms = 20_000) => ({ signal: new AbortController().signal, deadlineEpochMs: Date.now() + ms });

const selectedProfile = selectQuestionProductProfile(QUESTION_DEFAULT_PROFILE_ID);
assert.ok(selectedProfile.ok);
const LARGE_PROFILE = selectedProfile.value.profile;

function makeGuard(identity: QuestionIdentityV1) {
  return createGuardedReadCapability({
    capabilityId: 'workspace-snapshot-guard',
    taskId: identity.taskId,
    workspaceId: identity.binding.workspaceId,
    repositoryId: identity.binding.repositoryId,
    expectedRevisionDigest: identity.binding.revisionDigest,
    policyDigest: identity.binding.policyDigest,
    provenance: 'real',
    bounds: { maxPathLength: 1024, maxQueryLength: 256 },
    owner: {
      observeReadControl() {
        return { ...identity.binding, taskId: identity.taskId, controlVersion: 1, mode: 'runnable' as const, holdRef: null, fencingGeneration: 1, readAllowed: true };
      },
      fenceReadControl(observation) {
        return { ...observation, receiptId: `fence-${identity.runId}` };
      },
    },
  });
}

function deterministicEmbedding(): { readonly port: ReturnType<typeof createControlledQuestionEmbedding>; readonly calls: string[] } {
  const calls: string[] = [];
  const base = createControlledQuestionEmbedding(
    { id: 'test-embed/1', dimension: 4, maxTokens: 512 },
    text => {
      const bytes = Array.from(Buffer.from(text, 'utf8').subarray(0, 512));
      return bytes.length > 0 ? bytes : [0];
    },
    tokens => {
      const label = Buffer.from(tokens).toString('utf8');
      calls.push(label);
      const hash = createHash('sha256').update(label).digest();
      const raw = [hash[0] ?? 1, hash[1] ?? 1, hash[2] ?? 1, hash[3] ?? 1].map(v => v + 1);
      const norm = Math.hypot(...raw);
      return raw.map(v => v / norm);
    },
  );
  return { port: base, calls };
}

test('question-workspace-snapshot admits uncommitted add/edit/delete without git commit and stays read-only', async () => {
  const root = await mkdtemp(join(tmpdir(), 'slop-ws-snap-'));
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    await writeFile(join(root, 'src', 'a.py'), 'def alpha():\n    return 1\n', 'utf8');
    await writeFile(join(root, 'src', 'b.py'), 'def beta():\n    return 2\n', 'utf8');
    const fsPort = new WorkspaceFilesystemPort({ root, provenance: 'real' });
    const owner = createQuestionWorkspaceSnapshotOwner({
      repositoryId: 'repo-local',
      workspaceId: 'ws-1',
      policyDigest: POLICY_DIGEST,
      filesystem: fsPort,
    });
    const b1 = await owner.inspectBinding();
    const beforeDir = await stat(root);

    // Uncommitted add + edit + delete (no .git exists at all)
    await writeFile(join(root, 'src', 'a.py'), 'def alpha():\n    return 10\n', 'utf8');
    await writeFile(join(root, 'src', 'c.py'), 'def gamma():\n    return 3\n', 'utf8');
    await rm(join(root, 'src', 'b.py'));

    const b2 = await owner.inspectBinding();
    assert.notEqual(b2.revisionDigest, b1.revisionDigest);

    const registry = createQuestionSourceRegistry({
      repositories: [
        {
          repositoryId: 'repo-local',
          binding: b2,
          workspaceRoot: root,
          filesystem: fsPort,
          bindingPort: owner.bindingPort,
          snapshotPort: owner.snapshotPort,
          guardFor: makeGuard,
        },
      ],
    });
    const budget = createQuestionBudgetLedger(LARGE_PROFILE, { pricing: PRICING });
    assert.ok(budget.ok);
    const identity: QuestionIdentityV1 = { sessionId: 's1', taskId: 't1', runId: 'r1', questionId: 'q1', binding: b2, configDigest: CONFIG_DIGEST };
    const admitted = await registry.admit({ repositoryId: 'repo-local', identity, profile: LARGE_PROFILE, budget: budget.value }, control());
    assert.equal(admitted.status, 'ok');
    assert.deepEqual(
      admitted.source.snapshot.manifest.map(m => m.path),
      ['src/a.py', 'src/c.py'],
    );
    const span = await admitted.source.repository.readSpan({ path: 'src/a.py', startLine: 1, endLine: 2 }, control());
    assert.equal(span.status, 'ok');
    assert.match(span.span.excerpt, /return 10/);
    await admitted.source.close();
    const afterDir = await stat(root);
    assert.equal(afterDir.mtimeMs, beforeDir.mtimeMs);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('question-workspace-snapshot excludes protected, binary, oversized, excluded dirs and symlinks cleanly', async () => {
  const root = await mkdtemp(join(tmpdir(), 'slop-ws-excl-'));
  try {
    for (const dir of ['.git', '__pycache__', '.venv', 'node_modules', 'src']) {
      await mkdir(join(root, dir), { recursive: true });
    }
    await writeFile(join(root, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8');
    await writeFile(join(root, '__pycache__', 'mod.pyc'), Buffer.from([0, 1, 2, 3]));
    await writeFile(join(root, '.venv', 'pyvenv.cfg'), 'home = /usr/bin\n', 'utf8');
    await writeFile(join(root, 'node_modules', 'pkg.js'), 'export const x = 1;\n', 'utf8');
    await writeFile(join(root, '.env'), 'SECRET=123\n', 'utf8');
    await writeFile(join(root, 'src', 'secret_leak.py'), 'TOKEN = "MARKER_SECRET_VALUE_999"\n', 'utf8');
    await writeFile(join(root, 'src', 'binary.dat'), Buffer.from([0x41, 0x00, 0x42]));
    await writeFile(join(root, 'src', 'huge.py'), 'x = 1\n'.repeat(200), 'utf8');
    await writeFile(join(root, 'src', 'clean.py'), 'def ok():\n    return 42\n', 'utf8');
    try {
      await symlink(join(root, 'src', 'clean.py'), join(root, 'src', 'link.py'));
    } catch {
      // Symlink privilege may be disabled on some Windows hosts; remaining exclusions still run.
    }

    const fsPort = new WorkspaceFilesystemPort({ root, provenance: 'real' });
    const owner = createQuestionWorkspaceSnapshotOwner({
      repositoryId: 'repo-excl',
      workspaceId: 'ws-excl',
      policyDigest: POLICY_DIGEST,
      filesystem: fsPort,
      maxFileBytes: 256,
    });
    const binding = await owner.inspectBinding();
    const registry = createQuestionSourceRegistry({
      repositories: [
        {
          repositoryId: 'repo-excl',
          binding,
          workspaceRoot: root,
          filesystem: fsPort,
          bindingPort: owner.bindingPort,
          snapshotPort: owner.snapshotPort,
          guardFor: makeGuard,
        },
      ],
    });
    const budget = createQuestionBudgetLedger(LARGE_PROFILE, { pricing: PRICING });
    assert.ok(budget.ok);
    const identity: QuestionIdentityV1 = { sessionId: 's1', taskId: 't1', runId: 'r1', questionId: 'q1', binding, configDigest: CONFIG_DIGEST };
    const admitted = await registry.admit({ repositoryId: 'repo-excl', identity, profile: LARGE_PROFILE, budget: budget.value }, control());
    assert.equal(admitted.status, 'ok');
    assert.deepEqual(
      admitted.source.snapshot.manifest.map(m => m.path),
      ['src/clean.py'],
    );
    await admitted.source.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('question-workspace-snapshot handles empty or all-excluded protected workspaces without failure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'slop-ws-empty-'));
  try {
    await writeFile(join(root, 'only_secret.py'), 'API = "sk-abcdefghijklmnop123456"\n', 'utf8');
    const fsPort = new WorkspaceFilesystemPort({ root, provenance: 'real' });
    const owner = createQuestionWorkspaceSnapshotOwner({
      repositoryId: 'repo-empty',
      workspaceId: 'ws-empty',
      policyDigest: POLICY_DIGEST,
      filesystem: fsPort,
    });
    const binding = await owner.inspectBinding();
    const registry = createQuestionSourceRegistry({
      repositories: [
        {
          repositoryId: 'repo-empty',
          binding,
          workspaceRoot: root,
          filesystem: fsPort,
          bindingPort: owner.bindingPort,
          snapshotPort: owner.snapshotPort,
          guardFor: makeGuard,
        },
      ],
    });
    const budget = createQuestionBudgetLedger(LARGE_PROFILE, { pricing: PRICING });
    assert.ok(budget.ok);
    const identity: QuestionIdentityV1 = { sessionId: 's1', taskId: 't1', runId: 'r1', questionId: 'q1', binding, configDigest: CONFIG_DIGEST };
    const admitted = await registry.admit({ repositoryId: 'repo-empty', identity, profile: LARGE_PROFILE, budget: budget.value }, control());
    assert.equal(admitted.status, 'ok');
    assert.equal(admitted.source.snapshot.manifest.length, 0);
    await admitted.source.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('question-workspace-snapshot fails closed on concurrent external mutation between pass 1 and pass 2', async () => {
  const root = await mkdtemp(join(tmpdir(), 'slop-ws-race-'));
  try {
    await writeFile(join(root, 'app.py'), 'def run():\n    return 1\n', 'utf8');
    const fsPort = new WorkspaceFilesystemPort({ root, provenance: 'real' });
    let mutated = false;
    const owner = createQuestionWorkspaceSnapshotOwner({
      repositoryId: 'repo-race',
      workspaceId: 'ws-race',
      policyDigest: POLICY_DIGEST,
      filesystem: fsPort,
      async beforePass2() {
        if (!mutated) {
          mutated = true;
          await writeFile(join(root, 'app.py'), 'def run():\n    return 999\n', 'utf8');
        }
      },
    });
    const binding = await owner.inspectBinding();
    const direct = await owner.snapshotPort.acquireSnapshotBounded?.({
      binding,
      admissionLimits: { maxFiles: 100, maxBytes: 1_000_000, maxElapsedMs: 10_000 },
      control: { ...control(), work: { charge: () => true, remaining: () => 10_000 } },
    });
    assert.deepEqual(direct, { status: 'unavailable', reasonCode: 'snapshot-unavailable' });

    mutated = false;
    const registry = createQuestionSourceRegistry({
      repositories: [
        {
          repositoryId: 'repo-race',
          binding,
          workspaceRoot: root,
          filesystem: fsPort,
          bindingPort: owner.bindingPort,
          snapshotPort: owner.snapshotPort,
          guardFor: makeGuard,
        },
      ],
    });
    const budget = createQuestionBudgetLedger(LARGE_PROFILE, { pricing: PRICING });
    assert.ok(budget.ok);
    const identity: QuestionIdentityV1 = { sessionId: 's1', taskId: 't1', runId: 'r1', questionId: 'q1', binding, configDigest: CONFIG_DIGEST };
    const admitted = await registry.admit({ repositoryId: 'repo-race', identity, profile: LARGE_PROFILE, budget: budget.value }, control());
    assert.equal(admitted.status, 'unavailable');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('question-workspace-snapshot O(1) checkBindingBounded avoids scan-limit and preserves Muc 5 incremental vector reuse', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'slop-ws-inc-')));
  const dbDir = await realpath(await mkdtemp(join(tmpdir(), 'slop-ws-db-')));
  let idx1: ReturnType<typeof createQuestionIndex> | undefined;
  let idx2: ReturnType<typeof createQuestionIndex> | undefined;
  try {
    await mkdir(join(root, 'pkg'), { recursive: true });
    for (let i = 0; i < 75; i += 1) {
      await writeFile(join(root, 'pkg', `m_${String(i).padStart(2, '0')}.py`), `def fn_${i}():\n    return ${i}\n`, 'utf8');
    }
    const fsPort = new WorkspaceFilesystemPort({ root, provenance: 'real' });
    const owner = createQuestionWorkspaceSnapshotOwner({
      repositoryId: 'repo-inc',
      workspaceId: 'ws-inc',
      policyDigest: POLICY_DIGEST,
      filesystem: fsPort,
    });
    const b1 = await owner.inspectBinding();
    const registry = createQuestionSourceRegistry({
      repositories: [
        {
          repositoryId: 'repo-inc',
          binding: b1,
          workspaceRoot: root,
          filesystem: fsPort,
          bindingPort: owner.bindingPort,
          snapshotPort: owner.snapshotPort,
          guardFor: makeGuard,
        },
      ],
    });

    const budget1 = createQuestionBudgetLedger(LARGE_PROFILE, { pricing: PRICING });
    assert.ok(budget1.ok);
    const id1: QuestionIdentityV1 = { sessionId: 's1', taskId: 't1', runId: 'r1', questionId: 'q1', binding: b1, configDigest: CONFIG_DIGEST };
    const s1 = await registry.admit({ repositoryId: 'repo-inc', identity: id1, profile: LARGE_PROFILE, budget: budget1.value }, control());
    assert.equal(s1.status, 'ok');
    assert.equal(s1.source.snapshot.manifest.length, 75);

    const embedder = deterministicEmbedding();
    const dbPath = join(dbDir, 'index.sqlite');
    idx1 = createQuestionIndex({
      databasePath: dbPath,
      targetRoots: [root],
      limits: LARGE_PROFILE.retrieval,
      configDigest: CONFIG_DIGEST,
      embeddingDigest: 'sha256:' + createHash('sha256').update(JSON.stringify(embedder.port.profile)).digest('hex'),
      embedding: embedder.port,
      budget: budget1.value,
      authorize: (snap, c) => s1.source.authorize(snap, c),
    });
    const sync1 = await idx1.synchronize({ snapshot: s1.source.snapshot, sources: s1.source.sources, readmitCurrent: true, expectedGenerationId: null }, control());
    assert.equal(sync1.status, 'ok', JSON.stringify(sync1));
    const firstEmbedCalls = embedder.calls.length;
    assert.equal(firstEmbedCalls, 75);
    await idx1.close();
    idx1 = undefined;
    await s1.source.close();

    // Uncommitted edit of 1 file + delete of 1 file + add of 1 file, then rebind via sourceRegistry.replace
    await writeFile(join(root, 'pkg', 'm_00.py'), 'def fn_0():\n    return 9999\n', 'utf8');
    await rm(join(root, 'pkg', 'm_01.py'));
    await writeFile(join(root, 'pkg', 'm_75.py'), 'def fn_75():\n    return 75\n', 'utf8');

    const b2 = await owner.inspectBinding();
    assert.notEqual(b2.revisionDigest, b1.revisionDigest);
    registry.replace({
      repositoryId: 'repo-inc',
      binding: b2,
      workspaceRoot: root,
      filesystem: fsPort,
      bindingPort: owner.bindingPort,
      snapshotPort: owner.snapshotPort,
      guardFor: makeGuard,
    });
    // Old binding fails stale check after replace/inspectBinding
    const checkStale = (await owner.bindingPort.checkBinding(b1, control())) as { readonly status: string };
    assert.equal(checkStale.status, 'stale');

    const budget2 = createQuestionBudgetLedger(LARGE_PROFILE, { pricing: PRICING });
    assert.ok(budget2.ok);
    const id2: QuestionIdentityV1 = { sessionId: 's1', taskId: 't1', runId: 'r2', questionId: 'q2', binding: b2, configDigest: CONFIG_DIGEST };
    const s2 = await registry.admit({ repositoryId: 'repo-inc', identity: id2, profile: LARGE_PROFILE, budget: budget2.value }, control());
    assert.equal(s2.status, 'ok');

    embedder.calls.length = 0;
    idx2 = createQuestionIndex({
      databasePath: dbPath,
      targetRoots: [root],
      limits: LARGE_PROFILE.retrieval,
      configDigest: CONFIG_DIGEST,
      embeddingDigest: 'sha256:' + createHash('sha256').update(JSON.stringify(embedder.port.profile)).digest('hex'),
      embedding: embedder.port,
      budget: budget2.value,
      authorize: (snap, c) => s2.source.authorize(snap, c),
    });
    const sync2 = await idx2.synchronize({ snapshot: s2.source.snapshot, sources: s2.source.sources, readmitCurrent: true, expectedGenerationId: sync1.generation.generationId }, control());
    assert.equal(sync2.status, 'ok', JSON.stringify(sync2));
    assert.equal(embedder.calls.length, 2);
    await idx2.close();
    idx2 = undefined;
    await s2.source.close();
  } finally {
    await idx1?.close();
    await idx2?.close();
    await rm(root, { recursive: true, force: true });
    await rm(dbDir, { recursive: true, force: true });
  }
});
