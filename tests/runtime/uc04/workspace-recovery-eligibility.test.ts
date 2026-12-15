/** Public selected owner, real state/approval store and fixed A supplement. No Docker/provider effects. */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { computeCanonicalSha256, computeCheckSetDigest, validateAdmissionV02, validateTaskState } from '../../../src/contracts/foundation/uc03.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { DurableStatePortV02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import { DurableApprovalStore } from '../../../src/persistence/adapters/approval-store-adapter.ts';
import { DEFAULT_POLICY_PROFILE } from '../../../src/persistence/adapters/approval-types.ts';
import { StatePortStore } from '../../../src/persistence/adapters/state-port-test-support.ts';
import { initialOwner, successor, type WorkspaceOwner } from '../../../src/persistence/adapters/workspace-authority-records.ts';
import {
  createWorkspaceRecoveryReader,
  readWorkspaceRecoveryEligibility,
  issueEligibleWorkspaceSuccessor,
  activateEligibleWorkspaceRecipient,
  initializeWorkspaceAuthority,
  freezeWorkspaceAuthority,
  readWorkspaceAuthority,
  beginWorkspaceOperation,
  beginWorkspaceRecoveryObservation,
  endWorkspaceRecoveryObservation,
  readWorkspaceRecoveryObservation,
  activateWorkspaceRecipient,
  inspectWorkspaceEffectRecipient,
  endWorkspaceOperation,
  type WorkspaceAuthorityBinding,
  type WorkspaceOperationHandle,
} from '../../../src/persistence/adapters/workspace-operation-authority.ts';
import { planDigest } from '../../../src/persistence/adapters/state-port-test-support.ts';
import { approvalContextOf, bindIssuedDecision, bindingIdentityDigest } from '../../../src/persistence/adapters/state-port-test-support.ts';
import { withWorkingCopyRecord, workingCopyRoot, type WorkingCopyRecord } from '../../../src/runtime/real-tier-working-copy.ts';
import { computeWorkspaceVolumeIds } from '../../../src/foundation/docker-workspace-policy.ts';
import { seedTaskState } from '../../../src/runtime/real-tier-task-seed.ts';
import {
  createTestBugTask,
  createTestDiagnosticPatchAdmissionContextV02,
  createTestRepositoryAdmissionContextV02,
  createTestRepositoryAdmissionTrustedContextV02,
  createTestRepositoryOutcomeReceiptV02,
  createTestExecutorIdentityV02,
} from '../support/uc03/state-fixtures.ts';
import { durableHashes, FIXTURE_IMAGE } from '../support/uc03/workspace-operation-authority-child.ts';
import { readStatePortSeedV02, seedStatePortV02 } from '../fixtures/state-port-v02-seed.ts';
import type { StoredAttemptV02 } from '../../../src/persistence/adapters/state-port-test-support.ts';

const hash = computeCanonicalSha256;
const operator = { actorId: 'operator', channelRef: 'channel', provenance: 'real' as const };
const authority = { ...DEFAULT_POLICY_PROFILE.policyIdentity, issuerKeyRef: 'issuer', decisionAuthorityGeneration: 1 };
const terminal = { status: 'succeeded' as const, evidenceDigest: hash('measured original resources') };

