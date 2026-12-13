import { seedStatePortV02 } from '../fixtures/state-port-v02-seed.ts';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { journalSnapshotV02 } from '../../../src/approvals/control-v02.ts';
import type {
  AdmissionContextV02,
  DispatchConfirmationRequestV02,
  ProviderAdmissionContextV02,
  RepositoryAdmissionContextV02,
  StatePortV02,
  TaskState,
} from '../../../src/contracts/foundation/uc03.ts';
import { computeCanonicalSha256, selectVersionedAdmission } from '../../../src/contracts/foundation/uc03.ts';
import {
  DurableStatePortV02,
  NEUTRAL_ATTEMPT_RECEIPT_V02,
  NEUTRAL_CLAIM_RECEIPT_V02,
  NEUTRAL_DISPATCH_CONFIRMATION_RESULT_V02,
  NEUTRAL_OUTCOME_RECORD_RESULT_V02,
} from '../../../src/persistence/adapters/state-port-v02.ts';
import { createBaselineEvidenceStore } from '../../../src/persistence/adapters/baseline-evidence-store.ts';
import { DurableReviewEvidenceStore } from '../../../src/persistence/adapters/review-evidence-store.ts';
import { actorPayloadDigest, authorityFor } from '../../../src/persistence/adapters/state-port-v02-admission.ts';
import { confirmDispatch as durableConfirmDispatch } from '../../../src/persistence/adapters/state-port-v02-dispatch.ts';
import { StatePortStore } from '../../../src/persistence/adapters/state-port-v02-storage.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { MemoryStatePortV02 } from '../support/uc03/memory-state.ts';
import {
  createTestAction,
  createTestAdmissionTaskStateV02,
  createTestBaselineEvidenceCandidateV02,
  createTestClaimClosureReceiptV02,
  createTestExecutorIdentityV02,
  createTestObservedReconciliationReceiptV02,
  createTestProviderAdmissionContextV02,
  createTestProviderRequest,
  createTestProviderOutcomeReceiptV02,
  createTestRepositoryAdmissionContextV02,
  createTestRepositoryCommandAdmissionContextV02,
  createTestRepositoryOutcomeReceiptV02,
  createTestReviewObservationFixtureV02,
} from '../support/uc03/state-fixtures.ts';

const commandContext: RepositoryAdmissionContextV02 = createTestRepositoryCommandAdmissionContextV02();

function seedTaskFor(admission: AdmissionContextV02): TaskState {
  const task = createTestAdmissionTaskStateV02(admission);
  if (admission.subjectKind === 'repository-action' && admission.action.kind === 'run_command') {
    return {
      ...task,
      budgetLedgers: [...(task.budgetLedgers ?? []), { scope: 'task', kind: 'timeoutMs', limit: 60_000, consumed: 0, reservations: [], unit: 'count', configurationId: 'config-v1', version: 1 }],
    };
  }
  return task;
}

interface TwinPair {
  readonly memory: MemoryStatePortV02;
  readonly durable: DurableStatePortV02;
  readonly store: DurableStore;
}

async function withTwinPair(admission: AdmissionContextV02, body: (pair: TwinPair) => Promise<void>): Promise<void> {
  const baseDir = mkdtempSync(join(tmpdir(), 'uc03-d4-dispatch-'));
  try {
    const seeded = seedTaskFor(admission);
    const authorityRef = authorityFor(admission);
    const memory = new MemoryStatePortV02({
      initialTaskState: seeded,
      initialControlVersion: admission.expectedControlVersion,
      initialEpoch: admission.expectedEpoch,
      initialAuthorityRef: authorityRef,
    });
    const store = new DurableStore(baseDir);
    await store.init();
    const durable = new DurableStatePortV02({
      store,
      taskId: admission.taskId,
      initialControl: {
        controlVersion: admission.expectedControlVersion,
        epoch: admission.expectedEpoch,
        activeAuthorityRef: authorityRef,
      },
    });
    await durable.transition(seeded, 0);
    await body({ memory, durable, store });
  } finally {
    rmSync(baseDir, { recursive: true, force: true });
  }
}

