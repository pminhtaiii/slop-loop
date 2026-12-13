/** Public recovery characterization; record seeding models an interrupted persistence tail. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DurableStatePortV02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import { createJournalOperationLookup, journalOperationRef } from '../../../src/persistence/adapters/state-port-v02-operation-lookup.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { seedStatePortV02, readStatePortSeedV02, snapshotStatePortSeedV02 } from '../fixtures/state-port-v02-seed.ts';
import type { StoredAttemptV02 } from '../../../src/persistence/adapters/state-port-v02-types.ts';
import { MemoryStatePortV02 } from '../support/uc03/memory-state.ts';
import {
  createTestAdmissionTaskStateV02,
  createTestExecutorIdentityV02,
  createTestRepositoryAdmissionContextV02,
  createTestRepositoryCommandAdmissionContextV02,
  createTestRepositoryOutcomeReceiptV02,
} from '../support/uc03/state-fixtures.ts';

for (const confirmation of ['recorded-dispatch', 'confirmation-before-status'] as const) {
  test(`recovery: ${confirmation} replay settles once on both adapters and survives file reopen`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'recovery-validation-'));
    try {
      const context = createTestRepositoryCommandAdmissionContextV02();
      const initial = createTestAdmissionTaskStateV02(context);
      const task = {
        ...initial,
        budgetLedgers: [
          ...(initial.budgetLedgers ?? []),
          { scope: 'task' as const, kind: 'timeoutMs' as const, limit: 60000, consumed: 0, reservations: [], unit: 'count', configurationId: 'config-v1', version: 1 },
        ],
      };
      const store = new DurableStore(root);
      await store.init();
      const initialControl = { controlVersion: context.expectedControlVersion, epoch: context.expectedEpoch, activeAuthorityRef: context.policyAuthorityRef };
      const durable = new DurableStatePortV02({ store, taskId: context.taskId, initialControl });
      await durable.transition(task, 0);
      const memory = new MemoryStatePortV02({
        initialTaskState: task,
        initialControlVersion: context.expectedControlVersion,
        initialEpoch: context.expectedEpoch,
        initialAuthorityRef: context.policyAuthorityRef,
      });
      for (const port of [memory, durable]) {
        const claim = await port.claim(context);
        const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: context.actionDigest }));
        if (confirmation === 'recorded-dispatch') {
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
        } else {
          const confirmed: StoredAttemptV02 = { receipt: attempt, claimId: claim.claimId, status: 'dispatched', dispatchConfirmed: true };
          if (port === durable) await seedStatePortV02(store, context.taskId, [{ record: { kind: 'attempt', id: attempt.attemptId }, value: confirmed }]);
          else {
            // Fixture-only interruption injection; observations use the public port below.
            const records = memory as unknown as { readonly attempts: Map<string, StoredAttemptV02> };
            records.attempts.set(attempt.attemptId, confirmed);
          }
        }
        const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context);
        if (port === durable) {
          // Crash after the outcome write, before the claim/attempt/control tail.
          await seedStatePortV02(store, context.taskId, [
            { record: { kind: 'outcome', id: outcome.receiptId }, value: outcome },
            { record: { kind: 'task' }, value: await memory.loadTask(context.taskId) },
          ]);
          const beforeLookup = await snapshotStatePortSeedV02(store);
          assert.deepEqual(await createJournalOperationLookup(durable).lookupOperation(journalOperationRef(claim.claimId)), { outcome: 'unknown' });
          assert.deepEqual(await snapshotStatePortSeedV02(store), beforeLookup, 'lookup never completes the tail');
        }
        const active = port === durable ? new DurableStatePortV02({ store: new DurableStore(root), taskId: context.taskId, initialControl }) : port;
        assert.deepEqual(await active.recordOutcome(outcome), { outcome: 'settled', receiptId: outcome.receiptId });
        const settled = await active.loadTask(context.taskId);
        for (let replay = 0; replay < 2; replay++) {
          assert.deepEqual(await active.recordOutcome(outcome), { outcome: 'already-recorded', receiptId: outcome.receiptId });
          assert.deepEqual(await active.loadTask(context.taskId), settled, 'replay does not charge again');
        }
        assert.equal(settled?.budgetLedgers?.find(ledger => ledger.kind === 'timeoutMs')?.consumed, 30000);
        if (port === durable) {
          const before = await snapshotStatePortSeedV02(store);
          assert.equal((await createJournalOperationLookup(durable).lookupOperation(journalOperationRef(claim.claimId))).outcome, 'committed');
          assert.deepEqual(await snapshotStatePortSeedV02(store), before);
        }
      }
      assert.deepEqual(await memory.loadTask(context.taskId), await durable.loadTask(context.taskId));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

for (const dispatch of ['attempting-only', 'recorded-dispatch', 'confirmation-before-status'] as const) {
  test(`patch intent: ${dispatch} retains intent without settlement; mismatched evidence refuses`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'recovery-validation-patch-'));
    try {
      const context = createTestRepositoryAdmissionContextV02();
      const store = new DurableStore(root);
      await store.init();
      const port = new DurableStatePortV02({
        store,
        taskId: context.taskId,
        initialControl: { controlVersion: context.expectedControlVersion, epoch: context.expectedEpoch, activeAuthorityRef: context.policyAuthorityRef },
      });
      await port.transition(createTestAdmissionTaskStateV02(context), 0);
      const claim = await port.claim(context);
      const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: context.actionDigest }));
      const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context, { outcome: 'uncertain' });
      assert.ok(context.baseRevision);
      assert.equal(await port.recordPatchRecoveryIntent(outcome, context.baseRevision), true);
      const intent = await port.readPatchRecoveryIntent(attempt.attemptId);
      assert.ok(intent);
      const stored = await readStatePortSeedV02<StoredAttemptV02>(store, context.taskId, { kind: 'attempt', id: attempt.attemptId });
      assert.ok(stored);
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
        await seedStatePortV02(store, context.taskId, [{ record: { kind: 'attempt', id: attempt.attemptId }, value: { ...stored, status: 'dispatched', dispatchConfirmed: true } }]);
      }
      const before = await snapshotStatePortSeedV02(store);
      const reopened = new DurableStatePortV02({ store: new DurableStore(root), taskId: context.taskId });
      assert.deepEqual(await reopened.readPatchRecoveryIntent(attempt.attemptId), intent);
      assert.deepEqual(await reopened.readPatchRecoveryIntent(attempt.attemptId), intent);
      assert.deepEqual(await snapshotStatePortSeedV02(store), before);
      await seedStatePortV02(store, context.taskId, [{ record: { kind: 'attempt', id: attempt.attemptId }, value: { ...stored, claimId: 'unrelated-claim', dispatchConfirmed: true } }]);
      const mismatched = await snapshotStatePortSeedV02(store);
      await assert.rejects(port.readPatchRecoveryIntent(attempt.attemptId), /claim or status mismatch/u);
      assert.deepEqual(await snapshotStatePortSeedV02(store), mismatched);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

for (const dispatch of ['attempting-only', 'recorded-dispatch', 'confirmation-before-status'] as const) {
  test(`operation lookup: ${dispatch} is read-only before and after settlement and refuses unrelated evidence`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'recovery-validation-lookup-'));
    try {
      const context = createTestRepositoryCommandAdmissionContextV02();
      const initial = createTestAdmissionTaskStateV02(context);
      const task = {
        ...initial,
        budgetLedgers: [
          ...(initial.budgetLedgers ?? []),
          { scope: 'task' as const, kind: 'timeoutMs' as const, limit: 60000, consumed: 0, reservations: [], unit: 'count', configurationId: 'config-v1', version: 1 },
        ],
      };
      const store = new DurableStore(root);
      await store.init();
      const port = new DurableStatePortV02({
        store,
        taskId: context.taskId,
        initialControl: { controlVersion: context.expectedControlVersion, epoch: context.expectedEpoch, activeAuthorityRef: context.policyAuthorityRef },
      });
      await port.transition(task, 0);
      const claim = await port.claim(context);
      const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: context.actionDigest }));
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
        const stored = await readStatePortSeedV02<StoredAttemptV02>(store, context.taskId, { kind: 'attempt', id: attempt.attemptId });
        assert.ok(stored);
        await seedStatePortV02(store, context.taskId, [{ record: { kind: 'attempt', id: attempt.attemptId }, value: { ...stored, status: 'dispatched', dispatchConfirmed: true } }]);
      }
      const lookup = createJournalOperationLookup(port);
      const ref = journalOperationRef(claim.claimId);
      const pending = await snapshotStatePortSeedV02(store);
      assert.deepEqual(await lookup.lookupOperation(ref), { outcome: 'unknown' });
      assert.deepEqual(await snapshotStatePortSeedV02(store), pending);
      const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context);
      assert.equal((await port.recordOutcome(outcome)).outcome, 'settled');
      const settled = await snapshotStatePortSeedV02(store);
      const expected = { outcome: 'committed', state: await port.loadTask(context.taskId), commit: { kind: 'claim', claim, attempt, outcome, reconciliation: null } };
      assert.deepEqual(await lookup.lookupOperation(ref), expected);
      assert.deepEqual(await lookup.lookupOperation(ref), expected);
      assert.deepEqual(await snapshotStatePortSeedV02(store), settled);
      const stored = await readStatePortSeedV02<StoredAttemptV02>(store, context.taskId, { kind: 'attempt', id: attempt.attemptId });
      assert.ok(stored);
      await seedStatePortV02(store, context.taskId, [
        { record: { kind: 'attempt', id: attempt.attemptId }, value: { ...stored, receipt: { ...stored.receipt, claimId: 'foreign-claim' }, dispatchConfirmed: true } },
      ]);
      const mismatched = await snapshotStatePortSeedV02(store);
      assert.deepEqual(await lookup.lookupOperation(ref), { outcome: 'unknown' });
      assert.deepEqual(await snapshotStatePortSeedV02(store), mismatched);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