async function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'recovery-eligibility-')));
  const store = new DurableStore(join(root, 'store'));
  await store.init();
  const task = createTestBugTask({ configId: authority.configId, configVersion: authority.configVersion });
  const ids = { taskId: task.taskId, runId: 'run-recovery', workspaceId: 'workspace-recovery' };
  for (const name of ['copy-parent/copy', 'retained/repository/' + ids.taskId]) mkdirSync(join(root, name), { recursive: true });
  const profile = { image: FIXTURE_IMAGE };
  const metadata = { profileDigest: hash(profile) };
  const hostRevision = 'a'.repeat(40);
  const mappingBinding = { profile: metadata, revision: hostRevision };
  const mapping: WorkingCopyRecord = {
    schemaVersion: 1,
    bindingDigest: hash(mappingBinding),
    binding: mappingBinding,
    sourceTaskDigest: hash(task),
    sourceRevision: task.initialRevisionDigest,
    task,
    taskDigest: hash(task),
    ids,
    copy: workingCopyRoot(join(root, 'copy-parent/copy')),
    copyParent: workingCopyRoot(join(root, 'copy-parent')),
    baseline: workingCopyRoot(join(root, 'retained/repository', ids.taskId)),
    retainedParent: workingCopyRoot(join(root, 'retained')),
  };
  await withWorkingCopyRecord(store, ids.taskId, async (_, publish) => publish(mapping));
  const port = new DurableStatePortV02({ store, taskId: ids.taskId, initialControl: { controlVersion: 1, epoch: 1, mode: 'runnable' } });
  const state = seedTaskState(task, ids);
  assert.equal((await port.transition(state, 0)).stateVersion, 1, 'valid canonical task setup');
  const publication = await port.publishAuthority({ authorityRef: authority });
  assert.equal(publication.status, 'published', 'real publication is complete before A lock');
  const approvalsDir = join(root, 'approvals');
  const approvals = new DurableApprovalStore({ storageDir: approvalsDir, durableStore: store, profile: DEFAULT_POLICY_PROFILE, provenance: 'real' });
  assert.equal(approvals.loadTaskControl(ids.taskId).safe.outcome, 'ok');
  const executor = { adapter: 'adapter', incarnation: 'incarnation', generation: 1, pid: process.pid };
  const expected: WorkspaceOwner = {
    schemaVersion: 1,
    store: workingCopyRoot(store.baseDir),
    ids,
    repositoryId: task.repositoryId,
    preparation: hash(mapping),
    profile: hash(profile),
    hostRevision,
    image: FIXTURE_IMAGE,
    volumes: computeWorkspaceVolumeIds(ids.taskId, ids.workspaceId),
    executor,
  };
  // The production owner publisher is used in setup only, before any A lock. Its fixed API consumes
  // this controlled owner context; no workspace allocation/composition or Docker path is invoked.
  const { requireRealTierWorkspaceOwner } = await import('../../../src/runtime/real-tier-workspace-owner.ts');
  const ownerContext = {
    owners: { store },
    profile,
    metadata,
    revision: hostRevision,
    executor: { getAdapterIdentity: () => executor.adapter, getProcessIncarnation: () => executor.incarnation, getFencingGeneration: () => executor.generation },
  };
  await requireRealTierWorkspaceOwner(ownerContext as unknown as Parameters<typeof requireRealTierWorkspaceOwner>[0], ids, true);
  const ownerPath = join(store.baseDir, 'workspace-owners', hash(ids.taskId).slice(7) + '.json');
  assert.deepEqual(JSON.parse(readFileSync(ownerPath, 'utf8')).content, expected, 'actual owner publication matches the full independently derived expectation');
  const binding: WorkspaceAuthorityBinding = {
    ...ids,
    repositoryId: task.repositoryId,
    workingRoot: mapping.copy.path,
    w1: hash(mapping),
    profile: hash(profile),
    criteria: hash(task.acceptanceCriteria),
    check: computeCheckSetDigest(task.requiredChecks),
    config: hash({ configId: task.configId, configVersion: task.configVersion }),
    limits: hash({ execution: task.limits, budget: task.budgetLimits }),
    image: hash(FIXTURE_IMAGE),
    platform: FIXTURE_IMAGE.platform,
    daemon: { endpoint: 'controlled', identity: 'controlled-daemon' },
    resources: expected.volumes,
  };
  const reader = createWorkspaceRecoveryReader(store, binding, { owner: expected, approvalStorageDir: approvalsDir, operator, profile: DEFAULT_POLICY_PROFILE });
  const initialized = await initializeWorkspaceAuthority(store, binding);
  assert.equal(initialized.status, 'committed');
  assert.equal((await freezeWorkspaceAuthority(store, binding)).status, 'committed');
  return { root, store, port, state, ids, binding, reader, ownerPath, approvals, approvalsDir, expected };
}