test('D4-JOURNAL: confirmDispatch moves bound command and provider attempts to dispatched, preserves receipts/budgets/task, and blocks new claims', async () => {
  for (const admission of [commandContext, createTestProviderAdmissionContextV02({})] as const) {
    await withTwinPair(admission, async ({ memory, durable, store }) => {
      const payloadDigest = admission.subjectKind === 'repository-action' ? admission.actionDigest : actorPayloadDigest(admission);
      const executor = createTestExecutorIdentityV02({ payloadDigest });

      const mClaim = await memory.claim(admission);
      const dClaim = await durable.claim(admission);
      assert.notDeepEqual(dClaim, NEUTRAL_CLAIM_RECEIPT_V02);

      const mAttempt = await memory.beginAttempt(mClaim.claimId, executor);
      const dAttempt = await durable.beginAttempt(dClaim.claimId, executor);
      assert.deepEqual(dAttempt, mAttempt);

      const req: DispatchConfirmationRequestV02 = {
        claimId: dClaim.claimId,
        attemptId: dAttempt.attemptId,
        payloadDigest,
        expectedControlVersion: dAttempt.postBeginControlVersion,
        expectedEpoch: dAttempt.epoch,
      };
      const mBeforeTask = await memory.loadTask(admission.taskId);
      const dBeforeTask = await durable.loadTask(admission.taskId);

      const mRes = await memory.confirmDispatch(req);
      const dRes = await durable.confirmDispatch(req);
      assert.deepEqual(mRes, {
        outcome: 'dispatched',
        claimId: mClaim.claimId,
        attemptId: mAttempt.attemptId,
        controlVersion: mAttempt.postBeginControlVersion + 1,
      });
      assert.deepEqual(dRes, mRes);

      // No task stateVersion or budget ledger mutation occurs on confirmDispatch.
      assert.deepEqual(await memory.loadTask(admission.taskId), mBeforeTask);
      assert.deepEqual(await durable.loadTask(admission.taskId), dBeforeTask);

      // Immutable receipts keep their original statuses while stored statuses become dispatched.
      const rawStore = new StatePortStore(store, admission.taskId);
      const storedClaim = await rawStore.readClaim(admission.taskId, dClaim.claimId);
      const storedAttempt = await rawStore.readAttempt(admission.taskId, dAttempt.attemptId);
      assert.equal(storedClaim?.status, 'dispatched');
      assert.equal(storedClaim?.receipt.status, 'claimed');
      assert.equal(storedAttempt?.status, 'dispatched');
      assert.equal(storedAttempt?.receipt.status, 'attempting');

      // Snapshot & cutover treat dispatched as open and blocking for subsequent claims/attempts.
      const dSnap = journalSnapshotV02(durable.getJournalSnapshot(admission.taskId));
      const mSnap = memory.getJournalSnapshot();
      assert.ok(dSnap);
      assert.equal(dSnap.controlVersion, mAttempt.postBeginControlVersion + 1);
      assert.equal(mSnap.controlVersion, mAttempt.postBeginControlVersion + 1);
      assert.equal(dSnap.claims[0]?.status, 'dispatched');
      assert.equal(dSnap.attempts[0]?.status, 'dispatched');
      assert.equal(mSnap.claims[0]?.status, 'dispatched');
      assert.equal(mSnap.attempts[0]?.status, 'dispatched');

      const nextAdmission: AdmissionContextV02 =
        admission.subjectKind === 'repository-action'
          ? createTestRepositoryCommandAdmissionContextV02({
              action: createTestAction({ actionId: 'act-second-001' }),
              reservationRefs: ['res-second-001'],
              expectedControlVersion: dSnap.controlVersion,
            })
          : createTestProviderAdmissionContextV02({
              providerRequest: createTestProviderRequest({ providerRequestId: 'req-prov-next-001', reservationRef: 'res-req-prov-next-001' }),
              expectedControlVersion: dSnap.controlVersion,
            });
      if (nextAdmission.subjectKind === 'provider-request') {
        assert.notEqual(nextAdmission.providerRequestId, admission.subjectKind === 'provider-request' ? admission.providerRequestId : undefined);
        await withTwinPair(nextAdmission, async unblocked => {
          assert.notDeepEqual(await unblocked.memory.claim(nextAdmission), NEUTRAL_CLAIM_RECEIPT_V02);
          assert.notDeepEqual(await unblocked.durable.claim(nextAdmission), NEUTRAL_CLAIM_RECEIPT_V02);
        });
      }
      assert.deepEqual(await memory.claim(nextAdmission), NEUTRAL_CLAIM_RECEIPT_V02);
      assert.deepEqual(await durable.claim(nextAdmission), NEUTRAL_CLAIM_RECEIPT_V02);
      assert.deepEqual(await memory.beginAttempt(mClaim.claimId, executor), NEUTRAL_ATTEMPT_RECEIPT_V02);
      assert.deepEqual(await durable.beginAttempt(dClaim.claimId, executor), NEUTRAL_ATTEMPT_RECEIPT_V02);

      if (nextAdmission.subjectKind === 'repository-action') {
        const versionedRepo = { executionGuardApiVersion: '0.2.0', applyPatch: () => undefined, runCommand: () => undefined, runTests: () => undefined };
        const versionedState = {
          executionGuardApiVersion: '0.2.0',
          loadTask: () => undefined,
          claim: () => undefined,
          beginAttempt: () => undefined,
          recordOutcome: () => undefined,
        };
        const cutoverFromTask = selectVersionedAdmission({
          context: nextAdmission,
          taskState: { status: 'dispatched' },
          statePort: versionedState,
          repositoryPort: versionedRepo,
          checkpoints: ['T018-v02-state-port-cutover', 'T021-v02-execution-guard-cutover', 'T026-v02-policy-gate-cutover'],
        });
        assert.equal(cutoverFromTask.admitted, false);
        assert.equal(cutoverFromTask.code, 'OPEN_CLAIM_BLOCKS_ADMISSION');
        const cutoverFromPort = selectVersionedAdmission({
          context: nextAdmission,
          statePort: { ...versionedState, getJournalSnapshot: () => ({ claims: [{ status: 'dispatched' }] }) },
          repositoryPort: versionedRepo,
          checkpoints: ['T018-v02-state-port-cutover', 'T021-v02-execution-guard-cutover', 'T026-v02-policy-gate-cutover'],
        });
        assert.equal(cutoverFromPort.admitted, false);
        assert.equal(cutoverFromPort.code, 'OPEN_CLAIM_BLOCKS_ADMISSION');
      }
    });
  }
});

