/** Malformed seeded durable records refuse through the public port without partial writes. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ClaimReceiptV02 } from '../../../src/contracts/foundation/uc03.ts';
import { DurableStore } from '../../../src/persistence/store.ts';
import { DurableStatePortV02 } from '../../../src/persistence/adapters/state-port-v02.ts';
import type { StoredAttemptV02, StoredClaimV02 } from '../../../src/persistence/adapters/state-port-test-support.ts';
import { DEFAULT_CONTROL } from '../../../src/persistence/adapters/state-port-test-support.ts';
import { seedStatePortV02, readStatePortSeedV02, snapshotStatePortSeedV02 } from '../fixtures/state-port-v02-seed.ts';
import { createTestAdmissionTaskStateV02, createTestExecutorIdentityV02, createTestRepositoryCommandAdmissionContextV02 } from '../support/uc03/state-fixtures.ts';

const context = createTestRepositoryCommandAdmissionContextV02();
const taskId = context.taskId;
const executor = createTestExecutorIdentityV02({ payloadDigest: context.actionDigest });

async function withClaim(body: (store: DurableStore, port: DurableStatePortV02, claim: ClaimReceiptV02) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'state-corrupt-'));
  try {
    const store = new DurableStore(root);
    await store.init();
    const port = new DurableStatePortV02({
      store,
      taskId,
      initialControl: { controlVersion: context.expectedControlVersion, epoch: context.expectedEpoch, activeAuthorityRef: context.policyAuthorityRef },
    });
    const task = createTestAdmissionTaskStateV02(context);
    await port.transition(
      {
        ...task,
        budgetLedgers: [...(task.budgetLedgers ?? []), { scope: 'task', kind: 'timeoutMs', limit: 60_000, consumed: 0, reservations: [], unit: 'count', configurationId: 'config-v1', version: 1 }],
      },
      0,
    );
    const claim = await port.claim(context);
    assert.notEqual(claim.claimId, '');
    await body(store, port, claim);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function unchangedOnRefusal(store: DurableStore, operation: () => Promise<unknown>, error: RegExp): Promise<void> {
  const before = await snapshotStatePortSeedV02(store);
  await assert.rejects(operation(), error);
  assert.deepEqual(await snapshotStatePortSeedV02(store), before);
}

test('corrupt records: an invalid control head fails closed', async () => {
  await withClaim(async (store, port) => {
    await seedStatePortV02(store, taskId, [{ record: { kind: 'control' }, value: { ...DEFAULT_CONTROL, holdRef: 'hold-without-a-mode' } }]);
    assert.equal(port.readControlHead(taskId), null);
    await unchangedOnRefusal(store, () => port.claim(context), /Corrupted UC-03 control record/);
    await unchangedOnRefusal(store, () => port.readVerificationAuthoritySnapshot(taskId), /Corrupted UC-03 control record/);
  });
});

test('corrupt records: a present null control retains its control-specific error and never widens authority', async () => {
  await withClaim(async (store, port) => {
    await seedStatePortV02(store, taskId, [{ record: { kind: 'control' }, value: null }]);
    assert.equal(port.readControlHead(taskId), null);
    await unchangedOnRefusal(store, () => port.claim(context), /Corrupted UC-03 control record: expected an object/);
  });
});

test('corrupt records: a malformed task state fails closed', async () => {
  await withClaim(async (store, port) => {
    await seedStatePortV02(store, taskId, [{ record: { kind: 'task' }, value: { taskId, stateVersion: 'one' } }]);
    await unchangedOnRefusal(store, () => port.loadTask(taskId), /Corrupted UC-03 task state/);
  });
});

const claimCases: readonly { readonly name: string; readonly corrupt: (claim: StoredClaimV02) => unknown }[] = [
  { name: 'receipt digest does not recompute', corrupt: claim => ({ ...claim, receipt: { ...claim.receipt, claimDigest: `sha256:${'0'.repeat(64)}` } }) },
  { name: 'malformed task snapshot', corrupt: claim => ({ ...claim, taskSnapshot: { taskId, stateVersion: 1 } }) },
  { name: 'admission disagrees with trusted context', corrupt: claim => ({ ...claim, context: { ...claim.context, runId: 'run-other' } }) },
  { name: 'unknown lifecycle status', corrupt: claim => ({ ...claim, status: 'zombie' }) },
];
for (const fixture of claimCases) {
  test(`corrupt records: a claim with ${fixture.name} fails closed`, async () => {
    await withClaim(async (store, port, claim) => {
      const stored = await readStatePortSeedV02<StoredClaimV02>(store, taskId, { kind: 'claim', id: claim.claimId });
      assert.ok(stored);
      await seedStatePortV02(store, taskId, [{ record: { kind: 'claim', id: claim.claimId }, value: fixture.corrupt(stored) }]);
      await unchangedOnRefusal(store, () => port.beginAttempt(claim.claimId, executor), /Corrupted UC-03 claim record/);
    });
  });
}

const attemptCases: readonly { readonly name: string; readonly corrupt: (attempt: StoredAttemptV02) => unknown }[] = [
  { name: 'control versions do not advance by one', corrupt: attempt => ({ ...attempt, receipt: { ...attempt.receipt, postBeginControlVersion: attempt.receipt.postBeginControlVersion + 1 } }) },
  { name: 'claim binding disagrees with receipt', corrupt: attempt => ({ ...attempt, claimId: 'claim-other' }) },
  { name: 'receipt is missing', corrupt: attempt => ({ ...attempt, receipt: null }) },
  { name: 'receipt names another attempt', corrupt: attempt => ({ ...attempt, receipt: { ...attempt.receipt, attemptId: 'att-other-001' } }) },
];
for (const fixture of attemptCases) {
  test(`corrupt records: an attempt whose ${fixture.name} fails closed`, async () => {
    await withClaim(async (store, port, claim) => {
      const attempt = await port.beginAttempt(claim.claimId, executor);
      assert.notEqual(attempt.attemptId, '');
      const stored = await readStatePortSeedV02<StoredAttemptV02>(store, taskId, { kind: 'attempt', id: attempt.attemptId });
      assert.ok(stored);
      await seedStatePortV02(store, taskId, [{ record: { kind: 'attempt', id: attempt.attemptId }, value: fixture.corrupt(stored) }]);
      await unchangedOnRefusal(store, () => port.readOpenOutcome(attempt.attemptId), /Corrupted UC-03 attempt record/);
    });
  });
}

test('corrupt records: an attempt whose owning claim is missing fails closed', async () => {
  await withClaim(async (store, port, claim) => {
    const attempt = await port.beginAttempt(claim.claimId, executor);
    await seedStatePortV02(store, taskId, [{ record: { kind: 'claim', id: claim.claimId }, missing: true }]);
    await unchangedOnRefusal(store, () => port.readOpenOutcome(attempt.attemptId), /Corrupted UC-03 attempt record/);
  });
});

test('corrupt records: a present record decoding to null is corruption, not absence', async () => {
  await withClaim(async (store, port, claim) => {
    await seedStatePortV02(store, taskId, [{ record: { kind: 'fence', id: claim.claimId }, value: null }]);
    await unchangedOnRefusal(store, () => port.fenceClaimRecipient(claim.claimId, executor), /Corrupted UC-03 record/);
  });
});

test('corrupt records: a claim receipt filed under another claim id fails closed', async () => {
  await withClaim(async (store, port, claim) => {
    const stored = await readStatePortSeedV02<StoredClaimV02>(store, taskId, { kind: 'claim', id: claim.claimId });
    assert.ok(stored);
    await seedStatePortV02(store, taskId, [{ record: { kind: 'claim', id: 'claim-misfiled' }, value: stored }]);
    await unchangedOnRefusal(store, () => port.beginAttempt('claim-misfiled', executor), /Corrupted UC-03 claim record/);
  });
});

for (const change of [{ fencingGeneration: 0 }, { claimId: 'claim-other' }]) {
  test(`corrupt records: a fence proof with invalid ${Object.keys(change)[0]} fails closed`, async () => {
    await withClaim(async (store, port, claim) => {
      assert.equal(await port.setTaskControl(taskId, 'paused', 'pause-corrupt-fence'), true);
      const fence = await port.fenceClaimRecipient(claim.claimId, executor);
      assert.ok(fence);
      await seedStatePortV02(store, taskId, [{ record: { kind: 'fence', id: claim.claimId }, value: { ...fence, ...change } }]);
      await unchangedOnRefusal(store, () => port.fenceClaimRecipient(claim.claimId, executor), /Corrupted UC-03 fence record/);
    });
  });
}