function check(name: string, run: (f: Awaited<ReturnType<typeof fixture>>) => Promise<void>): void {
  test('eligibility public: ' + name, async () => {
    const f = await fixture();
    try {
      await run(f);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });
}
async function eligible(f: Awaited<ReturnType<typeof fixture>>) {
  const result = await readWorkspaceRecoveryEligibility(f.reader);
  assert.equal(result.status, 'observed', JSON.stringify(result));
  if (result.status !== 'observed') throw new Error('valid fixture was not eligible');
  return { expectedGeneration: result.generation, expectedHeadChecksum: result.headChecksum, expectedEligibilityDigest: result.eligibilityDigest, evidenceDigest: terminal.evidenceDigest };
}

check('pre-plan actual owner and full ledgers issue once, remain held through observation, then activate', async f => {
  const owner = readFileSync(f.ownerPath);
  const request = await eligible(f);
  const next = await issueEligibleWorkspaceSuccessor(f.reader, request);
  assert.equal(next.status, 'committed');
  if (next.status !== 'committed') throw new Error('successor refused');
  const attestation = await inspectWorkspaceEffectRecipient(next.handle, f.store, f.binding);
  assert.equal(attestation.status, 'observed');
  if (attestation.status === 'observed') assert.deepEqual(attestation.identity, { image: FIXTURE_IMAGE, profileDigest: f.binding.profile, origin: 'eligible-successor', mode: 'attached-held' });
  const operation = { kind: 'run-command', payloadDigest: hash('command'), resources: Object.values(f.binding.resources) };
  assert.equal((await beginWorkspaceOperation(next.handle, operation)).status, 'refused');
  const measured = await beginWorkspaceRecoveryObservation(next.handle);
  assert.equal(measured.status, 'committed');
  if (measured.status !== 'committed') throw new Error('observation refused');
  assert.equal((await readWorkspaceRecoveryObservation({ ...measured.observation })).status, 'refused');
  assert.equal((await readWorkspaceRecoveryObservation(measured.observation)).status, 'observed');
  assert.equal((await endWorkspaceOperation(measured.observation as unknown as WorkspaceOperationHandle, terminal)).status, 'refused');
  assert.equal((await activateWorkspaceRecipient(next.handle)).status, 'refused');
  assert.equal((await endWorkspaceRecoveryObservation(measured.observation, terminal)).status, 'committed');
  const before = durableHashes(f.root);
  assert.equal((await endWorkspaceRecoveryObservation(measured.observation, terminal)).status, 'replayed');
  assert.deepEqual(durableHashes(f.root), before);
  const replay = await issueEligibleWorkspaceSuccessor(f.reader, request);
  assert.equal(replay.status, 'replayed');
  assert.equal('handle' in replay, false);
  assert.equal((await activateEligibleWorkspaceRecipient(next.handle, request.expectedEligibilityDigest)).status, 'committed');
  assert.deepEqual(readFileSync(f.ownerPath), owner);
  assert.deepEqual((await f.port.loadTask(f.ids.taskId))?.budgetLedgers, f.state.budgetLedgers);
});

check('control writer winning before issuance and after issuance refuses atomically without transition or activation', async f => {
  const request = await eligible(f);
  const storage = new StatePortStore(f.store, f.ids.taskId);
  const original = storage.readControlHead(f.ids.taskId);
  assert.ok(original);
  await storage.locked(f.ids.taskId, async () => storage.writeControl(f.ids.taskId, { ...original, controlVersion: original.controlVersion + 1 }));
  const before = durableHashes(f.root);
  assert.equal((await issueEligibleWorkspaceSuccessor(f.reader, request)).status, 'refused');
  assert.deepEqual(durableHashes(f.root), before);
  const fresh = await eligible(f);
  const next = await issueEligibleWorkspaceSuccessor(f.reader, fresh);
  assert.equal(next.status, 'committed');
  if (next.status !== 'committed') throw new Error('successor refused');
  await storage.locked(f.ids.taskId, async () => storage.writeControl(f.ids.taskId, { ...original, controlVersion: original.controlVersion + 2 }));
  const held = durableHashes(f.root);
  assert.equal((await activateEligibleWorkspaceRecipient(next.handle, fresh.expectedEligibilityDigest)).status, 'refused');
  assert.equal((await activateWorkspaceRecipient(next.handle)).status, 'refused');
  assert.deepEqual(durableHashes(f.root), held);
  const view = await readWorkspaceAuthority(f.store, f.binding);
  assert.equal(view.status === 'observed' && view.view.mode, 'attached-held');
});

check('missing canonical control and torn publication refuse without default creation or repair', async f => {
  const storage = new StatePortStore(f.store, f.ids.taskId);
  const controlPath = storage.statePath(f.ids.taskId, 'control.json');
  const control = readFileSync(controlPath);
  rmSync(controlPath);
  const before = durableHashes(f.root);
  assert.equal((await readWorkspaceRecoveryEligibility(f.reader)).status, 'refused');
  assert.deepEqual(durableHashes(f.root), before);
  writeFileSync(controlPath, control);
  const publicationPath = storage.statePath(f.ids.taskId, 'authority-publications.json');
  const raw = JSON.parse(readFileSync(publicationPath, 'utf8'));
  raw.publications.push({ ...raw.publications[0], generation: 2, authorityRef: { ...authority, decisionAuthorityGeneration: 2 } });
  writeFileSync(publicationPath, JSON.stringify(raw));
  const torn = durableHashes(f.root);
  assert.equal((await readWorkspaceRecoveryEligibility(f.reader)).status, 'refused');
  assert.deepEqual(durableHashes(f.root), torn);
});

check('required ledger tuple drift and nonzero reservations are held; nonzero consumed counters survive unchanged', async f => {
  const storage = new StatePortStore(f.store, f.ids.taskId);
  const task = await storage.readTask(f.ids.taskId);
  assert.ok(task?.budgetLedgers);
  const consumed = { ...task, budgetLedgers: task.budgetLedgers.map(row => ({ ...row, consumed: row.kind === 'tokens' ? 3 : row.consumed, version: row.kind === 'tokens' ? 2 : row.version })) };
  await storage.locked(f.ids.taskId, async () => storage.writeTask(f.ids.taskId, consumed));
  const request = await eligible(f);
  const next = await issueEligibleWorkspaceSuccessor(f.reader, request);
  assert.equal(next.status, 'committed');
  assert.deepEqual((await storage.readTask(f.ids.taskId))?.budgetLedgers, consumed.budgetLedgers);
  const held = {
    ...consumed,
    budgetLedgers: consumed.budgetLedgers.map((row, index) => (index === 2 ? { ...row, reservations: [{ reservationId: 'reserved-1', keyedId: 'key-1', amount: 7 }] } : row)),
  };
  await storage.locked(f.ids.taskId, async () => storage.writeTask(f.ids.taskId, held));
  const bytes = durableHashes(f.root);
  if (next.status !== 'committed') throw new Error('successor refused');
  assert.equal((await activateEligibleWorkspaceRecipient(next.handle, request.expectedEligibilityDigest)).status, 'refused');
  assert.deepEqual(durableHashes(f.root), bytes);
});

test('eligibility pure: exact immutable actor and linked succession semantics reject foreign fields and broken chains', () => {
  const expected = { schemaVersion: 1, executor: { adapter: 'adapter', incarnation: 'one', generation: 1, pid: 1 }, ids: { taskId: 'task', runId: 'run', workspaceId: 'ws' } } as WorkspaceOwner;
  assert.deepEqual(initialOwner(expected, expected), expected);
  assert.equal(initialOwner({ ...expected, extra: true }, expected), null);
  assert.equal(initialOwner({ ...expected, executor: { ...expected.executor, pid: 0 } }, expected), null);
  const entry = { predecessorDigest: hash(expected), executor: { ...expected.executor, incarnation: 'two', generation: 2 } };
  assert.equal(successor({ initialDigest: hash(expected), chain: [entry] }, expected)?.current.generation, 2);
  for (const executor of [
    { ...entry.executor, generation: 3 },
    { ...entry.executor, incarnation: 'one' },
    { ...entry.executor, adapter: 'foreign' },
  ])
    assert.equal(successor({ initialDigest: hash(expected), chain: [{ ...entry, executor }] }, expected), null);
});
check('orphan invalidation intent is a torn effect prefix, never eligible or activated', async f => {
  const request = await eligible(f);
  const storage = new StatePortStore(f.store, f.ids.taskId);
  await storage.locked(f.ids.taskId, async () => storage.writeJson(storage.statePath(f.ids.taskId, 'invalidation-intent-missing-claim.json'), { schemaVersion: 1 }));
  const before = durableHashes(f.root);
  assert.equal((await issueEligibleWorkspaceSuccessor(f.reader, request)).status, 'refused');
  assert.equal((await readWorkspaceRecoveryEligibility(f.reader)).status, 'refused');
  assert.deepEqual(durableHashes(f.root), before);
});

function pending(f: Awaited<ReturnType<typeof fixture>>) {
  const decisionId = 'decision-recovery';
  const request = {
    schemaVersion: 'uc05-approval/0.1-draft',
    decisionId,
    taskId: f.ids.taskId,
    repositoryId: f.state.repositoryId,
    workspaceId: f.ids.workspaceId,
    createdRunId: f.ids.runId,
    continuationRef: 'continue-recovery',
    requestVersion: 1,
    ...DEFAULT_POLICY_PROFILE.policyIdentity,
    actionRef: 'action-recovery',
    actionDigest: hash('action'),
    presentationDigest: hash('presentation'),
    createdAt: '2026-12-09T00:00:00Z',
    submissionKey: 'submission-recovery',
    binding: {
      decisionId,
      actionKind: 'action',
      normalizedActionDigest: hash('action'),
      taskId: f.ids.taskId,
      workspaceId: f.ids.workspaceId,
      repositoryRevisionDigest: f.state.repositoryRevisionDigest,
      policyId: authority.policyId,
      policyVersion: authority.policyVersion,
      status: 'pending',
    },
  };
  const event = {
    schemaVersion: 'uc05-approval/0.1-draft',
    eventId: 'event-recovery',
    taskId: f.ids.taskId,
    runId: f.ids.runId,
    decisionId,
    directionId: null,
    claimId: null,
    type: 'approval-request-created',
    outcome: 'pending',
    policyRef: DEFAULT_POLICY_PROFILE.policyIdentity,
    safeReasonCode: 'approval-requested',
    timestamp: '2026-12-09T00:00:00Z',
  };
  return { request, event };
}

check('approval writer wins before issuance and after issuance with canonical pause, no nested lock', async f => {
  const request = await eligible(f);
  const next = await issueEligibleWorkspaceSuccessor(f.reader, request);
  assert.equal(next.status, 'committed');
  if (next.status !== 'committed') throw new Error('successor refused');
  const paused = f.approvals.createPendingAndPause(pending(f));
  assert.equal(paused.safe.outcome, 'pending', JSON.stringify(paused.safe));
  const before = durableHashes(f.root);
  assert.equal((await activateEligibleWorkspaceRecipient(next.handle, request.expectedEligibilityDigest)).status, 'refused');
  assert.equal((await issueEligibleWorkspaceSuccessor(f.reader, request)).status, 'refused');
  assert.deepEqual(durableHashes(f.root), before);
  assert.equal(new StatePortStore(f.store).readControlHead(f.ids.taskId)?.mode, 'paused');
});

check('selected approval initialization and event/history prefixes all enter the exact task lock', async f => {
  const storage = new StatePortStore(f.store, f.ids.taskId);
  const request = await eligible(f);
  const before = durableHashes(f.root);
  await storage.locked(f.ids.taskId, async () => {
    assert.equal(f.approvals.loadTaskControl(f.ids.taskId).safe.outcome, 'unavailable');
    assert.equal(f.approvals.createPendingAndPause(pending(f)).safe.outcome, 'unavailable');
    assert.equal(f.approvals.appendEvent(f.ids.taskId, pending(f).event).ok, false);
    assert.equal(f.approvals.appendEvents(f.ids.taskId, [pending(f).event]).ok, false);
  });
  assert.deepEqual(durableHashes(f.root), before);
  const next = await issueEligibleWorkspaceSuccessor(f.reader, request);
  assert.equal(next.status, 'committed');
  if (next.status !== 'committed') throw new Error('successor refused');
  assert.equal(f.approvals.appendEvent(f.ids.taskId, pending(f).event).ok, true);
  const prefix = durableHashes(f.root);
  assert.equal((await activateEligibleWorkspaceRecipient(next.handle, request.expectedEligibilityDigest)).status, 'refused');
  assert.deepEqual(durableHashes(f.root), prefix);
});

check('publication writer can never activate an older eligibility digest', async f => {
  const request = await eligible(f);
  const next = await issueEligibleWorkspaceSuccessor(f.reader, request);
  assert.equal(next.status, 'committed');
  if (next.status !== 'committed') throw new Error('successor refused');
  const published = await f.port.publishAuthority({ authorityRef: { ...authority, decisionAuthorityGeneration: 2 } });
  assert.equal(published.status, 'published');
  const before = durableHashes(f.root);
  assert.equal((await activateEligibleWorkspaceRecipient(next.handle, request.expectedEligibilityDigest)).status, 'refused');
  assert.deepEqual(durableHashes(f.root), before);
});

check('all orphan journal record families refuse observation and activation without rewriting bytes', async f => {
  const request = await eligible(f);
  const next = await issueEligibleWorkspaceSuccessor(f.reader, request);
  assert.equal(next.status, 'committed');
  if (next.status !== 'committed') throw new Error('successor refused');
  const storage = new StatePortStore(f.store, f.ids.taskId);
  for (const family of ['attempt', 'outcome', 'recon', 'closure', 'fence', 'recovery', 'patch-intent']) {
    const path = storage.statePath(f.ids.taskId, family + '-orphan.json');
    await storage.locked(f.ids.taskId, async () => storage.writeJson(path, { malformed: true }));
    const before = durableHashes(f.root);
    assert.equal((await activateEligibleWorkspaceRecipient(next.handle, request.expectedEligibilityDigest)).status, 'refused', family);
    assert.deepEqual(durableHashes(f.root), before, family);
    rmSync(path);
  }
  const before = durableHashes(f.root);
  assert.equal((await activateEligibleWorkspaceRecipient({ ...next.handle }, request.expectedEligibilityDigest)).status, 'refused');
  assert.deepEqual(durableHashes(f.root), before);
});

for (const dispatch of ['attempting-only', 'recorded-dispatch', 'confirmation-before-status'] as const) {
  check(`actual diagnostic ${dispatch} preserves accounting and permits pre-plan recovery only after settlement`, async f => {
    const current = await f.port.transition({ ...f.state, stateVersion: 2, node: 'Investigate' }, 1);
    const storage = new StatePortStore(f.store, f.ids.taskId);
    const beforeControl = storage.readControlHead(f.ids.taskId);
    assert.ok(beforeControl);
    const diagnostic = createTestDiagnosticPatchAdmissionContextV02();
    const context = createTestRepositoryAdmissionContextV02({
      ...f.ids,
      repositoryId: f.state.repositoryId,
      canonicalRevision: f.state.repositoryRevisionDigest,
      policyAuthorityRef: authority,
      action: diagnostic.action,
      planApplicability: 'pre-plan-diagnostic',
      runnableNode: 'Investigate',
      expectedTaskStateVersion: current.stateVersion,
      expectedControlVersion: beforeControl.controlVersion,
      expectedEpoch: beforeControl.epoch,
      planBindingDigest: undefined,
      planDecisionRef: undefined,
      reservationRefs: diagnostic.reservationRefs,
      diagnosticPurpose: diagnostic.diagnosticPurpose,
      taskCriteriaDigest: hash(current.acceptanceCriteria),
      checkSetDigest: computeCheckSetDigest(f.state.taskContext?.requiredChecks ?? []),
      testPath: diagnostic.testPath,
      baseRevision: diagnostic.baseRevision,
      targetPaths: diagnostic.targetPaths,
      patchDigest: diagnostic.patchDigest,
      finiteBounds: diagnostic.finiteBounds,
    });
    const port = new DurableStatePortV02({ store: f.store, taskId: f.ids.taskId, executionProfile: createTestRepositoryAdmissionTrustedContextV02(context).executionProfile });
    const request = await eligible(f);
    const valid = validateAdmissionV02(context, createTestRepositoryAdmissionTrustedContextV02(context));
    assert.equal(valid.ok, true, JSON.stringify(valid));
    const claim = await port.claim(context);
    assert.ok(claim.claimId, 'the actual owner accepted the valid diagnostic claim');
    let bytes = durableHashes(f.root);
    assert.equal((await issueEligibleWorkspaceSuccessor(f.reader, request)).status, 'refused');
    assert.deepEqual(durableHashes(f.root), bytes);
    const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: context.actionDigest }));
    assert.ok(attempt.attemptId, 'actual begin succeeded');
    if (dispatch === 'recorded-dispatch') {
      assert.equal(
        (
          await port.confirmDispatch({
            claimId: claim.claimId,
            attemptId: attempt.attemptId,
            payloadDigest: context.actionDigest,
            expectedControlVersion: attempt.postBeginControlVersion,
            expectedEpoch: attempt.epoch,
          })
        ).outcome,
        'dispatched',
      );
    } else if (dispatch === 'confirmation-before-status') {
      const stored = await readStatePortSeedV02<StoredAttemptV02>(f.store, f.ids.taskId, { kind: 'attempt', id: attempt.attemptId });
      assert.ok(stored);
      await seedStatePortV02(f.store, f.ids.taskId, [{ record: { kind: 'attempt', id: attempt.attemptId }, value: { ...stored, status: 'dispatched', dispatchConfirmed: true } }]);
    }
    bytes = durableHashes(f.root);
    assert.equal((await readWorkspaceRecoveryEligibility(f.reader)).status, 'refused');
    assert.deepEqual(durableHashes(f.root), bytes);
    const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context);
    assert.equal((await port.recordOutcome(outcome)).outcome, 'settled');
    const settled = await eligible(f);
    const stored = await readStatePortSeedV02<StoredAttemptV02>(f.store, f.ids.taskId, { kind: 'attempt', id: attempt.attemptId });
    assert.ok(stored);
    await seedStatePortV02(f.store, f.ids.taskId, [
      { record: { kind: 'attempt', id: attempt.attemptId }, value: { ...stored, receipt: { ...stored.receipt, claimId: 'foreign-claim' }, dispatchConfirmed: true } },
    ]);
    bytes = durableHashes(f.root);
    assert.equal((await readWorkspaceRecoveryEligibility(f.reader)).status, 'refused', 'unrelated confirmation never authorizes a successor');
    assert.equal((await issueEligibleWorkspaceSuccessor(f.reader, settled)).status, 'refused');
    assert.deepEqual(durableHashes(f.root), bytes);
    await seedStatePortV02(f.store, f.ids.taskId, [{ record: { kind: 'attempt', id: attempt.attemptId }, value: stored }]);
    assert.equal((await issueEligibleWorkspaceSuccessor(f.reader, settled)).status, 'committed');
    assert.deepEqual((await port.loadTask(f.ids.taskId))?.budgetLedgers, current.budgetLedgers);
  });
}