test('D4-JOURNAL: malformed, mismatched, stale, and post-outcome requests refuse with zero effects and optional method leaves doubles compatible', async () => {
  await withTwinPair(commandContext, async ({ memory, durable }) => {
    // Compile-time check: existing StatePortV02 doubles without confirmDispatch compile untouched.
    const minimalDouble: Pick<StatePortV02, 'provenance' | 'confirmDispatch'> = {
      provenance: 'mock',
    };
    assert.equal(minimalDouble.confirmDispatch, undefined);

    // Claim exists without beginAttempt -> confirmDispatch refuses with zero effects.
    const claim = await durable.claim(commandContext);
    const mClaim = await memory.claim(commandContext);
    const preAttemptReq: DispatchConfirmationRequestV02 = {
      claimId: claim.claimId,
      attemptId: `att-${claim.claimId}`,
      payloadDigest: commandContext.actionDigest,
      expectedControlVersion: claim.postClaimControlVersion + 1,
      expectedEpoch: claim.epoch,
    };
    assert.deepEqual(await durable.confirmDispatch(preAttemptReq), NEUTRAL_DISPATCH_CONFIRMATION_RESULT_V02);
    assert.deepEqual(await memory.confirmDispatch(preAttemptReq), NEUTRAL_DISPATCH_CONFIRMATION_RESULT_V02);
    assert.equal(journalSnapshotV02(durable.getJournalSnapshot(commandContext.taskId))?.claims[0]?.status, 'claimed');

    // Begin attempt cleanly.
    const executor = createTestExecutorIdentityV02({ payloadDigest: commandContext.actionDigest });
    const attempt = await durable.beginAttempt(claim.claimId, executor);
    await memory.beginAttempt(mClaim.claimId, executor);

    const validReq: DispatchConfirmationRequestV02 = {
      claimId: claim.claimId,
      attemptId: attempt.attemptId,
      payloadDigest: commandContext.actionDigest,
      expectedControlVersion: attempt.postBeginControlVersion,
      expectedEpoch: attempt.epoch,
    };
    class CustomReq {
      claimId = validReq.claimId;
      attemptId = validReq.attemptId;
      payloadDigest = validReq.payloadDigest;
      expectedControlVersion = validReq.expectedControlVersion;
      expectedEpoch = validReq.expectedEpoch;
    }
    const getterReq = { ...validReq };
    Object.defineProperty(getterReq, 'payloadDigest', { enumerable: true, get: () => validReq.payloadDigest });
    const symKeyReq = { ...validReq, [Symbol('extra')]: true };

    const invalidInputs: unknown[] = [
      null,
      undefined,
      [],
      'str',
      new CustomReq(),
      getterReq,
      symKeyReq,
      new Proxy(validReq, {}),
      { ...validReq, extra: 1 },
      { claimId: validReq.claimId },
      { ...validReq, claimId: '../escape' },
      { ...validReq, attemptId: 'att..bad' },
      { ...validReq, payloadDigest: 'md5:abc' },
      { ...validReq, expectedControlVersion: -1 },
      { ...validReq, expectedEpoch: 1.5 },
      { ...validReq, claimId: 'claim-missing' },
      { ...validReq, attemptId: 'att-other' },
      { ...validReq, payloadDigest: computeCanonicalSha256('wrong-payload') },
      { ...validReq, expectedControlVersion: validReq.expectedControlVersion - 1 },
      { ...validReq, expectedControlVersion: validReq.expectedControlVersion + 1 },
      { ...validReq, expectedEpoch: validReq.expectedEpoch + 1 },
    ];

    const snapBefore = journalSnapshotV02(durable.getJournalSnapshot(commandContext.taskId));
    const memSnapBefore = memory.getJournalSnapshot();
    for (const bad of invalidInputs) {
      assert.deepEqual(await durable.confirmDispatch(bad as DispatchConfirmationRequestV02), NEUTRAL_DISPATCH_CONFIRMATION_RESULT_V02);
      assert.deepEqual(await memory.confirmDispatch(bad as DispatchConfirmationRequestV02), NEUTRAL_DISPATCH_CONFIRMATION_RESULT_V02);
    }
    assert.deepEqual(journalSnapshotV02(durable.getJournalSnapshot(commandContext.taskId)), snapBefore);
    assert.deepEqual(memory.getJournalSnapshot(), memSnapBefore);

    // Record settled outcome without confirmDispatch -> subsequent confirmDispatch is refused with zero effects.
    const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, commandContext);
    assert.deepEqual(await durable.recordOutcome(outcome), { outcome: 'settled', receiptId: outcome.receiptId });
    assert.deepEqual(await memory.recordOutcome(outcome), { outcome: 'settled', receiptId: outcome.receiptId });
    assert.deepEqual(await durable.confirmDispatch(validReq), NEUTRAL_DISPATCH_CONFIRMATION_RESULT_V02);
    assert.deepEqual(await memory.confirmDispatch(validReq), NEUTRAL_DISPATCH_CONFIRMATION_RESULT_V02);
    assert.equal(journalSnapshotV02(durable.getJournalSnapshot(commandContext.taskId))?.claims[0]?.status, 'settled');
  });
});

