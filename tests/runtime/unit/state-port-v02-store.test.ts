/** Durable transitions are tested through the port; fixture writes belong to the test seed entry. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DurableStore } from '../../../src/persistence/store.ts';
import { DurableStatePortV02, NEUTRAL_CLAIM_RECEIPT_V02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import { readStatePortSeedV02, seedStatePortV02, snapshotStatePortSeedV02 } from '../fixtures/state-port-v02-seed.ts';
import type { StoredAttemptV02, StoredClaimV02 } from '../../../src/persistence/adapters/state-port-test-support.ts';
import {
  createTestAdmissionTaskStateV02,
  createTestExecutorIdentityV02,
  createTestRepositoryCommandAdmissionContextV02,
  createTestRepositoryOutcomeReceiptV02,
} from '../support/uc03/state-fixtures.ts';

test('seeded durable state admits a claim and refuses stale authority without partial mutation', async t => {
  const root = mkdtempSync(join(tmpdir(), 'state-seed-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new DurableStore(root);
  await store.init();
  const context = createTestRepositoryCommandAdmissionContextV02();
  const task = createTestAdmissionTaskStateV02(context);
  const state = {
    ...task,
    budgetLedgers: [
      ...(task.budgetLedgers ?? []),
      { scope: 'task' as const, kind: 'timeoutMs', limit: 60_000, consumed: 0, reservations: [], unit: 'count', configurationId: 'config-v1', version: 1 },
    ],
  };
  const port = new DurableStatePortV02({
    store,
    taskId: context.taskId,
    initialControl: { controlVersion: context.expectedControlVersion, epoch: context.expectedEpoch, activeAuthorityRef: context.policyAuthorityRef },
  });
  await seedStatePortV02(store, context.taskId, [{ record: { kind: 'task' }, value: state }]);
  assert.deepEqual(await port.loadTask(context.taskId), state);
  assert.deepEqual(await port.claim({ ...context, expectedEpoch: context.expectedEpoch + 1 }), NEUTRAL_CLAIM_RECEIPT_V02);
  assert.deepEqual(await port.loadTask(context.taskId), state);
  assert.equal(port.readControlHead(context.taskId), null);
  const claim = await port.claim(context);
  assert.equal(claim.claimId, 'claim-act-command-admission-001');
  assert.deepEqual(await port.claim(context), claim);
  assert.equal('seed' in port, false);
});

test('seeded interrupted settlement repairs its tail once and retains authority and accounting on reopen', async t => {
  const root = mkdtempSync(join(tmpdir(), 'state-interrupted-seed-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new DurableStore(root);
  await store.init();
  const context = createTestRepositoryCommandAdmissionContextV02();
  const task = createTestAdmissionTaskStateV02(context);
  const options = { store, taskId: context.taskId, initialControl: { controlVersion: context.expectedControlVersion, epoch: context.expectedEpoch, activeAuthorityRef: context.policyAuthorityRef } };
  const port = new DurableStatePortV02(options);
  await port.transition(
    {
      ...task,
      budgetLedgers: [...(task.budgetLedgers ?? []), { scope: 'task', kind: 'timeoutMs', limit: 60_000, consumed: 0, reservations: [], unit: 'count', configurationId: 'config-v1', version: 1 }],
    },
    0,
  );
  const claim = await port.claim(context);
  const attempt = await port.beginAttempt(claim.claimId, createTestExecutorIdentityV02({ payloadDigest: context.actionDigest }));
  const preClaim = await readStatePortSeedV02<StoredClaimV02>(store, context.taskId, { kind: 'claim', id: claim.claimId });
  const preAttempt = await readStatePortSeedV02<StoredAttemptV02>(store, context.taskId, { kind: 'attempt', id: attempt.attemptId });
  const preControl = port.readControlHead(context.taskId);
  assert.ok(preClaim);
  assert.ok(preAttempt);
  assert.ok(preControl);
  const outcome = createTestRepositoryOutcomeReceiptV02(claim, attempt, context);
  assert.deepEqual(await port.recordOutcome(outcome), { outcome: 'settled', receiptId: 'repo-out-001' });
  const settledTask = await port.loadTask(context.taskId);
  const settledAuthority = await port.readVerificationAuthoritySnapshot(context.taskId);
  assert.ok(settledTask);
  assert.equal(settledTask.budgetLedgers?.find(ledger => ledger.kind === 'timeoutMs')?.consumed, 30_000);

  // A crash after receipt/accounting publication leaves the old claim, attempt and control tail.
  await seedStatePortV02(store, context.taskId, [
    { record: { kind: 'claim', id: claim.claimId }, value: preClaim },
    { record: { kind: 'attempt', id: attempt.attemptId }, value: preAttempt },
    { record: { kind: 'control' }, value: preControl },
  ]);
  const reopened = new DurableStatePortV02(options);
  assert.deepEqual(await reopened.recordOutcome(outcome), { outcome: 'settled', receiptId: 'repo-out-001' });
  assert.deepEqual(await reopened.loadTask(context.taskId), settledTask);
  assert.deepEqual(await reopened.readVerificationAuthoritySnapshot(context.taskId), settledAuthority);
  const afterRepair = await snapshotStatePortSeedV02(store);
  assert.deepEqual(await reopened.recordOutcome(outcome), { outcome: 'already-recorded', receiptId: 'repo-out-001' });
  assert.deepEqual(await reopened.claim(context), NEUTRAL_CLAIM_RECEIPT_V02);
  assert.deepEqual(await snapshotStatePortSeedV02(store), afterRepair);
});