async function approvedPlan(f: Awaited<ReturnType<typeof fixture>>) {
  const decisionId = 'decision-current-plan';
  const plan = {
    planVersion: 1,
    diagnosis: 'bounded diagnosis',
    suspectedCauseLocations: ['src/calculator.py'],
    evidenceRefs: ['baseline'],
    strategy: 'bounded repair',
    scopedChanges: ['src/calculator.py'],
    checkSetDigest: computeCheckSetDigest(f.state.taskContext?.requiredChecks ?? []),
    baselineRef: f.state.repositoryRevisionDigest,
    strategyDigest: hash('bounded repair'),
    decisionRef: decisionId,
  };
  const task = { ...f.state, plan, activeDecisionId: decisionId, approvalDecisionRefs: [decisionId], node: 'Patch' as const };
  const valid = validateTaskState(task);
  assert.equal(valid.ok, true, JSON.stringify(valid));
  const storage = new StatePortStore(f.store, f.ids.taskId);
  await storage.locked(f.ids.taskId, async () => storage.writeTask(f.ids.taskId, task));
  const context = approvalContextOf(decisionId, plan, task, authority).approvalContext;
  const binding = {
    decisionId,
    actionKind: 'fix_plan' as const,
    normalizedActionDigest: context.currentNormalizedActionDigest,
    taskId: f.ids.taskId,
    workspaceId: f.ids.workspaceId,
    repositoryRevisionDigest: task.repositoryRevisionDigest,
    policyId: authority.policyId,
    policyVersion: authority.policyVersion,
    status: 'pending' as const,
    planVersion: plan.planVersion,
    strategyDigest: plan.strategyDigest,
    baselineRef: plan.baselineRef,
    evidenceRefs: plan.evidenceRefs,
    criteriaDigest: hash(task.acceptanceCriteria),
    checkSetDigest: plan.checkSetDigest,
  };
  const base = pending(f);
  const request = { ...base.request, decisionId, actionDigest: binding.normalizedActionDigest, binding };
  const createdEvent = { ...base.event, decisionId };
  assert.equal(f.approvals.createPendingAndPause({ request, event: createdEvent }).safe.outcome, 'pending');
  const resolution = {
    schemaVersion: 'uc05-approval/0.1-draft',
    decisionId,
    responseKey: 'response-plan',
    expectedRequestVersion: 1,
    operatorChannelRef: operator.channelRef,
    decision: 'approved',
    safeReasonCode: 'developer-approved',
    decidedAt: '2026-12-09T00:00:01Z',
    eventId: 'resolved-plan',
  };
  const event = { ...createdEvent, eventId: resolution.eventId, type: 'human-resolution-recorded', outcome: 'ok', safeReasonCode: resolution.safeReasonCode, timestamp: resolution.decidedAt };
  assert.equal(f.approvals.resolvePending({ trustedResponse: resolution, trustedOperator: operator, event }).safe.outcome, 'ok');
  const unconsumed = durableHashes(f.root);
  assert.equal((await readWorkspaceRecoveryEligibility(f.reader)).status, 'refused');
  assert.deepEqual(durableHashes(f.root), unconsumed);
  await storage.locked(f.ids.taskId, async () => {
    assert.equal(
      await bindIssuedDecision(storage, f.ids.taskId, {
        decisionId,
        issuerKeyRef: authority.issuerKeyRef,
        decisionAuthorityGeneration: 1,
        bindingDigest: bindingIdentityDigest({ ...binding, status: 'approved' }),
      }),
      true,
    );
  });
  return { task, plan, binding, decisionId };
}