test('D4-RETRY: exact replay, partial write fault recovery (before/after attempt, claim, control), hold preservation, and newer authority protection', async () => {
  // 1. Fault injection BEFORE attempt write, AFTER attempt write, AFTER claim write.
  for (const faultStage of ['before-attempt', 'after-attempt', 'after-claim'] as const) {
    const baseDir = mkdtempSync(join(tmpdir(), `uc03-d4-fault-${faultStage}-`));
    try {
      const store = new DurableStore(baseDir);
      await store.init();
      const port = new DurableStatePortV02({
        store,
        taskId: commandContext.taskId,
        initialControl: {
          controlVersion: commandContext.expectedControlVersion,
          epoch: commandContext.expectedEpoch,
          activeAuthorityRef: commandContext.policyAuthorityRef,
        },
      });
      await port.transition(seedTaskFor(commandContext), 0);
      const claim = await port.claim(commandContext);
      const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: commandContext.actionDigest }));
      const req: DispatchConfirmationRequestV02 = {
        claimId: claim.claimId,
        attemptId: attempt.attemptId,
        payloadDigest: commandContext.actionDigest,
        expectedControlVersion: attempt.postBeginControlVersion,
        expectedEpoch: attempt.epoch,
      };

      const faultStore = new (class extends StatePortStore {
        override async writeJson(path: string, value: unknown): Promise<void> {
          if (faultStage === 'before-attempt' && path.endsWith(`attempt-${attempt.attemptId}.json`)) {
            throw new Error('INJECTED_FAULT_BEFORE_ATTEMPT');
          }
          await super.writeJson(path, value);
        }
        override async writeClaim(taskId: string, storedClaim: Parameters<StatePortStore['writeClaim']>[1]): Promise<void> {
          if (faultStage === 'after-attempt') throw new Error('INJECTED_FAULT_AFTER_ATTEMPT');
          await super.writeClaim(taskId, storedClaim);
        }
        override async writeControl(taskId: string, control: Parameters<StatePortStore['writeControl']>[1]): Promise<void> {
          if (faultStage === 'after-claim') throw new Error('INJECTED_FAULT_AFTER_CLAIM');
          await super.writeControl(taskId, control);
        }
      })(store, commandContext.taskId);

      await assert.rejects(() => durableConfirmDispatch(faultStore, req, port.controlSeed), /INJECTED_FAULT_/);

      // Verify exact persisted intermediate state cleanly reflects the fault boundary.
      const inspectStore = new StatePortStore(store, commandContext.taskId);
      const midClaim = await inspectStore.readClaim(commandContext.taskId, claim.claimId);
      const midAttempt = await inspectStore.readAttempt(commandContext.taskId, attempt.attemptId);
      const midControl = await inspectStore.readControl(commandContext.taskId, port.controlSeed);
      assert.equal(midControl.controlVersion, attempt.postBeginControlVersion);
      if (faultStage === 'before-attempt') {
        assert.equal(midAttempt?.status, 'attempting');
        assert.equal(midClaim?.status, 'attempting');
      } else if (faultStage === 'after-attempt') {
        assert.equal(midAttempt?.status, 'dispatched');
        assert.equal(midClaim?.status, 'attempting');
      } else {
        assert.equal(midAttempt?.status, 'dispatched');
        assert.equal(midClaim?.status, 'dispatched');
      }

      // Retrying converges cleanly to dispatched with exactly one controlVersion bump.
      const converged = await port.confirmDispatch(req);
      assert.deepEqual(converged, {
        outcome: 'dispatched',
        claimId: claim.claimId,
        attemptId: attempt.attemptId,
        controlVersion: attempt.postBeginControlVersion + 1,
      });

      // Exact duplicate (e.g. lost reply) returns already-dispatched with zero additional control bump.
      const replay = await port.confirmDispatch(req);
      assert.deepEqual(replay, {
        outcome: 'already-dispatched',
        claimId: claim.claimId,
        attemptId: attempt.attemptId,
        controlVersion: attempt.postBeginControlVersion + 1,
      });
      assert.equal(port.readControlHead(commandContext.taskId)?.controlVersion, attempt.postBeginControlVersion + 1);

      // Conflicting replay against already-dispatched refuses with zero effects.
      assert.deepEqual(await port.confirmDispatch({ ...req, payloadDigest: computeCanonicalSha256('conflicting-payload') }), NEUTRAL_DISPATCH_CONFIRMATION_RESULT_V02);
      assert.equal(port.readControlHead(commandContext.taskId)?.controlVersion, attempt.postBeginControlVersion + 1);
    } finally {
      rmSync(baseDir, { recursive: true, force: true });
    }
  }

  // 2. Holds before dispatch and after partial attempt write refuse without clearing hold.
  await withTwinPair(commandContext, async ({ memory, durable, store }) => {
    const claimD = await durable.claim(commandContext);
    const claimM = await memory.claim(commandContext);
    const executor = createTestExecutorIdentityV02({ payloadDigest: commandContext.actionDigest });
    const attD = await durable.beginAttempt(claimD.claimId, executor);
    await memory.beginAttempt(claimM.claimId, executor);
    const req: DispatchConfirmationRequestV02 = {
      claimId: claimD.claimId,
      attemptId: attD.attemptId,
      payloadDigest: commandContext.actionDigest,
      expectedControlVersion: attD.postBeginControlVersion,
      expectedEpoch: attD.epoch,
    };

    // Pre-dispatch hold refuses and leaves hold/status untouched.
    assert.equal(await durable.setTaskControl(commandContext.taskId, 'paused', 'hold-pre-001'), true);
    assert.equal(await memory.setTaskControl(commandContext.taskId, 'paused', 'hold-pre-001'), true);
    assert.deepEqual(await durable.confirmDispatch(req), NEUTRAL_DISPATCH_CONFIRMATION_RESULT_V02);
    assert.deepEqual(await memory.confirmDispatch(req), NEUTRAL_DISPATCH_CONFIRMATION_RESULT_V02);
    assert.equal(durable.readControlHead(commandContext.taskId)?.holdRef, 'hold-pre-001');
    assert.equal(durable.readControlHead(commandContext.taskId)?.mode, 'paused');

    // Resume control, inject after-attempt partial fault, then apply hold before retry.
    assert.equal(await durable.setTaskControl(commandContext.taskId, 'runnable', 'resume-mid-001'), true);
    const headBeforeMid = durable.readControlHead(commandContext.taskId);
    assert.ok(headBeforeMid);
    const rawStore = new StatePortStore(store, commandContext.taskId);
    const rawAttempt = await rawStore.readAttempt(commandContext.taskId, attD.attemptId);
    assert.ok(rawAttempt);
    await rawStore.writeJson(rawStore.statePath(commandContext.taskId, `attempt-${attD.attemptId}.json`), {
      ...rawAttempt,
      status: 'dispatched',
    });
    assert.equal(await durable.setTaskControl(commandContext.taskId, 'paused', 'hold-mid-001'), true);
    assert.deepEqual(await durable.confirmDispatch({ ...req, expectedControlVersion: attD.postBeginControlVersion }), NEUTRAL_DISPATCH_CONFIRMATION_RESULT_V02);
    assert.equal(durable.readControlHead(commandContext.taskId)?.holdRef, 'hold-mid-001');
    assert.equal((await rawStore.readClaim(commandContext.taskId, claimD.claimId))?.status, 'attempting');

    // Resume and inject after-claim partial fault (both attempt and claim dispatched, control still at pre-confirm version),
    // then apply hold (which bumps controlVersion to nextControlVersion with holdRef set): confirmDispatch MUST refuse.
    const rawClaim = await rawStore.readClaim(commandContext.taskId, claimD.claimId);
    assert.ok(rawClaim);
    await rawStore.writeClaim(commandContext.taskId, { ...rawClaim, status: 'dispatched' });
    await rawStore.writeControl(commandContext.taskId, {
      ...headBeforeMid,
      controlVersion: attD.postBeginControlVersion,
      mode: 'paused',
      holdRef: 'hold-after-claim-001',
    });
    // Wait: bump controlVersion to nextControlVersion with paused+holdRef so version matches nextControlVersion while paused.
    const nextControlVer = attD.postBeginControlVersion + 1;
    await rawStore.writeControl(commandContext.taskId, {
      ...headBeforeMid,
      controlVersion: nextControlVer,
      mode: 'paused',
      holdRef: 'hold-after-claim-001',
    });
    assert.deepEqual(await durable.confirmDispatch(req), NEUTRAL_DISPATCH_CONFIRMATION_RESULT_V02);
    assert.equal(durable.readControlHead(commandContext.taskId)?.holdRef, 'hold-after-claim-001');
    assert.equal(durable.readControlHead(commandContext.taskId)?.mode, 'paused');
    assert.equal(durable.readControlHead(commandContext.taskId)?.controlVersion, nextControlVer);
  });

  // 3. Post-dispatch hold preserved on lost-reply retry.
  await withTwinPair(commandContext, async ({ memory, durable }) => {
    const claimD = await durable.claim(commandContext);
    const claimM = await memory.claim(commandContext);
    const executor = createTestExecutorIdentityV02({ payloadDigest: commandContext.actionDigest });
    const attD = await durable.beginAttempt(claimD.claimId, executor);
    await memory.beginAttempt(claimM.claimId, executor);
    const req: DispatchConfirmationRequestV02 = {
      claimId: claimD.claimId,
      attemptId: attD.attemptId,
      payloadDigest: commandContext.actionDigest,
      expectedControlVersion: attD.postBeginControlVersion,
      expectedEpoch: attD.epoch,
    };
    assert.equal((await durable.confirmDispatch(req)).outcome, 'dispatched');
    assert.equal((await memory.confirmDispatch(req)).outcome, 'dispatched');

    // Post-dispatch pause/hold arrives.
    assert.equal(await durable.setTaskControl(commandContext.taskId, 'paused', 'hold-post-001'), true);
    assert.equal(await memory.setTaskControl(commandContext.taskId, 'paused', 'hold-post-001'), true);
    const pausedHead = durable.readControlHead(commandContext.taskId);
    assert.ok(pausedHead);

    // Exact replay reports already-dispatched without clearing hold or altering mode/controlVersion.
    const dReplay = await durable.confirmDispatch(req);
    const mReplay = await memory.confirmDispatch(req);
    assert.deepEqual(dReplay, {
      outcome: 'already-dispatched',
      claimId: claimD.claimId,
      attemptId: attD.attemptId,
      controlVersion: attD.postBeginControlVersion + 1,
    });
    assert.deepEqual(mReplay, dReplay);
    assert.deepEqual(durable.readControlHead(commandContext.taskId), pausedHead);
    assert.equal(memory.getJournalSnapshot().holdRef, 'hold-post-001');
    assert.equal(memory.getJournalSnapshot().mode, 'paused');
    assert.equal(memory.getJournalSnapshot().controlVersion, pausedHead.controlVersion);
  });

  // 4. Newer authority publication refuses stale confirmDispatch (including after-claim partial write) and preserves new authority.
  const authDir = mkdtempSync(join(tmpdir(), 'uc03-d4-authority-'));
  try {
    const store = new DurableStore(authDir);
    await store.init();
    const port = new DurableStatePortV02({
      store,
      taskId: commandContext.taskId,
      initialControl: {
        controlVersion: commandContext.expectedControlVersion,
        epoch: commandContext.expectedEpoch,
        activeAuthorityRef: commandContext.policyAuthorityRef,
      },
    });
    await port.transition(seedTaskFor(commandContext), 0);
    const claim = await port.claim(commandContext);
    const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: commandContext.actionDigest }));
    const rawStore = new StatePortStore(store, commandContext.taskId);
    const rawClaim = await rawStore.readClaim(commandContext.taskId, claim.claimId);
    const rawAttempt = await rawStore.readAttempt(commandContext.taskId, attempt.attemptId);
    assert.ok(rawClaim && rawAttempt);
    await rawStore.writeJson(rawStore.statePath(commandContext.taskId, `attempt-${attempt.attemptId}.json`), { ...rawAttempt, status: 'dispatched' });
    await rawStore.writeClaim(commandContext.taskId, { ...rawClaim, status: 'dispatched' });

    const newerAuthority = {
      ...commandContext.policyAuthorityRef,
      decisionAuthorityGeneration: commandContext.policyAuthorityRef.decisionAuthorityGeneration + 1,
    };
    const pub = await port.publishAuthority({ authorityRef: newerAuthority });
    assert.equal(pub.status, 'published');
    const headBefore = port.readControlHead(commandContext.taskId);
    const req: DispatchConfirmationRequestV02 = {
      claimId: claim.claimId,
      attemptId: attempt.attemptId,
      payloadDigest: commandContext.actionDigest,
      expectedControlVersion: attempt.postBeginControlVersion,
      expectedEpoch: attempt.epoch,
    };
    assert.deepEqual(await port.confirmDispatch(req), NEUTRAL_DISPATCH_CONFIRMATION_RESULT_V02);
    assert.deepEqual(port.readControlHead(commandContext.taskId), headBefore);
  } finally {
    rmSync(authDir, { recursive: true, force: true });
  }

  // 5. After-attempt partial write interrupted before retry still permits valid recordOutcome to settle cleanly.
  const partialDir = mkdtempSync(join(tmpdir(), 'uc03-d4-partial-outcome-'));
  try {
    const store = new DurableStore(partialDir);
    await store.init();
    const port = new DurableStatePortV02({
      store,
      taskId: commandContext.taskId,
      initialControl: {
        controlVersion: commandContext.expectedControlVersion,
        epoch: commandContext.expectedEpoch,
        activeAuthorityRef: commandContext.policyAuthorityRef,
      },
    });
    await port.transition(seedTaskFor(commandContext), 0);
    const claim = await port.claim(commandContext);
    const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: commandContext.actionDigest }));
    const rawStore = new StatePortStore(store, commandContext.taskId);
    const rawAttempt = await rawStore.readAttempt(commandContext.taskId, attempt.attemptId);
    assert.ok(rawAttempt);
    await rawStore.writeJson(rawStore.statePath(commandContext.taskId, `attempt-${attempt.attemptId}.json`), { ...rawAttempt, status: 'dispatched' });
    const out = createTestRepositoryOutcomeReceiptV02(claim, attempt, commandContext, { outcome: 'observed' });
    assert.deepEqual(await port.recordOutcome(out), { outcome: 'settled', receiptId: out.receiptId });
  } finally {
    rmSync(partialDir, { recursive: true, force: true });
  }
});