check('current approved plan requires the recorded resolution and consumed authority; an advanced policy cannot relabel it', async f => {
  await approvedPlan(f);
  const eligibleRequest = await eligible(f);
  const next = await issueEligibleWorkspaceSuccessor(f.reader, eligibleRequest);
  assert.equal(next.status, 'committed');
  if (next.status !== 'committed') throw new Error('approved plan refused');
  assert.equal((await f.port.publishAuthority({ authorityRef: { ...authority, decisionAuthorityGeneration: 2 } })).status, 'published');
  const before = durableHashes(f.root);
  assert.equal((await activateEligibleWorkspaceRecipient(next.handle, eligibleRequest.expectedEligibilityDigest)).status, 'refused');
  assert.deepEqual(durableHashes(f.root), before);
});

check('settled approved patch uses historical decision context while Verify still needs a current decision later', async f => {
  const { task, plan, decisionId } = await approvedPlan(f);
  const storage = new StatePortStore(f.store, f.ids.taskId);
  const control = storage.readControlHead(f.ids.taskId);
  assert.ok(control);
  const context = createTestRepositoryAdmissionContextV02({
    ...f.ids,
    repositoryId: task.repositoryId,
    canonicalRevision: task.repositoryRevisionDigest,
    policyAuthorityRef: authority,
    runnableNode: 'Patch',
    expectedTaskStateVersion: task.stateVersion,
    expectedControlVersion: control.controlVersion,
    expectedEpoch: control.epoch,
    planBindingDigest: planDigest(task),
    planDecisionRef: decisionId,
  });
  const port = new DurableStatePortV02({
    store: f.store,
    taskId: f.ids.taskId,
    approvalStorageDir: f.approvalsDir,
    trustedOperator: operator,
    executionProfile: createTestRepositoryAdmissionTrustedContextV02(context).executionProfile,
  });
  const claim = await port.claim(context);
  assert.ok(claim.claimId, 'valid approved plan claim');
  const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: context.actionDigest }));
  assert.ok(attempt.attemptId);
  const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context);
  assert.equal((await port.recordOutcome(outcome)).outcome, 'settled');
  const current = await port.loadTask(f.ids.taskId);
  assert.equal(current?.node, 'Verify');
  assert.equal(current?.activeDecisionId, undefined);
  assert.equal(current?.plan?.decisionRef, plan.decisionRef);
  assert.equal((await port.publishAuthority({ authorityRef: { ...authority, decisionAuthorityGeneration: 2 } })).status, 'published');
  const request = await eligible(f);
  const bytes = durableHashes(f.root);
  const issued = await issueEligibleWorkspaceSuccessor(f.reader, request);
  assert.equal(issued.status, 'committed');
  const retained = await port.loadTask(f.ids.taskId);
  assert.deepEqual(retained?.budgetLedgers, current?.budgetLedgers);
  assert.equal(retained?.budgetLedgers?.find(row => row.kind === 'repair')?.consumed, 1);
  assert.equal(readFileSync(f.ownerPath).length > 0, true);
  assert.ok(Object.keys(bytes).length > 0);
});

check('round2 settled B journal is retained byte-for-byte; corrupt, unresolved and unknown records refuse', async f => {
  const { sealLifecycleJournal } = await import('../../../src/foundation/docker-workspace-types.ts');
  const { readSettledLifecycleRecord } = await import('../../../src/persistence/adapters/workspace-recovery-ledgers.ts');
  const storage = new StatePortStore(f.store, f.ids.taskId);
  const path = storage.statePath(f.ids.taskId, 'docker-lifecycle.json');
  const { repoVolumeId: repo, scratchVolumeId: scratch } = computeWorkspaceVolumeIds(f.ids.taskId, f.ids.workspaceId);
  const operationId = 'op-11111111-1111-4111-8111-111111111111';
  const anchor = 'round2-anchor-11111111-1111-4111-8111-111111111111';
  const content = {
    volumes: { [repo]: { role: 'repo' as const, state: 'created' as const, operationId }, [scratch]: { role: 'scratch' as const, state: 'created' as const, operationId } },
    containers: { [anchor]: { kind: 'anchor' as const, operationId, intent: hash('anchor-intent'), id: 'a'.repeat(64), state: 'created' as const, exitCode: null } },
    anchor,
  };
  const envelope = sealLifecycleJournal(hash('controlled-B-binding'), 'controlled', content);
  const raw = JSON.stringify(envelope, null, 2) + '\n';
  const absent = await eligible(f);
  writeFileSync(path, raw);
  assert.deepEqual(await readSettledLifecycleRecord(raw, f.ids.taskId, f.ids.workspaceId), { raw, digest: hash(raw) });
  const settled = await eligible(f);
  assert.notEqual(settled.expectedEligibilityDigest, absent.expectedEligibilityDigest);
  writeFileSync(path, JSON.stringify(envelope));
  assert.notEqual((await eligible(f)).expectedEligibilityDigest, settled.expectedEligibilityDigest, 'complete bytes, including formatting, bind activation');
  const repoVolume = content.volumes[repo];
  assert.ok(repoVolume);
  for (const bad of [
    '{',
    JSON.stringify({ ...envelope, checksum: hash('wrong') }),
    JSON.stringify(sealLifecycleJournal(hash('controlled-B-binding'), 'controlled', { ...content, containers: { [anchor]: { ...content.containers[anchor], state: 'start-intent' } } })),
    JSON.stringify(sealLifecycleJournal(hash('controlled-B-binding'), 'controlled', { ...content, volumes: { [repo]: repoVolume } })),
    JSON.stringify(sealLifecycleJournal(hash('controlled-B-binding'), 'controlled', { ...content, containers: { [anchor]: { ...content.containers[anchor], id: 'short-id' } } })),
  ]) {
    writeFileSync(path, bad);
    const before = durableHashes(f.root);
    assert.equal((await readWorkspaceRecoveryEligibility(f.reader)).status, 'refused');
    assert.deepEqual(durableHashes(f.root), before);
  }
  writeFileSync(path, raw);
  writeFileSync(storage.statePath(f.ids.taskId, 'unknown-lifecycle.json'), '{}');
  const unknown = durableHashes(f.root);
  assert.equal((await readWorkspaceRecoveryEligibility(f.reader)).status, 'refused');
  assert.deepEqual(durableHashes(f.root), unknown);
});