test('D4-COMPAT: patch settlement, evidence invalidation, open lookup, fencing, and reconciliation accept dispatched state cleanly', async () => {
  const patchCtx = createTestRepositoryAdmissionContextV02();
  await withTwinPair(patchCtx, async ({ memory, durable }) => {
    const executor = createTestExecutorIdentityV02({ payloadDigest: patchCtx.actionDigest });
    const mClaim = await memory.claim(patchCtx);
    const dClaim = await durable.claim(patchCtx);
    const mAttempt = await memory.beginAttempt(mClaim.claimId, executor);
    const dAttempt = await durable.beginAttempt(dClaim.claimId, executor);

    const repairBeforeDurable = (await durable.loadTask(patchCtx.taskId))?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'repair');
    const repairBeforeMemory = (await memory.loadTask(patchCtx.taskId))?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'repair');
    assert.equal(repairBeforeDurable?.consumed, 1);
    assert.equal(repairBeforeDurable?.reservations.length, 0);
    assert.deepEqual(repairBeforeMemory, repairBeforeDurable);

    const req: DispatchConfirmationRequestV02 = {
      claimId: dClaim.claimId,
      attemptId: dAttempt.attemptId,
      payloadDigest: patchCtx.actionDigest,
      expectedControlVersion: dAttempt.postBeginControlVersion,
      expectedEpoch: dAttempt.epoch,
    };
    assert.equal((await memory.confirmDispatch(req)).outcome, 'dispatched');
    assert.equal((await durable.confirmDispatch(req)).outcome, 'dispatched');
    assert.equal((await memory.confirmDispatch(req)).outcome, 'already-dispatched');
    assert.equal((await durable.confirmDispatch(req)).outcome, 'already-dispatched');

    // Confirming and replaying dispatch does not bump repair task stateVersion or double-charge repair budget.
    const dAfterConfirm = await durable.loadTask(patchCtx.taskId);
    const mAfterConfirm = await memory.loadTask(patchCtx.taskId);
    assert.equal(dAfterConfirm?.stateVersion, dAttempt.postBeginTaskStateVersion);
    assert.equal(mAfterConfirm?.stateVersion, mAttempt.postBeginTaskStateVersion);
    assert.deepEqual(
      dAfterConfirm?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'repair'),
      repairBeforeDurable,
    );
    assert.deepEqual(
      mAfterConfirm?.budgetLedgers?.find(l => l.scope === 'task' && l.kind === 'repair'),
      repairBeforeMemory,
    );

    // Lock-free readOpenOutcome returns null (not CorruptRecordError) while dispatched with no outcome.
    assert.equal(await memory.readOpenOutcome(mAttempt.attemptId), null);
    assert.equal(await durable.readOpenOutcome(dAttempt.attemptId), null);

    // proven-not-dispatched cannot be recorded via recordOutcome directly from dispatched status.
    const falseNonDispatch = createTestRepositoryOutcomeReceiptV02(dClaim, dAttempt, patchCtx, { outcome: 'proven-not-dispatched' as 'uncertain' });
    assert.deepEqual(await memory.recordOutcome(falseNonDispatch), NEUTRAL_OUTCOME_RECORD_RESULT_V02);
    assert.deepEqual(await durable.recordOutcome(falseNonDispatch), NEUTRAL_OUTCOME_RECORD_RESULT_V02);

    // fenceClaimRecipient refuses a dispatched claim; closeUnattemptedClaim refuses closure in both durable and memory.
    assert.equal(await memory.setTaskControl(patchCtx.taskId, 'paused', 'pause-compat-001'), true);
    assert.equal(await durable.setTaskControl(patchCtx.taskId, 'paused', 'pause-compat-001'), true);
    assert.equal(await memory.fenceClaimRecipient(mClaim.claimId, executor), null);
    assert.equal(await durable.fenceClaimRecipient(dClaim.claimId, executor), null);
    const closureReceipt = createTestClaimClosureReceiptV02(dClaim, executor, { reason: 'pause-compat-001' });
    assert.deepEqual(await memory.closeUnattemptedClaim(closureReceipt), { closed: false, receiptId: closureReceipt.receiptId });
    assert.deepEqual(await durable.closeUnattemptedClaim(closureReceipt), { closed: false, receiptId: closureReceipt.receiptId });
    assert.equal(await memory.setTaskControl(patchCtx.taskId, 'runnable', 'resume-compat-001'), true);
    assert.equal(await durable.setTaskControl(patchCtx.taskId, 'runnable', 'resume-compat-001'), true);

    // Observed patch outcome settles cleanly from dispatched status and preserves PR #343 settled patch ancestry.
    const mOutcome = createTestRepositoryOutcomeReceiptV02(mClaim, mAttempt, patchCtx, { outcome: 'observed' });
    const dOutcome = createTestRepositoryOutcomeReceiptV02(dClaim, dAttempt, patchCtx, { outcome: 'observed' });
    assert.deepEqual(await memory.recordOutcome(mOutcome), { outcome: 'settled', receiptId: mOutcome.receiptId });
    assert.deepEqual(await durable.recordOutcome(dOutcome), { outcome: 'settled', receiptId: dOutcome.receiptId });

    const mTaskAfter = await memory.loadTask(patchCtx.taskId);
    const dTaskAfter = await durable.loadTask(patchCtx.taskId);
    assert.deepEqual(dTaskAfter, mTaskAfter);
    assert.equal(dTaskAfter?.node, 'Verify');
    assert.equal(dTaskAfter?.repositoryRevisionDigest, dOutcome.observedResultRevisionDigest);

    assert.ok(dOutcome.observedResultRevisionDigest);
    const dAncestry = await durable.readSettledPatchAncestry({
      taskId: patchCtx.taskId,
      runId: patchCtx.runId,
      resultingRepositoryRevisionDigest: dOutcome.observedResultRevisionDigest,
    });
    const mAncestry = await memory.readSettledPatchAncestry({
      taskId: patchCtx.taskId,
      runId: patchCtx.runId,
      resultingRepositoryRevisionDigest: dOutcome.observedResultRevisionDigest,
    });
    assert.ok(dAncestry && mAncestry);
    assert.deepEqual(dAncestry, mAncestry);
  });

  // Dispatched patch with task drift -> recorded-unsettled -> readOpenOutcome -> reconcileObservedOutcome -> settled + PR #344 evidence invalidation parity.
  const driftDir = mkdtempSync(join(tmpdir(), 'uc03-d4-dispatched-recon-'));
  try {
    const baseCandidate = createTestBaselineEvidenceCandidateV02({
      taskId: patchCtx.taskId,
      workspaceId: patchCtx.workspaceId,
      repositoryId: patchCtx.repositoryId,
      repositorySnapshotDigest: patchCtx.canonicalRevision,
    });
    const reviewR0 = createTestReviewObservationFixtureV02({
      taskId: patchCtx.taskId,
      runId: patchCtx.runId,
      workspaceId: patchCtx.workspaceId,
      repositoryId: patchCtx.repositoryId,
      headRevisionDigest: patchCtx.canonicalRevision,
    });
    const store = new DurableStore(driftDir);
    await store.init();
    const baselineStore = createBaselineEvidenceStore({ store });
    const reviewStore = new DurableReviewEvidenceStore(driftDir);
    await baselineStore.persist({ content: baseCandidate, contentDigest: computeCanonicalSha256(baseCandidate) });
    await reviewStore.persistObservation(reviewR0);

    const seed = createTestAdmissionTaskStateV02(patchCtx);
    const memory = new MemoryStatePortV02({
      initialTaskState: seed,
      initialControlVersion: patchCtx.expectedControlVersion,
      initialEpoch: patchCtx.expectedEpoch,
      initialAuthorityRef: patchCtx.policyAuthorityRef,
      initialBaselineEvidence: [baseCandidate],
      initialReviewObservations: [reviewR0],
    });
    const durable = new DurableStatePortV02({
      store,
      taskId: patchCtx.taskId,
      initialControl: {
        controlVersion: patchCtx.expectedControlVersion,
        epoch: patchCtx.expectedEpoch,
        activeAuthorityRef: patchCtx.policyAuthorityRef,
      },
      evidenceStores: { baselineBaseDir: driftDir, reviewBaseDir: driftDir },
    });
    await durable.transition(seed, 0);

    const executor = createTestExecutorIdentityV02({ payloadDigest: patchCtx.actionDigest });
    const mClaim = await memory.claim(patchCtx);
    const dClaim = await durable.claim(patchCtx);
    const mAttempt = await memory.beginAttempt(mClaim.claimId, executor);
    const dAttempt = await durable.beginAttempt(dClaim.claimId, executor);

    const confirmReq: DispatchConfirmationRequestV02 = {
      claimId: dClaim.claimId,
      attemptId: dAttempt.attemptId,
      payloadDigest: patchCtx.actionDigest,
      expectedControlVersion: dAttempt.postBeginControlVersion,
      expectedEpoch: dAttempt.epoch,
    };
    assert.equal((await memory.confirmDispatch(confirmReq)).outcome, 'dispatched');
    assert.equal((await durable.confirmDispatch(confirmReq)).outcome, 'dispatched');

    const postBeginTask = await durable.loadTask(patchCtx.taskId);
    assert.ok(postBeginTask);
    memory.getUnderlying().internalSetTask({ ...postBeginTask, node: 'Repair' });
    await seedStatePortV02(store, patchCtx.taskId, [{ record: { kind: 'task' }, value: { ...postBeginTask, node: 'Repair' } }]);

    const mOut = createTestRepositoryOutcomeReceiptV02(mClaim, mAttempt, patchCtx, { outcome: 'observed' });
    const dOut = createTestRepositoryOutcomeReceiptV02(dClaim, dAttempt, patchCtx, { outcome: 'observed' });
    assert.deepEqual(await memory.recordOutcome(mOut), { outcome: 'recorded-unsettled', receiptId: mOut.receiptId });
    assert.deepEqual(await durable.recordOutcome(dOut), { outcome: 'recorded-unsettled', receiptId: dOut.receiptId });

    const mOpen = await memory.readOpenOutcome(mAttempt.attemptId);
    const dOpen = await durable.readOpenOutcome(dAttempt.attemptId);
    assert.equal(mOpen?.status, 'observed-unsettled');
    assert.deepEqual(dOpen, mOpen);

    const observedRev = dOut.observedResultRevisionDigest;
    assert.ok(observedRev);
    memory.getUnderlying().internalSetTask({ ...postBeginTask, node: 'Patch', repositoryRevisionDigest: observedRev });
    await seedStatePortV02(store, patchCtx.taskId, [{ record: { kind: 'task' }, value: { ...postBeginTask, node: 'Patch', repositoryRevisionDigest: observedRev } }]);
    const controlVersion = memory.getJournalSnapshot().controlVersion;
    const recon = createTestObservedReconciliationReceiptV02(dOut, dClaim, dAttempt, patchCtx, {
      expectedCurrentTaskStateVersion: postBeginTask.stateVersion,
      expectedCurrentControlVersion: controlVersion,
    });
    assert.deepEqual(await memory.reconcileObservedOutcome(recon), { outcome: 'settled', receiptId: recon.reconciliationId });
    assert.deepEqual(await durable.reconcileObservedOutcome(recon), { outcome: 'settled', receiptId: recon.reconciliationId });
    assert.equal(await memory.readOpenOutcome(mAttempt.attemptId), null);
    assert.equal(await durable.readOpenOutcome(dAttempt.attemptId), null);
    assert.equal((await durable.readInvalidatedEvidence(dClaim.claimId)).length, 2);
    assert.deepEqual(await durable.readInvalidatedEvidence(dClaim.claimId), await memory.readInvalidatedEvidence(mClaim.claimId));
  } finally {
    rmSync(driftDir, { recursive: true, force: true });
  }

  // Unconfirmed provider attempt (still attempting) refuses proven-not-dispatched and settles normally:
  // missing confirmation is never proof of non-dispatch.
  const providerCtx: ProviderAdmissionContextV02 = createTestProviderAdmissionContextV02({});
  await withTwinPair(providerCtx, async ({ memory, durable }) => {
    const executor = createTestExecutorIdentityV02({ payloadDigest: actorPayloadDigest(providerCtx) });
    const mClaim = await memory.claim(providerCtx);
    const dClaim = await durable.claim(providerCtx);
    const mAttempt = await memory.beginAttempt(mClaim.claimId, executor);
    const dAttempt = await durable.beginAttempt(dClaim.claimId, executor);

    const falseNonDispatch = createTestProviderOutcomeReceiptV02(dClaim, dAttempt, providerCtx, { outcome: 'proven-not-dispatched' as 'uncertain' });
    assert.deepEqual(await memory.recordOutcome(falseNonDispatch), NEUTRAL_OUTCOME_RECORD_RESULT_V02);
    assert.deepEqual(await durable.recordOutcome(falseNonDispatch), NEUTRAL_OUTCOME_RECORD_RESULT_V02);

    const mOut = createTestProviderOutcomeReceiptV02(mClaim, mAttempt, providerCtx);
    const dOut = createTestProviderOutcomeReceiptV02(dClaim, dAttempt, providerCtx);
    assert.deepEqual(await memory.recordOutcome(mOut), { outcome: 'settled', receiptId: mOut.receiptId });
    assert.deepEqual(await durable.recordOutcome(dOut), { outcome: 'settled', receiptId: dOut.receiptId });
  });
});
